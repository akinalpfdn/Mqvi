package services

import (
	"context"
	"crypto/subtle"
	"fmt"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/google/uuid"
)

// Room generations use the existing call namespace for webhook filtering
// and orphan cleanup. A generation ID is never a control or notification ID.
func (g *GroupCalls) newRoomLocked(c *groupCall) {
	c.roomID = uuid.NewString()
	g.byRoom[c.roomID] = c
	c.opened, c.opening = false, nil
	c.departures = make(map[string]*groupDeparture)
}

func (g *GroupCalls) retireRoomLocked(c *groupCall) {
	if c.roomID == "" {
		return
	}
	delete(g.byRoom, c.roomID)
	for _, d := range c.departures {
		if d.pending {
			close(d.done)
		}
	}
	g.calls.scheduleRoomDelete(callRoom{instanceID: c.instance, name: callRoomNameFor(c.roomID)})
}

func (c *groupCall) owner(user, app, sid string) *groupPeer {
	p := c.peers[user]
	if !c.active || p == nil || sid == "" || p.sid != sid || !sameInstance(p.app, app) {
		return nil
	}
	return p
}

// CheckRoom combines a native heartbeat with a generation check. No SFU or
// database calls on the steady path. Never disclose another room's name.
func (g *GroupCalls) CheckRoom(id, key, name string) (current, authorized bool) {
	g.calls.mu.Lock()
	defer g.calls.mu.Unlock()
	c := g.byID[id]
	if c == nil || !c.active || key == "" {
		return false, false
	}
	for _, p := range c.peers {
		if subtle.ConstantTimeCompare([]byte(p.rejoinKey), []byte(key)) == 1 {
			if p.grace != nil {
				g.graceLocked(c, p)
			}
			return callRoomNameFor(c.roomID) == name, true
		}
	}
	return false, false
}

// Rejoin lets a native call follow a room rotation while its web view is asleep.
// An end key never grants media access. Limit successful lookups per peer, not per mobile IP.
func (g *GroupCalls) Rejoin(ctx context.Context, id, key string) (*models.CallMediaToken, error) {
	s := g.calls
	s.mu.Lock()
	c := g.byID[id]
	if c != nil && c.active && key != "" {
		for _, p := range c.peers {
			if subtle.ConstantTimeCompare([]byte(p.rejoinKey), []byte(key)) == 1 {
				if time.Since(p.lastRejoin) < 300*time.Millisecond {
					s.mu.Unlock()
					return nil, pkg.ErrConflict
				}
				p.lastRejoin = time.Now()
				user, app, sid := p.user, p.app, p.sid
				s.mu.Unlock()
				return g.token(ctx, c, user, app, sid, p)
			}
		}
	}
	s.mu.Unlock()
	return nil, pkg.ErrForbidden
}

func (g *GroupCalls) token(ctx context.Context, c *groupCall, user, app, sid string, expected *groupPeer) (*models.CallMediaToken, error) {
	s := g.calls
	s.mu.RLock()
	p := c.owner(user, app, sid)
	room, pinned := c.roomID, c.instance
	departure := c.departures[user]
	s.mu.RUnlock()
	if p == nil || (expected != nil && expected != p) {
		return nil, pkg.ErrForbidden
	}
	if departure != nil {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-departure.done:
		}
	}
	members, err := repository.GroupCallRoster(ctx, g.db, c.group, c.caller, user)
	if err != nil {
		return nil, err
	}
	if members[user].Membership != p.member {
		return nil, pkg.ErrForbidden
	}
	// Recheck the exact participant and generation across every SFU operation.
	validate := func() error {
		if g.byID[c.id] != c || c.owner(user, app, sid) != p {
			return pkg.ErrForbidden
		}
		if g.byRoom[room] != c {
			return pkg.ErrConflict
		}
		return nil
	}
	var creds *roomCredentials
	for {
		creds, err = s.rooms.resolve(ctx, pinned)
		if err != nil {
			return nil, fmt.Errorf("resolve group call room: %w", err)
		}
		s.mu.Lock()
		if changed := validate(); changed != nil {
			s.mu.Unlock()
			return nil, changed
		}
		if c.instance == "" {
			c.instance = creds.InstanceID
		}
		winner := c.instance
		s.mu.Unlock()
		if winner == creds.InstanceID {
			break
		}
		if pinned != "" {
			return nil, pkg.ErrConflict
		}
		pinned = winner
	}
	name := callRoomNameFor(room)
	err = g.prepareRoom(ctx, c, creds, room)
	var token string
	if err == nil {
		token, err = signCallToken(creds, name, user)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if changed := validate(); changed != nil {
		return nil, changed
	}
	if err != nil {
		return nil, fmt.Errorf("prepare group call media: %w", err)
	}
	p.grantedRoom = room
	return &models.CallMediaToken{URL: creds.URL, Token: token}, nil
}
