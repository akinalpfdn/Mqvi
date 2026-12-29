-- 129: every sticker a user keeps is a row of its own, and a pack is only a group of them.
--
-- Newest first is by revision: the number of the change that saved it. Charged here, once however many packs it is in.
CREATE TABLE IF NOT EXISTS sticker_saved (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sticker_id TEXT NOT NULL REFERENCES sticker_files(id),
    size       INTEGER NOT NULL,
    revision   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, sticker_id)
);
CREATE INDEX IF NOT EXISTS idx_sticker_saved_sticker ON sticker_saved(sticker_id);
CREATE INDEX IF NOT EXISTS idx_sticker_saved_revision ON sticker_saved(user_id, revision);

-- What went, so that a client is told of it without getting everything again. The newest thousand stay.
CREATE TABLE IF NOT EXISTS sticker_unsaved (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sticker_id TEXT NOT NULL,
    revision   INTEGER NOT NULL,
    PRIMARY KEY (user_id, sticker_id)
);
CREATE INDEX IF NOT EXISTS idx_sticker_unsaved_revision ON sticker_unsaved(user_id, revision);

-- What went up to this revision may no longer be listed: a copy older than it needs everything.
ALTER TABLE sticker_libraries ADD COLUMN forgotten INTEGER NOT NULL DEFAULT 0;

-- The first sticker of the first pack becomes the newest.
INSERT INTO sticker_saved (user_id, sticker_id, size, revision)
SELECT k.user_id, k.sticker_id, k.size, l.revision + row_number() OVER (PARTITION BY k.user_id ORDER BY k.pack DESC, k.place DESC, k.sticker_id)
FROM (SELECT i.user_id, i.sticker_id, i.size, p.position AS pack, i.position AS place,
             row_number() OVER (PARTITION BY i.user_id, i.sticker_id ORDER BY p.position, i.position) AS nth
      FROM sticker_pack_items i JOIN sticker_packs p ON p.id = i.pack_id) k
JOIN sticker_libraries l ON l.user_id = k.user_id
WHERE k.nth = 1;

-- One in two packs was charged twice.
UPDATE user_storage SET bytes_used = max(0, bytes_used
        - (SELECT sum(size) FROM sticker_pack_items i WHERE i.user_id = user_storage.user_id)
        + (SELECT sum(size) FROM sticker_saved s WHERE s.user_id = user_storage.user_id))
 WHERE user_id IN (SELECT user_id FROM sticker_pack_items);

UPDATE sticker_libraries SET revision = revision + 1 + (SELECT count(*) FROM sticker_saved s WHERE s.user_id = sticker_libraries.user_id);
UPDATE sticker_libraries SET forgotten = revision;

CREATE TABLE sticker_pack_items_new (
    pack_id    TEXT NOT NULL,
    sticker_id TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    position   INTEGER NOT NULL,
    PRIMARY KEY (pack_id, sticker_id),
    FOREIGN KEY (pack_id, user_id) REFERENCES sticker_packs(id, user_id) ON DELETE CASCADE,
    FOREIGN KEY (user_id, sticker_id) REFERENCES sticker_saved(user_id, sticker_id) ON DELETE CASCADE
);
INSERT INTO sticker_pack_items_new (pack_id, sticker_id, user_id, position)
SELECT pack_id, sticker_id, user_id, position FROM sticker_pack_items;
-- Its triggers go with it: they are made anew below.
DROP TABLE sticker_pack_items;
ALTER TABLE sticker_pack_items_new RENAME TO sticker_pack_items;
CREATE INDEX IF NOT EXISTS idx_sticker_pack_items_user ON sticker_pack_items(user_id, sticker_id);

CREATE TRIGGER IF NOT EXISTS sticker_saved_added AFTER INSERT ON sticker_saved
BEGIN
    INSERT INTO sticker_libraries (user_id, revision) VALUES (NEW.user_id, 1)
        ON CONFLICT(user_id) DO UPDATE SET revision = revision + 1;
    UPDATE sticker_saved SET revision = (SELECT revision FROM sticker_libraries WHERE user_id = NEW.user_id)
     WHERE user_id = NEW.user_id AND sticker_id = NEW.sticker_id;
    DELETE FROM sticker_unsaved WHERE user_id = NEW.user_id AND sticker_id = NEW.sticker_id;
END;

CREATE TRIGGER IF NOT EXISTS sticker_saved_removed AFTER DELETE ON sticker_saved
BEGIN
    UPDATE user_storage SET bytes_used = max(0, bytes_used - OLD.size), updated_at = CURRENT_TIMESTAMP
     WHERE user_id = OLD.user_id;
    UPDATE sticker_libraries SET revision = revision + 1 WHERE user_id = OLD.user_id;
    -- Nothing to remember for a user who is going as well.
    INSERT INTO sticker_unsaved (user_id, sticker_id, revision)
        SELECT l.user_id, OLD.sticker_id, l.revision FROM sticker_libraries l JOIN users u ON u.id = l.user_id WHERE l.user_id = OLD.user_id
        ON CONFLICT(user_id, sticker_id) DO UPDATE SET revision = excluded.revision;
    UPDATE sticker_libraries SET forgotten = max(forgotten, coalesce(
        (SELECT revision FROM sticker_unsaved WHERE user_id = OLD.user_id ORDER BY revision DESC LIMIT 1 OFFSET 1000), 0))
     WHERE user_id = OLD.user_id;
    DELETE FROM sticker_unsaved WHERE user_id = OLD.user_id
       AND revision <= (SELECT forgotten FROM sticker_libraries WHERE user_id = OLD.user_id);
END;

CREATE TRIGGER IF NOT EXISTS sticker_pack_item_added AFTER INSERT ON sticker_pack_items
BEGIN
    UPDATE sticker_libraries SET revision = revision + 1 WHERE user_id = NEW.user_id;
    UPDATE sticker_packs SET revision = (SELECT revision FROM sticker_libraries WHERE user_id = NEW.user_id) WHERE id = NEW.pack_id;
END;

CREATE TRIGGER IF NOT EXISTS sticker_pack_item_placed AFTER UPDATE OF position ON sticker_pack_items
BEGIN
    UPDATE sticker_libraries SET revision = revision + 1 WHERE user_id = NEW.user_id;
    UPDATE sticker_packs SET revision = (SELECT revision FROM sticker_libraries WHERE user_id = NEW.user_id) WHERE id = NEW.pack_id;
END;

CREATE TRIGGER IF NOT EXISTS sticker_pack_item_removed AFTER DELETE ON sticker_pack_items
BEGIN
    UPDATE sticker_libraries SET revision = revision + 1 WHERE user_id = OLD.user_id;
    UPDATE sticker_packs SET revision = (SELECT revision FROM sticker_libraries WHERE user_id = OLD.user_id) WHERE id = OLD.pack_id;
END;
