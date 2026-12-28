package services

import (
	"context"
	"database/sql"
	"sort"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/google/uuid"
)

type GroupCallSockets interface {
	GroupCallSocket(user, socket, sid string) (app, device string)
}

type GroupCallPush interface {
	NotifyGroupCall(user string, ring GroupRing, eligible func(context.Context) bool)
	NotifyGroupCallCancel(user string, ring GroupRing, exceptDevice string)
}

// GroupCalls shares the pair registry's mutex and user reservation. Lock
// order remains calls -> voice. SQL and SFU operations run outside both.
type GroupCalls struct {
	calls                 *P2PCallService
	db                    *sql.DB
	sockets               GroupCallSockets
	push                  GroupCallPush
	byGroup, byID, byRoom map[string]*groupCall
	rings                 map[string]*GroupRing
	// A roster read may race a committed departure, block or mute. Invalidate
	// only reads in flight, without retaining a history of departed accounts.
	reads map[*groupRead]struct{}
}

type groupRead struct {
	group, caller, user string
	stale               bool
}

type groupCall struct {
	id, group, caller string
	kind              models.P2PCallType
	active            bool
	deadline          time.Time
	ringTimer, alone  *time.Timer
	peers             map[string]*groupPeer
	ringing           map[string]*GroupRing
	audience          map[string]string
	roomID, instance  string
	opened            bool
	opening           chan struct{}
	departures        map[string]*groupDeparture
	moves             map[string]int // per user, over the whole call
}

type groupPeer struct {
	user, member, socket, app, device, sid, endKey, rejoinKey string
	lastRejoin                                                time.Time
	grace                                                     *time.Timer
	grantedRoom, sharedRoom                                   string
}

// Each recipient gets a distinct notification ID and cancellation gate.
type GroupRing struct {
	ID, Call, Group, User, Membership, Caller string
	Type                                      models.P2PCallType
	Deadline                                  time.Time
	pushed                                    bool
}

func NewGroupCalls(db *sql.DB, s *P2PCallService, sockets GroupCallSockets, push GroupCallPush) *GroupCalls {
	g := &GroupCalls{db: db, calls: s, sockets: sockets, push: push,
		byGroup: make(map[string]*groupCall), byID: make(map[string]*groupCall), byRoom: make(map[string]*groupCall),
		rings: make(map[string]*GroupRing), reads: make(map[*groupRead]struct{})}
	s.groups = g
	return g
}

func (g *GroupCalls) BindMembership(members *GroupDMMembership, chat *GroupChat) {
	members.calls = g
	chat.calls = g
}

func (g *GroupCalls) Enabled() bool { return g != nil && g.calls.rooms != nil }

// A zero snapshot also clears an old ring on reconnect. A group page can
// discover an ongoing call even after declining it or muting the group.
func (g *GroupCalls) State(ctx context.Context, user, group string) (models.GroupCallState, error) {
	var empty models.GroupCallState
	s := g.calls
	s.mu.Lock()
	c := g.byGroup[group]
	if group == "" {
		c = g.byID[s.userCalls[user]]
	}
	if c == nil {
		s.mu.Unlock()
		return empty, nil
	}
	read := &groupRead{group: c.group, user: user, caller: c.caller}
	g.reads[read] = struct{}{}
	s.mu.Unlock()
	members, err := repository.GroupCallRoster(ctx, g.db, c.group, c.caller, user)
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(g.reads, read)
	if err != nil {
		return empty, err
	}
	if read.stale {
		return empty, pkg.ErrConflict
	}
	me, ok := members[user]
	if !ok || g.byID[c.id] != c {
		return empty, nil
	}
	if group == "" && s.userCalls[user] != c.id {
		return empty, nil
	}
	// Members added mid-call can discover it without starting a new ring.
	if _, known := c.audience[user]; !known {
		c.audience[user] = me.Membership
	}
	if r := c.ringing[user]; r != nil && (!me.Ring || me.Membership != r.Membership || !time.Now().Before(r.Deadline)) {
		g.stopRingLocked(c, user, "")
		if group == "" {
			return empty, nil
		}
	}
	return g.viewLocked(c, user, me.Membership, nil), nil
}

func (g *GroupCalls) viewLocked(c *groupCall, user, member string, owner *groupPeer) models.GroupCallState {
	out := models.GroupCallState{ID: c.id, Group: c.group, Caller: c.caller, Type: c.kind, Active: c.active, Membership: member}
	for id := range c.peers {
		out.Participants = append(out.Participants, id)
	}
	// Do not hide a departing listener until the SFU confirms disconnection.
	for id, d := range c.departures {
		if d.pending && id != user && c.peers[id] == nil {
			out.Participants = append(out.Participants, id)
		}
	}
	sort.Strings(out.Participants)
	if r := c.ringing[user]; r != nil && r.Membership == member {
		until := c.deadline
		out.RingID = r.ID
		out.RingUntil = &until
	}
	if p := c.peers[user]; p != nil && p.member == member {
		out.RoomID = c.roomID
		if p == owner {
			out.EndKey = p.endKey
			out.RejoinKey = p.rejoinKey
			out.KeepAliveMs = g.calls.keepAliveInterval()
			out.MoveSeq = c.moves[user]
		}
	}
	return out
}

func (g *GroupCalls) Command(ctx context.Context, user, sid, group string, cmd models.GroupCallCommand) (models.GroupCallState, error) {
	var empty models.GroupCallState
	if !g.Enabled() {
		return empty, pkg.ErrForbidden
	}
	if group == "" || sid == "" || cmd.SocketID == "" || cmd.Membership == "" {
		return empty, pkg.ErrBadRequest
	}
	switch cmd.Action {
	case "start":
		if cmd.CallID != "" || (cmd.CallType != models.P2PCallTypeVoice && cmd.CallType != models.P2PCallTypeVideo) {
			return empty, pkg.ErrBadRequest
		}
	case "accept", "join", "decline", "leave", "resume", "adopt", "move":
		if cmd.CallID == "" {
			return empty, pkg.ErrBadRequest
		}
	default:
		return empty, pkg.ErrBadRequest
	}
	state, err := g.act(ctx, group, cmd, &groupPeer{user: user, sid: sid, socket: cmd.SocketID, member: cmd.Membership}, nil, nil)
	if err != nil && cmd.Action == "move" {
		g.calls.logMoveRefusal(ctx, user, cmd.CallID, err)
	}
	return state, err
}

func (g *GroupCalls) act(ctx context.Context, group string, cmd models.GroupCallCommand, p *groupPeer, ring *GroupRing, proof *ringAuthorization) (models.GroupCallState, error) {
	var empty models.GroupCallState
	s := g.calls
	s.mu.Lock()
	c := g.byGroup[group]
	caller := p.user
	if c != nil {
		caller = c.caller
	}
	if cmd.Action != "start" && (c == nil || c.id != cmd.CallID) {
		s.mu.Unlock()
		return empty, pkg.ErrNotFound
	}
	read := &groupRead{group: group, caller: caller, user: p.user}
	if cmd.Action == "start" {
		read.user = ""
	}
	g.reads[read] = struct{}{}
	s.mu.Unlock()
	members, err := repository.GroupCallRoster(ctx, g.db, group, caller, read.user)
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(g.reads, read)
	if err != nil {
		return empty, err
	}
	if (read.stale && cmd.Action != "leave") || ctx.Err() != nil {
		return empty, pkg.ErrConflict
	}
	if members[p.user].Membership != p.member || p.member == "" {
		return empty, pkg.ErrForbidden
	}
	if proof != nil {
		if proof.revoked || proof.user != p.user || proof.sid != p.sid || ring == nil || g.rings[ring.ID] != ring {
			return empty, pkg.ErrForbidden
		}
	} else {
		p.app, p.device = g.sockets.GroupCallSocket(p.user, p.socket, p.sid)
		if p.app == "" {
			return empty, pkg.ErrForbidden
		}
	}
	if cmd.Action == "start" {
		if existing := g.byGroup[group]; existing != nil {
			if me := existing.peers[p.user]; me != nil && existing.caller == p.user && me.owns(p) && me.socket == p.socket {
				return g.viewLocked(existing, p.user, p.member, me), nil
			}
			return empty, pkg.ErrConflict
		}
		if c != nil || len(members) < 2 || s.userCalls[p.user] != "" {
			return empty, pkg.ErrConflict
		}
		return g.startLocked(group, cmd.CallType, p, members), nil
	}
	if g.byGroup[group] != c {
		return empty, pkg.ErrConflict
	}
	me := c.peers[p.user]
	if cmd.Action == "decline" || cmd.Action == "accept" {
		r := c.ringing[p.user]
		if r == nil || r.Membership != p.member || !time.Now().Before(c.deadline) || !members[p.user].Ring {
			return empty, pkg.ErrForbidden
		}
		if cmd.Action == "decline" {
			g.stopRingLocked(c, p.user, p.device)
			g.changedLocked(c)
			return empty, nil
		}
	}
	switch cmd.Action {
	case "leave":
		if !me.owns(p) || me.socket != p.socket {
			return empty, pkg.ErrForbidden
		}
		g.leaveLocked(c, me, leftCall)
		return empty, nil
	case "resume", "adopt":
		if cmd.Action == "adopt" && cmd.PreviousApp != "" && me != nil && me.app == cmd.PreviousApp && me.device != "" &&
			me.device == p.device && me.sid == p.sid && me.member == p.member {
			me.app = p.app
		}
		if !me.owns(p) {
			if me != nil && c.moves[p.user] > 0 {
				g.calls.tellMovedLocked(p.user, p.app, me.app, c.id, c.moves[p.user])
			}
			return empty, pkg.ErrForbidden
		}
		if me.grace != nil {
			me.grace.Stop()
			me.grace = nil
		}
		me.socket = p.socket
		return g.viewLocked(c, p.user, p.member, me), nil
	case "move":
		// Not in the call any more, or it still rings: joining and answering have their own actions.
		if me == nil || !c.active || me.member != p.member {
			return empty, pkg.ErrConflict
		}
		if me.owns(p) {
			if me.grace != nil {
				me.grace.Stop()
				me.grace = nil
			}
			me.socket = p.socket
			return g.viewLocked(c, p.user, p.member, me), nil
		}
		g.moveLocked(c, me, p)
		return g.viewLocked(c, p.user, p.member, p), nil
	}
	if me != nil {
		if me.owns(p) && me.socket == p.socket {
			return g.viewLocked(c, p.user, p.member, me), nil
		}
		return empty, pkg.ErrConflict
	}
	if other := s.userCalls[p.user]; other != "" && other != c.id {
		return empty, pkg.ErrConflict
	}
	if !c.active && !time.Now().Before(c.deadline) {
		return empty, pkg.ErrNotFound
	}
	g.stopRingLocked(c, p.user, p.device)
	if c.alone != nil {
		c.alone.Stop()
		c.alone = nil
	}
	if !c.active {
		c.active = true
		g.newRoomLocked(c)
		s.voice.BeginDMCall(c.id, c.caller, p.user)
	} else {
		s.voice.BeginDMCall(c.id, p.user, "")
	}
	p.endKey, p.rejoinKey = newEndKey(), newEndKey()
	c.peers[p.user] = p
	c.audience[p.user] = p.member
	s.userCalls[p.user] = c.id
	if proof != nil {
		g.graceLocked(c, p)
	}
	g.changedLocked(c)
	return g.viewLocked(c, p.user, p.member, p), nil
}

func (p *groupPeer) owns(actor *groupPeer) bool {
	return p != nil && p.device == actor.device && p.sid == actor.sid && p.member == actor.member && sameInstance(p.app, actor.app)
}

func (g *GroupCalls) respond(ctx context.Context, r *GroupRing, proof *ringAuthorization, device string, accept bool) (*NotificationAnswer, error) {
	action := "decline"
	if accept {
		action = "accept"
	}
	app := uuid.NewString()
	p := &groupPeer{user: r.User, sid: proof.sid, member: r.Membership, device: device, app: app, socket: "notification:" + app}
	state, err := g.act(ctx, r.Group, models.GroupCallCommand{Action: action, CallID: r.Call}, p, r, proof)
	if err != nil || !accept {
		return nil, err
	}
	grant, err := g.calls.TokenForCall(ctx, r.User, r.Call, app, proof.sid)
	if err == nil {
		err = ctx.Err()
	}
	if err != nil {
		// Only unwind this participant, never a replacement or another answer.
		_ = g.calls.EndCallWithKey(r.Call, state.EndKey)
		return nil, err
	}
	return &NotificationAnswer{CallMediaToken: grant, GroupCallID: r.Call, InstanceID: app, EndKey: state.EndKey, RejoinKey: state.RejoinKey, KeepAliveMs: state.KeepAliveMs}, nil
}
