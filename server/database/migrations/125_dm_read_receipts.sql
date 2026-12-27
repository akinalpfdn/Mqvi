-- Read receipts in 1:1 DMs — the blue tick.
--
-- On by default, and mutual: a read is shared only while both sides have it on.
ALTER TABLE users ADD COLUMN read_receipts INTEGER NOT NULL DEFAULT 1;

-- How far each participant has read a conversation AND let the other one know. Same shape and order as dm_reads, which
-- stays private to its reader: it also moves for reads that must not be shown (setting off, pending request, block).
-- No baseline: nothing turns blue on the day this ships.
CREATE TABLE IF NOT EXISTS dm_read_receipts (
    user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dm_channel_id        TEXT NOT NULL REFERENCES dm_channels(id) ON DELETE CASCADE,
    last_read_message_id TEXT NOT NULL,
    last_read_at         DATETIME NOT NULL,
    last_read_seq        INTEGER NOT NULL,
    PRIMARY KEY (user_id, dm_channel_id)
);
