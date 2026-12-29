package database

import (
	"io/fs"
	"path/filepath"
	"slices"
	"testing"
)

// Packs from before 129 stay as they are, everything in them is saved, and one that was in two packs is charged once.
func TestMigration129_SavesWhatWasInPacks(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mqvi.db")
	before, err := New(path, migrationsUpTo(t, "128_sticker_revisions.sql"))
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO users (id, username, password_hash) VALUES ('u1', 'u1', 'x'), ('u2', 'u2', 'x'), ('u3', 'u3', 'x')`,
		`INSERT INTO sticker_files (id, sha256, file_url, file_size, mime_type, width, height)
		 VALUES ('a', 'a', 'a', 10, 'image/png', 32, 32), ('b', 'b', 'b', 200, 'image/png', 32, 32), ('c', 'c', 'c', 3000, 'image/png', 32, 32)`,
		`INSERT INTO sticker_packs (id, user_id, name, position) VALUES ('p1', 'u1', 'One', 1), ('p2', 'u1', 'Two', 2), ('p3', 'u2', 'Three', 1)`,
		`INSERT INTO sticker_pack_items (pack_id, sticker_id, user_id, size, position)
		 VALUES ('p1', 'a', 'u1', 10, 1), ('p1', 'b', 'u1', 200, 2), ('p2', 'c', 'u1', 3000, 1), ('p2', 'a', 'u1', 10, 2), ('p3', 'a', 'u2', 10, 1)`,
		// Besides the stickers, u1 has a file of 5 bytes, and u3 only that.
		`INSERT INTO user_storage (user_id, bytes_used, quota_bytes, updated_at) VALUES ('u1', 3225, 9999, ''), ('u2', 10, 9999, ''), ('u3', 5, 9999, '')`,
	} {
		if _, err := before.Conn.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	revision := func(db *DB) (n int) {
		t.Helper()
		if err := db.Conn.QueryRow(`SELECT revision FROM sticker_libraries WHERE user_id = 'u1'`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	old := revision(before)
	if err := before.Close(); err != nil {
		t.Fatal(err)
	}

	all, err := fs.Sub(EmbeddedMigrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	after, err := New(path, all)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = after.Close() }() // test cleanup; nothing to recover
	want := func(where, query string, values ...string) {
		t.Helper()
		rows, err := after.Conn.Query(query)
		if err != nil {
			t.Fatalf("%s: %v", where, err)
		}
		defer rows.Close()
		var got []string
		for rows.Next() {
			var v string
			if err := rows.Scan(&v); err != nil {
				t.Fatal(err)
			}
			got = append(got, v)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(got, values) {
			t.Errorf("%s: got %v, want %v", where, got, values)
		}
	}
	want("saved, newest first", `SELECT user_id || sticker_id FROM sticker_saved ORDER BY user_id, revision DESC`, "u1a", "u1b", "u1c", "u2a")
	want("packs", `SELECT pack_id || sticker_id FROM sticker_pack_items ORDER BY pack_id, position`, "p1a", "p1b", "p2c", "p2a", "p3a")
	want("charge", `SELECT bytes_used FROM user_storage ORDER BY user_id`, "3215", "10", "5")
	want("a copy from before gets everything", `SELECT forgotten = revision AND revision > (SELECT max(revision) FROM sticker_saved s WHERE s.user_id = l.user_id) FROM sticker_libraries l`, "1", "1")
	if now := revision(after); now <= old {
		t.Errorf("the revision went from %d to %d", old, now)
	}

	for _, q := range []string{`DELETE FROM sticker_saved WHERE user_id = 'u1' AND sticker_id = 'a'`, `DELETE FROM users WHERE id = 'u2'`} {
		if _, err := after.Conn.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	want("deleted out of every pack", `SELECT pack_id || sticker_id FROM sticker_pack_items ORDER BY pack_id, position`, "p1b", "p2c")
	want("the charge given back", `SELECT bytes_used FROM user_storage WHERE user_id = 'u1'`, "3205")
	want("only the deletion of the one who stays is remembered", `SELECT user_id || sticker_id FROM sticker_unsaved`, "u1a")
	want("references", `SELECT "table" FROM pragma_foreign_key_check`)
}
