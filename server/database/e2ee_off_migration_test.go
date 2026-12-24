package database

import (
	"io/fs"
	"path/filepath"
	"testing"
)

// A conversation left with encryption on would refuse plaintext, and no client can turn out
// ciphertext for it any more: nobody could write there.
func TestMigration116_SwitchesEncryptionOffEverywhere(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mqvi.db")
	before, err := New(path, migrationsUpTo(t, "111_group_call_push.sql"))
	if err != nil {
		t.Fatalf("migrate to 111: %v", err)
	}
	if _, err := before.Conn.Exec(`
		INSERT INTO users(id,username,password_hash) VALUES('a','a','x'),('b','b','x'),('c','c','x');
		INSERT INTO servers(id,name,owner_id,e2ee_enabled) VALUES('on','On','a',1),('off','Off','a',0);
		INSERT INTO channels(id,server_id,name,type) VALUES('ch','on','general','text');
		INSERT INTO messages(id,channel_id,user_id,encryption_version,ciphertext) VALUES('m','ch','a',1,'CIPHER');
		INSERT INTO dm_channels(id,user1_id,user2_id,e2ee_enabled) VALUES('dm-on','a','b',1),('dm-off','a','c',0);
		INSERT INTO dm_messages(id,dm_channel_id,user_id,encryption_version,ciphertext) VALUES('d','dm-on','a',1,'CIPHER');`); err != nil {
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

	count := func(query string) int {
		t.Helper()
		var n int
		if err := after.Conn.QueryRow(query).Scan(&n); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
		return n
	}
	if n := count(`SELECT count(*) FROM servers WHERE e2ee_enabled <> 0`); n != 0 {
		t.Errorf("%d servers still have encryption on", n)
	}
	if n := count(`SELECT count(*) FROM dm_channels WHERE e2ee_enabled <> 0`); n != 0 {
		t.Errorf("%d DMs still have encryption on", n)
	}
	// Devices that still hold keys read these.
	if n := count(`SELECT (SELECT count(*) FROM messages WHERE encryption_version = 1 AND ciphertext = 'CIPHER')
		+ (SELECT count(*) FROM dm_messages WHERE encryption_version = 1 AND ciphertext = 'CIPHER')`); n != 2 {
		t.Errorf("%d old encrypted messages left untouched, want 2", n)
	}
}
