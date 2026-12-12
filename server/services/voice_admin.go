// Package services — admin voice operations: server mute/deafen, move, disconnect.
// All paths resolve channel permissions (PermMuteMembers / PermDeafenMembers /
// PermMoveMembers) before mutating state.
package services

import (
	"context"
	"fmt"
	"log"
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
// deafen. Each call reads the row and sets it on the session under moderationMu, so the last call to run
// sets the latest committed write: a moderator's write is followed by its own call, and a join that read
// an older row before inserting its session calls again. The SFU write and the broadcast follow outside
// the lock. An unreadable row is an error, not "neither".
func (s *voiceService) SyncVoiceModeration(ctx context.Context, serverID, userID string) error {
	s.moderationMu.Lock()
	m, err := s.storedModeration(ctx, serverID, userID)
	if err != nil {
		s.moderationMu.Unlock()
		return err
	}
	channelID, changed := s.setVoiceModeration(serverID, userID, m)
	s.moderationMu.Unlock()
	if changed {
		s.publishVoiceModeration(ctx, serverID, channelID, userID)
	}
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

// applyVoiceModeration sets the flags on the user's voice session and publishes them (SyncVoiceModeration
// without the store read).
func (s *voiceService) applyVoiceModeration(ctx context.Context, serverID, userID string, m models.VoiceModeration) {
	if channelID, changed := s.setVoiceModeration(serverID, userID, m); changed {
		s.publishVoiceModeration(ctx, serverID, channelID, userID)
	}
}

// setVoiceModeration copies the flags onto the user's voice session, if they are in voice in that server
// and a flag differs; returns the session's channel.
func (s *voiceService) setVoiceModeration(serverID, userID string, m models.VoiceModeration) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	state, ok := s.states[userID]
	if !ok || state.ServerID != serverID ||
		(state.IsServerMuted == m.ServerMuted && state.IsServerDeafened == m.ServerDeafened) {
		return "", false
	}
	state.IsServerMuted = m.ServerMuted
	state.IsServerDeafened = m.ServerDeafened
	return state.ChannelID, true
}

// publishVoiceModeration writes the session's flags to the user's participant, then tells the channel.
// The participant first: on unmute the mic permission is back before the honest client, told by the
// broadcast, republishes. The native engines apply a server deafen themselves from their attribute (the
// page may sleep); browsers from the broadcast. The broadcast is the session as it is once the write is
// done, so two moderators' changes published in either order end on the latest. MUST NOT be called under s.mu.
func (s *voiceService) publishVoiceModeration(ctx context.Context, serverID, channelID, userID string) {
	s.participants.SyncWait(ctx, serverID, channelID, userID)

	s.mu.RLock()
	state, ok := s.states[userID]
	if !ok || state.ServerID != serverID || state.ChannelID != channelID {
		// Left or moved since: their leave or join told the channels, flags included.
		s.mu.RUnlock()
		return
	}
	broadcast := s.stateUpdateBroadcast(state)
	participants := s.participantsLocked(channelID)
	s.mu.RUnlock()

	// Queued outside s.mu, so a later event for this user can be delivered first; the client applies
	// "update" only to a user it still has, so a stale one after a leave is a no-op.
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

// serverDeafenedAttribute marks a participant the server keeps deafened (voice_moderation). Only the server
// writes participant attributes (tokens grant no CanUpdateOwnMetadata); the native engines read their own
// and silence remote audio while it is "1", so a lift reaches them while the page sleeps. The same key is
// SERVER_DEAFENED_ATTRIBUTE in VoiceEngine.kt and serverDeafenedAttribute in NativeVoicePlugin.swift.
const serverDeafenedAttribute = "mqvi.server_deafened"

// serverDeafenAttributes sets (or, empty, deletes in LiveKit) serverDeafenedAttribute.
func serverDeafenAttributes(deafened bool) map[string]string {
	value := ""
	if deafened {
		value = "1"
	}
	return map[string]string{serverDeafenedAttribute: value}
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
