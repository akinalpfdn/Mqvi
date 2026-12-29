-- 130: a report of a sticker message keeps the sticker, and an admin's removal can be lifted again.
--
-- An open report holds the picture: it is what the admin looks at. A closed one lets it go with its last other use.
ALTER TABLE reports ADD COLUMN sticker_id TEXT REFERENCES sticker_files(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_reports_sticker ON reports(sticker_id) WHERE sticker_id IS NOT NULL;

-- The report a picture was taken down for.
ALTER TABLE sticker_files ADD COLUMN removed_for TEXT REFERENCES reports(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_sticker_files_removed_for ON sticker_files(removed_for) WHERE removed_for IS NOT NULL;

-- Lifted: the hash is given up, so the same file can be uploaded again as a new sticker. The row stays for the old
-- messages, which go on showing that theirs was removed.
ALTER TABLE sticker_files ADD COLUMN lifted_at DATETIME;
