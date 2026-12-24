// Package services — live mid-call voice permission enforcement (S3).
//
// ConnectVoice/Speak are checked at token generation, but tokens live 24h, so revoking a
// connected user's permission had no effect until they left. These hooks re-apply effective
// permissions at the SFU for users already in voice when a channel override, role, or a
// member's roles change. All entry points are fire-and-forget (call via `go`): they do
// LiveKit network I/O and must never hold s.mu.
package services

import (
	"context"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
)

const voicePermEnforceTimeout = 15 * time.Second

// EnforceChannelVoicePermissions re-checks every participant of one channel — used after a
// channel-override change (affects only users of that channel).
func (s *voiceService) EnforceChannelVoicePermissions(channelID string) {
	s.speaks.bumpChannel(channelID)
	s.enforceVoicePermissions(s.GetChannelParticipants(channelID))
}

// EnforceServerVoicePermissions re-checks every voice participant across a server — used
// after a role's permissions change or a role is deleted (affects all channels).
func (s *voiceService) EnforceServerVoicePermissions(serverID string) {
	s.speaks.bumpServer(serverID)
	s.enforceVoicePermissions(s.GetServerParticipants(serverID))
}

// EnforceUserVoicePermissions re-checks one user — used after their role assignments change.
// Not in voice (a token minted, the join not landed): the bump makes its connection checked anew.
func (s *voiceService) EnforceUserVoicePermissions(userID string) {
	s.speaks.bumpUser(userID)
	state := s.GetUserVoiceState(userID)
	if state == nil {
		return
	}
	s.enforceVoicePermissions([]models.VoiceState{*state})
}

// enforceVoicePermissions decides each participant, then has the writer write the ones who stay all at
// once: one participant not in the room must not hold back the media permissions of the rest. The permission
// read to decide is handed to the writer, so each participant's permission is read once.
func (s *voiceService) enforceVoicePermissions(participants []models.VoiceState) {
	var refs []participantRef
	for _, p := range participants {
		if basis, stays := s.keepsVoiceAccess(p); stays {
			refs = append(refs, participantRef{serverID: p.ServerID, channelID: p.ChannelID, identity: p.UserID, basis: &basis})
		}
	}
	if len(refs) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), voicePermEnforceTimeout)
	defer cancel()
	s.participants.SyncAllWait(ctx, refs)
}

// stillInChannel reports whether userID's call is still in channelID (it may have moved or ended since
// the enumeration snapshot).
func (s *voiceService) stillInChannel(userID, channelID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.states[userID]
	return ok && st.ChannelID == channelID
}

// keepsVoiceAccess re-resolves a participant's effective channel permissions (bypassing the cache,
// since role/member changes don't invalidate it): no ConnectVoice → disconnected entirely, false;
// otherwise true when they are still in that channel, with the basis (their Speak) for the writer to
// write the publish permission from (the session's server mute is read when it writes). Each participant
// gets its own timeout ctx so a large server can't let a shared ctx expire mid-loop and silently skip
// the tail. MUST NOT be called holding s.mu.
func (s *voiceService) keepsVoiceAccess(p models.VoiceState) (participantBasis, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), voicePermEnforceTimeout)
	defer cancel()

	stamp := s.speaks.stamp(p.ServerID, p.ChannelID, p.UserID)
	perms, err := s.permResolver.ResolveChannelPermissionsFresh(ctx, p.UserID, p.ChannelID)
	if err != nil {
		s.logError(models.LogCategoryVoice, &p.UserID, "voicePermEnforce: permission resolve failed", map[string]string{
			"channel_id": p.ChannelID, "error": err.Error(),
		})
		return participantBasis{}, false
	}

	// Someone else's move stands in for access the participant lacks in that channel, so it is not
	// taken back by an unrelated permission change; Speak below still applies.
	if !mayEnterVoice(perms) && !p.MovedIn {
		// Lost the right to be in voice at all — disconnect (in-memory + LiveKit + broadcast).
		// The fresh resolve above also blocks an immediate rejoin (GenerateToken re-checks
		// ConnectVoice against the now-fresh cache). Tell the target's own client to tear its
		// LiveKit session down cleanly (same signal as an admin force-disconnect).
		// Only from the channel the permission was lost in: a user who moved since may hold it there.
		s.leaveWhere(p.UserID, models.VoiceEndRemoved, inVoiceChannel(p.ChannelID), nil, &ws.Event{Op: ws.OpVoiceForceDisconnect},
			leaveWhy{reason: models.VoiceLeavePermissionLost})
		return participantBasis{}, false
	}

	// Retains ConnectVoice — the writer builds the permission from the session at the moment it writes
	// (Speak and Video resolved fresh, the current server mute on top), so a mute applied after the snapshot holds.
	s.speaks.record(p.ServerID, p.ChannelID, p.UserID, perms, stamp)
	return speakBasis(p.ServerID, perms, stamp), s.stillInChannel(p.UserID, p.ChannelID)
}
