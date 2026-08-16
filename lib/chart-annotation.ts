import type { ChartAnnotation, ChartExplanation, NormalizedCandle, TradeSide } from "./game";

const PLAY_HISTORY_COUNT = 50;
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

function normalizedPercent(delta: number, base: number) {
  return base ? `${delta >= 0 ? "+" : ""}${((delta / base) * 100).toFixed(2)}%` : "0.00%";
}

function regression(values: number[]) {
  const count = values.length;
  const meanX = (count - 1) / 2;
  const meanY = values.reduce((total, value) => total + value, 0) / count;
  let numerator = 0;
  let denominator = 0;
  values.forEach((value, index) => {
    numerator += (index - meanX) * (value - meanY);
    denominator += (index - meanX) ** 2;
  });
  const slope = denominator ? numerator / denominator : 0;
  const intercept = meanY - slope * meanX;
  return { slope, start: intercept, end: intercept + slope * (count - 1) };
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

export function buildChartAnnotation(candles: NormalizedCandle[]): ChartAnnotation | undefined {
  if (candles.length < PLAY_HISTORY_COUNT) return undefined;
  const history = candles.slice(-PLAY_HISTORY_COUNT);
  const atr = wilderAtr(history);
  if (!Number.isFinite(atr) || atr <= 0) return undefined;

  const recentTwelve = history.slice(-12);
  const bodyLow = Math.min(...recentTwelve.map((candle) => Math.min(candle.o, candle.c)));
  const bodyHigh = Math.max(...recentTwelve.map((candle) => Math.max(candle.o, candle.c)));
  if (bodyHigh - bodyLow <= atr * 4.5) {
    return {
      kind: "ZONE",
      label: "RANGE",
      startIndex: recentTwelve[0].i,
      endIndex: recentTwelve.at(-1)!.i,
      low: roundValue(bodyLow),
      high: roundValue(bodyHigh),
    };
  }

  const recentTwenty = history.slice(-20);
  const last = history.at(-1)!;
  const swingHigh = Math.max(...recentTwenty.map((candle) => candle.h));
  const swingLow = Math.min(...recentTwenty.map((candle) => candle.l));
  const bandHalfWidth = atr * 0.12;
  if (Math.abs(swingHigh - last.c) <= atr * 0.35) {
    const firstTouch = recentTwenty.find(
      (candle) => Math.abs(candle.h - swingHigh) <= atr * 0.35,
    ) ?? recentTwenty[0];
    return {
      kind: "ZONE",
      label: "RESISTANCE",
      startIndex: firstTouch.i,
      endIndex: last.i,
      low: roundValue(swingHigh - bandHalfWidth),
      high: roundValue(swingHigh + bandHalfWidth),
    };
  }
  if (Math.abs(last.c - swingLow) <= atr * 0.35) {
    const firstTouch = recentTwenty.find(
      (candle) => Math.abs(candle.l - swingLow) <= atr * 0.35,
    ) ?? recentTwenty[0];
    return {
      kind: "ZONE",
      label: "SUPPORT",
      startIndex: firstTouch.i,
      endIndex: last.i,
      low: roundValue(swingLow - bandHalfWidth),
      high: roundValue(swingLow + bandHalfWidth),
    };
  }

  const closes = history.map((candle) => candle.c);
  const trend = regression(recentTwenty.map((candle) => candle.c));
  const emaTwenty = ema(closes, 20);
  const emaFifty = ema(closes, 50);
  if ((emaTwenty > emaFifty && trend.slope > 0) || (emaTwenty < emaFifty && trend.slope < 0)) {
    return {
      kind: "LINE",
      label: trend.slope > 0 ? "UPTREND" : "DOWNTREND",
      startIndex: recentTwenty[0].i,
      endIndex: last.i,
      startValue: roundValue(trend.start),
      endValue: roundValue(trend.end),
    };
  }

  const momentumStart = history.at(-11)!;
  return {
    kind: "LINE",
    label: "MOMENTUM",
    startIndex: momentumStart.i,
    endIndex: last.i,
    startValue: roundValue(momentumStart.c),
    endValue: roundValue(last.c),
  };
}

export function buildChartExplanation(
  candles: NormalizedCandle[],
  annotation = buildChartAnnotation(candles),
  correctSide: TradeSide = "BUY",
): ChartExplanation | undefined {
  if (!annotation || candles.length < PLAY_HISTORY_COUNT) return undefined;
  const history = candles.slice(-PLAY_HISTORY_COUNT);
  const atr = wilderAtr(history);
  if (!Number.isFinite(atr) || atr <= 0) return undefined;
  const last = history.at(-1)!;
  const recentTwenty = history.slice(-20);
  const closes = history.map((candle) => candle.c);
  const emaTwenty = ema(closes, 20);
  const emaFifty = ema(closes, 50);
  const trend = regression(recentTwenty.map((candle) => candle.c));
  const caution = "Visible signals describe context; they do not guarantee direction.";
  const outcome = correctSide === "BUY"
    ? "The upper ATR barrier was reached first."
    : "The lower ATR barrier was reached first.";

  function directionalContext(label: ChartAnnotation["label"]) {
    if (label === "RANGE") {
      return "A range is direction-neutral. Its shape alone could not predict which side would break.";
    }
    if (label === "SUPPORT") {
      return correctSide === "BUY"
        ? "The bullish outcome held above the visible support area."
        : "The bearish outcome broke through the visible support area.";
    }
    if (label === "RESISTANCE") {
      return correctSide === "SELL"
        ? "The bearish outcome rejected the visible resistance area."
        : "The bullish outcome broke through the visible resistance area.";
    }
    if (label === "UPTREND") {
      return correctSide === "BUY"
        ? "The outcome aligned with the visible upward trend."
        : "The outcome moved against the visible upward trend.";
    }
    if (label === "DOWNTREND") {
      return correctSide === "SELL"
        ? "The outcome aligned with the visible downward trend."
        : "The outcome moved against the visible downward trend.";
    }
    const movedUp = annotation.kind === "LINE" && annotation.endValue >= annotation.startValue;
    const aligned = (movedUp && correctSide === "BUY") || (!movedUp && correctSide === "SELL");
    return aligned
      ? "The outcome aligned with the recent close-to-close momentum."
      : "The outcome reversed the recent close-to-close momentum.";
  }

  if (annotation.label === "RANGE") {
    const width = annotation.high - annotation.low;
    return {
      label: annotation.label,
      summary: "Recent candle bodies compressed inside a defined price box.",
      outcome,
      directionalContext: directionalContext(annotation.label),
      evidence: [
        {
          name: "12-body width",
          value: `${(width / atr).toFixed(2)} ATR`,
          interpretation: "At or below the 4.50 ATR range threshold.",
        },
        {
          name: "Box span",
          value: normalizedPercent(width, last.c),
          interpretation: "Measures the normalized distance between the box edges.",
        },
      ],
      caution,
    };
  }

  if (annotation.label === "RESISTANCE" || annotation.label === "SUPPORT") {
    const reference = annotation.label === "RESISTANCE"
      ? Math.max(...recentTwenty.map((candle) => candle.h))
      : Math.min(...recentTwenty.map((candle) => candle.l));
    const distance = Math.abs(reference - last.c);
    return {
      label: annotation.label,
      summary: `The latest close is testing a recent 20-candle ${annotation.label.toLowerCase()} area.`,
      outcome,
      directionalContext: directionalContext(annotation.label),
      evidence: [
        {
          name: "Close distance",
          value: `${(distance / atr).toFixed(2)} ATR`,
          interpretation: "Inside the 0.35 ATR proximity threshold.",
        },
        {
          name: "Zone width",
          value: `${((annotation.high - annotation.low) / atr).toFixed(2)} ATR`,
          interpretation: "A narrow reaction area around the recent extreme.",
        },
      ],
      caution,
    };
  }

  if (annotation.label === "UPTREND" || annotation.label === "DOWNTREND") {
    return {
      label: annotation.label,
      summary: "The moving-average order and 20-candle regression slope point the same way.",
      outcome,
      directionalContext: directionalContext(annotation.label),
      evidence: [
        {
          name: "EMA20 vs EMA50",
          value: `${emaTwenty.toFixed(2)} / ${emaFifty.toFixed(2)}`,
          interpretation: emaTwenty > emaFifty ? "Short trend is above the long trend." : "Short trend is below the long trend.",
        },
        {
          name: "20-candle slope",
          value: `${trend.slope >= 0 ? "+" : ""}${trend.slope.toFixed(3)}`,
          interpretation: trend.slope >= 0 ? "Regression rises per candle." : "Regression falls per candle.",
        },
      ],
      caution,
    };
  }

  const momentumStart = history.at(-11)!;
  return {
    label: annotation.label,
    summary: "No stronger structure qualified, so the recent 10-candle close direction is highlighted.",
    outcome,
    directionalContext: directionalContext(annotation.label),
    evidence: [
      {
        name: "10-candle move",
        value: normalizedPercent(last.c - momentumStart.c, momentumStart.c),
        interpretation: last.c >= momentumStart.c ? "Recent closes carried upward." : "Recent closes carried downward.",
      },
      {
        name: "Move vs ATR",
        value: `${(Math.abs(last.c - momentumStart.c) / atr).toFixed(2)} ATR`,
        interpretation: "Compares directional travel with recent volatility.",
      },
    ],
    caution,
  };
}
