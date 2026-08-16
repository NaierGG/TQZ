import assert from "node:assert/strict";
import test from "node:test";
import {
  chartCutlineRight,
  chartHistory,
  chartLogicalRange,
  revealedHitIndex,
} from "../lib/chart-view";
import {
  validateChallengeImport,
  validateDatasetDescriptor,
  type ChallengeImportRecord,
} from "../lib/challenge-dataset";
import { buildChartAnnotation, buildChartExplanation, wilderAtr } from "../lib/chart-annotation";
import { levelForXp, weekStartUtc, xpForCorrect } from "../lib/game";
import {
  advanceLearningPhase,
  LEARNING_DAY_MS,
  learningProgress,
  measurementTarget,
} from "../lib/learning";
import { synchronizedRemainingMs } from "../lib/server-timer";

function challengeFixture(): ChallengeImportRecord {
  const visible = Array.from({ length: 80 }, (_, i) => ({
    i,
    o: 100,
    h: 100.25,
    l: 99.75,
    c: 100,
  }));
  const future = Array.from({ length: 15 }, (_, offset) => ({
    i: 80 + offset,
    o: 100,
    h: offset === 4 ? 101.1 : 100.25,
    l: 99.75,
    c: offset === 4 ? 101 : 100,
  }));
  return {
    id: "bc-0123456789abcdef01234567",
    visible,
    future,
    correctSide: "BUY",
    difficulty: "NORMAL",
    barrierPct: 1,
    hitIndex: 4,
    privateSource: {
      symbol: "BTCUSDT",
      interval: "1h",
      openTimeMs: 1_700_000_000_000,
      files: [{ name: "BTCUSDT-1h-2024-01.zip", sha256: "a".repeat(64) }],
    },
  };
}

function candlesFromCloses(closes: number[]) {
  return closes.map((close, index) => {
    const open = index ? closes[index - 1] : close - 0.4;
    return {
      i: index,
      o: open,
      h: Math.max(open, close) + 0.2,
      l: Math.min(open, close) - 0.2,
      c: close,
    };
  });
}

test("awards difficulty and capped streak XP", () => {
  assert.equal(xpForCorrect("EASY", 1), 80);
  assert.equal(xpForCorrect("NORMAL", 3), 120);
  assert.equal(xpForCorrect("HARD", 9), 170);
  assert.equal(xpForCorrect("INSANE", 1), 160);
  assert.equal(levelForXp(0), 1);
  assert.equal(levelForXp(2999), 3);
});

test("uses Monday 00:00 UTC for weekly scoring", () => {
  assert.equal(weekStartUtc(new Date("2026-08-14T12:00:00Z")), "2026-08-10");
});

test("uses 50 candles for play and all 80 candles for hold analysis", () => {
  const challenge = challengeFixture();
  const playHistory = chartHistory(challenge.visible, false);
  const analysisHistory = chartHistory(challenge.visible, true);

  assert.equal(playHistory.length, 50);
  assert.equal(analysisHistory.length, 80);
  assert.equal(playHistory.at(-1)?.i, analysisHistory.at(-1)?.i);
});

test("reserves 15 future slots and indexes a revealed hit after visible history", () => {
  assert.deepEqual(chartLogicalRange(50, 15), { from: -2, to: 66 });
  assert.equal(revealedHitIndex(50, 4), 54);
  assert.ok(chartCutlineRight(50, 15) > chartCutlineRight(80, 15));
});

test("validates a private real-data import without changing public candle shapes", () => {
  const challenge = challengeFixture();
  assert.doesNotThrow(() => validateChallengeImport(challenge));
  assert.equal(Object.hasOwn(challenge.visible[0], "symbol"), false);
  challenge.privateSource.files[0].name = "ETHUSDT-1h-2024-01.zip";
  assert.throws(() => validateChallengeImport(challenge), /filename/);
});

test("requires the complete balanced Binance dataset descriptor", () => {
  assert.doesNotThrow(() =>
    validateDatasetDescriptor({
      id: "binance-spot-2026-07-v1",
      expectedCount: 5_000,
      cutoffMonth: "2026-07",
      allowlist: Array.from({ length: 25 }, (_, index) => `ASSET${index}USDT`),
      manifestSha256: "b".repeat(64),
    }),
  );
  assert.throws(() =>
    validateDatasetDescriptor({
      id: "binance-spot-2026-07-v1",
      expectedCount: 1_000,
      cutoffMonth: "2026-07",
      allowlist: ["BTCUSDT"],
      manifestSha256: "b".repeat(64),
    }),
  );
});

test("builds a deterministic range annotation from normalized history", () => {
  const candles = Array.from({ length: 80 }, (_, index) => ({
    i: index,
    o: index % 2 ? 99.9 : 100.1,
    h: 100.5,
    l: 99.5,
    c: index % 2 ? 100.1 : 99.9,
  }));
  const first = buildChartAnnotation(candles);
  const second = buildChartAnnotation(candles);
  assert.deepEqual(first, second);
  assert.equal(first?.kind, "ZONE");
  assert.equal(first?.label, "RANGE");
  assert.equal(first?.startIndex, 68);
  assert.equal(first?.endIndex, 79);
  assert.ok(wilderAtr(candles) > 0);
});

test("keeps annotation coordinates inside the 50-candle public play window", () => {
  const candles = Array.from({ length: 80 }, (_, index) => {
    const close = 100 + index * 0.9;
    return { i: index, o: close - 0.45, h: close + 0.25, l: close - 0.7, c: close };
  });
  const annotation = buildChartAnnotation(candles);
  assert.ok(annotation);
  assert.ok(annotation.startIndex >= 30);
  assert.ok(annotation.endIndex <= 79);
  if (annotation.kind === "ZONE") {
    assert.ok(Number.isFinite(annotation.low));
    assert.ok(annotation.low < annotation.high);
  } else {
    assert.ok(Number.isFinite(annotation.startValue));
    assert.ok(Number.isFinite(annotation.endValue));
  }
});

test("classifies resistance, support, trend, and momentum fallbacks", () => {
  const rise = Array.from({ length: 80 }, (_, index) => 100 + index * 1.5);
  const fall = Array.from({ length: 80 }, (_, index) => 220 - index * 1.5);
  const pullback = Array.from({ length: 70 }, (_, index) => 100 + index * 1.5);
  for (let index = 0; index < 10; index += 1) pullback.push(pullback.at(-1)! - 1);
  const momentum = Array.from({ length: 70 }, (_, index) => 100 + index * 1.5);
  for (let index = 0; index < 9; index += 1) momentum.push(momentum.at(-1)! - 2);
  momentum.push(momentum.at(-1)! + 6);

  assert.equal(buildChartAnnotation(candlesFromCloses(rise))?.label, "RESISTANCE");
  assert.equal(buildChartAnnotation(candlesFromCloses(fall))?.label, "SUPPORT");
  assert.equal(buildChartAnnotation(candlesFromCloses(pullback))?.label, "UPTREND");
  assert.equal(buildChartAnnotation(candlesFromCloses(momentum))?.label, "MOMENTUM");
});

test("builds the same matched 10-call measurement mix for diagnostic and assessment", () => {
  for (const phase of ["DIAGNOSTIC", "ASSESSMENT"] as const) {
    const first = Array.from({ length: 10 }, (_, slot) => measurementTarget("guest:test", phase, slot));
    const second = Array.from({ length: 10 }, (_, slot) => measurementTarget("guest:test", phase, slot));
    assert.deepEqual(first, second);
    assert.equal(first.filter((target) => target.side === "BUY").length, 5);
    assert.equal(first.filter((target) => target.side === "SELL").length, 5);
    assert.deepEqual(
      Object.fromEntries(["EASY", "NORMAL", "HARD", "INSANE"].map((difficulty) => [
        difficulty,
        first.filter((target) => target.difficulty === difficulty).length,
      ])),
      { EASY: 3, NORMAL: 4, HARD: 2, INSANE: 1 },
    );
  }
});

test("advances through the 10-30-10 learning program", () => {
  assert.deepEqual(advanceLearningPhase("DIAGNOSTIC", 8), { phase: "DIAGNOSTIC", phaseIndex: 9 });
  assert.deepEqual(advanceLearningPhase("DIAGNOSTIC", 9), { phase: "TRAINING", phaseIndex: 0 });
  assert.deepEqual(advanceLearningPhase("TRAINING", 29), { phase: "ASSESSMENT", phaseIndex: 0 });
  assert.deepEqual(advanceLearningPhase("ASSESSMENT", 9), { phase: "FREEPLAY", phaseIndex: 0 });
  assert.equal(learningProgress("TRAINING", 0).overallCompleted, 10);
  assert.equal(learningProgress("FREEPLAY", 0).coaching, true);
});

test("spaces training across six practice days and assessment on day seven", () => {
  const startedAt = Date.UTC(2026, 7, 16, 0, 0, 0);
  const firstUnlockAt = startedAt + LEARNING_DAY_MS;
  const dayOneLimit = learningProgress("TRAINING", 5, {
    startedAt,
    nextUnlockAt: firstUnlockAt,
    now: startedAt + 1_000,
  });
  assert.equal(dayOneLimit.programDay, 1);
  assert.equal(dayOneLimit.dayLocked, true);
  assert.equal(dayOneLimit.dailyCompleted, 5);
  assert.equal(dayOneLimit.lockedUntil, firstUnlockAt);

  const dayTwo = learningProgress("TRAINING", 5, {
    startedAt,
    nextUnlockAt: firstUnlockAt,
    now: firstUnlockAt,
  });
  assert.equal(dayTwo.programDay, 2);
  assert.equal(dayTwo.dayLocked, false);
  assert.equal(dayTwo.dailyCompleted, 0);

  const assessmentDaySix = learningProgress("ASSESSMENT", 0, {
    startedAt,
    nextUnlockAt: startedAt + LEARNING_DAY_MS * 6,
    now: startedAt + LEARNING_DAY_MS * 5,
  });
  assert.equal(assessmentDaySix.dayLocked, true);
  assert.equal(assessmentDaySix.lockedUntil, startedAt + LEARNING_DAY_MS * 6);

  const assessmentDaySeven = learningProgress("ASSESSMENT", 0, {
    startedAt,
    nextUnlockAt: startedAt + LEARNING_DAY_MS * 6,
    now: startedAt + LEARNING_DAY_MS * 6,
  });
  assert.equal(assessmentDaySeven.programDay, 7);
  assert.equal(assessmentDaySeven.dayLocked, false);
});

test("uses server time and monotonic elapsed time for the five-second countdown", () => {
  assert.equal(synchronizedRemainingMs({
    serverNow: 1_000_000,
    expiresAt: 1_005_000,
    requestStartedAt: 10,
    responseReceivedAt: 410,
  }), 4_800);
  assert.equal(synchronizedRemainingMs({
    serverNow: 1_010_000,
    expiresAt: 1_005_000,
    requestStartedAt: 10,
    responseReceivedAt: 410,
  }), 0);
});

test("returns detailed evidence only from normalized visible candles", () => {
  const candles = Array.from({ length: 80 }, (_, index) => ({
    i: index,
    o: index % 2 ? 99.9 : 100.1,
    h: 100.5,
    l: 99.5,
    c: index % 2 ? 100.1 : 99.9,
  }));
  const explanation = buildChartExplanation(candles);
  assert.equal(explanation?.label, "RANGE");
  assert.equal(explanation?.evidence.length, 2);
  assert.match(explanation?.outcome || "", /upper ATR barrier/i);
  assert.match(explanation?.directionalContext || "", /direction-neutral/i);
  assert.match(explanation?.caution || "", /do not guarantee direction/i);
  assert.doesNotMatch(JSON.stringify(explanation), /BTC|USDT|interval|timestamp/i);
});
