package repository

import (
	"context"
	"database/sql"
	"fmt"
	"math/rand"
	"strings"
	"testing"
	"time"

	"github.com/akinalp/mqvi/database"
)

func mustExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
}

// readMarks is every reader's mark and count, one line each.
func readMarks(t *testing.T, db *sql.DB) string {
	t.Helper()
	rows, err := db.Query(`SELECT user_id, channel_id, COALESCE(last_read_message_id, '-'), unread_count FROM channel_reads ORDER BY 1, 2`)
	if err != nil {
		t.Fatalf("read marks: %v", err)
	}
	defer rows.Close()
	var all strings.Builder
	for rows.Next() {
		var user, channel, mark string
		var count int
		if err := rows.Scan(&user, &channel, &mark, &count); err != nil {
			t.Fatalf("scan mark: %v", err)
		}
		fmt.Fprintf(&all, "%s %s %s %d\n", user, channel, mark, count)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read marks: %v", err)
	}
	return all.String()
}

// seedRandomReads fills three channels with messages that often share a second, and leaves each reader with a mark on a
// message, on a deleted one or none, some of them having blocked the author at some point.
func seedRandomReads(t *testing.T, db *sql.DB, seed int64) (authored []string) {
	t.Helper()
	random := rand.New(rand.NewSource(seed))
	mustExec(t, db, `DELETE FROM channel_reads`)
	mustExec(t, db, `DELETE FROM friendships`)
	mustExec(t, db, `INSERT INTO channels (id, server_id, name, type) VALUES ('c2', 's1', 'two', 'text'), ('c3', 's1', 'three', 'text')`)
	channels := []string{"c1", "c2", "c3"}
	posted := map[string][]string{}
	second := 0
	for n := range 60 {
		id, channel, author := fmt.Sprintf("m%d", n), channels[random.Intn(3)], "author"
		if random.Intn(5) < 2 {
			author = "norow_bystander"
		} else {
			authored = append(authored, id)
		}
		second += random.Intn(2)
		post(t, db, id, channel, author, second)
		posted[channel] = append(posted[channel], id)
	}
	base := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	readers := []string{"author"}
	for n := range 25 {
		reader := fmt.Sprintf("reader%d", n)
		mustExec(t, db, `INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')`, reader, reader)
		readers = append(readers, reader)
		if random.Intn(3) == 0 {
			block(t, db, "b"+reader, reader, "author", base.Add(time.Duration(random.Intn(2*second*1000))*time.Millisecond/2))
		}
	}
	for _, reader := range readers {
		for _, channel := range channels {
			var mark any
			switch ids := posted[channel]; random.Intn(6) {
			case 0:
			case 1:
				mark = "gone"
			default:
				mark = ids[random.Intn(len(ids))]
			}
			mustExec(t, db, `INSERT INTO channel_reads (user_id, channel_id, last_read_message_id, last_read_at, unread_count)
				VALUES (?, ?, ?, datetime('2026-01-01 10:00:00', ?), ?)`,
				reader, channel, mark, fmt.Sprintf("+%d seconds", random.Intn(second+1)), random.Intn(40))
		}
	}
	return authored
}

// Deleting an author's messages at once has to leave every reader where deleting them one by one does.
func TestDeleteAllMessagesByUser_ShouldLeaveReadersWhereSingleDeletesDo(t *testing.T) {
	for seed := int64(1); seed <= 12; seed++ {
		t.Run(fmt.Sprintf("seed %d", seed), func(t *testing.T) {
			t.Parallel()
			atOnce, _ := newReadStateDB(t)
			oneByOne, _ := newReadStateDB(t)
			seedRandomReads(t, atOnce, seed)
			before := readMarks(t, atOnce)

			if _, err := NewSQLiteUserRepo(atOnce).DeleteAllMessagesByUser(context.Background(), "author"); err != nil {
				t.Fatalf("delete all: %v", err)
			}
			for _, id := range seedRandomReads(t, oneByOne, seed) {
				deleteMessage(t, oneByOne, id)
			}

			got, want := readMarks(t, atOnce), readMarks(t, oneByOne)
			if got != want {
				t.Fatalf("at once:\n%s\none by one:\n%s", got, want)
			}
			if got == before {
				t.Fatal("nothing changed: the data proves nothing")
			}
		})
	}
}

// purge deletes 5000 messages of the author, half of the readers' marks standing on them, and answers how long it took.
func purge(t *testing.T, readers int) time.Duration {
	t.Helper()
	db, _ := newReadStateDB(t)
	const upTo = `WITH RECURSIVE k(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM k WHERE i + 1 < ?1) `
	mustExec(t, db, upTo+`INSERT INTO users (id, username, password_hash) SELECT 'r'||i, 'r'||i, 'x' FROM k`, readers)
	mustExec(t, db, upTo+`INSERT INTO channels (id, server_id, name, type) SELECT 'k'||i, 's1', 'k'||i, 'text' FROM k`, 10)
	mustExec(t, db, upTo+`INSERT INTO messages (id, channel_id, user_id, content, created_at)
		SELECT 's'||i, 'k'||(i % 10), 'author', 'x', datetime('2026-01-01', '+'||i||' seconds') FROM k`, 5000)
	mustExec(t, db, upTo+`INSERT INTO channel_reads (user_id, channel_id, last_read_message_id, unread_count)
		SELECT r.id, c.id, CASE WHEN k.i % 2 = 0 THEN 's'||(k.i * 10 + substr(c.id, 2)) END, 9999
		FROM k JOIN users r ON r.id = 'r'||k.i JOIN channels c ON c.id LIKE 'k%'`, readers)

	started := time.Now()
	if _, err := NewSQLiteUserRepo(db).DeleteAllMessagesByUser(context.Background(), "author"); err != nil {
		t.Fatalf("delete all: %v", err)
	}
	took := time.Since(started)
	var wrong int
	if err := db.QueryRow(`SELECT COUNT(*) FROM channel_reads WHERE user_id LIKE 'r%' AND last_read_message_id IS NOT NULL`).Scan(&wrong); err != nil || wrong != 0 {
		t.Fatalf("%d marks stand on deleted messages (%v)", wrong, err)
	}
	return took
}

// The write lock is held meanwhile, and nobody else can send a message or sign in. Two sizes are compared, because the
// time itself depends on the machine and on -race.
func TestDeleteAllMessagesByUser_ShouldNotCostReadersTimesMessages(t *testing.T) {
	few, many := purge(t, 20), purge(t, 500)
	t.Logf("20 readers: %v, 500 readers: %v", few, many)
	if many > 8*few {
		t.Fatalf("25 times the readers took %.1f times as long (%v, %v)", float64(many)/float64(few), few, many)
	}
}

// explainingDB notes how SQLite runs each write before running it.
type explainingDB struct {
	database.TxQuerier
	plans []string
}

func (e *explainingDB) ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error) {
	rows, err := e.QueryContext(ctx, `EXPLAIN QUERY PLAN `+query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			return nil, err
		}
		e.plans = append(e.plans, detail)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return e.TxQuerier.ExecContext(ctx, query, args...)
}

// Every message deleted asks this, and the table has a row for each user and channel.
func TestPrepareMessageDelete_ShouldReadOnlyTheChannelsReaders(t *testing.T) {
	db, _ := newReadStateDB(t)
	post(t, db, "m1", "c1", "author", 1)
	explained := &explainingDB{TxQuerier: db}

	if err := NewSQLiteReadStateRepo(explained).PrepareMessageDelete(context.Background(), "m1"); err != nil {
		t.Fatalf("prepare: %v", err)
	}

	plan := strings.Join(explained.plans, "\n")
	if strings.Contains(plan, "SCAN cr") || strings.Count(plan, "SEARCH cr USING INDEX idx_channel_reads_channel") != 2 {
		t.Fatalf("both writes should find the readers by channel, plan:\n%s", plan)
	}
}

// The list of doomed messages is a table of the connection: one left behind would fail the next ban on it.
func TestDeleteAllMessagesByUser_ShouldWorkAgainOnTheSameConnection(t *testing.T) {
	tests := []struct {
		name  string
		first func(t *testing.T, db *sql.DB)
	}{
		{"after a ban that was rolled back", func(t *testing.T, db *sql.DB) {
			tx, err := db.Begin()
			if err != nil {
				t.Fatalf("begin: %v", err)
			}
			if _, err := NewSQLiteUserRepo(tx).DeleteAllMessagesByUser(context.Background(), "author"); err != nil {
				t.Fatalf("first delete: %v", err)
			}
			if err := tx.Rollback(); err != nil {
				t.Fatalf("roll back: %v", err)
			}
		}},
		{"after a user without messages", func(t *testing.T, db *sql.DB) {
			if _, err := NewSQLiteUserRepo(db).DeleteAllMessagesByUser(context.Background(), "blocker"); err != nil {
				t.Fatalf("first delete: %v", err)
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			db, _ := newReadStateDB(t)
			db.SetMaxOpenConns(1)
			post(t, db, "m1", "c1", "bystander", 1)
			post(t, db, "m2", "c1", "author", 2)
			markRead(t, db, "bystander", "c1", "m1")

			tt.first(t, db)
			if mark, count := state(t, db, "bystander"); mark != "m1" || count != 1 {
				t.Fatalf("before: got (%s, %d), want (m1, 1)", mark, count)
			}
			if _, err := NewSQLiteUserRepo(db).DeleteAllMessagesByUser(context.Background(), "author"); err != nil {
				t.Fatalf("second delete: %v", err)
			}

			if mark, count := state(t, db, "bystander"); mark != "m1" || count != 0 {
				t.Fatalf("after: got (%s, %d), want (m1, 0)", mark, count)
			}
		})
	}
}

func TestMessageDelete_ShouldLowerTheCountOfAReaderWhoBlockedSomeoneElse(t *testing.T) {
	db, _ := newReadStateDB(t)
	block(t, db, "other", "bystander", "norow_blocker", time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC))
	post(t, db, "m1", "c1", "norow_bystander", 1)
	post(t, db, "m2", "c1", "author", 2)
	markRead(t, db, "bystander", "c1", "m1")

	deleteMessage(t, db, "m2")

	if _, count := state(t, db, "bystander"); count != 0 {
		t.Fatalf("got %d, want 0", count)
	}
}

// Hidden messages before the mark must not turn into unread ones.
func TestDeleteAllMessagesByUser_ShouldNotRaiseTheCountOfAReaderWhoBlockedTheAuthor(t *testing.T) {
	db, _ := newReadStateDB(t)
	post(t, db, "m1", "c1", "author", 1)
	block(t, db, "b1", "bystander", "author", time.Date(2026, 1, 1, 10, 0, 2, 0, time.UTC))
	post(t, db, "m3", "c1", "author", 3)
	post(t, db, "m4", "c1", "author", 4)
	post(t, db, "m5", "c1", "norow_bystander", 5)
	markRead(t, db, "bystander", "c1", "m4")
	_, before := state(t, db, "bystander")
	if before != 1 {
		t.Fatalf("before: got %d, want 1", before)
	}

	if _, err := NewSQLiteUserRepo(db).DeleteAllMessagesByUser(context.Background(), "author"); err != nil {
		t.Fatalf("delete all: %v", err)
	}

	if _, count := state(t, db, "bystander"); count != before {
		t.Fatalf("got %d, want %d", count, before)
	}
}
