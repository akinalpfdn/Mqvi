// Package services — voice channel join/leave/update and state queries.
// Owns the central `states` map lifecycle; all mutations happen here or in
// voice_admin.go. Lock discipline: every state mutation is bracketed by s.mu.
package services

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/ws"
)

// emitChannelLocked queues a voice event about channelID. Its participants are read now, under
// s.mu, so the event reaches exactly who was in the channel when it happened, whether or not they
// can see it; also adds users told regardless — the subject of a leave is no longer a participant.
// Members who can see the channel are resolved by the egress worker. No-op on an empty serverID so
// malformed state cannot reach the wrong audience.
func (s *voiceService) emitChannelLocked(serverID, channelID string, event ws.Event, also ...string) {
	if serverID == "" {
		return
	}
	s.egress.channelEvent(serverID, channelID, append(s.participantsLocked(channelID), also...), event)
}

// emitToAppLocked queues a signal for one app of a user — the app holding the call it is about — in
// order with the server's voice events. An empty app reaches all of the user's connections.
func (s *voiceService) emitToAppLocked(serverID, userID, app string, event ws.Event) {
	if serverID == "" {
		return
	}
	s.egress.toApp(serverID, userID, app, event)
}

// sameApp reports whether app may act on a call owned by owner: the same running app, or either side
// unnamed (a client from before ownership, which keeps the rules it had).
func sameApp(owner, app string) bool {
	return owner == "" || app == "" || owner == app
}

// replaceIfHiddenLocked resyncs userID's view of serverID when they joined or left one of
// channelIDs without being able to see it. Caller holds s.mu (read or write).
func (s *voiceService) replaceIfHiddenLocked(serverID, userID string, channelIDs ...string) {
	if serverID == "" {
		return
	}
	s.egress.replaceIfHidden(serverID, userID, channelIDs, s.serverSnapshotLocked(serverID))
}

func (s *voiceService) participantsLocked(channelID string) []string {
	var ids []string
	for uid, st := range s.states {
		if st.ChannelID == channelID {
			ids = append(ids, uid)
		}
	}
	return ids
}

// serverSnapshotLocked copies serverID's voice states and the timers of their channels.
func (s *voiceService) serverSnapshotLocked(serverID string) voiceSnapshot {
	snap := voiceSnapshot{timers: make(map[string]int64)}
	for _, st := range s.states {
		if st.ServerID != serverID {
			continue
		}
		snap.states = append(snap.states, *st)
		if t, ok := s.channelStartedAt[st.ChannelID]; ok {
			snap.timers[st.ChannelID] = t.UnixMilli()
		}
	}
	return snap
}

func (s *voiceService) JoinVoice(join ws.VoiceJoin) error {
	req := joinAttempt{
		userID: join.UserID, username: join.Username, displayName: join.DisplayName, avatarURL: join.AvatarURL,
		channelID: join.ChannelID, isMuted: join.IsMuted, isDeafened: join.IsDeafened,
		activityKey: join.ActivityKey, app: join.App, intent: join.Intent, joinID: join.JoinID, reply: join.Reply,
	}
	s.mu.Lock()
	if s.dmCalls[req.userID] != "" {
		s.mu.Unlock()
		return ErrVoiceJoinRefused
	}
	now := time.Now()
	s.recoverActivityLocked(join, now)
	req.gen = s.beginJoinLocked(req, now)
	s.mu.Unlock()
	if req.gen == 0 {
		return nil
	}
	return s.runJoin(req, 0)
}

// join decides and applies a voice join. attempt counts the background tries of a deferred join, 0
// for the websocket's own. Returns the channel's server once the channel could be read.
func (s *voiceService) join(req joinAttempt, attempt int) (string, error) {
	userID, username, displayName, avatarURL := req.userID, req.username, req.displayName, req.avatarURL
	channelID := req.channelID

	// avatarURL is the raw, unsigned URL from the DB. We store it unsigned in
	// VoiceState (which lives as long as the user is in voice — could be hours)
	// and re-sign at every broadcast egress. Storing an already-signed URL would
	// expire mid-session and serve 401s to anyone who joined later via voice_states_sync.
	signedAvatar := s.urlSigner.SignURL(avatarURL)

	// Already in this channel: the websocket re-asserting it after a reconnect, which needs no
	// authorization, so none is read. Checked again under the lock below.
	alreadyHere := s.isInChannel(userID, channelID)

	// Resolve channel's parent server before locking — all voice broadcasts are server-scoped. A
	// read that fails is not a missing channel: the join is tried again (deferJoin).
	channel, err := s.channelGetter.GetByID(context.Background(), channelID)
	if errors.Is(err, pkg.ErrNotFound) {
		return "", fmt.Errorf("%w: channel not found: %w", ErrVoiceJoinRefused, pkg.ErrNotFound)
	}
	if err != nil {
		return "", s.deferJoin(req, attempt, fmt.Errorf("read channel: %w", err))
	}
	serverID := channel.ServerID

	// The member's server mute / deafen, read before the lock (a database read). A row that cannot be
	// read is not "neither": the join is tried again rather than letting a muted member back unmuted.
	moderation, err := s.storedModeration(context.Background(), serverID, userID)
	if err != nil {
		return serverID, s.deferJoin(req, attempt, err)
	}

	// Resolved before the lock: the permission lookup may hit the database.
	decision, authErr := joinAllowed, error(nil)
	if !alreadyHere {
		decision, authErr = s.joinAuthorized(req, channel)
	}

	var oldChannelID string
	var oldServerID string
	// The instance the old channel was released from, needed by the phantom teardown below.
	var releasedInstance string
	var left *models.VoiceState // the call this join ended elsewhere, and why
	var leftWhy leaveWhy

	s.mu.Lock()

	// Decided on the state as it is now, under the lock. Being in this channel already is the WS
	// reconnect re-assert and passes; anything else is a new join and needs authorization.
	if current := s.states[userID]; alreadyHere && (current == nil || current.ChannelID != channelID) {
		// Left, moved or removed since the check above: a new join after all, so it is authorized
		// now, and decided on the state as it is then.
		s.mu.Unlock()
		decision, authErr = s.joinAuthorized(req, channel)
		s.mu.Lock()
	}
	s.expireReapedCallLocked(userID, req.joinID)
	// Reads above release mu. An intervening leave, DM or newer join wins,
	// even if that join has already finished by the time this one returns.
	current, ok := s.joinAttempts[userID]
	if !ok || current.gen != req.gen {
		s.mu.Unlock()
		return serverID, nil
	}
	req = current
	existing, inVoice := s.states[userID]
	sameChannel := inVoice && existing.ChannelID == channelID
	if s.dmCalls[userID] != "" {
		s.mu.Unlock()
		return serverID, ErrVoiceJoinRefused
	}
	if s.settleJoinLocked(req, serverID) {
		s.mu.Unlock()
		return serverID, nil
	}
	if !sameChannel {
		switch decision {
		case joinRefused:
			s.mu.Unlock()
			log.Printf("[voice] join refused user=%s channel=%s (no token issued, no connect permission)", userID, channelID)
			return serverID, ErrVoiceJoinRefused
		case joinUnknown:
			s.mu.Unlock()
			return serverID, s.deferJoin(req, attempt, authErr)
		}
	}

	// Commit under the same lock as the generation check. Later I/O cannot be canceled.
	s.cancelJoinAttemptLocked(userID)

	// Leave current channel if in one
	if existing, ok := s.states[userID]; ok {
		oldChannelID = existing.ChannelID
		oldServerID = existing.ServerID

		// Another app of the user joins the channel this one is in: the call changes hands in place.
		// Only on an explicit join — a client that sends no intent keeps the silent refresh it had.
		if oldChannelID == channelID && !sameApp(existing.OwnerApp, req.app) && req.intent == ws.VoiceIntentJoin {
			wasStreaming := existing.IsStreaming
			s.takeOverLocked(existing, req, serverID)
			write := s.takeJoinTokenLocked(serverID, channelID, userID, sessionFlags(existing), false)
			s.ackJoinLocked(serverID, req)
			s.mu.Unlock()
			if write {
				s.participants.Sync(serverID, channelID, userID)
			}
			// The new app connects under the same identity, so only the old app's share goes.
			if wasStreaming {
				go s.removeScreenShareFromLiveKit(serverID, channelID, userID)
			}
			log.Printf("[voice] call taken over user=%s channel=%s by another app", userID, channelID)
			s.joined(userID, serverID)
			return serverID, nil
		}

		// Same-channel rejoin (WS reconnect) — refresh state with no join or leave, so no false sounds.
		if oldChannelID == channelID {
			flagsChanged := s.refreshOwnerLocked(existing, req)
			write := s.takeJoinTokenLocked(serverID, channelID, userID, sessionFlags(existing), false)
			s.mu.Unlock()
			if write {
				s.participants.Sync(serverID, channelID, userID)
			}
			log.Printf("[voice] same-channel rejoin user=%s channel=%s (flags changed: %t)", userID, channelID, flagsChanged)
			s.joined(userID, serverID)
			return serverID, nil
		}

		// Another app of the user joins elsewhere — a client before ownership too: the app that held
		// the call is told first, in the old server's order, then the call ends there as any leave does.
		left, leftWhy = existing, leaveWhy{reason: models.VoiceLeaveChannelSwitch}
		if existing.OwnerApp != "" && existing.OwnerApp != req.app {
			s.emitToAppLocked(oldServerID, userID, existing.OwnerApp, ws.Event{
				Op: ws.OpVoiceReplaced, Data: ws.VoiceReplacedData{ChannelID: oldChannelID, JoinID: existing.JoinID},
			})
			s.calls.recordFate(userID, existing.JoinID, fateReplaced, time.Now())
			leftWhy.reason = models.VoiceLeaveOtherDevice
		}
		releasedInstance = s.removeVoiceStateLocked(existing, "")
	}

	// The websocket join landed, so the token-time marker (or a deferred join's) has done its job. What
	// its token carries tells whether the participant needs writing (below); with none to tell, it does.
	write := s.takeJoinTokenLocked(serverID, channelID, userID, moderation, true)

	// Capture before insertion so we can detect the 0 → 1 transition.
	newChannelWasEmpty := s.countInChannelLocked(channelID) == 0

	s.states[userID] = &models.VoiceState{
		MovedIn:          decision == joinMoved,
		UserID:           userID,
		ChannelID:        channelID,
		ChannelName:      channel.Name,
		ServerID:         serverID,
		Username:         username,
		DisplayName:      displayName,
		AvatarURL:        avatarURL, // unsigned — see comment above
		IsMuted:          req.isMuted,
		IsDeafened:       req.isDeafened,
		IsServerMuted:    moderation.ServerMuted,
		IsServerDeafened: moderation.ServerDeafened,
		LastActivity:     s.calls.startCall(userID, req.joinID, time.Now()),
		OwnerApp:         req.app,
		JoinID:           req.joinID,
	}
	delete(s.livekitAbsentSince, userID) // fresh session — reset LiveKit absence grace

	s.emitChannelLocked(serverID, channelID, ws.Event{
		Op: ws.OpVoiceStateUpdate,
		Data: ws.VoiceStateUpdateBroadcast{
			UserID:           userID,
			ChannelID:        channelID,
			ChannelName:      channel.Name,
			ServerID:         serverID,
			Username:         username,
			DisplayName:      displayName,
			AvatarURL:        signedAvatar,
			IsMuted:          req.isMuted,
			IsDeafened:       req.isDeafened,
			IsServerMuted:    moderation.ServerMuted,
			IsServerDeafened: moderation.ServerDeafened,
			Action:           "join",
		},
	})

	if newChannelWasEmpty {
		s.startChannelTimerLocked(channelID, serverID, time.Now())
	}

	// A force-moved user may be in a channel they cannot see: they hold none of its participants.
	s.replaceIfHiddenLocked(serverID, userID, channelID)
	s.ackJoinLocked(serverID, req)

	s.mu.Unlock()

	if left != nil {
		s.logLeave(left, leftWhy)
	}

	// Remove phantom participant from old LiveKit room (best-effort, outside lock).
	// Use oldServerID — the phantom is in the OLD channel's room, which may be on a
	// different server than the one just joined.
	if oldChannelID != "" && oldChannelID != channelID {
		go s.removeParticipantFromLiveKit(oldServerID, oldChannelID, userID, releasedInstance)
	}

	if write {
		s.participants.Sync(serverID, channelID, userID)
	}

	// A moderator's write between the read above and the insert found no session to follow. Read
	// again now that the session exists; any later write is followed by the moderator's own sync.
	if fresh, readErr := s.storedModeration(context.Background(), serverID, userID); readErr != nil || fresh != moderation {
		// Not on the websocket's read loop: the sync waits for the SFU write.
		go s.resyncModerationAfterJoin(serverID, channelID, userID)
	}

	log.Printf("[voice] user %s joined channel %s", userID, channelID)
	s.joined(userID, serverID)
	return serverID, nil
}

// resyncModerationAfterJoin is the join's SyncVoiceModeration, bounded in time; it ends with the sync.
func (s *voiceService) resyncModerationAfterJoin(serverID, channelID, userID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := s.SyncVoiceModeration(ctx, serverID, userID); err != nil {
		s.logError(models.LogCategoryVoice, &userID, "join: voice moderation not re-applied", map[string]string{
			"channel_id": channelID, "error": err.Error(),
		})
	}
}

// settleJoinLocked answers a waiting join whose call another app took over, or was moved or ended meanwhile,
// and drops it; false when the join is still to be decided. Caller holds s.mu.
func (s *voiceService) settleJoinLocked(req joinAttempt, serverID string) bool {
	existing, inVoice := s.states[req.userID]
	// A lost acknowledgement can make a retry look like a fresh explicit join.
	// The replacement event targets the whole app, so never send it to the current owner.
	fate, known := s.calls.fate(req.userID, req.joinID, time.Now())
	stale := known && inVoice && existing.JoinID != req.joinID
	if stale && existing.OwnerApp == req.app {
		s.cancelJoinAttemptLocked(req.userID)
		return true
	}
	takenOver := stale || (!inVoice && fate.kind == fateReplaced)
	if takenOver || (req.intent == ws.VoiceIntentReassert && inVoice && !sameApp(existing.OwnerApp, req.app)) {
		s.cancelJoinAttemptLocked(req.userID)
		s.replyToJoinLocked(serverID, req, ws.OpVoiceReplaced)
		log.Printf("[voice] join refused user=%s channel=%s: the call belongs to another app", req.userID, req.channelID)
		return true
	}
	sameChannel := inVoice && existing.ChannelID == req.channelID
	if !sameChannel && s.answerKnownJoinLocked(existing, inVoice, req, serverID) {
		s.cancelJoinAttemptLocked(req.userID)
		log.Printf("[voice] join refused user=%s channel=%s: the call was moved or ended meanwhile", req.userID, req.channelID)
		return true
	}
	return false
}

// answerKnownJoinLocked answers a join naming the user's call while it is elsewhere: moved (the app
// follows) or ended on purpose (it stays ended). Caller holds s.mu.
func (s *voiceService) answerKnownJoinLocked(existing *models.VoiceState, inVoice bool, req joinAttempt, serverID string) bool {
	if inVoice {
		if !sameJoin(existing.JoinID, req.joinID) {
			return false
		}
		s.emitToAppLocked(existing.ServerID, req.userID, req.app, ws.Event{
			Op: ws.OpVoiceForceMove,
			// While a courier is handing the move to the app's engine, the app waits for it as for the move
			// itself: an engine that reported an earlier move joined it while the courier carried it on, and
			// a page moving the call itself cut that hand-over (measured on Android 2026-12-12).
			Data: ws.VoiceForceMoveData{
				ChannelID: existing.ChannelID, ServerID: existing.ServerID, ChannelName: existing.ChannelName,
				Seq: existing.MoveSeq, Handover: s.couriers[req.userID] != nil,
			},
		})
		return true
	}
	f, ok := s.calls.fate(req.userID, req.joinID, time.Now())
	if !ok || (f.kind != models.VoiceEndLeft && f.kind != models.VoiceEndRemoved) {
		return false
	}
	if f.afk != nil {
		s.sendJoinEventLocked(serverID, req, ws.Event{Op: ws.OpVoiceAFKKick, Data: *f.afk})
	} else {
		s.replyToJoinLocked(serverID, req, ws.OpVoiceForceDisconnect)
	}
	return true
}

// ackJoinLocked tells the app its join was applied: until then it re-sends the join on a reconnect, as
// a join sent into a dead socket never arrived. Caller holds s.mu.
func (s *voiceService) ackJoinLocked(serverID string, req joinAttempt) {
	// A subsequent move can reuse this courier before it observes callJoinedAnew.
	// Only consume the protection for the channel that actually landed.
	if c := s.couriers[req.userID]; c != nil && c.ownJoinChannel == req.channelID {
		c.ownJoinAt = time.Time{}
		c.ownJoinChannel = ""
	}
	if req.app == "" || req.joinID == "" {
		return
	}
	if st := s.states[req.userID]; st != nil && st.OwnerApp == req.app && st.JoinID == req.joinID {
		if st.ActivityKey != req.activityKey {
			st.LastNativeSpeech = time.Time{}
		}
		st.ActivityKey = req.activityKey
	}
	s.emitToAppLocked(serverID, req.userID, req.app, ws.Event{
		Op: ws.OpVoiceJoined, Data: ws.VoiceJoinedData{ChannelID: req.channelID, JoinID: req.joinID},
	})
}

// sameJoin reports whether a re-assert naming joinID is about the call started by callJoinID. A call
// with no id was joined by a client before ownership, and is no named app's; a re-assert with none
// cannot say, and is applied as the join it may be, as before join ids.
func sameJoin(callJoinID, joinID string) bool {
	return joinID != "" && callJoinID == joinID
}

// refreshOwnerLocked applies a live reconnect without touching another app's pending token.
func (s *voiceService) refreshOwnerLocked(existing *models.VoiceState, req joinAttempt) bool {
	if existing.OwnerApp == "" {
		existing.OwnerApp = req.app
	}
	// The owning app's mute and deafen are what it does now: a change it made while its socket was
	// down was dropped (measured 2026-12-13: a mic turned on right after resume stayed shown off).
	// Another app's no-intent re-register keeps the silent refresh it had (UpdateStateFrom's rule).
	flagsChanged := sameApp(existing.OwnerApp, req.app) &&
		(existing.IsMuted != req.isMuted || existing.IsDeafened != req.isDeafened)
	if flagsChanged {
		existing.IsMuted = req.isMuted
		existing.IsDeafened = req.isDeafened
	}
	if req.joinID != "" {
		// Retrying a lost acknowledgement or reasserting the call proves
		// connectivity, not user activity. A fresh join gets its own clock.
		if req.joinID != existing.JoinID && req.intent == ws.VoiceIntentJoin {
			existing.MovedIn = false
			existing.LastActivity = time.Now()
		}
		existing.JoinID = req.joinID
	}
	existing.Username = req.username
	existing.DisplayName = req.displayName
	existing.AvatarURL = req.avatarURL
	// Rejoin is a sign of life (F5 / WS reconnect re-assert) — reset the
	// LiveKit absence grace so a stale timestamp can't cause a short-grace
	// reap before the client re-establishes its SFU connection.
	delete(s.livekitAbsentSince, req.userID)
	s.ackJoinLocked(existing.ServerID, req)
	if flagsChanged {
		s.emitStateUpdateLocked(existing)
	}
	return flagsChanged
}

// takeOverLocked hands the call to req's app in place: the old app's mute, deafen and share go with it,
// server mute and deafen stay, and the channel sees one update. Caller holds s.mu.
func (s *voiceService) takeOverLocked(state *models.VoiceState, req joinAttempt, serverID string) {
	oldApp := state.OwnerApp
	s.emitToAppLocked(serverID, state.UserID, oldApp, ws.Event{
		Op: ws.OpVoiceReplaced, Data: ws.VoiceReplacedData{ChannelID: state.ChannelID, JoinID: state.JoinID},
	})
	// A reloaded page recovering the call keeps its join id: the same call, nothing replaced.
	if state.JoinID != req.joinID {
		s.calls.recordFate(state.UserID, state.JoinID, fateReplaced, time.Now())
		s.logLeave(state, leaveWhy{reason: models.VoiceLeaveTakenOver})
		state.LastActivity = time.Now()
	}
	s.leaveSharesLocked(state, serverID, state.ChannelID)

	// A move applies only to the call and app that received it.
	state.MovedIn = false
	state.ActivityKey = ""
	state.LastNativeSpeech = time.Time{}
	state.OwnerApp = req.app
	state.JoinID = req.joinID
	state.Username = req.username
	state.DisplayName = req.displayName
	state.AvatarURL = req.avatarURL
	state.IsMuted = req.isMuted
	state.IsDeafened = req.isDeafened
	state.IsStreaming = false
	state.IsCameraOn = false
	state.ShareQuality = ""
	delete(s.livekitAbsentSince, state.UserID) // the new app is connecting now

	s.emitChannelLocked(serverID, state.ChannelID, ws.Event{Op: ws.OpVoiceStateUpdate, Data: s.stateUpdateBroadcast(state)})
}

// joined runs the join callback, outside s.mu.
func (s *voiceService) joined(userID, serverID string) {
	if s.onJoined != nil {
		s.onJoined(userID, serverID)
	}
}

// LeaveVoice ends the call the app holds that the leave names — by JoinID (it follows a move), else by
// ChannelID — once per LeaveID: a leave arriving late must not end a call made since.
func (s *voiceService) LeaveVoice(leave ws.VoiceLeave) bool {
	s.mu.Lock()
	if !s.calls.firstSightOfLeave(leave.UserID, leave.LeaveID, time.Now()) {
		s.mu.Unlock()
		return false
	}
	s.cancelJoinAttemptOfLocked(leave.UserID, leave.App, leave.JoinID)
	s.mu.Unlock()
	left := s.leaveWhere(leave.UserID, models.VoiceEndLeft, func(st *models.VoiceState) bool {
		if !sameApp(st.OwnerApp, leave.App) {
			return false
		}
		if leave.JoinID != "" {
			return st.JoinID == leave.JoinID
		}
		return leave.ChannelID == "" || st.ChannelID == leave.ChannelID
	}, nil, nil, appLeave(leave.Reason))
	if !left && (leave.ChannelID != "" || leave.JoinID != "") {
		log.Printf("[voice] leave ignored user=%s channel=%s: not this app's call", leave.UserID, leave.ChannelID)
	}
	return left
}

// VoiceSelf is userID's call as app, holding the call joinID, sees it. A call taken over is the other
// app's even after it left; an unowned call (a client before ownership) is never a named app's.
func (s *voiceService) VoiceSelf(userID, app, joinID string) models.VoiceSelf {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.expireReapedCallLocked(userID, joinID)
	st, ok := s.states[userID]
	if !ok {
		f, ok := s.calls.fate(userID, joinID, time.Now())
		switch {
		case ok && f.kind == fateReplaced:
			return models.VoiceSelf{Owner: models.VoiceOwnerOther}
		case ok:
			self := models.VoiceSelf{Owner: models.VoiceOwnerNone, Ended: f.kind}
			if f.afk != nil {
				notice := *f.afk
				self.AFK = &notice
			}
			return self
		}
		return models.VoiceSelf{Owner: models.VoiceOwnerNone}
	}
	owner := models.VoiceOwnerThis
	if !sameApp(st.OwnerApp, app) || (st.OwnerApp == "" && app != "") {
		owner = models.VoiceOwnerOther
	}
	return models.VoiceSelf{ChannelID: st.ChannelID, ServerID: st.ServerID, Owner: owner}
}

// isInChannel reports whether userID is in voice in channelID right now.
func (s *voiceService) isInChannel(userID, channelID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.states[userID]
	return ok && st.ChannelID == channelID
}

func (s *voiceService) DisconnectUserFromServer(userID, serverID string, why leaveWhy) bool {
	return s.leaveWhere(userID, models.VoiceEndRemoved, func(st *models.VoiceState) bool { return st.ServerID == serverID }, nil, nil, why)
}

func (s *voiceService) DisconnectUserFromChannel(userID, channelID string, why leaveWhy) bool {
	return s.leaveWhere(userID, models.VoiceEndRemoved, inVoiceChannel(channelID), nil, nil, why)
}

func inVoiceChannel(channelID string) func(*models.VoiceState) bool {
	return func(st *models.VoiceState) bool { return st.ChannelID == channelID }
}

// leaveWhere takes userID out of voice if match accepts their current state (nil matches any).
// Deciding and removing under one lock is what lets a caller act on an earlier snapshot: a user who
// moved since is left alone. AFK is announced before removal, other signals after. end is why the
// call ended as the app is told it (models.VoiceEnd*), why as the admin log records it.
func (s *voiceService) leaveWhere(userID, end string, match func(*models.VoiceState) bool, afk *ws.VoiceAFKKickData, after *ws.Event, why leaveWhy) bool {
	s.mu.Lock()
	state, ok := s.states[userID]
	if !ok || (match != nil && !match(state)) {
		s.mu.Unlock()
		return false
	}
	channelID := state.ChannelID
	serverID := state.ServerID
	// The app holding the call is the one told; read before the state goes.
	app := state.OwnerApp
	if afk != nil {
		afk.JoinID = state.JoinID
		s.calls.recordAFK(userID, *afk, time.Now())
		end = "" // already recorded with the timeout details
		s.emitToAppLocked(serverID, userID, app, ws.Event{Op: ws.OpVoiceAFKKick, Data: *afk})
	}
	releasedInstance := s.removeVoiceStateLocked(state, end)
	if after != nil {
		event := *after
		if event.Op == ws.OpVoiceForceDisconnect {
			event.Data = ws.VoiceDisconnectData{JoinID: state.JoinID}
		}
		s.emitToAppLocked(serverID, userID, app, event)
	}
	s.mu.Unlock()

	// Remove from LiveKit (best-effort, outside lock — involves DB calls). The instance is what the
	// teardown must talk to: after the release nothing else can say where the room was.
	go s.removeParticipantFromLiveKit(serverID, channelID, userID, releasedInstance)

	log.Printf("[voice] user %s left channel %s (%s)", userID, channelID, why.reason)
	s.logLeave(state, why)
	return true
}

// removeVoiceStateLocked is the one way a user leaves voice: the state and its trackers go, and the
// leave, the screen-share viewer bookkeeping, the timer stop and a hidden-channel resync are queued.
// end is why the call ended (models.VoiceEnd*), remembered for VoiceSelf; empty when it did not end
// but moved on to another channel. Returns the instance the channel was released from, for the SFU
// teardown. Caller holds s.mu.
func (s *voiceService) removeVoiceStateLocked(state *models.VoiceState, end string) string {
	userID := state.UserID
	channelID := state.ChannelID
	serverID := state.ServerID

	delete(s.states, userID)
	if end == models.VoiceEndReaped {
		s.calls.remember(userID, callFate{
			joinID: state.JoinID, kind: end, at: time.Now(),
			serverID: serverID, channelID: channelID, channelName: state.ChannelName, ownerApp: state.OwnerApp, lastActivity: state.LastActivity,
		})
	} else if end != "" {
		s.calls.recordFate(userID, state.JoinID, end, time.Now())
	}
	delete(s.livekitAbsentSince, userID)
	delete(s.offlineSince, userID)
	delete(s.sfuPresentAt, userID)

	s.emitChannelLocked(serverID, channelID, ws.Event{
		Op: ws.OpVoiceStateUpdate,
		Data: ws.VoiceStateUpdateBroadcast{
			UserID:           userID,
			ChannelID:        channelID,
			Username:         state.Username,
			DisplayName:      state.DisplayName,
			AvatarURL:        s.urlSigner.SignURL(state.AvatarURL),
			IsServerMuted:    state.IsServerMuted,
			IsServerDeafened: state.IsServerDeafened,
			Action:           "leave",
		},
	}, userID)

	s.leaveSharesLocked(state, serverID, channelID)

	if s.countInChannelLocked(channelID) == 0 {
		s.stopChannelTimerLocked(channelID, serverID, userID)
	}

	// Clean up E2EE passphrase if room is empty (forward secrecy).
	releasedInstance := s.cleanupRoomPassphraseIfEmpty(channelID)

	// A participant who could not see the channel keeps its participants until told otherwise.
	s.replaceIfHiddenLocked(serverID, userID, channelID)
	return releasedInstance
}

// leaveSharesLocked is the screen-share side of a user leaving channelID: a share they ran there
// ends, and they stop counting as a viewer of anyone's. Caller holds s.mu.
func (s *voiceService) leaveSharesLocked(state *models.VoiceState, serverID, channelID string) {
	userID := state.UserID
	// A streamer leaving ends the share: clear its viewer set and tell the channel.
	if state.IsStreaming {
		delete(s.screenShareViewers, userID)
		s.emitChannelLocked(serverID, channelID, ws.Event{
			Op: ws.OpScreenShareViewerUpdate,
			Data: ws.ScreenShareViewerUpdateData{
				StreamerUserID: userID,
				ChannelID:      channelID,
				ViewerCount:    0,
				ViewerUserID:   "",
				Action:         "leave",
			},
		}, userID)
	}
	// A viewer leaving drops out of every share they were watching.
	for streamerID, viewers := range s.screenShareViewers {
		if !viewers[userID] {
			continue
		}
		delete(viewers, userID)
		viewerCount := len(viewers)
		if viewerCount == 0 {
			delete(s.screenShareViewers, streamerID)
		}
		if streamerState, ok := s.states[streamerID]; ok {
			s.emitChannelLocked(streamerState.ServerID, streamerState.ChannelID, ws.Event{
				Op: ws.OpScreenShareViewerUpdate,
				Data: ws.ScreenShareViewerUpdateData{
					StreamerUserID: streamerID,
					ChannelID:      streamerState.ChannelID,
					ViewerCount:    viewerCount,
					ViewerUserID:   userID,
					Action:         "leave",
				},
			}, userID)
		}
	}
}

// UpdateStateFrom applies an app's own media flags to the user's call — only when the call
// is that app's: an app that lost it to another reporting its share ended must not end the new one's.
func (s *voiceService) UpdateStateFrom(userID, app string, data ws.VoiceStateUpdateRequestData) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	isMuted, isDeafened := data.IsMuted, data.IsDeafened
	isStreaming, shareQuality := data.IsStreaming, data.ShareQuality

	// Keep the latest flags through the initial read and all retries, including a takeover.
	if d, waiting := s.joinAttempts[userID]; waiting && sameApp(d.app, app) {
		if isMuted != nil {
			d.isMuted = *isMuted
		}
		if isDeafened != nil {
			d.isDeafened = *isDeafened
		}
		s.joinAttempts[userID] = d
	}

	state, ok := s.states[userID]
	if !ok || !sameApp(state.OwnerApp, app) {
		return nil
	}

	// This is a presence hint, never a grant. A late report must not follow a
	// move, a new join in the same channel, or a takeover on another device.
	if data.IsCameraOn != nil {
		if app == "" || app != state.OwnerApp || data.JoinID == "" || data.JoinID != state.JoinID || data.ChannelID != state.ChannelID {
			return nil
		}
		if state.IsCameraOn == *data.IsCameraOn && isMuted == nil && isDeafened == nil && isStreaming == nil && shareQuality == nil {
			return nil
		}
	}

	wasStreaming := state.IsStreaming

	if maxScreenShares > 0 && isStreaming != nil && *isStreaming {
		count := 0
		for _, st := range s.states {
			if st.ChannelID == state.ChannelID && st.IsStreaming && st.UserID != userID {
				count++
			}
		}
		if count >= maxScreenShares {
			return fmt.Errorf("%w: maximum screen shares reached", pkg.ErrBadRequest)
		}
	}

	if isMuted != nil {
		state.IsMuted = *isMuted
	}
	if isDeafened != nil {
		state.IsDeafened = *isDeafened
	}
	if data.IsCameraOn != nil {
		state.IsCameraOn = *data.IsCameraOn
	}
	if isStreaming != nil {
		state.IsStreaming = *isStreaming
		// Nothing is being shared, so nothing has a ceiling — leaving the old one would have the
		// next viewer reading a quality for a share that ended.
		if !*isStreaming {
			state.ShareQuality = ""
		}
	}
	if shareQuality != nil {
		state.ShareQuality = *shareQuality
	}

	s.emitStateUpdateLocked(state)

	// Streamer stopped streaming — clean up viewer tracking and broadcast final update
	if wasStreaming && !state.IsStreaming {
		delete(s.screenShareViewers, userID)
		s.emitChannelLocked(state.ServerID, state.ChannelID, ws.Event{
			Op: ws.OpScreenShareViewerUpdate,
			Data: ws.ScreenShareViewerUpdateData{
				StreamerUserID: userID,
				ChannelID:      state.ChannelID,
				ViewerCount:    0,
				ViewerUserID:   "",
				Action:         "leave",
			},
		})
	}

	return nil
}

// stateUpdateBroadcast is a call's flags as they are now, as the channel is told them (action "update":
// no join or leave sound). Caller holds s.mu.
func (s *voiceService) stateUpdateBroadcast(state *models.VoiceState) ws.VoiceStateUpdateBroadcast {
	return ws.VoiceStateUpdateBroadcast{
		UserID:           state.UserID,
		ChannelID:        state.ChannelID,
		Username:         state.Username,
		DisplayName:      state.DisplayName,
		AvatarURL:        s.urlSigner.SignURL(state.AvatarURL),
		IsMuted:          state.IsMuted,
		IsDeafened:       state.IsDeafened,
		IsStreaming:      state.IsStreaming,
		IsCameraOn:       state.IsCameraOn,
		ShareQuality:     state.ShareQuality,
		IsServerMuted:    state.IsServerMuted,
		IsServerDeafened: state.IsServerDeafened,
		Action:           "update",
	}
}

// emitStateUpdateLocked tells the channel a call's flags as they are now. Caller holds s.mu.
func (s *voiceService) emitStateUpdateLocked(state *models.VoiceState) {
	s.emitChannelLocked(state.ServerID, state.ChannelID, ws.Event{Op: ws.OpVoiceStateUpdate, Data: s.stateUpdateBroadcast(state)})
}

// UpdateUserProfile refreshes the cached profile of a user's active voice state
// after a profile change, so voice_states_sync on reconnect serves the current
// avatar/name instead of a now-deleted old avatar file. No-op if not in voice.
func (s *voiceService) UpdateUserProfile(userID, username, displayName, avatarURL string) {
	s.mu.Lock()
	defer s.mu.Unlock()

	state, ok := s.states[userID]
	if !ok {
		return
	}
	state.Username = username
	state.DisplayName = displayName
	state.AvatarURL = avatarURL // unsigned — signed at broadcast egress
}

// ─── Channel timer helpers (caller holds s.mu) ───

// countInChannelLocked returns the number of users currently in channelID.
func (s *voiceService) countInChannelLocked(channelID string) int {
	n := 0
	for _, st := range s.states {
		if st.ChannelID == channelID {
			n++
		}
	}
	return n
}

// startChannelTimerLocked marks the channel as active and broadcasts the start
// event. No-op if already running.
func (s *voiceService) startChannelTimerLocked(channelID, serverID string, now time.Time) {
	if _, exists := s.channelStartedAt[channelID]; exists {
		return
	}
	s.channelStartedAt[channelID] = now
	s.emitChannelLocked(serverID, channelID, ws.Event{
		Op: ws.OpVoiceChannelTimerStart,
		Data: ws.VoiceChannelTimerStartData{
			ChannelID: channelID,
			StartedAt: now.UnixMilli(),
		},
	})
}

// stopChannelTimerLocked clears an active timer and broadcasts the stop event — to the channel's
// audience and to leaver, the user whose departure emptied it. No-op if no timer was running. Also
// fires the channel-empty callback (async) so dependent state — e.g. ephemeral voice chat — can be
// cleaned up.
func (s *voiceService) stopChannelTimerLocked(channelID, serverID, leaver string) {
	started, exists := s.channelStartedAt[channelID]
	if !exists {
		return
	}
	delete(s.channelStartedAt, channelID)
	s.emitChannelLocked(serverID, channelID, ws.Event{
		Op:   ws.OpVoiceChannelTimerStop,
		Data: ws.VoiceChannelTimerStopData{ChannelID: channelID},
	}, leaver)
	if s.onChannelEmpty != nil {
		go s.onChannelEmpty(channelID, started.UnixNano())
	}
}

// SyncServerStatesToUser tells a new member of serverID about the calls already running there that
// they may see, so they do not wait for a reconnect's bulk sync.
//
// Incremental join + timer-start events (additive on the client) rather than a full
// voice_states_sync, which REPLACES the client's whole voiceStates map and would wipe the user's
// other servers' voice state. Queued under the lock so it lands in order with the server's events.
func (s *voiceService) SyncServerStatesToUser(userID, serverID string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	snap := s.serverSnapshotLocked(serverID)
	if len(snap.states) == 0 {
		return
	}
	s.egress.joinSync(serverID, userID, snap)
}

// ─── Query Methods ───

func (s *voiceService) GetChannelParticipants(channelID string) []models.VoiceState {
	s.mu.RLock()
	defer s.mu.RUnlock()

	var participants []models.VoiceState
	for _, state := range s.states {
		if state.ChannelID == channelID {
			participants = append(participants, *state)
		}
	}
	return participants
}

func (s *voiceService) GetServerParticipants(serverID string) []models.VoiceState {
	s.mu.RLock()
	defer s.mu.RUnlock()

	var participants []models.VoiceState
	for _, state := range s.states {
		if state.ServerID == serverID {
			participants = append(participants, *state)
		}
	}
	return participants
}

func (s *voiceService) GetUserVoiceState(userID string) *models.VoiceState {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if state, ok := s.states[userID]; ok {
		copy := *state
		return &copy
	}
	return nil
}

func (s *voiceService) GetAllVoiceStates() []models.VoiceState {
	s.mu.RLock()
	defer s.mu.RUnlock()

	states := make([]models.VoiceState, 0, len(s.states))
	for _, state := range s.states {
		states = append(states, *state)
	}
	return states
}

func (s *voiceService) DisconnectUser(userID, actorID string) {
	s.leaveWhere(userID, models.VoiceEndRemoved, nil, nil, nil, leaveWhy{reason: models.VoiceLeaveAccountRemoved, actorID: actorID})
}

func (s *voiceService) GetStreamCount(channelID string) int {
	s.mu.RLock()
	defer s.mu.RUnlock()

	count := 0
	for _, state := range s.states {
		if state.ChannelID == channelID && state.IsStreaming {
			count++
		}
	}
	return count
}

func (s *voiceService) GetUserVoiceChannelID(userID string) string {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if state, ok := s.states[userID]; ok {
		return state.ChannelID
	}
	return ""
}

// voiceAccessPerms is what entering a voice channel takes: seeing it and connecting to it. A channel
// a member cannot see is hidden from them, and learning its id must not let them in.
const voiceAccessPerms = models.PermViewChannel | models.PermConnectVoice

func mayEnterVoice(perms models.Permission) bool { return hasAllPermissions(perms, voiceAccessPerms) }

// ErrVoiceJoinRefused is a websocket join that no token was issued for and that the user's
// permissions do not allow.
var ErrVoiceJoinRefused = fmt.Errorf("%w: not allowed to join this voice channel", pkg.ErrForbidden)

// joinAuthorized: the voice state is the credential for voice chat and the screen-share token, so a
// join that creates it is held to the token rule as it stands now — ConnectVoice, read fresh. A token
// alone proves nothing: it outlives a kick, a ban and a lost permission, and anyone can keep one fresh.
// A move stands in for ConnectVoice while the user remains a member. After restart,
// only a reassert of the marked participant still in the bound room can restore it.
//
// A read that fails decides nothing: joinUnknown with the error, never a refusal (see deferJoin).
func (s *voiceService) joinAuthorized(req joinAttempt, channel *models.Channel) (joinDecision, error) {
	userID := req.userID
	if channel.Type != models.ChannelTypeVoice {
		return joinRefused, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), voiceJoinAuthTimeout)
	defer cancel()

	s.mu.RLock()
	moved := s.movedJoinPendingLocked(channel.ID, userID)
	s.mu.RUnlock()
	if !moved {
		perms, err := s.permResolver.ResolveChannelPermissionsFresh(ctx, userID, channel.ID)
		if err != nil {
			return joinUnknown, fmt.Errorf("permissions user=%s channel=%s: %w", userID, channel.ID, err)
		}
		if mayEnterVoice(perms) {
			return joinAllowed, nil
		}
		if req.intent != ws.VoiceIntentReassert || req.app == "" || req.joinID == "" {
			return joinRefused, nil
		}
		listing, err := s.listRoom(ctx, channel.ServerID, channel.ID)
		if err != nil {
			return joinUnknown, err
		}
		p := listing.connections[userID]
		if p == nil || p.Identity != userID || p.Attributes[movedInAttribute] != "1" ||
			(p.GetJoinedAtMs() <= 0 && p.GetJoinedAt() <= 0) || !s.joinedBeforeStart(p) {
			return joinRefused, nil
		}
	}
	member, err := s.isServerMember(ctx, channel.ServerID, userID)
	if err != nil {
		return joinUnknown, fmt.Errorf("membership user=%s server=%s: %w", userID, channel.ServerID, err)
	}
	if !member {
		return joinRefused, nil
	}
	return joinMoved, nil
}

const voiceJoinAuthTimeout = 5 * time.Second

// isServerMember fails without a membership source rather than guessing.
func (s *voiceService) isServerMember(ctx context.Context, serverID, userID string) (bool, error) {
	if s.membership == nil {
		return false, errors.New("no membership source")
	}
	member, err := s.membership.IsMember(ctx, serverID, userID)
	if err != nil {
		return false, fmt.Errorf("is member: %w", err)
	}
	return member, nil
}

// VoiceChatSession snapshots membership and the room lifetime under the same lock.
// A late cleanup or upload must never affect the next conversation in this channel.
func (s *voiceService) VoiceChatSession(channelID string) (int64, []string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	started, ok := s.channelStartedAt[channelID]
	if !ok {
		return 0, nil
	}
	return started.UnixNano(), s.participantsLocked(channelID)
}
