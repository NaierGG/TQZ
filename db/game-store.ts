import { env } from "cloudflare:workers";
import { cookies } from "next/headers";
import {
  DIFFICULTIES,
  emptyStats,
  positionPnlPct,
  levelForXp,
  weekStartUtc,
  xpForCorrect,
  type ChallengeResult,
  type Difficulty,
  type LeaderboardRow,
  type LearningPhase,
  type LearningProgress,
  type LearningReport,
  type Outcome,
  type PlayerProfile,
  type PlayerStats,
  type Side,
  type SetupType,
} from "../lib/game";
import { buildChartAnnotation, buildChartExplanation } from "../lib/chart-annotation";
import {
  advanceLearningPhase,
  LEARNING_DAY_MS,
  learningProgress,
} from "../lib/learning";
import {
  validateChallengeImport,
  validateDatasetDescriptor,
  type ChallengeDatasetDescriptor,
  type ChallengeImportRecord,
} from "../lib/challenge-dataset";

const GUEST_COOKIE = "blind_chart_guest";
const BETA_COOKIE = "tqz_beta_access";
const BETA_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;
const BETA_RATE_WINDOW_MS = 15 * 60 * 1000;
const BETA_BLOCK_MS = 30 * 60 * 1000;
const BETA_FAILURE_LIMIT = 5;
let schemaPromise: Promise<void> | null = null;

type Actor = {
  id: string;
  handle: string;
  isGuest: boolean;
  newGuestCookie: string | null;
  secureCookie: boolean;
};

type ChallengeRow = {
  id: string;
  dataset_id: string;
  visible_json: string;
  future_json: string;
  correct_side: "BUY" | "SELL";
  difficulty: Difficulty;
  barrier_pct: number;
  hit_index: number;
  setup_type: SetupType | null;
  atr_pct: number | null;
  market_move_pct: number | null;
  clarity_score: number | null;
  rule_version: string | null;
};

type LearningRow = {
  user_id: string;
  phase: LearningPhase;
  phase_index: number;
  diagnostic_correct: number;
  diagnostic_timeouts: number;
  training_correct: number;
  training_timeouts: number;
  assessment_correct: number;
  assessment_timeouts: number;
  confidence_before: number | null;
  confidence_after: number | null;
  explanation_helpfulness: number | null;
  feedback_text: string | null;
  started_at: number;
  next_unlock_at: number | null;
  completed_at: number | null;
  updated_at: number;
};

type BetaEnvironment = {
  BETA_INVITE_CODE_HASH?: string;
  BETA_ACCESS_SECRET?: string;
  BETA_REPORT_TOKEN?: string;
};

function database() {
  if (!env.DB) throw new Error("Tqz database is unavailable.");
  return env.DB;
}

function betaEnvironment() {
  return env as unknown as BetaEnvironment;
}

function bytesToHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function sha256(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function hmac(value: string, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function requestCookie(request: Request, name: string) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
}

async function betaConfig(request: Request) {
  const configured = betaEnvironment();
  const hostname = new URL(request.url).hostname;
  const isLocal = hostname === "localhost" || hostname === "127.0.0.1";
  if ((!configured.BETA_INVITE_CODE_HASH || !configured.BETA_ACCESS_SECRET) && !isLocal) {
    throw new Error("BETA_NOT_CONFIGURED");
  }
  return {
    inviteHash: configured.BETA_INVITE_CODE_HASH
      || bytesToHex(await sha256("TQZ-LOCAL-BETA")),
    accessSecret: configured.BETA_ACCESS_SECRET || "tqz-local-access-secret",
  };
}

async function betaToken(secret: string) {
  const expiresAt = Date.now() + BETA_COOKIE_MAX_AGE * 1000;
  const payload = String(expiresAt);
  return `${payload}.${bytesToBase64Url(await hmac(payload, secret))}`;
}

export async function hasBetaAccess(request: Request) {
  let config: Awaited<ReturnType<typeof betaConfig>>;
  try {
    config = await betaConfig(request);
  } catch {
    return false;
  }
  const token = requestCookie(request, BETA_COOKIE);
  if (!token) return false;
  const [payload, signature] = token.split(".");
  if (!payload || !signature || Number(payload) <= Date.now()) return false;
  const expected = bytesToBase64Url(await hmac(payload, config.accessSecret));
  return constantTimeEqual(signature, expected);
}

export async function requireBetaAccess(request: Request) {
  if (!(await hasBetaAccess(request))) throw new Error("BETA_ACCESS_REQUIRED");
}

export async function redeemBetaCode(request: Request, rawCode: string) {
  await ensureGameDatabase();
  const config = await betaConfig(request);
  const now = Date.now();
  const clientAddress = request.headers.get("cf-connecting-ip")
    || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || "local";
  const rateKey = bytesToHex(await hmac(clientAddress, config.accessSecret));
  const db = database();
  const failure = await db
    .prepare("SELECT * FROM beta_access_failures WHERE key = ?")
    .bind(rateKey)
    .first<{ window_start: number; failure_count: number; blocked_until: number | null }>();
  if (Number(failure?.blocked_until || 0) > now) {
    return { ok: false as const, blocked: true, retryAfterMs: Number(failure!.blocked_until) - now };
  }

  const candidateHash = bytesToHex(await sha256(rawCode.trim().toUpperCase()));
  if (!constantTimeEqual(candidateHash, config.inviteHash.toLowerCase())) {
    const inWindow = failure && now - Number(failure.window_start) < BETA_RATE_WINDOW_MS;
    const count = inWindow ? Number(failure.failure_count) + 1 : 1;
    const blockedUntil = count >= BETA_FAILURE_LIMIT ? now + BETA_BLOCK_MS : null;
    await db
      .prepare(
        `INSERT INTO beta_access_failures (key, window_start, failure_count, blocked_until)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start,
           failure_count = excluded.failure_count, blocked_until = excluded.blocked_until`,
      )
      .bind(rateKey, inWindow ? Number(failure!.window_start) : now, count, blockedUntil)
      .run();
    return { ok: false as const, blocked: Boolean(blockedUntil), retryAfterMs: blockedUntil ? BETA_BLOCK_MS : 0 };
  }

  await db.prepare("DELETE FROM beta_access_failures WHERE key = ?").bind(rateKey).run();
  const actor = await actorFromRequest(request);
  await trackEvent(actor.id, "invite_redeemed");
  return {
    ok: true as const,
    actor,
    token: await betaToken(config.accessSecret),
    secure: new URL(request.url).protocol === "https:",
  };
}

export function withBetaCookie(response: Response, token: string, secure: boolean) {
  response.headers.append(
    "Set-Cookie",
    `${BETA_COOKIE}=${token}; Path=/; Max-Age=${BETA_COOKIE_MAX_AGE}; SameSite=Lax; HttpOnly${secure ? "; Secure" : ""}`,
  );
  return response;
}

export async function ensureGameDatabase() {
  if (schemaPromise) return schemaPromise;
  schemaPromise = (async () => {
    const db = database();
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        is_guest INTEGER NOT NULL DEFAULT 1,
        total_xp INTEGER NOT NULL DEFAULT 0,
        current_streak INTEGER NOT NULL DEFAULT 0,
        longest_streak INTEGER NOT NULL DEFAULT 0,
        skill_band TEXT NOT NULL DEFAULT 'NORMAL',
        created_at INTEGER NOT NULL
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS challenge_datasets (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        expected_count INTEGER NOT NULL,
        cutoff_month TEXT NOT NULL,
        allowlist_json TEXT NOT NULL,
        manifest_sha256 TEXT NOT NULL,
        rule_version TEXT,
        history_count INTEGER,
        future_count INTEGER,
        created_at INTEGER NOT NULL,
        activated_at INTEGER
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS challenges (
        id TEXT PRIMARY KEY,
        dataset_id TEXT NOT NULL DEFAULT 'synthetic-v1',
        visible_json TEXT NOT NULL,
        future_json TEXT NOT NULL,
        correct_side TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        barrier_pct REAL NOT NULL,
        hit_index INTEGER NOT NULL,
        setup_type TEXT,
        atr_pct REAL,
        market_move_pct REAL,
        clarity_score REAL,
        rule_version TEXT
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS challenge_sources (
        challenge_id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        interval TEXT NOT NULL,
        open_time_ms INTEGER NOT NULL
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS challenge_source_files (
        challenge_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        PRIMARY KEY (challenge_id, file_name)
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        challenge_id TEXT NOT NULL,
        status TEXT NOT NULL,
        prepared_at INTEGER NOT NULL,
        started_at INTEGER,
        expires_at INTEGER,
        choice TEXT,
        outcome TEXT,
        pnl_pct REAL,
        xp_awarded INTEGER NOT NULL DEFAULT 0,
        difficulty_snapshot TEXT NOT NULL,
        result_json TEXT,
        resolved_at INTEGER,
        learning_phase TEXT,
        learning_slot INTEGER
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS weekly_scores (
        user_id TEXT NOT NULL,
        week_start TEXT NOT NULL,
        xp INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, week_start)
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS analytics_events (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        event_name TEXT NOT NULL,
        event_data TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS learning_progress (
        user_id TEXT PRIMARY KEY,
        phase TEXT NOT NULL DEFAULT 'DIAGNOSTIC',
        phase_index INTEGER NOT NULL DEFAULT 0,
        diagnostic_correct INTEGER NOT NULL DEFAULT 0,
        diagnostic_timeouts INTEGER NOT NULL DEFAULT 0,
        training_correct INTEGER NOT NULL DEFAULT 0,
        training_timeouts INTEGER NOT NULL DEFAULT 0,
        assessment_correct INTEGER NOT NULL DEFAULT 0,
        assessment_timeouts INTEGER NOT NULL DEFAULT 0,
        confidence_before INTEGER,
        confidence_after INTEGER,
        explanation_helpfulness INTEGER,
        feedback_text TEXT,
        started_at INTEGER NOT NULL,
        next_unlock_at INTEGER,
        completed_at INTEGER,
        updated_at INTEGER NOT NULL
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS beta_access_failures (
        key TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        failure_count INTEGER NOT NULL DEFAULT 0,
        blocked_until INTEGER
      )`),
      db.prepare("CREATE INDEX IF NOT EXISTS attempts_user_idx ON attempts(user_id, resolved_at)"),
      db.prepare("CREATE INDEX IF NOT EXISTS attempts_challenge_idx ON attempts(user_id, challenge_id)"),
      db.prepare("CREATE INDEX IF NOT EXISTS challenges_dataset_difficulty_idx ON challenges(dataset_id, difficulty)"),
      db.prepare("CREATE INDEX IF NOT EXISTS challenge_sources_interval_idx ON challenge_sources(interval, challenge_id)"),
    ]);
    const attemptColumns = await db.prepare("PRAGMA table_info(attempts)").all<{ name: string }>();
    if (!attemptColumns.results.some((column) => column.name === "learning_phase")) {
      await db.prepare("ALTER TABLE attempts ADD COLUMN learning_phase TEXT").run();
    }
    if (!attemptColumns.results.some((column) => column.name === "learning_slot")) {
      await db.prepare("ALTER TABLE attempts ADD COLUMN learning_slot INTEGER").run();
    }
    const learningColumns = await db.prepare("PRAGMA table_info(learning_progress)").all<{ name: string }>();
    if (!learningColumns.results.some((column) => column.name === "next_unlock_at")) {
      await db.prepare("ALTER TABLE learning_progress ADD COLUMN next_unlock_at INTEGER").run();
    }
    const datasetColumns = await db.prepare("PRAGMA table_info(challenge_datasets)").all<{ name: string }>();
    for (const [name, sql] of [
      ["rule_version", "ALTER TABLE challenge_datasets ADD COLUMN rule_version TEXT"],
      ["history_count", "ALTER TABLE challenge_datasets ADD COLUMN history_count INTEGER"],
      ["future_count", "ALTER TABLE challenge_datasets ADD COLUMN future_count INTEGER"],
    ] as const) {
      if (!datasetColumns.results.some((column) => column.name === name)) await db.prepare(sql).run();
    }
    const challengeColumns = await db.prepare("PRAGMA table_info(challenges)").all<{ name: string }>();
    for (const [name, sql] of [
      ["setup_type", "ALTER TABLE challenges ADD COLUMN setup_type TEXT"],
      ["atr_pct", "ALTER TABLE challenges ADD COLUMN atr_pct REAL"],
      ["market_move_pct", "ALTER TABLE challenges ADD COLUMN market_move_pct REAL"],
      ["clarity_score", "ALTER TABLE challenges ADD COLUMN clarity_score REAL"],
      ["rule_version", "ALTER TABLE challenges ADD COLUMN rule_version TEXT"],
    ] as const) {
      if (!challengeColumns.results.some((column) => column.name === name)) await db.prepare(sql).run();
    }
    await db.prepare("CREATE INDEX IF NOT EXISTS challenges_dataset_setup_idx ON challenges(dataset_id, setup_type)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS attempts_learning_idx ON attempts(user_id, learning_phase, learning_slot)").run();
  })().catch((error) => {
    schemaPromise = null;
    throw error;
  });
  return schemaPromise;
}

export async function actorFromRequest(request: Request): Promise<Actor> {
  const authId = request.headers.get("oai-authenticated-user-id");
  const authEmail = request.headers.get("oai-authenticated-user-email");
  const cookieStore = await cookies();
  const existingGuest = cookieStore.get(GUEST_COOKIE)?.value;

  if (authId) {
    const actor: Actor = {
      id: `account:${authId}`,
      handle: (authEmail?.split("@")[0] || "chartplayer").slice(0, 24),
      isGuest: false,
      newGuestCookie: null,
      secureCookie: new URL(request.url).protocol === "https:",
    };
    await ensureActor(actor);
    if (existingGuest && await mergeGuest(`guest:${existingGuest}`, actor.id)) {
      await trackEvent(actor.id, "account_linked");
    }
    return actor;
  }

  const guestId = existingGuest || crypto.randomUUID();
  const actor: Actor = {
    id: `guest:${guestId}`,
    handle: `player_${guestId.replaceAll("-", "").slice(0, 6)}`,
    isGuest: true,
    newGuestCookie: existingGuest ? null : guestId,
    secureCookie: new URL(request.url).protocol === "https:",
  };
  await ensureActor(actor);
  return actor;
}

async function ensureActor(actor: Actor) {
  await ensureGameDatabase();
  const now = Date.now();
  await database().batch([
    database().prepare(
      `INSERT OR IGNORE INTO profiles
      (id, handle, is_guest, total_xp, current_streak, longest_streak, skill_band, created_at)
      VALUES (?, ?, ?, 0, 0, 0, 'NORMAL', ?)`,
    )
    .bind(actor.id, actor.handle, actor.isGuest ? 1 : 0, now),
    database().prepare(
      `INSERT OR IGNORE INTO learning_progress
       (user_id, phase, phase_index, started_at, updated_at)
       VALUES (?, 'DIAGNOSTIC', 0, ?, ?)`,
    ).bind(actor.id, now, now),
  ]);
}

async function mergeGuest(guestId: string, accountId: string) {
  const db = database();
  const guest = await db
    .prepare("SELECT * FROM profiles WHERE id = ?")
    .bind(guestId)
    .first<Record<string, number>>();
  if (!guest) return false;
  const guestProgress = await getLearningRow(guestId);
  const accountProgress = await getLearningRow(accountId);
  const guestScore = progressPosition(guestProgress);
  const accountScore = progressPosition(accountProgress);
  const preferred = guestScore > accountScore ? guestProgress : accountProgress;
  const guestWeekly = await db
    .prepare("SELECT week_start, xp FROM weekly_scores WHERE user_id = ?")
    .bind(guestId)
    .all<{ week_start: string; xp: number }>();
  const statements = [
    db
      .prepare(
        `UPDATE profiles SET
          total_xp = total_xp + ?,
          current_streak = MAX(current_streak, ?),
          longest_streak = MAX(longest_streak, ?)
        WHERE id = ?`,
      )
      .bind(guest.total_xp || 0, guest.current_streak || 0, guest.longest_streak || 0, accountId),
    db.prepare("UPDATE attempts SET user_id = ? WHERE user_id = ?").bind(accountId, guestId),
    ...guestWeekly.results.map((row) => db.prepare(
      `INSERT INTO weekly_scores (user_id, week_start, xp) VALUES (?, ?, ?)
       ON CONFLICT(user_id, week_start) DO UPDATE SET xp = xp + excluded.xp`,
    ).bind(accountId, row.week_start, row.xp)),
    db.prepare("DELETE FROM weekly_scores WHERE user_id = ?").bind(guestId),
  ];
  if (preferred) {
    statements.push(db.prepare(
      `UPDATE learning_progress SET phase = ?, phase_index = ?,
       diagnostic_correct = ?, diagnostic_timeouts = ?, training_correct = ?, training_timeouts = ?,
       assessment_correct = ?, assessment_timeouts = ?, confidence_before = COALESCE(?, confidence_before),
       confidence_after = COALESCE(?, confidence_after), explanation_helpfulness = COALESCE(?, explanation_helpfulness),
       feedback_text = COALESCE(?, feedback_text), started_at = ?, next_unlock_at = ?,
       completed_at = COALESCE(?, completed_at), updated_at = ?
       WHERE user_id = ?`,
    ).bind(
      preferred.phase,
      preferred.phase_index,
      preferred.diagnostic_correct,
      preferred.diagnostic_timeouts,
      preferred.training_correct,
      preferred.training_timeouts,
      preferred.assessment_correct,
      preferred.assessment_timeouts,
      guestProgress?.confidence_before,
      guestProgress?.confidence_after,
      guestProgress?.explanation_helpfulness,
      guestProgress?.feedback_text,
      preferred.started_at,
      preferred.next_unlock_at,
      preferred.completed_at,
      Date.now(),
      accountId,
    ));
  }
  statements.push(
    db.prepare("DELETE FROM learning_progress WHERE user_id = ?").bind(guestId),
    db.prepare("DELETE FROM profiles WHERE id = ?").bind(guestId),
  );
  await db.batch(statements);
  return true;
}

export function withActorCookie(response: Response, actor: Actor) {
  if (actor.newGuestCookie) {
    response.headers.append(
      "Set-Cookie",
      `${GUEST_COOKIE}=${actor.newGuestCookie}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${actor.secureCookie ? "; Secure" : ""}`,
    );
  }
  return response;
}

function progressPosition(row: LearningRow | null) {
  if (!row) return -1;
  const offset: Record<LearningPhase, number> = {
    DIAGNOSTIC: 0,
    TRAINING: 10,
    ASSESSMENT: 40,
    FREEPLAY: 50,
  };
  return offset[row.phase] + Number(row.phase_index || 0);
}

async function getLearningRow(actorId: string) {
  return database()
    .prepare("SELECT * FROM learning_progress WHERE user_id = ?")
    .bind(actorId)
    .first<LearningRow>();
}

function progressForRow(row: LearningRow, now = Date.now()) {
  return learningProgress(row.phase, row.phase_index, {
    startedAt: row.started_at,
    nextUnlockAt: row.next_unlock_at,
    now,
  });
}

function score(played: number, correct: number, timeouts: number) {
  return {
    played,
    correct,
    timeouts,
    accuracy: percentage(correct, played),
  };
}

export async function getLearningReport(actorId: string): Promise<LearningReport> {
  const progress = await getLearningRow(actorId);
  const rows = await database()
    .prepare(
      `SELECT learning_phase AS phase, COUNT(*) AS played,
       SUM(CASE WHEN outcome = 'CORRECT' THEN 1 ELSE 0 END) AS correct,
       SUM(CASE WHEN outcome = 'TIMEOUT' THEN 1 ELSE 0 END) AS timeouts
       FROM attempts WHERE user_id = ? AND status = 'RESOLVED'
       AND learning_phase IN ('DIAGNOSTIC', 'ASSESSMENT')
       GROUP BY learning_phase`,
    )
    .bind(actorId)
    .all<{ phase: LearningPhase; played: number; correct: number; timeouts: number }>();
  const diagnosticRow = rows.results.find((row) => row.phase === "DIAGNOSTIC");
  const assessmentRow = rows.results.find((row) => row.phase === "ASSESSMENT");
  const diagnostic = score(
    Number(diagnosticRow?.played || 0),
    Number(diagnosticRow?.correct || 0),
    Number(diagnosticRow?.timeouts || 0),
  );
  const assessment = score(
    Number(assessmentRow?.played || 0),
    Number(assessmentRow?.correct || 0),
    Number(assessmentRow?.timeouts || 0),
  );
  return {
    diagnostic,
    assessment,
    accuracyDelta: Number((assessment.accuracy - diagnostic.accuracy).toFixed(1)),
    complete: progress?.phase === "FREEPLAY",
    confidenceBefore: progress?.confidence_before ?? null,
    confidenceAfter: progress?.confidence_after ?? null,
    explanationHelpfulness: progress?.explanation_helpfulness ?? null,
  };
}

export async function getLearningState(actorId: string) {
  const row = await getLearningRow(actorId);
  if (!row) throw new Error("Learning progress is unavailable.");
  return {
    progress: progressForRow(row),
    report: await getLearningReport(actorId),
    needsBaselineSurvey: row.confidence_before === null,
    needsCompletionSurvey: row.phase === "FREEPLAY" && row.confidence_after === null,
  };
}

export async function updateLearningFeedback(
  actorId: string,
  payload: {
    confidenceBefore?: number;
    confidenceAfter?: number;
    explanationHelpfulness?: number;
    feedbackText?: string;
  },
) {
  const values = [payload.confidenceBefore, payload.confidenceAfter, payload.explanationHelpfulness]
    .filter((value): value is number => value !== undefined);
  if (values.some((value) => !Number.isInteger(value) || value < 1 || value > 5)) {
    throw new Error("Ratings must be whole numbers from 1 to 5.");
  }
  const feedback = payload.feedbackText?.trim().slice(0, 280) || null;
  const row = await getLearningRow(actorId);
  if (!row) throw new Error("Learning progress is unavailable.");
  if (payload.confidenceBefore !== undefined && progressPosition(row) > 0) {
    throw new Error("The baseline rating is already locked.");
  }
  if ((payload.confidenceAfter !== undefined || payload.explanationHelpfulness !== undefined)
    && row.phase !== "FREEPLAY") {
    throw new Error("Complete the assessment before submitting the final review.");
  }
  const now = Date.now();
  await database()
    .prepare(
      `UPDATE learning_progress SET confidence_before = COALESCE(?, confidence_before),
       confidence_after = COALESCE(?, confidence_after),
       explanation_helpfulness = COALESCE(?, explanation_helpfulness),
       feedback_text = COALESCE(?, feedback_text),
       started_at = CASE WHEN confidence_before IS NULL AND ? IS NOT NULL THEN ? ELSE started_at END,
       updated_at = ? WHERE user_id = ?`,
    )
    .bind(
      payload.confidenceBefore ?? null,
      payload.confidenceAfter ?? null,
      payload.explanationHelpfulness ?? null,
      feedback,
      payload.confidenceBefore ?? null,
      now,
      now,
      actorId,
    )
    .run();
  await trackEvent(actorId, payload.confidenceBefore !== undefined ? "baseline_survey_completed" : "completion_survey_completed");
  return getLearningState(actorId);
}

async function advanceProgress(actorId: string, phase: LearningPhase, slot: number, outcome: Outcome) {
  const row = await getLearningRow(actorId);
  if (!row || row.phase !== phase || Number(row.phase_index) !== slot) {
    return row ? progressForRow(row) : learningProgress("DIAGNOSTIC", 0);
  }
  const next = advanceLearningPhase(phase, slot);
  const correctColumn = phase === "DIAGNOSTIC"
    ? "diagnostic_correct"
    : phase === "TRAINING"
      ? "training_correct"
      : phase === "ASSESSMENT"
        ? "assessment_correct"
        : null;
  const timeoutColumn = phase === "DIAGNOSTIC"
    ? "diagnostic_timeouts"
    : phase === "TRAINING"
      ? "training_timeouts"
      : phase === "ASSESSMENT"
        ? "assessment_timeouts"
        : null;
  const increments = [
    correctColumn ? `${correctColumn} = ${correctColumn} + ${outcome === "CORRECT" ? 1 : 0}` : null,
    timeoutColumn ? `${timeoutColumn} = ${timeoutColumn} + ${outcome === "TIMEOUT" ? 1 : 0}` : null,
  ].filter(Boolean).join(", ");
  const now = Date.now();
  const completedTrainingBatch = phase === "TRAINING"
    && ((next.phase === "TRAINING" && next.phaseIndex > 0 && next.phaseIndex % 5 === 0)
      || next.phase === "ASSESSMENT");
  const nextUnlockAt = completedTrainingBatch ? now + LEARNING_DAY_MS : null;
  const completedAt = next.phase === "FREEPLAY" && phase === "ASSESSMENT" ? now : null;
  await database()
    .prepare(
      `UPDATE learning_progress SET phase = ?, phase_index = ?, ${increments ? `${increments},` : ""}
       next_unlock_at = ?, completed_at = COALESCE(?, completed_at), updated_at = ?
       WHERE user_id = ? AND phase = ? AND phase_index = ?`,
    )
    .bind(next.phase, next.phaseIndex, nextUnlockAt, completedAt, now, actorId, phase, slot)
    .run();
  if (next.phase !== phase) {
    await trackEvent(actorId, "learning_phase_completed", { phase });
  }
  return learningProgress(next.phase, next.phaseIndex, {
    startedAt: row.started_at,
    nextUnlockAt,
    now,
  });
}

function resultForAttempt(
  row: Record<string, unknown>,
  choice: Side,
  outcome: Outcome,
  streak: number,
  totalXp: number,
  xpAwarded: number,
  learning: LearningProgress,
): ChallengeResult {
  const visible = JSON.parse(String(row.visible_json));
  const setupType = row.setup_type as SetupType | null;
  const marketMovePct = row.market_move_pct === null || row.market_move_pct === undefined
    ? undefined
    : Number(row.market_move_pct);
  const correctSide = row.correct_side as "BUY" | "SELL";
  const annotation = setupType
    ? buildChartAnnotation(visible, setupType, correctSide)
    : undefined;
  const pnlPct = choice === "TIMEOUT"
    ? null
    : marketMovePct === undefined
      ? outcome === "CORRECT" ? Number(row.barrier_pct) : -Number(row.barrier_pct)
      : positionPnlPct(choice, marketMovePct);
  return {
    future: JSON.parse(String(row.future_json)),
    annotation,
    explanation: annotation
      ? buildChartExplanation(visible, annotation, correctSide, marketMovePct)
      : undefined,
    learning,
    setupType: setupType || undefined,
    marketMovePct,
    correctSide,
    choice,
    outcome,
    hitIndex: setupType ? undefined : Number(row.hit_index),
    barrierPct: setupType ? undefined : Number(row.barrier_pct),
    pnlPct,
    difficulty: row.difficulty as Difficulty,
    xpAwarded,
    streak,
    totalXp,
  };
}

async function resolveExpired(actorId: string) {
  const now = Date.now();
  const expired = await database()
    .prepare(
      `SELECT a.*, c.visible_json, c.future_json, c.correct_side, c.barrier_pct, c.hit_index, c.difficulty,
        c.setup_type, c.atr_pct, c.market_move_pct, c.clarity_score, c.rule_version
       FROM attempts a JOIN challenges c ON c.id = a.challenge_id
       WHERE a.user_id = ? AND a.status = 'STARTED' AND a.expires_at < ?`,
    )
    .bind(actorId, now)
    .all<Record<string, unknown>>();
  if (!expired.results.length) return;
  const profile = await database()
    .prepare("SELECT total_xp FROM profiles WHERE id = ?")
    .bind(actorId)
    .first<{ total_xp: number }>();
  for (const row of expired.results) {
    const phase = (row.learning_phase || "FREEPLAY") as LearningPhase;
    const slot = Number(row.learning_slot || 0);
    const progress = phase === "FREEPLAY"
      ? learningProgress("FREEPLAY", 0)
      : await advanceProgress(actorId, phase, slot, "TIMEOUT");
    const result = resultForAttempt(row, "TIMEOUT", "TIMEOUT", 0, Number(profile?.total_xp || 0), 0, progress);
    await database()
      .prepare(
        `UPDATE attempts SET status = 'RESOLVED', choice = 'TIMEOUT', outcome = 'TIMEOUT',
         xp_awarded = 0, result_json = ?, resolved_at = ? WHERE id = ? AND status = 'STARTED'`,
      )
      .bind(JSON.stringify(result), now, row.id)
      .run();
    await trackEvent(actorId, "timeout", { attemptId: row.id, phase });
  }
  await database().prepare("UPDATE profiles SET current_streak = 0 WHERE id = ?").bind(actorId).run();
}

export async function prepareChallenge(actor: Actor) {
  await resolveExpired(actor.id);
  const db = database();
  const freeplay = learningProgress("FREEPLAY", 0);
  await db
    .prepare(
      "DELETE FROM attempts WHERE user_id = ? AND status = 'PREPARED' AND prepared_at < ?",
    )
    .bind(actor.id, Date.now() - 30_000)
    .run();

  const existing = await db
    .prepare(
      `SELECT a.id AS token, a.learning_phase, a.learning_slot, c.* FROM attempts a
       JOIN challenges c ON c.id = a.challenge_id
       JOIN challenge_datasets d ON d.id = c.dataset_id AND d.status = 'ACTIVE'
       WHERE a.user_id = ? AND a.status IN ('PREPARED', 'STARTED')
       ORDER BY a.prepared_at DESC LIMIT 1`,
    )
    .bind(actor.id)
    .first<ChallengeRow & { token: string; learning_phase: LearningPhase | null; learning_slot: number | null }>();

  if (existing) {
    return {
      token: existing.token,
      candles: JSON.parse(existing.visible_json),
      durationMs: 5000,
      learning: freeplay,
    };
  }

  const setupType: SetupType = Math.random() < 0.8 ? "CONTINUATION" : "REVERSAL";
  const challenge = await db
    .prepare(
      `SELECT c.* FROM challenges c
       JOIN challenge_datasets d ON d.id = c.dataset_id AND d.status = 'ACTIVE'
       WHERE c.setup_type = ? AND NOT EXISTS (
         SELECT 1 FROM attempts a WHERE a.user_id = ? AND a.challenge_id = c.id
       ) ORDER BY RANDOM() LIMIT 1`,
    )
    .bind(setupType, actor.id)
    .first<ChallengeRow>();
  const selected =
    challenge ||
    (await db
      .prepare(
        `SELECT c.* FROM challenges c
         JOIN challenge_datasets d ON d.id = c.dataset_id AND d.status = 'ACTIVE'
         ORDER BY RANDOM() LIMIT 1`,
      )
      .first<ChallengeRow>());
  if (!selected) throw new Error("Real market challenges are being prepared.");

  const token = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO attempts
      (id, user_id, challenge_id, status, prepared_at, difficulty_snapshot, learning_phase, learning_slot)
      VALUES (?, ?, ?, 'PREPARED', ?, ?, ?, ?)`,
    )
    .bind(
      token,
      actor.id,
      selected.id,
      Date.now(),
      selected.difficulty,
      "FREEPLAY",
      0,
    )
    .run();

  return {
    token,
    candles: JSON.parse(selected.visible_json),
    durationMs: 5000,
    learning: freeplay,
  };
}

export async function startChallenge(actor: Actor, token: string, sessionId?: string) {
  const db = database();
  const row = await db
    .prepare("SELECT status, expires_at FROM attempts WHERE id = ? AND user_id = ?")
    .bind(token, actor.id)
    .first<{ status: string; expires_at: number | null }>();
  if (!row) throw new Error("Challenge not found.");
  if (row.status === "RESOLVED") throw new Error("Challenge already resolved.");
  if (row.status === "STARTED" && row.expires_at) {
    return { attemptId: token, expiresAt: row.expires_at, serverNow: Date.now() };
  }
  const now = Date.now();
  const expiresAt = now + 5000;
  await db
    .prepare(
      `UPDATE attempts SET status = 'STARTED', started_at = ?, expires_at = ?
       WHERE id = ? AND user_id = ? AND status = 'PREPARED'`,
    )
    .bind(now, expiresAt, token, actor.id)
    .run();
  await trackEvent(actor.id, "challenge_started", { attemptId: token, sessionId });
  return { attemptId: token, expiresAt, serverNow: now };
}

export async function answerChallenge(actor: Actor, attemptId: string, choice: Side, sessionId?: string) {
  const db = database();
  const row = await db
    .prepare(
      `SELECT a.*, c.visible_json, c.future_json, c.correct_side, c.barrier_pct, c.hit_index, c.difficulty,
        c.setup_type, c.atr_pct, c.market_move_pct, c.clarity_score, c.rule_version
       FROM attempts a JOIN challenges c ON c.id = a.challenge_id
       WHERE a.id = ? AND a.user_id = ?`,
    )
    .bind(attemptId, actor.id)
    .first<Record<string, unknown>>();
  if (!row) throw new Error("Attempt not found.");
  if (row.result_json) {
    return {
      ...(JSON.parse(String(row.result_json)) as ChallengeResult),
      stats: await getStats(actor.id),
    };
  }
  const claimed = await db
    .prepare("UPDATE attempts SET status = 'SCORING' WHERE id = ? AND user_id = ? AND status = 'STARTED'")
    .bind(attemptId, actor.id)
    .run();
  if (!Number(claimed.meta.changes || 0)) {
    for (let retry = 0; retry < 5; retry += 1) {
      await new Promise((resolve) => setTimeout(resolve, 15));
      const completed = await db
        .prepare("SELECT result_json FROM attempts WHERE id = ? AND user_id = ?")
        .bind(attemptId, actor.id)
        .first<{ result_json: string | null }>();
      if (completed?.result_json) {
        return { ...(JSON.parse(completed.result_json) as ChallengeResult), stats: await getStats(actor.id) };
      }
    }
    throw new Error("Attempt is already being scored.");
  }

  const now = Date.now();
  const timedOut =
    choice === "TIMEOUT" || !row.expires_at || now > Number(row.expires_at);
  const effectiveChoice: Side = timedOut ? "TIMEOUT" : choice;
  const correctSide = row.correct_side as "BUY" | "SELL";
  const outcome = timedOut
    ? "TIMEOUT"
    : effectiveChoice === correctSide
      ? "CORRECT"
      : "WRONG";
  const profile = await db
    .prepare("SELECT * FROM profiles WHERE id = ?")
    .bind(actor.id)
    .first<Record<string, number | string>>();
  const previousStreak = Number(profile?.current_streak || 0);
  const nextStreak = outcome === "CORRECT" ? previousStreak + 1 : 0;
  const difficulty = row.difficulty as Difficulty;
  const xp = outcome === "CORRECT" ? xpForCorrect(difficulty, nextStreak) : 0;
  const totalXp = Number(profile?.total_xp || 0) + xp;
  const phase = (row.learning_phase || "FREEPLAY") as LearningPhase;
  const slot = Number(row.learning_slot || 0);
  const progress = phase === "FREEPLAY"
    ? learningProgress("FREEPLAY", 0)
    : await advanceProgress(actor.id, phase, slot, outcome);
  const result = resultForAttempt(row, effectiveChoice, outcome, nextStreak, totalXp, xp, progress);
  const resultJson = JSON.stringify(result);
  const monday = weekStartUtc();
  await db.batch([
    db
      .prepare(
        `UPDATE attempts SET status = 'RESOLVED', choice = ?, outcome = ?, pnl_pct = ?,
         xp_awarded = ?, result_json = ?, resolved_at = ?
         WHERE id = ? AND user_id = ? AND status = 'SCORING'`,
      )
      .bind(effectiveChoice, outcome, result.pnlPct, xp, resultJson, now, attemptId, actor.id),
    db
      .prepare(
        `UPDATE profiles SET total_xp = ?, current_streak = ?,
         longest_streak = MAX(longest_streak, ?) WHERE id = ?`,
      )
      .bind(totalXp, nextStreak, nextStreak, actor.id),
    db
      .prepare(
        `INSERT INTO weekly_scores (user_id, week_start, xp) VALUES (?, ?, ?)
         ON CONFLICT(user_id, week_start) DO UPDATE SET xp = xp + excluded.xp`,
      )
      .bind(actor.id, monday, xp),
  ]);
  await trackEvent(actor.id, effectiveChoice === "TIMEOUT" ? "timeout" : "choice_submitted", {
    attemptId,
    choice: effectiveChoice,
    outcome,
    phase,
    sessionId,
  });
  await updateAdaptiveBand(actor.id);
  return { ...result, stats: await getStats(actor.id) };
}

async function updateAdaptiveBand(actorId: string) {
  const rows = await database()
    .prepare(
      `SELECT outcome FROM attempts WHERE user_id = ? AND status = 'RESOLVED'
       ORDER BY resolved_at DESC LIMIT 10`,
    )
    .bind(actorId)
    .all<{ outcome: Outcome }>();
  if (rows.results.length < 10) return;
  const correct = rows.results.filter((row) => row.outcome === "CORRECT").length;
  const profile = await database()
    .prepare("SELECT skill_band, current_streak FROM profiles WHERE id = ?")
    .bind(actorId)
    .first<{ skill_band: Difficulty; current_streak: number }>();
  if (!profile) return;
  const order: Difficulty[] = ["EASY", "NORMAL", "HARD", "INSANE"];
  const index = order.indexOf(profile.skill_band);
  let next = profile.skill_band;
  if (correct >= 7 && Number(profile.current_streak) >= 3) next = order[Math.min(index + 1, order.length - 1)];
  else if (correct <= 4) next = order[Math.max(index - 1, 0)];
  if (next !== profile.skill_band) {
    await database().prepare("UPDATE profiles SET skill_band = ? WHERE id = ?").bind(next, actorId).run();
  }
}

export function assertChallengeImportAuthorized(request: Request) {
  const importEnv = env as unknown as {
    CHALLENGE_IMPORT_ENABLED?: string;
    CHALLENGE_IMPORT_TOKEN?: string;
  };
  const importToken = importEnv.CHALLENGE_IMPORT_TOKEN;
  if (importEnv.CHALLENGE_IMPORT_ENABLED !== "true" || !importToken) {
    throw new Error("IMPORT_DISABLED");
  }
  if (request.headers.get("authorization") !== `Bearer ${importToken}`) {
    throw new Error("IMPORT_UNAUTHORIZED");
  }
}

export async function importChallengeBatch(
  dataset: ChallengeDatasetDescriptor,
  challenges: ChallengeImportRecord[],
) {
  validateDatasetDescriptor(dataset);
  if (!Array.isArray(challenges) || challenges.length < 1 || challenges.length > 25) {
    throw new Error("Import batches must contain between 1 and 25 challenges.");
  }
  challenges.forEach(validateChallengeImport);
  if (new Set(challenges.map((challenge) => challenge.id)).size !== challenges.length) {
    throw new Error("Import batch contains duplicate challenge ids.");
  }
  if (challenges.some((challenge) => !dataset.allowlist.includes(challenge.privateSource.symbol))) {
    throw new Error("Challenge source is not in the dataset allowlist.");
  }
  await ensureGameDatabase();
  const db = database();
  const existing = await db
    .prepare(
      `SELECT status, expected_count, cutoff_month, allowlist_json, manifest_sha256,
        rule_version, history_count, future_count
       FROM challenge_datasets WHERE id = ?`,
    )
    .bind(dataset.id)
    .first<{
      status: string;
      expected_count: number;
      cutoff_month: string;
      allowlist_json: string;
      manifest_sha256: string;
      rule_version: string | null;
      history_count: number | null;
      future_count: number | null;
    }>();
  if (existing) {
    const descriptorMatches =
      existing.expected_count === dataset.expectedCount
      && existing.cutoff_month === dataset.cutoffMonth
      && existing.allowlist_json === JSON.stringify(dataset.allowlist)
      && existing.manifest_sha256 === dataset.manifestSha256
      && existing.rule_version === dataset.ruleVersion
      && existing.history_count === dataset.historyCount
      && existing.future_count === dataset.futureCount;
    if (existing.status !== "IMPORTING" || !descriptorMatches) {
      throw new Error("Dataset is not available for import.");
    }
  }
  const placeholders = challenges.map(() => "?").join(", ");
  const crossDataset = await db
    .prepare(
      `SELECT id FROM challenges
       WHERE id IN (${placeholders}) AND dataset_id != ? LIMIT 1`,
    )
    .bind(...challenges.map((challenge) => challenge.id), dataset.id)
    .first<{ id: string }>();
  if (crossDataset) {
    throw new Error(`Challenge id ${crossDataset.id} already belongs to another dataset.`);
  }

  const statements = [
    db
      .prepare(
        `INSERT OR IGNORE INTO challenge_datasets
        (id, status, expected_count, cutoff_month, allowlist_json, manifest_sha256,
         rule_version, history_count, future_count, created_at)
        VALUES (?, 'IMPORTING', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        dataset.id,
        dataset.expectedCount,
        dataset.cutoffMonth,
        JSON.stringify(dataset.allowlist),
        dataset.manifestSha256,
        dataset.ruleVersion,
        dataset.historyCount,
        dataset.futureCount,
        Date.now(),
      ),
  ];
  for (const challenge of challenges) {
    statements.push(
      db
        .prepare(
          `INSERT INTO challenges
          (id, dataset_id, visible_json, future_json, correct_side, difficulty, barrier_pct, hit_index,
           setup_type, atr_pct, market_move_pct, clarity_score, rule_version)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            visible_json = excluded.visible_json,
            future_json = excluded.future_json,
            correct_side = excluded.correct_side,
            difficulty = excluded.difficulty,
            barrier_pct = excluded.barrier_pct,
            hit_index = excluded.hit_index,
            setup_type = excluded.setup_type,
            atr_pct = excluded.atr_pct,
            market_move_pct = excluded.market_move_pct,
            clarity_score = excluded.clarity_score,
            rule_version = excluded.rule_version`,
        )
        .bind(
          challenge.id,
          dataset.id,
          JSON.stringify(challenge.visible),
          JSON.stringify(challenge.future),
          challenge.correctSide,
          challenge.difficulty,
          challenge.atrPct,
          9,
          challenge.setupType,
          challenge.atrPct,
          challenge.marketMovePct,
          challenge.clarityScore,
          challenge.ruleVersion,
        ),
      db.prepare("DELETE FROM challenge_source_files WHERE challenge_id = ?").bind(challenge.id),
      db
        .prepare(
          `INSERT INTO challenge_sources (challenge_id, symbol, interval, open_time_ms)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(challenge_id) DO UPDATE SET
             symbol = excluded.symbol,
             interval = excluded.interval,
             open_time_ms = excluded.open_time_ms`,
        )
        .bind(
          challenge.id,
          challenge.privateSource.symbol,
          challenge.privateSource.interval,
          challenge.privateSource.openTimeMs,
        ),
    );
    for (const file of challenge.privateSource.files) {
      statements.push(
        db
          .prepare(
            `INSERT INTO challenge_source_files (challenge_id, file_name, sha256)
             VALUES (?, ?, ?)`,
          )
          .bind(challenge.id, file.name, file.sha256),
      );
    }
  }
  for (let offset = 0; offset < statements.length; offset += 75) {
    await db.batch(statements.slice(offset, offset + 75));
  }
  const count = await db
    .prepare("SELECT COUNT(*) AS count FROM challenges WHERE dataset_id = ?")
    .bind(dataset.id)
    .first<{ count: number }>();
  return { datasetId: dataset.id, importedCount: Number(count?.count || 0) };
}

export async function activateChallengeDataset(datasetId: string) {
  await ensureGameDatabase();
  const db = database();
  const dataset = await db
    .prepare("SELECT * FROM challenge_datasets WHERE id = ?")
    .bind(datasetId)
    .first<Record<string, string | number>>();
  if (!dataset || dataset.status !== "IMPORTING") throw new Error("Dataset is not ready to activate.");
  const expectedCount = Number(dataset.expected_count);
  const count = await db
    .prepare("SELECT COUNT(*) AS count FROM challenges WHERE dataset_id = ?")
    .bind(datasetId)
    .first<{ count: number }>();
  if (Number(count?.count || 0) !== expectedCount) {
    throw new Error(`Dataset has ${Number(count?.count || 0)} of ${expectedCount} challenges.`);
  }
  const missingFiles = await db
    .prepare(
      `SELECT COUNT(*) AS count FROM challenges c
       WHERE c.dataset_id = ? AND NOT EXISTS (
         SELECT 1 FROM challenge_source_files f WHERE f.challenge_id = c.id
       )`,
    )
    .bind(datasetId)
    .first<{ count: number }>();
  if (Number(missingFiles?.count || 0) > 0) {
    throw new Error("Dataset source checksum validation is incomplete.");
  }
  const groups = await db
    .prepare(
      `SELECT s.interval, c.correct_side, c.setup_type, COUNT(*) AS count
       FROM challenges c JOIN challenge_sources s ON s.challenge_id = c.id
       WHERE c.dataset_id = ? GROUP BY s.interval, c.correct_side, c.setup_type`,
    )
    .bind(datasetId)
    .all<{ interval: string; correct_side: string; setup_type: string; count: number }>();
  const sourceSymbols = await db
    .prepare(
      `SELECT DISTINCT s.symbol FROM challenges c
       JOIN challenge_sources s ON s.challenge_id = c.id WHERE c.dataset_id = ?`,
    )
    .bind(datasetId)
    .all<{ symbol: string }>();
  const allowlist = JSON.parse(String(dataset.allowlist_json)) as string[];
  if (sourceSymbols.results.some(({ symbol }) => !allowlist.includes(symbol))) {
    throw new Error("Dataset contains a source outside its fixed allowlist.");
  }
  const expectedGroups: Record<string, number> = {
    "15m|BUY|CONTINUATION": 700, "15m|SELL|CONTINUATION": 700,
    "15m|BUY|REVERSAL": 175, "15m|SELL|REVERSAL": 175,
    "1h|BUY|CONTINUATION": 700, "1h|SELL|CONTINUATION": 700,
    "1h|BUY|REVERSAL": 175, "1h|SELL|REVERSAL": 175,
    "4h|BUY|CONTINUATION": 500, "4h|SELL|CONTINUATION": 500,
    "4h|BUY|REVERSAL": 125, "4h|SELL|REVERSAL": 125,
    "1d|BUY|CONTINUATION": 100, "1d|SELL|CONTINUATION": 100,
    "1d|BUY|REVERSAL": 25, "1d|SELL|REVERSAL": 25,
  };
  for (const [key, expected] of Object.entries(expectedGroups)) {
    const [interval, side, setupType] = key.split("|");
    const group = groups.results.find((item) => (
      item.interval === interval && item.correct_side === side && item.setup_type === setupType
    ));
    if (Number(group?.count || 0) !== expected) {
      throw new Error(`Dataset balance check failed for ${key}.`);
    }
  }
  const intervalMs = { "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 } as const;
  const sourceRows = await db
    .prepare(
      `SELECT s.symbol, s.interval, s.open_time_ms FROM challenges c
       JOIN challenge_sources s ON s.challenge_id = c.id
       WHERE c.dataset_id = ? ORDER BY s.symbol, s.interval, s.open_time_ms`,
    )
    .bind(datasetId)
    .all<{ symbol: string; interval: keyof typeof intervalMs; open_time_ms: number }>();
  const symbolCounts = new Map<string, number>();
  const lastSourceTime = new Map<string, number>();
  for (const source of sourceRows.results) {
    symbolCounts.set(source.symbol, (symbolCounts.get(source.symbol) || 0) + 1);
    if ((symbolCounts.get(source.symbol) || 0) > 300) throw new Error("Dataset symbol limit exceeded.");
    const key = `${source.symbol}|${source.interval}`;
    const previous = lastSourceTime.get(key);
    if (previous !== undefined && source.open_time_ms - previous < intervalMs[source.interval] * 30) {
      throw new Error("Dataset source windows overlap.");
    }
    lastSourceTime.set(key, source.open_time_ms);
  }

  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `UPDATE attempts SET status = 'CANCELLED', resolved_at = ?
         WHERE status IN ('PREPARED', 'STARTED') AND challenge_id IN
         (SELECT id FROM challenges WHERE dataset_id != ?)`,
      )
      .bind(now, datasetId),
    db
      .prepare("UPDATE challenge_datasets SET status = 'RETIRED' WHERE id != ? AND status = 'ACTIVE'")
      .bind(datasetId),
    db
      .prepare(
        `UPDATE challenge_datasets SET status = 'ACTIVE', activated_at = ?
         WHERE id = ? AND status = 'IMPORTING'`,
      )
      .bind(now, datasetId),
  ]);
  await db.prepare("PRAGMA optimize").run();
  return {
    datasetId,
    challengeCount: expectedCount,
    distribution: groups.results,
    activatedAt: now,
  };
}

export async function getStats(actorId: string): Promise<PlayerStats> {
  const db = database();
  const rows = await db
    .prepare(
      `SELECT choice, outcome, difficulty_snapshot AS difficulty
       FROM attempts WHERE user_id = ? AND status = 'RESOLVED'`,
    )
    .bind(actorId)
    .all<{ choice: Side; outcome: string; difficulty: Difficulty }>();
  const profile = await db
    .prepare("SELECT * FROM profiles WHERE id = ?")
    .bind(actorId)
    .first<Record<string, number>>();
  const stats = emptyStats();
  stats.played = rows.results.length;
  stats.correct = rows.results.filter((row) => row.outcome === "CORRECT").length;
  stats.timeouts = rows.results.filter((row) => row.outcome === "TIMEOUT").length;
  stats.accuracy = percentage(stats.correct, stats.played);
  for (const side of ["BUY", "SELL"] as const) {
    const subset = rows.results.filter((row) => row.choice === side);
    const accuracy = percentage(
      subset.filter((row) => row.outcome === "CORRECT").length,
      subset.length,
    );
    if (side === "BUY") stats.buyAccuracy = accuracy;
    else stats.sellAccuracy = accuracy;
  }
  for (const difficulty of DIFFICULTIES) {
    const subset = rows.results.filter((row) => row.difficulty === difficulty);
    stats.byDifficulty[difficulty] = {
      played: subset.length,
      accuracy: percentage(
        subset.filter((row) => row.outcome === "CORRECT").length,
        subset.length,
      ),
    };
  }
  stats.currentStreak = Number(profile?.current_streak || 0);
  stats.longestStreak = Number(profile?.longest_streak || 0);
  stats.totalXp = Number(profile?.total_xp || 0);
  stats.level = levelForXp(stats.totalXp);
  return stats;
}

export async function getProfile(actor: Actor): Promise<PlayerProfile> {
  const row = await database()
    .prepare("SELECT * FROM profiles WHERE id = ?")
    .bind(actor.id)
    .first<Record<string, string | number>>();
  const stats = await getStats(actor.id);
  const longest = Number(row?.longest_streak || 0);
  return {
    id: actor.id,
    handle: String(row?.handle || actor.handle),
    isGuest: Boolean(row?.is_guest),
    totalXp: Number(row?.total_xp || 0),
    level: levelForXp(Number(row?.total_xp || 0)),
    currentStreak: Number(row?.current_streak || 0),
    longestStreak: longest,
    skillBand: (row?.skill_band || "NORMAL") as Difficulty,
    achievements: [
      { name: "First call", detail: "Resolve your first chart", unlocked: stats.played >= 1 },
      { name: "On fire", detail: "Reach a 5 streak", unlocked: longest >= 5 },
      { name: "Unshaken", detail: "Reach a 10 streak", unlocked: longest >= 10 },
      { name: "Centurion", detail: "Play 100 charts", unlocked: stats.played >= 100 },
    ],
  };
}

export async function getLeaderboard(actorId: string): Promise<LeaderboardRow[]> {
  const rows = await database()
    .prepare(
      `SELECT p.id, p.handle, p.current_streak, w.xp
       FROM weekly_scores w JOIN profiles p ON p.id = w.user_id
       WHERE w.week_start = ? AND p.is_guest = 0
       ORDER BY w.xp DESC, p.current_streak DESC LIMIT 50`,
    )
    .bind(weekStartUtc())
    .all<{ id: string; handle: string; current_streak: number; xp: number }>();
  return rows.results.map((row, index) => ({
    rank: index + 1,
    handle: row.handle,
    weeklyXp: row.xp,
    streak: row.current_streak,
    isCurrentUser: row.id === actorId,
  }));
}

export function assertBetaReportAuthorized(request: Request) {
  const token = betaEnvironment().BETA_REPORT_TOKEN;
  if (!token || request.headers.get("authorization") !== `Bearer ${token}`) {
    throw new Error("REPORT_UNAUTHORIZED");
  }
}

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export async function getBetaReport() {
  const db = database();
  const participants = await db
    .prepare("SELECT * FROM learning_progress WHERE confidence_before IS NOT NULL")
    .all<LearningRow>();
  const attemptSummary = await db
    .prepare(
      `SELECT user_id, learning_phase, COUNT(*) AS played,
       SUM(CASE WHEN outcome = 'CORRECT' THEN 1 ELSE 0 END) AS correct,
       SUM(CASE WHEN outcome = 'TIMEOUT' THEN 1 ELSE 0 END) AS timeouts
       FROM attempts WHERE status = 'RESOLVED' AND learning_phase IS NOT NULL
       GROUP BY user_id, learning_phase`,
    )
    .all<{ user_id: string; learning_phase: LearningPhase; played: number; correct: number; timeouts: number }>();
  const eventSummary = await db
    .prepare("SELECT event_name, event_data, user_id, created_at FROM analytics_events")
    .all<{ event_name: string; event_data: string; user_id: string; created_at: number }>();
  const completed = participants.results.filter((row) => row.phase === "FREEPLAY");
  const pairedDeltas = completed.map((row) => {
    const diagnostic = attemptSummary.results.find((item) => item.user_id === row.user_id && item.learning_phase === "DIAGNOSTIC");
    const assessment = attemptSummary.results.find((item) => item.user_id === row.user_id && item.learning_phase === "ASSESSMENT");
    return percentage(Number(assessment?.correct || 0), Number(assessment?.played || 0))
      - percentage(Number(diagnostic?.correct || 0), Number(diagnostic?.played || 0));
  });
  const allAttempts = attemptSummary.results.reduce((total, row) => total + Number(row.played), 0);
  const allTimeouts = attemptSummary.results.reduce((total, row) => total + Number(row.timeouts), 0);
  const startedUsers = new Set(attemptSummary.results.filter((row) => Number(row.played) > 0).map((row) => row.user_id));
  const fiveCompleted = [...startedUsers].filter((userId) => (
    attemptSummary.results
      .filter((row) => row.user_id === userId)
      .reduce((total, row) => total + Number(row.played), 0)
  ) >= 5).length;
  const revealCount = eventSummary.results.filter((row) => row.event_name === "reveal_completed").length;
  const swipeCount = eventSummary.results.filter((row) => row.event_name === "next_swipe").length;
  const firstSessions = new Map<string, { createdAt: number; count: number }>();
  for (const event of eventSummary.results.filter((row) => row.event_name === "challenge_started")) {
    let sessionId = "unknown";
    try {
      sessionId = String((JSON.parse(event.event_data) as { sessionId?: string }).sessionId || "unknown");
    } catch {
      sessionId = "unknown";
    }
    const key = `${event.user_id}:${sessionId}`;
    const existing = firstSessions.get(key);
    if (existing) existing.count += 1;
    else firstSessions.set(key, { createdAt: event.created_at, count: 1 });
  }
  const firstSessionCounts = [...startedUsers].map((userId) => (
    [...firstSessions.entries()]
      .filter(([key]) => key.startsWith(`${userId}:`))
      .map(([, value]) => value)
      .sort((left, right) => left.createdAt - right.createdAt)[0]?.count || 0
  ));
  const helpfulRows = participants.results.filter((row) => row.explanation_helpfulness !== null);
  return {
    generatedAt: new Date().toISOString(),
    participants: participants.results.length,
    phaseCounts: {
      diagnostic: participants.results.filter((row) => row.phase === "DIAGNOSTIC").length,
      training: participants.results.filter((row) => row.phase === "TRAINING").length,
      assessment: participants.results.filter((row) => row.phase === "ASSESSMENT").length,
      complete: completed.length,
    },
    learning: {
      completers: completed.length,
      averageAccuracyDelta: pairedDeltas.length
        ? Number((pairedDeltas.reduce((total, value) => total + value, 0) / pairedDeltas.length).toFixed(1))
        : 0,
      conclusive: completed.length >= 10,
      targetMet: completed.length >= 10 && pairedDeltas.reduce((total, value) => total + value, 0) / completed.length >= 10,
    },
    guardrails: {
      firstFiveCompletionRate: percentage(fiveCompleted, startedUsers.size),
      medianFirstSessionChallenges: median(firstSessionCounts),
      nextSwipeRate: percentage(swipeCount, revealCount),
      timeoutRate: percentage(allTimeouts, allAttempts),
      explanationHelpfulRate: percentage(
        helpfulRows.filter((row) => Number(row.explanation_helpfulness) >= 4).length,
        helpfulRows.length,
      ),
    },
  };
}

export async function trackEvent(userId: string, eventName: string, data: object = {}) {
  await database()
    .prepare(
      `INSERT INTO analytics_events (id, user_id, event_name, event_data, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), userId, eventName, JSON.stringify(data), Date.now())
    .run();
}

function percentage(correct: number, total: number) {
  return total ? Number(((correct / total) * 100).toFixed(1)) : 0;
}
