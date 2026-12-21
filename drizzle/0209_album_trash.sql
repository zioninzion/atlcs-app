-- Deleting a shared album moves it to Trash for 30 days; its owner or an administrator can restore it or delete it forever.
-- The scheduled cleanup deletes albums whose 30 days have passed. Earlier Workers ignore these columns and show trashed albums.
ALTER TABLE shared_albums ADD COLUMN trashed_at INTEGER;
--> statement-breakpoint
ALTER TABLE shared_albums ADD COLUMN trashed_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX shared_albums_trash ON shared_albums(trashed_at) WHERE trashed_at IS NOT NULL;
