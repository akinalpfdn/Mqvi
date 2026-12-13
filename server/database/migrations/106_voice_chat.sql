-- The voice timer identifies each distinct lifetime of a room.
ALTER TABLE voice_messages ADD COLUMN session_start INTEGER NOT NULL DEFAULT 0;

-- A deleted parent leaves only its ID so the reply can show "deleted message".
-- No copy of the parent's text survives deletion.
ALTER TABLE voice_messages ADD COLUMN reply_to_id TEXT;

CREATE TABLE IF NOT EXISTS voice_message_reactions (
    voice_message_id TEXT NOT NULL REFERENCES voice_messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    PRIMARY KEY (voice_message_id, emoji, user_id)
);
