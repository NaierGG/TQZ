import assert from "node:assert/strict";
import test from "node:test";
import { chartCutlineRight, chartHistory, chartLogicalRange, revealedHitIndex } from "../lib/chart-view";
import {
  CLEAR_DIRECTION_RULE_VERSION,
  validateChallengeImport,
  validateDatasetDescriptor,
  type ChallengeImportRecord,
} from "../lib/challenge-dataset";
import { buildChartAnnotation, buildChartExplanation, wilderAtr } from "../lib/chart-annotation";
import { finalCloseSide, levelForXp, positionPnlPct, weekStartUtc, xpForCorrect } from "../lib/game";
import { synchronizedRemainingMs } from "../lib/server-timer";

function challengeFixture(): ChallengeImportRecord {
  const visible = Array.from({ length: 80 }, (_, i) => ({ i, o: 100, h: 100.4, l: 99.6, c: 100 }));
  const future = Array.from({ length: 10 }, (_, offset) => {
    const previous = offset === 0 ? 100 : 100 + offset * 0.25;
    const close = 100 + (offset + 1) * 0.25;
    return { i: 80 + offset, o: previous, h: close + 0.1, l: previous - 0.1, c: close };
  });
  return {
    id: "bc-0123456789abcdef01234567",
    visible,
    future,
    correctSide: "BUY",
    difficulty: "NORMAL",
    setupType: "CONTINUATION",
    atrPct: 1,
    marketMovePct: 2.5,
    clarityScore: 90,
    ruleVersion: CLEAR_DIRECTION_RULE_VERSION,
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
    return { i: index, o: open, h: Math.max(open, close) + 0.2, l: Math.min(open, close) - 0.2, c: close };
  });
}

test("awards difficulty and capped streak XP", () => {
  assert.equal(xpForCorrect("EASY", 1), 80);
  assert.equal(xpForCorrect("NORMAL", 3), 120);
  assert.equal(xpForCorrect("HARD", 9), 170);
  assert.equal(levelForXp(2999), 3);
});

test("uses Monday 00:00 UTC for weekly scoring", () => {
  assert.equal(weekStartUtc(new Date("2026-08-14T12:00:00Z")), "2026-08-10");
});

test("scores the tenth close and actual long or short P&L", () => {
  assert.equal(finalCloseSide(100, 102.4), "BUY");
  assert.equal(finalCloseSide(100, 97.6), "SELL");
  assert.equal(finalCloseSide(100, 100), null);
  assert.equal(positionPnlPct("BUY", 2.4), 2.4);
  assert.equal(positionPnlPct("SELL", 2.4), -2.4);
  assert.equal(positionPnlPct("SELL", -2.4), 2.4);
  assert.equal(positionPnlPct("TIMEOUT", -2.4), null);
});

test("uses 30 candles for play and all 80 candles for hold analysis", () => {
  const challenge = challengeFixture();
  const playHistory = chartHistory(challenge.visible, false);
  const analysisHistory = chartHistory(challenge.visible, true);
  assert.equal(playHistory.length, 30);
  assert.equal(analysisHistory.length, 80);
  assert.equal(playHistory.at(-1)?.i, analysisHistory.at(-1)?.i);
});

test("reserves 10 future slots and maps reveal indexes after visible history", () => {
  assert.deepEqual(chartLogicalRange(30, 10), { from: -2, to: 41 });
  assert.equal(revealedHitIndex(30, 9), 39);
  assert.ok(chartCutlineRight(30, 10) > chartCutlineRight(80, 10));
});

test("validates clear final direction, persistence, efficiency, and adverse wick", () => {
  const challenge = challengeFixture();
  assert.doesNotThrow(() => validateChallengeImport(challenge));

  const tooSmall = structuredClone(challenge);
  tooSmall.marketMovePct = 1.2;
  tooSmall.future[9].c = 101.2;
  tooSmall.future[9].l = 101.1;
  assert.throws(() => validateChallengeImport(tooSmall), /clarity threshold/);

  const tooFewAligned = structuredClone(challenge);
  for (let index = 0; index < 4; index += 1) {
    tooFewAligned.future[index].c = 99.9;
    tooFewAligned.future[index].h = Math.max(tooFewAligned.future[index].o, 99.9) + 0.1;
    tooFewAligned.future[index].l = Math.min(tooFewAligned.future[index].o, 99.9) - 0.1;
  }
  assert.throws(() => validateChallengeImport(tooFewAligned), /persistent|efficient/);

  const adverseWick = structuredClone(challenge);
  adverseWick.future[3].l = 99;
  assert.throws(() => validateChallengeImport(adverseWick), /adverse wick/);
});

test("requires the exact v2 dataset descriptor", () => {
  const descriptor = {
    id: "binance-spot-2026-07-v2",
    expectedCount: 5_000,
    cutoffMonth: "2026-07",
    allowlist: Array.from({ length: 25 }, (_, index) => `ASSET${index}USDT`),
    manifestSha256: "b".repeat(64),
    ruleVersion: CLEAR_DIRECTION_RULE_VERSION,
    historyCount: 80 as const,
    futureCount: 10 as const,
  };
  assert.doesNotThrow(() => validateDatasetDescriptor(descriptor));
  assert.throws(() => validateDatasetDescriptor({ ...descriptor, id: "binance-spot-2026-07-v1" }));
});

test("builds only trend continuation and support/resistance reversal labels", () => {
  const rise = candlesFromCloses(Array.from({ length: 80 }, (_, index) => 100 + index * 0.5));
  const fall = candlesFromCloses(Array.from({ length: 80 }, (_, index) => 180 - index * 0.5));
  assert.equal(buildChartAnnotation(rise, "CONTINUATION", "BUY")?.label, "UPTREND");
  assert.equal(buildChartAnnotation(fall, "CONTINUATION", "SELL")?.label, "DOWNTREND");
  assert.equal(buildChartAnnotation(fall, "REVERSAL", "BUY")?.label, "SUPPORT REVERSAL");
  assert.equal(buildChartAnnotation(rise, "REVERSAL", "SELL")?.label, "RESISTANCE REVERSAL");
  assert.ok(wilderAtr(rise) > 0);
});

test("keeps annotation coordinates inside the 30-candle public play window", () => {
  const candles = candlesFromCloses(Array.from({ length: 80 }, (_, index) => 100 + index * 0.5));
  for (const setup of ["CONTINUATION", "REVERSAL"] as const) {
    const annotation = buildChartAnnotation(candles, setup, setup === "REVERSAL" ? "SELL" : "BUY");
    assert.ok(annotation);
    assert.ok(annotation.startIndex >= 50);
    assert.ok(annotation.endIndex <= 79);
  }
});

test("builds post-reveal evidence without source metadata", () => {
  const candles = candlesFromCloses(Array.from({ length: 80 }, (_, index) => 100 + index * 0.5));
  const annotation = buildChartAnnotation(candles, "CONTINUATION", "BUY");
  const explanation = buildChartExplanation(candles, annotation, "BUY", 2.5);
  assert.equal(explanation?.label, "UPTREND");
  assert.equal(explanation?.evidence.length, 2);
  assert.match(explanation?.outcome || "", /10-candle close/i);
  assert.doesNotMatch(JSON.stringify(explanation), /BTC|USDT|interval|timestamp/i);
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
