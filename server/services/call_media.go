package services

import (
	"context"
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
)

type CallMediaService interface {
	TokenForCall(ctx context.Context, userID, callID, instanceID, authSessionID string) (*models.CallMediaToken, error)
	ScreenShareTokenForCall(ctx context.Context, userID, callID, instanceID, authSessionID string) (*models.CallMediaToken, error)
	// RecordCallShareStop logs a share in a call that ended without the user pressing stop.
	RecordCallShareStop(userID, callID, engine, reason, detail string, aliveMs int64)
	// RecordCallShareFallback logs a share in a call that the native helper could not carry.
	RecordCallShareFallback(userID, callID, engine, reason, detail string)
}

// A connection ID is ephemeral. Bind media to its authenticated login as well as
// its app instance, since other devices see instance IDs on call events.
type CallSessionReader interface {
	CallAuthSession(userID, socketID string) string
	CallSocket(userID, socketID, authSessionID string) (app, device string)
}

type callRoom struct {
	instanceID string
	name       string
}

type CallRooms interface {
	ensure(ctx context.Context, creds *roomCredentials, name string) error
	resolve(ctx context.Context, instanceID string) (*roomCredentials, error)
	delete(ctx context.Context, room callRoom) error
	list(ctx context.Context) ([]callRoom, error)
	exists(ctx context.Context, creds *roomCredentials, name string) (bool, error)
	removeParticipant(ctx context.Context, room callRoom, user string) error
	participants(ctx context.Context, room callRoom) ([]string, error)
}

// RetagCallSession follows a verified password change, including during the
// reconnect grace period. The app, device and socket ownership stay unchanged.
func (s *P2PCallService) RetagCallSession(userID, from, to string) {
	if from == "" || to == "" || from == to {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.groups != nil {
		if c := s.groups.byID[s.userCalls[userID]]; c != nil {
			s.invalidateRingChecksLocked(userID, func(sid string) bool { return sid == from })
			if p := c.peers[userID]; p != nil && p.sid == from {
				p.sid = to
			}
			return
		}
	}
	c := s.activeCalls[s.userCalls[userID]]
	if c == nil {
		return
	}
	switch userID {
	case c.CallerID:
		if c.CallerAuthSessionID == from {
			c.CallerAuthSessionID = to
		}
	case c.ReceiverID:
		if c.Status == models.P2PCallStatusRinging {
			s.invalidateRingChecksLocked(userID, func(sid string) bool { return sid == from })
		} else if c.ReceiverAuthSessionID == from {
			c.ReceiverAuthSessionID = to
		}
	}
}

func (s *P2PCallService) invalidateRingChecksLocked(userID string, revoked func(string) bool) {
	for check := range s.ringChecks {
		if check.user == userID && revoked(check.sid) {
			check.revoked = true
		}
	}
}

// A session revocation is terminal even when the page is asleep or a native
// answer has no socket. An unanswered receiver has no owner to tear down.
func (s *P2PCallService) RevokeCallSessions(userID string, revoked func(string) bool) {
	s.mu.Lock()
	s.invalidateRingChecksLocked(userID, revoked)
	if s.groups != nil {
		if c := s.groups.byID[s.userCalls[userID]]; c != nil {
			if p := c.peers[userID]; p != nil && revoked(p.sid) {
				s.groups.leaveLocked(c, p, accessRevoked)
			}
			s.mu.Unlock()
			return
		}
	}
	c := s.activeCalls[s.userCalls[userID]]
	if c != nil && ((c.CallerID == userID && revoked(c.CallerAuthSessionID)) ||
		(c.ReceiverID == userID && c.Status == models.P2PCallStatusActive && revoked(c.ReceiverAuthSessionID))) {
		s.finishCallLocked(c, userID, "", true)
		return
	}
	s.mu.Unlock()
}

// Read under s.mu so a rotation cannot complete between lookup and binding.
func (s *P2PCallService) authSession(userID, socketID string) string {
	if s.sessions == nil {
		return ""
	}
	return s.sessions.CallAuthSession(userID, socketID)
}

// The caller holds s.mu. Both login and app ID must match.
func (s *P2PCallService) mediaOwnerLocked(userID, callID, app, sid string) *models.P2PCall {
	c := s.activeCalls[callID]
	if c == nil || c.Status != models.P2PCallStatusActive || sid == "" {
		return nil
	}
	if userID == c.CallerID && sameInstance(c.CallerInstanceID, app) && c.CallerAuthSessionID == sid {
		return c
	}
	if userID == c.ReceiverID && sameInstance(c.ReceiverInstanceID, app) && c.ReceiverAuthSessionID == sid {
		return c
	}
	return nil
}

func (s *P2PCallService) TokenForCall(ctx context.Context, userID, callID, app, sid string) (*models.CallMediaToken, error) {
	// Deny direct token requests even when the caller bypasses call setup.
	if s.rooms == nil {
		return nil, pkg.ErrForbidden
	}
	if s.groups != nil {
		s.mu.RLock()
		c := s.groups.byID[callID]
		s.mu.RUnlock()
		if c != nil {
			return s.groups.token(ctx, c, userID, app, sid, nil)
		}
	}
	creds, err := s.bindCallRoom(ctx, userID, callID, app, sid)
	if err != nil {
		return nil, err
	}
	name := callRoomNameFor(callID)
	// Idempotent even on refetch. An empty room may have expired during a reconnect.
	createErr := s.rooms.ensure(ctx, creds, name)
	s.mu.RLock()
	live := s.activeCalls[callID] != nil
	owner := s.mediaOwnerLocked(userID, callID, app, sid) != nil
	s.mu.RUnlock()
	if !live {
		// End may have deleted the room before the CreateRoom RPC reached the SFU.
		s.scheduleRoomDelete(callRoom{instanceID: creds.InstanceID, name: name})
	}
	if !owner {
		return nil, pkg.ErrForbidden
	}
	if createErr != nil {
		return nil, fmt.Errorf("prepare call room: %w", createErr)
	}
	token, err := signCallToken(creds, name, userID)
	if err != nil {
		return nil, fmt.Errorf("sign call token: %w", err)
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.mediaOwnerLocked(userID, callID, app, sid) == nil {
		return nil, pkg.ErrForbidden
	}
	return &models.CallMediaToken{URL: creds.URL, Token: token, E2EEEnabled: false}, nil
}

// Pin before creating anything. A simultaneous lookup from another region
// follows the winner, so neither a split call nor an untracked room is possible.
func (s *P2PCallService) bindCallRoom(ctx context.Context, userID, callID, app, sid string) (*roomCredentials, error) {
	s.mu.RLock()
	call := s.mediaOwnerLocked(userID, callID, app, sid)
	if call == nil {
		s.mu.RUnlock()
		return nil, pkg.ErrForbidden
	}
	pinned := call.MediaInstanceID
	s.mu.RUnlock()
	for {
		creds, err := s.rooms.resolve(ctx, pinned)
		if err != nil {
			return nil, fmt.Errorf("resolve call room: %w", err)
		}
		s.mu.Lock()
		if s.mediaOwnerLocked(userID, callID, app, sid) != call {
			s.mu.Unlock()
			return nil, pkg.ErrForbidden
		}
		if call.MediaInstanceID == "" {
			call.MediaInstanceID = creds.InstanceID
		}
		winner := call.MediaInstanceID
		s.mu.Unlock()
		if winner == creds.InstanceID {
			return creds, nil
		}
		if pinned != "" {
			return nil, fmt.Errorf("call room instance changed")
		}
		pinned = winner
	}
}

func signCallToken(room *roomCredentials, roomName, userID string) (string, error) {
	yes, no := true, false
	grant := &auth.VideoGrant{
		RoomJoin:       true,
		Room:           roomName,
		CanPublish:     &yes,
		CanSubscribe:   &yes,
		CanPublishData: &no,
	}
	grant.SetCanPublishSources([]livekit.TrackSource{
		livekit.TrackSource_MICROPHONE, livekit.TrackSource_CAMERA,
		livekit.TrackSource_SCREEN_SHARE, livekit.TrackSource_SCREEN_SHARE_AUDIO,
	})
	// This limits initial admission only. LiveKit refreshes connected clients.
	return auth.NewAccessToken(room.APIKey, room.APISecret).AddGrant(grant).SetIdentity(userID).SetValidFor(24 * time.Hour).ToJWT()
}

const (
	roomDeleteWorkers   = 4
	roomDeleteQueueSize = 64
)

// Hangup runs on the socket event pump. Never wait for a LiveKit RPC or a
// worker slot there. A saturated queue leaves the orphan to the regular sweep.
func (s *P2PCallService) scheduleRoomDelete(room callRoom) {
	if room.instanceID == "" {
		return
	}
	select {
	case s.roomDeletes <- room:
	default:
		log.Printf("[calls] DeleteRoom queue full; retry on sweep")
	}
}

func (s *P2PCallService) deleteRooms(ctx context.Context) {
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
			return
		case room := <-s.roomDeletes:
			s.closeCallRoom(ctx, room)
		}
	}
}

func (s *P2PCallService) closeCallRoom(ctx context.Context, room callRoom) {
	if room.instanceID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := s.rooms.delete(ctx, room); err != nil {
		log.Printf("[calls] DeleteRoom failed instance=%s room=%s; retry on sweep", room.instanceID, room.name)
	}
}

// The single backend owning the platform fleet owns both DM and group calls. A
// process restart loses that registry. The sweep also covers failed deletes
// and CreateRoom requests whose outcome was unknown at hangup.
func (s *P2PCallService) RunCallRoomSweep(ctx context.Context) {
	if s.rooms == nil {
		return
	}
	var workers sync.WaitGroup
	for range roomDeleteWorkers {
		workers.Go(func() { s.deleteRooms(ctx) })
	}
	defer workers.Wait()
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	s.sweepCallRooms(ctx)
	var early <-chan time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.roomSweepWake:
			// Coalesce late joins without delaying the periodic fallback.
			if early == nil {
				early = time.After(time.Second)
			}
			continue
		case <-early:
		case <-ticker.C:
		}
		early = nil
		s.sweepCallRooms(ctx)
	}
}

func (s *P2PCallService) sweepCallRooms(ctx context.Context) {
	rooms, err := s.rooms.list(ctx)
	if err != nil && ctx.Err() == nil {
		log.Print("[calls] incomplete platform room sweep; retry next tick")
	}
	for _, room := range rooms {
		if ctx.Err() != nil {
			return
		}
		id, ok := CallIDFromRoomName(room.name)
		if !ok {
			continue
		}
		s.mu.RLock()
		c := s.activeCalls[id]
		live := c != nil && c.Status == models.P2PCallStatusActive && c.MediaInstanceID == room.instanceID
		if s.groups != nil {
			if gc := s.groups.byRoom[id]; gc != nil && gc.instance == room.instanceID {
				live = true
			}
		}
		s.mu.RUnlock()
		if !live {
			s.closeCallRoom(ctx, room)
		} else if s.groups != nil {
			s.groups.checkDepartures(ctx, room, id)
		}
	}
}

func sameCallLogin(c *models.P2PCall, userID, sid string) bool {
	bound := c.ReceiverAuthSessionID
	if userID == c.CallerID {
		bound = c.CallerAuthSessionID
	}
	return bound != "" && bound == sid
}
