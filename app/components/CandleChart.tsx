"use client";

import { useEffect, useMemo, useRef } from "react";
import type { NormalizedCandle } from "../../lib/game";
import {
  chartCutlineRight,
  chartLogicalRange,
  revealedHitIndex,
} from "../../lib/chart-view";

type Props = {
  candles: NormalizedCandle[];
  historyCount: number;
  futureCount: number;
  interactive: boolean;
  showBarriers: boolean;
  barrierPct?: number;
  hitIndex?: number;
  onAnalysisModeChange: (active: boolean) => void;
};

export function CandleChart({
  candles,
  historyCount,
  futureCount,
  interactive,
  showBarriers,
  barrierPct = 0,
  hitIndex = -1,
  onAnalysisModeChange,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<Awaited<ReturnType<typeof buildChart>> | null>(null);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activePointersRef = useRef(new Set<number>());
  const analysisActiveRef = useRef(false);
  const latestPropsRef = useRef({
    candles,
    historyCount,
    futureCount,
    interactive,
    showBarriers,
    barrierPct,
    hitIndex,
  });
  const cutlineRight = useMemo(
    () => chartCutlineRight(historyCount, futureCount),
    [historyCount, futureCount],
  );

  useEffect(() => {
    let cancelled = false;
    if (!containerRef.current) return;
    buildChart(containerRef.current).then((chart) => {
      if (cancelled) {
        chart.destroy();
        return;
      }
      chartRef.current = chart;
      const latest = latestPropsRef.current;
      chart.update(
        latest.candles,
        latest.historyCount,
        latest.futureCount,
        latest.interactive,
        latest.showBarriers,
        latest.barrierPct,
        latest.hitIndex,
      );
    });
    return () => {
      cancelled = true;
      if (longPressRef.current) clearTimeout(longPressRef.current);
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    latestPropsRef.current = {
      candles,
      historyCount,
      futureCount,
      interactive,
      showBarriers,
      barrierPct,
      hitIndex,
    };
    chartRef.current?.update(
      candles,
      historyCount,
      futureCount,
      interactive,
      showBarriers,
      barrierPct,
      hitIndex,
    );
  }, [
    candles,
    historyCount,
    futureCount,
    interactive,
    showBarriers,
    barrierPct,
    hitIndex,
  ]);

  function beginLongPress(event: React.PointerEvent<HTMLDivElement>) {
    activePointersRef.current.add(event.pointerId);
    event.currentTarget.setPointerCapture(event.pointerId);
    if (interactive || activePointersRef.current.size > 1) return;
    longPressRef.current = setTimeout(() => {
      analysisActiveRef.current = true;
      onAnalysisModeChange(true);
      if (navigator.vibrate) navigator.vibrate(20);
    }, 250);
  }

  function finishPointer(event: React.PointerEvent<HTMLDivElement>) {
    activePointersRef.current.delete(event.pointerId);
    if (longPressRef.current) clearTimeout(longPressRef.current);
    longPressRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (analysisActiveRef.current && activePointersRef.current.size === 0) {
      analysisActiveRef.current = false;
      onAnalysisModeChange(false);
    }
  }

  return (
    <div
      className={`chart-shell ${interactive ? "is-interactive" : ""} ${
        !showBarriers ? "can-analyze" : ""
      }`}
      onPointerDown={beginLongPress}
      onPointerUp={finishPointer}
      onPointerCancel={finishPointer}
      style={{ "--cutline-right": `${cutlineRight}%` } as React.CSSProperties}
    >
      <div ref={containerRef} className="chart-canvas" aria-hidden="true" />
      <div className="chart-cutline" aria-hidden="true">
        <span />
      </div>
      {!interactive && !showBarriers ? (
        <div className="chart-hold-hint">HOLD TO ANALYZE</div>
      ) : null}
      {interactive && !showBarriers ? (
        <div className="analysis-badge"><span /> ANALYSIS</div>
      ) : null}
    </div>
  );
}

async function buildChart(container: HTMLDivElement) {
  const {
    createChart,
    CandlestickSeries,
    ColorType,
    CrosshairMode,
    LineStyle,
  } = await import("lightweight-charts");

  const chart = createChart(container, {
    width: container.clientWidth,
    height: container.clientHeight,
    layout: {
      background: { type: ColorType.Solid, color: "transparent" },
      textColor: "transparent",
      attributionLogo: false,
    },
    grid: {
      vertLines: { visible: false },
      horzLines: { visible: false },
    },
    rightPriceScale: { visible: false, borderVisible: false },
    leftPriceScale: { visible: false, borderVisible: false },
    timeScale: {
      visible: false,
      borderVisible: false,
      rightOffset: 0,
      fixLeftEdge: true,
      fixRightEdge: true,
      lockVisibleTimeRangeOnResize: true,
    },
    crosshair: {
      mode: CrosshairMode.Hidden,
      vertLine: { color: "rgba(217,255,67,.35)", labelVisible: false },
      horzLine: { color: "rgba(217,255,67,.35)", labelVisible: false },
    },
    handleScroll: false,
    handleScale: false,
  });
  const series = chart.addSeries(CandlestickSeries, {
    upColor: "#bff542",
    downColor: "#ff5168",
    borderUpColor: "#bff542",
    borderDownColor: "#ff5168",
    wickUpColor: "#d8fa81",
    wickDownColor: "#ff8493",
    priceLineVisible: false,
    lastValueVisible: false,
  });
  let priceLines: Array<{ remove: () => void }> = [];

  const resize = new ResizeObserver(([entry]) => {
    chart.applyOptions({
      width: Math.floor(entry.contentRect.width),
      height: Math.floor(entry.contentRect.height),
    });
  });
  resize.observe(container);

  return {
    update(
      nextCandles: NormalizedCandle[],
      historyCount: number,
      futureCount: number,
      interactive: boolean,
      showBarriers: boolean,
      barrierPct: number,
      hitIndex: number,
    ) {
      series.setData(
        nextCandles.map((candle) => ({
          time: (candle.i + 1) as import("lightweight-charts").UTCTimestamp,
          open: candle.o,
          high: candle.h,
          low: candle.l,
          close: candle.c,
        })),
      );
      chart.applyOptions({
        handleScroll: interactive
          ? { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true }
          : false,
        handleScale: interactive
          ? { axisPressedMouseMove: true, mouseWheel: true, pinch: true }
          : false,
        crosshair: {
          mode: interactive ? CrosshairMode.Magnet : CrosshairMode.Hidden,
        },
      });
      chart.timeScale().setVisibleLogicalRange(
        chartLogicalRange(historyCount, futureCount),
      );
      priceLines.forEach((line) => line.remove());
      priceLines = [];
      if (showBarriers) {
        const target = series.createPriceLine({
          price: 100 + barrierPct,
          color: "rgba(191,245,66,.45)",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
          title: "",
        });
        const stop = series.createPriceLine({
          price: 100 - barrierPct,
          color: "rgba(255,81,104,.42)",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
          title: "",
        });
        priceLines = [
          { remove: () => series.removePriceLine(target) },
          { remove: () => series.removePriceLine(stop) },
        ];
        const hitCandleIndex = revealedHitIndex(historyCount, hitIndex);
        if (nextCandles.length > hitCandleIndex) {
          const hitPrice = nextCandles[hitCandleIndex]?.c;
          if (hitPrice) {
            const hit = series.createPriceLine({
              price: hitPrice,
              color: "rgba(255,255,255,.7)",
              lineWidth: 2,
              lineStyle: LineStyle.Solid,
              axisLabelVisible: false,
              title: "HIT",
            });
            priceLines.push({ remove: () => series.removePriceLine(hit) });
          }
        }
      }
    },
    destroy() {
      resize.disconnect();
      chart.remove();
    },
  };
}
