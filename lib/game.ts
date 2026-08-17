export type Side = "BUY" | "SELL" | "TIMEOUT";
export type TradeSide = Exclude<Side, "TIMEOUT">;
export type Difficulty = "EASY" | "NORMAL" | "HARD" | "INSANE";
export type Outcome = "CORRECT" | "WRONG" | "TIMEOUT";
export type LearningPhase = "DIAGNOSTIC" | "TRAINING" | "ASSESSMENT" | "FREEPLAY";
export type SetupType = "CONTINUATION" | "REVERSAL";

export type NormalizedCandle = {
  i: number;
  o: number;
  h: number;
  l: number;
  c: number;
};

export type ChartZoneAnnotation = {
  kind: "ZONE";
  label:
    | "SUPPORT REVERSAL"
    | "RESISTANCE REVERSAL"
    | "RANGE"
    | "RESISTANCE"
    | "SUPPORT";
  startIndex: number;
  endIndex: number;
  low: number;
  high: number;
};

export type ChartLineAnnotation = {
  kind: "LINE";
  label: "UPTREND" | "DOWNTREND" | "MOMENTUM";
  startIndex: number;
  endIndex: number;
  startValue: number;
  endValue: number;
};

export type ChartAnnotation = ChartZoneAnnotation | ChartLineAnnotation;

export type ExplanationEvidence = {
  name: string;
  value: string;
  interpretation: string;
};

export type ChartExplanation = {
  label: ChartAnnotation["label"];
  summary: string;
  outcome: string;
  directionalContext: string;
  evidence: ExplanationEvidence[];
  caution: string;
};

export type LearningProgress = {
  phase: LearningPhase;
  current: number;
  total: number | null;
  overallCompleted: number;
  overallTotal: number;
  coaching: boolean;
  programDay: number;
  dailyCompleted: number;
  dailyTarget: number | null;
  dayLocked: boolean;
  lockedUntil: number | null;
};

export type LearningScore = {
  played: number;
  correct: number;
  timeouts: number;
  accuracy: number;
};

export type LearningReport = {
  diagnostic: LearningScore;
  assessment: LearningScore;
  accuracyDelta: number;
  complete: boolean;
  confidenceBefore: number | null;
  confidenceAfter: number | null;
  explanationHelpfulness: number | null;
};

export type PreparedChallenge = {
  token: string;
  candles: NormalizedCandle[];
  durationMs: number;
  learning: LearningProgress;
};

export type ChallengeResult = {
  future: NormalizedCandle[];
  annotation?: ChartAnnotation;
  explanation?: ChartExplanation;
  learning: LearningProgress;
  learningReport?: LearningReport;
  setupType?: SetupType;
  marketMovePct?: number;
  correctSide: TradeSide;
  choice: Side;
  outcome: Outcome;
  hitIndex?: number;
  barrierPct?: number;
  pnlPct: number | null;
  difficulty: Difficulty;
  xpAwarded: number;
  streak: number;
  totalXp: number;
};

export type PlayerStats = {
  played: number;
  correct: number;
  accuracy: number;
  buyAccuracy: number;
  sellAccuracy: number;
  timeouts: number;
  currentStreak: number;
  longestStreak: number;
  totalXp: number;
  level: number;
  byDifficulty: Record<Difficulty, { played: number; accuracy: number }>;
};

export type PlayerProfile = {
  id: string;
  handle: string;
  isGuest: boolean;
  totalXp: number;
  level: number;
  currentStreak: number;
  longestStreak: number;
  skillBand: Difficulty;
  achievements: Array<{ name: string; detail: string; unlocked: boolean }>;
};

export type LeaderboardRow = {
  rank: number;
  handle: string;
  weeklyXp: number;
  streak: number;
  isCurrentUser: boolean;
};

export const DIFFICULTIES: Difficulty[] = [
  "EASY",
  "NORMAL",
  "HARD",
  "INSANE",
];

const BASE_XP: Record<Difficulty, number> = {
  EASY: 80,
  NORMAL: 100,
  HARD: 120,
  INSANE: 160,
};

export function xpForCorrect(difficulty: Difficulty, nextStreak: number) {
  return BASE_XP[difficulty] + Math.min(Math.max(nextStreak - 1, 0), 5) * 10;
}

export function levelForXp(totalXp: number) {
  return Math.floor(Math.max(totalXp, 0) / 1000) + 1;
}

export function finalCloseSide(entryClose: number, finalClose: number): TradeSide | null {
  if (!Number.isFinite(entryClose) || !Number.isFinite(finalClose) || finalClose === entryClose) return null;
  return finalClose > entryClose ? "BUY" : "SELL";
}

export function positionPnlPct(choice: Side, marketMovePct: number) {
  if (choice === "TIMEOUT" || !Number.isFinite(marketMovePct)) return null;
  return Number(((choice === "BUY" ? 1 : -1) * marketMovePct).toFixed(5));
}

export function emptyStats(): PlayerStats {
  return {
    played: 0,
    correct: 0,
    accuracy: 0,
    buyAccuracy: 0,
    sellAccuracy: 0,
    timeouts: 0,
    currentStreak: 0,
    longestStreak: 0,
    totalXp: 0,
    level: 1,
    byDifficulty: {
      EASY: { played: 0, accuracy: 0 },
      NORMAL: { played: 0, accuracy: 0 },
      HARD: { played: 0, accuracy: 0 },
      INSANE: { played: 0, accuracy: 0 },
    },
  };
}

export function weekStartUtc(now = new Date()) {
  const date = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const day = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() - ((day + 6) % 7));
  return date.toISOString().slice(0, 10);
}
