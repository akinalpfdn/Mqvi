package services

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
	"github.com/livekit/protocol/auth"
)

type groupSockets map[string]bool

func (s groupSockets) GroupCallSocket(user, socket, sid string) (string, string) {
	if s[user] || (socket != "" && (socket != "socket-"+user && socket != "new-"+user || sid != "sid-"+user)) {
		return "", ""
	}
	return "app-" + user, "phone-" + user
}

type groupFixture struct {
	*GroupCalls
	roster     *models.GroupDM
	membership *GroupDMMembership
	chat       *GroupChat
	voice      *voiceService
	rooms      *testCallRooms
}

func groupCallFixture(t *testing.T) *groupFixture {
	t.Helper()
	return groupWithFriends(t, []string{"b", "c", "d", "e", "f", "g"})
}

func groupWithFriends(t *testing.T, friends []string) *groupFixture {
	t.Helper()
	f := dbtest.New(t)
	f.User("a")
	for _, id := range friends {
		f.User(id)
		if _, err := f.DB.Exec(`INSERT INTO friendships(id,user_id,friend_id,status) VALUES(?,'a',?,'accepted')`, id, id); err != nil {
			t.Fatal(err)
		}
	}
	s, rooms := mediaFixture()
	voice := &voiceService{}
	s.voice = voice
	s.graceWindow = time.Minute
	membership := NewGroupDMMembership(f.DB, repository.NewSQLiteGroupDMRepo(f.DB), s.hub, nil)
	chat := NewGroupChat(f.DB, s.hub, nil, nil, 0, nil)
	g := NewGroupCalls(f.DB, s, groupSockets{"g": true}, nil)
	g.BindMembership(membership, chat)
	roster, _, err := membership.Create(t.Context(), "a", models.CreateGroupDMRequest{Name: "Group", ClientNonce: "group-123", FriendIDs: friends})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		for _, c := range g.byID {
			g.finishLocked(c)
		}
	})
	return &groupFixture{g, roster, membership, chat, voice, rooms}
}
func (f *groupFixture) actor(user string) GroupActor {
	m, _ := f.roster.Member(user)
	return GroupActor{f.roster.ID, user, m.ID}
}
func (f *groupFixture) command(user, action, id string) models.GroupCallCommand {
	return models.GroupCallCommand{Action: action, CallID: id, Membership: f.actor(user).Membership, SocketID: "socket-" + user, CallType: models.P2PCallTypeVoice}
}
func (f *groupFixture) run(ctx context.Context, user string, cmd models.GroupCallCommand) (models.GroupCallState, error) {
	return f.Command(ctx, user, "sid-"+user, f.roster.ID, cmd)
}
func (f *groupFixture) do(t *testing.T, user, action, id string) models.GroupCallState {
	t.Helper()
	out, err := f.run(t.Context(), user, f.command(user, action, id))
	if err != nil {
		t.Fatalf("%s %s: %v", user, action, err)
	}
	return out
}

func TestGroupCallRemovalInvalidatesFormerMemberOnce(t *testing.T) {
	for _, stage := range []string{"ringing", "active", "caller"} {
		t.Run(stage, func(t *testing.T) {
			f := groupCallFixture(t)
			if stage == "caller" {
				f.do(t, "b", "start", "")
			} else {
				c := f.do(t, "a", "start", "")
				if stage == "active" {
					f.do(t, "b", "accept", c.ID)
				}
			}
			var notices int
			hub := &testutil.MockBroadcastAndOnline{}
			hub.BroadcastToUsersFn = func(users []string, event ws.Event) {
				if event.Op == ws.OpGroupCallChanged && event.Data == f.roster.ID && slices.Contains(users, "b") {
					notices++
				}
			}
			f.calls.hub = hub
			v := models.GroupDMVersion{GroupID: f.roster.ID, MembershipID: f.actor("a").Membership, Revision: f.roster.Revision}
			if err := f.membership.Remove(t.Context(), "a", v, "b"); err != nil {
				t.Fatal(err)
			}
			if notices != 1 {
				t.Fatalf("got %d final call invalidations for removed member", notices)
			}
			if state, err := f.State(t.Context(), "b", f.roster.ID); err != nil || state.ID != "" {
				t.Fatalf("former member retained call: %v %v", state, err)
			}
			f.calls.mu.Lock()
			if c := f.byGroup[f.roster.ID]; c != nil {
				f.changedLocked(c)
			}
			f.calls.mu.Unlock()
			if notices != 1 {
				t.Fatal("former member received a subsequent update")
			}
		})
	}
}

func TestGroupCallAudienceAndLifecycle(t *testing.T) {
	f := groupCallFixture(t)
	ctx := t.Context()
	if err := f.chat.Mute(ctx, f.actor("d"), true); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`UPDATE users SET pref_status='dnd' WHERE id='e';
 INSERT INTO friendships(id,user_id,friend_id,status) VALUES('block','f','b','blocked')`); err != nil {
		t.Fatal(err)
	}
	f.calls.userCalls["a"] = "other"
	start := f.do(t, "b", "start", "")
	c := f.byID[start.ID]
	if start.Active || start.EndKey == "" || len(f.voice.dmCalls) != 0 || len(c.ringing) != 1 || c.ringing["c"] == nil {
		t.Fatal("only eligible nonfriend c should ring without leaving channel")
	}
	if _, err := f.calls.TokenForCall(ctx, "b", c.id, "app-b", "sid-b"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("pre-answer media")
	}
	if _, err := f.run(ctx, "a", f.command("a", "join", c.id)); !errors.Is(err, pkg.ErrConflict) {
		t.Fatal("busy member joined")
	}
	if _, err := f.run(ctx, "d", f.command("d", "accept", c.id)); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("muted user accepted a nonexistent ring")
	}
	state, err := f.State(ctx, "d", c.group)
	if err != nil || state.ID != c.id || state.RingUntil != nil || state.EndKey != "" {
		t.Fatalf("muted chat: %+v %v", state, err)
	}
	d := f.do(t, "d", "join", c.id)
	if !d.Active || d.RoomID == "" || len(f.voice.dmCalls) != 2 || c.ringing["c"] == nil {
		t.Fatal("first answer did not preserve other rings")
	}
	f.do(t, "c", "accept", c.id)
	if got, err := f.calls.CallListeners("d", c.id, "app-d", "sid-d"); err != nil || len(got) != 3 {
		t.Fatal("wrong audience")
	}
	f.do(t, "b", "leave", c.id)
	if len(c.peers) != 2 || c.alone != nil || c.roomID != d.RoomID || f.voice.dmCalls["b"] != "" {
		t.Fatal("caller departure interrupted the remaining peers")
	}
	f.do(t, "c", "leave", c.id)
	if c.alone == nil || groupAloneTimeout != 30*time.Second {
		t.Fatal("no rejoin window")
	}
	f.do(t, "c", "join", c.id)
	if c.alone != nil {
		t.Fatal("rejoin did not stop timer")
	}
	f.timeout(c)
	if f.byID[c.id] != c {
		t.Fatal("ring timeout ended active call")
	}
	f.do(t, "c", "leave", c.id)
	f.do(t, "d", "leave", c.id)
	if len(f.byID)+len(f.byRoom)+len(f.rings)+len(f.voice.dmCalls) != 0 || len(f.calls.userCalls) != 3 || f.calls.userCalls["a"] != "other" {
		t.Fatal("reservation leak or unrelated call disturbed")
	}
}

func TestGroupCallSingleWaveAndCancellation(t *testing.T) {
	f := groupCallFixture(t)
	ctx := t.Context()
	var wg sync.WaitGroup
	starts := make(chan models.GroupCallState, 2)
	for _, id := range []string{"a", "b"} {
		wg.Go(func() {
			state, err := f.run(ctx, id, f.command(id, "start", ""))
			if err == nil {
				starts <- state
			} else if !errors.Is(err, pkg.ErrConflict) {
				t.Errorf("start: %v", err)
			}
		})
	}
	wg.Wait()
	if len(starts) != 1 || len(f.rings) != 5 {
		t.Fatal("expected one ring wave")
	}
	start := <-starts
	c := f.byID[start.ID]
	if c.ringing["c"].ID == c.ringing["d"].ID {
		t.Fatal("shared notification id")
	}
	f.do(t, "c", "decline", c.id)
	if c.ringing["c"] != nil || len(c.ringing) != 4 {
		t.Fatal("decline affected other members")
	}
	f.calls.EndCallBetween("d", c.caller)
	if c.ringing["d"] != nil {
		t.Fatal("blocked ring survived")
	}
	if err := f.chat.Mute(ctx, f.actor("e"), true); err != nil {
		t.Fatal(err)
	}
	if c.ringing["e"] != nil {
		t.Fatal("mute left ring")
	}
	if err := f.calls.EndCallWithKey(c.id, start.EndKey); err != nil {
		t.Fatal(err)
	}
	if len(f.rings) != 0 || len(f.calls.userCalls) != 2 {
		t.Fatal("ring leaked")
	}
	if _, err := f.run(ctx, "f", f.command("f", "accept", c.id)); err == nil {
		t.Fatal("late answer")
	}
	next := f.do(t, "b", "start", "")
	f.timeout(c)
	if f.byID[next.ID] == nil {
		t.Fatal("old timeout ended replacement")
	}
	f.timeout(f.byID[next.ID])
	if len(f.byID)+len(f.rings) != 0 {
		t.Fatal("unanswered timeout")
	}
}

func TestGroupCallRoomAndSessionRevocation(t *testing.T) {
	f := groupCallFixture(t)
	s, ctx := f.calls, t.Context()
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	c := f.byID[id]
	for _, u := range []string{"a", "b"} {
		verifyGroupGrant(t, f, u, id, b.RoomID)
	}
	f.rooms.listed = []callRoom{{instanceID: "west", name: callRoomNameFor(b.RoomID)}}
	s.sweepCallRooms(ctx)
	if len(f.rooms.deleted) != 0 {
		t.Fatal("swept live room")
	}
	s.HandleSessionDisconnect("b", "socket-b", false)
	if c.peers["b"].grace == nil {
		t.Fatal("no reconnect grace")
	}
	cmd := f.command("b", "resume", id)
	cmd.SocketID = "new-b"
	if _, err := f.run(ctx, "b", cmd); err != nil || c.peers["b"].grace != nil {
		t.Fatalf("resume: %v", err)
	}
	if _, err := f.run(ctx, "b", f.command("b", "leave", id)); err == nil {
		t.Fatal("stale socket")
	}
	s.RetagCallSession("b", "sid-b", "rotated")
	if _, err := s.TokenForCall(ctx, "b", id, "app-b", "sid-b"); err == nil {
		t.Fatal("stale login")
	}
	if _, err := s.TokenForCall(ctx, "b", id, "app-b", "rotated"); err != nil {
		t.Fatal(err)
	}
	f.rooms.onExists = func(name string) error {
		return f.membership.Remove(ctx, "a", models.GroupDMVersion{GroupID: c.group, MembershipID: f.actor("a").Membership, Revision: f.roster.Revision}, "b")
	}
	if _, err := s.TokenForCall(ctx, "b", id, "app-b", "rotated"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("late refresh: %v", err)
	}
	if len(s.roomDeletes) != 1 || f.byRoom[b.RoomID] != nil || c.roomID == b.RoomID || c.peers["b"] != nil {
		t.Fatal("revoked room not retired")
	}
	if _, err := f.run(ctx, "b", f.command("b", "join", id)); err == nil {
		t.Fatal("former member rejoined")
	}
	f.rooms.onExists = nil
	verifyGroupGrant(t, f, "a", id, c.roomID)
	s.RevokeCallSessions("a", func(sid string) bool { return sid == "sid-a" })
	if f.byID[id] != nil {
		t.Fatal("logout left participant")
	}
}

func verifyGroupGrant(t *testing.T, f *groupFixture, user, id, room string) {
	t.Helper()
	grant, err := f.calls.TokenForCall(t.Context(), user, id, "app-"+user, "sid-"+user)
	if err != nil {
		t.Fatal(err)
	}
	verifier, err := auth.ParseAPIToken(grant.Token)
	if err != nil {
		t.Fatal(err)
	}
	_, claims, err := verifier.Verify("devsecret")
	if err != nil || claims.Identity != user || claims.Video.Room != callRoomNameFor(room) || claims.Video.RoomCreate || claims.Video.RoomAdmin {
		t.Fatalf("unexpected group grant: %v", err)
	}
}

func TestGroupCallTimeoutAfterLastDeparture(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s, _ := mediaFixture()
		s.voice = &voiceService{}
		g := NewGroupCalls(nil, s, groupSockets{}, nil)
		s.mu.Lock()
		a, b := &groupPeer{user: "a"}, &groupPeer{user: "b", endKey: "key-b"}
		state := g.startLocked("group", models.P2PCallTypeVoice, a, map[string]repository.GroupCallMember{"a": {}, "b": {}})
		c := g.byID[state.ID]
		c.active = true
		c.peers["b"] = b
		s.userCalls["b"] = c.id
		g.newRoomLocked(c)
		s.mu.Unlock()
		if err := s.EndCallWithKey(c.id, "key-b"); err != nil {
			t.Fatal(err)
		}
		time.Sleep(29 * time.Second)
		synctest.Wait()
		s.mu.RLock()
		alive := g.byID[c.id] != nil
		s.mu.RUnlock()
		if !alive {
			t.Fatal("closed too early")
		}
		time.Sleep(time.Second)
		synctest.Wait()
		s.mu.RLock()
		defer s.mu.RUnlock()
		if len(g.byID)+len(g.byRoom) != 0 || s.userCalls["a"] != "" {
			t.Fatal("lone call survived deadline")
		}
	})
}

func TestGroupCallStaleMembershipAndDevices(t *testing.T) {
	f := groupCallFixture(t)
	ctx := t.Context()
	start := f.do(t, "a", "start", "")
	current, err := f.State(ctx, "b", "")
	if err != nil || current.RingID == "" || current.ID != start.ID || current.EndKey != "" {
		t.Fatalf("ring lookup: %v", err)
	}
	if hidden, err := f.State(ctx, "outsider", f.roster.ID); err != nil || hidden.ID != "" {
		t.Fatal("nonmember saw call")
	}
	accept := f.command("b", "accept", start.ID)
	accept.SocketID = "socket-c"
	if _, err := f.run(ctx, "b", accept); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("different socket could answer")
	}
	old := f.actor("b")
	if err := f.membership.Remove(ctx, "a", models.GroupDMVersion{GroupID: old.Group, MembershipID: f.actor("a").Membership, Revision: f.roster.Revision}, "b"); err != nil {
		t.Fatal(err)
	}
	if f.rings[current.RingID] != nil {
		t.Fatal("removed user still ringing")
	}
	roster, err := f.membership.Get(ctx, "a", old.Group)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.membership.Add(ctx, "a", models.GroupDMVersion{GroupID: old.Group, MembershipID: f.actor("a").Membership, Revision: roster.Revision}, []string{"b"}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.run(ctx, "b", f.command("b", "join", start.ID)); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("old membership joined")
	}
	f.roster, err = f.membership.Get(ctx, "b", old.Group)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.run(ctx, "b", f.command("b", "accept", start.ID)); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("old ring accepted")
	}
	f.do(t, "b", "join", start.ID)
	f.membershipChanged(old, true)
	if f.byID[start.ID].peers["b"] == nil {
		t.Fatal("late removal affected new membership")
	}
}

func TestGroupCallRejoinOnlyForLiveParticipant(t *testing.T) {
	f := groupCallFixture(t)
	ctx := t.Context()
	start := f.do(t, "a", "start", "")
	id := start.ID
	b := f.do(t, "b", "accept", id)
	f.do(t, "c", "accept", id)
	if err := f.membership.Remove(ctx, "a", models.GroupDMVersion{GroupID: f.roster.ID, MembershipID: f.actor("a").Membership, Revision: f.roster.Revision}, "c"); err != nil {
		t.Fatal(err)
	}
	state, err := f.State(ctx, "b", f.roster.ID)
	if err != nil || state.RoomID == b.RoomID || state.RejoinKey != "" || b.RejoinKey == "" || b.RejoinKey == start.RejoinKey {
		t.Fatal("credential scope or room rotation")
	}
	if current, allowed := f.CheckRoom(id, b.RejoinKey, callRoomNameFor(b.RoomID)); !allowed || current {
		t.Fatal("stale room was not detected")
	}
	if current, allowed := f.CheckRoom(id, b.RejoinKey, callRoomNameFor(state.RoomID)); !allowed || !current {
		t.Fatal("heartbeat rejected")
	}
	if _, allowed := f.CheckRoom(id, b.EndKey, callRoomNameFor(state.RoomID)); allowed {
		t.Fatal("end key accepted as room key")
	}
	if grant, err := f.Rejoin(ctx, id, b.RejoinKey); err != nil || grant.Token == "" {
		t.Fatalf("rejoin: %v", err)
	}
	for _, key := range []string{"", b.EndKey, "wrong"} {
		if _, err := f.Rejoin(ctx, id, key); !errors.Is(err, pkg.ErrForbidden) {
			t.Fatal("accepted non-media key")
		}
	}
	if _, err := f.Rejoin(ctx, "another", b.RejoinKey); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("accepted wrong call")
	}
	f.do(t, "b", "leave", id)
	f.do(t, "b", "join", id)
	if _, err := f.Rejoin(ctx, id, b.RejoinKey); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("old participant could rejoin")
	}
}
