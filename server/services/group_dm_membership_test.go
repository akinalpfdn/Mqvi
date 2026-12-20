package services_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

type groupFixture struct {
	*dbtest.Fixture
	t       *testing.T
	ctx     context.Context
	service *services.GroupDMMembership
	repo    repository.GroupDMRepository
	groupID string
}

func newGroupFixture(t *testing.T) *groupFixture {
	f := dbtest.New(t)
	x := &groupFixture{f, t, t.Context(), services.NewGroupDMMembership(f.DB, repository.NewSQLiteGroupDMRepo(f.DB), &testutil.MockBroadcaster{}, nil), repository.NewSQLiteGroupDMRepo(f.DB), ""}
	for _, id := range []string{"a", "b", "c", "d", "e"} {
		f.User(id)
	}
	x.friend("a", "b")
	x.friend("c", "a")
	x.friend("a", "d")
	x.friend("b", "d")
	return x
}

func (x *groupFixture) add(ctx context.Context, user string, v models.GroupDMVersion, targets []string) error {
	_, err := x.service.Add(ctx, user, v, targets)
	return err
}

func (x *groupFixture) exec(query string, args ...any) {
	x.t.Helper()
	if _, err := x.DB.Exec(query, args...); err != nil {
		x.t.Fatal(err)
	}
}

func (x *groupFixture) friend(a, b string) {
	x.t.Helper()
	x.exec(`INSERT INTO friendships(id,user_id,friend_id,status) VALUES(?,?,?,'accepted')`, a+"-"+b, a, b)
}

func groupRequest() models.CreateGroupDMRequest {
	return models.CreateGroupDMRequest{Name: "  Ekip  ", ClientNonce: "group-123", FriendIDs: []string{"b", "c"}}
}

func (x *groupFixture) create() *models.GroupDM {
	x.t.Helper()
	g, created, err := x.service.Create(x.ctx, "a", groupRequest())
	if err != nil || !created {
		x.t.Fatalf("create: created=%v err=%v", created, err)
	}
	x.groupID = g.ID
	return g
}

func (x *groupFixture) roster(user string) *models.GroupDM {
	x.t.Helper()
	g, err := x.repo.ForMember(x.ctx, x.groupID, user)
	if err != nil {
		x.t.Fatal(err)
	}
	return g
}

func (x *groupFixture) version(user string) models.GroupDMVersion {
	x.t.Helper()
	g := x.roster(user)
	m, ok := g.Member(user)
	if !ok {
		x.t.Fatalf("missing member %s", user)
	}
	return models.GroupDMVersion{GroupID: g.ID, MembershipID: m.ID, Revision: g.Revision}
}

func (x *groupFixture) check(err, want error) {
	x.t.Helper()
	if !errors.Is(err, want) {
		x.t.Fatalf("got %v, want %v", err, want)
	}
}

func TestGroupDMCreateIsAtomicAndRetryDoesNotRepopulate(t *testing.T) {
	x := newGroupFixture(t)
	req := groupRequest()
	for _, tc := range []struct {
		ids  []string
		want error
	}{
		{[]string{"b"}, pkg.ErrBadRequest},
		{[]string{"b", "a"}, pkg.ErrBadRequest},
		{[]string{"b", "b"}, pkg.ErrBadRequest},
		{[]string{"b", "e"}, pkg.ErrForbidden},
		{[]string{"b", "unknown"}, pkg.ErrForbidden},
	} {
		req.FriendIDs = tc.ids
		g, created, err := x.service.Create(x.ctx, "a", req)
		x.check(err, tc.want)
		if g != nil || created {
			t.Fatal("failed request returned a group")
		}
	}
	g := x.create()
	if len(g.Members) != 3 || g.Name != "Ekip" || g.OwnerID != "a" || g.ID == "" || g.Revision != 1 || g.CreatedAt.IsZero() {
		t.Fatalf("bad group: %+v", g)
	}
	x.check(x.service.Remove(x.ctx, "a", x.version("a"), "b"), nil)
	again, created, err := x.service.Create(x.ctx, "a", groupRequest())
	x.check(err, nil)
	if again.ID != g.ID || created || len(again.Members) != 2 {
		t.Fatalf("wrong replay: %+v", again)
	}
	var n int
	x.check(x.DB.QueryRow(`SELECT count(*) FROM group_dms`).Scan(&n), nil)
	if n != 1 {
		t.Fatalf("found %d groups", n)
	}
	_, err = x.repo.ForMember(x.ctx, g.ID, "b")
	x.check(err, pkg.ErrNotFound)
}

func TestGroupDMAddChecksActorFriendshipAndRollsBackWholeBatch(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	v := x.version("a")
	add := func(ids ...string) error { return x.add(x.ctx, "a", v, ids) }
	x.check(add("d", "e"), pkg.ErrForbidden)
	x.check(add("d", "d"), pkg.ErrBadRequest)
	x.check(add("b"), pkg.ErrAlreadyExists)
	x.exec(`INSERT INTO friendships(id,user_id,friend_id,status) VALUES('block','d','a','blocked')`)
	x.check(add("d"), pkg.ErrForbidden)
	x.exec(`DELETE FROM friendships WHERE id='block'`)
	users := repository.NewSQLiteUserRepo(x.DB)
	x.check(users.SoftDelete(x.ctx, "d", false), nil)
	x.check(add("d"), pkg.ErrForbidden)
	x.check(users.Restore(x.ctx, "d"), nil)
	x.friend("e", "a")
	x.exec(`CREATE TRIGGER fail_group_insert BEFORE INSERT ON group_dm_members WHEN NEW.user_id='e'
        BEGIN SELECT RAISE(ABORT,'injected failure'); END`)
	if err := add("d", "e"); err == nil {
		t.Fatal("partial insert succeeded")
	}
	if g := x.roster("a"); g.Revision != v.Revision || len(g.Members) != 3 {
		t.Fatalf("partial write: %+v", g)
	}
	x.exec(`DROP TRIGGER fail_group_insert`)
	x.check(add("d", "e"), nil)
	x.check(add("d", "e"), pkg.ErrConflict)
	if g := x.roster("d"); g.Revision != v.Revision+1 || len(g.Members) != 5 {
		t.Fatalf("unexpected roster: %+v", g)
	}
}

func TestGroupDMRoleBoundariesAndMembershipReplacement(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	s, ctx := x.service, x.ctx
	x.check(x.add(ctx, "b", x.version("b"), []string{"d"}), pkg.ErrForbidden)
	x.check(s.SetAdmin(ctx, "a", x.version("a"), "b", true), nil)
	x.check(s.SetAdmin(ctx, "a", x.version("a"), "c", true), nil)
	b := x.version("b")
	x.check(s.Remove(ctx, "b", b, "a"), pkg.ErrForbidden)
	x.check(s.Remove(ctx, "b", b, "c"), pkg.ErrForbidden)
	x.check(s.SetAdmin(ctx, "b", b, "c", false), pkg.ErrForbidden)
	x.check(s.Transfer(ctx, "b", b, "c"), pkg.ErrForbidden)
	x.check(x.add(ctx, "c", x.version("c"), []string{"d"}), pkg.ErrForbidden)
	x.check(x.add(ctx, "b", b, []string{"d"}), nil)
	old := x.version("d")
	x.check(s.Remove(ctx, "b", x.version("b"), "d"), nil)
	x.check(x.add(ctx, "a", x.version("a"), []string{"d"}), nil)
	fresh := x.version("d")
	if old.MembershipID == fresh.MembershipID {
		t.Fatal("reused membership")
	}
	old.Revision = fresh.Revision
	x.check(s.Leave(ctx, "d", old), pkg.ErrConflict)
	x.check(s.Leave(ctx, "a", fresh), pkg.ErrConflict)
	x.check(s.Leave(ctx, "a", x.version("a")), pkg.ErrConflict)
	x.check(s.Transfer(ctx, "a", x.version("a"), "b"), nil)
	g := x.roster("b")
	former, _ := g.Member("a")
	if g.OwnerID != "b" || former.IsAdmin {
		t.Fatalf("bad transfer: %+v", g)
	}
	x.check(s.Remove(ctx, "a", x.version("a"), "d"), pkg.ErrForbidden)
}

func TestGroupDMClosingAndLateRetry(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	for _, user := range []string{"c", "b", "a"} {
		v := x.version(user)
		for range 2 {
			x.check(x.service.Leave(x.ctx, user, v), nil)
		}
	}
	_, _, err := x.service.Create(x.ctx, "a", groupRequest())
	x.check(err, pkg.ErrConflict)
	var n int
	x.check(x.DB.QueryRow(`SELECT (SELECT count(*) FROM group_dms)+(SELECT count(*) FROM group_dm_members)`).Scan(&n), nil)
	if n != 0 {
		t.Fatalf("remaining group data: %d", n)
	}
}

func TestGroupDMHardDeletionPromotesOldestAdminThenMember(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	s, ctx := x.service, x.ctx
	x.check(x.add(ctx, "a", x.version("a"), []string{"d"}), nil)
	for _, u := range []string{"d", "c"} {
		x.check(s.SetAdmin(ctx, "a", x.version("a"), u, true), nil)
	}
	users := repository.NewSQLiteUserRepo(x.DB)
	x.check(users.SoftDelete(ctx, "a", false), nil)
	_, err := x.repo.ForMember(ctx, x.groupID, "a")
	x.check(err, pkg.ErrNotFound)
	x.check(users.Restore(ctx, "a"), nil)
	if x.roster("a").OwnerID != "a" {
		t.Fatal("temporary deletion lost ownership")
	}
	for _, user := range []string{"a", "c", "d", "b"} {
		g := x.roster(user)
		if g.OwnerID != user {
			t.Fatalf("expected successor %s, got %s", user, g.OwnerID)
		}
		_, err := users.HardDeleteUser(ctx, user, false)
		x.check(err, nil)
	}
	var n int
	x.check(x.DB.QueryRow(`SELECT (SELECT count(*) FROM group_dms)+(SELECT count(*) FROM group_dm_creations)+(SELECT count(*) FROM pragma_foreign_key_check)`).Scan(&n), nil)
	if n != 0 {
		t.Fatalf("residual rows: %d", n)
	}
}

func TestGroupDMConcurrentLastSlot(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	x.check(x.service.SetAdmin(x.ctx, "a", x.version("a"), "b", true), nil)
	var friends []string
	for i := 0; i < 28; i++ {
		u := x.User(fmt.Sprintf("guest%d", i))
		x.friend("a", u)
		friends = append(friends, u)
	}
	x.check(x.add(x.ctx, "a", x.version("a"), friends), nil)
	x.friend("b", "e")
	start := make(chan struct{})
	results := make(chan error, 2)
	for actor, target := range map[string]string{"a": "d", "b": "e"} {
		v := x.version(actor)
		go func() { <-start; results <- x.add(x.ctx, actor, v, []string{target}) }()
	}
	close(start)
	first, second := <-results, <-results
	if first != nil {
		first, second = second, first
	}
	x.check(first, nil)
	x.check(second, pkg.ErrConflict)
	g := x.roster("a")
	_, d := g.Member("d")
	_, e := g.Member("e")
	if len(g.Members) != 32 || d == e {
		t.Fatalf("last seat: %+v", g)
	}
	if d {
		x.check(x.add(x.ctx, "b", x.version("b"), []string{"e"}), pkg.ErrConflict)
	} else {
		x.check(x.add(x.ctx, "a", x.version("a"), []string{"d"}), pkg.ErrConflict)
	}
}

func TestGroupDMConcurrentCreationUsesOneRoster(t *testing.T) {
	x := newGroupFixture(t)
	type result struct {
		g       *models.GroupDM
		created bool
		err     error
	}
	results := make(chan result, 2)
	start := make(chan struct{})
	for range 2 {
		go func() {
			<-start
			g, created, err := x.service.Create(x.ctx, "a", groupRequest())
			results <- result{g, created, err}
		}()
	}
	close(start)
	a, b := <-results, <-results
	x.check(a.err, nil)
	x.check(b.err, nil)
	if a.created == b.created || a.g.ID != b.g.ID || len(a.g.Members) != 3 || a.g.Members[1].ID != b.g.Members[1].ID {
		t.Fatalf("conflicting creation results: %+v and %+v", a, b)
	}
}

func TestGroupDMDemotionRacingWithAdd(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	s, ctx := x.service, x.ctx
	x.check(s.SetAdmin(ctx, "a", x.version("a"), "b", true), nil)
	a, b := x.version("a"), x.version("b")
	start := make(chan struct{})
	added, demoted := make(chan error, 1), make(chan error, 1)
	go func() { <-start; added <- x.add(ctx, "b", b, []string{"d"}) }()
	go func() { <-start; demoted <- s.SetAdmin(ctx, "a", a, "b", false) }()
	close(start)
	addErr, demoteErr := <-added, <-demoted
	if demoteErr == nil {
		x.check(addErr, pkg.ErrConflict)
	} else {
		x.check(addErr, nil)
		x.check(demoteErr, pkg.ErrConflict)
		x.check(s.SetAdmin(ctx, "a", x.version("a"), "b", false), nil)
	}
	g := x.roster("b")
	if _, ok := g.Member("d"); ok != (addErr == nil) {
		t.Fatal("lost race changed membership")
	}
	x.check(x.add(ctx, "b", b, []string{"d"}), pkg.ErrConflict)
	x.check(x.add(ctx, "b", x.version("b"), []string{"d"}), pkg.ErrForbidden)
}

func TestGroupDMPhysicalDeletionAndTransferDoNotKeepAdminGrant(t *testing.T) {
	x := newGroupFixture(t)
	x.create()
	x.check(x.service.SetAdmin(x.ctx, "a", x.version("a"), "c", true), nil)
	x.check(repository.NewSQLiteUserRepo(x.DB).Delete(x.ctx, "a"), nil)
	g := x.roster("c")
	m, ok := g.Member("c")
	if !ok || g.OwnerID != "c" || m.IsAdmin || len(g.Members) != 2 || g.Revision != 3 {
		t.Fatalf("succession: %+v", g)
	}
	x.check(x.service.Transfer(x.ctx, "c", x.version("c"), "b"), nil)
	x.check(x.add(x.ctx, "c", x.version("c"), []string{"d"}), pkg.ErrForbidden)
	former, ok := x.roster("b").Member("c")
	if !ok || former.IsAdmin {
		t.Fatal("former owner retained admin")
	}
}

func TestGroupDMClosureRollsBackWithFailedAccountCleanup(t *testing.T) {
	x := newGroupFixture(t)
	g := x.create()
	x.exec(`CREATE TRIGGER fail_tombstone BEFORE UPDATE OF is_hard_deleted ON users
        BEGIN SELECT RAISE(ABORT,'injected failure'); END`)
	if _, err := repository.NewSQLiteUserRepo(x.DB).HardDeleteUser(x.ctx, "a", true); err == nil {
		t.Fatal("tombstone should fail")
	}
	again, created, err := x.service.Create(x.ctx, "a", groupRequest())
	x.check(err, nil)
	if created || again.ID != g.ID || again.OwnerID != "a" || again.Revision != g.Revision || len(again.Members) != 3 {
		t.Fatalf("cleanup escaped rollback: %+v", again)
	}
}
