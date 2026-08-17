import { index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const profiles = sqliteTable("profiles", {
  id: text("id").primaryKey(),
  handle: text("handle").notNull(),
  isGuest: integer("is_guest").notNull().default(1),
  totalXp: integer("total_xp").notNull().default(0),
  currentStreak: integer("current_streak").notNull().default(0),
  longestStreak: integer("longest_streak").notNull().default(0),
  skillBand: text("skill_band").notNull().default("NORMAL"),
  createdAt: integer("created_at").notNull(),
});

export const challenges = sqliteTable(
  "challenges",
  {
    id: text("id").primaryKey(),
    datasetId: text("dataset_id").notNull().default("synthetic-v1"),
    visibleJson: text("visible_json").notNull(),
    futureJson: text("future_json").notNull(),
    correctSide: text("correct_side").notNull(),
    difficulty: text("difficulty").notNull(),
    barrierPct: real("barrier_pct").notNull(),
    hitIndex: integer("hit_index").notNull(),
    setupType: text("setup_type"),
    atrPct: real("atr_pct"),
    marketMovePct: real("market_move_pct"),
    clarityScore: real("clarity_score"),
    ruleVersion: text("rule_version"),
  },
  (table) => [
    index("challenges_dataset_difficulty_idx").on(table.datasetId, table.difficulty),
    index("challenges_dataset_setup_idx").on(table.datasetId, table.setupType),
  ],
);

export const challengeDatasets = sqliteTable("challenge_datasets", {
  id: text("id").primaryKey(),
  status: text("status").notNull(),
  expectedCount: integer("expected_count").notNull(),
  cutoffMonth: text("cutoff_month").notNull(),
  allowlistJson: text("allowlist_json").notNull(),
  manifestSha256: text("manifest_sha256").notNull(),
  ruleVersion: text("rule_version"),
  historyCount: integer("history_count"),
  futureCount: integer("future_count"),
  createdAt: integer("created_at").notNull(),
  activatedAt: integer("activated_at"),
});

export const challengeSources = sqliteTable(
  "challenge_sources",
  {
    challengeId: text("challenge_id").primaryKey(),
    symbol: text("symbol").notNull(),
    interval: text("interval").notNull(),
    openTimeMs: integer("open_time_ms").notNull(),
  },
  (table) => [
    index("challenge_sources_interval_idx").on(table.interval, table.challengeId),
  ],
);

export const challengeSourceFiles = sqliteTable(
  "challenge_source_files",
  {
    challengeId: text("challenge_id").notNull(),
    fileName: text("file_name").notNull(),
    sha256: text("sha256").notNull(),
  },
  (table) => [primaryKey({ columns: [table.challengeId, table.fileName] })],
);

export const attempts = sqliteTable(
  "attempts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    challengeId: text("challenge_id").notNull(),
    status: text("status").notNull(),
    preparedAt: integer("prepared_at").notNull(),
    startedAt: integer("started_at"),
    expiresAt: integer("expires_at"),
    choice: text("choice"),
    outcome: text("outcome"),
    pnlPct: real("pnl_pct"),
    xpAwarded: integer("xp_awarded").notNull().default(0),
    difficultySnapshot: text("difficulty_snapshot").notNull(),
    resultJson: text("result_json"),
    resolvedAt: integer("resolved_at"),
    learningPhase: text("learning_phase"),
    learningSlot: integer("learning_slot"),
  },
  (table) => [
    index("attempts_learning_idx").on(table.userId, table.learningPhase, table.learningSlot),
  ],
);

export const weeklyScores = sqliteTable(
  "weekly_scores",
  {
    userId: text("user_id").notNull(),
    weekStart: text("week_start").notNull(),
    xp: integer("xp").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.userId, table.weekStart] })],
);

export const analyticsEvents = sqliteTable("analytics_events", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  eventName: text("event_name").notNull(),
  eventData: text("event_data").notNull().default("{}"),
  createdAt: integer("created_at").notNull(),
});

export const learningProgress = sqliteTable("learning_progress", {
  userId: text("user_id").primaryKey(),
  phase: text("phase").notNull().default("DIAGNOSTIC"),
  phaseIndex: integer("phase_index").notNull().default(0),
  diagnosticCorrect: integer("diagnostic_correct").notNull().default(0),
  diagnosticTimeouts: integer("diagnostic_timeouts").notNull().default(0),
  trainingCorrect: integer("training_correct").notNull().default(0),
  trainingTimeouts: integer("training_timeouts").notNull().default(0),
  assessmentCorrect: integer("assessment_correct").notNull().default(0),
  assessmentTimeouts: integer("assessment_timeouts").notNull().default(0),
  confidenceBefore: integer("confidence_before"),
  confidenceAfter: integer("confidence_after"),
  explanationHelpfulness: integer("explanation_helpfulness"),
  feedbackText: text("feedback_text"),
  startedAt: integer("started_at").notNull(),
  nextUnlockAt: integer("next_unlock_at"),
  completedAt: integer("completed_at"),
  updatedAt: integer("updated_at").notNull(),
});

export const betaAccessFailures = sqliteTable("beta_access_failures", {
  key: text("key").primaryKey(),
  windowStart: integer("window_start").notNull(),
  failureCount: integer("failure_count").notNull().default(0),
  blockedUntil: integer("blocked_until"),
});
