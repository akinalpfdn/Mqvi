-- Voluntary departure survives declined invitations. Account cleanup and
-- closing the group erase the preference and its outstanding invitation.
CREATE TABLE group_dm_departures (
    group_id TEXT NOT NULL REFERENCES group_dms(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, user_id)
);
CREATE INDEX idx_group_dm_departures_user ON group_dm_departures(user_id);

-- A new friendship or a new membership cannot revive an old invitation.
CREATE TABLE group_dm_returns (
    id TEXT NOT NULL PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    sender_member_id TEXT NOT NULL REFERENCES group_dm_members(id) ON DELETE CASCADE,
    friendship_id TEXT NOT NULL REFERENCES friendships(id) ON DELETE CASCADE,
    UNIQUE(group_id, user_id),
    FOREIGN KEY(group_id,user_id) REFERENCES group_dm_departures(group_id,user_id) ON DELETE CASCADE
);
CREATE INDEX idx_group_dm_returns_user ON group_dm_returns(user_id,group_id);
CREATE INDEX idx_group_dm_returns_sender ON group_dm_returns(sender_member_id);
CREATE INDEX idx_group_dm_returns_friendship ON group_dm_returns(friendship_id);

CREATE TRIGGER group_dm_admin_revoked AFTER UPDATE OF is_admin ON group_dm_members
WHEN OLD.is_admin = 1 AND NEW.is_admin = 0
    AND NEW.user_id <> (SELECT owner_id FROM group_dms WHERE id = NEW.group_id)
BEGIN
    DELETE FROM group_dm_returns WHERE sender_member_id = OLD.id;
END;

CREATE TRIGGER group_dm_owner_replaced AFTER UPDATE OF owner_id ON group_dms
BEGIN
    DELETE FROM group_dm_returns WHERE sender_member_id = (
        SELECT id FROM group_dm_members WHERE group_id = OLD.id AND user_id = OLD.owner_id
    );
END;
