package services

import (
	"context"
	"crypto/subtle"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/ws"
	"github.com/google/uuid"
)

const groupAloneTimeout = 30 * time.Second

func (g *GroupCalls) startLocked(group string, kind models.P2PCallType, p *groupPeer, members map[string]repository.GroupCallMember) models.GroupCallState {
	s := g.calls
	c := &groupCall{id: uuid.NewString(), group: group, caller: p.user, kind: kind, deadline: time.Now().Add(ringingTimeout),
		peers: map[string]*groupPeer{p.user: p}, ringing: make(map[string]*GroupRing), audience: make(map[string]string)}
	p.endKey, p.rejoinKey = newEndKey(), newEndKey()
	g.byGroup[group], g.byID[c.id] = c, c
	s.userCalls[p.user] = c.id
	for user, m := range members {
		c.audience[user] = m.Membership
		if !m.Ring || s.userCalls[user] != "" {
			continue
		}
		push := m.Push && g.push != nil && s.actions != nil && s.graceWindow > 0
		if app, _ := g.sockets.GroupCallSocket(user, "", ""); app == "" && !push {
			continue
		}
		r := &GroupRing{ID: uuid.NewString(), Call: c.id, Group: group, User: user, Membership: m.Membership, Caller: p.user, Type: kind, Deadline: c.deadline}
		c.ringing[user], g.rings[r.ID], s.userCalls[user] = r, r, c.id
		if push {
			r.pushed = true
			// Open the cancellation gate before publishing the ring. Delivery and
			// the last roster check run on the push worker outside the registry.
			g.push.NotifyGroupCall(user, *r, func(ctx context.Context) bool {
				fresh, err := repository.GroupCallRoster(ctx, g.db, group, p.user, user)
				s.mu.RLock()
				defer s.mu.RUnlock()
				recipient := fresh[user]
				return err == nil && recipient.Membership == r.Membership && recipient.Ring &&
					g.rings[r.ID] == r && time.Now().Before(c.deadline)
			})
		}
	}
	c.ringTimer = time.AfterFunc(time.Until(c.deadline), func() { g.timeout(c) })
	g.changedLocked(c)
	return g.viewLocked(c, p.user, p.member, p)
}

// Send an invalidation, never a roster, end key or other user's ring state.
func (g *GroupCalls) changedLocked(c *groupCall) {
	users := make([]string, 0, len(c.audience))
	for id := range c.audience {
		users = append(users, id)
	}
	g.calls.hub.BroadcastToUsers(users, ws.Event{Op: ws.OpGroupCallChanged, Data: c.group})
}

func (g *GroupCalls) stopRingLocked(c *groupCall, user, exceptDevice string) {
	r := c.ringing[user]
	if r == nil {
		return
	}
	delete(c.ringing, user)
	delete(g.rings, r.ID)
	g.calls.removeUserMapping(user, c.id)
	if r.pushed {
		g.push.NotifyGroupCallCancel(user, *r, exceptDevice)
	}
}

func (g *GroupCalls) timeout(c *groupCall) {
	g.calls.mu.Lock()
	defer g.calls.mu.Unlock()
	if g.byID[c.id] != c {
		return
	}
	if !c.active {
		g.finishLocked(c)
		return
	}
	for user := range c.ringing {
		g.stopRingLocked(c, user, "")
	}
	g.changedLocked(c)
}

func (g *GroupCalls) releaseLocked(c *groupCall, p *groupPeer) {
	if p.grace != nil {
		p.grace.Stop()
		p.grace = nil
	}
	delete(c.peers, p.user)
	g.calls.removeUserMapping(p.user, c.id)
	if c.active {
		g.calls.voice.EndDMCall(c.id, p.user, "")
	}
}

func (g *GroupCalls) finishLocked(c *groupCall) {
	c.ringTimer.Stop()
	if c.alone != nil {
		c.alone.Stop()
	}
	for user := range c.ringing {
		g.stopRingLocked(c, user, "")
	}
	for _, p := range c.peers {
		g.releaseLocked(c, p)
	}
	g.retireRoomLocked(c)
	delete(g.byID, c.id)
	delete(g.byGroup, c.group)
	g.changedLocked(c)
}

type groupDepartureReason int

const (
	leftCall groupDepartureReason = iota
	accessRevoked
)

func (g *GroupCalls) leaveLocked(c *groupCall, p *groupPeer, reason groupDepartureReason) {
	if g.byID[c.id] != c || c.peers[p.user] != p {
		return
	}
	if len(c.peers) == 1 {
		g.finishLocked(c)
		return
	}
	g.releaseLocked(c, p)
	if reason == accessRevoked {
		g.rotateLocked(c)
	} else if p.grantedRoom == c.roomID || c.departures[p.user] != nil {
		// An earlier visit may still have a usable token even if this
		// visit ended before requesting a new one. A pending removal may
		// cover only an old share, so it does not stand in for this one.
		g.removeDepartedLocked(c, p.user)
	}
	if len(c.peers) == 1 {
		var timer *time.Timer
		timer = time.AfterFunc(groupAloneTimeout, func() {
			g.calls.mu.Lock()
			defer g.calls.mu.Unlock()
			if g.byID[c.id] == c && c.alone == timer {
				g.finishLocked(c)
			}
		})
		c.alone = timer
	}
	g.changedLocked(c)
}

func (g *GroupCalls) graceLocked(c *groupCall, p *groupPeer) {
	if p.grace != nil {
		p.grace.Stop()
	}
	if g.calls.graceWindow <= 0 {
		g.leaveLocked(c, p, leftCall)
		return
	}
	var timer *time.Timer
	timer = time.AfterFunc(g.calls.graceWindow, func() {
		g.calls.mu.Lock()
		defer g.calls.mu.Unlock()
		if p.grace == timer {
			g.leaveLocked(c, p, leftCall)
		}
	})
	p.grace = timer
}

func (g *GroupCalls) control(id, key string, end bool) (bool, error) {
	if g == nil {
		return false, nil
	}
	g.calls.mu.Lock()
	defer g.calls.mu.Unlock()
	c := g.byID[id]
	if c == nil {
		return false, nil
	}
	for _, p := range c.peers {
		if subtle.ConstantTimeCompare([]byte(p.endKey), []byte(key)) != 1 {
			continue
		}
		if end {
			g.leaveLocked(c, p, leftCall)
		} else if p.grace != nil {
			g.graceLocked(c, p)
		}
		return true, nil
	}
	return true, pkg.ErrUnauthorized
}

// An old departure must never evict a new membership for the same account.
func (g *GroupCalls) membershipChanged(a GroupActor, removed bool) {
	if g == nil {
		return
	}
	g.calls.mu.Lock()
	defer g.calls.mu.Unlock()
	for read := range g.reads {
		if read.group == a.Group && (read.user == "" || read.user == a.User) {
			read.stale = true
		}
	}
	c := g.byGroup[a.Group]
	if c == nil || c.audience[a.User] != a.Membership {
		return
	}
	if removed {
		// Deliver the final invalidation while still holding the registry
		// lock. A subsequent state read enforces the committed membership.
		defer delete(c.audience, a.User)
	}
	if r := c.ringing[a.User]; r != nil && r.Membership == a.Membership {
		g.stopRingLocked(c, a.User, "")
		g.changedLocked(c)
	}
	if p := c.peers[a.User]; removed && p != nil && p.member == a.Membership {
		g.leaveLocked(c, p, accessRevoked)
	} else if removed && c.departures[a.User] != nil {
		// The member left the call before leaving the group.
		g.rotateLocked(c)
		g.changedLocked(c)
	}
}

func (g *GroupCalls) blockLocked(a, b string) {
	for read := range g.reads {
		if (read.caller == a && (read.user == "" || read.user == b)) || (read.caller == b && (read.user == "" || read.user == a)) {
			read.stale = true
		}
	}
	for _, user := range []string{a, b} {
		c := g.byID[g.calls.userCalls[user]]
		if c != nil && c.ringing[user] != nil && (c.caller == a || c.caller == b) {
			g.stopRingLocked(c, user, "")
			g.changedLocked(c)
		}
	}
}
