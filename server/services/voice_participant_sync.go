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
//   - in voice elsewhere: only listening, as a move leaves them in the old room until they go.
//   - not in voice: as the channel token gives it, which leaves the mic out for a server-muted member.

// participantBasis is what a write reads from the database: the member's Speak in the channel, and the
// stored server mute of someone with no call. A zero basis has read nothing, which is all a member in
// voice elsewhere needs.
type participantBasis struct {
	speakRead   bool
	canSpeak    bool
	storedRead  bool
	storedMuted bool
}

// participantBasis reads what desiredParticipant needs for the session as it is now. False when a read
// failed. MUST NOT be called under s.mu (database reads).
func (s *voiceService) participantBasis(ctx context.Context, channelID, identity string) (participantBasis, bool) {
	s.mu.RLock()
	st, inVoice := s.states[identity]
	elsewhere := inVoice && st.ChannelID != channelID
	s.mu.RUnlock()
	if elsewhere {
		return participantBasis{}, true
	}

	perms, err := s.permResolver.ResolveChannelPermissionsFresh(ctx, identity, channelID)
	if err != nil {
		log.Printf("[voice] permission resolve user=%s channel=%s: %v", identity, channelID, err)
		return participantBasis{}, false
	}
	basis := participantBasis{speakRead: true, canSpeak: perms.Has(models.PermSpeak)}
	if inVoice {
		return basis, true
	}

	channel, err := s.channelGetter.GetByID(ctx, channelID)
	if err != nil {
		log.Printf("[voice] permission: channel read channel=%s: %v", channelID, err)
		return participantBasis{}, false
	}
	stored, err := s.storedModeration(ctx, channel.ServerID, identity)
	if err != nil {
		log.Printf("[voice] permission: %v", err)
		return participantBasis{}, false
	}
	basis.storedRead, basis.storedMuted = true, stored.ServerMuted
	return basis, true
}

// desiredParticipant is what identity should hold now, from the session and basis; memory only. False
// when the session changed in a way basis did not read for (the caller reads a new basis).
func (s *voiceService) desiredParticipant(channelID, identity string, basis participantBasis) (participantDesire, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, inVoice := s.states[identity]
	switch {
	case inVoice && st.ChannelID != channelID:
		return participantDesire{permission: &livekit.ParticipantPermission{CanSubscribe: true}}, true
	case inVoice:
		if !basis.speakRead {
			return participantDesire{}, false
		}
		return participantDesire{
			permission: buildServerMutePermission(st.IsServerMuted, basis.canSpeak),
			attributes: serverDeafenAttributes(st.IsServerDeafened),
		}, true
	case !basis.speakRead || !basis.storedRead:
		return participantDesire{}, false
	default:
		return participantDesire{permission: buildServerMutePermission(basis.storedMuted, basis.canSpeak)}, true
	}
}

// updateParticipant sends req to the channel's current room. MUST NOT be called under s.mu.
func (s *voiceService) updateParticipant(ctx context.Context, serverID, channelID string, req *livekit.UpdateParticipantRequest) error {
	roomClient, room, err := s.newLiveKitRoomClient(ctx, serverID, channelID, "")
	if errors.Is(err, errChannelNotBound) {
		return errParticipantAbsent
	}
	if err != nil {
		return fmt.Errorf("room client for %s: %w", channelID, err)
	}
	req.Room = room.name
	if _, err := roomClient.UpdateParticipant(ctx, req); err != nil {
		if isLiveKitNotFound(err) {
			return errParticipantAbsent
		}
		return fmt.Errorf("update participant %s in %s: %w", req.Identity, room.name, err)
	}
	return nil
}
