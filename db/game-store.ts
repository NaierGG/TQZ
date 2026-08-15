import { env } from "cloudflare:workers";
import { cookies } from "next/headers";
import {
  DIFFICULTIES,
  emptyStats,
  levelForXp,
  weekStartUtc,
  xpForCorrect,
  type ChallengeResult,
  type Difficulty,
  type LeaderboardRow,
  type PlayerProfile,
  type PlayerStats,
  type Side,
} from "../lib/game";
import {
  DATASET_INTERVALS,
  validateChallengeImport,
  validateDatasetDescriptor,
  type ChallengeDatasetDescriptor,
  type ChallengeImportRecord,
} from "../lib/challenge-dataset";

const GUEST_COOKIE = "blind_chart_guest";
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
};

function database() {
  if (!env.DB) throw new Error("Blind Chart database is unavailable.");
  return env.DB;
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
        hit_index INTEGER NOT NULL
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
        resolved_at INTEGER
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
      db.prepare("CREATE INDEX IF NOT EXISTS attempts_user_idx ON attempts(user_id, resolved_at)"),
      db.prepare("CREATE INDEX IF NOT EXISTS attempts_challenge_idx ON attempts(user_id, challenge_id)"),
      db.prepare("CREATE INDEX IF NOT EXISTS challenges_dataset_difficulty_idx ON challenges(dataset_id, difficulty)"),
      db.prepare("CREATE INDEX IF NOT EXISTS challenge_sources_interval_idx ON challenge_sources(interval, challenge_id)"),
    ]);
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
    if (existingGuest) await mergeGuest(`guest:${existingGuest}`, actor.id);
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
  await database()
    .prepare(
      `INSERT OR IGNORE INTO profiles
      (id, handle, is_guest, total_xp, current_streak, longest_streak, skill_band, created_at)
      VALUES (?, ?, ?, 0, 0, 0, 'NORMAL', ?)`,
    )
    .bind(actor.id, actor.handle, actor.isGuest ? 1 : 0, Date.now())
    .run();
}

async function mergeGuest(guestId: string, accountId: string) {
  const db = database();
  const guest = await db
    .prepare("SELECT * FROM profiles WHERE id = ?")
    .bind(guestId)
    .first<Record<string, number>>();
  if (!guest) return;
  await db.batch([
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
    db.prepare("DELETE FROM profiles WHERE id = ?").bind(guestId),
  ]);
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

async function resolveExpired(actorId: string) {
  const now = Date.now();
  const expired = await database()
    .prepare(
      "SELECT id FROM attempts WHERE user_id = ? AND status = 'STARTED' AND expires_at < ?",
    )
    .bind(actorId, now)
    .all<{ id: string }>();
  if (!expired.results.length) return;
  await database().batch([
    ...expired.results.map(({ id }) =>
      database()
        .prepare(
          `UPDATE attempts SET status = 'RESOLVED', choice = 'TIMEOUT', outcome = 'TIMEOUT',
          xp_awarded = 0, resolved_at = ? WHERE id = ? AND status = 'STARTED'`,
        )
        .bind(now, id),
    ),
    database()
      .prepare("UPDATE profiles SET current_streak = 0 WHERE id = ?")
      .bind(actorId),
  ]);
}

export async function prepareChallenge(actor: Actor) {
  await resolveExpired(actor.id);
  const db = database();
  await db
    .prepare(
      "DELETE FROM attempts WHERE user_id = ? AND status = 'PREPARED' AND prepared_at < ?",
    )
    .bind(actor.id, Date.now() - 30_000)
    .run();

  const existing = await db
    .prepare(
      `SELECT a.id AS token, c.* FROM attempts a
       JOIN challenges c ON c.id = a.challenge_id
       JOIN challenge_datasets d ON d.id = c.dataset_id AND d.status = 'ACTIVE'
       WHERE a.user_id = ? AND a.status IN ('PREPARED', 'STARTED')
       ORDER BY a.prepared_at DESC LIMIT 1`,
    )
    .bind(actor.id)
    .first<ChallengeRow & { token: string }>();

  if (existing) {
    return {
      token: existing.token,
      candles: JSON.parse(existing.visible_json),
      durationMs: 5000,
    };
  }

  const profile = await db
    .prepare("SELECT skill_band FROM profiles WHERE id = ?")
    .bind(actor.id)
    .first<{ skill_band: Difficulty }>();
  const challenge = await db
    .prepare(
      `SELECT c.* FROM challenges c
       JOIN challenge_datasets d ON d.id = c.dataset_id AND d.status = 'ACTIVE'
       WHERE NOT EXISTS (
         SELECT 1 FROM attempts a WHERE a.user_id = ? AND a.challenge_id = c.id
       )
       ORDER BY CASE WHEN c.difficulty = ? THEN 0 ELSE 1 END, RANDOM()
       LIMIT 1`,
    )
    .bind(actor.id, profile?.skill_band || "NORMAL")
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
      (id, user_id, challenge_id, status, prepared_at, difficulty_snapshot)
      VALUES (?, ?, ?, 'PREPARED', ?, ?)`,
    )
    .bind(token, actor.id, selected.id, Date.now(), selected.difficulty)
    .run();

  return {
    token,
    candles: JSON.parse(selected.visible_json),
    durationMs: 5000,
  };
}

export async function startChallenge(actor: Actor, token: string) {
  const db = database();
  const row = await db
    .prepare("SELECT status, expires_at FROM attempts WHERE id = ? AND user_id = ?")
    .bind(token, actor.id)
    .first<{ status: string; expires_at: number | null }>();
  if (!row) throw new Error("Challenge not found.");
  if (row.status === "RESOLVED") throw new Error("Challenge already resolved.");
  if (row.status === "STARTED" && row.expires_at) {
    return { attemptId: token, expiresAt: row.expires_at };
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
  await trackEvent(actor.id, "challenge_started", { attemptId: token });
  return { attemptId: token, expiresAt };
}

export async function answerChallenge(actor: Actor, attemptId: string, choice: Side) {
  const db = database();
  const row = await db
    .prepare(
      `SELECT a.*, c.future_json, c.correct_side, c.barrier_pct, c.hit_index, c.difficulty
       FROM attempts a JOIN challenges c ON c.id = a.challenge_id
       WHERE a.id = ? AND a.user_id = ?`,
    )
    .bind(attemptId, actor.id)
    .first<Record<string, unknown>>();
  if (!row) throw new Error("Attempt not found.");
  if (row.result_json) return JSON.parse(String(row.result_json)) as ChallengeResult & { stats: PlayerStats };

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
  const barrierPct = Number(row.barrier_pct);
  const result: ChallengeResult = {
    future: JSON.parse(String(row.future_json)),
    correctSide,
    choice: effectiveChoice,
    outcome,
    hitIndex: Number(row.hit_index),
    barrierPct,
    pnlPct: timedOut ? null : outcome === "CORRECT" ? barrierPct : -barrierPct,
    difficulty,
    xpAwarded: xp,
    streak: nextStreak,
    totalXp,
  };
  const resultJson = JSON.stringify(result);
  const monday = weekStartUtc();
  await db.batch([
    db
      .prepare(
        `UPDATE attempts SET status = 'RESOLVED', choice = ?, outcome = ?, pnl_pct = ?,
         xp_awarded = ?, result_json = ?, resolved_at = ?
         WHERE id = ? AND user_id = ? AND status != 'RESOLVED'`,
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
  });
  return { ...result, stats: await getStats(actor.id) };
}

export function assertChallengeImportAuthorized(request: Request) {
  const importToken = (env as unknown as { CHALLENGE_IMPORT_TOKEN?: string })
    .CHALLENGE_IMPORT_TOKEN;
  if (!importToken) throw new Error("IMPORT_DISABLED");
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
      `SELECT status, expected_count, cutoff_month, allowlist_json, manifest_sha256
       FROM challenge_datasets WHERE id = ?`,
    )
    .bind(dataset.id)
    .first<{
      status: string;
      expected_count: number;
      cutoff_month: string;
      allowlist_json: string;
      manifest_sha256: string;
    }>();
  if (existing) {
    const descriptorMatches =
      existing.expected_count === dataset.expectedCount
      && existing.cutoff_month === dataset.cutoffMonth
      && existing.allowlist_json === JSON.stringify(dataset.allowlist)
      && existing.manifest_sha256 === dataset.manifestSha256;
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
        (id, status, expected_count, cutoff_month, allowlist_json, manifest_sha256, created_at)
        VALUES (?, 'IMPORTING', ?, ?, ?, ?, ?)`,
      )
      .bind(
        dataset.id,
        dataset.expectedCount,
        dataset.cutoffMonth,
        JSON.stringify(dataset.allowlist),
        dataset.manifestSha256,
        Date.now(),
      ),
  ];
  for (const challenge of challenges) {
    statements.push(
      db
        .prepare(
          `INSERT INTO challenges
          (id, dataset_id, visible_json, future_json, correct_side, difficulty, barrier_pct, hit_index)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            visible_json = excluded.visible_json,
            future_json = excluded.future_json,
            correct_side = excluded.correct_side,
            difficulty = excluded.difficulty,
            barrier_pct = excluded.barrier_pct,
            hit_index = excluded.hit_index`,
        )
        .bind(
          challenge.id,
          dataset.id,
          JSON.stringify(challenge.visible),
          JSON.stringify(challenge.future),
          challenge.correctSide,
          challenge.difficulty,
          challenge.barrierPct,
          challenge.hitIndex,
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
      `SELECT s.interval, c.correct_side, COUNT(*) AS count
       FROM challenges c JOIN challenge_sources s ON s.challenge_id = c.id
       WHERE c.dataset_id = ? GROUP BY s.interval, c.correct_side`,
    )
    .bind(datasetId)
    .all<{ interval: string; correct_side: string; count: number }>();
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
  const expectedPerGroup = expectedCount / (DATASET_INTERVALS.length * 2);
  for (const interval of DATASET_INTERVALS) {
    for (const side of ["BUY", "SELL"]) {
      const group = groups.results.find(
        (item) => item.interval === interval && item.correct_side === side,
      );
      if (Number(group?.count || 0) !== expectedPerGroup) {
        throw new Error(`Dataset balance check failed for ${interval} ${side}.`);
      }
    }
  }

  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `DELETE FROM attempts WHERE challenge_id IN
         (SELECT id FROM challenges WHERE dataset_id != ?)`,
      )
      .bind(datasetId),
    db.prepare("DELETE FROM weekly_scores"),
    db.prepare("DELETE FROM profiles WHERE id LIKE 'demo-%'"),
    db
      .prepare(
        `UPDATE profiles SET total_xp = 0, current_streak = 0, longest_streak = 0
         WHERE id NOT LIKE 'demo-%'`,
      ),
    db
      .prepare(
        `DELETE FROM challenge_source_files WHERE challenge_id IN
         (SELECT id FROM challenges WHERE dataset_id != ?)`,
      )
      .bind(datasetId),
    db
      .prepare(
        `DELETE FROM challenge_sources WHERE challenge_id IN
         (SELECT id FROM challenges WHERE dataset_id != ?)`,
      )
      .bind(datasetId),
    db.prepare("DELETE FROM challenges WHERE dataset_id != ?").bind(datasetId),
    db
      .prepare("UPDATE challenge_datasets SET status = 'RETIRED' WHERE id != ?")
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
