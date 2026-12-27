package services

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
)

func (f *groupFixture) waitDeparture(t *testing.T, id, user string) {
	t.Helper()
	f.calls.mu.RLock()
	d := f.byID[id].departures[user]
	f.calls.mu.RUnlock()
	if d == nil {
		t.Fatal("no pending or completed removal")
	}
	waitForRemoval(t, d.done)
}

func waitForRemoval(t *testing.T, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("removal did not finish")
	}
}

func TestGroupCallLeaveWhileRejoining(t *testing.T) {
	f := groupCallFixture(t)
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	c := f.do(t, "c", "accept", id)
	verifyGroupGrant(t, f, "b", id, b.RoomID)
	name := callRoomNameFor(b.RoomID)
	release := make(chan struct{})
	f.rooms.removeFn = func(ctx context.Context, room callRoom, user string) error {
		if base, _ := SplitParticipantIdentity(user); base != "b" || room != (callRoom{"west", name}) {
			return errors.New("wrong participant or room")
		}
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	if err := f.calls.EndCallWithKey(id, b.EndKey); err != nil {
		t.Fatal(err)
	}
	if _, allowed := f.CheckRoom(id, b.RejoinKey, name); allowed {
		t.Fatal("old heartbeat accepted")
	}
	if _, err := f.Rejoin(t.Context(), id, b.RejoinKey); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("old native key accepted")
	}
	if _, err := f.calls.TokenForCall(t.Context(), "b", id, "app-b", "sid-b"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("departed user got new token")
	}
	state, err := f.State(t.Context(), "c", f.roster.ID)
	if err != nil || !slices.Contains(state.Participants, "b") {
		t.Fatal("hid unconfirmed departure")
	}
	state, err = f.State(t.Context(), "b", f.roster.ID)
	if err != nil || slices.Contains(state.Participants, "b") {
		t.Fatal("former owner would resume")
	}
	if current, allowed := f.CheckRoom(id, c.RejoinKey, name); !current || !allowed {
		t.Fatal("survivor interrupted")
	}
	verifyGroupGrant(t, f, "c", id, c.RoomID)
	joined := f.do(t, "b", "join", id)
	if joined.RejoinKey == b.RejoinKey || joined.RoomID != b.RoomID {
		t.Fatal("incorrect rejoin credentials")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Millisecond)
	defer cancel()
	if _, err := f.calls.TokenForCall(ctx, "b", id, "app-b", "sid-b"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("token crossed pending removal: %v", err)
	}
	close(release)
	verifyGroupGrant(t, f, "b", id, b.RoomID)
	f.calls.mu.RLock()
	defer f.calls.mu.RUnlock()
	if len(f.calls.roomDeletes) != 0 {
		t.Fatal("normal hangup retired room")
	}
}

func TestGroupCallLeaveFallback(t *testing.T) {
	for _, fail := range []bool{false, true} {
		t.Run(map[bool]string{false: "late participant", true: "SFU unavailable"}[fail], func(t *testing.T) {
			f := groupCallFixture(t)
			id := f.do(t, "a", "start", "").ID
			b := f.do(t, "b", "accept", id)
			f.do(t, "c", "accept", id)
			verifyGroupGrant(t, f, "b", id, b.RoomID)
			release := make(chan struct{})
			f.rooms.removeFn = func(ctx context.Context, _ callRoom, _ string) error {
				select {
				case <-release:
					if fail {
						return context.DeadlineExceeded
					}
					return nil
				case <-ctx.Done():
					return ctx.Err()
				}
			}
			f.do(t, "b", "leave", id)
			f.calls.mu.RLock()
			d := f.byID[id].departures["b"]
			f.calls.mu.RUnlock()
			close(release)
			waitForRemoval(t, d.done)
			if !fail {
				f.rooms.listed = []callRoom{{"west", callRoomNameFor(b.RoomID)}}
				f.rooms.occupants = []string{"a", "c"}
				f.calls.sweepCallRooms(t.Context())
				state, err := f.State(t.Context(), "a", "")
				if err != nil || state.RoomID != b.RoomID || slices.Contains(state.Participants, "b") {
					t.Fatal("regular exit changed room or left listener")
				}
				f.rooms.occupants = append(f.rooms.occupants, "b")
				f.calls.sweepCallRooms(t.Context())
			}
			state, err := f.State(t.Context(), "a", "")
			if err != nil || state.RoomID == b.RoomID || state.RoomID == "" || len(f.calls.roomDeletes) != 1 {
				t.Fatal("unsafe room retained")
			}
			verifyGroupGrant(t, f, "a", id, state.RoomID)
		})
	}
}

func TestGroupCallMissingRoomNeverRecreated(t *testing.T) {
	f := groupCallFixture(t)
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	verifyGroupGrant(t, f, "b", id, b.RoomID)
	f.do(t, "b", "leave", id)
	f.waitDeparture(t, id, "b")
	f.rooms.missing = true
	f.rooms.create = func(name string) error {
		if name == callRoomNameFor(b.RoomID) {
			t.Fatal("resurrected old grants after SFU restart")
		}
		return nil
	}
	if _, err := f.calls.TokenForCall(t.Context(), "a", id, "app-a", "sid-a"); !errors.Is(err, pkg.ErrConflict) {
		t.Fatalf("missing room: %v", err)
	}
	state, err := f.State(t.Context(), "a", "")
	if err != nil || state.RoomID == b.RoomID {
		t.Fatal("room not rotated")
	}
	verifyGroupGrant(t, f, "a", id, state.RoomID)
}

func TestGroupCallLateCreateAfterMemberRemoval(t *testing.T) {
	f := groupCallFixture(t)
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	f.rooms.create = func(string) error {
		return f.membership.Remove(t.Context(), "a", models.GroupDMVersion{GroupID: f.roster.ID, MembershipID: f.actor("a").Membership, Revision: f.roster.Revision}, "b")
	}
	if _, err := f.calls.TokenForCall(t.Context(), "b", id, "app-b", "sid-b"); !errors.Is(err, pkg.ErrForbidden) || len(f.calls.roomDeletes) != 2 || f.byRoom[b.RoomID] != nil {
		t.Fatalf("late room was not cleaned up: %v", err)
	}
}

func TestGroupCallDisconnectAndRevokedLogin(t *testing.T) {
	f := groupCallFixture(t)
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	c := f.do(t, "c", "accept", id)
	verifyGroupGrant(t, f, "b", id, b.RoomID)
	f.calls.HandleSessionDisconnect("b", "socket-b", false)
	if state := f.do(t, "b", "resume", id); state.RoomID != b.RoomID || state.RejoinKey != b.RejoinKey {
		t.Fatal("transient network loss ended participation")
	}
	f.calls.graceWindow = 0
	f.calls.HandleSessionDisconnect("b", "socket-b", false)
	f.waitDeparture(t, id, "b")
	if current, allowed := f.CheckRoom(id, c.RejoinKey, callRoomNameFor(c.RoomID)); !current || !allowed {
		t.Fatal("expired grace interrupted other participants")
	}
	f.calls.RevokeCallSessions("a", func(string) bool { return true })
	if current, allowed := f.CheckRoom(id, c.RejoinKey, callRoomNameFor(c.RoomID)); current || !allowed {
		t.Fatal("logout failed to isolate old room")
	}
}

func TestGroupCallLateWebhookAfterRejoin(t *testing.T) {
	f := groupCallFixture(t)
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	verifyGroupGrant(t, f, "b", id, b.RoomID)
	f.do(t, "b", "leave", id)
	f.waitDeparture(t, id, "b")
	sfu := newRosterSFU(t, "a", "b")
	voice, store := bindingHarness(t)
	inst := store.instance("west")
	inst.URL = sfu.srv.URL
	start, release := make(chan struct{}), make(chan struct{})
	sfu.onList = func() {
		close(start)
		select {
		case <-release:
		case <-time.After(2 * time.Second):
		}
	}
	f.calls.rooms = mustCallRooms(t, localCallFleet{callFleet{store}, inst}, voice.encryptionKey)
	d := f.byID[id].departures["b"]
	f.CheckGroupParticipant(b.RoomID, "b")
	waitForRemoval(t, start)
	f.do(t, "b", "join", id)
	close(release)
	deadline := time.Now().Add(3 * time.Second)
	for {
		f.calls.mu.RLock()
		checking := d.checking
		f.calls.mu.RUnlock()
		if !checking {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("participant check stuck")
		}
		time.Sleep(time.Millisecond)
	}
	if state, err := f.State(t.Context(), "a", ""); err != nil || state.RoomID != b.RoomID {
		t.Fatal("stale roster changed room")
	}
}

func TestGroupCallWebhookDetectsReturnWithoutJoin(t *testing.T) {
	f := groupCallFixture(t)
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	c := f.do(t, "c", "accept", id)
	verifyGroupGrant(t, f, "b", id, b.RoomID)

	// The old grant is still usable on the SFU. The participant returns
	// without a group join, before the next periodic sweep.
	sfu := newRosterSFU(t, "a", "c", "b")
	voice, store := bindingHarness(t)
	inst := store.instance("west")
	inst.URL = sfu.srv.URL
	f.calls.rooms = mustCallRooms(t, localCallFleet{callFleet{store}, inst}, voice.encryptionKey)
	f.do(t, "b", "leave", id)
	f.waitDeparture(t, id, "b")
	if got := sfu.removedIDs(); !slices.Equal(got, []string{"b", "b_ss"}) {
		t.Fatalf("wrong participant removed: %v", got)
	}
	if current, ok := f.CheckRoom(id, c.RejoinKey, callRoomNameFor(c.RoomID)); !current || !ok {
		t.Fatal("normal hangup interrupted remaining peers")
	}
	f.CheckGroupParticipant(b.RoomID, "b")
	select {
	case old := <-f.calls.roomDeletes:
		if old != (callRoom{"west", callRoomNameFor(b.RoomID)}) {
			t.Fatal("wrong room retired")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("webhook did not isolate stale token")
	}
	if current, ok := f.CheckRoom(id, c.RejoinKey, callRoomNameFor(c.RoomID)); current || !ok {
		t.Fatal("survivor did not move to safety")
	}
	if _, err := f.Rejoin(t.Context(), id, b.RejoinKey); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatal("old rejoin key followed rotation")
	}
}

func TestGroupCallRemovalAfterHangup(t *testing.T) {
	f := groupCallFixture(t)
	id := f.do(t, "a", "start", "").ID
	b := f.do(t, "b", "accept", id)
	c := f.do(t, "c", "accept", id)
	verifyGroupGrant(t, f, "b", id, b.RoomID)
	f.do(t, "b", "leave", id)
	f.waitDeparture(t, id, "b")
	if err := f.membership.Remove(t.Context(), "a", models.GroupDMVersion{GroupID: f.roster.ID, MembershipID: f.actor("a").Membership, Revision: f.roster.Revision}, "b"); err != nil {
		t.Fatal(err)
	}
	if current, ok := f.CheckRoom(id, c.RejoinKey, callRoomNameFor(c.RoomID)); current || !ok {
		t.Fatal("member removal left old room accessible")
	}
}
