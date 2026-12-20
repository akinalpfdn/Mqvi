-- Deletion clears the body and attachments but preserves the sequence and
-- retry key. Reply references never cross a conversation boundary.
CREATE TABLE group_dm_messages (
    rowid INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
    group_id TEXT NOT NULL REFERENCES group_dms(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL CHECK(seq>0),
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'message' CHECK(kind IN ('message','joined','left','removed')),
    client_nonce TEXT,
    content TEXT NOT NULL DEFAULT '',
    reply_to TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    edited_at DATETIME,
    UNIQUE(group_id,seq),
    UNIQUE(group_id,id),
    UNIQUE(group_id,user_id,client_nonce),
    FOREIGN KEY(group_id,reply_to) REFERENCES group_dm_messages(group_id,id)
);
CREATE INDEX group_dm_author ON group_dm_messages(user_id);
CREATE INDEX group_dm_reply ON group_dm_messages(group_id,reply_to);
CREATE INDEX group_dm_pinned ON group_dm_messages(group_id,seq) WHERE pinned=1;

CREATE TABLE group_dm_reactions (
    message_id TEXT NOT NULL REFERENCES group_dm_messages(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES group_dm_members(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    PRIMARY KEY(message_id,member_id,emoji)
);
CREATE INDEX group_dm_reactor ON group_dm_reactions(member_id);

CREATE TABLE group_dm_attachments (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    message_id TEXT NOT NULL REFERENCES group_dm_messages(id) ON DELETE CASCADE,
    uploader TEXT NOT NULL,
    filename TEXT NOT NULL,
    file_url TEXT NOT NULL UNIQUE,
    file_size INTEGER NOT NULL CHECK(file_size>=0),
    mime_type TEXT NOT NULL
);
CREATE INDEX group_dm_uploader ON group_dm_attachments(uploader);
CREATE INDEX group_dm_files ON group_dm_attachments(message_id);
CREATE TRIGGER group_dm_release AFTER DELETE ON group_dm_attachments
BEGIN
    UPDATE user_storage SET bytes_used=max(0,bytes_used-OLD.file_size),updated_at=CURRENT_TIMESTAMP
      WHERE user_id=OLD.uploader;
END;

CREATE VIRTUAL TABLE group_dm_fts USING fts5(
    content, content='group_dm_messages', content_rowid='rowid', tokenize='trigram'
);
CREATE TRIGGER group_dm_index AFTER INSERT ON group_dm_messages WHEN NEW.content<>''
BEGIN
    INSERT INTO group_dm_fts(rowid,content) VALUES(NEW.rowid,NEW.content);
END;
CREATE TRIGGER group_dm_reindex AFTER UPDATE OF content,deleted ON group_dm_messages
BEGIN
    INSERT INTO group_dm_fts(group_dm_fts,rowid,content)
        SELECT 'delete',OLD.rowid,OLD.content WHERE OLD.content<>'';
    INSERT INTO group_dm_fts(rowid,content) SELECT NEW.rowid,NEW.content WHERE NEW.content<>'';
END;
CREATE TRIGGER group_dm_clear AFTER UPDATE OF deleted ON group_dm_messages WHEN NEW.deleted=1
BEGIN
    DELETE FROM group_dm_reactions WHERE message_id=NEW.id;
    DELETE FROM group_dm_attachments WHERE message_id=NEW.id;
END;
CREATE TRIGGER group_dm_unindex AFTER DELETE ON group_dm_messages
BEGIN
    INSERT INTO group_dm_fts(group_dm_fts,rowid,content)
        SELECT 'delete',OLD.rowid,OLD.content WHERE OLD.content<>'';
END;

-- Floor excludes pre-membership traffic from receipts only, never history.
ALTER TABLE group_dm_members ADD COLUMN start_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE group_dm_members ADD COLUMN read_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE group_dm_members ADD COLUMN delivered_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE group_dm_members ADD COLUMN muted INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER group_dm_joined AFTER INSERT ON group_dm_members
BEGIN
    UPDATE group_dm_members SET start_seq=(
        SELECT coalesce(max(seq),0) FROM group_dm_messages WHERE group_id=NEW.group_id
    ) WHERE id=NEW.id;
END;
CREATE TRIGGER group_dm_left BEFORE DELETE ON group_dm_members
WHEN EXISTS(SELECT 1 FROM group_dm_members WHERE group_id=OLD.group_id AND id<>OLD.id)
BEGIN
    INSERT INTO group_dm_messages(group_id,seq,user_id,kind)
        SELECT OLD.group_id,coalesce(max(seq),0)+1,(SELECT id FROM users WHERE id=OLD.user_id),
            iif(EXISTS(SELECT 1 FROM group_dm_departures WHERE group_id=OLD.group_id AND user_id=OLD.user_id), 'left', 'removed')
        FROM group_dm_messages WHERE group_id=OLD.group_id;
END;

ALTER TABLE reports ADD COLUMN group_dm_message_id TEXT;
ALTER TABLE push_tokens ADD COLUMN group_dms INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX group_dm_pending_report ON reports(reporter_id,group_dm_message_id)
    WHERE status='pending' AND group_dm_message_id IS NOT NULL;
