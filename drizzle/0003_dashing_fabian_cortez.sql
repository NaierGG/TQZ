CREATE INDEX `attempts_learning_idx` ON `attempts` (`user_id`,`learning_phase`,`learning_slot`);--> statement-breakpoint
PRAGMA optimize;
