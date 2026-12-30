package database

import (
	"io/fs"
	"path/filepath"
	"testing"
)

// The accounts there are must be findable at once, and nobody's setting starts off.
func TestMigration132_IndexesTheAccountsThereAre(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mqvi.db")
	before, err := New(path, migrationsUpTo(t, "131_sticker_restore.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := before.Conn.Exec(`INSERT INTO users (id, username, display_name, password_hash) VALUES
		('u1', 'first', 'Işıl_Çağ', 'x'), ('u2', 'second', NULL, 'x')`); err != nil {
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

	for match, want := range map[string]string{
		`username : "fir" *`: "u1", `display_name : ("isil" * AND "cag" *)`: "u1", `username : "second" *`: "u2",
	} {
		var id string
		var setting bool
		if err := after.Conn.QueryRow(`SELECT u.id, u.can_be_suggested FROM users_fts JOIN users u ON u.rowid = users_fts.rowid
			WHERE users_fts MATCH ?`, match).Scan(&id, &setting); err != nil || id != want || !setting {
			t.Errorf("%s: %q, setting %v, %v; want %s", match, id, setting, err, want)
		}
	}
}
