-- 124: roles and memberships agree again.
--
-- Joining and leaving used to write them one after the other, so a request cut in between left one without the other:
-- a role of someone who is gone still passes permission checks and returned with them, and a member without the default
-- role can see and do nothing. AddMember and RemoveMember write both in one transaction now; this repairs what is left.

DELETE FROM user_roles
WHERE NOT EXISTS (
    SELECT 1 FROM server_members sm
    WHERE sm.user_id = user_roles.user_id AND sm.server_id = user_roles.server_id
);

INSERT OR IGNORE INTO user_roles (user_id, role_id, server_id)
SELECT sm.user_id, r.id, sm.server_id
FROM server_members sm
JOIN roles r ON r.server_id = sm.server_id AND r.is_default = 1;
