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
import { levelForXp, weekStartUtc, xpForCorrect } from "../lib/game";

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
