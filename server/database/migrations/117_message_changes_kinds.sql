-- 117: new messages, reactions and pins join edits and deletes in the change logs of 105.
--
-- SQLite cannot widen a CHECK in place, so both logs are rebuilt. Their AUTOINCREMENT counters move along: a log whose
-- rows were all pruned would start again at 1, below the positions clients already hold.
CREATE TABLE message_changes_wide (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('create', 'edit', 'delete', 'reaction', 'pin')),
    at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO message_changes_wide (seq, channel_id, message_id, kind, at)
    SELECT seq, channel_id, message_id, kind, at FROM message_changes ORDER BY seq;
DELETE FROM sqlite_sequence WHERE name = 'message_changes_wide';
INSERT INTO sqlite_sequence (name, seq)
    SELECT 'message_changes_wide', seq FROM sqlite_sequence WHERE name = 'message_changes';
DROP TABLE message_changes;
ALTER TABLE message_changes_wide RENAME TO message_changes;
CREATE INDEX idx_message_changes_channel_seq ON message_changes(channel_id, seq);
CREATE INDEX idx_message_changes_at ON message_changes(at);

CREATE TABLE dm_message_changes_wide (
    seq           INTEGER PRIMARY KEY AUTOINCREMENT,
    dm_channel_id TEXT NOT NULL REFERENCES dm_channels(id) ON DELETE CASCADE,
    message_id    TEXT NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('create', 'edit', 'delete', 'reaction', 'pin')),
    at            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO dm_message_changes_wide (seq, dm_channel_id, message_id, kind, at)
    SELECT seq, dm_channel_id, message_id, kind, at FROM dm_message_changes ORDER BY seq;
DELETE FROM sqlite_sequence WHERE name = 'dm_message_changes_wide';
INSERT INTO sqlite_sequence (name, seq)
    SELECT 'dm_message_changes_wide', seq FROM sqlite_sequence WHERE name = 'dm_message_changes';
DROP TABLE dm_message_changes;
ALTER TABLE dm_message_changes_wide RENAME TO dm_message_changes;
CREATE INDEX idx_dm_message_changes_channel_seq ON dm_message_changes(dm_channel_id, seq);
CREATE INDEX idx_dm_message_changes_at ON dm_message_changes(at);
