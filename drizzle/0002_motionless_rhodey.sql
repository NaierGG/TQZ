CREATE TABLE `beta_access_failures` (
	`key` text PRIMARY KEY NOT NULL,
	`window_start` integer NOT NULL,
	`failure_count` integer DEFAULT 0 NOT NULL,
	`blocked_until` integer
);
--> statement-breakpoint
CREATE TABLE `learning_progress` (
	`user_id` text PRIMARY KEY NOT NULL,
	`phase` text DEFAULT 'DIAGNOSTIC' NOT NULL,
	`phase_index` integer DEFAULT 0 NOT NULL,
	`diagnostic_correct` integer DEFAULT 0 NOT NULL,
	`diagnostic_timeouts` integer DEFAULT 0 NOT NULL,
	`training_correct` integer DEFAULT 0 NOT NULL,
	`training_timeouts` integer DEFAULT 0 NOT NULL,
	`assessment_correct` integer DEFAULT 0 NOT NULL,
	`assessment_timeouts` integer DEFAULT 0 NOT NULL,
	`confidence_before` integer,
	`confidence_after` integer,
	`explanation_helpfulness` integer,
	`feedback_text` text,
	`started_at` integer NOT NULL,
	`completed_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `attempts` ADD `learning_phase` text;--> statement-breakpoint
ALTER TABLE `attempts` ADD `learning_slot` integer;