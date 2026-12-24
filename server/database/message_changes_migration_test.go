package database

import (
	"io/fs"
	"path/filepath"
	"testing"
)

// The logs exist already where the native track's server ran. Rebuilding them must keep every row, and a log emptied
// by the pruner must not hand out positions its clients have passed.
func TestMigration117_KeepsRowsAndNeverReusesAPosition(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mqvi.db")
	before, err := New(path, migrationsUpTo(t, "116_e2ee_off.sql"))
	if err != nil {
		t.Fatalf("migrate to 116: %v", err)
	}
	if _, err := before.Conn.Exec(`
		INSERT INTO users(id,username,password_hash) VALUES('a','a','x'),('b','b','x');
		INSERT INTO servers(id,name,owner_id) VALUES('s','S','a');
		INSERT INTO channels(id,server_id,name,type) VALUES('ch','s','general','text');
		INSERT INTO dm_channels(id,user1_id,user2_id) VALUES('dm','a','b');
		INSERT INTO message_changes(seq,channel_id,message_id,kind,at) VALUES(41,'ch','m1','edit','2026-01-02 03:04:05'),(42,'ch','m2','delete','2026-01-02 03:04:06');
		INSERT INTO dm_message_changes(seq,dm_channel_id,message_id,kind) VALUES(77,'dm','d1','edit');
		DELETE FROM dm_message_changes;`); err != nil {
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

	var rows string
	if err := after.Conn.QueryRow(`SELECT group_concat(seq||channel_id||message_id||kind||strftime('%s', at), ',') FROM message_changes`).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != "41chm1edit1767323045,42chm2delete1767323046" {
		t.Errorf("rows after the rebuild: %s", rows)
	}
	next := func(query string) int64 {
		t.Helper()
		var seq int64
		if err := after.Conn.QueryRow(query).Scan(&seq); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
		return seq
	}
	if seq := next(`INSERT INTO message_changes(channel_id,message_id,kind) VALUES('ch','m3','create') RETURNING seq`); seq != 43 {
		t.Errorf("next channel position %d, want 43", seq)
	}
	if seq := next(`INSERT INTO dm_message_changes(dm_channel_id,message_id,kind) VALUES('dm','d2','pin') RETURNING seq`); seq != 78 {
		t.Errorf("next DM position %d, want 78: the emptied log started over", seq)
	}
	if _, err := after.Conn.Exec(`INSERT INTO message_changes(channel_id,message_id,kind) VALUES('ch','m3','other')`); err == nil {
		t.Error("an unknown kind was accepted")
	}
}
