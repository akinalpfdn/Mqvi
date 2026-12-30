package services

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
)

type friendFlow struct {
	t       *testing.T
	f       *dbtest.Fixture
	repo    repository.FriendshipRepository
	friends FriendshipService
	blocks  BlockService
	finder  FriendFinderService
	sent    []string // "to:op"
}

// newFriendFlow puts ann and bob on one server, so each is suggested to the other until something forbids it.
func newFriendFlow(t *testing.T) *friendFlow {
	x := &friendFlow{t: t, f: dbtest.New(t)}
	hub := &testutil.MockEventPublisher{}
	hub.BroadcastToUserFn = func(userID string, event ws.Event) { x.sent = append(x.sent, userID+":"+event.Op) }
	users := repository.NewSQLiteUserRepo(x.f.DB)
	x.repo = repository.NewSQLiteFriendshipRepo(x.f.DB)
	x.friends = NewFriendshipService(x.repo, users, hub, fakeURLSigner{})
	x.blocks = NewBlockService(x.repo, users, hub, fakeURLSigner{}, &recordingCallEnder{})
	x.finder = NewFriendFinderService(repository.NewSQLiteFriendFinderRepo(x.f.DB), hub, fakeURLSigner{})
	x.f.User("ann")
	x.f.User("bob")
	x.f.Server(dbtest.ServerSeed{ID: "s", OwnerID: "ann"})
	if _, err := x.f.DB.Exec(`INSERT OR IGNORE INTO server_members (server_id, user_id) VALUES ('s','ann'), ('s','bob')`); err != nil {
		t.Fatal(err)
	}
	return x
}

func (x *friendFlow) must(err error) {
	x.t.Helper()
	if err != nil {
		x.t.Fatal(err)
	}
}

// request sends one from ann to bob.
func (x *friendFlow) request() string {
	x.t.Helper()
	result, err := x.friends.SendRequest(context.Background(), "ann", &models.SendFriendRequestRequest{Username: "user_bob"})
	x.must(err)
	return result.ID
}

func (x *friendFlow) accept(id string) {
	x.t.Helper()
	_, err := x.friends.AcceptRequest(context.Background(), "bob", id)
	x.must(err)
}

// suggested says to whom of the two the other is suggested.
func (x *friendFlow) suggested() string {
	x.t.Helper()
	var ann, bob bool
	for user, shown := range map[string]*bool{"ann": &ann, "bob": &bob} {
		got, err := x.finder.Suggest(context.Background(), user)
		x.must(err)
		*shown = len(got) > 0
	}
	return fmt.Sprintf("ann %v, bob %v", ann, bob)
}

func TestFriendSuggestions_ShouldEndWithADeclineOrTheEndOfAFriendshipButNotWithARequestTakenBack(t *testing.T) {
	ctx := context.Background()
	for name, tc := range map[string]struct {
		do   func(x *friendFlow)
		want string
	}{
		"nothing happened":   {func(*friendFlow) {}, "ann true, bob true"},
		"an open request":    {func(x *friendFlow) { x.request() }, "ann false, bob false"},
		"taken back by ann":  {func(x *friendFlow) { x.must(x.friends.DeclineRequest(ctx, "ann", x.request())) }, "ann true, bob true"},
		"declined by bob":    {func(x *friendFlow) { x.must(x.friends.DeclineRequest(ctx, "bob", x.request())) }, "ann false, bob false"},
		"crossed out by ann": {func(x *friendFlow) { x.must(x.finder.Dismiss(ctx, "ann", "bob")) }, "ann false, bob true"},
		"friendship ended": {func(x *friendFlow) {
			x.accept(x.request())
			x.must(x.friends.RemoveFriend(ctx, "ann", "bob"))
		}, "ann false, bob false"},
		"friendship ended by a block, since lifted": {func(x *friendFlow) {
			x.accept(x.request())
			x.must(x.blocks.BlockUser(ctx, "bob", "ann"))
			x.must(x.blocks.UnblockUser(ctx, "bob", "ann"))
		}, "ann false, bob false"},
		"blocked": {func(x *friendFlow) { x.must(x.blocks.BlockUser(ctx, "bob", "ann")) }, "ann false, bob false"},
	} {
		t.Run(name, func(t *testing.T) {
			x := newFriendFlow(t)
			tc.do(x)
			if got := x.suggested(); got != tc.want {
				t.Fatalf("got %s, want %s", got, tc.want)
			}
		})
	}
}

func TestFriendChanges_ShouldTellTheOtherDevicesOfWhoMadeThem(t *testing.T) {
	ctx, x := context.Background(), newFriendFlow(t)
	step := func(what, own string, run func()) {
		t.Helper()
		x.sent = nil
		run()
		if !slices.Contains(x.sent, own) {
			t.Errorf("%s: sent %v, want %s among them", what, x.sent, own)
		}
	}
	var id string
	step("send", "ann:"+ws.OpFriendsChanged, func() { id = x.request() })
	step("decline", "bob:"+ws.OpFriendsChanged, func() { x.must(x.friends.DeclineRequest(ctx, "bob", id)) })
	step("send again", "ann:"+ws.OpFriendsChanged, func() { id = x.request() })
	step("accept", "bob:"+ws.OpFriendsChanged, func() { x.accept(id) })
	step("remove", "ann:"+ws.OpFriendsChanged, func() { x.must(x.friends.RemoveFriend(ctx, "ann", "bob")) })
	step("send once more", "ann:"+ws.OpFriendsChanged, func() { id = x.request() })
	step("accept by asking back", "bob:"+ws.OpFriendsChanged, func() {
		_, err := x.friends.SendRequest(ctx, "bob", &models.SendFriendRequestRequest{Username: "user_ann"})
		x.must(err)
	})
	step("cross out", "ann:"+ws.OpFriendSuggestionDismissed, func() { x.must(x.finder.Dismiss(ctx, "ann", "bob")) })
}

// blockBetween blocks at the moment the service has read the friendship and is about to delete it.
type blockBetween struct {
	repository.FriendshipRepository
	block func()
}

func (r *blockBetween) EndFriendship(ctx context.Context, userID, friendID string) error {
	r.block()
	return r.FriendshipRepository.EndFriendship(ctx, userID, friendID)
}

func TestRemoveFriend_ShouldNotTakeABlockMadeAtTheSameMoment(t *testing.T) {
	ctx, x := context.Background(), newFriendFlow(t)
	x.accept(x.request())
	racing := NewFriendshipService(&blockBetween{x.repo, func() { x.must(x.blocks.BlockUser(ctx, "bob", "ann")) }},
		repository.NewSQLiteUserRepo(x.f.DB), &testutil.MockEventPublisher{}, fakeURLSigner{})

	if err := racing.RemoveFriend(ctx, "ann", "bob"); !errors.Is(err, pkg.ErrNotFound) {
		t.Errorf("err = %v, want not found", err)
	}

	if blocked, err := x.repo.IsBlocked(ctx, "ann", "bob"); err != nil || !blocked {
		t.Fatalf("the block is gone (blocked %v, %v)", blocked, err)
	}
}

// Two requests that crossed are two rows, and both can be accepted.
func TestRemoveFriend_ShouldEndAFriendshipMadeOfTwoCrossedRequests(t *testing.T) {
	ctx, x := context.Background(), newFriendFlow(t)
	if _, err := x.f.DB.Exec(`INSERT INTO friendships (id, user_id, friend_id, status) VALUES ('ab','ann','bob','accepted'), ('ba','bob','ann','accepted')`); err != nil {
		t.Fatal(err)
	}

	x.must(x.friends.RemoveFriend(ctx, "ann", "bob"))

	if still, err := x.friends.AreFriends(ctx, "ann", "bob"); err != nil || still {
		t.Fatalf("still friends (%v)", err)
	}
	if got := x.suggested(); got != "ann false, bob false" {
		t.Fatal(got)
	}
}
