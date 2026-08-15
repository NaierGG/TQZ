CREATE TABLE `analytics_events` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`event_name` text NOT NULL,
	`event_data` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`challenge_id` text NOT NULL,
	`status` text NOT NULL,
	`prepared_at` integer NOT NULL,
	`started_at` integer,
	`expires_at` integer,
	`choice` text,
	`outcome` text,
	`pnl_pct` real,
	`xp_awarded` integer DEFAULT 0 NOT NULL,
	`difficulty_snapshot` text NOT NULL,
	`result_json` text,
	`resolved_at` integer
);
--> statement-breakpoint
CREATE TABLE `challenges` (
	`id` text PRIMARY KEY NOT NULL,
	`visible_json` text NOT NULL,
	`future_json` text NOT NULL,
	`correct_side` text NOT NULL,
	`difficulty` text NOT NULL,
	`barrier_pct` real NOT NULL,
	`hit_index` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`handle` text NOT NULL,
	`is_guest` integer DEFAULT 1 NOT NULL,
	`total_xp` integer DEFAULT 0 NOT NULL,
	`current_streak` integer DEFAULT 0 NOT NULL,
	`longest_streak` integer DEFAULT 0 NOT NULL,
	`skill_band` text DEFAULT 'NORMAL' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `weekly_scores` (
	`user_id` text NOT NULL,
	`week_start` text NOT NULL,
	`xp` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`user_id`, `week_start`)
);
