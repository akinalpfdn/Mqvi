package services

import (
	"context"
	"errors"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

// leavesAfterJoining hangs up the moment the membership is stored.
type leavesAfterJoining struct {
	repository.ServerRepository
	hangUp context.CancelFunc
	fail   error
}

func (r leavesAfterJoining) AddMember(ctx context.Context, serverID, userID string) error {
	defer r.hangUp()
	if r.fail != nil {
		return r.fail
	}
	return r.ServerRepository.AddMember(ctx, serverID, userID)
}

func joinFixture(t *testing.T, approval bool, fail error) (f *dbtest.Fixture, svc *serverService, ctx context.Context) {
	f = dbtest.New(t)
	f.User("owner")
	f.User("joiner")
	f.Server(dbtest.ServerSeed{ID: "srv", OwnerID: "owner"})
	if approval {
		f.ExecWithoutForeignKeys(`UPDATE servers SET approval_required = 1 WHERE id = 'srv'`)
	}
	f.ExecWithoutForeignKeys(`INSERT INTO roles (id, server_id, name, color, position, permissions, is_default, is_owner, mentionable)
		VALUES ('everyone', 'srv', 'everyone', '#fff', 1, 1, 1, 0, 1)`)
	f.ExecWithoutForeignKeys(`INSERT INTO invites (code, server_id, created_by, max_uses, uses) VALUES ('code', 'srv', 'owner', 1, 0)`)
	ctx, hangUp := context.WithCancel(context.Background())
	t.Cleanup(hangUp)
	servers := repository.NewSQLiteServerRepo(f.DB)
	invites := NewInviteService(repository.NewSQLiteInviteRepo(f.DB), servers, stubSigner{})
	joining := leavesAfterJoining{servers, hangUp, fail}
	users, bans := repository.NewSQLiteUserRepo(f.DB), repository.NewSQLiteBanRepo(f.DB)
	members := NewMemberService(users, repository.NewSQLiteRoleRepo(f.DB), bans, joining, &testutil.MockEventPublisher{}, nil, nil, nil, stubSigner{})
	svc = NewServerService(f.DB, joining, nil, nil, nil, users, bans, repository.NewSQLiteJoinRequestRepo(f.DB), invites,
		stubHub{}, nil, nil, stubSigner{}, nil, members).(*serverService)
	return f, svc, ctx
}

func countRows(t *testing.T, f *dbtest.Fixture, query string) int {
	t.Helper()
	var n int
	if err := f.DB.QueryRow(query).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

const joinerRoles = `SELECT COUNT(*) FROM user_roles WHERE user_id = 'joiner' AND role_id = 'everyone' AND server_id = 'srv'`

func TestJoinServer_ShouldGiveTheDefaultRoleWhenTheClientHangsUp(t *testing.T) {
	f, svc, ctx := joinFixture(t, false, nil)

	if _, err := svc.JoinServer(ctx, "joiner", "code"); err != nil {
		t.Fatal(err)
	}

	if countRows(t, f, joinerRoles) != 1 {
		t.Fatal("joined without the default role: the member can see and do nothing")
	}
}

// Membership and role are one step: whoever stores one stores the other.
func TestAddMember_ShouldStoreTheDefaultRoleWithTheMembership(t *testing.T) {
	f, _, _ := joinFixture(t, false, nil)
	f.ExecWithoutForeignKeys(`CREATE TRIGGER no_role BEFORE INSERT ON user_roles BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
	servers := repository.NewSQLiteServerRepo(f.DB)

	if err := servers.AddMember(context.Background(), "srv", "joiner"); err == nil {
		t.Fatal("the role could not be stored, yet the join succeeded")
	}
	if countRows(t, f, `SELECT COUNT(*) FROM server_members WHERE user_id = 'joiner'`) != 0 {
		t.Fatal("a member without a role was left behind")
	}

	f.ExecWithoutForeignKeys(`DROP TRIGGER no_role`)
	if err := servers.AddMember(context.Background(), "srv", "joiner"); err != nil {
		t.Fatal(err)
	}
	if countRows(t, f, joinerRoles) != 1 {
		t.Fatal("joined without the default role")
	}
}

func TestJoinServer_ShouldGiveTheInviteUseBackWhenTheJoinFailsAndTheClientHangsUp(t *testing.T) {
	f, svc, ctx := joinFixture(t, false, errDiskFull)

	if _, err := svc.JoinServer(ctx, "joiner", "code"); !errors.Is(err, errDiskFull) {
		t.Fatalf("got %v", err)
	}

	if used := countRows(t, f, `SELECT uses FROM invites WHERE code = 'code'`); used != 0 {
		t.Fatalf("%d uses spent on a join that did not happen", used)
	}
}

func TestApproveRequest_ShouldKeepTheRequestWhenTheJoinFailsAndTheClientHangsUp(t *testing.T) {
	f, svc, ctx := joinFixture(t, true, errDiskFull)
	f.ExecWithoutForeignKeys(`INSERT INTO server_join_requests (server_id, user_id) VALUES ('srv', 'joiner')`)

	if err := svc.ApproveRequest(ctx, "srv", "joiner"); !errors.Is(err, errDiskFull) {
		t.Fatalf("got %v", err)
	}

	if countRows(t, f, `SELECT COUNT(*) FROM server_join_requests WHERE user_id = 'joiner'`) != 1 {
		t.Fatal("the request was lost")
	}
}

// A refused LiveKit change must not leave the rest of the settings saved behind an error.
func TestUpdateServer_ShouldSaveNothingWhenItsLiveKitChangeIsRefused(t *testing.T) {
	f := seedSaves(t)
	f.ExecWithoutForeignKeys(`UPDATE servers SET livekit_instance_id = 'lk' WHERE id = 'srv'`)
	svc := &serverService{serverRepo: repository.NewSQLiteServerRepo(f.DB), livekitRepo: repository.NewSQLiteLiveKitRepo(f.DB),
		encryptionKey: make([]byte, 32), urlSigner: stubSigner{}, hub: &recordingToggleHub{}}
	before := readStored(t, f, `SELECT name FROM servers WHERE id = 'srv'`)
	name, url, secret := "renamed", "wss://mine", "s"

	// lk is platform managed, so its credentials are not this server's to change.
	if _, err := svc.UpdateServer(context.Background(), "srv", &models.UpdateServerRequest{
		Name: &name, LiveKitURL: &url, LiveKitKey: &secret, LiveKitSecret: &secret,
	}); err == nil {
		t.Fatal("the change must be refused")
	}

	if got := readStored(t, f, `SELECT name FROM servers WHERE id = 'srv'`); got != before {
		t.Fatalf("name became %q behind an error", got)
	}
}
