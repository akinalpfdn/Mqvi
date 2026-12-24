package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"slices"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/ws"
)

// dmTypingRouter decides who sees a DM typing indicator.
type dmTypingRouter interface {
	TypingRecipient(ctx context.Context, senderUserID, channelID string) (string, error)
}

// channelTypingRouter decides who sees a typing indicator in a server channel.
type channelTypingRouter interface {
	TypingRecipients(ctx context.Context, senderUserID, channelID string) ([]string, error)
}

// presenceAnnouncer is the part of the hub a presence announcement uses.
type presenceAnnouncer interface {
	SetInvisible(userID string, invisible bool)
	GetPresenceAudience(userID string) []string
	BroadcastToUsers(userIDs []string, event ws.Event)
	BroadcastToUser(userID string, event ws.Event)
}

// presenceStore persists the visible status and the user's own pick.
type presenceStore interface {
	UpdateStatus(ctx context.Context, userID string, status models.UserStatus) error
	UpdatePrefStatus(ctx context.Context, userID string, prefStatus models.UserStatus) error
}

// announcePresence persists a user's visible status and tells everyone entitled to it. Only a pick
// (isAuto false) is persisted as pref_status — auto-idle must not overwrite it, so idle detection
// resumes after a reconnect. The pick itself goes to the user's own devices and nobody else's.
func announcePresence(ctx context.Context, hub presenceAnnouncer, users presenceStore, userID, status, prefStatus string, isAuto bool) {
	if err := users.UpdateStatus(ctx, userID, models.UserStatus(status)); err != nil {
		log.Printf("[presence] failed to set %s for user %s: %v", status, userID, err)
		return
	}
	if !isAuto {
		if err := users.UpdatePrefStatus(ctx, userID, models.UserStatus(prefStatus)); err != nil {
			log.Printf("[presence] failed to set pref_status %s for user %s: %v", prefStatus, userID, err)
		}
	}

	hub.SetInvisible(userID, status == string(models.UserStatusOffline))

	others := slices.DeleteFunc(hub.GetPresenceAudience(userID), func(id string) bool { return id == userID })
	hub.BroadcastToUsers(others, ws.Event{
		Op:   ws.OpPresence,
		Data: ws.PresenceData{UserID: userID, Status: status},
	})
	hub.BroadcastToUser(userID, ws.Event{
		Op:   ws.OpPresence,
		Data: ws.PresenceData{UserID: userID, Status: status, PrefStatus: prefStatus},
	})

	source := "manual"
	if isAuto {
		source = "auto"
	}
	log.Printf("[presence] user %s is now %s (%s)", userID, status, source)
}

// resetStoredStatuses clears what the previous run left behind: nobody is connected yet at startup.
func resetStoredStatuses(ctx context.Context, db database.TxQuerier) (int64, error) {
	result, err := db.ExecContext(ctx, `UPDATE users SET status = 'offline' WHERE status <> 'offline'`)
	if err != nil {
		return 0, fmt.Errorf("reset stored statuses: %w", err)
	}
	return result.RowsAffected()
}

// callLifecycle is the signaling surface used by the WebSocket hub.
type callLifecycle interface {
	RetagCallSession(userID, from, to string)
	RevokeCallSessions(userID string, revoked func(string) bool)
	InitiateCall(callerID, sessionID, instanceID, deviceID, receiverID string, callType models.P2PCallType) error
	AcceptCall(userID, sessionID, instanceID, deviceID, callID string) error
	DeclineCall(userID, instanceID, deviceID, callID string) error
	EndCall(userID, instanceID, deviceID, wantCallID string) error
	HandleSessionDisconnect(userID, sessionID string, nativeMedia bool)
	AdoptCall(userID, sessionID, instanceID, deviceID, callID, previousInstanceID string) error
	ResumeCall(userID, sessionID, instanceID, callID string) error
}

// registerHubCallbacks wires Hub events to service layer logic.
// Callbacks run in separate goroutines (launched by Hub) to avoid mutex deadlock.
func registerHubCallbacks(
	hub *ws.Hub,
	userRepo repository.UserRepository,
	dmTyping dmTypingRouter,
	voiceService services.VoiceService,
	voiceModeration services.VoiceModerationService,
	p2pCallService callLifecycle,
	serverRepo repository.ServerRepository,
	channelTyping channelTypingRouter,
) {
	// ─── Presence Callbacks ───

	hub.OnUserFirstConnect(func(userID, _ string) {
		// Read persistent pref_status from DB (not client-provided — client may differ per device).
		user, err := userRepo.GetByID(context.Background(), userID)
		if err != nil {
			log.Printf("[presence] failed to get user %s: %v", userID, err)
			return
		}

		targetStatus := user.PrefStatus
		if targetStatus == "" {
			targetStatus = models.UserStatusOnline
		}

		if targetStatus == models.UserStatusOffline {
			// Invisible — SetInvisible already called in handler.
			hub.BroadcastToUsers(hub.GetPresenceAudience(userID), ws.Event{
				Op: ws.OpPresence,
				Data: ws.PresenceData{
					UserID: userID,
					Status: string(models.UserStatusOffline),
				},
			})
			log.Printf("[presence] user %s connected as invisible (pref_status=offline)", userID)
			return
		}

		if updateErr := userRepo.UpdateStatus(context.Background(), userID, targetStatus); updateErr != nil {
			log.Printf("[presence] failed to update status for user %s: %v", userID, updateErr)
		}

		hub.BroadcastToUsers(hub.GetPresenceAudience(userID), ws.Event{
			Op: ws.OpPresence,
			Data: ws.PresenceData{
				UserID: userID,
				Status: string(targetStatus),
			},
		})
		log.Printf("[presence] user %s connected with status %s (from pref_status)", userID, targetStatus)
	})

	hub.OnUserFullyDisconnected(func(userID string, audience []string) {
		if updateErr := userRepo.UpdateStatus(context.Background(), userID, models.UserStatusOffline); updateErr != nil {
			log.Printf("[presence] failed to set offline for user %s: %v", userID, updateErr)
		}

		hub.SetInvisible(userID, false)

		hub.BroadcastToUsers(audience, ws.Event{
			Op: ws.OpPresence,
			Data: ws.PresenceData{
				UserID: userID,
				Status: string(models.UserStatusOffline),
			},
		})
		log.Printf("[presence] user %s disconnected (DB set to offline)", userID)

		// Voice state is NOT cleaned here — WS disconnect != voice leave.
		// LiveKit connection is separate; WS may reconnect shortly.
		// Cleaned by explicit voice_leave or orphan cleanup sweep.
	})

	// Call teardown rides EVERY connection close, not the user's last one. A call belongs to a
	// connection: if the socket carrying it dies while another device of the same user stays
	// signed in, the last-disconnect hook never fires, and an accepted call has no ring timer to
	// clean it up — so both parties stay "already in a call" until the server restarts.
	hub.OnSessionDisconnect(func(userID, sessionID string, nativeMedia bool) {
		p2pCallService.HandleSessionDisconnect(userID, sessionID, nativeMedia)
	})

	hub.OnPresenceManualUpdate(func(userID, status, prefStatus string, isAuto bool) {
		announcePresence(context.Background(), hub, userRepo, userID, status, prefStatus, isAuto)
	})

	// ─── Voice Callbacks ───

	hub.OnVoiceJoin(func(join ws.VoiceJoin) bool {
		if err := voiceService.JoinVoice(join); err != nil {
			log.Printf("[voice] join error user=%s channel=%s: %v", join.UserID, join.ChannelID, err)
			return errors.Is(err, services.ErrVoiceJoinRefused)
		}
		return false
	})

	// Last voice activity for the admin panel, after every join — also one deferred and completed in
	// the background, which the callback above never sees succeed.
	voiceService.SetOnJoined(func(userID, serverID string) {
		if actErr := userRepo.UpdateLastVoiceActivity(context.Background(), userID); actErr != nil {
			log.Printf("[voice] failed to update user voice activity user=%s: %v", userID, actErr)
		}
		if actErr := serverRepo.UpdateLastVoiceActivity(context.Background(), serverID); actErr != nil {
			log.Printf("[voice] failed to update server voice activity server=%s: %v", serverID, actErr)
		}
	})
	hub.OnVoiceLeave(func(userID, app, channelID, leaveID, joinID string) {
		voiceService.LeaveVoice(userID, app, channelID, leaveID, joinID)
	})
	hub.OnVoiceStateUpdate(func(userID, app string, data ws.VoiceStateUpdateRequestData) {
		if err := voiceService.UpdateStateFrom(userID, app, data); err != nil {
			log.Printf("[voice] state update error user=%s: %v", userID, err)
		}
	})
	hub.OnVoiceAdminStateUpdate(func(adminUserID, targetUserID string, isServerMuted, isServerDeafened *bool) {
		change := models.VoiceModerationChange{ServerMuted: isServerMuted, ServerDeafened: isServerDeafened}
		if err := voiceModeration.SetInVoice(context.Background(), adminUserID, targetUserID, change); err != nil {
			log.Printf("[voice] admin state update error admin=%s target=%s: %v", adminUserID, targetUserID, err)
		}
	})
	hub.OnVoiceMoveUser(func(moverUserID, targetUserID, targetChannelID string) {
		if err := voiceService.MoveUser(context.Background(), moverUserID, targetUserID, targetChannelID); err != nil {
			log.Printf("[voice] move user error mover=%s target=%s channel=%s: %v", moverUserID, targetUserID, targetChannelID, err)
		}
	})
	hub.OnVoiceDisconnectUser(func(disconnecterUserID, targetUserID string) {
		if err := voiceService.AdminDisconnectUser(context.Background(), disconnecterUserID, targetUserID); err != nil {
			log.Printf("[voice] disconnect user error disconnecter=%s target=%s: %v", disconnecterUserID, targetUserID, err)
		}
	})
	hub.OnScreenShareWatch(func(viewerUserID, streamerUserID string, watching bool) {
		voiceService.WatchScreenShare(viewerUserID, streamerUserID, watching)
	})
	hub.OnVoiceActivity(voiceService.UpdateActivity)

	// ─── P2P Call Callbacks ───

	hub.OnAuthSessionRetag(p2pCallService.RetagCallSession)
	hub.OnAuthSessionsRevoked(p2pCallService.RevokeCallSessions)
	hub.OnP2PCallInitiate(func(callerID, sessionID, instanceID, deviceID string, data ws.P2PCallInitiateData) string {
		callType := models.P2PCallType(data.CallType)
		err := p2pCallService.InitiateCall(callerID, sessionID, instanceID, deviceID, data.ReceiverID, callType)
		if err != nil {
			log.Printf("[p2p] initiate error caller=%s receiver=%s: %v", callerID, data.ReceiverID, err)
		}
		return services.CallRefusal(err)
	})
	hub.OnP2PCallAccept(func(userID, sessionID, instanceID, deviceID string, data ws.P2PCallAcceptData) {
		if err := p2pCallService.AcceptCall(userID, sessionID, instanceID, deviceID, data.CallID); err != nil {
			log.Printf("[p2p] accept error user=%s call=%s: %v", userID, data.CallID, err)
		}
	})
	hub.OnP2PCallDecline(func(userID, instanceID, deviceID string, data ws.P2PCallDeclineData) {
		if err := p2pCallService.DeclineCall(userID, instanceID, deviceID, data.CallID); err != nil {
			log.Printf("[p2p] decline error user=%s call=%s: %v", userID, data.CallID, err)
		}
	})
	hub.OnP2PCallEnd(func(userID, instanceID, deviceID, callID string) {
		if err := p2pCallService.EndCall(userID, instanceID, deviceID, callID); err != nil {
			log.Printf("[p2p] end error user=%s: %v", userID, err)
		}
	})
	hub.OnP2PCallResume(func(userID, sessionID, instanceID, callID string) {
		if err := p2pCallService.ResumeCall(userID, sessionID, instanceID, callID); err != nil {
			log.Printf("[p2p] resume error user=%s call=%s: %v", userID, callID, err)
		}
	})
	hub.OnP2PCallAdopt(func(userID, sessionID, instanceID, deviceID string, data ws.P2PCallAdoptData) {
		if err := p2pCallService.AdoptCall(userID, sessionID, instanceID, deviceID, data.CallID, data.InstanceID); err != nil {
			log.Printf("[p2p] adopt error user=%s call=%s: %v", userID, data.CallID, err)
		}
	})

	// ─── Channel Typing Callback ───
	// Only from someone who can post in the channel; to its online readers (ViewChannel +
	// ReadMessages), not the typist.

	hub.OnChannelTyping(func(senderUserID, senderUsername, channelID string) {
		recipients, err := channelTyping.TypingRecipients(context.Background(), senderUserID, channelID)
		if err != nil {
			return
		}

		hub.BroadcastToUsers(recipients, ws.Event{
			Op: ws.OpTypingStart,
			Data: ws.TypingStartData{
				UserID:    senderUserID,
				Username:  senderUsername,
				ChannelID: channelID,
			},
		})
	})

	// Never route a voice chat keystroke to the server's text channel readers.
	hub.OnVoiceTyping(func(senderID, username, channelID string) {
		var recipients []string
		present := false
		for _, participant := range voiceService.GetChannelParticipants(channelID) {
			if participant.UserID == senderID {
				present = true
				continue
			}
			recipients = append(recipients, participant.UserID)
		}
		if present && len(recipients) > 0 {
			hub.BroadcastToUsers(recipients, ws.Event{Op: ws.OpTypingStart, Data: ws.TypingStartData{
				UserID: senderID, Username: username, ChannelID: channelID,
			}})
		}
	})

	// ─── DM Typing Callback ───

	hub.OnDMTyping(func(senderUserID, senderUsername, dmChannelID string) {
		otherUserID, err := dmTyping.TypingRecipient(context.Background(), senderUserID, dmChannelID)
		if err != nil {
			return
		}
		hub.BroadcastToUser(otherUserID, ws.Event{
			Op: ws.OpDMTypingStart,
			Data: ws.DMTypingStartData{
				UserID:      senderUserID,
				Username:    senderUsername,
				DMChannelID: dmChannelID,
			},
		})
	})
}
