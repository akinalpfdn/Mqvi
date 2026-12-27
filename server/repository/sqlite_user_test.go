package repository

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

// Real migrations rather than a hand-written subset: these tests touch sessions and reset tokens,
// whose cascade behaviour only means anything against the schema that actually ships.
func newUserRepoTestDB(t *testing.T) *sql.DB {
	t.Helper()
	return dbtest.New(t).DB
}

func TestSQLiteUserRepo_UpdatePasswordConflictDoesNotRotate(t *testing.T) {
	ctx := context.Background()
	db := newUserRepoTestDB(t)
	repo := NewSQLiteUserRepo(db)
	if _, err := db.ExecContext(ctx, `INSERT INTO users (id, username, password_hash, token_version) VALUES ('u1', 'u1', 'old-hash', 0)`); err != nil {
		t.Fatalf("insert user: %v", err)
	}

	_, err := repo.UpdatePassword(ctx, "u1", "stale-hash", "new-hash")
	if !errors.Is(err, pkg.ErrConflict) {
		t.Fatalf("got %v want ErrConflict", err)
	}

	var passwordHash string
	var tokenVersion int
	if err := db.QueryRowContext(ctx, `SELECT password_hash, token_version FROM users WHERE id = 'u1'`).Scan(&passwordHash, &tokenVersion); err != nil {
		t.Fatalf("select user: %v", err)
	}
	if passwordHash != "old-hash" || tokenVersion != 0 {
		t.Fatalf("got password_hash=%q token_version=%d", passwordHash, tokenVersion)
	}
}

func TestSQLiteUserRepo_ResetPasswordWithTokenClearsSiblingTokensAndSessions(t *testing.T) {
	ctx := context.Background()
	db := newUserRepoTestDB(t)
	repo := NewSQLiteUserRepo(db)
	expiresAt := time.Now().Add(time.Hour)
	if _, err := db.ExecContext(ctx, `INSERT INTO users (id, username, password_hash, token_version) VALUES ('u1', 'u1', 'old-hash', 0)`); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('s1', 'u1', 'h-s1', ?)`, expiresAt); err != nil {
		t.Fatalf("insert session: %v", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at) VALUES ('rt1', 'u1', 'h1', ?), ('rt2', 'u1', 'h2', ?)`, expiresAt, expiresAt); err != nil {
		t.Fatalf("insert reset tokens: %v", err)
	}

	newTV, err := repo.ResetPasswordWithToken(ctx, "u1", "rt1", "new-hash")
	if err != nil {
		t.Fatalf("ResetPasswordWithToken: %v", err)
	}
	if newTV != 1 {
		t.Fatalf("newTV got %d want 1", newTV)
	}

	var passwordHash string
	var tokenVersion int
	if err := db.QueryRowContext(ctx, `SELECT password_hash, token_version FROM users WHERE id = 'u1'`).Scan(&passwordHash, &tokenVersion); err != nil {
		t.Fatalf("select user: %v", err)
	}
	if passwordHash != "new-hash" || tokenVersion != 1 {
		t.Fatalf("got password_hash=%q token_version=%d", passwordHash, tokenVersion)
	}

	var resetCount int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM password_reset_tokens WHERE user_id = 'u1'`).Scan(&resetCount); err != nil {
		t.Fatalf("count reset tokens: %v", err)
	}
	if resetCount != 0 {
		t.Fatalf("reset token count got %d want 0", resetCount)
	}

	var sessionCount int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sessions WHERE user_id = 'u1'`).Scan(&sessionCount); err != nil {
		t.Fatalf("count sessions: %v", err)
	}
	if sessionCount != 0 {
		t.Fatalf("session count got %d want 0", sessionCount)
	}
}

// The tombstone keeps the user row, so push_tokens' ON DELETE CASCADE never fires; without the
// explicit delete a deleted account's phone keeps its registration.
func TestSQLiteUserRepo_HardDeleteShouldRemoveThePushTokens(t *testing.T) {
	ctx := context.Background()
	db := newUserRepoTestDB(t)
	repo := NewSQLiteUserRepo(db)
	if _, err := db.ExecContext(ctx, `INSERT INTO users (id, username, password_hash) VALUES ('u1', 'u1', 'x')`); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO push_tokens (user_id, token, platform) VALUES ('u1', 'fcm-1', 'android')`); err != nil {
		t.Fatalf("insert push token: %v", err)
	}

	if _, err := repo.HardDeleteUser(ctx, "u1", false); err != nil {
		t.Fatalf("hard delete: %v", err)
	}

	var left int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM push_tokens WHERE user_id = 'u1'`).Scan(&left); err != nil {
		t.Fatalf("count: %v", err)
	}
	if left != 0 {
		t.Fatal("push token survived the account's hard delete")
	}
}

// The tombstone keeps the row, so the shared read positions have to go by hand and the setting returns to its default.
func TestSQLiteUserRepo_HardDeleteShouldRemoveTheReadReceipts(t *testing.T) {
	ctx := context.Background()
	f := dbtest.New(t)
	gone, other := f.User(""), f.User("")
	channel := f.DMChannel("", gone, other)
	message := f.DMMessage(dbtest.DMMessageSeed{DMChannelID: channel, UserID: other, Content: dbtest.Ptr("x")})
	for _, reader := range []string{gone, other} {
		if _, err := f.DB.Exec(`INSERT INTO dm_read_receipts SELECT ?, dm_channel_id, id, created_at, rowid FROM dm_messages WHERE id = ?`, reader, message); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.DB.Exec(`UPDATE users SET read_receipts = 0 WHERE id = ?`, gone); err != nil {
		t.Fatal(err)
	}

	if _, err := NewSQLiteUserRepo(f.DB).HardDeleteUser(ctx, gone, false); err != nil {
		t.Fatalf("hard delete: %v", err)
	}

	var left string
	var setting bool
	if err := f.DB.QueryRow(`SELECT group_concat(user_id), (SELECT read_receipts FROM users WHERE id = ?) FROM dm_read_receipts`, gone).Scan(&left, &setting); err != nil {
		t.Fatal(err)
	}
	if left != other || !setting {
		t.Fatalf("receipts left for %q, setting %v; want only %q and the default", left, setting, other)
	}
}
