-- 126: sticker packs, and messages that are a sticker.
--
-- One row per distinct picture, however many people keep it. A row with removed_at was taken down by an admin: its file is
-- gone, its hash stays so that the same bytes cannot come back.
CREATE TABLE IF NOT EXISTS sticker_files (
    id          TEXT PRIMARY KEY NOT NULL,
    sha256      TEXT NOT NULL UNIQUE,
    file_url    TEXT NOT NULL,
    file_size   INTEGER NOT NULL CHECK (file_size > 0),
    mime_type   TEXT NOT NULL,
    width       INTEGER NOT NULL CHECK (width > 0),
    height      INTEGER NOT NULL CHECK (height > 0),
    animated    INTEGER NOT NULL DEFAULT 0,
    uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    removed_at  DATETIME,
    removed_by  TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_sticker_files_uploader ON sticker_files(uploaded_by);

CREATE TABLE IF NOT EXISTS sticker_packs (
    id         TEXT PRIMARY KEY NOT NULL,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    position   INTEGER NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_sticker_packs_user ON sticker_packs(user_id, position);

-- size is what the owner was charged for keeping it; the trigger below gives exactly that back.
CREATE TABLE IF NOT EXISTS sticker_pack_items (
    pack_id    TEXT NOT NULL,
    sticker_id TEXT NOT NULL REFERENCES sticker_files(id),
    user_id    TEXT NOT NULL,
    size       INTEGER NOT NULL,
    position   INTEGER NOT NULL,
    PRIMARY KEY (pack_id, sticker_id),
    FOREIGN KEY (pack_id, user_id) REFERENCES sticker_packs(id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sticker_pack_items_user ON sticker_pack_items(user_id, sticker_id);
CREATE INDEX IF NOT EXISTS idx_sticker_pack_items_sticker ON sticker_pack_items(sticker_id);

CREATE TRIGGER IF NOT EXISTS sticker_pack_item_release AFTER DELETE ON sticker_pack_items
BEGIN
    UPDATE user_storage SET bytes_used = max(0, bytes_used - OLD.size), updated_at = CURRENT_TIMESTAMP
     WHERE user_id = OLD.user_id;
END;

CREATE TABLE IF NOT EXISTS sticker_recents (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sticker_id TEXT NOT NULL REFERENCES sticker_files(id) ON DELETE CASCADE,
    used_at    INTEGER NOT NULL,
    PRIMARY KEY (user_id, sticker_id)
);
CREATE INDEX IF NOT EXISTS idx_sticker_recents_sticker ON sticker_recents(sticker_id);

ALTER TABLE messages ADD COLUMN sticker_id TEXT REFERENCES sticker_files(id);
ALTER TABLE dm_messages ADD COLUMN sticker_id TEXT REFERENCES sticker_files(id);
ALTER TABLE group_dm_messages ADD COLUMN sticker_id TEXT REFERENCES sticker_files(id);
CREATE INDEX IF NOT EXISTS idx_messages_sticker ON messages(sticker_id) WHERE sticker_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dm_messages_sticker ON dm_messages(sticker_id) WHERE sticker_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_group_dm_messages_sticker ON group_dm_messages(sticker_id) WHERE sticker_id IS NOT NULL;
