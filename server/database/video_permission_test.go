package database

import (
	"path/filepath"
	"testing"

	"github.com/akinalp/mqvi/models"
)

func TestVideoPermissionMigration(t *testing.T) {
	db, err := New(filepath.Join(t.TempDir(), "mqvi.db"), migrationsUpTo(t, "106_voice_chat.sql"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Conn.Exec(`
	INSERT INTO users (id, username, password_hash) VALUES ('me','me','x');
	INSERT INTO servers (id, name, owner_id) VALUES ('s','Test','me');
	INSERT INTO roles (id, server_id, name, permissions, is_default, is_owner) VALUES
	('d','s','Default',64,1,0), ('o','s','Owner',512,0,1), ('r','s','Role',128,0,0);`)
	if err != nil {
		t.Fatal(err)
	}
	sql, err := EmbeddedMigrations.ReadFile("migrations/107_video_permission.sql")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := db.Conn.Exec(string(sql)); err != nil {
			t.Fatal(err)
		}
		for id, want := range map[string]models.Permission{"d": 64 | models.PermVideo, "o": 512 | models.PermVideo, "r": 128} {
			var got models.Permission
			if err := db.Conn.QueryRow("SELECT permissions FROM roles WHERE id=?", id).Scan(&got); err != nil || got != want {
				t.Fatalf("role %s: %d, want %d: %v", id, got, want, err)
			}
		}
	}
}
