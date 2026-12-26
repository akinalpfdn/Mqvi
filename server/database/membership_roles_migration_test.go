package database

import (
	"io/fs"
	"path/filepath"
	"testing"
)

// Interrupted joins and removals could leave a role without its membership, or a membership without the default role.
func TestMigration124_LeavesEveryMemberWithTheDefaultRoleAndNobodyElseWithOne(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mqvi.db")
	before, err := New(path, migrationsUpTo(t, "117_message_changes_kinds.sql"))
	if err != nil {
		t.Fatalf("migrate to 117: %v", err)
	}
	if _, err := before.Conn.Exec(`
		INSERT INTO users(id,username,password_hash) VALUES('owner','owner','x'),('whole','whole','x'),('bare','bare','x'),('gone','gone','x');
		INSERT INTO servers(id,name,owner_id) VALUES('s1','One','owner'),('s2','Two','owner');
		INSERT INTO roles(id,server_id,name,position,permissions,is_default) VALUES
			('all1','s1','everyone',1,1,1),('mod1','s1','Mod',5,1,0),('all2','s2','everyone',1,1,1);
		INSERT INTO server_members(server_id,user_id) VALUES('s1','whole'),('s1','bare'),('s2','gone');
		INSERT INTO user_roles(user_id,role_id,server_id) VALUES
			('whole','all1','s1'),('whole','mod1','s1'),  -- as it should be
			('gone','mod1','s1'),('gone','all1','s1'),    -- was removed from s1, is still in s2
			('gone','all2','s2');`); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if err := before.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	all, err := fs.Sub(EmbeddedMigrations, "migrations")
	if err != nil {
		t.Fatalf("sub: %v", err)
	}
	after, err := New(path, all)
	if err != nil {
		t.Fatalf("migrate the rest: %v", err)
	}
	defer func() { _ = after.Close() }() // test cleanup; nothing to recover

	var got string
	if err := after.Conn.QueryRow(`SELECT group_concat(line, ' ') FROM (
		SELECT user_id || ':' || role_id || '@' || server_id AS line FROM user_roles ORDER BY line)`).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if want := "bare:all1@s1 gone:all2@s2 whole:all1@s1 whole:mod1@s1"; got != want {
		t.Fatalf("roles are now %q, want %q", got, want)
	}
}
