package services

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/ws"
)

func (x *friendFlow) rows() map[string]models.FriendshipStatus {
	x.t.Helper()
	found, err := x.f.DB.Query(`SELECT user_id || '>' || friend_id, status FROM friendships`)
	x.must(err)
	defer found.Close()
	rows := map[string]models.FriendshipStatus{}
	for found.Next() {
		var pair string
		var status models.FriendshipStatus
		x.must(found.Scan(&pair, &status))
		rows[pair] = status
	}
	x.must(found.Err())
	return rows
}

func (x *friendFlow) seed(rows map[string]string) {
	x.t.Helper()
	_, err := x.f.DB.Exec(`DELETE FROM friendships; DELETE FROM friend_suggestion_dismissals`)
	x.must(err)
	for pair, status := range rows {
		_, err := x.f.DB.Exec(`INSERT INTO friendships (id, user_id, friend_id, status) VALUES (?1, substr(?1, 1, 3), substr(?1, 5), ?2)`, pair, status)
		x.must(err)
	}
	x.shared = rows["ann>bob"] == "accepted" || rows["bob>ann"] == "accepted"
	x.seen = map[string]friendView{"ann": x.view("ann"), "bob": x.view("bob")}
}

// peers is whom userID's next connection carries the presence of.
func (x *friendFlow) peers(userID string) []string {
	x.t.Helper()
	peers, err := x.repo.ListPresencePeerIDs(context.Background(), userID)
	x.must(err)
	return peers
}

// Whatever two people do at the same moment, there is one request, one friendship or a block between them, and a
// block that was asked for is there. Their apps and connections end up with what is stored, not with what was told last.
func TestFriendPair_ShouldHoldTogetherWhenBothActAtTheSameMoment(t *testing.T) {
	ctx, x := context.Background(), newFriendFlow(t)
	name := map[string]string{"ann": "user_ann", "bob": "user_bob"}
	ask := func(from, to string) func() error {
		return func() error {
			_, err := x.friends.SendRequest(ctx, from, &models.SendFriendRequestRequest{Username: name[to]})
			return err
		}
	}
	accept := func() error { _, err := x.friends.AcceptRequest(ctx, "bob", "ann>bob"); return err }
	remove := func() error { return x.friends.RemoveFriend(ctx, "ann", "bob") }
	block := func() error { return x.blocks.BlockUser(ctx, "ann", "bob") }
	blockBack := func() error { return x.blocks.BlockUser(ctx, "bob", "ann") }

	request := map[string]string{"ann>bob": "pending"}
	friends := map[string]string{"ann>bob": "accepted"}
	for what, tc := range map[string]struct {
		before      map[string]string
		one, other  func() error
		mustBlocked bool // `one` is a block: it may not fail
	}{
		"both ask":                  {nil, ask("ann", "bob"), ask("bob", "ann"), false},
		"block and accept":          {request, block, accept, true},
		"block and ask":             {nil, block, ask("bob", "ann"), true},
		"block and remove":          {friends, block, remove, true},
		"block and block back":      {friends, block, blockBack, true},
		"remove and ask once again": {friends, remove, ask("bob", "ann"), false},
	} {
		t.Run(what, func(t *testing.T) {
			x.t = t
			for round := range 60 {
				x.seed(tc.before)
				x.sent = nil
				var start, done sync.WaitGroup
				var err error
				start.Add(1)
				done.Add(2)
				go func() { defer done.Done(); start.Wait(); err = tc.one() }()
				go func() { defer done.Done(); start.Wait(); _ = tc.other() }()
				start.Done()
				done.Wait()

				rows := x.rows()
				open, blocks := 0, 0
				for _, status := range rows {
					if status == models.FriendshipStatusBlocked {
						blocks++
					} else {
						open++
					}
				}
				if open > 1 || (open > 0 && blocks > 0) {
					t.Fatalf("round %d left %v", round, rows)
				}
				if tc.mustBlocked && (err != nil || rows["ann>bob"] != models.FriendshipStatusBlocked) {
					t.Fatalf("round %d: the block gave %v and left %v", round, err, rows)
				}
				for _, user := range []string{"ann", "bob"} {
					if got, want := x.seen[user], x.view(user); got != want {
						t.Fatalf("round %d: %s's app shows %+v, stored is %+v (%v)", round, user, got, want, x.sent)
					}
				}
				if want := len(x.peers("ann")) > 0; x.shared != want {
					t.Fatalf("round %d: presence shared %v, want %v (%v)", round, x.shared, want, rows)
				}
			}
		})
	}
}

// Rows older versions could leave: requests that crossed, or one beside the friendship it became.
func TestFriendPair_ShouldComeOutRightFromCrossedRows(t *testing.T) {
	ctx, x := context.Background(), newFriendFlow(t)
	accept := func() error { _, err := x.friends.AcceptRequest(ctx, "bob", "ann>bob"); return err }
	remove := func() error { return x.friends.RemoveFriend(ctx, "ann", "bob") }
	block := func() error { return x.blocks.BlockUser(ctx, "ann", "bob") }
	ask := func() error {
		_, err := x.friends.SendRequest(ctx, "bob", &models.SendFriendRequestRequest{Username: "user_ann"})
		return err
	}
	crossed := map[string]string{"ann>bob": "pending", "bob>ann": "pending"}
	beside := map[string]string{"ann>bob": "pending", "bob>ann": "accepted"}
	besideToo := map[string]string{"ann>bob": "accepted", "bob>ann": "pending"}
	withBlock := map[string]string{"ann>bob": "pending", "bob>ann": "blocked"}
	for what, tc := range map[string]struct {
		before map[string]string
		do     func() error
		fails  bool
		want   string
	}{
		"accept, crossed":            {crossed, accept, false, "map[ann>bob:accepted]"},
		"accept, friends already":    {beside, accept, false, "map[bob>ann:accepted]"},
		"accept, blocked":            {withBlock, accept, true, "map[ann>bob:pending bob>ann:blocked]"},
		"ask, crossed":               {crossed, ask, false, "map[ann>bob:accepted]"},
		"ask, friends already":       {besideToo, ask, true, "map[ann>bob:accepted bob>ann:pending]"},
		"remove, request beside":     {beside, remove, false, "map[]"},
		"remove, request beside too": {besideToo, remove, false, "map[]"},
		"remove, blocked":            {withBlock, remove, true, "map[ann>bob:pending bob>ann:blocked]"},
		"block, crossed":             {crossed, block, false, "map[ann>bob:blocked]"},
		"block, request beside":      {beside, block, false, "map[ann>bob:blocked]"},
		"block back":                 {withBlock, block, false, "map[ann>bob:blocked bob>ann:blocked]"},
	} {
		t.Run(what, func(t *testing.T) {
			x.t = t
			x.seed(tc.before)
			if err := tc.do(); (err != nil) != tc.fails {
				t.Errorf("err = %v, want one: %v", err, tc.fails)
			}
			if got := fmt.Sprint(x.rows()); got != tc.want {
				t.Errorf("left %s, want %s", got, tc.want)
			}
		})
	}

	for _, before := range []map[string]string{beside, besideToo} {
		x.t = t
		x.seed(before)
		if are, err := x.friends.AreFriends(ctx, "ann", "bob"); err != nil || !are {
			t.Errorf("%v: friends %v (%v), want true", before, are, err)
		}
	}
}

// Presence between two people goes with a friendship or an opened conversation, and never past a block.
func TestFriendPair_ShouldSharePresenceAsLongAsSomethingEntitlesThem(t *testing.T) {
	ctx, x := context.Background(), newFriendFlow(t)
	check := func(what string, want bool) {
		t.Helper()
		if x.shared != want {
			t.Errorf("%s: live connections share %v, want %v", what, x.shared, want)
		}
		if ann, bob := len(x.peers("ann")) > 0, len(x.peers("bob")) > 0; ann != want || bob != want {
			t.Errorf("%s: a new connection shares ann %v, bob %v, want %v", what, ann, bob, want)
		}
	}
	x.accept(x.request())
	check("friends", true)
	x.must(x.friends.RemoveFriend(ctx, "ann", "bob"))
	check("no longer friends", false)

	_, err := x.f.DB.Exec(`INSERT INTO dm_channels (id, user1_id, user2_id) VALUES ('d', 'ann', 'bob')`)
	x.must(err)
	x.accept(x.request())
	x.must(x.friends.RemoveFriend(ctx, "ann", "bob"))
	check("no longer friends, with a conversation", true)

	x.must(x.blocks.BlockUser(ctx, "ann", "bob"))
	check("blocked", false)
	x.must(x.blocks.BlockUser(ctx, "bob", "ann"))
	x.must(x.blocks.UnblockUser(ctx, "ann", "bob"))
	check("still blocked by the other", false)
	x.must(x.blocks.UnblockUser(ctx, "bob", "ann"))
	check("no block left", true)
}

// goneCaller ends the caller's request at the moment the change is stored.
type goneCaller struct {
	repository.FriendshipRepository
	now context.CancelFunc
}

func (r *goneCaller) InTx(ctx context.Context, fn func(repository.FriendshipRepository) error) error {
	defer r.now()
	return r.FriendshipRepository.InTx(ctx, fn)
}

func TestFriendChanges_ShouldReachTheOtherSideWhenTheCallerIsGone(t *testing.T) {
	for what, tc := range map[string]struct {
		before map[string]string
		do     func(context.Context, FriendshipService, BlockService) error
		want   string
		shared bool
	}{
		"ask": {nil, func(ctx context.Context, f FriendshipService, _ BlockService) error {
			_, err := f.SendRequest(ctx, "ann", &models.SendFriendRequestRequest{Username: "user_bob"})
			return err
		}, "bob:" + ws.OpFriendRequestCreate, false},
		"accept": {map[string]string{"bob>ann": "pending"}, func(ctx context.Context, f FriendshipService, _ BlockService) error {
			_, err := f.AcceptRequest(ctx, "ann", "bob>ann")
			return err
		}, "bob:" + ws.OpFriendRequestAccept, true},
		"remove": {map[string]string{"bob>ann": "accepted"}, func(ctx context.Context, f FriendshipService, _ BlockService) error {
			return f.RemoveFriend(ctx, "ann", "bob")
		}, "bob:" + ws.OpFriendRemove, false},
		"block": {map[string]string{"bob>ann": "accepted"}, func(ctx context.Context, _ FriendshipService, b BlockService) error {
			return b.BlockUser(ctx, "ann", "bob")
		}, "bob:" + ws.OpUserBlock, false},
	} {
		t.Run(what, func(t *testing.T) {
			x := newFriendFlow(t)
			x.seed(tc.before)
			ctx, cancel := context.WithCancel(context.Background())
			friends, blocks := x.over(&goneCaller{x.repo, cancel})
			if err := tc.do(ctx, friends, blocks); err != nil {
				t.Errorf("err = %v", err)
			}
			if !slices.Contains(x.sent, tc.want) || x.shared != tc.shared {
				t.Errorf("sent %v, presence shared %v, want %s among them and %v", x.sent, x.shared, tc.want, tc.shared)
			}
		})
	}
}

// friendsStored lets somebody act between a change being stored and being told.
type friendsStored struct {
	repository.FriendshipRepository
	stored *meanwhile
}

func (r *friendsStored) InTx(ctx context.Context, fn func(repository.FriendshipRepository) error) error {
	err := r.FriendshipRepository.InTx(ctx, fn)
	r.stored.run()
	return err
}

func TestFriendPair_ShouldNotTellOfAFriendshipAfterTheBlockThatEndedIt(t *testing.T) {
	ctx, x := context.Background(), newFriendFlow(t)
	x.seed(map[string]string{"ann>bob": "pending"})
	block := &meanwhile{do: func() { x.must(x.blocks.BlockUser(ctx, "ann", "bob")) }, done: make(chan struct{})}
	friends, _ := x.over(&friendsStored{x.repo, block})

	_, err := friends.AcceptRequest(ctx, "bob", "ann>bob")
	x.must(err)
	<-block.done

	if x.shared {
		t.Error("the blocked person still gets the other's presence")
	}
	for _, user := range []string{"ann", "bob"} {
		if x.seen[user] != (friendView{}) {
			t.Errorf("%s's app shows %+v after the block (%v)", user, x.seen[user], x.sent)
		}
	}
}

// Both open the conversation at once: one is made, and both get it.
func TestOpenConversation_ShouldGiveBothTheSameWhenTheyOpenItAtTheSameMoment(t *testing.T) {
	ctx, x := context.Background(), newFriendFlow(t)
	users := repository.NewSQLiteUserRepo(x.f.DB)
	hub := &testutil.MockEventPublisher{}
	dms := NewDMService(repository.NewSQLiteDMRepo(x.f.DB), users, hub, x.blocks, x.friends, nil, fakeURLSigner{}, nil, nil, NewRelations(x.repo, hub))
	for round := range 30 {
		_, err := x.f.DB.Exec(`DELETE FROM dm_channels`)
		x.must(err)
		var done sync.WaitGroup
		var ids [2]string
		var errs [2]error
		for i, pair := range [][2]string{{"ann", "bob"}, {"bob", "ann"}} {
			done.Go(func() {
				channel, err := dms.GetOrCreateChannel(ctx, pair[0], pair[1])
				if errs[i] = err; err == nil {
					ids[i] = channel.ID
				}
			})
		}
		done.Wait()
		if errs[0] != nil || errs[1] != nil || ids[0] != ids[1] {
			t.Fatalf("round %d: %v, %v", round, ids, errs)
		}
	}
}
