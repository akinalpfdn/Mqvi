-- 131: the picture of a removed sticker is kept where only admins open it, so that they see what they put back.
--
-- Purged: the picture is deleted for good and cannot be put back. Its hash still keeps the same file out.
ALTER TABLE sticker_files ADD COLUMN purged_at DATETIME;

-- 130 lifted a block by giving up the hash, since the file was gone. Such a row has nothing left to put back.
UPDATE sticker_files SET purged_at = lifted_at WHERE lifted_at IS NOT NULL;
ALTER TABLE sticker_files DROP COLUMN lifted_at;
