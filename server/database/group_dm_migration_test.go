package database

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
)

func TestGroupDMUpgradeKeepsPrivateHistory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mqvi.db")
	before, err := New(path, migrationsUpTo(t, "107_video_permission.sql"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = before.Conn.Exec(`
        INSERT INTO users(id,username,password_hash) VALUES('a','a','x'),('b','b','x');
        INSERT INTO dm_channels(id,user1_id,user2_id) VALUES('pair','a','b');
        INSERT INTO dm_messages(id,dm_channel_id,user_id,content) VALUES('msg','pair','a','private');
        INSERT INTO dm_attachments(id,dm_message_id,filename,file_url) VALUES('file','msg','image','url');
        INSERT INTO dm_reads(user_id,dm_channel_id,last_read_message_id,last_read_at) VALUES('b','pair','msg',CURRENT_TIMESTAMP);
        INSERT INTO dm_deliveries(user_id,dm_channel_id,last_delivered_message_id,last_delivered_at,last_delivered_seq)
          VALUES('b','pair','msg',CURRENT_TIMESTAMP,7);`)
	if err != nil {
		t.Fatal(err)
	}
	if err := before.Close(); err != nil {
		t.Fatal(err)
	}
	after, err := New(path, migrationsUpTo(t, "108_group_dms.sql"))
	if err != nil {
		t.Fatal(err)
	}
	defer after.Close()
	var count int
	err = after.Conn.QueryRow(`SELECT count(*) FROM dm_channels d
        JOIN dm_messages m ON d.id=m.dm_channel_id
        JOIN dm_attachments a ON a.dm_message_id=m.id
        JOIN dm_reads r ON r.dm_channel_id=d.id AND r.last_read_message_id=m.id
        JOIN dm_deliveries v ON v.dm_channel_id=d.id AND v.last_delivered_message_id=m.id
        WHERE d.user1_id='a' AND d.user2_id='b' AND m.content='private' AND a.file_url='url'
          AND r.user_id='b' AND v.user_id='b' AND v.last_delivered_seq=7
          AND NOT EXISTS (SELECT 1 FROM group_dms) AND NOT EXISTS (SELECT 1 FROM group_dm_members)`).Scan(&count)
	if err != nil || count != 1 {
		t.Fatalf("private history after upgrade: count=%d err=%v", count, err)
	}
	if err := after.Conn.QueryRow(`PRAGMA foreign_key_check`).Scan(); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("foreign key check: %v", err)
	}
}

func TestGroupCallUpgradeRequiresExplicitSupport(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mqvi.db")
	before, err := New(path, migrationsUpTo(t, "110_group_dm_messages.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := before.Conn.Exec(`INSERT INTO users(id,username,password_hash) VALUES('a','a','x');
 INSERT INTO push_tokens(user_id,token,platform,group_dms) VALUES('a','old','ios',1)`); err != nil {
		t.Fatal(err)
	}
	if err := before.Close(); err != nil {
		t.Fatal(err)
	}
	after, err := New(path, migrationsUpTo(t, "111_group_call_push.sql"))
	if err != nil {
		t.Fatal(err)
	}
	defer after.Close()
	var messages, calls bool
	if err := after.Conn.QueryRow(`SELECT group_dms,group_calls FROM push_tokens WHERE token='old'`).Scan(&messages, &calls); err != nil || !messages || calls {
		t.Fatalf("upgrade: %v %v %v", messages, calls, err)
	}
}
