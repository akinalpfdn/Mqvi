package services

import (
	"context"
	cryptorand "crypto/rand"
	"encoding/json"
	"fmt"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	livekit "github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

// MoveHandoverTopic is the LiveKit data topic a moved user's native engine listens on.
const MoveHandoverTopic = "mqvi.voice.move"

// moveHandoverEnvelope is the data message the moved user receives: the move, as the exact bytes the MAC
// covers, and the MAC under the user's move key (signMove).
type moveHandoverEnvelope struct {
	V    int    `json:"v"`
	Move string `json:"move"`
	MAC  string `json:"mac"`
}

// moveHandoverMessage is everything a native engine needs to join the target without the page, which a
// phone may have put to sleep. It passes through the SFU, so the target's E2EE passphrase is sealed
// (sealMovePassphrase).
type moveHandoverMessage struct {
	Seq         uint64 `json:"seq"`
	ChannelID   string `json:"channel_id"`
	ServerID    string `json:"server_id"`
	ChannelName string `json:"channel_name"`
	URL         string `json:"url"`
	Token       string `json:"token"`
	E2EESealed  string `json:"e2ee_sealed,omitempty"`
}

// moveHandoverVersion is the envelope's format; engines ignore any other.
const moveHandoverVersion = 3

// handOver sends the latest move over the room the engine is in (roomName, whose passphrases the engine
// holds are roomKeys): a token for the target, its passphrase sealed with this room's, MACed with the
// user's move key. Returns the target's instance and passphrases: the engine holds those once it follows.
// MUST NOT be called under mu.
func (s *voiceService) handOver(ctx context.Context, roomClient *lksdk.RoomServiceClient, roomName string, roomKeys map[string]string, p courierPlan) (string, map[string]string, error) {
	perms, stamp, err := s.resolveTokenPermissions(ctx, p.target.ServerID, p.userID, p.target.ID)
	if err != nil {
		return "", nil, fmt.Errorf("resolve target permissions: %w", err)
	}
	token, err := s.issueChannelToken(ctx, p.userID, p.username, p.displayName, p.target, perms, stamp, !mayEnterVoice(perms), true)
	if err != nil {
		return "", nil, fmt.Errorf("issue target token: %w", err)
	}
	targetInstance, _ := s.boundInstance(ctx, p.target.ID) // issueChannelToken has just claimed it
	s.mu.RLock()
	targetKeys := s.channelPassphrasesLocked(p.target.ID)
	s.mu.RUnlock()

	msg := moveHandoverMessage{
		Seq:         p.seq,
		ChannelID:   p.target.ID,
		ServerID:    p.target.ServerID,
		ChannelName: p.target.Name,
		URL:         token.URL,
		Token:       token.Token,
	}
	if token.E2EEPassphrase != "" {
		if roomPassphrase := roomKeys[roomName]; roomPassphrase == "" {
			// Never in plain text through the SFU. The engine joins without it: the target's encrypted
			// shares stay dark for this user until the call is joined again.
			s.logWarn(models.LogCategoryVoice, &p.userID, "move hand-over: no passphrase of the engine's room to seal the target's with", map[string]string{
				"room": roomName, "target_channel": p.target.ID,
			})
		} else if msg.E2EESealed, err = sealMovePassphrase(roomPassphrase, token.E2EEPassphrase, p.target.ID, cryptorand.Reader); err != nil {
			return "", nil, fmt.Errorf("seal target passphrase: %w", err)
		}
	}
	move, err := json.Marshal(msg)
	if err != nil {
		return "", nil, fmt.Errorf("encode hand-over: %w", err)
	}
	moveKey, err := moveKeyFor(s.encryptionKey, p.userID)
	if err != nil {
		return "", nil, err
	}
	payload, err := json.Marshal(moveHandoverEnvelope{V: moveHandoverVersion, Move: string(move), MAC: signMove(moveKey, move)})
	if err != nil {
		return "", nil, fmt.Errorf("encode hand-over envelope: %w", err)
	}
	topic := MoveHandoverTopic
	if _, err := roomClient.SendData(roomRPCContext(ctx), &livekit.SendDataRequest{
		Room:                  roomName,
		Data:                  payload,
		Kind:                  livekit.DataPacket_RELIABLE,
		DestinationIdentities: []string{p.userID},
		Topic:                 &topic,
	}); err != nil {
		return "", nil, fmt.Errorf("send hand-over: %w", err)
	}
	return targetInstance, targetKeys, nil
}

// moveContext carries the moved user's edge region, from their last voice token request, into the
// courier: an empty target is placed by it as the user's own join would place it (pickInstance).
func (s *voiceService) moveContext(userID string) context.Context {
	s.mu.RLock()
	region := s.clientRegions[userID]
	s.mu.RUnlock()
	return context.WithValue(context.Background(), ctxkeys.ClientRegion, region)
}
