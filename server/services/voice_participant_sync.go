package services

import (
	"context"
	"errors"
	"fmt"

	"github.com/livekit/protocol/livekit"
)

// The voice service's side of participantWriter: what a participant should hold, from the session, and
// the LiveKit call that writes it.

// desiredParticipant is the permission channelPermissionFor gives and, for a member in voice in this
// channel, their server-deafen attribute. A participant not in voice here keeps its attributes.
func (s *voiceService) desiredParticipant(ctx context.Context, channelID, identity string) (participantDesire, bool) {
	permission, ok := s.channelPermissionFor(ctx, channelID, identity)
	if !ok {
		return participantDesire{}, false
	}
	desire := participantDesire{permission: permission}
	s.mu.RLock()
	if st, inVoice := s.states[identity]; inVoice && st.ChannelID == channelID {
		desire.attributes = serverDeafenAttributes(st.IsServerDeafened)
	}
	s.mu.RUnlock()
	return desire, true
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
