-- The owner must belong to this group. Creation inserts the group and its
-- initial roster in one transaction, so the circular reference is deferred.
CREATE TABLE group_dms (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
    description TEXT NOT NULL DEFAULT '',
    avatar_url TEXT,
    owner_id TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (id, owner_id) REFERENCES group_dm_members(group_id, user_id)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE group_dm_members (
    join_order INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
    group_id TEXT NOT NULL REFERENCES group_dms(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
    joined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (group_id, user_id)
);
CREATE INDEX idx_group_dm_members_user ON group_dm_members(user_id, group_id);

-- Keep the request key after the last member leaves. A late retry must
-- never recreate a closed conversation or re-add its original members.
CREATE TABLE group_dm_creations (
    creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nonce TEXT NOT NULL CHECK (length(nonce) BETWEEN 8 AND 64),
    group_id TEXT UNIQUE REFERENCES group_dms(id) ON DELETE SET NULL,
    PRIMARY KEY (creator_id, nonce)
);

CREATE TRIGGER group_dm_capacity BEFORE INSERT ON group_dm_members
WHEN (SELECT count(*) FROM group_dm_members WHERE group_id = NEW.group_id) >= 32
BEGIN
    SELECT RAISE(ABORT, 'group DM full');
END;

-- A promotion replaces any admin grant. If ownership changes again, the
-- former owner is a regular member, regardless of the succession path.
CREATE TRIGGER group_dm_promotion AFTER UPDATE OF owner_id ON group_dms
BEGIN
    UPDATE group_dm_members SET is_admin = 0
        WHERE group_id = NEW.id AND user_id = NEW.owner_id AND is_admin = 1;
END;

-- Also covers account cleanup, both physical DELETE and tombstoning.
-- Prefer an active successor. Preserve recoverable accounts when everyone
-- remaining is temporarily inactive.
CREATE TRIGGER group_dm_departure AFTER DELETE ON group_dm_members
BEGIN
    DELETE FROM group_dms WHERE id = OLD.group_id
        AND NOT EXISTS (SELECT 1 FROM group_dm_members WHERE group_id = OLD.group_id);

    UPDATE group_dms SET owner_id = (
        SELECT m.user_id FROM group_dm_members m JOIN users u ON u.id = m.user_id
        WHERE m.group_id = OLD.group_id
        ORDER BY (u.deleted_at IS NOT NULL OR u.is_platform_banned) ASC,
                 m.is_admin DESC, m.join_order ASC LIMIT 1
    ) WHERE id = OLD.group_id AND owner_id = OLD.user_id;

    UPDATE group_dms SET revision = revision + 1 WHERE id = OLD.group_id;
END;
