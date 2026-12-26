package services

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
)

// Every way in and out of a server, against every other one that can run at the same moment.

// meanwhile runs something else once, in the middle of what is under test. That one gets the time to finish first if
// nothing holds it back.
type meanwhile struct {
	started atomic.Bool
	do      func()
	done    chan struct{}
}

func (m *meanwhile) run() {
	if m == nil || !m.started.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer close(m.done)
		m.do()
	}()
	select {
	case <-m.done:
	case <-time.After(300 * time.Millisecond):
	}
}

type membershipUsers struct {
	repository.UserRepository
	announcing *meanwhile
}

func (r membershipUsers) GetActiveByID(ctx context.Context, id string) (*models.User, error) {
	user, err := r.UserRepository.GetActiveByID(ctx, id)
	r.announcing.run()
	return user, err
}

type membershipServers struct {
	repository.ServerRepository
	checked *meanwhile         // after a join found the user not to be a member
	hangUp  context.CancelFunc // as the removal starts
}

func (r membershipServers) IsMember(ctx context.Context, serverID, userID string) (bool, error) {
	member, err := r.ServerRepository.IsMember(ctx, serverID, userID)
	r.checked.run()
	return member, err
}

func (r membershipServers) BanMember(ctx context.Context, ban *models.Ban) (bool, error) {
	if r.hangUp != nil {
		r.hangUp()
	}
	return r.ServerRepository.BanMember(ctx, ban)
}

func (r membershipServers) RemoveMember(ctx context.Context, serverID, userID string) error {
	if r.hangUp != nil {
		r.hangUp()
	}
	return r.ServerRepository.RemoveMember(ctx, serverID, userID)
}

type membershipRoles struct {
	repository.RoleRepository
	validated *meanwhile // after a role to assign was checked
}

func (r membershipRoles) GetByID(ctx context.Context, id string) (*models.Role, error) {
	role, err := r.RoleRepository.GetByID(ctx, id)
	r.validated.run()
	return role, err
}

type membershipFixture struct {
	*dbtest.Fixture
	servers    membershipServers
	users      membershipUsers
	roles      membershipRoles
	mu         sync.Mutex
	ops        []string
	subscribed map[string]bool
}

// newMembershipFixture has owner (top role), and target, who is a moderator when they are a member.
func newMembershipFixture(t *testing.T, targetIsMember bool) *membershipFixture {
	f := &membershipFixture{Fixture: dbtest.New(t), subscribed: map[string]bool{"target": targetIsMember}}
	f.User("owner")
	f.User("target")
	f.Server(dbtest.ServerSeed{ID: "srv", OwnerID: "owner"})
	f.ExecWithoutForeignKeys(`INSERT INTO roles (id, server_id, name, color, position, permissions, is_default, is_owner, mentionable) VALUES
		('everyone', 'srv', 'everyone', '#fff', 1, 1, 1, 0, 1), ('mod', 'srv', 'Mod', '#fff', 5, 1, 0, 0, 1),
		('extra', 'srv', 'Extra', '#fff', 4, 1, 0, 0, 1), ('top', 'srv', 'Top', '#fff', 90, 1, 0, 0, 1)`)
	f.ExecWithoutForeignKeys(`INSERT INTO server_members (server_id, user_id) VALUES ('srv', 'owner')`)
	f.ExecWithoutForeignKeys(`INSERT INTO user_roles (user_id, role_id, server_id) VALUES ('owner', 'top', 'srv')`)
	f.ExecWithoutForeignKeys(`INSERT INTO invites (code, server_id, created_by, max_uses, uses) VALUES ('code', 'srv', 'owner', 5, 0)`)
	if targetIsMember {
		f.ExecWithoutForeignKeys(`INSERT INTO server_members (server_id, user_id) VALUES ('srv', 'target')`)
		f.ExecWithoutForeignKeys(`INSERT INTO user_roles (user_id, role_id, server_id) VALUES ('target', 'everyone', 'srv'), ('target', 'mod', 'srv')`)
	}
	f.servers.ServerRepository = repository.NewSQLiteServerRepo(f.DB)
	f.users.UserRepository = repository.NewSQLiteUserRepo(f.DB)
	f.roles.RoleRepository = repository.NewSQLiteRoleRepo(f.DB)
	return f
}

func (f *membershipFixture) hub() *testutil.MockEventPublisher {
	note := func(e ws.Event) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if e.Op == ws.OpMemberJoin || e.Op == ws.OpMemberLeave {
			f.ops = append(f.ops, e.Op)
		}
	}
	subscribe := func(on bool) func(string, string) {
		return func(userID, _ string) {
			f.mu.Lock()
			defer f.mu.Unlock()
			f.subscribed[userID] = on
		}
	}
	return &testutil.MockEventPublisher{
		MockBroadcaster:     testutil.MockBroadcaster{BroadcastToServerFn: func(_ string, e ws.Event) { note(e) }},
		AddClientServerIDFn: subscribe(true), RemoveClientServerIDFn: subscribe(false),
	}
}

// services are built last, over the hooks a test has set.
func (f *membershipFixture) services() (MemberService, ServerService) {
	hub, bans := f.hub(), repository.NewSQLiteBanRepo(f.DB)
	members := NewMemberService(f.users, f.roles, bans, f.servers, hub, nil, nil, stubVoiceSync{}, rosterSigner{})
	invites := NewInviteService(repository.NewSQLiteInviteRepo(f.DB), f.servers, stubSigner{})
	return members, NewServerService(f.DB, f.servers, nil, nil, nil, f.users, bans, repository.NewSQLiteJoinRequestRepo(f.DB), invites,
		hub, nil, nil, stubSigner{}, nil, members)
}

func (f *membershipFixture) memberships(t *testing.T) int {
	return countRows(t, f.Fixture, `SELECT COUNT(*) FROM server_members WHERE user_id = 'target'`)
}
func (f *membershipFixture) roleCount(t *testing.T) int {
	return countRows(t, f.Fixture, `SELECT COUNT(*) FROM user_roles WHERE user_id = 'target'`)
}

// requireOutside checks that nothing of the membership is left: row, roles, subscription, or a later join announcement.
func (f *membershipFixture) requireOutside(t *testing.T) {
	t.Helper()
	if m, r := f.memberships(t), f.roleCount(t); m != 0 || r != 0 {
		t.Fatalf("left behind: %d memberships and %d roles", m, r)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.subscribed["target"] {
		t.Fatal("still receives the server's events")
	}
	if n := len(f.ops); n > 0 && f.ops[n-1] == ws.OpMemberJoin {
		t.Fatalf("the others heard %v and still list them", f.ops)
	}
}

func TestLeavingAServer_ShouldBeCompleteWhenTheClientHangsUp(t *testing.T) {
	for name, out := range map[string]func(context.Context, MemberService, ServerService) error{
		"leave": func(ctx context.Context, _ MemberService, s ServerService) error {
			return s.LeaveServer(ctx, "srv", "target")
		},
		"kick": func(ctx context.Context, m MemberService, _ ServerService) error {
			return m.Kick(ctx, "srv", "owner", "target")
		},
		"ban": func(ctx context.Context, m MemberService, _ ServerService) error {
			return m.Ban(ctx, "srv", "owner", "target", "")
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newMembershipFixture(t, true)
			ctx, hangUp := context.WithCancel(context.Background())
			defer hangUp()
			f.servers.hangUp = hangUp

			members, servers := f.services()
			if err := out(ctx, members, servers); err != nil {
				t.Fatal(err)
			}

			f.requireOutside(t)
			if len(f.ops) != 1 || f.ops[0] != ws.OpMemberLeave {
				t.Fatalf("the others heard %v", f.ops)
			}
		})
	}
}

func TestRemoveMember_ShouldKeepTheMembershipWhenTheRolesCannotBeRemoved(t *testing.T) {
	f := newMembershipFixture(t, true)
	f.ExecWithoutForeignKeys(`CREATE TRIGGER keep_roles BEFORE DELETE ON user_roles BEGIN SELECT RAISE(ABORT, 'disk full'); END`)

	if err := f.servers.RemoveMember(context.Background(), "srv", "target"); err == nil {
		t.Fatal("the failure must be reported")
	}

	if f.memberships(t) != 1 || f.roleCount(t) != 2 {
		t.Fatalf("%d memberships and %d roles left; trying again would find nobody to remove", f.memberships(t), f.roleCount(t))
	}
}

func TestBan_ShouldNotStandWithoutTheRemoval(t *testing.T) {
	f := newMembershipFixture(t, true)
	f.ExecWithoutForeignKeys(`CREATE TRIGGER keep_roles BEFORE DELETE ON user_roles BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
	members, _ := f.services()

	if err := members.Ban(context.Background(), "srv", "owner", "target", ""); err == nil {
		t.Fatal("the failure must be reported")
	}

	if banned := countRows(t, f.Fixture, `SELECT COUNT(*) FROM bans`); banned != 0 || f.memberships(t) != 1 {
		t.Fatalf("%d bans on %d memberships", banned, f.memberships(t))
	}
}

func TestBan_ShouldWorkOnSomeoneWhoIsNotAMember(t *testing.T) {
	f := newMembershipFixture(t, false)
	members, _ := f.services()

	if err := members.Ban(context.Background(), "srv", "owner", "target", ""); err != nil {
		t.Fatal(err)
	}

	if countRows(t, f.Fixture, `SELECT COUNT(*) FROM bans WHERE user_id = 'target'`) != 1 || len(f.ops) != 0 {
		t.Fatalf("not banned, or someone who was never there was announced as gone: %v", f.ops)
	}
}

// Roles an interrupted removal once left behind must not come back with the person.
func TestJoinServer_ShouldStartWithTheDefaultRoleOnly(t *testing.T) {
	f := newMembershipFixture(t, false)
	f.ExecWithoutForeignKeys(`INSERT INTO user_roles (user_id, role_id, server_id) VALUES ('target', 'mod', 'srv')`)
	_, servers := f.services()

	if _, err := servers.JoinServer(context.Background(), "target", "code"); err != nil {
		t.Fatal(err)
	}

	if f.roleCount(t) != 1 || countRows(t, f.Fixture, `SELECT COUNT(*) FROM user_roles WHERE user_id = 'target' AND role_id = 'everyone'`) != 1 {
		t.Fatalf("joined with %d roles", f.roleCount(t))
	}
}

func TestJoinServer_ShouldNotLeaveAGhostWhenKickedWhileBeingAnnounced(t *testing.T) {
	f := newMembershipFixture(t, false)
	var members MemberService
	kick := &meanwhile{done: make(chan struct{}), do: func() {
		if err := members.Kick(context.Background(), "srv", "owner", "target"); err != nil {
			t.Errorf("kick: %v", err)
		}
	}}
	f.users.announcing = kick
	members, servers := f.services()

	if _, err := servers.JoinServer(context.Background(), "target", "code"); err != nil {
		t.Fatal(err)
	}
	<-kick.done

	f.requireOutside(t)
}

func TestJoinServer_ShouldLoseToABanThatLandsMeanwhile(t *testing.T) {
	f := newMembershipFixture(t, false)
	var members MemberService
	ban := &meanwhile{done: make(chan struct{}), do: func() {
		if err := members.Ban(context.Background(), "srv", "owner", "target", ""); err != nil {
			t.Errorf("ban: %v", err)
		}
	}}
	f.servers.checked = ban
	members, servers := f.services()

	if _, err := servers.JoinServer(context.Background(), "target", "code"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("got %v, want a refusal", err)
	}

	f.requireOutside(t)
	if used := countRows(t, f.Fixture, `SELECT uses FROM invites`); used != 0 {
		t.Fatalf("%d uses spent on a refused join", used)
	}
}

func TestApproveRequest_ShouldRefuseSomeoneWhoIsBanned(t *testing.T) {
	f := newMembershipFixture(t, false)
	f.ExecWithoutForeignKeys(`INSERT INTO server_join_requests (server_id, user_id) VALUES ('srv', 'target')`)
	members, servers := f.services()
	if err := members.Ban(context.Background(), "srv", "owner", "target", ""); err != nil {
		t.Fatal(err)
	}

	if err := servers.ApproveRequest(context.Background(), "srv", "target"); !errors.Is(err, pkg.ErrForbidden) {
		t.Fatalf("got %v, want a refusal", err)
	}

	f.requireOutside(t)
}

func TestJoinServer_ShouldJoinOnceWhenAskedTwice(t *testing.T) {
	f := newMembershipFixture(t, false)
	var servers ServerService
	twin := &meanwhile{done: make(chan struct{}), do: func() {
		if _, err := servers.JoinServer(context.Background(), "target", "code"); err != nil {
			t.Errorf("the first to finish: %v", err)
		}
	}}
	f.servers.checked = twin
	_, servers = f.services()

	if _, err := servers.JoinServer(context.Background(), "target", "code"); !errors.Is(err, pkg.ErrBadRequest) {
		t.Fatalf("got %v, want already a member", err)
	}

	if used := countRows(t, f.Fixture, `SELECT uses FROM invites`); used != 1 || f.memberships(t) != 1 || len(f.ops) != 1 {
		t.Fatalf("%d uses, %d memberships, heard %v", used, f.memberships(t), f.ops)
	}
}

func TestApproveRequest_ShouldBeDoneWhenThePersonJoinedMeanwhile(t *testing.T) {
	f := newMembershipFixture(t, true)
	f.ExecWithoutForeignKeys(`INSERT INTO server_join_requests (server_id, user_id) VALUES ('srv', 'target')`)
	_, servers := f.services()

	if err := servers.ApproveRequest(context.Background(), "srv", "target"); err != nil {
		t.Fatal(err)
	}

	if countRows(t, f.Fixture, `SELECT COUNT(*) FROM server_join_requests`) != 0 || len(f.ops) != 0 || f.roleCount(t) != 2 {
		t.Fatalf("the request is still there, or a member was joined again (heard %v, %d roles)", f.ops, f.roleCount(t))
	}
}

func TestModifyRoles_ShouldNotGiveARoleToSomeoneKickedMeanwhile(t *testing.T) {
	f := newMembershipFixture(t, true)
	var members MemberService
	kick := &meanwhile{done: make(chan struct{}), do: func() {
		if err := members.Kick(context.Background(), "srv", "owner", "target"); err != nil {
			t.Errorf("kick: %v", err)
		}
	}}
	f.roles.validated = kick
	members, _ = f.services()

	if _, err := members.ModifyRoles(context.Background(), "srv", "owner", "target", []string{"everyone", "mod", "extra"}); err != nil && !errors.Is(err, pkg.ErrNotFound) {
		t.Fatal(err)
	}
	<-kick.done

	f.requireOutside(t)
}

func TestModifyRoles_ShouldRefuseSomeoneWhoIsNotAMember(t *testing.T) {
	f := newMembershipFixture(t, false)
	members, _ := f.services()

	if _, err := members.ModifyRoles(context.Background(), "srv", "owner", "target", []string{"extra"}); !errors.Is(err, pkg.ErrNotFound) {
		t.Fatalf("got %v, want ErrNotFound", err)
	}

	f.requireOutside(t)
}
