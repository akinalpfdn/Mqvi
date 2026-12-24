// Package services — voice token generation.
// LiveKit JWT token creation for voice join and screen share sub-participants.
package services

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"strconv"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/ctxkeys"

	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
)

func (s *voiceService) GenerateToken(ctx context.Context, userID, username, displayName, channelID string) (*models.VoiceTokenResponse, error) {
	return s.RequestVoiceToken(ctx, userID, username, displayName, models.VoiceTokenRequest{ChannelID: channelID})
}

// An auto-rejoin can only resume the named call. With no surviving state
// (e.g. after restart) normal channel permissions are still required.
func (s *voiceService) recoveryLocked(userID string, req models.VoiceTokenRequest, canEnter bool) bool {
	if req.JoinID == "" {
		return req.InstanceID == ""
	}
	if req.InstanceID == "" || req.Preflight {
		return false
	}
	if st := s.states[userID]; st != nil {
		return st.ChannelID == req.ChannelID && st.OwnerApp == req.InstanceID && st.JoinID == req.JoinID && (canEnter || st.MovedIn)
	}
	f, known := s.calls.fate(userID, req.JoinID, time.Now())
	return canEnter && (!known || (f.kind == models.VoiceEndReaped && f.channelID == req.ChannelID && f.ownerApp == req.InstanceID))
}

// A preflight checks the same entry rules without spending a move grant,
// claiming a room or issuing credentials while another call is active.
func (s *voiceService) RequestVoiceToken(ctx context.Context, userID, username, displayName string, req models.VoiceTokenRequest) (*models.VoiceTokenResponse, error) {
	channelID := req.ChannelID
	// A move's hand-over mints the target's token with no request behind it; the region the user's own
	// request came from places an empty target the way their join would have (pickInstance).
	if region, _ := ctx.Value(ctxkeys.ClientRegion).(string); region != models.RegionUnknown {
		s.mu.Lock()
		s.clientRegions[userID] = region
		s.mu.Unlock()
	}

	channel, err := s.channelGetter.GetByID(ctx, channelID)
	if err != nil {
		return nil, err
	}
	if channel.Type != models.ChannelTypeVoice {
		return nil, fmt.Errorf("%w: not a voice channel", pkg.ErrBadRequest)
	}

	// Resolve effective permissions (role base + channel overrides)
	effectivePerms, stamp, err := s.resolveTokenPermissions(ctx, channel.ServerID, userID, channelID)
	if err != nil {
		return nil, fmt.Errorf("failed to resolve channel permissions: %w", err)
	}

	canEnter := mayEnterVoice(effectivePerms)
	if req.JoinID != "" || req.InstanceID != "" {
		s.mu.Lock()
		s.expireReapedCallLocked(userID, req.JoinID)
		allowed := s.recoveryLocked(userID, req, canEnter)
		s.mu.Unlock()
		if !allowed {
			return nil, ErrVoiceJoinRefused
		}
		if !canEnter {
			member, err := s.isServerMember(ctx, channel.ServerID, userID)
			if err != nil {
				return nil, err
			}
			if !member {
				return nil, ErrVoiceJoinRefused
			}
		}
	} else if !canEnter {
		if req.Preflight {
			if !effectivePerms.Has(models.PermViewChannel) {
				return nil, pkg.ErrNotFound
			}
			return nil, pkg.ErrForbidden
		}
		// Check for a one-time force-move grant (admin moved this user here)
		s.mu.Lock()
		grant, hasGrant := s.forceMoveGrants[userID]
		if hasGrant && grant.channelID == channelID && time.Now().Before(grant.expiresAt) {
			delete(s.forceMoveGrants, userID) // consume — single use only
			s.mu.Unlock()
			log.Printf("[voice] force-move grant consumed for user %s in channel %s", userID, channelID)
		} else {
			if hasGrant {
				delete(s.forceMoveGrants, userID) // expired or wrong channel — clean up
			}
			s.mu.Unlock()
			if !effectivePerms.Has(models.PermViewChannel) {
				return nil, pkg.ErrNotFound // a hidden channel answers like a missing one
			}
			return nil, fmt.Errorf("%w: missing voice connect permission", pkg.ErrForbidden)
		}
	}

	// User limit check (0 = unlimited)
	if channel.UserLimit > 0 {
		participants := s.GetChannelParticipants(channelID)
		alreadyIn := false
		for _, p := range participants {
			if p.UserID == userID {
				alreadyIn = true
				break
			}
		}
		if !alreadyIn && len(participants) >= channel.UserLimit {
			return nil, fmt.Errorf("%w: voice channel is full", pkg.ErrBadRequest)
		}
	}

	if req.Preflight {
		return &models.VoiceTokenResponse{CanJoin: true, ChannelID: channelID}, nil
	}

	resp, err := s.issueChannelToken(ctx, userID, username, displayName, channel, effectivePerms, stamp, req.JoinID == "" && !canEnter, false)
	if err != nil {
		return nil, err
	}
	// Before the token is handed out, so before the connect it is for: a running move courier must not
	// mistake the user's own new call for its engine (voice_move_courier.go).
	s.mu.Lock()
	if s.dmCalls[userID] != "" || !s.recoveryLocked(userID, req, canEnter) {
		s.mu.Unlock()
		return nil, ErrVoiceJoinRefused
	}
	// A named continuation supersedes the one-time entry for this move.
	if grant, ok := s.forceMoveGrants[userID]; req.JoinID != "" && ok && grant.channelID == channelID {
		delete(s.forceMoveGrants, userID)
	}
	s.noteOwnJoinLocked(userID, channelID)
	s.mu.Unlock()
	return resp, nil
}

// resolveTokenPermissions resolves the permissions a token is minted with, fresh, and the permission
// stamp read before them; the Speak it carries is recorded in the ledger. A permission change enforced
// after that read makes the token's connection and its join written anew (CheckJoinedParticipant, Join).
func (s *voiceService) resolveTokenPermissions(ctx context.Context, serverID, userID, channelID string) (models.Permission, permissionStamp, error) {
	stamp := s.speaks.stamp(serverID, channelID, userID)
	perms, err := s.permResolver.ResolveChannelPermissionsFresh(ctx, userID, channelID)
	if err != nil {
		return 0, permissionStamp{}, fmt.Errorf("resolve %s in %s: %w", userID, channelID, err)
	}
	s.speaks.record(serverID, channelID, userID, perms, stamp)
	return perms, stamp, nil
}

// issueChannelToken mints the LiveKit token for userID in channel, after the caller has decided they
// may be there: GenerateToken through its permission, grant and limit checks, a move (the courier's
// hand-over, refused once the call has left the target) through MoveUser's authorization. Marks the
// pending join, waits for removals already on their way, and claims the channel's instance.
// effectivePerms and stamp come from resolveTokenPermissions.
func (s *voiceService) issueChannelToken(ctx context.Context, userID, username, displayName string, channel *models.Channel, effectivePerms models.Permission, stamp permissionStamp, viaMove, handOver bool) (*models.VoiceTokenResponse, error) {
	channelID := channel.ID

	// Read before anything is marked or claimed: a store that cannot say which room this channel is
	// in fails the request rather than guessing one (see roomNameFor).
	roomName, err := s.roomNameFor(ctx, channel.ServerID, channelID)
	if err != nil {
		s.logError(models.LogCategoryVoice, &userID, "voice room name unavailable", map[string]string{
			"channel_id": channelID, "error": err.Error(),
		})
		return nil, err
	}

	// The member's stored server mute, read before anything is marked: a token for a muted member
	// carries no microphone, so reconnecting, rejoining, switching channels or a move cannot shed it.
	moderation, err := s.storedModeration(ctx, channel.ServerID, userID)
	if err != nil {
		s.logError(models.LogCategoryVoice, &userID, "voice moderation unavailable", map[string]string{
			"channel_id": channelID, "error": err.Error(),
		})
		return nil, err
	}

	// Marked before the claim, not after. The claim persists a row and the abandoned-binding sweep
	// runs every five seconds; a tick landing in between saw a channel with no participants and
	// nobody connecting, and released a binding whose token had already gone out. Reaching here
	// without voice access means the user was moved here (a force-move grant or a move hand-over).
	if !s.markPendingJoin(channelID, userID, viaMove, &joinToken{serverID: channel.ServerID, moderation: moderation, stamp: stamp, handOver: handOver}) {
		return nil, ErrVoiceJoinRefused
	}
	// Marked, so no new removal starts; one already on its way must not take the new connection.
	s.awaitRemovals(ctx, userID, channelID)

	// Only now. Resolving claims the channel's LiveKit instance on first use — an actual write, to
	// memory and to channel_voice_bindings — and it used to run before any of the checks above. A
	// member without PermConnectVoice could therefore pin a staff-only channel to an instance chosen
	// for their region and then be refused, and the binding outlived the refusal. Everything above
	// this line is read-only; nothing below is reachable without passing it.
	room, err := s.resolveRoomInstance(ctx, channel.ServerID, channelID)
	if err != nil {
		s.logError(models.LogCategoryVoice, &userID, "LiveKit instance unavailable", map[string]string{
			"server_id": channel.ServerID, "error": err.Error(),
		})
		return nil, err
	}

	publish := channelPublishPermission(moderation.ServerMuted, effectivePerms)

	if s.explicitPlatformRooms && room.platformManaged {
		if err := createPlatformRoom(ctx, room, roomName); err != nil {
			return nil, err
		}
	}
	at := auth.NewAccessToken(room.APIKey, room.APISecret)

	grant := &auth.VideoGrant{
		RoomJoin:       true,
		Room:           roomName,
		CanPublish:     &publish.CanPublish,
		CanSubscribe:   &publish.CanSubscribe,
		CanPublishData: &publish.CanPublishData,
	}
	grant.SetCanPublishSources(publish.CanPublishSources)

	participantName := username
	if displayName != "" {
		participantName = displayName
	}

	at.AddGrant(grant).
		SetIdentity(userID).
		SetName(participantName).
		SetValidFor(24 * time.Hour)
	attributes := map[string]string{}
	if !mayEnterVoice(effectivePerms) {
		// Reaching here without voice access means the user was moved here.
		attributes[movedInAttribute] = "1"
	}
	if moderation.ServerDeafened {
		// The native engines silence remote audio from this themselves, even while the page sleeps.
		attributes[serverDeafenedAttribute] = "1"
	}
	if len(attributes) > 0 {
		at.SetAttributes(attributes)
	}

	token, err := at.ToJWT()
	if err != nil {
		s.logError(models.LogCategoryVoice, &userID, "LiveKit JWT generation failed", map[string]string{
			"channel_id": channelID, "error": err.Error(),
		})
		return nil, fmt.Errorf("failed to generate livekit token: %w", err)
	}

	// E2EE: per-room SFrame passphrase (created on first join, reused for session)
	passphrase, err := s.getOrCreateRoomPassphrase(roomName)
	if err != nil {
		return nil, fmt.Errorf("failed to create E2EE passphrase: %w", err)
	}

	moveKey, err := moveKeyFor(s.encryptionKey, userID)
	if err != nil {
		return nil, err
	}

	s.mu.RLock()
	busy := s.dmCalls[userID] != ""
	s.mu.RUnlock()
	if busy {
		return nil, ErrVoiceJoinRefused
	}
	return &models.VoiceTokenResponse{
		Token:          token,
		URL:            room.URL,
		ChannelID:      channelID,
		E2EEPassphrase: passphrase,
		RoomName:       roomName,
		MoveKey:        hex.EncodeToString(moveKey),
	}, nil
}

// logScreenShareRefusal records a screen-share token that was NOT issued, under the `screen_share`
// category. Failures only — a working share writes nothing, so anything in that category is a
// share someone tried and did not get. `reason` is a short stable code, not prose, so the admin
// log can be scanned by cause.
func (s *voiceService) logScreenShareRefusal(level models.LogLevel, userID, channelID, reason string, extra map[string]string) {
	if s.appLogger == nil {
		return
	}
	metadata := map[string]string{"reason": reason, "channel_id": channelID}
	for k, v := range extra {
		metadata[k] = v
	}
	s.appLogger.Log(level, models.LogCategoryScreenShare, &userID, nil, "screen share token refused: "+reason, metadata)
}

// RecordScreenShareStop notes a share that ended without the stop button. Same `screen_share`
// category: from the operator's side it is still "someone tried to share and did not get it".
// The duration is in the message, not only the metadata: a sub-second share is the bug, and the
// log list is scanned by eye.
//
// One case is not a failure: a share that ran a while and then ended with its source is someone
// closing the window or game they were sharing. That is recorded at Info, so Warn holds only what
// is worth reading — see models.ScreenShareShortLivedMs.
func (s *voiceService) RecordScreenShareStop(userID, channelID, engine, reason, detail string, aliveMs int64) {
	if s.appLogger == nil {
		return
	}
	metadata := map[string]string{
		"reason":     reason,
		"engine":     engine,
		"channel_id": channelID,
		"alive_ms":   strconv.FormatInt(aliveMs, 10),
	}
	if detail != "" {
		metadata["detail"] = detail
	}
	if reason == "track_ended" && aliveMs >= models.ScreenShareShortLivedMs {
		s.appLogger.Log(models.LogLevelInfo, models.LogCategoryScreenShare, &userID, nil,
			fmt.Sprintf("screen share ended with its source after %dms", aliveMs), metadata)
		return
	}
	s.appLogger.Log(models.LogLevelWarn, models.LogCategoryScreenShare, &userID, nil,
		fmt.Sprintf("screen share stopped by itself: %s after %dms", reason, aliveMs), metadata)
}

// RecordScreenShareFallback notes that a client asked for the native capture path and ended up on
// the browser one. Filed under the same `screen_share` category as a refused token, because from
// the operator's side they are the same question — "who tried to share and did not get what they
// picked" — and a refusal often causes the fallback that follows it.
//
// Warn, not Error: the user is still sharing. Something worked.
func (s *voiceService) RecordScreenShareFallback(userID, channelID, engine, reason, detail string) {
	extra := map[string]string{"fell_back_to": "sharp", "engine": engine}
	if detail != "" {
		extra["detail"] = detail
	}
	if s.appLogger != nil {
		metadata := map[string]string{"reason": reason, "channel_id": channelID}
		for k, v := range extra {
			metadata[k] = v
		}
		s.appLogger.Log(models.LogLevelWarn, models.LogCategoryScreenShare, &userID,
			nil, screenShareFallbackMessage(engine)+reason, metadata)
	}
}

// screenShareFallbackMessage names what fell back, so the two engines read apart in the log. The
// smooth wording is unchanged from before the engine field existed.
func screenShareFallbackMessage(engine string) string {
	if engine == "sharp_hdr" {
		return "hdr sharp capture fell back to the browser: "
	}
	return "smooth capture fell back to sharp: "
}

// RecordNoiseReductionFailure notes that a mic denoiser could not be attached on a client.
//
// Warn rather than error even for a full attach failure: the call itself carries on, the user is
// simply unfiltered. Error level is for things that stop someone using the app.
func (s *voiceService) RecordNoiseReductionFailure(userID, channelID, engine, reason, detail string) {
	if s.appLogger == nil {
		return
	}
	metadata := map[string]string{
		"reason":     reason,
		"engine":     engine,
		"channel_id": channelID,
	}
	if detail != "" {
		metadata["detail"] = detail
	}
	// Says which engine in the message, not just the metadata: the log list is scanned by eye, and
	// "gtcrn" vs "rnnoise" is the first thing that narrows a report.
	s.appLogger.Log(models.LogLevelWarn, models.LogCategoryNoiseReduction, &userID,
		nil, "noise reduction "+engine+" failed to attach: "+reason, metadata)
}

// GenerateScreenShareToken generates a LiveKit token for the iOS native screen share connection.
// The identity is "{userID}_ss" so it joins the same room as a separate participant
// that only publishes the screen share track. The main JS SDK connection stays active for voice.
func (s *voiceService) GenerateScreenShareToken(ctx context.Context, userID, username, displayName, channelID string) (*models.VoiceTokenResponse, error) {
	channel, err := s.channelGetter.GetByID(ctx, channelID)
	if err != nil {
		s.logScreenShareRefusal(models.LogLevelWarn, userID, channelID, "channel_lookup_failed", map[string]string{"error": err.Error()})
		return nil, err
	}
	if channel.Type != models.ChannelTypeVoice {
		s.logScreenShareRefusal(models.LogLevelWarn, userID, channelID, "not_a_voice_channel", map[string]string{"type": string(channel.Type)})
		return nil, fmt.Errorf("%w: not a voice channel", pkg.ErrBadRequest)
	}

	// User must already be in this voice channel to screen share
	s.mu.RLock()
	state, inVoice := s.states[userID]
	s.mu.RUnlock()
	if !inVoice || state.ChannelID != channelID {
		// Split the two cases: "in no voice channel at all" and "in a different one" fail the same
		// check but mean different things — the second is a real client/server divergence.
		extra := map[string]string{"in_voice": "false"}
		if inVoice {
			extra["in_voice"] = "true"
			extra["state_channel_id"] = state.ChannelID
		}
		s.logScreenShareRefusal(models.LogLevelWarn, userID, channelID, "not_in_voice_channel", extra)
		return nil, fmt.Errorf("%w: must be in the voice channel to screen share", pkg.ErrBadRequest)
	}

	// Same screen-share gate as the main voice token (Speak). Stream is not checked: the
	// everyone role does not carry it and the browser share path does not enforce it either.
	perms, err := s.permResolver.ResolveChannelPermissions(ctx, userID, channelID)
	if err != nil {
		s.logScreenShareRefusal(models.LogLevelError, userID, channelID, "permission_resolve_failed", map[string]string{"error": err.Error()})
		return nil, fmt.Errorf("failed to resolve channel permissions: %w", err)
	}
	if !perms.Has(models.PermSpeak) {
		s.logScreenShareRefusal(models.LogLevelWarn, userID, channelID, "no_speak_permission", nil)
		return nil, fmt.Errorf("%w: missing speak permission for this channel", pkg.ErrForbidden)
	}

	// Follows the binding rather than claiming one. The sub-participant joins a room that already
	// exists — the sharer is in it — so this is not a first join, and claiming here would pick an
	// instance from a request that carries no region (the screen-share handler sets none), pinning
	// the channel to somewhere the voice call is not.
	room, err := s.boundRoomInstance(ctx, channelID)
	if err != nil {
		reason := "livekit_instance_missing"
		if errors.Is(err, errChannelNotBound) {
			reason = "channel_not_bound"
		}
		s.logScreenShareRefusal(models.LogLevelError, userID, channelID, reason, map[string]string{"server_id": channel.ServerID, "error": err.Error()})
		return nil, err
	}

	canPublish := true
	canSubscribe := false   // screen share participant doesn't need to subscribe
	canPublishData := false // no data channel needed

	roomName, err := s.roomNameFor(ctx, channel.ServerID, channelID)
	if err != nil {
		s.logScreenShareRefusal(models.LogLevelError, userID, channelID, "room_name_unavailable", map[string]string{"server_id": channel.ServerID, "error": err.Error()})
		return nil, err
	}

	s.awaitRemovals(ctx, userID, channelID) // of an earlier share, or of the user before they came back

	at := auth.NewAccessToken(room.APIKey, room.APISecret)

	grant := &auth.VideoGrant{
		RoomJoin:       true,
		Room:           roomName,
		CanPublish:     &canPublish,
		CanSubscribe:   &canSubscribe,
		CanPublishData: &canPublishData,
	}
	// A screen-share identity publishes the screen and its audio, nothing else. Without this it could
	// publish a microphone track — a second voice that skips Speak and server-mute on the main one.
	grant.SetCanPublishSources(screenShareSources())

	// Identity suffix "_ss" marks this as a screen share sub-participant
	ssIdentity := userID + "_ss"
	participantName := username + " (Screen)"
	if displayName != "" {
		participantName = displayName + " (Screen)"
	}

	at.AddGrant(grant).
		SetIdentity(ssIdentity).
		SetName(participantName).
		SetValidFor(4 * time.Hour)
	if state.MovedIn {
		// The share is judged by its owner; it carries the owner's mark for when the owner's own
		// participant is gone from the listing.
		at.SetAttributes(map[string]string{movedInAttribute: "1"})
	}

	token, err := at.ToJWT()
	if err != nil {
		s.logScreenShareRefusal(models.LogLevelError, userID, channelID, "jwt_sign_failed", nil)
		return nil, fmt.Errorf("failed to generate screen share token: %w", err)
	}

	passphrase, err := s.getOrCreateRoomPassphrase(roomName)
	if err != nil {
		// The client refuses a token with no passphrase, so this reads to the user as a plain
		// failure to start — worth seeing here rather than only in the client's console.
		s.logScreenShareRefusal(models.LogLevelError, userID, channelID, "passphrase_failed", nil)
		return nil, fmt.Errorf("failed to create E2EE passphrase: %w", err)
	}

	s.mu.RLock()
	busy := s.dmCalls[userID] != ""
	s.mu.RUnlock()
	if busy {
		return nil, ErrVoiceJoinRefused
	}
	return &models.VoiceTokenResponse{
		Token:          token,
		URL:            room.URL,
		ChannelID:      channelID,
		E2EEPassphrase: passphrase,
	}, nil
}

// screenShareSources is everything the "_ss" sub-participant may publish. The desktop helper, iOS
// broadcast extension and Android MediaProjection paths all publish only SCREEN_SHARE.
func screenShareSources() []livekit.TrackSource {
	return []livekit.TrackSource{livekit.TrackSource_SCREEN_SHARE, livekit.TrackSource_SCREEN_SHARE_AUDIO}
}
