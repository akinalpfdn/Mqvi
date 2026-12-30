package services

import (
	"context"
	"fmt"
	"sync"
	"testing"

	"github.com/akinalp/mqvi/models"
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
}

// Whatever two people do at the same moment, there is one request, one friendship or a block between them, and a
// block that was asked for is there.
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
