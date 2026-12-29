-- 128: a number for each change to a user's sticker packs, so that a client asks only for what changed since the one it has.
--
-- Counted by triggers: a cascade or a write added later cannot forget it. One statement can count more than once; only the
-- order matters.
CREATE TABLE IF NOT EXISTS sticker_libraries (
    user_id  TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL
);

-- The revision that last changed the pack: its name or what is in it. Packs coming, going and trading places count for the
-- library alone.
ALTER TABLE sticker_packs ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

INSERT INTO sticker_libraries (user_id, revision) SELECT DISTINCT user_id, 1 FROM sticker_packs WHERE true
ON CONFLICT(user_id) DO NOTHING;
UPDATE sticker_packs SET revision = 1 WHERE revision = 0;

CREATE TRIGGER IF NOT EXISTS sticker_pack_created AFTER INSERT ON sticker_packs
BEGIN
    INSERT INTO sticker_libraries (user_id, revision) VALUES (NEW.user_id, 1)
        ON CONFLICT(user_id) DO UPDATE SET revision = revision + 1;
    UPDATE sticker_packs SET revision = (SELECT revision FROM sticker_libraries WHERE user_id = NEW.user_id) WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS sticker_pack_renamed AFTER UPDATE OF name ON sticker_packs
BEGIN
    UPDATE sticker_libraries SET revision = revision + 1 WHERE user_id = NEW.user_id;
    UPDATE sticker_packs SET revision = (SELECT revision FROM sticker_libraries WHERE user_id = NEW.user_id) WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS sticker_pack_placed AFTER UPDATE OF position ON sticker_packs
BEGIN
    UPDATE sticker_libraries SET revision = revision + 1 WHERE user_id = NEW.user_id;
END;

-- The library row is there: making the pack made it. Not made here, since the user may be going as well.
CREATE TRIGGER IF NOT EXISTS sticker_pack_deleted AFTER DELETE ON sticker_packs
BEGIN
    UPDATE sticker_libraries SET revision = revision + 1 WHERE user_id = OLD.user_id;
END;

CREATE TRIGGER IF NOT EXISTS sticker_pack_item_added AFTER INSERT ON sticker_pack_items
BEGIN
    UPDATE sticker_libraries SET revision = revision + 1 WHERE user_id = NEW.user_id;
    UPDATE sticker_packs SET revision = (SELECT revision FROM sticker_libraries WHERE user_id = NEW.user_id) WHERE id = NEW.pack_id;
END;

CREATE TRIGGER IF NOT EXISTS sticker_pack_item_placed AFTER UPDATE OF pack_id, position ON sticker_pack_items
BEGIN
    UPDATE sticker_libraries SET revision = revision + 1 WHERE user_id = NEW.user_id;
    UPDATE sticker_packs SET revision = (SELECT revision FROM sticker_libraries WHERE user_id = NEW.user_id)
     WHERE id IN (NEW.pack_id, OLD.pack_id);
END;

CREATE TRIGGER IF NOT EXISTS sticker_pack_item_removed AFTER DELETE ON sticker_pack_items
BEGIN
    UPDATE sticker_libraries SET revision = revision + 1 WHERE user_id = OLD.user_id;
    UPDATE sticker_packs SET revision = (SELECT revision FROM sticker_libraries WHERE user_id = OLD.user_id) WHERE id = OLD.pack_id;
END;
