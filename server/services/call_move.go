package services

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/ws"
)

// A running call moves to another of the user's own devices, as channel voice does: the server hands
// that side over, the new device joins the room under the same identity and pushes the old one out.
// The side's keys change with it. A sleeping phone hangs up by itself when its media drops, and with
// a key that still worked it would end the call that has just left it.

// CallMoveService is what a user's devices need to carry a 1:1 call from one to another. A group call
// moves through GroupCalls.Command.
type CallMoveService interface {
	MoveCall(ctx context.Context, userID, authSessionID, socketID, callID string) (*models.P2PCallBroadcast, error)
	CurrentCall(ctx context.Context, userID string) (*models.P2PCallBroadcast, error)
	RejoinCall(ctx context.Context, callID, key string) (*models.CallMediaToken, error)
}

const (
	shareRemovalAttempts = 3
	shareRemovalTimeout  = 4 * time.Second
	shareRemovalRetry    = 250 * time.Millisecond
)

// callSide is one participant's half of a 1:1 call.
type callSide struct {
	socket, login, app, device, endKey, rejoinKey *string
	moves                                         *int
}

func sideOf(c *models.P2PCall, userID string) (callSide, bool) {
	switch userID {
	case c.CallerID:
		return callSide{&c.CallerSessionID, &c.CallerAuthSessionID, &c.CallerInstanceID, &c.CallerDeviceID, &c.CallerEndKey, &c.CallerRejoinKey, &c.CallerMoves}, true
	case c.ReceiverID:
		return callSide{&c.ReceiverSessionID, &c.ReceiverAuthSessionID, &c.ReceiverInstanceID, &c.ReceiverDeviceID, &c.ReceiverEndKey, &c.ReceiverRejoinKey, &c.ReceiverMoves}, true
	}
	return callSide{}, false
}

// MoveCall hands the user's side of an answered call to the app behind socketID. The app already
// holding it gets the same answer again, so a lost reply is safe to repeat.
func (s *P2PCallService) MoveCall(ctx context.Context, userID, sid, socketID, callID string) (*models.P2PCallBroadcast, error) {
	out, err := s.moveCall(ctx, userID, sid, socketID, callID)
	if err != nil {
		s.logMoveRefusal(ctx, userID, callID, err)
	}
	return out, err
}

func (s *P2PCallService) moveCall(ctx context.Context, userID, sid, socketID, callID string) (*models.P2PCallBroadcast, error) {
	if s.rooms == nil || userID == "" || sid == "" || socketID == "" {
		return nil, pkg.ErrForbidden
	}
	s.mu.RLock()
	call := s.activeCalls[callID]
	if call == nil {
		s.mu.RUnlock()
		return nil, pkg.ErrNotFound
	}
	people := *call
	s.mu.RUnlock()
	if _, ok := sideOf(&people, userID); !ok {
		return nil, pkg.ErrForbidden
	}
	// Read before anything changes: a failed lookup must not leave the call with an app that was never told.
	caller, receiver, err := s.callPeople(ctx, &people)
	if err != nil {
		return nil, fmt.Errorf("move call %s: %w", callID, err)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, fmt.Errorf("move call %s: %w", callID, err)
	}
	if s.activeCalls[callID] != call {
		return nil, pkg.ErrNotFound
	}
	if call.Status != models.P2PCallStatusActive {
		return nil, pkg.ErrConflict
	}
	// Resolved under s.mu, so a revocation cannot complete between the lookup and the binding.
	app, device := s.sessions.CallSocket(userID, socketID, sid)
	if app == "" {
		return nil, pkg.ErrForbidden
	}
	side, _ := sideOf(call, userID) // a participant, checked above; the two ids never change
	if sameInstance(*side.app, app) && *side.login == sid {
		*side.socket = socketID
		s.stopGraceTimer(callID, userID)
	} else {
		old := *side.app
		*side.socket, *side.login, *side.app, *side.device = socketID, sid, app, device
		*side.endKey, *side.rejoinKey = newEndKey(), newEndKey()
		*side.moves++
		s.stopGraceTimer(callID, userID)
		s.tellMovedLocked(userID, old, app, callID, *side.moves)
		s.removeMovedShareLocked(call, userID)
		log.Printf("[p2p] call %s moved to another app of user=%s", callID, userID)
		s.logMove(userID, callID, *side.moves)
	}
	out := s.runningCall(call, caller, receiver)
	out.EndKey, out.KeepAliveMs, out.MoveSeq = *side.endKey, s.keepAliveInterval(), *side.moves
	out.RejoinKey = *side.rejoinKey
	return out, nil
}

// RejoinCall is a new room token for the app a 1:1 call moved to, asked for by its native layer. The
// device the call left can come back with its old token and push this one out of the room.
func (s *P2PCallService) RejoinCall(ctx context.Context, callID, key string) (*models.CallMediaToken, error) {
	s.mu.RLock()
	var userID, app, login string
	if call := s.activeCalls[callID]; call != nil && key != "" {
		for _, user := range []string{call.CallerID, call.ReceiverID} {
			side, _ := sideOf(call, user) // both are participants
			if subtle.ConstantTimeCompare([]byte(*side.rejoinKey), []byte(key)) == 1 {
				userID, app, login = user, *side.app, *side.login
			}
		}
	}
	s.mu.RUnlock()
	if userID == "" {
		return nil, pkg.ErrForbidden
	}
	return s.TokenForCall(ctx, userID, callID, app, login)
}

// CurrentCall is the user's answered 1:1 call as any of their devices may see it, or nil. It carries no
// key: holding the call is what MoveCall gives.
func (s *P2PCallService) CurrentCall(ctx context.Context, userID string) (*models.P2PCallBroadcast, error) {
	s.mu.RLock()
	call := s.activeCalls[s.userCalls[userID]]
	if call == nil || call.Status != models.P2PCallStatusActive {
		s.mu.RUnlock()
		return nil, nil
	}
	state := *call
	s.mu.RUnlock()
	caller, receiver, err := s.callPeople(ctx, &state)
	if err != nil {
		return nil, fmt.Errorf("current call: %w", err)
	}
	return s.runningCall(&state, caller, receiver), nil
}

func (s *P2PCallService) callPeople(ctx context.Context, call *models.P2PCall) (caller, receiver *models.User, err error) {
	if caller, err = s.userGetter.GetByID(ctx, call.CallerID); err != nil {
		return nil, nil, fmt.Errorf("caller lookup: %w", err)
	}
	if receiver, err = s.userGetter.GetByID(ctx, call.ReceiverID); err != nil {
		return nil, nil, fmt.Errorf("receiver lookup: %w", err)
	}
	return caller, receiver, nil
}

// runningCall is an answered call with its start time, so the duration carries on.
func (s *P2PCallService) runningCall(call *models.P2PCall, caller, receiver *models.User) *models.P2PCallBroadcast {
	out := s.buildBroadcast(call, caller, receiver)
	acceptedAt := call.AcceptedAt
	out.AcceptedAt = &acceptedAt
	return &out
}

// tellMovedLocked tells the app that lost a call, 1:1 or group, that another of the user's apps has it.
// Queued under s.mu, so two quick moves reach an app in the order they happened.
func (s *P2PCallService) tellMovedLocked(userID, old, current, callID string, seq int) {
	// An empty app would reach every socket of the user, the new holder's included.
	if old == "" || old == current {
		return
	}
	s.hub.BroadcastToUserApp(userID, old, ws.Event{Op: ws.OpCallMoved, Data: ws.CallMovedData{CallID: callID, MoveSeq: seq}})
}

func (s *P2PCallService) logMove(userID, callID string, seq int) {
	if s.appLogger != nil {
		s.appLogger.Log(models.LogLevelInfo, models.LogCategoryVoice, &userID, nil, "call moved to another device",
			map[string]string{"call_id": callID, "move": fmt.Sprint(seq)})
	}
}

// logMoveRefusal skips a call that ended or is not answered: pressing the button as that happens is ordinary.
func (s *P2PCallService) logMoveRefusal(ctx context.Context, userID, callID string, err error) {
	if s.appLogger == nil || ctx.Err() != nil || errors.Is(err, pkg.ErrNotFound) || errors.Is(err, pkg.ErrConflict) {
		return
	}
	s.appLogger.Log(models.LogLevelWarn, models.LogCategoryVoice, &userID, nil, "call move refused",
		map[string]string{"call_id": callID, "error": err.Error()})
}

// removeMovedShareLocked takes the old device's screen share out of the room. The share is a separate
// participant, so the new device's connection does not push it out.
func (s *P2PCallService) removeMovedShareLocked(call *models.P2PCall, userID string) {
	if call.MediaInstanceID == "" {
		return // no room yet, so no share was ever granted
	}
	key := graceKey(call.ID, userID)
	room := callRoom{instanceID: call.MediaInstanceID, name: callRoomNameFor(call.ID)}
	previous, done := s.shareRemovals[key], make(chan struct{})
	if s.shareRemovals == nil {
		s.shareRemovals = make(map[string]chan struct{})
	}
	s.shareRemovals[key] = done
	// Bounded by the attempts below. A share grant waits for done.
	go func() {
		defer close(done)
		if previous != nil {
			<-previous
		}
		err := s.removeShare(room, userID)
		s.mu.Lock()
		if s.shareRemovals[key] == done {
			delete(s.shareRemovals, key)
		}
		ended := s.activeCalls[call.ID] != call
		s.mu.Unlock()
		if err != nil && !ended {
			log.Printf("[p2p] call %s: old screen share not removed: %v", call.ID, err)
			s.logError(&userID, "old device's screen share not removed after a call moved", map[string]string{
				"call_id": call.ID, "error": err.Error(),
			})
		}
	}()
}

func (s *P2PCallService) removeShare(room callRoom, userID string) error {
	var err error
	for attempt := range shareRemovalAttempts {
		if attempt > 0 {
			time.Sleep(shareRemovalRetry << (attempt - 1))
		}
		ctx, cancel := context.WithTimeout(context.Background(), shareRemovalTimeout)
		err = s.rooms.removeParticipant(ctx, room, screenShareIdentity(userID))
		cancel()
		if err == nil {
			return nil
		}
	}
	return fmt.Errorf("remove moved share: %w", err)
}

// moveLocked gives the user's place in a group call to p, another of their apps. The place itself, its
// voice reservation and the alone timer stay: nobody left.
func (g *GroupCalls) moveLocked(c *groupCall, me, p *groupPeer) {
	if me.grace != nil {
		me.grace.Stop()
		me.grace = nil
	}
	p.endKey, p.rejoinKey = newEndKey(), newEndKey()
	// The old device may still be in the room under this identity. A leave before the new one's first
	// token has to remove it.
	p.grantedRoom = me.grantedRoom
	c.peers[p.user] = p
	if c.moves == nil {
		c.moves = make(map[string]int)
	}
	c.moves[p.user]++
	g.calls.tellMovedLocked(p.user, me.app, p.app, c.id, c.moves[p.user])
	if me.sharedRoom != "" && me.sharedRoom == c.roomID {
		g.removeLocked(c, p.user, screenShareIdentity(p.user))
	}
	log.Printf("[calls] group call %s moved to another app of user=%s", c.id, p.user)
	g.calls.logMove(p.user, c.id, c.moves[p.user])
}
