-- The default role is assigned to every member. Leave custom role grants
-- unchanged so a later revocation on the default role is effective.
UPDATE roles SET permissions = permissions | 524288
WHERE is_default = 1 OR is_owner = 1;
