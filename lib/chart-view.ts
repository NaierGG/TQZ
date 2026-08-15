import type { NormalizedCandle } from "./game";

export const PLAY_HISTORY_COUNT = 50;
export const ANALYSIS_HISTORY_COUNT = 80;
export const FUTURE_CANDLE_COUNT = 15;

const LOGICAL_LEFT_PADDING = 2;
const LOGICAL_RIGHT_PADDING = 1;

export function chartHistory(
  candles: NormalizedCandle[],
  analysisMode: boolean,
) {
  const count = analysisMode ? ANALYSIS_HISTORY_COUNT : PLAY_HISTORY_COUNT;
  return candles.slice(-count);
}

export function chartLogicalRange(
  historyCount: number,
  futureCount = FUTURE_CANDLE_COUNT,
) {
  return {
    from: -LOGICAL_LEFT_PADDING,
    to: historyCount + futureCount + LOGICAL_RIGHT_PADDING,
  };
}

export function chartCutlineRight(
  historyCount: number,
  futureCount = FUTURE_CANDLE_COUNT,
) {
  const totalSlots =
    historyCount + futureCount + LOGICAL_LEFT_PADDING + LOGICAL_RIGHT_PADDING;
  const slotsAfterHistory = futureCount + LOGICAL_RIGHT_PADDING + 0.5;
  return (slotsAfterHistory / totalSlots) * 100;
}

export function revealedHitIndex(historyCount: number, hitIndex: number) {
  return historyCount + hitIndex;
}
