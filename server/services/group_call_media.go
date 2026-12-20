package services

import (
	"context"
	"fmt"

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
}

func (g *GroupCalls) retireRoomLocked(c *groupCall) {
	if c.roomID == "" {
		return
	}
	delete(g.byRoom, c.roomID)
	g.calls.scheduleRoomDelete(callRoom{instanceID: c.instance, name: callRoomNameFor(c.roomID)})
}

func (c *groupCall) owner(user, app, sid string) *groupPeer {
	p := c.peers[user]
	if !c.active || p == nil || sid == "" || p.sid != sid || !sameInstance(p.app, app) {
		return nil
	}
	return p
}

func (g *GroupCalls) token(ctx context.Context, c *groupCall, user, app, sid string) (*models.CallMediaToken, error) {
	s := g.calls
	s.mu.RLock()
	p := c.owner(user, app, sid)
	room, pinned := c.roomID, c.instance
	s.mu.RUnlock()
	if p == nil {
		return nil, pkg.ErrForbidden
	}
	members, err := repository.GroupCallRoster(ctx, g.db, c.group, c.caller, user)
	if err != nil {
		return nil, err
	}
	if members[user].Membership != p.member {
		return nil, pkg.ErrForbidden
	}
	// Recheck the exact participant and generation across every SFU operation.
	valid := func() bool { return g.byRoom[room] == c && c.owner(user, app, sid) == p }
	var creds *roomCredentials
	for {
		creds, err = s.rooms.resolve(ctx, pinned)
		if err != nil {
			return nil, fmt.Errorf("resolve group call room: %w", err)
		}
		s.mu.Lock()
		if !valid() {
			s.mu.Unlock()
			return nil, pkg.ErrForbidden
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
	err = s.rooms.ensure(ctx, creds, name)
	var token string
	if err == nil {
		token, err = signCallToken(creds, name, user)
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if g.byRoom[room] != c {
		// A late CreateRoom may have beaten the first deletion.
		s.scheduleRoomDelete(callRoom{instanceID: creds.InstanceID, name: name})
	}
	if !valid() {
		return nil, pkg.ErrForbidden
	}
	if err != nil {
		return nil, fmt.Errorf("prepare group call media: %w", err)
	}
	return &models.CallMediaToken{URL: creds.URL, Token: token}, nil
}
