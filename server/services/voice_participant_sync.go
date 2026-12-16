package services

import (
	"context"
	"errors"
	"fmt"
	"log"

	"github.com/livekit/protocol/livekit"

	"github.com/akinalp/mqvi/models"
)

// The voice service's side of participantWriter: what a participant should hold, from the database
// (once per write) and the session (at every read), and the LiveKit call that writes it.
//
// What a participant should hold in channelID's room:
//   - in voice here: as the channel token and a server mute give it, with their server-deafen attribute.
//   - joining here (a token for it pending), or not in voice: as the channel token gives it, which leaves
//     the mic out for a server-muted member. A connection made for a join is never taken for a leftover.
//   - in voice elsewhere, with no token for here: only listening, as a move leaves them in the old room
//     until they go.

// participantBasis is what a write reads from the database: the member's media permissions in the channel, and the
// stored server mute of someone with no call. A zero basis has read nothing, which is all a member in
// voice elsewhere needs. A media permission read carries the permission stamp read before it: once a permission
// change is enforced since, the basis no longer counts, whoever read it.
type participantBasis struct {
	speakRead   bool
	perms       models.Permission
	serverID    string
	stamp       permissionStamp
	storedRead  bool
	storedMuted bool
}

// speakBasis is a basis holding a fresh permission read, stamped as read before it.
func speakBasis(serverID string, perms models.Permission, stamp permissionStamp) participantBasis {
	return participantBasis{speakRead: true, perms: perms, serverID: serverID, stamp: stamp}
}

// participantBasis reads what desiredParticipant needs for the session as it is now; the permission set it reads
// is recorded in the ledger. False when a read failed. MUST NOT be called under s.mu (database reads).
func (s *voiceService) participantBasis(ctx context.Context, serverID, channelID, identity string) (participantBasis, bool) {
	s.mu.RLock()
	st, inVoice := s.states[identity]
	here := inVoice && st.ChannelID == channelID
	leftover := inVoice && !here && !s.joinPendingLocked(channelID, identity)
	s.mu.RUnlock()
	if leftover {
		return participantBasis{}, true
	}

	stamp := s.speaks.stamp(serverID, channelID, identity)
	perms, err := s.permResolver.ResolveChannelPermissionsFresh(ctx, identity, channelID)
	if err != nil {
		log.Printf("[voice] permission resolve user=%s channel=%s: %v", identity, channelID, err)
		return participantBasis{}, false
	}
	s.speaks.record(serverID, channelID, identity, perms, stamp)
	basis := speakBasis(serverID, perms, stamp)
	if here {
		return basis, true
	}

	stored, err := s.storedModeration(ctx, serverID, identity)
	if err != nil {
		log.Printf("[voice] permission: %v", err)
		return participantBasis{}, false
	}
	basis.storedRead, basis.storedMuted = true, stored.ServerMuted
	return basis, true
}

// desiredParticipant is what identity should hold now, from the session and basis; memory only. False
// when the session changed in a way basis did not read for, or a permission change was enforced since
// its permissions were read (the caller reads a new basis): an older read never lands after a newer one.
func (s *voiceService) desiredParticipant(channelID, identity string, basis participantBasis) (participantDesire, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, inVoice := s.states[identity]
	speakCurrent := basis.speakRead && s.speaks.current(basis.serverID, channelID, identity, basis.stamp)
	switch {
	case inVoice && st.ChannelID != channelID && !s.joinPendingLocked(channelID, identity):
		return participantDesire{permission: &livekit.ParticipantPermission{CanSubscribe: true}}, true
	case inVoice && st.ChannelID == channelID:
		if !speakCurrent {
			return participantDesire{}, false
		}
		return participantDesire{
			permission: channelPublishPermission(st.IsServerMuted, basis.perms),
			attributes: serverDeafenAttributes(st.IsServerDeafened),
		}, true
	case !speakCurrent || !basis.storedRead:
		return participantDesire{}, false
	default:
		return participantDesire{permission: channelPublishPermission(basis.storedMuted, basis.perms)}, true
	}
}

// updateParticipant sends req to the channel's room on instanceID ("" its current one). MUST NOT be
// called under s.mu.
func (s *voiceService) updateParticipant(ctx context.Context, serverID, channelID, instanceID string, req *livekit.UpdateParticipantRequest) error {
	roomClient, room, err := s.newLiveKitRoomClient(ctx, serverID, channelID, instanceID)
	if errors.Is(err, errChannelNotBound) {
		return errParticipantAbsent
	}
	if err != nil {
		return fmt.Errorf("room client for %s: %w", channelID, err)
	}
	req.Room = room.name
	if _, err := roomClient.UpdateParticipant(roomRPCContext(ctx), req); err != nil {
		if isLiveKitNotFound(err) {
			return errParticipantAbsent
		}
		return fmt.Errorf("update participant %s in %s: %w", req.Identity, room.name, err)
	}
	return nil
}
