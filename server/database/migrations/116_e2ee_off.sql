-- Switch message encryption off everywhere until MLS replaces the current protocol.
-- The server refuses switching it on from this release, and a conversation left on would refuse
-- plaintext, so nobody could write there. Old encrypted messages are not touched.

UPDATE servers SET e2ee_enabled = 0 WHERE e2ee_enabled <> 0;
UPDATE dm_channels SET e2ee_enabled = 0 WHERE e2ee_enabled <> 0;
