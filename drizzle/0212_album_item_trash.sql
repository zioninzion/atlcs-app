-- Removing a photo or video from a shared album moves it to Trash for 30 days; the person who removed their own upload,
-- album managers and administrators can restore it or delete it forever. The scheduled cleanup deletes it after 30 days.
-- Earlier Workers ignore these columns and show trashed items in their album again.
ALTER TABLE shared_album_items ADD COLUMN trashed_at INTEGER;
--> statement-breakpoint
ALTER TABLE shared_album_items ADD COLUMN trashed_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX shared_album_items_trash ON shared_album_items(trashed_at) WHERE trashed_at IS NOT NULL;
