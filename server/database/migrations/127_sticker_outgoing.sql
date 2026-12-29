-- 127: pictures sent as a sticker without being kept in a pack, as a phone's keyboard hands them over.
--
-- A row lets its user send the sticker. It is charged like a kept one while it is there: the newest few stay, and the
-- nightly sweep takes the old ones.
CREATE TABLE IF NOT EXISTS sticker_outgoing (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sticker_id TEXT NOT NULL REFERENCES sticker_files(id),
    size       INTEGER NOT NULL,
    added_at   INTEGER NOT NULL,
    PRIMARY KEY (user_id, sticker_id)
);
CREATE INDEX IF NOT EXISTS idx_sticker_outgoing_sticker ON sticker_outgoing(sticker_id);

CREATE TRIGGER IF NOT EXISTS sticker_outgoing_release AFTER DELETE ON sticker_outgoing
BEGIN
    UPDATE user_storage SET bytes_used = max(0, bytes_used - OLD.size), updated_at = CURRENT_TIMESTAMP
     WHERE user_id = OLD.user_id;
END;
