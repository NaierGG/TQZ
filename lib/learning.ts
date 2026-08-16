import type {
  Difficulty,
  LearningPhase,
  LearningProgress,
  TradeSide,
} from "./game";

export const LEARNING_PHASE_LENGTHS: Record<Exclude<LearningPhase, "FREEPLAY">, number> = {
  DIAGNOSTIC: 10,
  TRAINING: 30,
  ASSESSMENT: 10,
};

export const LEARNING_TOTAL = 50;
export const LEARNING_PROGRAM_DAYS = 7;
export const LEARNING_DAY_MS = 24 * 60 * 60 * 1000;
export const DAILY_TRAINING_CALLS = 5;

const MEASUREMENT_TARGETS: Array<{ difficulty: Difficulty; side: TradeSide }> = [
  { difficulty: "EASY", side: "BUY" },
  { difficulty: "EASY", side: "SELL" },
  { difficulty: "EASY", side: "BUY" },
  { difficulty: "NORMAL", side: "SELL" },
  { difficulty: "NORMAL", side: "BUY" },
  { difficulty: "NORMAL", side: "SELL" },
  { difficulty: "NORMAL", side: "BUY" },
  { difficulty: "HARD", side: "SELL" },
  { difficulty: "HARD", side: "BUY" },
  { difficulty: "INSANE", side: "SELL" },
];

function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function shuffledTargets(seed: string) {
  const targets = [...MEASUREMENT_TARGETS];
  let state = stableHash(seed) || 1;
  for (let index = targets.length - 1; index > 0; index -= 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const swapIndex = (state >>> 0) % (index + 1);
    [targets[index], targets[swapIndex]] = [targets[swapIndex], targets[index]];
  }
  return targets;
}

export function measurementTarget(userId: string, phase: "DIAGNOSTIC" | "ASSESSMENT", slot: number) {
  if (slot < 0 || slot >= MEASUREMENT_TARGETS.length) {
    throw new Error("Measurement slot is out of range.");
  }
  return shuffledTargets(`${userId}:${phase}`)[slot];
}

export function learningProgress(
  phase: LearningPhase,
  phaseIndex: number,
  schedule: { startedAt?: number; nextUnlockAt?: number | null; now?: number } = {},
): LearningProgress {
  const safeIndex = Math.max(0, phaseIndex);
  const now = schedule.now ?? Date.now();
  const startedAt = schedule.startedAt ?? now;
  const elapsedDays = Math.max(0, Math.floor((now - startedAt) / LEARNING_DAY_MS));
  const programDay = Math.min(LEARNING_PROGRAM_DAYS, elapsedDays + 1);
  const completedBefore = phase === "DIAGNOSTIC"
    ? 0
    : phase === "TRAINING"
      ? 10
      : phase === "ASSESSMENT"
        ? 40
        : 50;
  const total = phase === "FREEPLAY" ? null : LEARNING_PHASE_LENGTHS[phase];
  let dailyCompleted = 0;
  let dailyTarget: number | null = null;
  let lockedUntil: number | null = null;

  if (phase === "DIAGNOSTIC") {
    dailyCompleted = Math.min(safeIndex, LEARNING_PHASE_LENGTHS.DIAGNOSTIC);
    dailyTarget = LEARNING_PHASE_LENGTHS.DIAGNOSTIC;
  } else if (phase === "TRAINING") {
    const completedInBatch = safeIndex % DAILY_TRAINING_CALLS;
    dailyCompleted = schedule.nextUnlockAt && schedule.nextUnlockAt > now && safeIndex > 0 && completedInBatch === 0
      ? DAILY_TRAINING_CALLS
      : completedInBatch;
    dailyTarget = DAILY_TRAINING_CALLS;
    lockedUntil = schedule.nextUnlockAt ?? null;
  } else if (phase === "ASSESSMENT") {
    dailyCompleted = Math.min(safeIndex, LEARNING_PHASE_LENGTHS.ASSESSMENT);
    dailyTarget = LEARNING_PHASE_LENGTHS.ASSESSMENT;
    lockedUntil = schedule.nextUnlockAt ?? null;
  }

  return {
    phase,
    current: total === null ? safeIndex + 1 : Math.min(safeIndex + 1, total),
    total,
    overallCompleted: Math.min(completedBefore + safeIndex, LEARNING_TOTAL),
    overallTotal: LEARNING_TOTAL,
    coaching: phase === "TRAINING" || phase === "FREEPLAY",
    programDay,
    dailyCompleted,
    dailyTarget,
    dayLocked: lockedUntil !== null && lockedUntil > now,
    lockedUntil,
  };
}

export function advanceLearningPhase(phase: LearningPhase, phaseIndex: number) {
  if (phase === "FREEPLAY") return { phase, phaseIndex: phaseIndex + 1 };
  const nextIndex = phaseIndex + 1;
  if (nextIndex < LEARNING_PHASE_LENGTHS[phase]) return { phase, phaseIndex: nextIndex };
  if (phase === "DIAGNOSTIC") return { phase: "TRAINING" as const, phaseIndex: 0 };
  if (phase === "TRAINING") return { phase: "ASSESSMENT" as const, phaseIndex: 0 };
  return { phase: "FREEPLAY" as const, phaseIndex: 0 };
}

export function adaptiveDifficulty(current: Difficulty, roll: number): Difficulty {
  const order: Difficulty[] = ["EASY", "NORMAL", "HARD", "INSANE"];
  const index = order.indexOf(current);
  const lower = order[index - 1];
  const upper = order[index + 1];
  if (roll < 0.15 && lower) return lower;
  if (roll >= 0.85 && upper) return upper;
  return current;
}
