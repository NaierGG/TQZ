import { finalCloseSide, type Difficulty, type NormalizedCandle, type SetupType, type TradeSide } from "./game";

export const DATASET_INTERVALS = ["15m", "1h", "4h", "1d"] as const;
export type DatasetInterval = (typeof DATASET_INTERVALS)[number];
export const CLEAR_DIRECTION_RULE_VERSION = "clear-direction-v2";

export type ChallengeSourceFile = { name: string; sha256: string };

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
  setupType: SetupType;
  atrPct: number;
  marketMovePct: number;
  clarityScore: number;
  ruleVersion: typeof CLEAR_DIRECTION_RULE_VERSION;
  privateSource: PrivateChallengeSource;
};

export type ChallengeDatasetDescriptor = {
  id: string;
  expectedCount: number;
  cutoffMonth: string;
  allowlist: string[];
  manifestSha256: string;
  ruleVersion: typeof CLEAR_DIRECTION_RULE_VERSION;
  historyCount: 80;
  futureCount: 10;
};

const DIFFICULTIES = new Set<Difficulty>(["EASY", "NORMAL", "HARD"]);

function assertCandle(candle: NormalizedCandle, expectedIndex: number) {
  if (!candle || candle.i !== expectedIndex) throw new Error("Candle indexes must be contiguous.");
  const values = [candle.o, candle.h, candle.l, candle.c];
  if (!values.every(Number.isFinite)) throw new Error("Candle prices must be finite.");
  if (candle.l <= 0 || candle.h < Math.max(candle.o, candle.c) || candle.l > Math.min(candle.o, candle.c)) {
    throw new Error("Candle OHLC values are invalid.");
  }
}

function pathEfficiency(values: number[], start?: number) {
  const points = start === undefined ? values : [start, ...values];
  let path = 0;
  for (let index = 1; index < points.length; index += 1) {
    path += Math.abs(points[index] - points[index - 1]);
  }
  return path ? Math.abs(points.at(-1)! - points[0]) / path : 0;
}

export function validateDatasetDescriptor(value: ChallengeDatasetDescriptor) {
  if (!/^binance-spot-\d{4}-\d{2}-v2$/.test(value.id)) throw new Error("Dataset id is invalid.");
  if (value.expectedCount !== 5_000) throw new Error("Dataset must contain exactly 5,000 challenges.");
  if (!/^\d{4}-\d{2}$/.test(value.cutoffMonth)) throw new Error("Dataset cutoff month is invalid.");
  if (value.ruleVersion !== CLEAR_DIRECTION_RULE_VERSION || value.historyCount !== 80 || value.futureCount !== 10) {
    throw new Error("Dataset rule metadata is invalid.");
  }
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
  if (record.visible.length !== 80 || record.future.length !== 10) {
    throw new Error("Challenge must contain 80 visible and 10 future candles.");
  }
  record.visible.forEach((candle, index) => assertCandle(candle, index));
  record.future.forEach((candle, index) => assertCandle(candle, 80 + index));
  if (Math.abs(record.visible[79].c - 100) > 0.00001) throw new Error("Entry close must normalize to 100.");
  if (record.ruleVersion !== CLEAR_DIRECTION_RULE_VERSION) throw new Error("Challenge rule version is invalid.");
  if (!DIFFICULTIES.has(record.difficulty)) throw new Error("Difficulty is invalid.");
  if (!(["BUY", "SELL"] as string[]).includes(record.correctSide)) throw new Error("Correct side is invalid.");
  if (!(["CONTINUATION", "REVERSAL"] as string[]).includes(record.setupType)) throw new Error("Setup type is invalid.");
  if (!Number.isFinite(record.atrPct) || record.atrPct <= 0) throw new Error("ATR percentage is invalid.");
  if (!Number.isFinite(record.marketMovePct) || Math.abs(record.marketMovePct) < record.atrPct * 1.25 - 0.00006) {
    throw new Error("Market move is below the clarity threshold.");
  }
  if (!Number.isFinite(record.clarityScore) || record.clarityScore < 0 || record.clarityScore > 100) {
    throw new Error("Clarity score is invalid.");
  }

  const finalMove = record.future.at(-1)!.c - 100;
  const expectedSide = finalCloseSide(100, record.future.at(-1)!.c);
  if (expectedSide !== record.correctSide || Math.sign(finalMove) !== Math.sign(record.marketMovePct)) {
    throw new Error("Final close direction does not match the declared answer.");
  }
  if (Math.abs(finalMove - record.marketMovePct) > 0.00007) {
    throw new Error("Normalized final close does not match market move percentage.");
  }
  const sign = record.correctSide === "BUY" ? 1 : -1;
  const agreeingCloses = record.future.filter((candle) => sign * (candle.c - 100) > 0).length;
  if (agreeingCloses < 7) throw new Error("Future closes are not directionally persistent.");
  if (pathEfficiency(record.future.map((candle) => candle.c), 100) < 0.40 - 0.00001) {
    throw new Error("Future close path is not efficient enough.");
  }
  const adverse = Math.max(
    0,
    ...record.future.map((candle) => sign > 0 ? 100 - candle.l : candle.h - 100),
  );
  if (adverse > record.atrPct * 0.75 + 0.00006) throw new Error("Future has an excessive adverse wick.");
  if (record.setupType === "REVERSAL" && record.difficulty !== "HARD") {
    throw new Error("Reversal challenges must be HARD.");
  }
  if (record.setupType === "CONTINUATION" && !(["EASY", "NORMAL"] as string[]).includes(record.difficulty)) {
    throw new Error("Continuation difficulty is invalid.");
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
    if (!file.name.startsWith(expectedFilePrefix) || !/^[A-Z0-9]+-(15m|1h|4h|1d)-\d{4}-\d{2}\.zip$/.test(file.name)) {
      throw new Error("Private source filename is invalid.");
    }
    if (!/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error("Private source checksum is invalid.");
  }
}
