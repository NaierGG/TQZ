import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_CHALLENGES, makeDemoChallenge, wilderAtr } from "../lib/demo-challenges";
import {
  chartCutlineRight,
  chartHistory,
  chartLogicalRange,
  revealedHitIndex,
} from "../lib/chart-view";
import { levelForXp, weekStartUtc, xpForCorrect } from "../lib/game";

test("normalizes every blind window to a 100 close", () => {
  for (const challenge of DEMO_CHALLENGES) {
    assert.equal(challenge.visible.length, 80);
    assert.equal(challenge.future.length, 15);
    assert.equal(challenge.visible.at(-1)?.c, 100);
    assert.ok(challenge.visible.every((c) => c.h >= Math.max(c.o, c.c)));
    assert.ok(challenge.visible.every((c) => c.l <= Math.min(c.o, c.c)));
  }
});

test("the declared ATR barrier is first touched at the hit candle", () => {
  for (const challenge of DEMO_CHALLENGES) {
    const upper = 100 + challenge.barrierPct;
    const lower = 100 - challenge.barrierPct;
    challenge.future.slice(0, challenge.hitIndex).forEach((candle) => {
      assert.ok(candle.h < upper, `${challenge.id} reached BUY early`);
      assert.ok(candle.l > lower, `${challenge.id} reached SELL early`);
    });
    const hit = challenge.future[challenge.hitIndex];
    if (challenge.correctSide === "BUY") assert.ok(hit.h >= upper);
    else assert.ok(hit.l <= lower);
    assert.ok(!(hit.h >= upper && hit.l <= lower), `${challenge.id} touched both barriers`);
  }
});

test("computes Wilder-style true range over the requested tail", () => {
  const candles = [
    { o: 10, h: 12, l: 9, c: 11 },
    { o: 11, h: 13, l: 10, c: 12 },
    { o: 12, h: 12.5, l: 8, c: 9 },
  ];
  assert.equal(wilderAtr(candles, 2), 3.75);
});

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

test("demo generation is deterministic", () => {
  assert.deepEqual(makeDemoChallenge(17), makeDemoChallenge(17));
});

test("uses 50 candles for play and all 80 candles for hold analysis", () => {
  const challenge = makeDemoChallenge(7);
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
