import type {
  ChartAnnotation,
  ChartExplanation,
  NormalizedCandle,
  SetupType,
  TradeSide,
} from "./game";

const PLAY_HISTORY_COUNT = 30;
const ATR_PERIOD = 14;

function roundValue(value: number) {
  return Number(value.toFixed(5));
}

function ema(values: number[], period: number) {
  const multiplier = 2 / (period + 1);
  let current = values[0] ?? 0;
  for (let index = 1; index < values.length; index += 1) {
    current = values[index] * multiplier + current * (1 - multiplier);
  }
  return current;
}

function regression(values: number[]) {
  const count = values.length;
  const meanX = (count - 1) / 2;
  const meanY = values.reduce((total, value) => total + value, 0) / count;
  let numerator = 0;
  let denominator = 0;
  let totalVariance = 0;
  values.forEach((value, index) => {
    numerator += (index - meanX) * (value - meanY);
    denominator += (index - meanX) ** 2;
    totalVariance += (value - meanY) ** 2;
  });
  const slope = denominator ? numerator / denominator : 0;
  const intercept = meanY - slope * meanX;
  return {
    slope,
    start: intercept,
    end: intercept + slope * (count - 1),
    rSquared: denominator && totalVariance
      ? (numerator * numerator) / (denominator * totalVariance)
      : 0,
  };
}

export function wilderAtr(candles: NormalizedCandle[], period = ATR_PERIOD) {
  if (candles.length < period + 1) return 0;
  const ranges = candles.slice(1).map((candle, index) => {
    const previousClose = candles[index].c;
    return Math.max(
      candle.h - candle.l,
      Math.abs(candle.h - previousClose),
      Math.abs(candle.l - previousClose),
    );
  });
  let atr = ranges.slice(0, period).reduce((total, value) => total + value, 0) / period;
  for (const range of ranges.slice(period)) {
    atr = (atr * (period - 1) + range) / period;
  }
  return atr;
}

export function buildChartAnnotation(
  candles: NormalizedCandle[],
  setupType: SetupType = "CONTINUATION",
  correctSide?: TradeSide,
): ChartAnnotation | undefined {
  if (candles.length < PLAY_HISTORY_COUNT) return undefined;
  const history = candles.slice(-PLAY_HISTORY_COUNT);
  const recentTwenty = history.slice(-20);
  const last = history.at(-1)!;
  const atr = wilderAtr(history);
  if (!Number.isFinite(atr) || atr <= 0) return undefined;

  if (setupType === "REVERSAL") {
    const side = correctSide || (last.c <= recentTwenty[0].c ? "BUY" : "SELL");
    const reference = side === "BUY"
      ? Math.min(...recentTwenty.map((candle) => candle.l))
      : Math.max(...recentTwenty.map((candle) => candle.h));
    const firstTouch = recentTwenty.find((candle) => (
      side === "BUY"
        ? Math.abs(candle.l - reference) <= atr * 0.5
        : Math.abs(candle.h - reference) <= atr * 0.5
    )) ?? recentTwenty[0];
    return {
      kind: "ZONE",
      label: side === "BUY" ? "SUPPORT REVERSAL" : "RESISTANCE REVERSAL",
      startIndex: firstTouch.i,
      endIndex: last.i,
      low: roundValue(reference - atr * 0.12),
      high: roundValue(reference + atr * 0.12),
    };
  }

  const trend = regression(recentTwenty.map((candle) => candle.c));
  const side = correctSide || (trend.slope >= 0 ? "BUY" : "SELL");
  return {
    kind: "LINE",
    label: side === "BUY" ? "UPTREND" : "DOWNTREND",
    startIndex: recentTwenty[0].i,
    endIndex: last.i,
    startValue: roundValue(trend.start),
    endValue: roundValue(trend.end),
  };
}

export function buildChartExplanation(
  candles: NormalizedCandle[],
  annotation: ChartAnnotation | undefined,
  correctSide: TradeSide,
  marketMovePct = 0,
): ChartExplanation | undefined {
  if (!annotation || candles.length < PLAY_HISTORY_COUNT) return undefined;
  const history = candles.slice(-PLAY_HISTORY_COUNT);
  const recentTwenty = history.slice(-20);
  const closes = history.map((candle) => candle.c);
  const atr = wilderAtr(history);
  if (!Number.isFinite(atr) || atr <= 0) return undefined;
  const emaEight = ema(closes, 8);
  const emaTwentyOne = ema(closes, 21);
  const trend = regression(recentTwenty.map((candle) => candle.c));
  const direction = correctSide === "BUY" ? "higher" : "lower";
  const outcome = `The 10-candle close finished ${Math.abs(marketMovePct).toFixed(2)}% ${direction}.`;
  const caution = "This was a historical pattern, not a promise about the next chart.";

  if (annotation.kind === "ZONE") {
    const reference = correctSide === "BUY"
      ? Math.min(...recentTwenty.map((candle) => candle.l))
      : Math.max(...recentTwenty.map((candle) => candle.h));
    const touches = recentTwenty.filter((candle) => (
      correctSide === "BUY"
        ? Math.abs(candle.l - reference) <= atr * 0.5
        : Math.abs(candle.h - reference) <= atr * 0.5
    )).length;
    return {
      label: annotation.label,
      summary: correctSide === "BUY"
        ? "A clear downswing returned to a repeatedly tested support area."
        : "A clear upswing returned to a repeatedly tested resistance area.",
      outcome,
      directionalContext: `Price reversed from the highlighted area and closed ${direction}.`,
      evidence: [
        {
          name: "Level touches",
          value: String(touches),
          interpretation: "Repeated tests made the reaction area visible before the reveal.",
        },
        {
          name: "Zone distance",
          value: `${(Math.abs(history.at(-1)!.c - reference) / atr).toFixed(2)} ATR`,
          interpretation: "The final visible close sat close to the recent extreme.",
        },
      ],
      caution,
    };
  }

  return {
    label: annotation.label,
    summary: "The visible trend, moving-average order, and regression direction agreed.",
    outcome,
    directionalContext: `The revealed move continued ${direction} with the visible trend.`,
    evidence: [
      {
        name: "EMA8 vs EMA21",
        value: `${emaEight.toFixed(2)} / ${emaTwentyOne.toFixed(2)}`,
        interpretation: correctSide === "BUY"
          ? "The fast average was above the slow average."
          : "The fast average was below the slow average.",
      },
      {
        name: "20-candle trend",
        value: `${(Math.abs(trend.end - trend.start) / atr).toFixed(2)} ATR · R² ${trend.rSquared.toFixed(2)}`,
        interpretation: "The move had both size and directional consistency.",
      },
    ],
    caution,
  };
}
