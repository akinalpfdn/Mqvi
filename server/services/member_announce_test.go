package services

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
)

// announced records the member events a server hears, in order.
type announced struct {
	mu     sync.Mutex
	events []ws.Event
}

func (a *announced) hub() *testutil.MockEventPublisher {
	return &testutil.MockEventPublisher{MockBroadcaster: testutil.MockBroadcaster{BroadcastToServerFn: func(_ string, event ws.Event) {
		a.mu.Lock()
		defer a.mu.Unlock()
		a.events = append(a.events, event)
	}}}
}

func (a *announced) last(t *testing.T) *models.MemberWithRoles {
	t.Helper()
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.events) == 0 {
		t.Fatal("the server heard nothing")
	}
	member, ok := a.events[len(a.events)-1].Data.(*models.MemberWithRoles)
	if !ok {
		t.Fatalf("event carries %T", a.events[len(a.events)-1].Data)
	}
	return member
}

// renamedAfterRead renames the user right after the read an announcement is made from, and gives the rename time to
// overtake that announcement if nothing holds it back.
type renamedAfterRead struct {
	repository.UserRepository
	once   sync.Once
	rename func()
	done   chan struct{}
}

func (r *renamedAfterRead) GetActiveByID(ctx context.Context, id string) (*models.User, error) {
	user, err := r.UserRepository.GetActiveByID(ctx, id)
	r.once.Do(func() {
		go func() {
			defer close(r.done)
			r.rename()
		}()
		select {
		case <-r.done:
		case <-time.After(300 * time.Millisecond):
		}
	})
	return user, err
}

type nobodyBanned struct{ repository.BanRepository }

func (nobodyBanned) Exists(context.Context, string, string) (bool, error) { return false, nil }

type memberFixture struct {
	*dbtest.Fixture
	server, target string
	users          repository.UserRepository
	servers        repository.ServerRepository
	heard          announced
}

func newMemberFixture(t *testing.T) *memberFixture {
	f := &memberFixture{Fixture: dbtest.New(t)}
	f.server, f.target = f.Server(dbtest.ServerSeed{ID: "srv"}), f.User("target")
	f.ExecWithoutForeignKeys(`INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`, f.server, f.target)
	f.users, f.servers = repository.NewSQLiteUserRepo(f.DB), repository.NewSQLiteServerRepo(f.DB)
	return f
}

func (f *memberFixture) service(users repository.UserRepository, roles repository.RoleRepository) MemberService {
	return NewMemberService(users, roles, nobodyBanned{}, f.servers, f.heard.hub(), nil, nil, nil, rosterSigner{})
}

func (f *memberFixture) renaming(t *testing.T, svc *MemberService) *renamedAfterRead {
	name := "New Name"
	return &renamedAfterRead{UserRepository: f.users, done: make(chan struct{}), rename: func() {
		if _, err := (*svc).UpdateProfile(context.Background(), f.target, &models.UpdateProfileRequest{DisplayName: &name}); err != nil {
			t.Errorf("rename: %v", err)
		}
	}}
}

func TestModifyRoles_ShouldNotAnnounceTheOldNameAfterARename(t *testing.T) {
	f := newMemberFixture(t)
	var svc MemberService
	users := f.renaming(t, &svc)
	svc = f.service(users, hierarchyRoles())

	if _, err := svc.ModifyRoles(context.Background(), f.server, "actor", f.target, []string{"base", "r-new"}); err != nil {
		t.Fatal(err)
	}
	<-users.done

	if name := f.heard.last(t).DisplayName; name == nil || *name != "New Name" {
		t.Fatalf("the server was left with name %v, want the stored one", name)
	}
}

func TestJoin_ShouldNotAnnounceTheOldNameAfterARename(t *testing.T) {
	f := newMemberFixture(t)
	f.ExecWithoutForeignKeys(`DELETE FROM server_members WHERE user_id = ?`, f.target)
	var svc MemberService
	users := f.renaming(t, &svc)
	svc = f.service(users, hierarchyRoles())

	if err := svc.Join(context.Background(), &models.Server{ID: f.server}, f.target); err != nil {
		t.Fatal(err)
	}
	<-users.done

	if first := f.heard.events[0].Op; first != ws.OpMemberJoin {
		t.Fatalf("the server heard %q first: a change of someone it does not have yet is lost", first)
	}
	if name := f.heard.last(t).DisplayName; name == nil || *name != "New Name" {
		t.Fatalf("the server was left with name %v, want the stored one", name)
	}
}

func TestJoinServer_ShouldAnnounceTheNewMember(t *testing.T) {
	joins := &recordedJoins{}
	svc := newTestServerService(&stubServerRepo{server: &models.Server{ID: "s1"}}, &stubBanRepo{}, &stubJoinReqRepo{}, &stubInvite{serverID: "s1"})
	svc.(*serverService).memberships = joins

	if _, err := svc.JoinServer(context.Background(), "u1", "code"); err != nil {
		t.Fatal(err)
	}

	if len(joins.joined) != 1 || joins.joined[0] != "u1@s1" {
		t.Fatalf("announced %v", joins.joined)
	}
}

// hangUp cancels the request the moment its write has landed.
type hangUp struct {
	repository.UserRepository
	cancel context.CancelFunc
}

func (r hangUp) UpdateProfile(ctx context.Context, id string, change *models.UpdateProfileRequest) (*models.User, error) {
	user, err := r.UserRepository.UpdateProfile(ctx, id, change)
	r.cancel()
	return user, err
}

func TestUpdateProfile_ShouldBeAnnouncedWhenTheClientHangsUpAfterTheSave(t *testing.T) {
	f := newMemberFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	name := "New Name"
	svc := f.service(hangUp{f.users, cancel}, hierarchyRoles())

	if _, err := svc.UpdateProfile(ctx, f.target, &models.UpdateProfileRequest{DisplayName: &name}); err != nil {
		t.Fatal(err)
	}

	if got := f.heard.last(t).DisplayName; got == nil || *got != name {
		t.Fatalf("announced %v, want %q", got, name)
	}
}

func TestModifyRoles_ShouldBeAnnouncedWhenTheClientHangsUpAfterTheSave(t *testing.T) {
	f := newMemberFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	roles := hierarchyRoles()
	roles.AssignToUserFn = func(context.Context, string, string, string) error {
		cancel()
		return nil
	}

	if _, err := f.service(f.users, roles).ModifyRoles(ctx, f.server, "actor", f.target, []string{"base", "r-new"}); err != nil {
		t.Fatal(err)
	}

	f.heard.last(t)
}

// The roles saved before a failure stand, so the server must hear about them.
func TestModifyRoles_ShouldAnnounceTheRolesSavedBeforeAFailure(t *testing.T) {
	f := newMemberFixture(t)
	roles, n := hierarchyRoles(), 0
	roles.AssignToUserFn = func(context.Context, string, string, string) error {
		if n++; n == 2 {
			return context.Canceled
		}
		return nil
	}

	if _, err := f.service(f.users, roles).ModifyRoles(context.Background(), f.server, "actor", f.target, []string{"base", "r-a", "r-b"}); err == nil {
		t.Fatal("the failure must still be reported")
	}

	f.heard.last(t)
}
