// Package services — background voice goroutines and LiveKit cleanup.
// Orphan state sweep handles abandoned WS connections; AFK sweep kicks users
// who have been idle longer than their server's afk_timeout_minutes.
package services

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"

	livekit "github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

// orphanGracePeriod is the guaranteed minimum time a user must be offline
// before their voice state is cleaned up. Prevents false leave/join broadcasts
// (and sounds) during brief WS reconnects. The old fixed-ticker approach gave
// 0–30s of grace depending on phase alignment; per-user timestamps guarantee
// the full duration regardless of when the disconnect happens.
const orphanGracePeriod = 35 * time.Second

// sfuRecheckInterval bounds how often the orphan sweep asks the SFU about one websocket-less user it
// has already confirmed present. Between asks the user is simply kept; the reconciliation sweep
// still runs on its own cadence underneath.
const sfuRecheckInterval = 60 * time.Second

// Even with AFK disabled, a phone without a socket or recent native speech
// cannot hold a channel forever. Speech does not bypass the SFU presence check.
const wsAbsentCeiling = 2 * time.Hour

// livekitReconcileInterval / livekitAbsentGrace govern the LiveKit reconciliation
// sweep. LiveKit (the SFU actually carrying the audio) is the source of truth for
// who is really in a call. The WS-presence-based orphan sweep can't reap a session
// abandoned without an explicit leave while the user stays online elsewhere (a
// second tab/device) — that phantom keeps a channel's call timer running forever.
// The grace must comfortably exceed a normal LiveKit reconnect so a user mid-join
// or mid-reconnect (briefly absent from the SFU) is never reaped on a transient
// miss; it takes 2+ consecutive absent polls.
const (
	livekitReconcileInterval = 60 * time.Second
	livekitAbsentGrace       = 90 * time.Second
)

type orphanEntry struct {
	userID    string
	channelID string
	serverID  string
	// The instance the channel was released from when this orphan emptied it, or "" if others
	// remain. The SFU teardown has to address that exact instance.
	instanceID string
}

type afkEntry struct {
	userID      string
	channelID   string
	channelName string
	serverID    string
	serverName  string
	idleSince   time.Time
}

// Accept a missed ping only for a call the socket already owns. Use the age
// at receipt, so a slow read or a retransmission cannot restart the clock.
func (s *voiceService) recoverActivityLocked(join ws.VoiceJoin, now time.Time) {
	age := join.ActivityAgeMS
	if age == nil || *age < 0 || *age >= 60_000 || join.JoinID == "" || join.App == "" {
		return
	}
	at := now.Add(-time.Duration(*age) * time.Millisecond)
	if st := s.states[join.UserID]; st != nil {
		if st.JoinID == join.JoinID && st.ChannelID == join.ChannelID && st.OwnerApp == join.App && at.After(st.LastActivity) {
			st.LastActivity = at
		}
		return
	}
	// Both transports may have dropped after the missed ping. Input on wake
	// after cleanup is not evidence of activity during the old call.
	f, ok := s.calls.fate(join.UserID, join.JoinID, now)
	if ok && f.kind == models.VoiceEndReaped && f.ownerApp == join.App && f.channelID == join.ChannelID &&
		at.Before(f.at) && at.After(f.lastActivity) {
		f.lastActivity = at
		s.calls.remember(join.UserID, f)
	}
}

// Both /voice/self and a direct WS retry must agree on a reaped call. Check
// the current server policy only for that call, never on ordinary reconnects.
// Called with mu held. Releases it for the read, so callers must read state afterwards.
func (s *voiceService) expireReapedCallLocked(userID, joinID string) {
	if s.states[userID] != nil || s.afkTimeoutGetter == nil {
		return
	}
	f, ok := s.calls.fate(userID, joinID, time.Now())
	if !ok || f.kind != models.VoiceEndReaped || f.lastActivity.IsZero() {
		return
	}

	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	server, err := s.afkTimeoutGetter.GetByID(ctx, f.serverID)
	cancel()
	s.mu.Lock()
	if err != nil || server.AFKTimeoutMinutes <= 0 {
		return // A failed lookup cannot end a call. A later sweep checks it again.
	}
	now := time.Now()
	if now.Sub(f.lastActivity) < time.Duration(server.AFKTimeoutMinutes)*time.Minute {
		return
	}
	if current, ok := s.calls.fate(userID, joinID, now); ok && current == f && s.states[userID] == nil {
		s.calls.recordAFK(userID, models.VoiceAFKKick{
			JoinID: joinID, ChannelID: f.channelID, ChannelName: f.channelName, ServerName: server.Name,
		}, now)
	}
}

// UpdateActivity resets the AFK timer for a user (called on mouse/keyboard/VAD/screen share activity).
func (s *voiceService) UpdateActivity(userID, app string) {
	s.mu.Lock()
	if state, ok := s.states[userID]; ok && sameApp(state.OwnerApp, app) {
		state.LastActivity = time.Now()
	}
	s.mu.Unlock()
}

// NativeSpeech is a single-purpose capability registered on the authenticated
// join. It never establishes a call, changes ownership or replaces SFU checks.
// CallKit may have opened the mic while the page slept. A current publication
// observation can refresh activity despite a stale page mute, but it never
// changes that switch or overrides a moderator.
func (s *voiceService) NativeSpeech(userID, key string, micActive bool) {
	if len(key) != 64 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.states[userID]
	if st == nil || st.OwnerApp == "" || st.JoinID == "" || st.IsServerMuted || (st.IsMuted && !micActive) ||
		subtle.ConstantTimeCompare([]byte(st.ActivityKey), []byte(key)) != 1 {
		return
	}
	now := time.Now()
	st.LastActivity = now
	st.LastNativeSpeech = now
}

// StartOrphanCleanup periodically removes voice states for users who have been
// disconnected longer than orphanGracePeriod. Runs every 5s for responsive
// cleanup after grace expires — per-user timestamps prevent premature removal.
func (s *voiceService) StartOrphanCleanup() {
	go s.every(5*time.Second, s.sweepOrphanStates)
}

// sweepOrphanStates decides, every 5 seconds, whether a user whose WebSocket has been gone for
// orphanGracePeriod is still in the call — and the SFU has the deciding vote. The WebSocket dying
// is necessary to reap but never sufficient: a backgrounded iOS client loses its WebView, and with
// it the socket, while its LiveKit session keeps carrying audio (DECISIONS.md, 2026-09-07). Three
// phases, the same shape as sweepLiveKitReconciliation, because the SFU query is network I/O and
// s.mu must never be held across it:
//  1. Under Lock: track first-seen-offline per user, clear anyone back online (unchanged).
//  2. Under Lock: collect grace-expired candidates by channel. Do NOT reap yet.
//     Without the lock: ask LiveKit who is in each candidate channel.
//  3. Under Lock: a user the SFU still has is kept; a user it does not have is re-verified and
//     reaped exactly as before. A channel the SFU could not answer for is skipped whole — in doubt,
//     keep. The reconciliation sweep's own absence grace is the backstop for the ghost this leaves.
//
// Cost: steady state runs no query at all — phase 2 only fires for candidates past the grace, and
// a user the SFU confirmed is not asked about again for sfuRecheckInterval. The grace itself is
// unchanged, so the guard tests define the timing.
func (s *voiceService) sweepOrphanStates() {
	onlineIDs := s.onlineChecker.GetOnlineUserIDs()
	onlineSet := make(map[string]bool, len(onlineIDs))
	for _, id := range onlineIDs {
		onlineSet[id] = true
	}

	now := time.Now()

	// candidate is a user past the grace whose fate the SFU decides.
	type candidate struct {
		userID    string
		serverID  string
		channelID string
	}
	byChannel := make(map[string][]candidate)

	s.mu.Lock()

	// Phase 1: track newly offline users, clear returned-online users.
	for userID := range s.states {
		if onlineSet[userID] {
			delete(s.offlineSince, userID)
			delete(s.sfuPresentAt, userID)
		} else if _, tracked := s.offlineSince[userID]; !tracked {
			s.offlineSince[userID] = now
		}
	}

	// Phase 2a: collect, do not reap. The SFU has not been asked yet.
	for userID, offlineTime := range s.offlineSince {
		if now.Sub(offlineTime) < orphanGracePeriod {
			continue
		}
		state, ok := s.states[userID]
		if !ok {
			delete(s.offlineSince, userID)
			delete(s.sfuPresentAt, userID)
			continue
		}
		// Confirmed present recently — no point asking again this tick. The entry goes whenever
		// offlineSince goes, so it cannot outlive the offline episode it belongs to.
		if at, ok := s.sfuPresentAt[userID]; ok && now.Sub(at) < sfuRecheckInterval {
			continue
		}
		byChannel[state.ChannelID] = append(byChannel[state.ChannelID], candidate{
			userID: userID, serverID: state.ServerID, channelID: state.ChannelID,
		})
	}

	// Stale trackers for users who left voice explicitly during the grace.
	for userID := range s.offlineSince {
		if _, ok := s.states[userID]; !ok {
			delete(s.offlineSince, userID)
			delete(s.sfuPresentAt, userID)
		}
	}

	// Bindings whose channel has nobody in it and nobody arriving. Runs here, on every tick, rather
	// than after the reap as it used to: the reap now lives in a second lock section that ticks with
	// no candidates never reach, and a reap that empties a channel already releases its binding
	// through cleanupRoomPassphraseIfEmpty. A candidate is still in s.states at this point, so the
	// occupancy this sweep reads is unchanged by the move.
	s.sweepAbandonedBindingsLocked()
	s.calls.prune(now)
	s.leaveLog.prune(now)

	s.mu.Unlock()

	if len(byChannel) == 0 {
		return
	}

	// Phase 2b: ask the SFU, no lock held.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var gone, present []candidate
	for channelID, cands := range byChannel {
		inRoom, err := s.listLiveKitParticipants(ctx, cands[0].serverID, channelID)
		if err != nil {
			// Unreachable is not absent. Nobody in this channel is touched this tick.
			log.Printf("[voice] orphan sweep: cannot list channel %s, keeping %d candidate(s): %v", channelID, len(cands), err)
			continue
		}
		for _, c := range cands {
			if inRoom[c.userID] {
				present = append(present, c)
			} else {
				gone = append(gone, c)
			}
		}
	}

	// The online set is sampled again: a user who reconnected while the SFU was being asked must
	// not be reaped on the strength of a snapshot taken before they came back.
	onlineNow := make(map[string]bool)
	for _, id := range s.onlineChecker.GetOnlineUserIDs() {
		onlineNow[id] = true
	}
	now = time.Now()

	var orphans []orphanEntry

	// Phase 3: act under Lock, re-verifying each candidate against the state it has now.
	s.mu.Lock()

	// ceiled marks a present user whose websocket has been gone past wsAbsentCeiling; they join the
	// reap below and the log says why, because "absent from SFU" would be false for them.
	ceiled := make(map[string]bool)
	for _, c := range present {
		state, ok := s.states[c.userID]
		if !ok || state.ChannelID != c.channelID {
			continue
		}
		if since, tracked := s.offlineSince[c.userID]; tracked && now.Sub(since) >= wsAbsentCeiling && now.Sub(state.LastNativeSpeech) >= wsAbsentCeiling {
			ceiled[c.userID] = true
			gone = append(gone, c)
			continue
		}
		s.sfuPresentAt[c.userID] = now
		log.Printf("[voice] orphan sweep: user %s has no websocket but the SFU still has them in channel %s; keeping", c.userID, c.channelID)
	}

	for _, c := range gone {
		state, ok := s.states[c.userID]
		if !ok || state.ChannelID != c.channelID {
			continue // left or moved between phases — nothing to reap
		}
		if onlineNow[c.userID] {
			delete(s.offlineSince, c.userID)
			delete(s.sfuPresentAt, c.userID)
			continue // back before we acted; phase 1 would clear them next tick anyway
		}
		offlineTime, tracked := s.offlineSince[c.userID]
		if !tracked {
			continue
		}

		// Grace expired and the SFU agrees — confirmed abandoned session.
		channelID := state.ChannelID
		serverID := state.ServerID
		releasedInstance := s.removeVoiceStateLocked(state, models.VoiceEndReaped)
		orphans = append(orphans, orphanEntry{userID: c.userID, channelID: channelID, serverID: serverID, instanceID: releasedInstance})
		reason := "absent from SFU"
		if ceiled[c.userID] {
			reason = "SFU still had them, no websocket past the ceiling"
		}
		log.Printf("[voice] orphan cleanup: removed user %s from channel %s (offline for %s, %s)", c.userID, channelID, now.Sub(offlineTime).Round(time.Second), reason)
		s.logWarn(models.LogCategoryVoice, &c.userID, "orphan cleanup: stale voice state removed", map[string]string{
			"channel_id":      channelID,
			"offline_seconds": fmt.Sprintf("%.0f", now.Sub(offlineTime).Seconds()),
			"reap_reason":     reason,
		})
	}

	s.mu.Unlock()

	// LiveKit cleanup outside lock (involves DB calls)
	for _, o := range orphans {
		s.removeParticipantFromLiveKit(o.serverID, o.channelID, o.userID, o.instanceID)
	}
}

// Keep one deadline and one attempt per call, even on LiveKit Cloud. The
// writer, move courier and sweeps recheck state before retrying an operation.
func roomRPCContext(ctx context.Context) context.Context {
	return lksdk.WithFailover(ctx, false)
}

// newLiveKitRoomClient builds a room-service client for a room that already exists. Shared by
// every server-side LiveKit operation (participant removal, participant listing, server-mute
// enforcement).
//
// It deliberately does NOT go through resolveRoomInstance: that one claims an instance for an
// unbound channel, and none of these callers is a join. The teardown path in particular runs
// immediately after the binding is released, so claiming there re-bound the channel it had just
// freed and then addressed the wrong machine.
//
// instanceID pins the target. Teardown callers pass the instance they just released, because after
// a release nothing else can say where the room was. "" means "wherever the channel is currently
// bound", which is right for callers acting on a channel that still has people in it.
//
// Returns the room the client is for: its name (roomNameFor) and the instance it is on.
//
// MUST NOT be called under mu.Lock (does DB lookups).
func (s *voiceService) newLiveKitRoomClient(ctx context.Context, serverID, channelID, instanceID string) (*lksdk.RoomServiceClient, roomRef, error) {
	var creds *roomCredentials
	var err error
	if instanceID != "" {
		creds, err = s.credentialsByID(ctx, instanceID)
	} else {
		creds, err = s.boundRoomInstance(ctx, channelID)
	}
	if err != nil {
		return nil, roomRef{}, err
	}
	name, err := s.roomNameFor(ctx, serverID, channelID)
	if err != nil {
		return nil, roomRef{}, err
	}
	return lksdk.NewRoomServiceClient(creds.URL, creds.APIKey, creds.APISecret), roomRef{name: name, instanceID: creds.InstanceID}, nil
}

// roomRef is a channel's room as a server-side LiveKit call addresses it.
type roomRef struct {
	name       string
	instanceID string
}

// removeParticipantFromLiveKit explicitly removes a participant from the LiveKit server.
// Without this, phantom participants linger until ICE/DTLS timeout.
// Best-effort: errors are logged but not propagated.
// MUST NOT be called under mu.Lock (does DB lookups).
//
// serverID is passed by the caller (captured from the voice state) rather than resolved
// from the channel row: a channel's ServerID is immutable, so the two always match, and
// passing it keeps teardown working after the channel row is deleted (channel/server
// delete) — a channel lookup here would fail and silently skip the SFU removal.
func (s *voiceService) removeParticipantFromLiveKit(serverID, channelID, userID, instanceID string) {
	s.removeRoomParticipant(serverID, channelID, userID, instanceID, false)
}

// removeRoomParticipant checks again right before the RPCs that the user is not back: the removal was
// decided earlier, and their new connection has the same identity. quietIfMissing as in removeIdentity.
func (s *voiceService) removeRoomParticipant(serverID, channelID, userID, instanceID string, quietIfMissing bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	roomClient, room, err := s.newLiveKitRoomClient(ctx, serverID, channelID, instanceID)
	if errors.Is(err, errChannelNotBound) {
		return // no room was ever opened for this channel, so there is no participant to remove
	}
	if err != nil {
		log.Printf("[voice] removeParticipant: room client init failed for server %s: %v", serverID, err)
		s.logError(models.LogCategoryVoice, &userID, "removeParticipant: room client init failed", map[string]string{
			"server_id": serverID, "channel_id": channelID, "error": err.Error(),
		})
		return
	}
	roomName := room.name

	end, ok := s.beginRemoval(userID, channelID)
	if !ok {
		return
	}
	defer end()
	s.removeIdentity(ctx, roomClient, roomName, channelID, userID, userID, quietIfMissing)
	// The desktop helper's screen share is a second participant. A user removed from voice must not
	// keep streaming through it; most have none, so its absence is not worth a line.
	s.removeIdentity(ctx, roomClient, roomName, channelID, userID, userID+"_ss", true)
}

// removeScreenShareFromLiveKit removes only userID's screen-share participant from channelID's room:
// for a call another app of the user took over, whose own connection keeps the user's identity.
// Best-effort, like removeParticipantFromLiveKit. MUST NOT be called under s.mu.
func (s *voiceService) removeScreenShareFromLiveKit(serverID, channelID, userID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	roomClient, room, err := s.newLiveKitRoomClient(ctx, serverID, channelID, "")
	if errors.Is(err, errChannelNotBound) {
		return
	}
	if err != nil {
		log.Printf("[voice] removeScreenShare: room client init failed for server %s: %v", serverID, err)
		return
	}
	s.mu.Lock()
	st, inVoice := s.states[userID]
	if inVoice && st.ChannelID == channelID && st.IsStreaming {
		s.mu.Unlock()
		return // the takeover ended the old share: this one the new app started since
	}
	end := s.beginRemovalLocked(userID, channelID)
	s.mu.Unlock()
	defer end()
	s.removeIdentity(ctx, roomClient, room.name, channelID, userID, userID+"_ss", true)
}

// removeIdentity removes one participant from roomName. quietIfMissing skips logging a participant
// that is not there, for identities whose absence is the normal case.
func (s *voiceService) removeIdentity(ctx context.Context, roomClient *lksdk.RoomServiceClient, roomName, channelID, userID, identity string, quietIfMissing bool) {
	_, err := roomClient.RemoveParticipant(roomRPCContext(ctx), &livekit.RoomParticipantIdentity{
		Room:     roomName,
		Identity: identity,
	})
	if err != nil {
		meta := map[string]string{"room": roomName, "channel_id": channelID, "identity": identity, "error": err.Error()}
		if strings.Contains(err.Error(), "not_found") || strings.Contains(err.Error(), "not found") {
			if quietIfMissing {
				return
			}
			// Expected when participant already left LiveKit (e.g. network drop, orphan sweep after LiveKit timeout)
			log.Printf("[voice] removeParticipant: %s room=%s already gone (not found)", identity, roomName)
			s.logWarn(models.LogCategoryVoice, &userID, "removeParticipant: participant already left LiveKit", meta)
		} else {
			log.Printf("[voice] removeParticipant: %s room=%s result: %v", identity, roomName, err)
			s.logError(models.LogCategoryVoice, &userID, "removeParticipant: LiveKit API call failed", meta)
		}
		return
	}

	log.Printf("[voice] removeParticipant: successfully removed %s from room=%s", identity, roomName)
}

// StartAFKChecker periodically checks for inactive voice users and kicks them.
// Runs every 30 seconds — checks each user's LastActivity against the server's afk_timeout_minutes.
func (s *voiceService) StartAFKChecker() {
	go s.every(30*time.Second, s.sweepAFKUsers)
}

// sweepAFKUsers finds and kicks users who exceeded their server's AFK timeout.
// Snapshot, read policy without the lock, then recheck at the point of removal.
func (s *voiceService) sweepAFKUsers() {
	now := time.Now()

	// Phase 1: identify potential AFK users under read lock
	type candidate struct {
		userID    string
		channelID string
		idleSince time.Time
	}
	var candidates []candidate

	s.mu.RLock()
	for userID, state := range s.states {
		// Skip users who are streaming — they're actively sharing content
		if state.IsStreaming {
			continue
		}
		candidates = append(candidates, candidate{
			userID:    userID,
			channelID: state.ChannelID,
			idleSince: state.LastActivity,
		})
	}
	s.mu.RUnlock()

	if len(candidates) == 0 {
		return
	}

	// Phase 2: check each candidate against server AFK timeout (requires DB lookups)
	// Group by channel to minimize DB queries
	channelTimeouts := make(map[string]time.Duration) // channelID -> timeout
	channelInfo := make(map[string]afkEntry)          // channelID -> server/channel names

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var toKick []afkEntry

	for _, c := range candidates {
		timeout, ok := channelTimeouts[c.channelID]
		if !ok {
			channel, err := s.channelGetter.GetByID(ctx, c.channelID)
			if err != nil {
				continue
			}
			server, err := s.afkTimeoutGetter.GetByID(ctx, channel.ServerID)
			if err != nil {
				continue
			}
			timeout = time.Duration(server.AFKTimeoutMinutes) * time.Minute
			channelTimeouts[c.channelID] = timeout
			channelInfo[c.channelID] = afkEntry{
				channelID:   c.channelID,
				channelName: channel.Name,
				serverID:    server.ID,
				serverName:  server.Name,
			}
		}

		if timeout <= 0 {
			continue
		}

		if now.Sub(c.idleSince) >= timeout {
			info := channelInfo[c.channelID]
			toKick = append(toKick, afkEntry{
				userID:      c.userID,
				idleSince:   c.idleSince,
				channelID:   info.channelID,
				channelName: info.channelName,
				serverID:    info.serverID,
				serverName:  info.serverName,
			})
		}
	}

	// Phase 3: kick AFK users
	for _, entry := range toKick {
		// The lookup may have overlapped a ping, a stream start or a new call
		// in the very same channel. Check before queuing even the AFK notice.
		stillIdle := func(st *models.VoiceState) bool {
			return st.ChannelID == entry.channelID && !st.IsStreaming && st.LastActivity.Equal(entry.idleSince)
		}
		if s.leaveWhere(entry.userID, models.VoiceEndRemoved, stillIdle, &ws.VoiceAFKKickData{
			ChannelID: entry.channelID, ChannelName: entry.channelName, ServerName: entry.serverName,
		}, nil, leaveWhy{reason: models.VoiceLeaveAFK}) {
			log.Printf("[voice] AFK kick: user=%s channel=%s server=%s (idle too long)", entry.userID, entry.channelID, entry.serverID)
		}
	}
}

// listLiveKitParticipants returns the set of base user IDs currently connected to
// the LiveKit room for (serverID, channelID). Screen-share sub-participants
// ("{userID}_ss") are normalized to their base userID so a user publishing a screen
// share still counts as present. LiveKit is the source of truth for room membership.
// MUST NOT be called under s.mu (does DB lookups + network I/O).
func (s *voiceService) listLiveKitParticipants(ctx context.Context, serverID, channelID string) (map[string]bool, error) {
	listing, err := s.listRoom(ctx, serverID, channelID)
	if err != nil {
		return nil, err
	}
	present := make(map[string]bool, len(listing.identities))
	for _, identity := range listing.identities {
		userID, _ := SplitParticipantIdentity(identity)
		present[userID] = true
	}
	return present, nil
}

// roomListing is a channel's room as LiveKit reports it.
type roomListing struct {
	serverID   string
	channelID  string
	room       roomRef         // zero when the channel has no room
	identities []string        // screen-share suffix included
	movedIn    map[string]bool // base user ids whose participant carries movedInAttribute
	// base user id -> their own participant (not their screen share)
	connections  map[string]*livekit.ParticipantInfo
	participants []*livekit.ParticipantInfo // as listed, screen shares included
	// Participants still allowed to send data: tokens from before channel tokens stopped granting it,
	// kept by LiveKit across its token refreshes.
	dataSenders []string
}

// listRoom lists the channel's room. MUST NOT be called under s.mu (DB lookups + network I/O).
func (s *voiceService) listRoom(ctx context.Context, serverID, channelID string) (roomListing, error) {
	roomClient, room, err := s.newLiveKitRoomClient(ctx, serverID, channelID, "")
	if errors.Is(err, errChannelNotBound) {
		// No binding means no room, so nobody is in it. Say that rather than erroring: the caller
		// skips a channel it cannot query, and skipping means phantom participants are never reaped
		// and the channel timer runs forever. Before per-channel binding this path always resolved
		// and LiveKit answered for an absent room, which is the behaviour being restored here.
		// A genuinely mid-move user is covered by livekitAbsentGrace, not by pretending to see them.
		return roomListing{}, nil
	}
	if err != nil {
		return roomListing{}, err
	}

	resp, err := roomClient.ListParticipants(roomRPCContext(ctx), &livekit.ListParticipantsRequest{Room: room.name})
	if err != nil {
		// Room not found = the SFU closed it because it's empty. That is a
		// CONFIRMED-empty signal (the exact phantom case), not a transient
		// failure — return an empty set so its stale states get reaped.
		if strings.Contains(err.Error(), "not_found") || strings.Contains(err.Error(), "not found") {
			return roomListing{room: room}, nil
		}
		return roomListing{}, fmt.Errorf("list participants room=%s: %w", room.name, err)
	}

	listing := roomListing{
		serverID: serverID, channelID: channelID, room: room, identities: make([]string, 0, len(resp.Participants)),
		movedIn: map[string]bool{}, connections: map[string]*livekit.ParticipantInfo{}, participants: resp.Participants,
	}
	for _, p := range resp.Participants {
		listing.identities = append(listing.identities, p.Identity)
		if userID, isShare := SplitParticipantIdentity(p.Identity); !isShare {
			listing.connections[userID] = p
		}
		if p.Permission.GetCanPublishData() {
			listing.dataSenders = append(listing.dataSenders, p.Identity)
		}
		if p.Attributes[movedInAttribute] == "1" && s.joinedBeforeStart(p) {
			userID, _ := SplitParticipantIdentity(p.Identity)
			listing.movedIn[userID] = true
		}
	}
	return listing, nil
}

// joinedBeforeStart reports whether the participant's session began before this process started.
func (s *voiceService) joinedBeforeStart(p *livekit.ParticipantInfo) bool {
	joinedMs := p.GetJoinedAtMs()
	if joinedMs == 0 {
		joinedMs = p.GetJoinedAt() * 1000
	}
	return joinedMs < s.startedAt.UnixMilli()
}

// dataSenderRefs names the participants still allowed to send data. Only the server sends data in a
// channel room (the move hand-over); iOS tells the hand-over apart by its having no sender participant,
// which is exact only while no member can send. A participant with no state here is written too: one on
// an old token who never joins over the websocket kept the right, renewed with every token LiveKit
// refreshes. The writer's permission never grants it; the next sweep tries again on a failure.
func dataSenderRefs(listings []roomListing, rotated map[string]bool) []participantRef {
	var refs []participantRef
	for _, listing := range listings {
		if rotated[listing.channelID] {
			continue
		}
		for _, identity := range listing.dataSenders {
			refs = append(refs, participantRef{serverID: listing.serverID, channelID: listing.channelID, identity: identity})
		}
	}
	return refs
}

// StartLiveKitReconciliation periodically reconciles in-memory voice state against
// LiveKit room membership. Reaps phantom states (and the call timers they keep alive)
// for users no longer connected to the SFU, removes participants with no right to be in a room, and
// takes the right to send data from those who still hold it.
func (s *voiceService) StartLiveKitReconciliation() {
	go s.every(livekitReconcileInterval, s.sweepLiveKitReconciliation)
}

// sweepLiveKitReconciliation removes voice states whose owner is not in the LiveKit
// room, using LiveKit as the source of truth. Three phases (mirrors sweepAFKUsers):
//  1. Snapshot active channels and their users under RLock.
//  2. Query LiveKit per channel WITHOUT the lock. On error, skip that channel —
//     a transient API failure must never trigger a false reap.
//  3. Under Lock, apply a per-user grace: a user absent from LiveKit is only reaped
//     after livekitAbsentGrace, so a mid-join / mid-reconnect miss is forgiven.
//
// Reaping reuses the exact leave broadcast + timer-stop the orphan sweep already
// uses, so observable join/leave behavior is unchanged.
func (s *voiceService) sweepLiveKitReconciliation() {
	// Before the early return below: a room a channel left must be deleted again even when nobody
	// is in voice any more.
	s.sweepRetiredRooms()

	// Phase 1: snapshot active channels and their users.
	type chanInfo struct {
		serverID string
		userIDs  []string
	}
	channels := make(map[string]*chanInfo) // channelID -> info
	// The sessions' server mute and deafen as the rooms are listed: a change meanwhile has its own write.
	listedFlags := make(map[string]models.VoiceModeration)

	s.mu.RLock()
	for userID, st := range s.states {
		ci, ok := channels[st.ChannelID]
		if !ok {
			ci = &chanInfo{serverID: st.ServerID}
			channels[st.ChannelID] = ci
		}
		ci.userIDs = append(ci.userIDs, userID)
		listedFlags[userID] = sessionFlags(st)
	}
	s.mu.RUnlock()

	if len(channels) == 0 {
		return
	}

	// Phase 2: query LiveKit per channel (no lock).
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	type absentUser struct {
		channelID string
		serverID  string
		userID    string
	}
	var absent []absentUser
	present := make(map[string]bool) // users confirmed in LiveKit (successfully queried channels)
	var unknown []roomParticipant    // in the room with no voice state in this channel at snapshot time
	var dataSenders []roomListing    // rooms whose listing has participants still able to send data
	var checks []connectionCheck     // members' connections in their channel's room
	listedSIDs := make(map[string]bool)
	joins := make(map[string]webhookJoins) // instance -> its joins, for the webhook watch
	listedAt := time.Now()

	for channelID, ci := range channels {
		listing, err := s.listRoom(ctx, ci.serverID, channelID)
		if err != nil {
			log.Printf("[voice] livekit reconcile: list participants failed channel=%s: %v", channelID, err)
			continue // skip channel entirely — no tracker changes on transient failure
		}
		if len(listing.dataSenders) > 0 {
			dataSenders = append(dataSenders, listing)
		}
		noteJoins(joins, listing.room.instanceID, listing.participants, listedAt)
		for _, p := range listing.participants {
			listedSIDs[p.GetSid()] = true
		}
		inChannel := make(map[string]bool, len(ci.userIDs))
		for _, userID := range ci.userIDs {
			inChannel[userID] = true
		}
		inRoom := make(map[string]bool, len(listing.identities))
		for _, identity := range listing.identities {
			userID, _ := SplitParticipantIdentity(identity)
			inRoom[userID] = true
			if !inChannel[userID] {
				unknown = append(unknown, roomParticipant{
					channelID: channelID, serverID: ci.serverID, room: listing.room,
					identity: identity, userID: userID, movedIn: listing.movedIn[userID],
					info: listing.participantInfo(identity),
				})
			}
		}
		for _, userID := range ci.userIDs {
			if inRoom[userID] {
				present[userID] = true
				if info, ok := listing.connections[userID]; ok {
					checks = append(checks, connectionCheck{serverID: ci.serverID, channelID: channelID, userID: userID, info: info, listed: listedFlags[userID]})
				}
			} else {
				absent = append(absent, absentUser{channelID: channelID, serverID: ci.serverID, userID: userID})
			}
		}
	}

	now := time.Now()

	// Phase 3: apply grace and reap under Lock.
	s.mu.Lock()

	// Users confirmed present — clear any pending absence tracking.
	for userID := range present {
		delete(s.livekitAbsentSince, userID)
	}

	for _, a := range absent {
		state, ok := s.states[a.userID]
		if !ok || state.ChannelID != a.channelID {
			// Left or moved between phases — drop tracking, let next sweep re-evaluate.
			delete(s.livekitAbsentSince, a.userID)
			continue
		}

		first, tracked := s.livekitAbsentSince[a.userID]
		if !tracked {
			s.livekitAbsentSince[a.userID] = now
			continue
		}
		if now.Sub(first) < livekitAbsentGrace {
			continue // still within grace
		}

		// Confirmed phantom — reap. Absent from the SFU already, so no teardown follows.
		channelID := state.ChannelID
		s.removeVoiceStateLocked(state, models.VoiceEndReaped)

		log.Printf("[voice] livekit reconcile: reaped phantom user=%s channel=%s (absent from SFU for %s)", a.userID, channelID, now.Sub(first).Round(time.Second))
		s.logWarn(models.LogCategoryVoice, &a.userID, "livekit reconcile: phantom voice state removed", map[string]string{
			"channel_id":     channelID,
			"absent_seconds": fmt.Sprintf("%.0f", now.Sub(first).Seconds()),
		})
	}

	// Drop trackers for users no longer in any voice state.
	for userID := range s.livekitAbsentSince {
		if _, ok := s.states[userID]; !ok {
			delete(s.livekitAbsentSince, userID)
		}
	}

	stale := s.staleConnectionsLocked(checks)

	s.mu.Unlock()

	// Phase 4: the other direction — in the room, but not in voice here. First, so nobody without a right
	// listens on while the writer below works.
	rotated, kept := s.removeUnentitledParticipants(unknown)

	var live []roomParticipant // kept, in a room not rotated above
	for _, p := range kept {
		if !rotated[p.channelID] {
			live = append(live, p)
		}
	}
	stale = slices.DeleteFunc(stale, func(r participantRef) bool { return rotated[r.channelID] })
	s.mu.Lock()
	stale = append(stale, s.keptConnectionRefsLocked(live)...)
	for sid := range s.writtenConnections {
		if !listedSIDs[sid] {
			delete(s.writtenConnections, sid)
		}
	}
	s.mu.Unlock()

	s.speaks.prune(s.belongsInRoom)
	s.reportMissingWebhooks(joins, time.Now())

	// Last, on its own clock: connections not holding what they should (voice_connection_check.go), and
	// participants still able to send data, written once each by the participant writer. A room rotated
	// above is gone, and so are its participants.
	s.syncParticipants(append(stale, dataSenderRefs(dataSenders, rotated)...))
}

// participantInfo is identity's participant as listed.
func (l roomListing) participantInfo(identity string) *livekit.ParticipantInfo {
	for _, p := range l.participants {
		if p.GetIdentity() == identity {
			return p
		}
	}
	return nil
}

// belongsInRoom reports whether a connection of the user's in the channel's room is wanted there: their
// call is in the channel, or a token for it is pending. Takes s.mu.
func (s *voiceService) belongsInRoom(userID, channelID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.belongsInRoomLocked(userID, channelID)
}

// belongsInRoomLocked is belongsInRoom, read under s.mu.
func (s *voiceService) belongsInRoomLocked(userID, channelID string) bool {
	st, ok := s.states[userID]
	return (ok && st.ChannelID == channelID) || s.joinPendingLocked(channelID, userID)
}

// syncParticipants has the writer write each participant once and waits for it, on its own clock: after
// a deploy every call in progress is a data sender, and sharing the listing's deadline left the rooms
// after them unwritten for the turn. MUST NOT be called under s.mu.
func (s *voiceService) syncParticipants(refs []participantRef) {
	if len(refs) == 0 {
		return
	}
	seen := make(map[participantRef]bool, len(refs))
	unique := refs[:0:0]
	for _, r := range refs {
		if !seen[r] {
			seen[r] = true
			unique = append(unique, r)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	s.participants.SyncAllWait(ctx, unique)
}

// roomParticipant is one identity in a channel's LiveKit room.
type roomParticipant struct {
	channelID string
	serverID  string
	room      roomRef // the room it was listed in
	identity  string  // as LiveKit has it: the user's id, or "{id}_ss" for their screen share
	userID    string
	movedIn   bool // the user's participant carries movedInAttribute (a force-move token)
	info      *livekit.ParticipantInfo
}

// mayBeInRoom is the join rule (joinAuthorized) re-asked now: in voice here, on a force-move token
// while still a member, or allowed to connect. An ordinary token does not keep anyone — whoever
// is mid-join on one may connect, or their token is all they have left. A permission or membership
// that cannot be read keeps them — in doubt, never remove.
//
// movedIn is the mark LiveKit reports on a participant who connected with a force-move token. The
// pending marker says the same, but it lives in memory: after a restart only the mark is left, and
// without it a moved user who lacks ConnectVoice would be taken for an intruder. It counts only for a
// session from before this process started (joinedBeforeStart): later, the voice state or the pending
// marker speaks for a moved user, and a mark on a new session is a saved token used again after the
// user was taken out (it is valid for 24 hours).
func (s *voiceService) mayBeInRoom(serverID, userID, channelID string, movedIn bool) bool {
	allowed, _ := s.roomAccess(serverID, userID, channelID, movedIn)
	return allowed
}

// Record the DM conflict at the time of the decision, even if that call ends before confirmation.
func (s *voiceService) roomAccess(serverID, userID, channelID string, movedIn bool) (allowed, dmConflict bool) {
	s.mu.RLock()
	st, inVoice := s.states[userID]
	if s.dmCalls[userID] != "" {
		s.mu.RUnlock()
		return false, true
	}
	held := inVoice && st.ChannelID == channelID
	moved := !held && (movedIn || s.movedJoinPendingLocked(channelID, userID))
	s.mu.RUnlock()
	if held {
		return true, false
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if moved {
		member, err := s.isServerMember(ctx, serverID, userID)
		if err != nil {
			log.Printf("[voice] livekit reconcile: membership user=%s server=%s: %v (keeping)", userID, serverID, err)
			return true, false
		}
		return member, false
	}
	perms, err := s.permResolver.ResolveChannelPermissionsFresh(ctx, userID, channelID)
	if err != nil {
		log.Printf("[voice] livekit reconcile: permission resolve user=%s channel=%s: %v (keeping)", userID, channelID, err)
		return true, false
	}
	return mayEnterVoice(perms), false
}
