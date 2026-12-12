package services

import (
	"context"
	cryptorand "crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	livekit "github.com/livekit/protocol/livekit"
)

// MoveHandoverTopic is the LiveKit data topic a moved user's native engine listens on.
const MoveHandoverTopic = "mqvi.voice.move"

// defaultMoveHandoverGrace is how long a moved user may stay in the old room after each hand-over: long
// enough for a native engine to switch rooms. One still there is sent it once more, so a client that
// ignores both stays about twice this before it is removed (client NATIVE_MOVE_WAIT_MS waits for both).
const defaultMoveHandoverGrace = 8 * time.Second

// moveHandover is what MoveUser captured under mu for the hand-over that runs after it.
type moveHandover struct {
	seq             uint64
	userID          string
	username        string
	displayName     string
	sourceServerID  string
	sourceChannelID string
	sourceInstance  string            // the source room's instance at the move; "" only if the channel was never bound
	sourceKeys      map[string]string // the source channel's room passphrases at the move, by room name
	target          *models.Channel
	resent          bool // sent a second time at the end of the grace
}

// moveHandoverEnvelope is the data message the moved user receives in the old room: the move, as the
// exact bytes the MAC covers, and the MAC under the user's move key (signMove).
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

// errMovedAlreadyLeft: the moved user was out of the old room before the hand-over (a desktop swaps
// rooms on the force-move event itself), so there is nothing to hand over and nothing to remove.
var errMovedAlreadyLeft = errors.New("moved user already out of the old room")

// handOverMove sends the moved user the target room over the old one, then settles both rooms after
// the grace; on failure it removes them at once, as moves did before hand-overs. A move that finds
// nobody in the old room is tried again on every step of a grace (awaitOldRoom). Returns early when
// the service stops. MUST NOT be called under mu (DB lookups, LiveKit calls).
func (s *voiceService) handOverMove(h moveHandover) {
	switch s.callPlacement(h) {
	case callOutOfVoice:
		// Taken out of voice before the hand-over went: nothing to follow, and no target to hear.
		s.removeParticipantFromLiveKit(h.sourceServerID, h.sourceChannelID, h.userID, h.sourceInstance)
		return
	case callJoinedAnew:
		// Joined a channel themselves since: that join owns the call. The desktop share the move ended is
		// all that is left to take out of the old room.
		s.removeShareFromOldRoom(h)
		return
	}
	targetInstance, err := s.sendMoveHandover(h)
	if errors.Is(err, errMovedAlreadyLeft) && !h.resent {
		h, targetInstance, err = s.awaitOldRoom(h)
	}
	if errors.Is(err, errMovedAlreadyLeft) || errors.Is(err, errMoveSuperseded) {
		log.Printf("[voice] move hand-over not sent user=%s source=%s: %v", h.userID, h.sourceChannelID, err)
		return
	}
	if err != nil {
		s.logWarn(models.LogCategoryVoice, &h.userID, "move hand-over not sent; removing from the old room now", map[string]string{
			"source_channel": h.sourceChannelID, "target_channel": h.target.ID, "error": err.Error(),
		})
		s.removeParticipantFromLiveKit(h.sourceServerID, h.sourceChannelID, h.userID, h.sourceInstance)
		return
	}
	sentAt := time.Now() // after the hand-over's token was minted
	if !s.waitGrace(h, targetInstance, sentAt) {
		return
	}
	if !h.resent && s.stillWhereMoved(h) {
		// An engine still joining the old room when the hand-over came ignores it, and has joined by now.
		// Sent once more before the removal; an engine gone from the old room makes it errMovedAlreadyLeft.
		h.resent = true
		s.handOverMove(h)
		return
	}
	s.removeMovedFromOldRoom(h)
	s.settleTarget(h, targetInstance, sentAt)
}

// errMoveSuperseded: the call moved again, or left voice, while this hand-over waited; the later move
// (or the leave) takes over.
var errMoveSuperseded = errors.New("move superseded while waiting for the old room")

// awaitOldRoom sends a hand-over that found nobody in the old room again on every step of a grace. That
// is an engine on its way into it (an earlier move whose hand-over it is still following) or back into it
// (a full reconnect on its old token), or one that has left for good (a desktop swaps rooms itself on the
// force-move event). Sent as soon as the engine is there: until then it publishes in that room with the
// earlier move's token, heard by a channel the user is no longer listed in.
// A move made meanwhile is carried along (latestMove): its own hand-over waits in a room the engine never
// goes to, as the target of a move it never received. Returns the hand-over as finally sent.
func (s *voiceService) awaitOldRoom(h moveHandover) (moveHandover, string, error) {
	const steps = 8
	step := s.moveHandoverGrace / steps
	for i := 0; i < steps; i++ {
		if !s.wait(step) {
			return h, "", errMoveSuperseded
		}
		next, ok := s.latestMove(h)
		if !ok {
			return h, "", errMoveSuperseded
		}
		h = next
		targetInstance, err := s.sendMoveHandover(h)
		if !errors.Is(err, errMovedAlreadyLeft) {
			return h, targetInstance, err
		}
	}
	return h, "", errMovedAlreadyLeft
}

// latestMove is h carried to the move that has the call now, still sent over h's old room with the
// passphrase captured for it. False when the call left voice or was joined anew since.
func (s *voiceService) latestMove(h moveHandover) (moveHandover, bool) {
	s.mu.RLock()
	st, ok := s.states[h.userID]
	if !ok || st.MoveSeq < h.seq {
		s.mu.RUnlock()
		return h, false
	}
	seq, channelID := st.MoveSeq, st.ChannelID
	s.mu.RUnlock()
	if seq == h.seq {
		return h, true
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	target, err := s.channelGetter.GetByID(ctx, channelID)
	if err != nil {
		log.Printf("[voice] move hand-over: later move's channel %s unavailable: %v", channelID, err)
		return h, false
	}
	h.seq, h.target = seq, target
	return h, true
}

// callPlace is where a move finds the user's call when its hand-over is about to go.
type callPlace int

const (
	callByMove     callPlace = iota // placed by this move or a later one
	callOutOfVoice                  // left voice, or taken out of it
	callJoinedAnew                  // joined elsewhere by the user's own join (a new call, MoveSeq 0)
)

func (s *voiceService) callPlacement(h moveHandover) callPlace {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.states[h.userID]
	switch {
	case !ok:
		return callOutOfVoice
	case st.MoveSeq < h.seq:
		return callJoinedAnew
	default:
		return callByMove
	}
}

// sendMoveHandover returns the target room's instance: the target's binding is released when a user
// taken out of voice leaves it empty, and the engine still joins that instance by its token.
func (s *voiceService) sendMoveHandover(h moveHandover) (string, error) {
	ctx, cancel := context.WithTimeout(s.moveContext(h.userID), 10*time.Second)
	defer cancel()

	roomClient, room, err := s.newLiveKitRoomClient(ctx, h.sourceServerID, h.sourceChannelID, h.sourceInstance)
	if err != nil {
		return "", fmt.Errorf("old room client: %w", err)
	}
	// The old room stops hearing the moved user now, as when a move removed them at once: only
	// publishing is taken away, so the hand-over still arrives and the user still hears the room until
	// they leave it. A client that does not follow (an old app asleep) is silenced for the grace.
	if _, err := roomClient.UpdateParticipant(ctx, &livekit.UpdateParticipantRequest{
		Room:       room.name,
		Identity:   h.userID,
		Permission: &livekit.ParticipantPermission{CanSubscribe: true},
	}); err != nil {
		if isLiveKitNotFound(err) {
			s.removeIdentity(ctx, roomClient, room.name, h.sourceChannelID, h.userID, h.userID+"_ss", true)
			return "", errMovedAlreadyLeft
		}
		return "", fmt.Errorf("stop publishing in the old room: %w", err)
	}

	perms, err := s.permResolver.ResolveChannelPermissions(ctx, h.userID, h.target.ID)
	if err != nil {
		return "", fmt.Errorf("resolve target permissions: %w", err)
	}
	// Moved again before this hand-over went: the engine only passes through this target on its way to
	// the later move, and must not be heard there (its server mute would not be in the token either).
	token, err := s.issueChannelToken(ctx, h.userID, h.username, h.displayName, h.target, perms, s.movedOn(h))
	if err != nil {
		return "", fmt.Errorf("issue target token: %w", err)
	}
	targetInstance, _ := s.boundInstance(ctx, h.target.ID) // issueChannelToken has just claimed it

	msg := moveHandoverMessage{
		Seq:         h.seq,
		ChannelID:   h.target.ID,
		ServerID:    h.target.ServerID,
		ChannelName: h.target.Name,
		URL:         token.URL,
		Token:       token.Token,
	}
	if token.E2EEPassphrase != "" {
		oldPassphrase := h.sourceKeys[room.name]
		if oldPassphrase == "" {
			// Never in plain text through the SFU. The engine joins without it: the target's encrypted
			// shares stay dark for this user until the call is joined again.
			s.logWarn(models.LogCategoryVoice, &h.userID, "move hand-over: no source passphrase to seal the target's with", map[string]string{
				"source_channel": h.sourceChannelID, "room": room.name,
			})
		} else if msg.E2EESealed, err = sealMovePassphrase(oldPassphrase, token.E2EEPassphrase, h.target.ID, cryptorand.Reader); err != nil {
			return "", fmt.Errorf("seal target passphrase: %w", err)
		}
	}
	move, err := json.Marshal(msg)
	if err != nil {
		return "", fmt.Errorf("encode hand-over: %w", err)
	}
	moveKey, err := moveKeyFor(s.encryptionKey, h.userID)
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(moveHandoverEnvelope{V: moveHandoverVersion, Move: string(move), MAC: signMove(moveKey, move)})
	if err != nil {
		return "", fmt.Errorf("encode hand-over envelope: %w", err)
	}
	// A desktop share has no part in the hand-over: it goes now.
	s.removeIdentity(ctx, roomClient, room.name, h.sourceChannelID, h.userID, h.userID+"_ss", true)
	topic := MoveHandoverTopic
	if _, err := roomClient.SendData(ctx, &livekit.SendDataRequest{
		Room:                  room.name,
		Data:                  payload,
		Kind:                  livekit.DataPacket_RELIABLE,
		DestinationIdentities: []string{h.userID},
		Topic:                 &topic,
	}); err != nil {
		if isLiveKitNotFound(err) {
			return "", errMovedAlreadyLeft // left (and the room closed) since publishing was stopped
		}
		return "", fmt.Errorf("send hand-over: %w", err)
	}
	return targetInstance, nil
}

// waitGrace waits out the grace after a hand-over. A user taken out of voice meanwhile (kicked, left)
// is removed from the target at once and on every step after it: their engine may be joining it with
// the hand-over's token, and would otherwise hear the room until the grace ended. False when the
// service stops.
func (s *voiceService) waitGrace(h moveHandover, targetInstance string, sentAt time.Time) bool {
	const steps = 8
	step := s.moveHandoverGrace / steps
	for i := 0; i < steps; i++ {
		if !s.wait(step) {
			return false
		}
		if !s.inVoice(h.userID) {
			s.settleTarget(h, targetInstance, sentAt)
		}
	}
	return true
}

// moveContext carries the moved user's edge region, from their last voice token request, into the
// hand-over: an empty target is placed by it as the user's own join would place it (pickInstance).
func (s *voiceService) moveContext(userID string) context.Context {
	s.mu.RLock()
	region := s.clientRegions[userID]
	s.mu.RUnlock()
	return context.WithValue(context.Background(), ctxkeys.ClientRegion, region)
}

// movedOn reports whether a later move has taken the user's call on from this move's target.
func (s *voiceService) movedOn(h moveHandover) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.states[h.userID]
	return ok && st.MoveSeq > h.seq
}

// inVoice reports whether the user is in voice anywhere.
func (s *voiceService) inVoice(userID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	_, ok := s.states[userID]
	return ok
}

// removeShareFromOldRoom takes the desktop share the move ended out of the old room, on the instance it
// was on at the move: the room may have been released since.
func (s *voiceService) removeShareFromOldRoom(h moveHandover) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	roomClient, room, err := s.newLiveKitRoomClient(ctx, h.sourceServerID, h.sourceChannelID, h.sourceInstance)
	if err != nil {
		if !errors.Is(err, errChannelNotBound) {
			log.Printf("[voice] move: old room client for the share failed channel=%s: %v", h.sourceChannelID, err)
		}
		return
	}
	s.removeIdentity(ctx, roomClient, room.name, h.sourceChannelID, h.userID, h.userID+"_ss", true)
}

// stillWhereMoved reports whether the user's call is still where this move put it.
func (s *voiceService) stillWhereMoved(h moveHandover) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.states[h.userID]
	return ok && st.ChannelID == h.target.ID && st.MoveSeq == h.seq
}

// removeMovedFromOldRoom removes the moved user, and their desktop share participant, from the old
// room if they are still in it. Gone already is the expected case: the engine switched rooms itself.
// A user back in the source channel by the end of the grace (moved back, or joined it again) keeps the
// room, and gets back the speaking right the hand-over took: an engine that never followed the move
// (it was still joining) was otherwise left in its own channel unheard, its mic shown as on.
func (s *voiceService) removeMovedFromOldRoom(h moveHandover) {
	s.mu.RLock()
	state, inVoice := s.states[h.userID]
	back := inVoice && state.ChannelID == h.sourceChannelID
	s.mu.RUnlock()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	roomClient, room, err := s.newLiveKitRoomClient(ctx, h.sourceServerID, h.sourceChannelID, h.sourceInstance)
	if errors.Is(err, errChannelNotBound) {
		return // the source room was released meanwhile, and nobody is left in it to remove
	}
	if err != nil {
		s.logError(models.LogCategoryVoice, &h.userID, "move hand-over: old room client init failed", map[string]string{
			"source_channel": h.sourceChannelID, "error": err.Error(),
		})
		return
	}
	if back {
		s.writeChannelPermission(ctx, roomClient, room.name, h.sourceChannelID, h.userID)
		return
	}
	s.removeIdentity(ctx, roomClient, room.name, h.sourceChannelID, h.userID, h.userID, true)
	s.removeIdentity(ctx, roomClient, room.name, h.sourceChannelID, h.userID, h.userID+"_ss", true)
}

// settleTarget puts right a target room the engine reached after the call left it during the grace,
// unseen there while the page may be asleep: out of voice (kicked, left) or in voice elsewhere by a
// join of their own, it is removed from it. Moved on again, it is left to that move, whose hand-over
// is sent again over this room after its own grace (handOverMove), sealed with this room's passphrase
// as captured at that move: by now an emptied room has lost its own.
// A token minted for the target after the hand-over is a join of their own and is left alone.
func (s *voiceService) settleTarget(h moveHandover, targetInstance string, sentAt time.Time) {
	s.mu.RLock()
	st, inVoice := s.states[h.userID]
	keep := inVoice && (st.ChannelID == h.target.ID || st.MoveSeq > h.seq)
	pj, pending := s.pendingJoins[h.target.ID][h.userID]
	rejoining := pending && pj.deadline.After(sentAt.Add(pendingJoinTTL))
	s.mu.RUnlock()
	if keep || rejoining {
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	roomClient, room, err := s.newLiveKitRoomClient(ctx, h.target.ServerID, h.target.ID, targetInstance)
	if errors.Is(err, errChannelNotBound) {
		return // never bound: no room to be in
	}
	if err != nil {
		s.logError(models.LogCategoryVoice, &h.userID, "move hand-over: target room client init failed", map[string]string{
			"target_channel": h.target.ID, "error": err.Error(),
		})
		return
	}
	s.removeIdentity(ctx, roomClient, room.name, h.target.ID, h.userID, h.userID, true)
	s.removeIdentity(ctx, roomClient, room.name, h.target.ID, h.userID, h.userID+"_ss", true)
}
