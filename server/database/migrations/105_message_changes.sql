-- 105: the change logs behind the message change feed (design 009).
--
-- Every edit and delete of a channel or DM message appends a row in the transaction that makes it. Pages carry the
-- newest sequence of their conversation, and a client holding older scrollback asks what changed after it, so an edit
-- or delete missed while offline reaches it. Rows older than 30 days are pruned by the daily cleanup; the highest pruned
-- sequence is kept per log, so a client further behind learns the log cannot tell it everything.
CREATE TABLE IF NOT EXISTS message_changes (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('edit', 'delete')),
    at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_message_changes_channel_seq ON message_changes(channel_id, seq);
CREATE INDEX IF NOT EXISTS idx_message_changes_at ON message_changes(at);

CREATE TABLE IF NOT EXISTS dm_message_changes (
    seq           INTEGER PRIMARY KEY AUTOINCREMENT,
    dm_channel_id TEXT NOT NULL REFERENCES dm_channels(id) ON DELETE CASCADE,
    message_id    TEXT NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('edit', 'delete')),
    at            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_dm_message_changes_channel_seq ON dm_message_changes(dm_channel_id, seq);
CREATE INDEX IF NOT EXISTS idx_dm_message_changes_at ON dm_message_changes(at);

-- The highest sequence each log has pruned.
CREATE TABLE IF NOT EXISTS message_change_pruned (
    log         TEXT PRIMARY KEY,
    through_seq INTEGER NOT NULL DEFAULT 0
);
