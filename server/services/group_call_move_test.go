package services

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

// moveSockets adds a second device, "laptop", for every member of groupSockets.
type moveSockets struct{ groupSockets }

func (s moveSockets) GroupCallSocket(user, socket, sid string) (string, string) {
	if socket == "laptop-"+user && sid == "laptop-sid-"+user {
		return "laptop-app-" + user, "laptop-device-" + user
	}
	return s.groupSockets.GroupCallSocket(user, socket, sid)
}

func groupMoveFixture(t *testing.T) (*groupFixture, *moveHub, models.GroupCallState) {
	t.Helper()
	f := groupCallFixture(t)
	hub := &moveHub{}
	f.calls.hub, f.sockets = hub, moveSockets{groupSockets{"g": true}}
	call := f.do(t, "a", "start", "")
	return f, hub, f.do(t, "b", "accept", call.ID)
}

func (f *groupFixture) toLaptop(ctx context.Context, user, action, id string) (models.GroupCallState, error) {
	cmd := f.command(user, action, id)
	cmd.SocketID = "laptop-" + user
	return f.Command(ctx, user, "laptop-sid-"+user, f.roster.ID, cmd)
}

func (f *groupFixture) mustMoveB(t *testing.T, id string) models.GroupCallState {
	t.Helper()
	out, err := f.toLaptop(t.Context(), "b", "move", id)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestMovingAGroupCallReplacesOnePlace(t *testing.T) {
	f, hub, held := groupMoveFixture(t)
	c := f.byID[held.ID]
	other, room := c.peers["a"], c.roomID

	out := f.mustMoveB(t, held.ID)

	if out.EndKey == "" || out.EndKey == held.EndKey || out.RejoinKey == "" || out.RejoinKey == held.RejoinKey || out.MoveSeq != 1 {
		t.Fatalf("the new device needs its own keys: %+v", out)
	}
	if !out.Active || out.RoomID != room || !slices.Equal(out.Participants, []string{"a", "b"}) || c.peers["a"] != other {
		t.Fatalf("the call itself changed: %+v", out)
	}
	if f.calls.userCalls["b"] != held.ID || f.voice.dmCalls["b"] != held.ID {
		t.Fatal("the user's reservation was lost")
	}
	if got := hub.notices(); !slices.Equal(got, []movedNotice{{"b", "app-b", held.ID, 1}}) {
		t.Fatalf("only the old app is told: %+v", got)
	}
	if again := f.mustMoveB(t, held.ID); again.EndKey != out.EndKey || again.MoveSeq != 1 || len(hub.notices()) != 1 {
		t.Fatalf("a repeat is a new move: %+v", again)
	}
	if _, err := f.calls.TokenForCall(t.Context(), "b", held.ID, "laptop-app-b", "laptop-sid-b"); err != nil {
		t.Fatalf("the new device gets no media: %v", err)
	}
}

func TestTheOldDeviceCannotTouchAMovedGroupCall(t *testing.T) {
	f, hub, held := groupMoveFixture(t)
	f.mustMoveB(t, held.ID)
	place := f.byID[held.ID].peers["b"]

	if err := f.calls.EndCallWithKey(held.ID, held.EndKey); !errors.Is(err, pkg.ErrUnauthorized) {
		t.Fatalf("stored hang-up: %v", err)
	}
	if _, authorized := f.CheckRoom(held.ID, held.RejoinKey, callRoomNameFor(held.RoomID)); authorized {
		t.Fatal("the old rejoin key still passes the heartbeat")
	}
	if _, err := f.Rejoin(t.Context(), held.ID, held.RejoinKey); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("the old rejoin key still gives media: %v", err)
	}
	if _, err := f.calls.TokenForCall(t.Context(), "b", held.ID, "app-b", "sid-b"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("the old device still gets media: %v", err)
	}
	for _, action := range []string{"leave", "resume", "adopt"} {
		if _, err := f.run(t.Context(), "b", f.command("b", action, held.ID)); !errors.Is(err, pkg.ErrForbidden) {
			t.Fatalf("%s: %v", action, err)
		}
	}
	f.calls.HandleSessionDisconnect("b", "socket-b", false)
	f.calls.RevokeCallSessions("b", func(sid string) bool { return sid == "sid-b" })
	if f.byID[held.ID].peers["b"] != place || place.grace != nil {
		t.Fatal("the moved place changed")
	}
	// The move itself, then a late resume and adopt: each tells the old app only.
	want := []movedNotice{{"b", "app-b", held.ID, 1}, {"b", "app-b", held.ID, 1}, {"b", "app-b", held.ID, 1}}
	if got := hub.notices(); !slices.Equal(got, want) {
		t.Fatalf("got %+v", got)
	}
}

func TestWhoMayMoveAGroupCall(t *testing.T) {
	f, hub, held := groupMoveFixture(t)
	for name, tc := range map[string]struct {
		user string
		want error
	}{
		"a member who is not in the call": {"c", pkg.ErrConflict},
		"a member with no such socket":    {"g", pkg.ErrForbidden},
	} {
		cmd := f.command(tc.user, "move", held.ID)
		if tc.user == "c" {
			f.stopRing("c", held.ID)
		}
		if _, err := f.run(t.Context(), tc.user, cmd); !errors.Is(err, tc.want) {
			t.Fatalf("%s: %v", name, err)
		}
	}
	// B's laptop login with A's name does not reach A's place.
	if _, err := f.Command(t.Context(), "a", "laptop-sid-b", f.roster.ID, func() models.GroupCallCommand {
		cmd := f.command("a", "move", held.ID)
		cmd.SocketID = "laptop-b"
		return cmd
	}()); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("another user's socket: %v", err)
	}
	version := models.GroupDMVersion{GroupID: f.roster.ID, MembershipID: f.actor("a").Membership, Revision: f.roster.Revision}
	if err := f.membership.Remove(t.Context(), "a", version, "b"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.toLaptop(t.Context(), "b", "move", held.ID); err == nil {
		t.Fatal("a former member moved the call")
	}
	if len(hub.notices()) != 0 {
		t.Fatal("a refused move was announced")
	}
}

func (f *groupFixture) stopRing(user, id string) {
	f.calls.mu.Lock()
	defer f.calls.mu.Unlock()
	f.stopRingLocked(f.byID[id], user, "")
}

func TestARingingGroupCallCannotBeMoved(t *testing.T) {
	f := groupCallFixture(t)
	f.sockets = moveSockets{groupSockets{}}
	call := f.do(t, "a", "start", "")
	if _, err := f.toLaptop(t.Context(), "a", "move", call.ID); !errors.Is(err, pkg.ErrConflict) {
		t.Fatalf("got %v", err)
	}
}

func TestAGroupMoveStopsTheOldDevicesWindow(t *testing.T) {
	f, _, held := groupMoveFixture(t)
	f.calls.HandleSessionDisconnect("b", "socket-b", false)
	old := f.byID[held.ID].peers["b"]
	if old.grace == nil {
		t.Fatal("setup: no window")
	}
	f.mustMoveB(t, held.ID)
	if old.grace != nil || f.byID[held.ID].peers["b"].grace != nil {
		t.Fatal("the old device's window can still end the moved place")
	}
}

func TestLeavingRightAfterAGroupMoveClearsTheRoom(t *testing.T) {
	f, _, held := groupMoveFixture(t)
	if _, err := f.calls.TokenForCall(t.Context(), "b", held.ID, "app-b", "sid-b"); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var removed []string
	done := make(chan struct{}, 4)
	f.rooms.removeFn = func(_ context.Context, _ callRoom, id string) error {
		mu.Lock()
		removed = append(removed, id)
		mu.Unlock()
		done <- struct{}{}
		return nil
	}
	f.mustMoveB(t, held.ID)
	// No token was asked for yet: the old device may still be connected as this user.
	if _, err := f.toLaptop(t.Context(), "b", "leave", held.ID); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatal("the old connection stayed in the room")
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if !slices.Equal(removed, []string{"b", "b_ss"}) {
		t.Fatalf("removed %v", removed)
	}
}

func TestAGroupMoveTakesOnlyTheOldShareOut(t *testing.T) {
	f, _, held := groupMoveFixture(t)
	if _, err := f.calls.TokenForCall(t.Context(), "b", held.ID, "app-b", "sid-b"); err != nil {
		t.Fatal(err)
	}
	f.mustShare(t, "b", held.ID, held.RoomID)
	removed := make(chan string, 4)
	f.rooms.removeFn = func(_ context.Context, _ callRoom, id string) error { removed <- id; return nil }
	f.mustMoveB(t, held.ID)
	// The token waits for the removal, so the new device's own share cannot be the one removed.
	if _, err := f.calls.TokenForCall(t.Context(), "b", held.ID, "laptop-app-b", "laptop-sid-b"); err != nil {
		t.Fatal(err)
	}
	if id := <-removed; id != "b_ss" || len(removed) != 0 {
		t.Fatalf("removed %s and %d more", id, len(removed))
	}
	if f.byID[held.ID].roomID != held.RoomID {
		t.Fatal("everyone was moved to a new room")
	}
}
