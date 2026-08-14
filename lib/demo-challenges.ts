import type {
  Difficulty,
  NormalizedCandle,
  TradeSide,
} from "./game";

export type StoredChallenge = {
  id: string;
  visible: NormalizedCandle[];
  future: NormalizedCandle[];
  correctSide: TradeSide;
  difficulty: Difficulty;
  barrierPct: number;
  hitIndex: number;
};

function randomFactory(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

export function wilderAtr(
  candles: Array<{ o: number; h: number; l: number; c: number }>,
  period = 14,
) {
  const start = Math.max(1, candles.length - period);
  let total = 0;
  for (let index = start; index < candles.length; index += 1) {
    const candle = candles[index];
    const previousClose = candles[index - 1].c;
    total += Math.max(
      candle.h - candle.l,
      Math.abs(candle.h - previousClose),
      Math.abs(candle.l - previousClose),
    );
  }
  return total / Math.max(candles.length - start, 1);
}

export function makeDemoChallenge(seed: number): StoredChallenge {
  const random = randomFactory(seed * 991 + 17);
  const difficulty = (["EASY", "NORMAL", "HARD", "INSANE"] as const)[
    seed % 4
  ];
  const correctSide: TradeSide = seed % 2 === 0 ? "BUY" : "SELL";
  const raw: Array<{ o: number; h: number; l: number; c: number }> = [];
  let close = 100 + random() * 25;
  const drift = (seed % 3 - 1) * 0.035;

  for (let index = 0; index < 80; index += 1) {
    const open = close;
    const wave = Math.sin((index + seed) / (5 + (seed % 4))) * 0.1;
    close = Math.max(20, open + drift + wave + (random() - 0.5) * 0.72);
    const wick = 0.12 + random() * 0.26;
    raw.push({
      o: open,
      h: Math.max(open, close) + wick,
      l: Math.min(open, close) - wick * (0.7 + random() * 0.5),
      c: close,
    });
  }

  const entry = raw.at(-1)!.c;
  const atr = Math.max(wilderAtr(raw), entry * 0.0045);
  const hitIndex = 4 + (seed % 7);
  const direction = correctSide === "BUY" ? 1 : -1;
  const futureRaw: Array<{ o: number; h: number; l: number; c: number }> = [];

  for (let index = 0; index < 15; index += 1) {
    const open = close;
    if (index < hitIndex) {
      const progress = 0.82 * ((index + 1) / hitIndex);
      close = entry + direction * atr * progress;
    } else if (index === hitIndex) {
      close = entry + direction * atr * 1.025;
    } else {
      close = open + (random() - 0.48) * atr * 0.24;
    }
    const wick = atr * (index < hitIndex ? 0.025 : 0.07 + random() * 0.05);
    let high = Math.max(open, close) + wick;
    let low = Math.min(open, close) - wick;
    if (index === hitIndex) {
      if (correctSide === "BUY") high = Math.max(high, entry + atr * 1.02);
      else low = Math.min(low, entry - atr * 1.02);
    }
    futureRaw.push({ o: open, h: high, l: low, c: close });
  }

  const normalize = (
    candle: { o: number; h: number; l: number; c: number },
    index: number,
  ): NormalizedCandle => ({
    i: index,
    o: Number(((candle.o / entry) * 100).toFixed(5)),
    h: Number(((candle.h / entry) * 100).toFixed(5)),
    l: Number(((candle.l / entry) * 100).toFixed(5)),
    c: Number(((candle.c / entry) * 100).toFixed(5)),
  });

  return {
    id: `blind-${seed.toString().padStart(3, "0")}`,
    visible: raw.map(normalize),
    future: futureRaw.map((candle, index) => normalize(candle, index + 80)),
    correctSide,
    difficulty,
    barrierPct: Number(((atr / entry) * 100).toFixed(2)),
    hitIndex,
  };
}

export const DEMO_CHALLENGES = Array.from({ length: 32 }, (_, index) =>
  makeDemoChallenge(index + 1),
);
