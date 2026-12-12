-- 105: server mute and server deafen, kept per member until a moderator lifts them.
--
-- Not on server_members: leaving, a kick or rejoining through an invite must not shed a mute, so the
-- row outlives the membership. Only account deletion (HardDeleteUser, which keeps the users row) and
-- server deletion remove it. A row exists only while at least one flag is set.
--
-- Not to be confused with server_mutes, which is a user's own notification mute of a server.
CREATE TABLE IF NOT EXISTS voice_moderation (
    server_id       TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_muted    INTEGER NOT NULL DEFAULT 0,
    server_deafened INTEGER NOT NULL DEFAULT 0,
    updated_by      TEXT REFERENCES users(id) ON DELETE SET NULL,
    updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (server_id, user_id)
);
