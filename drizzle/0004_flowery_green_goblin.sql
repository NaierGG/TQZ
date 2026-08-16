ALTER TABLE `learning_progress` ADD `next_unlock_at` integer;
--> statement-breakpoint
PRAGMA optimize;
