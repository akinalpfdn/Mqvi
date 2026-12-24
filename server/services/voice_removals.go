package services

import (
	"context"
	"log"
	"time"
)

// Removals of a user from a channel's room, from the moment each is certain until LiveKit has answered.
// LiveKit removes an identity, not a connection, and a request on its way cannot be called back. So a
// removal starts only while the user does not belong in the room, and a token for the room is handed out
// only after the removals already under way: the connection it is for cannot be the one they take.

// removalWait bounds how long a token waits: a LiveKit that answers nothing must not keep the user out.
const removalWait = 4 * time.Second

type removalKey struct{ userID, channelID string }

type roomRemovals struct {
	count int
	done  chan struct{} // closed when the last one ends
}

// beginRemovalLocked records a removal of the user from the channel's room; the caller ends it.
// MUST be called under s.mu.Lock.
func (s *voiceService) beginRemovalLocked(userID, channelID string) (end func()) {
	key := removalKey{userID, channelID}
	r := s.removals[key]
	if r == nil {
		r = &roomRemovals{done: make(chan struct{})}
		s.removals[key] = r
	}
	r.count++
	return func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if r.count--; r.count == 0 {
			delete(s.removals, key)
			close(r.done)
		}
	}
}

// beginRemoval is beginRemovalLocked, refused when the user belongs in the room by now. Takes s.mu.
func (s *voiceService) beginRemoval(userID, channelID string) (end func(), ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.belongsInRoomLocked(userID, channelID) {
		return nil, false
	}
	return s.beginRemovalLocked(userID, channelID), true
}

func (s *voiceService) removalUnderWay(userID, channelID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.removals[removalKey{userID, channelID}] != nil
}

// awaitRemovals returns once the removals under way of the user from the channel's room have ended, or
// removalWait passed. MUST NOT be called under s.mu.
func (s *voiceService) awaitRemovals(ctx context.Context, userID, channelID string) {
	s.mu.RLock()
	r := s.removals[removalKey{userID, channelID}]
	s.mu.RUnlock()
	if r == nil {
		return
	}
	limit := time.NewTimer(removalWait)
	defer limit.Stop()
	select {
	case <-r.done:
	case <-ctx.Done():
	case <-s.stopped:
	case <-limit.C:
		log.Printf("[voice] removal of user=%s from channel=%s still unanswered after %s; token handed out", userID, channelID, removalWait)
	}
}
