package services

import (
	"context"
	"log"
	"time"

	"github.com/akinalp/mqvi/pkg"
)

// Keep a record for this room's lifetime. A returning member may reserve
// a place immediately, but a new grant must wait for the old connection's
// removal so it cannot accidentally disconnect the new one.
type groupDeparture struct {
	done     chan struct{}
	pending  bool
	checking bool
	recheck  bool
}

// finishLocked releases everyone waiting for the removal, once.
func (d *groupDeparture) finishLocked() {
	if d.pending {
		d.pending = false
		close(d.done)
	}
}

// strayLocked reports a connection with no current grant behind it: its user left, or came back
// without sharing and the share is one from before.
func (c *groupCall) strayLocked(user string, share bool) bool {
	p := c.peers[user]
	return p == nil || (share && p.sharedRoom != c.roomID)
}

func (g *GroupCalls) rotateLocked(c *groupCall) {
	g.retireRoomLocked(c)
	g.newRoomLocked(c)
}

func (g *GroupCalls) removeDepartedLocked(c *groupCall, user string) {
	g.removeLocked(c, user, user, screenShareIdentity(user))
}

func (g *GroupCalls) removeLocked(c *groupCall, user string, identities ...string) {
	prev := c.departures[user]
	d := &groupDeparture{done: make(chan struct{}), pending: true}
	c.departures[user] = d
	room := callRoom{instanceID: c.instance, name: callRoomNameFor(c.roomID)}
	// Hangup can arrive via a socket, end key or grace timer. Its cleanup
	// must outlive the request, but never hold the call lock during RPCs.
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		var err error
		for _, identity := range identities {
			if err = g.calls.rooms.removeParticipant(ctx, room, identity); err != nil {
				break
			}
		}
		if err == nil && prev != nil {
			// A share removal this one replaced may still be in flight.
			<-prev.done
		}
		g.calls.mu.Lock()
		defer g.calls.mu.Unlock()
		defer d.finishLocked()
		if g.byID[c.id] != c || c.departures[user] != d {
			return
		}
		if err != nil {
			log.Printf("[calls] group participant removal unconfirmed on instance=%s, rotating room", room.instanceID)
			g.rotateLocked(c)
		}
		g.changedLocked(c)
	}()
}

// Never recreate a missing room under a name still usable with old tokens.
// Coalesce simultaneous first joins.
func (g *GroupCalls) prepareRoom(ctx context.Context, c *groupCall, creds *roomCredentials, id string) error {
	s := g.calls
	name := callRoomNameFor(id)
	for {
		s.mu.Lock()
		if g.byRoom[id] != c {
			s.mu.Unlock()
			return pkg.ErrConflict
		}
		if c.opened {
			s.mu.Unlock()
			found, err := s.rooms.exists(ctx, creds, name)
			if err != nil || found {
				return err
			}
			s.mu.Lock()
			if g.byRoom[id] == c {
				g.rotateLocked(c)
				g.changedLocked(c)
			}
			s.mu.Unlock()
			return pkg.ErrConflict
		}
		if wait := c.opening; wait != nil {
			s.mu.Unlock()
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-wait:
				continue
			}
		}
		wait := make(chan struct{})
		c.opening = wait
		s.mu.Unlock()
		err := s.rooms.ensure(ctx, creds, name)
		s.mu.Lock()
		if g.byRoom[id] == c {
			c.opened, c.opening = err == nil, nil
		} else {
			// A late CreateRoom may have beaten the first deletion.
			s.scheduleRoomDelete(callRoom{instanceID: creds.InstanceID, name: name})
		}
		close(wait)
		s.mu.Unlock()
		return err
	}
}

// CheckGroupParticipant receives verified call joins. A webhook may arrive
// after a hangup or out of order, so confirm against the assigned SFU.
func (g *GroupCalls) CheckGroupParticipant(id, identity string) {
	if !g.Enabled() {
		return
	}
	user, share := SplitParticipantIdentity(identity)
	s := g.calls
	s.mu.Lock()
	defer s.mu.Unlock()
	c := g.byRoom[id]
	if c == nil {
		// Both call types use dmcall_<uuid>. An old grant can recreate a
		// retired room on an auto-creating SFU. Never delete on a webhook
		// alone: the sweep checks the platform and current owners again.
		if s.activeCalls[id] == nil {
			select {
			case s.roomSweepWake <- struct{}{}:
			default:
			}
		}
		return
	}
	if !c.strayLocked(user, share) {
		return
	}
	d := c.departures[user]
	if d == nil {
		return
	}
	if d.checking {
		// The in-flight snapshot may predate this join.
		d.recheck = true
		return
	}
	d.checking = true
	room := callRoom{instanceID: c.instance, name: callRoomNameFor(id)}
	go func() {
		// Closed by the bounded removal RPC or retirement of this room.
		<-d.done
		for {
			g.checkDepartures(context.Background(), room, id)
			s.mu.Lock()
			if !d.recheck || g.byRoom[id] != c || c.departures[user] != d || !c.strayLocked(user, true) {
				d.checking = false
				s.mu.Unlock()
				return
			}
			d.recheck = false
			s.mu.Unlock()
		}
	}()
}

// Also run from the periodic sweep when webhooks are delayed or missing.
// Only act if the same departure still applies after the roster read.
func (g *GroupCalls) checkDepartures(ctx context.Context, room callRoom, id string) {
	s := g.calls
	s.mu.RLock()
	c := g.byRoom[id]
	check := make(map[string]*groupDeparture)
	if c != nil && c.instance == room.instanceID {
		for user, d := range c.departures {
			if !d.pending && c.strayLocked(user, true) {
				check[user] = d
			}
		}
	}
	s.mu.RUnlock()
	if len(check) == 0 {
		return
	}
	rpc, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	identities, err := s.rooms.participants(rpc, room)
	if err != nil {
		log.Printf("[calls] group participant sweep incomplete on instance=%s", room.instanceID)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if g.byRoom[id] != c {
		return
	}
	var shares []string
	for _, identity := range identities {
		user, share := SplitParticipantIdentity(identity)
		if d := check[user]; d == nil || c.departures[user] != d || !c.strayLocked(user, share) {
			continue
		}
		if c.peers[user] == nil {
			g.rotateLocked(c)
			g.changedLocked(c)
			return
		}
		shares = append(shares, user)
	}
	// The owner is back in the call. Their old share goes alone, without moving everyone.
	for _, user := range shares {
		g.removeLocked(c, user, screenShareIdentity(user))
	}
}
