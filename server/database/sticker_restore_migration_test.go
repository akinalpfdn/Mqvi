package database

import (
	"io/fs"
	"path/filepath"
	"testing"
)

// What was removed before 131 stays removed; a block lifted by then has no picture to put back.
func TestMigration131_KeepsWhatWasRemoved(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mqvi.db")
	before, err := New(path, migrationsUpTo(t, "130_sticker_reports.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := before.Conn.Exec(`
		INSERT INTO sticker_files (id, sha256, file_url, file_size, mime_type, width, height, removed_at, lifted_at)
		VALUES ('used', 'a', 'a', 1, 'image/png', 32, 32, NULL, NULL),
		       ('removed', 'b', 'b', 1, 'image/png', 32, 32, '2026-12-30', NULL),
		       ('lifted', 'lifted:lifted', 'c', 1, 'image/png', 32, 32, '2026-12-30', '2026-12-31')`); err != nil {
		t.Fatal(err)
	}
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
	for id, want := range map[string]string{"used": "00", "removed": "10", "lifted": "11"} {
		var got string
		if err := after.Conn.QueryRow(`SELECT (removed_at IS NOT NULL) || (purged_at IS NOT NULL) FROM sticker_files WHERE id = ?`, id).Scan(&got); err != nil || got != want {
			t.Errorf("%s: removed and purged %s, want %s, %v", id, got, want, err)
		}
	}
}
