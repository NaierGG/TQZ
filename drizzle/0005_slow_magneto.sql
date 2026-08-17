ALTER TABLE `challenge_datasets` ADD `rule_version` text;--> statement-breakpoint
ALTER TABLE `challenge_datasets` ADD `history_count` integer;--> statement-breakpoint
ALTER TABLE `challenge_datasets` ADD `future_count` integer;--> statement-breakpoint
ALTER TABLE `challenges` ADD `setup_type` text;--> statement-breakpoint
ALTER TABLE `challenges` ADD `atr_pct` real;--> statement-breakpoint
ALTER TABLE `challenges` ADD `market_move_pct` real;--> statement-breakpoint
ALTER TABLE `challenges` ADD `clarity_score` real;--> statement-breakpoint
ALTER TABLE `challenges` ADD `rule_version` text;--> statement-breakpoint
CREATE INDEX `challenges_dataset_setup_idx` ON `challenges` (`dataset_id`,`setup_type`);--> statement-breakpoint
PRAGMA optimize;
