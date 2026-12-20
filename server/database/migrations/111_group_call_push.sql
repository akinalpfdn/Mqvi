-- A device that can display group messages may still treat every ring as a pair call.
ALTER TABLE push_tokens ADD COLUMN group_calls INTEGER NOT NULL DEFAULT 0 CHECK (group_calls IN (0,1));
