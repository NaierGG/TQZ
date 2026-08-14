import { integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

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

export const challenges = sqliteTable("challenges", {
  id: text("id").primaryKey(),
  visibleJson: text("visible_json").notNull(),
  futureJson: text("future_json").notNull(),
  correctSide: text("correct_side").notNull(),
  difficulty: text("difficulty").notNull(),
  barrierPct: real("barrier_pct").notNull(),
  hitIndex: integer("hit_index").notNull(),
});

export const attempts = sqliteTable("attempts", {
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
});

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
