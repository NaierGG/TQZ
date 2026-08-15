import type { Difficulty, NormalizedCandle, TradeSide } from "./game";

export const DATASET_INTERVALS = ["15m", "1h", "4h", "1d"] as const;
export type DatasetInterval = (typeof DATASET_INTERVALS)[number];

export type ChallengeSourceFile = {
  name: string;
  sha256: string;
};

export type PrivateChallengeSource = {
  symbol: string;
  interval: DatasetInterval;
  openTimeMs: number;
  files: ChallengeSourceFile[];
};

export type ChallengeImportRecord = {
  id: string;
  visible: NormalizedCandle[];
  future: NormalizedCandle[];
  correctSide: TradeSide;
  difficulty: Difficulty;
  barrierPct: number;
  hitIndex: number;
  privateSource: PrivateChallengeSource;
};

export type ChallengeDatasetDescriptor = {
  id: string;
  expectedCount: number;
  cutoffMonth: string;
  allowlist: string[];
  manifestSha256: string;
};

const DIFFICULTIES = new Set<Difficulty>(["EASY", "NORMAL", "HARD", "INSANE"]);

function assertCandle(candle: NormalizedCandle, expectedIndex: number) {
  if (!candle || candle.i !== expectedIndex) throw new Error("Candle indexes must be contiguous.");
  const values = [candle.o, candle.h, candle.l, candle.c];
  if (!values.every(Number.isFinite)) throw new Error("Candle prices must be finite.");
  if (candle.l <= 0 || candle.h < Math.max(candle.o, candle.c) || candle.l > Math.min(candle.o, candle.c)) {
    throw new Error("Candle OHLC values are invalid.");
  }
}

export function validateDatasetDescriptor(value: ChallengeDatasetDescriptor) {
  if (!/^binance-spot-\d{4}-\d{2}-v\d+$/.test(value.id)) throw new Error("Dataset id is invalid.");
  if (value.expectedCount !== 5_000) throw new Error("Dataset must contain exactly 5,000 challenges.");
  if (!/^\d{4}-\d{2}$/.test(value.cutoffMonth)) throw new Error("Dataset cutoff month is invalid.");
  if (value.allowlist.length !== 25 || new Set(value.allowlist).size !== 25) {
    throw new Error("Dataset allowlist must contain 25 unique symbols.");
  }
  if (!value.allowlist.every((symbol) => /^[A-Z0-9]+USDT$/.test(symbol))) {
    throw new Error("Dataset allowlist contains an invalid symbol.");
  }
  if (!/^[a-f0-9]{64}$/.test(value.manifestSha256)) throw new Error("Manifest checksum is invalid.");
}

export function validateChallengeImport(record: ChallengeImportRecord) {
  if (!/^bc-[a-f0-9]{24}$/.test(record.id)) throw new Error("Challenge id is invalid.");
  if (record.visible.length !== 80 || record.future.length !== 15) {
    throw new Error("Challenge must contain 80 visible and 15 future candles.");
  }
  record.visible.forEach((candle, index) => assertCandle(candle, index));
  record.future.forEach((candle, index) => assertCandle(candle, 80 + index));
  if (Math.abs(record.visible[79].c - 100) > 0.00001) throw new Error("Entry close must normalize to 100.");
  if (!Number.isFinite(record.barrierPct) || record.barrierPct <= 0) throw new Error("Barrier is invalid.");
  if (!Number.isInteger(record.hitIndex) || record.hitIndex < 0 || record.hitIndex >= 15) {
    throw new Error("Hit index is invalid.");
  }
  if (!DIFFICULTIES.has(record.difficulty)) throw new Error("Difficulty is invalid.");
  if (!(["BUY", "SELL"] as string[]).includes(record.correctSide)) throw new Error("Correct side is invalid.");

  // Generated candles use 5 decimals while barrierPct uses 4. The largest
  // combined rounding drift is 0.000055; keep the tolerance below the next
  // distinct quoted level so an earlier near miss is not promoted to a hit.
  const epsilon = 0.00006;
  const upper = 100 + record.barrierPct;
  const lower = 100 - record.barrierPct;
  let firstHit = -1;
  let firstSide: TradeSide | null = null;
  for (let index = 0; index < record.future.length; index += 1) {
    const candle = record.future[index];
    const upperHit = candle.h + epsilon >= upper;
    const lowerHit = candle.l - epsilon <= lower;
    if (upperHit && lowerHit) throw new Error("Future candle reaches both barriers.");
    if (upperHit || lowerHit) {
      firstHit = index;
      firstSide = upperHit ? "BUY" : "SELL";
      break;
    }
  }
  if (firstHit !== record.hitIndex || firstSide !== record.correctSide) {
    throw new Error("Declared first barrier hit does not match future candles.");
  }

  const source = record.privateSource;
  if (!source || !/^[A-Z0-9]+USDT$/.test(source.symbol)) throw new Error("Private source symbol is invalid.");
  if (!(DATASET_INTERVALS as readonly string[]).includes(source.interval)) throw new Error("Private source interval is invalid.");
  if (!Number.isSafeInteger(source.openTimeMs) || source.openTimeMs <= 0) throw new Error("Private source time is invalid.");
  if (!Array.isArray(source.files) || source.files.length < 1) throw new Error("Private source files are required.");
  if (new Set(source.files.map((file) => file.name)).size !== source.files.length) {
    throw new Error("Private source files contain duplicates.");
  }
  const expectedFilePrefix = `${source.symbol}-${source.interval}-`;
  for (const file of source.files) {
    if (
      !file.name.startsWith(expectedFilePrefix)
      || !/^[A-Z0-9]+-(15m|1h|4h|1d)-\d{4}-\d{2}\.zip$/.test(file.name)
    ) {
      throw new Error("Private source filename is invalid.");
    }
    if (!/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error("Private source checksum is invalid.");
  }
}
