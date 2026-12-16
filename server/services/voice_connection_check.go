package services

import (
	"log"
	"slices"
	"strconv"
	"time"

	"github.com/livekit/protocol/livekit"

	"github.com/akinalp/mqvi/models"
)

// Every LiveKit connection is checked against what it should hold. A token is minted before the
// connection it is for, and the websocket join usually lands before that connection too, so writes made
// at token or join time can miss it: a moderator's or a permission change between the token and the
// connection, a write landing on the connection a takeover is replacing (LiveKit closes the older session
// of an identity and the newer one holds its own token's rights), a connect slower than the writer waits.
// The join webhook checks a connection as it comes; the reconciliation sweep checks every connection each
// minute and stands in for a webhook LiveKit dropped. Both compare from memory — the session, a pending
// token, the media permission ledger — and have the writer write when the connection differs or memory cannot tell.

// connectionVerdict is what a check from memory found.
type connectionVerdict int

const (
	connectionHolds   connectionVerdict = iota // holds what it should
	connectionDiffers                          // holds something else: written, and logged
	connectionUnknown                          // memory cannot tell (permissions not known, no token to compare): written
	connectionNotOurs                          // a screen share, or a leftover after a move (the courier's)
)

// checkConnectionLocked checks participant, a connection in channelID's room, against what it should hold
// (voice_participant_sync.go). A connection with neither a session here nor a token for here is
// connectionUnknown: what it should hold depends on the stored moderation, which is not in memory.
// Read under s.mu.
func (s *voiceService) checkConnectionLocked(serverID, channelID string, participant *livekit.ParticipantInfo) connectionVerdict {
	userID, isShare := SplitParticipantIdentity(participant.GetIdentity())
	if isShare {
		return connectionNotOurs
	}
	st, inVoice := s.states[userID]
	here := inVoice && st.ChannelID == channelID
	pending := s.joinPendingLocked(channelID, userID)

	var flags models.VoiceModeration
	switch {
	case here:
		flags = sessionFlags(st)
	case pending:
		token := s.pendingJoins[channelID][userID].token
		if token == nil {
			return connectionUnknown
		}
		flags = token.moderation
	case inVoice:
		return connectionNotOurs
	default:
		return connectionUnknown
	}

	perms, known := s.speaks.speak(serverID, channelID, userID)
	if !known {
		return connectionUnknown
	}
	deafened := participant.GetAttributes()[serverDeafenedAttribute] == "1"
	if !permissionHolds(participant.GetPermission(), channelPublishPermission(flags.ServerMuted, perms)) ||
		deafened != flags.ServerDeafened {
		return connectionDiffers
	}
	return connectionHolds
}

// checkedSources are the sources a voice participant's permission is about.
var checkedSources = []livekit.TrackSource{
	livekit.TrackSource_MICROPHONE,
	livekit.TrackSource_CAMERA,
	livekit.TrackSource_SCREEN_SHARE,
	livekit.TrackSource_SCREEN_SHARE_AUDIO,
}

// permissionHolds reports whether actual grants what want grants, as far as voice uses it.
func permissionHolds(actual, want *livekit.ParticipantPermission) bool {
	if actual.GetCanSubscribe() != want.GetCanSubscribe() || actual.GetCanPublish() != want.GetCanPublish() ||
		actual.GetCanPublishData() != want.GetCanPublishData() {
		return false
	}
	if !want.GetCanPublish() {
		return true
	}
	for _, source := range checkedSources {
		if allowsSource(actual, source) != allowsSource(want, source) {
			return false
		}
	}
	return true
}

// allowsSource: an empty source list allows every source.
func allowsSource(p *livekit.ParticipantPermission, source livekit.TrackSource) bool {
	sources := p.GetCanPublishSources()
	return len(sources) == 0 || slices.Contains(sources, source)
}

// CheckJoinedParticipant checks a connection LiveKit reported joining roomName, the room of channelID,
// and has the writer write it when it may not hold what it should. Runs on LiveKit's webhook request:
// memory only, the write asynchronous.
func (s *voiceService) CheckJoinedParticipant(serverID, channelID, roomName string, participant *livekit.ParticipantInfo, createdAt int64) {
	s.roomNamesMu.Lock()
	current := s.roomNames[channelID]
	s.roomNamesMu.Unlock()

	s.mu.RLock()
	instanceID := s.channelInstances[channelID]
	verdict := connectionNotOurs
	if current == "" || current == roomName { // not a room the channel has left
		verdict = s.checkConnectionLocked(serverID, channelID, participant)
	}
	s.mu.RUnlock()

	if instanceID != "" {
		s.webhooks.seen(instanceID, createdAt)
	}
	userID, _ := SplitParticipantIdentity(participant.GetIdentity())
	switch verdict {
	case connectionDiffers:
		s.logConnectionDiffers(serverID, channelID, userID, "join webhook")
		s.participants.Sync(serverID, channelID, userID)
	case connectionUnknown:
		s.participants.Sync(serverID, channelID, userID)
	}
}

// logConnectionDiffers records a connection found holding other rights than it should, and by which check.
func (s *voiceService) logConnectionDiffers(serverID, channelID, userID, by string) {
	log.Printf("[voice] connection does not hold its rights user=%s channel=%s (%s), written", userID, channelID, by)
	s.logWarn(models.LogCategoryVoice, &userID, "voice connection did not hold its rights, written again", map[string]string{
		"server_id": serverID, "channel_id": channelID, "found_by": by,
	})
}

// connectionCheck is a member's connection in the room of the channel their session is in, with the
// session's flags as they were when the room was listed.
type connectionCheck struct {
	serverID  string
	channelID string
	userID    string
	info      *livekit.ParticipantInfo
	listed    models.VoiceModeration
}

// staleConnectionsLocked checks each connection and names the ones to write. A session whose flags
// changed while the rooms were listed is left out: that change has its own write on the way, and the
// listing predates it. Caller holds s.mu.
func (s *voiceService) staleConnectionsLocked(checks []connectionCheck) []participantRef {
	var refs []participantRef
	for _, c := range checks {
		st, ok := s.states[c.userID]
		if !ok || st.ChannelID != c.channelID || sessionFlags(st) != c.listed {
			continue
		}
		switch s.checkConnectionLocked(c.serverID, c.channelID, c.info) {
		case connectionDiffers:
			s.logConnectionDiffers(c.serverID, c.channelID, c.userID, "reconcile sweep")
			fallthrough
		case connectionUnknown:
			refs = append(refs, participantRef{serverID: c.serverID, channelID: c.channelID, identity: c.userID})
		}
	}
	return refs
}

// keptConnectionRefsLocked names, of the participants in a room with no session there that the sweep
// kept (a join on its way, or a token used without one), those to write: a join's connection checked
// against its token like any other, one with neither session nor token once per connection — what it
// should hold depends on the stored moderation, read by the writer. Leftovers after a move are the
// courier's. Caller holds s.mu.Lock.
func (s *voiceService) keptConnectionRefsLocked(kept []roomParticipant) []participantRef {
	var refs []participantRef
	for _, p := range kept {
		switch s.checkConnectionLocked(p.serverID, p.channelID, p.info) {
		case connectionDiffers:
			s.logConnectionDiffers(p.serverID, p.channelID, p.userID, "reconcile sweep")
		case connectionUnknown:
			if _, inVoice := s.states[p.userID]; !inVoice && !s.joinPendingLocked(p.channelID, p.userID) {
				sid := p.info.GetSid()
				if sid != "" && s.writtenConnections[sid] {
					continue
				}
				if sid != "" {
					s.writtenConnections[sid] = true
				}
			}
		default:
			continue
		}
		refs = append(refs, participantRef{serverID: p.serverID, channelID: p.channelID, identity: p.userID})
	}
	return refs
}

// webhookJoins is an instance's newest join in one sweep, and its newest join old enough that its
// webhook should have arrived (LiveKit's clock, unix seconds).
type webhookJoins struct{ newest, newestAged int64 }

// noteJoins adds a listing's participants to their instance's joins.
func noteJoins(joins map[string]webhookJoins, instanceID string, participants []*livekit.ParticipantInfo, now time.Time) {
	if instanceID == "" {
		return
	}
	j := joins[instanceID]
	for _, p := range participants {
		at := p.GetJoinedAt()
		j.newest = max(j.newest, at)
		if now.Sub(time.Unix(at, 0)) >= webhookDeliveryGrace {
			j.newestAged = max(j.newestAged, at)
		}
	}
	joins[instanceID] = j
}

// reportMissingWebhooks logs each instance whose join webhooks stopped arriving: its connections are
// then checked by the sweep alone, a minute late.
func (s *voiceService) reportMissingWebhooks(joins map[string]webhookJoins, now time.Time) {
	for instanceID, j := range joins {
		if !s.webhooks.check(instanceID, j.newest, j.newestAged, now) {
			continue
		}
		log.Printf("[voice] livekit instance %s: join webhooks are not arriving", instanceID)
		s.logError(models.LogCategoryLiveKit, nil, "LiveKit join webhooks are not arriving; connections are checked by the sweep only", map[string]string{
			"instance_id": instanceID, "last_join": strconv.FormatInt(j.newestAged, 10),
		})
	}
}
