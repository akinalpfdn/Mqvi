-- Finding people by name and suggesting friends.

-- Off: strangers neither get the account suggested nor find it by typing.
ALTER TABLE users ADD COLUMN can_be_suggested INTEGER NOT NULL DEFAULT 1;

-- Who must not be suggested to a user again: crossed out, a declined request, an ended friendship.
CREATE TABLE IF NOT EXISTS friend_suggestion_dismissals (
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dismissed_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, dismissed_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_friend_suggestion_dismissals_dismissed ON friend_suggestion_dismissals(dismissed_id);

-- Names by the beginning of a word. The tokenizer folds case and accents but not the dotless i, so that is replaced
-- here and in the query (repository/sqlite_friend_finder.go). A username is one word, underscores included; in a
-- display name they part words. The index keeps its own text: with external content an update could not remove the old name.
CREATE VIRTUAL TABLE IF NOT EXISTS users_fts USING fts5(
    username,
    display_name,
    prefix='2 3',
    tokenize="unicode61 remove_diacritics 2 tokenchars '_'"
);

INSERT INTO users_fts(rowid, username, display_name)
    SELECT rowid, username, replace(replace(replace(COALESCE(display_name, ''), 'ı', 'i'), 'İ', 'i'), '_', ' ')
    FROM users WHERE rowid NOT IN (SELECT rowid FROM users_fts);

CREATE TRIGGER IF NOT EXISTS users_fts_insert AFTER INSERT ON users
BEGIN
    INSERT INTO users_fts(rowid, username, display_name)
        VALUES (NEW.rowid, NEW.username, replace(replace(replace(COALESCE(NEW.display_name, ''), 'ı', 'i'), 'İ', 'i'), '_', ' '));
END;

CREATE TRIGGER IF NOT EXISTS users_fts_update AFTER UPDATE OF username, display_name ON users
WHEN NEW.username IS NOT OLD.username OR NEW.display_name IS NOT OLD.display_name
BEGIN
    UPDATE users_fts SET
        username = NEW.username,
        display_name = replace(replace(replace(COALESCE(NEW.display_name, ''), 'ı', 'i'), 'İ', 'i'), '_', ' ')
    WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER IF NOT EXISTS users_fts_delete AFTER DELETE ON users
BEGIN
    DELETE FROM users_fts WHERE rowid = OLD.rowid;
END;
