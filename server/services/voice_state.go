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

// ownedElsewhereLocked reports whether userID's call belongs to another app than app. Caller holds s.mu.
func (s *voiceService) ownedElsewhereLocked(userID, app string) bool {
	st, ok := s.states[userID]
	return ok && !sameApp(st.OwnerApp, app)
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
	req := voiceJoinRequest{
		userID: join.UserID, username: join.Username, displayName: join.DisplayName, avatarURL: join.AvatarURL,
		channelID: join.ChannelID, isMuted: join.IsMuted, isDeafened: join.IsDeafened,
		app: join.App, intent: join.Intent, joinID: join.JoinID,
	}
	// The websocket's own join replaces any background try still waiting — unless it is another app
	// re-asserting a call that is not its own, which changes nothing.
	s.mu.Lock()
	if req.intent != ws.VoiceIntentReassert || !s.ownedElsewhereLocked(req.userID, req.app) {
		s.cancelDeferredJoinLocked(req.userID)
	}
	s.mu.Unlock()
	_, err := s.join(req, 0)
	return err
}

// join decides and applies a voice join. attempt counts the background tries of a deferred join, 0
// for the websocket's own. Returns the channel's server once the channel could be read.
func (s *voiceService) join(req voiceJoinRequest, attempt int) (string, error) {
	userID, username, displayName, avatarURL := req.userID, req.username, req.displayName, req.avatarURL
	channelID, isMuted, isDeafened := req.channelID, req.isMuted, req.isDeafened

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
		return "", fmt.Errorf("%w: channel not found", pkg.ErrNotFound)
	}
	if err != nil {
		return "", s.deferJoin(req, attempt, fmt.Errorf("read channel: %w", err))
	}
	serverID := channel.ServerID

	// Resolved before the lock: the permission lookup may hit the database.
	decision, authErr := joinAllowed, error(nil)
	if !alreadyHere {
		decision, authErr = s.joinAuthorized(userID, channel)
	}

	var oldChannelID string
	var oldServerID string
	// The instance the old channel was released from, needed by the phantom teardown below.
	var releasedInstance string

	s.mu.Lock()

	// Decided on the state as it is now, under the lock. Being in this channel already is the WS
	// reconnect re-assert and passes; anything else is a new join and needs authorization.
	existing, inVoice := s.states[userID]
	sameChannel := inVoice && existing.ChannelID == channelID
	if alreadyHere && !sameChannel {
		// Left, moved or removed since the check above: a new join after all, so it is authorized
		// now, and decided on the state as it is then.
		s.mu.Unlock()
		decision, authErr = s.joinAuthorized(userID, channel)
		s.mu.Lock()
		existing, inVoice = s.states[userID]
		sameChannel = inVoice && existing.ChannelID == channelID
	}
	// A re-assert from an app whose call this is not — a device that lost it to another, coming back
	// on a reconnect or after an SFU drop — takes nothing back. Only that app is told it lost it. The
	// takeover is remembered: the other app may have left since, and the call that lost is not a join
	// that never arrived.
	if req.intent == ws.VoiceIntentReassert &&
		((inVoice && !sameApp(existing.OwnerApp, req.app)) || s.wasReplacedLocked(userID, req.app, req.joinID)) {
		s.emitToAppLocked(serverID, userID, req.app, ws.Event{
			Op: ws.OpVoiceReplaced, Data: ws.VoiceReplacedData{ChannelID: channelID},
		})
		s.mu.Unlock()
		log.Printf("[voice] re-assert refused user=%s channel=%s: the call belongs to another app", userID, channelID)
		return serverID, nil
	}
	if req.intent == ws.VoiceIntentReassert && !sameChannel && s.answerStaleReassertLocked(existing, inVoice, req, serverID) {
		s.mu.Unlock()
		log.Printf("[voice] re-assert refused user=%s channel=%s: the call was moved or ended meanwhile", userID, channelID)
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

	// Leave current channel if in one
	if existing, ok := s.states[userID]; ok {
		oldChannelID = existing.ChannelID
		oldServerID = existing.ServerID

		// Another app of the user joins the channel this one is in: the call changes hands in place.
		// Only on an explicit join — a client that sends no intent keeps the silent refresh it had.
		if oldChannelID == channelID && !sameApp(existing.OwnerApp, req.app) && req.intent == ws.VoiceIntentJoin {
			wasStreaming := existing.IsStreaming
			s.takeOverLocked(existing, req, serverID)
			s.mu.Unlock()
			// The new app connects under the same identity, so only the old app's share goes.
			if wasStreaming {
				go s.removeScreenShareFromLiveKit(serverID, channelID, userID)
			}
			log.Printf("[voice] call taken over user=%s channel=%s by another app", userID, channelID)
			s.joined(userID, serverID)
			return serverID, nil
		}

		// Same-channel rejoin (WS reconnect) — silently refresh state, no broadcast.
		// This prevents false leave/join sounds for everyone in the channel.
		if oldChannelID == channelID {
			if existing.OwnerApp == "" {
				existing.OwnerApp = req.app
			}
			if req.joinID != "" {
				existing.JoinID = req.joinID
			}
			existing.Username = username
			existing.DisplayName = displayName
			existing.AvatarURL = avatarURL
			existing.LastActivity = time.Now()
			// Rejoin is a sign of life (F5 / WS reconnect re-assert) — reset the
			// LiveKit absence grace so a stale timestamp can't cause a short-grace
			// reap before the client re-establishes its SFU connection.
			delete(s.livekitAbsentSince, userID)
			s.mu.Unlock()
			log.Printf("[voice] same-channel rejoin user=%s channel=%s (no broadcast)", userID, channelID)
			s.joined(userID, serverID)
			return serverID, nil
		}

		// Another app of the user joins elsewhere — a client before ownership too: the app that held
		// the call is told first, in the old server's order, then the call ends there as any leave does.
		if existing.OwnerApp != "" && existing.OwnerApp != req.app {
			s.emitToAppLocked(oldServerID, userID, existing.OwnerApp, ws.Event{
				Op: ws.OpVoiceReplaced, Data: ws.VoiceReplacedData{ChannelID: oldChannelID},
			})
			s.rememberReplacedLocked(userID, existing.OwnerApp, existing.JoinID, time.Now())
		}
		releasedInstance = s.removeVoiceStateLocked(existing, "")
	}

	// The websocket join landed, so the token-time marker (or a deferred join's) has done its job.
	s.clearPendingJoinLocked(channelID, userID)

	// Capture before insertion so we can detect the 0 → 1 transition.
	newChannelWasEmpty := s.countInChannelLocked(channelID) == 0

	s.states[userID] = &models.VoiceState{
		UserID:       userID,
		ChannelID:    channelID,
		ChannelName:  channel.Name,
		ServerID:     serverID,
		Username:     username,
		DisplayName:  displayName,
		AvatarURL:    avatarURL, // unsigned — see comment above
		IsMuted:      isMuted,
		IsDeafened:   isDeafened,
		LastActivity: time.Now(),
		OwnerApp:     req.app,
		JoinID:       req.joinID,
	}
	delete(s.livekitAbsentSince, userID) // fresh session — reset LiveKit absence grace
	delete(s.endedCalls, userID)

	s.emitChannelLocked(serverID, channelID, ws.Event{
		Op: ws.OpVoiceStateUpdate,
		Data: ws.VoiceStateUpdateBroadcast{
			UserID:      userID,
			ChannelID:   channelID,
			ChannelName: channel.Name,
			ServerID:    serverID,
			Username:    username,
			DisplayName: displayName,
			AvatarURL:   signedAvatar,
			IsMuted:     isMuted,
			IsDeafened:  isDeafened,
			Action:      "join",
		},
	})

	if newChannelWasEmpty {
		s.startChannelTimerLocked(channelID, serverID, time.Now())
	}

	// A force-moved user may be in a channel they cannot see: they hold none of its participants.
	s.replaceIfHiddenLocked(serverID, userID, channelID)

	s.mu.Unlock()

	// Remove phantom participant from old LiveKit room (best-effort, outside lock).
	// Use oldServerID — the phantom is in the OLD channel's room, which may be on a
	// different server than the one just joined.
	if oldChannelID != "" && oldChannelID != channelID {
		go s.removeParticipantFromLiveKit(oldServerID, oldChannelID, userID, releasedInstance)
	}

	log.Printf("[voice] user %s joined channel %s", userID, channelID)
	s.joined(userID, serverID)
	return serverID, nil
}

// answerStaleReassertLocked handles a re-assert of a call that is not in the channel it names, from the
// app holding it. If the call it names (req.joinID) is the one the server has, the app was away while
// the server moved or ended it, and taking it back would undo a move or a kick: a moved call is
// followed, one ended by a leave or a removal stays ended, and the app is told either way, as the
// signal it missed is gone. A call it does not know was joined on a socket that died with the join
// still in it; that re-assert is the join, and so is one for a call the server reaped or never heard
// of (it restarted). Reports whether the re-assert was answered here. Caller holds s.mu.
func (s *voiceService) answerStaleReassertLocked(existing *models.VoiceState, inVoice bool, req voiceJoinRequest, serverID string) bool {
	if inVoice {
		if !sameJoin(existing.JoinID, req.joinID) {
			return false
		}
		s.emitToAppLocked(existing.ServerID, req.userID, req.app, ws.Event{
			Op: ws.OpVoiceForceMove,
			Data: ws.VoiceForceMoveData{
				ChannelID: existing.ChannelID, ServerID: existing.ServerID, ChannelName: existing.ChannelName,
			},
		})
		return true
	}
	ended, ok := s.endedCalls[req.userID]
	if !ok || ended.kind == models.VoiceEndReaped || time.Since(ended.at) >= voiceEndMemory ||
		!sameJoin(ended.joinID, req.joinID) {
		return false
	}
	s.emitToAppLocked(serverID, req.userID, req.app, ws.Event{Op: ws.OpVoiceForceDisconnect})
	return true
}

// sameJoin reports whether a re-assert naming joinID is about the call started by callJoinID. A call
// with no id was joined by a client before ownership, and is no named app's; a re-assert with none
// cannot say, and is applied as the join it may be, as before join ids.
func sameJoin(callJoinID, joinID string) bool {
	return joinID != "" && callJoinID == joinID
}

// takeOverLocked hands userID's call in its channel to the app req came from. What belongs to the
// device goes with the old app: its mute and deafen (the new app's own are taken from the join), and
// its screen share — viewers included, as when a streamer leaves. What the server decided stays: a
// server mute or deafen, and a move's access. The channel sees one update, no leave and join; the old
// app alone is told it lost the call. Caller holds s.mu.
func (s *voiceService) takeOverLocked(state *models.VoiceState, req voiceJoinRequest, serverID string) {
	oldApp := state.OwnerApp
	s.emitToAppLocked(serverID, state.UserID, oldApp, ws.Event{
		Op: ws.OpVoiceReplaced, Data: ws.VoiceReplacedData{ChannelID: state.ChannelID},
	})
	s.rememberReplacedLocked(state.UserID, oldApp, state.JoinID, time.Now())
	s.leaveSharesLocked(state, serverID, state.ChannelID)

	state.OwnerApp = req.app
	state.JoinID = req.joinID
	state.Username = req.username
	state.DisplayName = req.displayName
	state.AvatarURL = req.avatarURL
	state.IsMuted = req.isMuted
	state.IsDeafened = req.isDeafened
	state.IsStreaming = false
	state.ShareQuality = ""
	state.LastActivity = time.Now()
	delete(s.livekitAbsentSince, state.UserID) // the new app is connecting now

	s.emitChannelLocked(serverID, state.ChannelID, ws.Event{
		Op: ws.OpVoiceStateUpdate,
		Data: ws.VoiceStateUpdateBroadcast{
			UserID:           state.UserID,
			ChannelID:        state.ChannelID,
			Username:         state.Username,
			DisplayName:      state.DisplayName,
			AvatarURL:        s.urlSigner.SignURL(state.AvatarURL),
			IsMuted:          state.IsMuted,
			IsDeafened:       state.IsDeafened,
			IsServerMuted:    state.IsServerMuted,
			IsServerDeafened: state.IsServerDeafened,
			Action:           "update",
		},
	})
}

// joined runs the join callback, outside s.mu.
func (s *voiceService) joined(userID, serverID string) {
	if s.onJoined != nil {
		s.onJoined(userID, serverID)
	}
}

// maxSeenLeaves bounds the leave ids kept per user; an honest app has one or two in flight.
const maxSeenLeaves = 16

// firstSightOfLeaveLocked records leaveID for userID and reports whether it is new. An empty id is
// a client before leave ids, always new. Caller holds s.mu.
func (s *voiceService) firstSightOfLeaveLocked(userID, leaveID string, now time.Time) bool {
	if leaveID == "" {
		return true
	}
	seen := s.seenLeaves[userID]
	if _, ok := seen[leaveID]; ok {
		return false
	}
	if seen == nil {
		seen = make(map[string]time.Time)
		s.seenLeaves[userID] = seen
	}
	if len(seen) >= maxSeenLeaves {
		oldest, oldestAt := "", now
		for id, at := range seen {
			if at.Before(oldestAt) {
				oldest, oldestAt = id, at
			}
		}
		delete(seen, oldest)
	}
	seen[leaveID] = now
	return true
}

// LeaveVoice ends userID's call when app may act on it (see sameApp) and it is the call the leave
// names: by joinID, which follows the call through a move, or — from a client before join ids — by
// channelID if named. Anything else is a leave that arrived late — another app took the call over, or
// the user moved on or joined again — and leaving then would end a call this app no longer has.
// leaveID is acted on once: a leave comes over the websocket and over HTTP, and the copy arriving
// second must not end a call made since. A join still waiting to be decided is left too, if it is the
// one left. Returns whether a call ended.
func (s *voiceService) LeaveVoice(userID, app, channelID, leaveID, joinID string) bool {
	s.mu.Lock()
	if !s.firstSightOfLeaveLocked(userID, leaveID, time.Now()) {
		s.mu.Unlock()
		return false
	}
	s.cancelDeferredJoinOfLocked(userID, app, joinID)
	s.mu.Unlock()
	left := s.leaveWhere(userID, models.VoiceEndLeft, func(st *models.VoiceState) bool {
		if !sameApp(st.OwnerApp, app) {
			return false
		}
		if joinID != "" {
			return st.JoinID == joinID
		}
		return channelID == "" || st.ChannelID == channelID
	}, nil, nil)
	if !left && (channelID != "" || joinID != "") {
		log.Printf("[voice] leave ignored user=%s channel=%s: not this app's call", userID, channelID)
	}
	return left
}

// VoiceSelf is userID's call as app sees it. joinID is the call app holds: one another app of the user
// took over is the other app's, whether or not that app is still in it. A call joined by a client
// before ownership (no owner) is never a named app's — it would otherwise take it for its own and
// follow it into another channel, connecting a second time under the same identity.
func (s *voiceService) VoiceSelf(userID, app, joinID string) models.VoiceSelf {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.states[userID]
	if !ok {
		if s.wasReplacedLocked(userID, app, joinID) {
			return models.VoiceSelf{Owner: models.VoiceOwnerOther}
		}
		self := models.VoiceSelf{Owner: models.VoiceOwnerNone}
		if e, ok := s.endedCalls[userID]; ok && time.Since(e.at) < voiceEndMemory {
			self.Ended = e.kind
		}
		return self
	}
	owner := models.VoiceOwnerThis
	if !sameApp(st.OwnerApp, app) || (st.OwnerApp == "" && app != "") {
		owner = models.VoiceOwnerOther
	}
	return models.VoiceSelf{ChannelID: st.ChannelID, ServerID: st.ServerID, Owner: owner}
}

// replacedCallMemory is how long a call taken over by another app is remembered as lost by the app
// that had it: a device can sleep through the takeover, and longer than any end is remembered.
const replacedCallMemory = 24 * time.Hour

// maxReplacedCalls bounds the takeovers kept per user; each of the user's apps needs only its last.
const maxReplacedCalls = 8

// replacedCall is a call another app of the user took from app: joinID is the call as app knew it.
type replacedCall struct {
	app    string
	joinID string
	at     time.Time
}

// rememberReplacedLocked records that app's call joinID went to another app. A call with no app or
// join id (a client before ownership) cannot be named again, so there is nothing to keep. Caller
// holds s.mu.
func (s *voiceService) rememberReplacedLocked(userID, app, joinID string, now time.Time) {
	if app == "" || joinID == "" {
		return
	}
	kept := s.replacedCalls[userID]
	if len(kept) >= maxReplacedCalls {
		kept = kept[len(kept)-maxReplacedCalls+1:]
	}
	s.replacedCalls[userID] = append(kept, replacedCall{app: app, joinID: joinID, at: now})
}

// wasReplacedLocked reports whether app's call joinID was taken over by another app. Caller holds s.mu.
func (s *voiceService) wasReplacedLocked(userID, app, joinID string) bool {
	if app == "" || joinID == "" {
		return false
	}
	for _, r := range s.replacedCalls[userID] {
		if r.app == app && r.joinID == joinID && time.Since(r.at) < replacedCallMemory {
			return true
		}
	}
	return false
}

// voiceEndMemory is how long VoiceSelf remembers why a call ended: long enough for an app whose
// connection dropped to come back and ask, short enough to say nothing about a later call.
const voiceEndMemory = 2 * time.Minute

// endedCall is how and when a user's last call ended.
type endedCall struct {
	kind   string // models.VoiceEnd*
	at     time.Time
	joinID string // the ended call's models.VoiceState.JoinID
}

// pruneEndedCallsLocked forgets ends and leave ids older than voiceEndMemory, and takeovers older than
// replacedCallMemory. Caller holds s.mu.
func (s *voiceService) pruneEndedCallsLocked(now time.Time) {
	for userID, e := range s.endedCalls {
		if now.Sub(e.at) >= voiceEndMemory {
			delete(s.endedCalls, userID)
		}
	}
	for userID, seen := range s.seenLeaves {
		for id, at := range seen {
			if now.Sub(at) >= voiceEndMemory {
				delete(seen, id)
			}
		}
		if len(seen) == 0 {
			delete(s.seenLeaves, userID)
		}
	}
	for userID, calls := range s.replacedCalls {
		kept := calls[:0]
		for _, r := range calls {
			if now.Sub(r.at) < replacedCallMemory {
				kept = append(kept, r)
			}
		}
		if len(kept) == 0 {
			delete(s.replacedCalls, userID)
		} else {
			s.replacedCalls[userID] = kept
		}
	}
}

// isInChannel reports whether userID is in voice in channelID right now.
func (s *voiceService) isInChannel(userID, channelID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.states[userID]
	return ok && st.ChannelID == channelID
}

func (s *voiceService) DisconnectUserFromServer(userID, serverID string) bool {
	return s.leaveWhere(userID, models.VoiceEndRemoved, func(st *models.VoiceState) bool { return st.ServerID == serverID }, nil, nil)
}

func (s *voiceService) DisconnectUserFromChannel(userID, channelID string) bool {
	return s.leaveWhere(userID, models.VoiceEndRemoved, inVoiceChannel(channelID), nil, nil)
}

func inVoiceChannel(channelID string) func(*models.VoiceState) bool {
	return func(st *models.VoiceState) bool { return st.ChannelID == channelID }
}

// leaveWhere takes userID out of voice if match accepts their current state (nil matches any).
// Deciding and removing under one lock is what lets a caller act on an earlier snapshot: a user who
// moved since is left alone. before/after are queued for the user around the leave. end is why the
// call ended (models.VoiceEnd*).
func (s *voiceService) leaveWhere(userID, end string, match func(*models.VoiceState) bool, before, after *ws.Event) bool {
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
	if before != nil {
		s.emitToAppLocked(serverID, userID, app, *before)
	}
	releasedInstance := s.removeVoiceStateLocked(state, end)
	if after != nil {
		s.emitToAppLocked(serverID, userID, app, *after)
	}
	s.mu.Unlock()

	// Remove from LiveKit (best-effort, outside lock — involves DB calls). The instance is what the
	// teardown must talk to: after the release nothing else can say where the room was.
	go s.removeParticipantFromLiveKit(serverID, channelID, userID, releasedInstance)

	log.Printf("[voice] user %s left channel %s", userID, channelID)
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
	if end != "" {
		s.endedCalls[userID] = endedCall{kind: end, at: time.Now(), joinID: state.JoinID}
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

// UpdateStateFrom applies an app's own mute, deafen and share to the user's call — only when the call
// is that app's: an app that lost it to another reporting its share ended must not end the new one's.
func (s *voiceService) UpdateStateFrom(userID, app string, isMuted, isDeafened, isStreaming *bool, shareQuality *string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	state, ok := s.states[userID]
	if !ok || !sameApp(state.OwnerApp, app) {
		return nil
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

	s.emitChannelLocked(state.ServerID, state.ChannelID, ws.Event{
		Op: ws.OpVoiceStateUpdate,
		Data: ws.VoiceStateUpdateBroadcast{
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
		},
	})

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
	if _, exists := s.channelStartedAt[channelID]; !exists {
		return
	}
	delete(s.channelStartedAt, channelID)
	s.emitChannelLocked(serverID, channelID, ws.Event{
		Op:   ws.OpVoiceChannelTimerStop,
		Data: ws.VoiceChannelTimerStopData{ChannelID: channelID},
	}, leaver)
	if s.onChannelEmpty != nil {
		go s.onChannelEmpty(channelID)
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

func (s *voiceService) DisconnectUser(userID string) {
	s.leaveWhere(userID, models.VoiceEndRemoved, nil, nil, nil)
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
// The one exception is a token minted on a force-move grant, which stands in for ConnectVoice and so
// needs only the membership the move was made under.
//
// A read that fails decides nothing: joinUnknown with the error, never a refusal (see deferJoin).
func (s *voiceService) joinAuthorized(userID string, channel *models.Channel) (joinDecision, error) {
	if channel.Type != models.ChannelTypeVoice {
		return joinRefused, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), voiceJoinAuthTimeout)
	defer cancel()

	s.mu.RLock()
	moved := s.movedJoinPendingLocked(channel.ID, userID)
	s.mu.RUnlock()
	if moved {
		member, err := s.isServerMember(ctx, channel.ServerID, userID)
		if err != nil {
			return joinUnknown, fmt.Errorf("membership user=%s server=%s: %w", userID, channel.ServerID, err)
		}
		return decide(member), nil
	}

	perms, err := s.permResolver.ResolveChannelPermissionsFresh(ctx, userID, channel.ID)
	if err != nil {
		return joinUnknown, fmt.Errorf("permissions user=%s channel=%s: %w", userID, channel.ID, err)
	}
	return decide(mayEnterVoice(perms)), nil
}

func decide(allowed bool) joinDecision {
	if allowed {
		return joinAllowed
	}
	return joinRefused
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
