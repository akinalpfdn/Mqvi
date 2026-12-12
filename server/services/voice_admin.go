// Package services — admin voice operations: server mute/deafen, move, disconnect.
// All paths resolve channel permissions (PermMuteMembers / PermDeafenMembers /
// PermMoveMembers) before mutating state.
package services

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/ws"

	livekit "github.com/livekit/protocol/livekit"
)

// ModerationTarget is the server whose voice moderation a moderator acting from the voice UI means:
// the one the target is in voice in. A participant of a channel the moderator cannot see is, to them,
// not in voice, and gets the same answer as someone who is not in voice at all.
func (s *voiceService) ModerationTarget(ctx context.Context, actorID, targetID string) (string, error) {
	// Snapshot under a brief lock: the permission resolve below hits the DB and must not run under s.mu.
	s.mu.RLock()
	state, ok := s.states[targetID]
	var serverID, channelID string
	if ok {
		serverID, channelID = state.ServerID, state.ChannelID
	}
	s.mu.RUnlock()
	if !ok {
		return "", fmt.Errorf("%w: target user is not in a voice channel", pkg.ErrBadRequest)
	}

	perms, err := s.permResolver.ResolveChannelPermissions(ctx, actorID, channelID)
	if err != nil {
		return "", fmt.Errorf("resolve %s's permissions in %s: %w", actorID, channelID, err)
	}
	if !perms.Has(models.PermViewChannel) {
		return "", fmt.Errorf("%w: target user is not in a voice channel", pkg.ErrBadRequest)
	}
	return serverID, nil
}

// SyncVoiceModeration makes the user's voice session in serverID follow their stored server mute /
// deafen. Each call reads the row and applies it under moderationMu, so the last call to run applies
// the latest committed write: a moderator's write is followed by its own call, and a join that read an
// older row before inserting its session calls again. An unreadable row is an error, not "neither".
func (s *voiceService) SyncVoiceModeration(ctx context.Context, serverID, userID string) error {
	s.moderationMu.Lock()
	defer s.moderationMu.Unlock()
	m, err := s.storedModeration(ctx, serverID, userID)
	if err != nil {
		return err
	}
	s.applyVoiceModeration(ctx, serverID, userID, m)
	return nil
}

// storedModeration reads the user's flags in serverID; the zero value when no store is wired (tests).
func (s *voiceService) storedModeration(ctx context.Context, serverID, userID string) (models.VoiceModeration, error) {
	if s.moderation == nil {
		return models.VoiceModeration{}, nil
	}
	m, err := s.moderation.Get(ctx, serverID, userID)
	if err != nil {
		return models.VoiceModeration{}, fmt.Errorf("read voice moderation of %s in %s: %w", userID, serverID, err)
	}
	return m, nil
}

// applyVoiceModeration copies the flags onto the user's voice session, if they are in voice in that
// server and a flag differs: the SFU's mic permission first, then the state update to the channel.
func (s *voiceService) applyVoiceModeration(ctx context.Context, serverID, userID string, m models.VoiceModeration) {
	s.mu.Lock()
	state, ok := s.states[userID]
	if !ok || state.ServerID != serverID ||
		(state.IsServerMuted == m.ServerMuted && state.IsServerDeafened == m.ServerDeafened) {
		s.mu.Unlock()
		return
	}
	muteChanged := state.IsServerMuted != m.ServerMuted
	deafenChanged := state.IsServerDeafened != m.ServerDeafened
	state.IsServerMuted = m.ServerMuted
	state.IsServerDeafened = m.ServerDeafened

	// Snapshot for use after unlock (broadcast payload + SFU enforcement).
	channelID := state.ChannelID
	targetUserID := userID
	newServerMuted := state.IsServerMuted
	broadcast := ws.VoiceStateUpdateBroadcast{
		UserID:           state.UserID,
		ChannelID:        state.ChannelID,
		Username:         state.Username,
		DisplayName:      state.DisplayName,
		AvatarURL:        s.urlSigner.SignURL(state.AvatarURL),
		IsMuted:          state.IsMuted,
		IsDeafened:       state.IsDeafened,
		IsStreaming:      state.IsStreaming,
		ShareQuality:     state.ShareQuality,
		IsServerMuted:    state.IsServerMuted,
		IsServerDeafened: state.IsServerDeafened,
		Action:           "update",
	}

	// The audience is fixed with the state; delivery waits for the SFU below.
	participants := s.participantsLocked(channelID)

	s.mu.Unlock()

	// One participant update for both, BEFORE the broadcast: on unmute the mic permission is back before
	// the honest client (reacting to the broadcast) republishes. The native engines apply a server deafen
	// themselves from their attribute (the page may sleep); browsers from the broadcast. LiveKit I/O is
	// outside s.mu.
	var permission *livekit.ParticipantPermission
	if muteChanged {
		// Fresh resolve (not cached): a role/override change that just revoked the target's
		// Speak may not have invalidated the cache, and re-asserting publish off a stale
		// Speak would clobber the live permission enforcement (Phase 46).
		targetPerms, permErr := s.permResolver.ResolveChannelPermissionsFresh(ctx, targetUserID, channelID)
		if permErr != nil {
			// Can't determine the target's publish baseline — skip SFU enforcement rather
			// than risk locking out (unmute) or over-granting (mute). Falls back to the
			// flag broadcast, which honest clients still honor; the reconciliation sweep retries.
			s.logError(models.LogCategoryVoice, &targetUserID, "ApplyVoiceModeration: target permission resolve failed; SFU mute enforcement skipped", map[string]string{
				"channel_id": channelID, "error": permErr.Error(),
			})
		} else {
			permission = buildServerMutePermission(newServerMuted, targetPerms.Has(models.PermSpeak))
		}
	}
	var attributes map[string]string
	if deafenChanged {
		attributes = serverDeafenAttributes(m.ServerDeafened)
	}
	s.writeModerationAtSFU(serverID, channelID, targetUserID, permission, attributes)

	// Queued after the SFU call, outside s.mu, so a later event for this user can be delivered first;
	// the client applies "update" only to a user it still has, so a stale one after a leave is a no-op.
	s.egress.channelEvent(serverID, channelID, participants, ws.Event{Op: ws.OpVoiceStateUpdate, Data: broadcast})
}

// buildServerMutePermission returns the LiveKit participant permission for a server-mute
// state change. Server-mute revokes only the MICROPHONE publish source — camera and screen
// share stay publishable (Discord-style: mute is audio-only). Gated on canSpeak so muting
// never grants publish to a user who couldn't publish. Subscribe stays enabled; server-
// deafen is client-side, not SFU-enforced.
// serverMuteAllowedSources is every publishable source EXCEPT microphone — the allow-list
// applied to a server-muted user (audio-only mute; camera + screen share stay publishable).
// Shared by the live SFU enforcement (buildServerMutePermission) and the token baking in
// GenerateToken so both stay in lockstep.
func serverMuteAllowedSources() []livekit.TrackSource {
	return []livekit.TrackSource{
		livekit.TrackSource_CAMERA,
		livekit.TrackSource_SCREEN_SHARE,
		livekit.TrackSource_SCREEN_SHARE_AUDIO,
	}
}

func buildServerMutePermission(muted, canSpeak bool) *livekit.ParticipantPermission {
	perm := &livekit.ParticipantPermission{
		CanSubscribe:   true,
		CanPublish:     canSpeak,
		CanPublishData: false, // as the channel token: only the server sends data (move hand-over)
	}
	// CanPublishSources supersedes CanPublish: allow every source EXCEPT microphone.
	if muted && canSpeak {
		perm.CanPublishSources = serverMuteAllowedSources()
	}
	return perm
}

// Server-mute is a security control ("can't be bypassed"), so a transient SFU error must
// not silently leave a muted user publishing. We retry the UpdateParticipant a bounded
// number of times; a "not found" (participant not in the SFU) is NOT retried — reconnect
// re-enforces it via the token bake (GenerateToken).
const (
	sfuMuteMaxAttempts = 3
	sfuMuteRetryDelay  = 250 * time.Millisecond
)

// serverDeafenedAttribute marks a participant the server keeps deafened (voice_moderation). Only the server
// writes participant attributes (tokens grant no CanUpdateOwnMetadata); the native engines read their own
// and silence remote audio while it is "1", so a lift reaches them while the page sleeps. The same key is
// SERVER_DEAFENED_ATTRIBUTE in VoiceEngine.kt and serverDeafenedAttribute in NativeVoicePlugin.swift.
const serverDeafenedAttribute = "mqvi.server_deafened"

// enforceServerMicMuteAtSFU applies (or lifts) a server-mute at the SFU by updating the
// participant's publish permission. A non-cooperating client cannot bypass it: revoking
// the microphone source unpublishes any live mic track and blocks republishing.
// Best-effort with bounded retry: errors are logged, not propagated. MUST NOT be called under mu.Lock.
func (s *voiceService) enforceServerMicMuteAtSFU(serverID, channelID, userID string, muted, canSpeak bool) {
	s.updateParticipantAtSFU(serverID, channelID, userID, "serverMute", fmt.Sprintf("micMuted=%v", muted),
		func(roomName string) *livekit.UpdateParticipantRequest {
			return &livekit.UpdateParticipantRequest{Room: roomName, Identity: userID, Permission: buildServerMutePermission(muted, canSpeak)}
		})
}

// serverDeafenAttributes sets (or, empty, deletes in LiveKit) serverDeafenedAttribute.
func serverDeafenAttributes(deafened bool) map[string]string {
	value := ""
	if deafened {
		value = "1"
	}
	return map[string]string{serverDeafenedAttribute: value}
}

// writeModerationAtSFU sends a moderation change as one participant update, so the mic permission (nil:
// unchanged) and the deafen attribute (nil: unchanged) land together. Best-effort like the mute; the next
// token carries the flags and the reconciliation sweep repairs a write that did not land.
// MUST NOT be called under mu.Lock.
func (s *voiceService) writeModerationAtSFU(serverID, channelID, userID string, permission *livekit.ParticipantPermission, attributes map[string]string) {
	if permission == nil && attributes == nil {
		return
	}
	detail := fmt.Sprintf("permission=%t attributes=%v", permission != nil, attributes)
	s.updateParticipantAtSFU(serverID, channelID, userID, "serverModeration", detail,
		func(roomName string) *livekit.UpdateParticipantRequest {
			return &livekit.UpdateParticipantRequest{Room: roomName, Identity: userID, Permission: permission, Attributes: attributes}
		})
}

// updateParticipantAtSFU sends one participant update to the channel's room with bounded retry. A channel
// with no room yet, or a participant not in it, is skipped: the token they connect with carries the state.
// MUST NOT be called under mu.Lock.
func (s *voiceService) updateParticipantAtSFU(serverID, channelID, userID, label, detail string, build func(roomName string) *livekit.UpdateParticipantRequest) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	roomClient, room, err := s.newLiveKitRoomClient(ctx, serverID, channelID, "")
	if errors.Is(err, errChannelNotBound) {
		return
	}
	if err != nil {
		log.Printf("[voice] %s: room client init failed for server %s: %v", label, serverID, err)
		s.logError(models.LogCategoryVoice, &userID, label+": room client init failed", map[string]string{
			"server_id": serverID, "channel_id": channelID, "error": err.Error(),
		})
		return
	}

	roomName := room.name
	req := build(roomName)
	for attempt := 1; attempt <= sfuMuteMaxAttempts; attempt++ {
		_, err = roomClient.UpdateParticipant(ctx, req)
		if err == nil {
			log.Printf("[voice] %s: user=%s room=%s %s enforced at SFU", label, userID, roomName, detail)
			return
		}
		if strings.Contains(err.Error(), "not_found") || strings.Contains(err.Error(), "not found") {
			// Participant not connected to the SFU (e.g. WS-joined but LiveKit not up yet).
			// Not retryable; the token they connect with carries the state.
			log.Printf("[voice] %s: user=%s room=%s not in SFU (not found)", label, userID, roomName)
			s.logWarn(models.LogCategoryVoice, &userID, label+": participant not in SFU", map[string]string{
				"room": roomName, "channel_id": channelID, "detail": detail, "error": err.Error(),
			})
			return
		}
		if attempt < sfuMuteMaxAttempts {
			time.Sleep(sfuMuteRetryDelay)
		}
	}

	// All attempts failed on a transient error: the flag and broadcast say one thing, the SFU may hold
	// the old state until the user reconnects (the token carries it). Log loudly.
	log.Printf("[voice] %s: user=%s room=%s FAILED after %d attempts — %s NOT enforced at SFU: %v", label, userID, roomName, sfuMuteMaxAttempts, detail, err)
	s.logError(models.LogCategoryVoice, &userID, label+": LiveKit UpdateParticipant failed after retries", map[string]string{
		"room": roomName, "channel_id": channelID, "detail": detail, "attempts": fmt.Sprintf("%d", sfuMuteMaxAttempts), "error": err.Error(),
	})
}

// MoveUser moves a user between voice channels.
// Requires PermMoveMembers in both source and target channels (or voice access for self-move), and
// sight of both: a channel the mover cannot see answers like a missing one, and a target sitting in
// one answers like a target not in voice, so neither refusal says where anyone is.
func (s *voiceService) MoveUser(ctx context.Context, moverUserID, targetUserID, targetChannelID string) error {
	errNoChannel := fmt.Errorf("%w: target channel not found", pkg.ErrNotFound)
	errNotInVoice := fmt.Errorf("%w: target user is not in a voice channel", pkg.ErrBadRequest)

	channel, err := s.channelGetter.GetByID(ctx, targetChannelID)
	if err != nil {
		return errNoChannel
	}
	targetPerms, err := s.permResolver.ResolveChannelPermissions(ctx, moverUserID, targetChannelID)
	if err != nil {
		s.logError(models.LogCategoryVoice, &moverUserID, "MoveUser: target channel permission resolve failed", map[string]string{
			"target_user": targetUserID, "target_channel": targetChannelID, "error": err.Error(),
		})
		return fmt.Errorf("failed to resolve target channel permissions: %w", err)
	}
	if !targetPerms.Has(models.PermViewChannel) {
		return errNoChannel
	}
	if channel.Type != models.ChannelTypeVoice {
		return fmt.Errorf("%w: target is not a voice channel", pkg.ErrBadRequest)
	}

	// Snapshot the source channel under a brief lock; resolve permissions OUTSIDE the lock
	// (DB I/O must not run under s.mu — it stalls all-server voice state mutations).
	s.mu.Lock()
	state, ok := s.states[targetUserID]
	if !ok {
		s.mu.Unlock()
		return errNotInVoice
	}
	sourceChannelID := state.ChannelID
	sourceServerID := state.ServerID
	s.mu.Unlock()

	isSelfMove := moverUserID == targetUserID

	if !isSelfMove {
		// Before anything that depends on where the target is.
		sourcePerms, err := s.permResolver.ResolveChannelPermissions(ctx, moverUserID, sourceChannelID)
		if err != nil {
			s.logError(models.LogCategoryVoice, &moverUserID, "MoveUser: source channel permission resolve failed", map[string]string{
				"target_user": targetUserID, "source_channel": sourceChannelID, "error": err.Error(),
			})
			return fmt.Errorf("failed to resolve source channel permissions: %w", err)
		}
		if !sourcePerms.Has(models.PermViewChannel) {
			return errNotInVoice
		}
		if !sourcePerms.Has(models.PermMoveMembers) {
			return fmt.Errorf("%w: move members permission required in source channel", pkg.ErrForbidden)
		}
	}

	if sourceChannelID == targetChannelID {
		return fmt.Errorf("%w: user is already in that channel", pkg.ErrBadRequest)
	}

	// Moving someone else stays inside their server. Holding MoveMembers in two servers would
	// otherwise let a moderator pull a member into a channel of a server they never joined.
	if !isSelfMove && channel.ServerID != sourceServerID {
		return fmt.Errorf("%w: cannot move a user to another server's channel", pkg.ErrForbidden)
	}

	if isSelfMove {
		// Self-move: only need voice access in the target channel (no MoveMembers required)
		if !mayEnterVoice(targetPerms) {
			return fmt.Errorf("%w: connect voice permission required in target channel", pkg.ErrForbidden)
		}
	} else {
		if !targetPerms.Has(models.PermMoveMembers) {
			return fmt.Errorf("%w: move members permission required in target channel", pkg.ErrForbidden)
		}
		if !targetPerms.Has(models.PermConnectVoice) {
			return fmt.Errorf("%w: connect voice permission required in target channel", pkg.ErrForbidden)
		}
	}

	// Re-lock and mutate. Re-verify the target is still in the SAME source channel we
	// authorized against — if they left or moved meanwhile, abort (mover can retry).
	s.mu.Lock()
	state, ok = s.states[targetUserID]
	if !ok || state.ChannelID != sourceChannelID {
		s.mu.Unlock()
		return fmt.Errorf("%w: target user is not in a voice channel", pkg.ErrBadRequest)
	}

	sourceServerID = state.ServerID
	targetServerID := channel.ServerID

	// Capture before reassignment to detect the target's 0 → 1 transition.
	targetWasEmpty := s.countInChannelLocked(targetChannelID) == 0

	// The client tears its session down on a move, share included, and its join in the target is a
	// re-assert that changes nothing: a share carried over would stay "live" with no track.
	s.leaveSharesLocked(state, sourceServerID, sourceChannelID)
	state.IsStreaming = false
	state.ShareQuality = ""

	state.ChannelID = targetChannelID
	state.ChannelName = channel.Name
	state.ServerID = targetServerID
	state.MovedIn = !isSelfMove
	delete(s.livekitAbsentSince, targetUserID) // new room — reset LiveKit absence grace

	// The source rooms' passphrases, before an emptied room loses its own: the hand-over seals the
	// target's passphrase with the one the moved user's engine holds.
	sourceKeys := s.channelPassphrasesLocked(sourceChannelID)

	// Kept for the teardown below: once the binding is released nothing else knows which
	// instance the source room was on, and removing from the wrong one leaves a phantom.
	releasedInstance := s.cleanupRoomPassphraseIfEmpty(sourceChannelID)

	// Leave(source) + join(target), each to its own channel's audience. The moved user is still told
	// about the source they just left.
	signedAvatar := s.urlSigner.SignURL(state.AvatarURL)
	s.emitChannelLocked(sourceServerID, sourceChannelID, ws.Event{
		Op: ws.OpVoiceStateUpdate,
		Data: ws.VoiceStateUpdateBroadcast{
			UserID:           state.UserID,
			ChannelID:        sourceChannelID,
			Username:         state.Username,
			DisplayName:      state.DisplayName,
			AvatarURL:        signedAvatar,
			IsServerMuted:    state.IsServerMuted,
			IsServerDeafened: state.IsServerDeafened,
			Action:           "leave",
		},
	}, targetUserID)
	s.emitChannelLocked(targetServerID, targetChannelID, ws.Event{
		Op: ws.OpVoiceStateUpdate,
		Data: ws.VoiceStateUpdateBroadcast{
			UserID:           state.UserID,
			ChannelID:        targetChannelID,
			ChannelName:      channel.Name,
			ServerID:         targetServerID,
			Username:         state.Username,
			DisplayName:      state.DisplayName,
			AvatarURL:        signedAvatar,
			IsMuted:          state.IsMuted,
			IsDeafened:       state.IsDeafened,
			IsStreaming:      state.IsStreaming,
			ShareQuality:     state.ShareQuality,
			IsServerMuted:    state.IsServerMuted,
			IsServerDeafened: state.IsServerDeafened,
			Action:           "join",
		},
	})

	// Timer transitions AFTER the state-update broadcasts — matches the
	// state-update-then-timer ordering of JoinVoice/LeaveVoice so clients
	// process the move (and any ephemeral-chat wipe) before the timer changes.
	if s.countInChannelLocked(sourceChannelID) == 0 {
		s.stopChannelTimerLocked(sourceChannelID, sourceServerID, targetUserID)
	}
	if targetWasEmpty {
		s.startChannelTimerLocked(targetChannelID, targetServerID, time.Now())
	}

	// A move into a channel they cannot see leaves them without its participants; a move out of one
	// leaves them holding them.
	if sourceServerID == targetServerID {
		s.replaceIfHiddenLocked(targetServerID, targetUserID, sourceChannelID, targetChannelID)
	} else {
		s.replaceIfHiddenLocked(sourceServerID, targetUserID, sourceChannelID)
		s.replaceIfHiddenLocked(targetServerID, targetUserID, targetChannelID)
	}

	// Grant one-time permission bypass so the moved user can generate a token
	// for the target channel even without ConnectVoice permission.
	s.forceMoveGrants[targetUserID] = forceMoveGrant{
		channelID: targetChannelID,
		expiresAt: time.Now().Add(30 * time.Second),
	}

	s.moveSeq++
	state.MoveSeq = s.moveSeq

	// Tell client to switch LiveKit rooms, after the events describing the move.
	// The app holding the call switches rooms; another app of the user is not in voice and must not join.
	s.emitToAppLocked(targetServerID, targetUserID, state.OwnerApp, ws.Event{
		Op: ws.OpVoiceForceMove,
		Data: ws.VoiceForceMoveData{
			ChannelID: targetChannelID, ServerID: targetServerID, ChannelName: channel.Name,
			Seq: state.MoveSeq, Handover: true,
		},
	})

	// The instance the moved user is on, bound or just released: the source room may be released
	// meanwhile (its last member leaves), and the courier must still reach it.
	sourceInstance := releasedInstance
	if sourceInstance == "" {
		sourceInstance = s.channelInstances[sourceChannelID]
	}
	courier, start := s.courierForMoveLocked(courierMove{
		seq:         state.MoveSeq,
		userID:      targetUserID,
		username:    state.Username,
		displayName: state.DisplayName,
		source: courierRoom{
			serverID: sourceServerID, channelID: sourceChannelID, instanceID: sourceInstance, keys: sourceKeys,
		},
		target: channel,
	})
	s.mu.Unlock()

	// The moved user's native engine is handed the move wherever it is (voice_move_courier.go).
	if start {
		go s.runCourier(courier)
	}

	log.Printf("[voice] user %s moved user %s from channel %s to %s",
		moverUserID, targetUserID, sourceChannelID, targetChannelID)
	return nil
}

// AdminDisconnectUser force-disconnects a user from voice.
// Requires PermMoveMembers in the target's current channel (same as Discord).
func (s *voiceService) AdminDisconnectUser(ctx context.Context, disconnecterUserID, targetUserID string) error {
	// Snapshot under a brief lock; the permission resolve may hit the DB and must not run under s.mu.
	s.mu.RLock()
	state, ok := s.states[targetUserID]
	if !ok {
		s.mu.RUnlock()
		return fmt.Errorf("%w: target user is not in a voice channel", pkg.ErrBadRequest)
	}
	channelID := state.ChannelID
	s.mu.RUnlock()

	effectivePerms, err := s.permResolver.ResolveChannelPermissions(ctx, disconnecterUserID, channelID)
	if err != nil {
		s.logError(models.LogCategoryVoice, &disconnecterUserID, "AdminDisconnectUser: permission resolve failed", map[string]string{
			"target_user": targetUserID, "channel_id": channelID, "error": err.Error(),
		})
		return fmt.Errorf("failed to resolve permissions: %w", err)
	}
	// A participant of a channel the disconnecter cannot see is, to them, not in voice.
	if !effectivePerms.Has(models.PermViewChannel) {
		return fmt.Errorf("%w: target user is not in a voice channel", pkg.ErrBadRequest)
	}
	if !effectivePerms.Has(models.PermMoveMembers) {
		return fmt.Errorf("%w: move members permission required", pkg.ErrForbidden)
	}

	// Only from the channel the permission was checked against; a target who moved meanwhile is not
	// disconnected from somewhere the mover may hold no rights (they can retry).
	if !s.leaveWhere(targetUserID, models.VoiceEndRemoved, inVoiceChannel(channelID), nil, &ws.Event{Op: ws.OpVoiceForceDisconnect}) {
		return fmt.Errorf("%w: target user is not in a voice channel", pkg.ErrBadRequest)
	}

	log.Printf("[voice] admin %s disconnected user %s from channel %s",
		disconnecterUserID, targetUserID, channelID)
	return nil
}
