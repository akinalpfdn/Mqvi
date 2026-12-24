package services

import (
	"context"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

// noHints drops the bulk-change hints: these tests are about voice.
type noHints struct{}

func (noHints) ConversationsChanged(models.ChangedConversations) {}

// removalHarness has insider in voice on a server wanderer owns, and logs from then on.
func removalHarness(t *testing.T) (*audienceHarness, *dbtest.Fixture, AdminUserService, *captureLogger) {
	t.Helper()
	db := dbtest.New(t)
	for _, id := range []string{"admin", "insider", "wanderer"} {
		db.User(id)
	}
	db.Server(dbtest.ServerSeed{ID: audServer, OwnerID: "wanderer"})
	h := newAudienceHarness(t)
	t.Cleanup(h.svc.Stop)
	h.join("insider", openCh)
	logger := &captureLogger{}
	h.svc.SetAppLogger(logger)
	admin := NewAdminUserService(db.DB, repository.NewSQLiteUserRepo(db.DB), repository.NewSQLiteSessionRepo(db.DB),
		repository.NewSQLiteServerRepo(db.DB), &testutil.MockEventPublisher{}, h.svc, nil,
		NewFileCleanupService(db.DB, nil, nil, nil, nil), noHints{})
	return h, db, admin, logger
}

func TestRemovingAnAccount_LogsWhichAdminEndedItsCall(t *testing.T) {
	for name, remove := range map[string]func(AdminUserService, context.Context) error{
		"ban": func(s AdminUserService, ctx context.Context) error {
			return s.PlatformBanUser(ctx, "admin", "insider", "", false)
		},
		"soft delete": func(s AdminUserService, ctx context.Context) error {
			return s.SoftDeleteUser(ctx, "admin", "insider", "")
		},
		"hard delete": func(s AdminUserService, ctx context.Context) error {
			return s.HardDeleteUser(ctx, "admin", "insider", "")
		},
	} {
		t.Run(name, func(t *testing.T) {
			_, _, admin, logger := removalHarness(t)

			if err := remove(admin, t.Context()); err != nil {
				t.Fatal(err)
			}

			if meta := requireOneLeave(t, logger, models.VoiceLeaveAccountRemoved, "server", openCh); meta["actor_id"] != "admin" {
				t.Fatalf("actor %q, want admin", meta["actor_id"])
			}
		})
	}
}

// An account takes its servers with it: whoever was in voice there stayed listed in a server that no
// longer existed, until their own app left.
func TestRemovingAnAccount_EndsTheCallsOnItsServers(t *testing.T) {
	for name, tc := range map[string]struct {
		remove func(AdminUserService, *dbtest.Fixture, context.Context) error
		actor  string
	}{
		"by an admin": {func(s AdminUserService, _ *dbtest.Fixture, ctx context.Context) error {
			return s.HardDeleteUser(ctx, "admin", "wanderer", "")
		}, "admin"},
		"when its time ran out": {func(s AdminUserService, db *dbtest.Fixture, ctx context.Context) error {
			if _, err := db.DB.Exec(`UPDATE users SET deleted_at = datetime('now', '-31 days') WHERE id = 'wanderer'`); err != nil {
				return err
			}
			return s.ExpireSoftDeletedUser(ctx, "wanderer")
		}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			h, db, admin, logger := removalHarness(t)

			if err := tc.remove(admin, db, t.Context()); err != nil {
				t.Fatal(err)
			}

			if st := h.svc.GetUserVoiceState("insider"); st != nil {
				t.Fatalf("still in voice on a deleted server: %+v", st)
			}
			if meta := requireOneLeave(t, logger, models.VoiceLeaveServerDeleted, "server", openCh); meta["actor_id"] != tc.actor {
				t.Fatalf("actor %q, want %q", meta["actor_id"], tc.actor)
			}
		})
	}
}
