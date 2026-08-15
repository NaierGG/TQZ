CREATE TABLE `challenge_datasets` (
	`id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`expected_count` integer NOT NULL,
	`cutoff_month` text NOT NULL,
	`allowlist_json` text NOT NULL,
	`manifest_sha256` text NOT NULL,
	`created_at` integer NOT NULL,
	`activated_at` integer
);
--> statement-breakpoint
CREATE TABLE `challenge_source_files` (
	`challenge_id` text NOT NULL,
	`file_name` text NOT NULL,
	`sha256` text NOT NULL,
	PRIMARY KEY(`challenge_id`, `file_name`)
);
--> statement-breakpoint
CREATE TABLE `challenge_sources` (
	`challenge_id` text PRIMARY KEY NOT NULL,
	`symbol` text NOT NULL,
	`interval` text NOT NULL,
	`open_time_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `challenge_sources_interval_idx` ON `challenge_sources` (`interval`,`challenge_id`);--> statement-breakpoint
ALTER TABLE `challenges` ADD `dataset_id` text DEFAULT 'synthetic-v1' NOT NULL;--> statement-breakpoint
CREATE INDEX `challenges_dataset_difficulty_idx` ON `challenges` (`dataset_id`,`difficulty`);
--> statement-breakpoint
INSERT OR IGNORE INTO `challenge_datasets`
(`id`, `status`, `expected_count`, `cutoff_month`, `allowlist_json`, `manifest_sha256`, `created_at`)
SELECT 'synthetic-v1', 'ACTIVE', COUNT(*), 'legacy', '[]',
'0000000000000000000000000000000000000000000000000000000000000000',
CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM `challenges` WHERE `dataset_id` = 'synthetic-v1' HAVING COUNT(*) > 0;
--> statement-breakpoint
PRAGMA optimize;
