package services

import (
	"context"
	"errors"
	"log"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/ws"
	livekit "github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

// The move courier hands a moved user's native engine the latest move, wherever the engine is. A phone's
// page may be asleep, so the engine is told over LiveKit data, in the room it is in (DECISIONS.md,
// 2026-12-11). One courier per moved user, from the first move until the engine is in the latest target
// or the deadline passes; moves made meanwhile only update it, so no two hand-overs of one user race.
//
// Every tick it looks for the engine in the latest target and in the rooms it may still be in (the first
// move's source, and every room a hand-over sent it to), and acts on where it is and where the call is:
//
//	engine \ call   in the latest target T                    own join under way    out of voice        joined anew
//	in T            done: out of every other room, and        done                  out of every room   done: the desktop
//	                T's speaking right back if it was taken                                             shares the moves
//	in a room R≠T   take R's speaking right, hand T over      leave it: the join    out of every room   ended go
//	                over R; again every resend while there    decides where it goes
//	nowhere         wait: on its way, or reconnecting         wait                  wait                as above
//	deadline        out of every room but T; the page is      stop, touching        stop                -
//	                told to move the call itself              nothing
//
// "Own join under way": the user asked for a voice token while the courier ran (GenerateToken), and the
// websocket join has not landed yet. A token always comes before the connect it is for, so an engine
// found in a room after such a request may be the user's own new call there. The plan is read under mu
// and acted on outside it, so before touching a room the engine was found in, it is checked again.
//
// A move back to the source is a move like any other (T is the source). Desktop and web pages swap rooms
// themselves on voice_force_move; the courier finds them in T and stops.

// courierTiming paces the courier; tests shorten it.
type courierTiming struct {
	tick     time.Duration // how often the courier looks for the engine
	resend   time.Duration // a hand-over the engine has not followed goes again after this (it ignores one mid-join)
	deadline time.Duration // after the latest move, how long the engine has to reach the target
}

var defaultCourierTiming = courierTiming{tick: 500 * time.Millisecond, resend: 3 * time.Second, deadline: 20 * time.Second}

// courierRoom is a room the engine may be in.
type courierRoom struct {
	serverID   string
	channelID  string
	instanceID string            // the room's instance when it was added; "" only if never bound
	keys       map[string]string // its passphrases by room name, as the engine holds them
	sentSeq    uint64            // the latest move handed over over it
	sentAt     time.Time
	silenced   bool // the user's speaking right in it was taken
	shareGone  bool // the desktop share the move ended was taken out of it
}

// moveCourier is one moved user's courier. Its fields are guarded by s.mu.
type moveCourier struct {
	userID         string
	username       string
	displayName    string
	seq            uint64          // the latest move
	target         *models.Channel // its target
	rooms          []*courierRoom  // where the engine may be, the target excluded
	targetRoom     *courierRoom    // the target as a room: instance and keys once a hand-over minted its token
	deadline       time.Time
	lastMint       time.Time // a target token minted after this is a join of the user's own
	ownJoinChannel string
	ownJoinAt      time.Time // the user's latest voice token request while this courier ran (GenerateToken)
	leftVoiceAt    time.Time // the user's voice state was last removed (kick, leave) while this courier ran
}

// courierMove is what MoveUser captured under mu for the courier.
type courierMove struct {
	seq         uint64
	userID      string
	username    string
	displayName string
	source      courierRoom
	target      *models.Channel
}

// callPlace is where the courier finds the user's call.
type callPlace int

const (
	callByMove     callPlace = iota // placed by the latest move
	callOutOfVoice                  // left voice, or taken out of it
	callJoinedAnew                  // joined elsewhere by the user's own join (a new call, MoveSeq 0)
)

// courierForMoveLocked hands a move to the user's courier, starting one if none is running; true when
// the caller must start it (go s.runCourier). MUST be called under s.mu.Lock.
func (s *voiceService) courierForMoveLocked(m courierMove) (*moveCourier, bool) {
	c, running := s.couriers[m.userID]
	if !running {
		c = &moveCourier{userID: m.userID, username: m.username, displayName: m.displayName}
		s.couriers[m.userID] = c
	}
	c.seq, c.target = m.seq, m.target
	c.deadline = time.Now().Add(s.courierTiming.deadline)
	if c.targetRoom != nil && c.targetRoom.channelID != m.target.ID {
		// The previous target is now a room the engine may be in.
		c.addRoomLocked(c.targetRoom)
		c.targetRoom = nil
	}
	if found := c.roomLocked(m.target.ID); found != nil {
		c.targetRoom = found // moved back to a room the engine may already be in
		c.dropRoomLocked(m.target.ID)
	}
	if m.source.channelID != m.target.ID {
		src := m.source
		c.addRoomLocked(&src)
	}
	return c, !running
}

func (c *moveCourier) roomLocked(channelID string) *courierRoom {
	for _, r := range c.rooms {
		if r.channelID == channelID {
			return r
		}
	}
	return nil
}

// addRoomLocked keeps the room first added for a channel: its keys are the ones the engine holds.
func (c *moveCourier) addRoomLocked(r *courierRoom) {
	if c.roomLocked(r.channelID) == nil {
		c.rooms = append(c.rooms, r)
	}
}

func (c *moveCourier) dropRoomLocked(channelID string) {
	kept := c.rooms[:0]
	for _, r := range c.rooms {
		if r.channelID != channelID {
			kept = append(kept, r)
		}
	}
	c.rooms = kept
}

// courierPlan is a courier's state, copied under mu for one tick.
type courierPlan struct {
	userID      string
	username    string
	displayName string
	seq         uint64
	target      *models.Channel
	targetRoom  courierRoom
	rooms       []courierRoom // latest first
	place       callPlace
	callChannel string // where the call is now ("" out of voice)
	expired     bool
	lastMint    time.Time
	leftVoiceAt time.Time
	ownJoin     bool // a join of the user's own is under way (see the table)
}

func (s *voiceService) courierPlanFor(c *moveCourier) courierPlan {
	s.mu.RLock()
	defer s.mu.RUnlock()
	p := courierPlan{
		userID: c.userID, username: c.username, displayName: c.displayName,
		seq: c.seq, target: c.target, expired: time.Now().After(c.deadline), lastMint: c.lastMint,
		targetRoom:  courierRoom{serverID: c.target.ServerID, channelID: c.target.ID},
		ownJoin:     c.ownJoinUnderWay(),
		leftVoiceAt: c.leftVoiceAt,
	}
	if c.targetRoom != nil {
		p.targetRoom = *c.targetRoom
	}
	for i := len(c.rooms) - 1; i >= 0; i-- {
		p.rooms = append(p.rooms, *c.rooms[i])
	}
	st, ok := s.states[c.userID]
	if ok {
		p.callChannel = st.ChannelID
	}
	switch {
	case !ok:
		p.place = callOutOfVoice
	case st.MoveSeq < c.seq:
		p.place = callJoinedAnew
	default:
		p.place = callByMove
	}
	return p
}

// ownJoinUnderWay reports a voice token request of the user's own within the pending-join window. Read
// under s.mu.
func (c *moveCourier) ownJoinUnderWay() bool {
	return !c.ownJoinAt.IsZero() && time.Since(c.ownJoinAt) < pendingJoinTTL
}

// noteOwnJoinLocked records a voice token request of the user's own on their running courier, before
// the token is handed out. MUST be called under s.mu.Lock.
func (s *voiceService) noteOwnJoinLocked(userID, channelID string) {
	if c, ok := s.couriers[userID]; ok {
		c.ownJoinChannel = channelID
		c.ownJoinAt = time.Now()
	}
}

// courierMayAct re-checks, just before the courier touches a room, that the tick's plan still stands:
// the same courier and move, the call still where that move put it, and no join of the user's own begun.
func (s *voiceService) courierMayAct(c *moveCourier, p courierPlan) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.states[p.userID]
	return s.couriers[p.userID] == c && c.seq == p.seq && ok && st.MoveSeq >= p.seq && !c.ownJoinUnderWay()
}

// courierMayActIn is courierMayAct, and no token of the user's own pending for channelID: the writer
// treats a connection there as that join, so the room was not silenced.
func (s *voiceService) courierMayActIn(c *moveCourier, p courierPlan, channelID string) bool {
	if !s.courierMayAct(c, p) {
		return false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return !s.joinPendingLocked(channelID, p.userID)
}

// runCourier runs a courier until it is done. MUST NOT be called under mu.
func (s *voiceService) runCourier(c *moveCourier) {
	for s.courierStep(c) {
		if !s.wait(s.courierTiming.tick) {
			s.mu.Lock()
			if s.couriers[c.userID] == c {
				delete(s.couriers, c.userID)
			}
			s.mu.Unlock()
			return
		}
	}
}

// courierStep is one tick of the table above; false when the courier is done.
func (s *voiceService) courierStep(c *moveCourier) bool {
	p := s.courierPlanFor(c)
	ctx, cancel := context.WithTimeout(s.moveContext(p.userID), 10*time.Second)
	defer cancel()

	switch p.place {
	case callJoinedAnew:
		// The shares the moves ended; not in the room of the new call, whose share may be its own.
		for _, r := range append([]courierRoom{p.targetRoom}, p.rooms...) {
			if r.channelID != p.callChannel && !r.shareGone {
				s.courierRemove(ctx, r, p.userID+"_ss")
			}
		}
		return !s.endCourier(c, p.seq)
	case callOutOfVoice:
		for _, r := range append([]courierRoom{p.targetRoom}, p.rooms...) {
			if !s.rejoining(r.channelID, p) {
				s.courierRemove(ctx, r, p.userID)
				s.courierRemove(ctx, r, p.userID+"_ss")
			}
		}
		return !(p.expired && s.endCourier(c, p.seq))
	}

	// The deadline of a superseded move must not wait for another SFU round trip.
	if p.ownJoin && p.expired {
		return !s.endCourier(c, p.seq)
	}
	s.takeEndedSharesOut(ctx, c, p)

	if _, _, here := s.courierFind(ctx, p.targetRoom, p.userID); here {
		for _, r := range p.rooms {
			// Both rooms can be occupied while the page is switching back.
			// The target lookup may also have spanned a newer move.
			if !s.courierMayAct(c, p) {
				if p.ownJoin {
					break
				}
				return true
			}
			s.courierRemove(ctx, r, p.userID)
		}
		if p.targetRoom.silenced {
			// The speaking right back, as the session gives it (the participant writer).
			s.participants.SyncWait(ctx, p.target.ServerID, p.target.ID, p.userID)
		}
		return !s.endCourier(c, p.seq)
	}

	if p.ownJoin {
		// The user's own join decides where the engine goes; until it lands (joined anew) or the
		// deadline passes, nothing is silenced, handed over or removed.
		return true
	}

	for _, r := range p.rooms {
		roomClient, roomName, here := s.courierFind(ctx, r, p.userID)
		if !here {
			continue
		}
		if !s.courierMayAct(c, p) {
			return true // found where an own join may have put it: the next tick decides on the new state
		}
		s.courierHandOver(ctx, c, p, r, roomClient, roomName)
		break // one room at a time: the engine is in one
	}

	if !p.expired {
		return true
	}
	if !s.courierMayAct(c, p) {
		return true // the next tick decides on the new state
	}
	// The engine did not reach the target in time: not heard anywhere else, and the page moves the call.
	for _, r := range p.rooms {
		if !s.courierMayAct(c, p) {
			return true
		}
		s.courierRemove(ctx, r, p.userID)
	}
	s.mu.Lock()
	if st, ok := s.states[p.userID]; ok && st.MoveSeq == p.seq {
		s.emitToAppLocked(st.ServerID, p.userID, st.OwnerApp, ws.Event{
			Op: ws.OpVoiceMoveFallback,
			Data: ws.VoiceMoveFallbackData{
				Seq: p.seq, ChannelID: p.target.ID, ServerID: p.target.ServerID, ChannelName: p.target.Name,
			},
		})
	}
	s.mu.Unlock()
	log.Printf("[voice] move courier: engine not in the target in time user=%s target=%s seq=%d", p.userID, p.target.ID, p.seq)
	return !s.endCourier(c, p.seq)
}

// courierHandOver has the participant writer take the user's speaking right in r (they are no longer
// listed there) and hands the latest move over it, unless it went there within the resend interval.
func (s *voiceService) courierHandOver(ctx context.Context, c *moveCourier, p courierPlan, r courierRoom, roomClient *lksdk.RoomServiceClient, roomName string) {
	if !r.silenced {
		// The participant writer takes it: it reads the session as it writes, so a join of the user's own
		// into this channel since the plan keeps the speaking right the join's token gave.
		err := s.participants.SyncResult(ctx, participantRef{
			serverID: r.serverID, channelID: r.channelID, instanceID: r.instanceID, identity: p.userID,
		})
		switch {
		case errors.Is(err, errParticipantAbsent):
			return // left since it was found
		case err != nil:
			// Still heard in a channel it is not listed in, and it cannot be stopped: out of it at once.
			s.logWarn(models.LogCategoryVoice, &p.userID, "move courier: speaking right not taken; removing", map[string]string{
				"channel": r.channelID, "error": err.Error(),
			})
			s.courierRemove(ctx, r, p.userID)
			return
		}
		if !s.courierMayActIn(c, p, r.channelID) {
			return // a join of the user's own began meanwhile: the next tick decides on the new state
		}
		s.mu.Lock()
		if live := c.roomLocked(r.channelID); live != nil {
			live.silenced = true
		}
		s.mu.Unlock()
	}
	if r.sentSeq == p.seq && time.Since(r.sentAt) < s.courierTiming.resend {
		return
	}
	targetInstance, targetKeys, err := s.handOver(ctx, roomClient, roomName, r.keys, p)
	if err != nil {
		if isLiveKitNotFound(err) {
			return
		}
		s.logWarn(models.LogCategoryVoice, &p.userID, "move courier: hand-over not sent; removing", map[string]string{
			"channel": r.channelID, "target_channel": p.target.ID, "error": err.Error(),
		})
		s.courierRemove(ctx, r, p.userID)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	c.lastMint = now
	if live := c.roomLocked(r.channelID); live != nil {
		live.sentSeq, live.sentAt = p.seq, now
	}
	if c.seq == p.seq && c.target.ID == p.target.ID {
		if c.targetRoom == nil {
			c.targetRoom = &courierRoom{serverID: p.target.ServerID, channelID: p.target.ID, instanceID: targetInstance, keys: targetKeys}
		} else if c.targetRoom.keys == nil {
			c.targetRoom.instanceID, c.targetRoom.keys = targetInstance, targetKeys
		}
	}
}

// takeEndedSharesOut takes the desktop share a move ended out of every room it may still be in.
func (s *voiceService) takeEndedSharesOut(ctx context.Context, c *moveCourier, p courierPlan) {
	for _, r := range p.rooms {
		if r.shareGone {
			continue
		}
		s.courierRemove(ctx, r, p.userID+"_ss")
		s.mu.Lock()
		if live := c.roomLocked(r.channelID); live != nil {
			live.shareGone = true
		}
		s.mu.Unlock()
	}
}

// courierFind reports whether identity is in r, with a client for that room.
func (s *voiceService) courierFind(ctx context.Context, r courierRoom, identity string) (*lksdk.RoomServiceClient, string, bool) {
	roomClient, room, err := s.newLiveKitRoomClient(ctx, r.serverID, r.channelID, r.instanceID)
	if err != nil {
		if !errors.Is(err, errChannelNotBound) {
			log.Printf("[voice] move courier: room client channel=%s: %v", r.channelID, err)
		}
		return nil, "", false
	}
	if _, err := roomClient.GetParticipant(roomRPCContext(ctx), &livekit.RoomParticipantIdentity{Room: room.name, Identity: identity}); err != nil {
		if !isLiveKitNotFound(err) {
			log.Printf("[voice] move courier: lookup identity=%s channel=%s: %v", identity, r.channelID, err)
		}
		return roomClient, room.name, false
	}
	return roomClient, room.name, true
}

// courierRemove takes identity out of r; one already gone is not an error.
func (s *voiceService) courierRemove(ctx context.Context, r courierRoom, identity string) {
	roomClient, room, err := s.newLiveKitRoomClient(ctx, r.serverID, r.channelID, r.instanceID)
	if err != nil {
		return // never bound: nobody to remove
	}
	userID, _ := SplitParticipantIdentity(identity)
	s.removeIdentity(ctx, roomClient, room.name, r.channelID, userID, identity, true)
}

// rejoining reports whether the user has asked for a token for this channel since the courier last
// minted one and since they were last taken out of voice: a join of their own, left alone. A token
// fetched before a kick is not a rejoin after it. Takes s.mu.
func (s *voiceService) rejoining(channelID string, p courierPlan) bool {
	since := p.lastMint
	if p.leftVoiceAt.After(since) {
		since = p.leftVoiceAt
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	pj, ok := s.pendingJoins[channelID][p.userID]
	return ok && pj.deadline.After(since.Add(pendingJoinTTL)) // a marker's deadline is its mark time + TTL
}

// endCourier ends c if no move came since the tick that decided it; false otherwise (the next tick goes on).
func (s *voiceService) endCourier(c *moveCourier, seq uint64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.couriers[c.userID] != c || c.seq != seq {
		return false
	}
	delete(s.couriers, c.userID)
	return true
}
