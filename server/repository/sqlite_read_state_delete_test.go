package repository

import (
	"context"
	"database/sql"
	"fmt"
	"testing"
	"time"
)

// deleteMessage deletes a message the way the message service does: loaded, then deleted.
func deleteMessage(t *testing.T, db *sql.DB, id string) {
	t.Helper()
	repo := NewSQLiteMessageRepo(db)
	message, err := repo.GetByID(context.Background(), id)
	if err != nil {
		t.Fatalf("load %s: %v", id, err)
	}
	if err := repo.Delete(context.Background(), message); err != nil {
		t.Fatalf("delete %s: %v", id, err)
	}
}

func state(t *testing.T, db *sql.DB, userID string) (string, int) {
	t.Helper()
	var mark sql.NullString
	var count int
	if err := db.QueryRow(`SELECT last_read_message_id, unread_count FROM channel_reads WHERE user_id = ? AND channel_id = 'c1'`, userID).Scan(&mark, &count); err != nil {
		t.Fatalf("state of %s: %v", userID, err)
	}
	return mark.String, count
}

// post writes a message into a channel at a second of the same minute; equal seconds tie, rowid orders them.
func post(t *testing.T, db *sql.DB, id, channel, author string, second int) {
	t.Helper()
	if _, err := db.Exec(`INSERT INTO messages (id, channel_id, user_id, content, created_at) VALUES (?, ?, ?, 'x', datetime('2026-01-01 10:00:00', ?))`,
		id, channel, author, fmt.Sprintf("+%d seconds", second)); err != nil {
		t.Fatalf("post %s: %v", id, err)
	}
}

// markRead leaves the reader's mark on the message with everything after it counted, as an app that read up to there and
// then received the rest does.
func markRead(t *testing.T, db *sql.DB, userID, channelID, messageID string) {
	t.Helper()
	if _, err := db.Exec(`
		INSERT INTO channel_reads (user_id, channel_id, last_read_message_id, last_read_at, unread_count)
		SELECT ?1, ?2, p.id, p.created_at,
		       (SELECT COUNT(*) FROM messages m
		        WHERE m.channel_id = ?2 AND m.user_id != ?1 AND (m.created_at, m.rowid) > (p.created_at, p.rowid))
		FROM messages p WHERE p.id = ?3
		ON CONFLICT(user_id, channel_id) DO UPDATE SET last_read_message_id = excluded.last_read_message_id,
		    last_read_at = excluded.last_read_at, unread_count = excluded.unread_count`, userID, channelID, messageID); err != nil {
		t.Fatalf("mark %s for %s: %v", messageID, userID, err)
	}
}

// A deleted message comes off a count exactly when the counter counted it: after the mark in (created_at, rowid) order,
// ties in the second included.
func TestMessageDelete_UncountsInTheOrderOfTheMarks(t *testing.T) {
	tests := []struct {
		name      string
		deleted   string
		wantCount int
	}{
		{"should lower the count for a message after the mark in the same second", "m3", 1},
		{"should keep the count for a message before the mark in the same second", "m1", 2},
		{"should lower the count for a message in a later second", "m4", 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			db, _ := newReadStateDB(t)
			post(t, db, "m1", "c1", "author", 1)
			post(t, db, "m2", "c1", "author", 1)
			post(t, db, "m3", "c1", "author", 1)
			post(t, db, "m4", "c1", "author", 2)
			markRead(t, db, "bystander", "c1", "m2")

			deleteMessage(t, db, tt.deleted)

			if mark, count := state(t, db, "bystander"); mark != "m2" || count != tt.wantCount {
				t.Fatalf("got (%s, %d), want (m2, %d)", mark, count, tt.wantCount)
			}
		})
	}
}

// Deleting the message a reader's mark sits on moves the mark to the message before it, so a later delete still knows
// where the reader is.
func TestMessageDelete_KeepsCountingAfterTheMarkedMessageIsDeleted(t *testing.T) {
	tests := []struct {
		name     string
		marked   string
		wantMark string
	}{
		{"should move the mark to the message before it", "m2", "m1"},
		{"should move the mark to the newest message before it", "m3", "m2"},
		{"should clear the mark of the first message and still count everything after it", "m1", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			db, _ := newReadStateDB(t)
			post(t, db, "m1", "c1", "author", 1)
			post(t, db, "m2", "c1", "author", 1)
			post(t, db, "m3", "c1", "author", 2)
			post(t, db, "m4", "c1", "author", 3)
			markRead(t, db, "bystander", "c1", tt.marked)
			_, before := state(t, db, "bystander")

			deleteMessage(t, db, tt.marked)
			deleteMessage(t, db, "m4")

			if mark, count := state(t, db, "bystander"); mark != tt.wantMark || count != before-1 {
				t.Fatalf("got (%q, %d), want (%q, %d)", mark, count, tt.wantMark, before-1)
			}
		})
	}
}

// A mark left on a message deleted before marks were moved falls back to the mark's time.
func TestMessageDelete_UncountsAgainstALegacyDanglingMark(t *testing.T) {
	db, _ := newReadStateDB(t)
	post(t, db, "m1", "c1", "author", 1)
	post(t, db, "m2", "c1", "author", 5)
	if _, err := db.Exec(`UPDATE channel_reads SET last_read_message_id = 'gone', last_read_at = datetime('2026-01-01 10:00:03'), unread_count = 1
		WHERE user_id = 'bystander'`); err != nil {
		t.Fatalf("seed dangling mark: %v", err)
	}

	deleteMessage(t, db, "m1")
	if _, count := state(t, db, "bystander"); count != 1 {
		t.Fatalf("a message older than the mark lowered the count to %d", count)
	}
	deleteMessage(t, db, "m2")
	if _, count := state(t, db, "bystander"); count != 0 {
		t.Fatalf("a message newer than the mark left the count at %d", count)
	}
}

// A ban that deletes the author's messages takes them off every count and moves marks off them, in every channel.
func TestDeleteAllMessagesByUser_UncountsAndMovesMarks(t *testing.T) {
	db, _ := newReadStateDB(t)
	if _, err := db.Exec(`INSERT INTO channels (id, server_id, name, type) VALUES ('c2', 's1', 'other', 'text')`); err != nil {
		t.Fatalf("channel: %v", err)
	}
	post(t, db, "m0", "c1", "bystander", 0)
	post(t, db, "m1", "c1", "author", 1)
	post(t, db, "m2", "c1", "author", 2)
	post(t, db, "m3", "c1", "norow_blocker", 3)
	post(t, db, "e1", "c2", "author", 1)
	markRead(t, db, "bystander", "c1", "m0")
	markRead(t, db, "norow_bystander", "c1", "m2") // m1 before it goes too: the mark lands on m0
	markRead(t, db, "author", "c1", "m0")          // the author's own messages were never counted for them
	markRead(t, db, "bystander", "c2", "e1")
	if _, err := db.Exec(`UPDATE channel_reads SET unread_count = 4 WHERE user_id = 'bystander' AND channel_id = 'c2'`); err != nil {
		t.Fatalf("seed c2 count: %v", err)
	}

	if _, err := NewSQLiteUserRepo(db).DeleteAllMessagesByUser(context.Background(), "author"); err != nil {
		t.Fatalf("delete all: %v", err)
	}

	if mark, count := state(t, db, "bystander"); mark != "m0" || count != 1 {
		t.Fatalf("bystander: got (%s, %d), want (m0, 1)", mark, count)
	}
	if mark, count := state(t, db, "author"); mark != "m0" || count != 1 {
		t.Fatalf("author: got (%s, %d), want (m0, 1)", mark, count)
	}
	if mark, count := state(t, db, "norow_bystander"); mark != "m0" || count != 1 {
		t.Fatalf("reader marked on a deleted message: got (%s, %d), want (m0, 1)", mark, count)
	}
	var mark sql.NullString
	var count int
	if err := db.QueryRow(`SELECT last_read_message_id, unread_count FROM channel_reads WHERE user_id = 'bystander' AND channel_id = 'c2'`).Scan(&mark, &count); err != nil {
		t.Fatalf("c2 state: %v", err)
	}
	if mark.Valid || count != 4 {
		t.Fatalf("c2: got (%v, %d), want (no mark, 4) — the mark was the only message, nothing after it was counted", mark, count)
	}
}

func TestMessageDelete_BlockTiming(t *testing.T) {
	messageAt := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	tests := []struct {
		name        string
		blockedAt   time.Time
		wantBlocker int
	}{
		{
			// Block came first: the counter never rose for this message, so it must not fall.
			name:        "should leave the blocker's counter alone when the block predates the message",
			blockedAt:   messageAt.Add(-24 * time.Hour),
			wantBlocker: 3,
		},
		{
			name:        "should leave the blocker's counter alone when the block is one nanosecond older",
			blockedAt:   messageAt.Add(-time.Nanosecond),
			wantBlocker: 3,
		},
		{
			// Message time is whole seconds, the block carries sub-second precision and lands inside the same
			// second. Real order is unknowable, so it counts as "before".
			name:        "should leave the blocker's counter alone when the block is inside the message's second",
			blockedAt:   messageAt.Add(700 * time.Millisecond),
			wantBlocker: 3,
		},
		{
			name:        "should decrement the blocker's counter when the block is in the next second",
			blockedAt:   messageAt.Add(time.Second),
			wantBlocker: 2,
		},
		{
			// Message came first and was counted; the block afterwards still owes the decrement.
			name:        "should decrement the blocker's counter when the block came after the message",
			blockedAt:   messageAt.Add(2 * time.Hour),
			wantBlocker: 2,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			db, _ := newReadStateDB(t)
			if _, err := db.Exec(`DELETE FROM friendships WHERE id = 'f1'`); err != nil {
				t.Fatalf("reset block: %v", err)
			}
			block(t, db, "f1", "blocker", "author", tt.blockedAt)
			post(t, db, "m1", "c1", "author", 0)
			if _, err := db.Exec(`UPDATE channel_reads SET unread_count = 3 WHERE user_id IN ('blocker', 'bystander')`); err != nil {
				t.Fatalf("seed counts: %v", err)
			}

			deleteMessage(t, db, "m1")

			if got := unreadOf(t, db, "bystander"); got != 2 {
				t.Fatalf("bystander unread: want 2, got %d", got)
			}
			if got := unreadOf(t, db, "blocker"); got != tt.wantBlocker {
				t.Fatalf("blocker unread: want %d, got %d", tt.wantBlocker, got)
			}
		})
	}
}
