"use client";

import { useEffect, useMemo, useRef } from "react";
import type { ChartAnnotation, NormalizedCandle } from "../../lib/game";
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
  showOutcome: boolean;
  showAnnotation: boolean;
  annotation?: ChartAnnotation;
  barrierPct?: number;
  hitIndex?: number;
  marketMovePct?: number;
  onReady: () => void;
  onAnalysisModeChange: (active: boolean) => void;
};

export function CandleChart({
  candles,
  historyCount,
  futureCount,
  interactive,
  showBarriers,
  showOutcome,
  showAnnotation,
  annotation,
  barrierPct = 0,
  hitIndex = -1,
  marketMovePct,
  onReady,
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
    showOutcome,
    showAnnotation,
    annotation,
    barrierPct,
    hitIndex,
    marketMovePct,
    onReady,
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
        latest.showOutcome,
        latest.showAnnotation,
        latest.annotation,
        latest.barrierPct,
        latest.hitIndex,
        latest.marketMovePct,
      );
      requestAnimationFrame(() => latest.onReady());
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
      showOutcome,
      showAnnotation,
      annotation,
      barrierPct,
      hitIndex,
      marketMovePct,
      onReady,
    };
    chartRef.current?.update(
      candles,
      historyCount,
      futureCount,
      interactive,
      showBarriers,
      showOutcome,
      showAnnotation,
      annotation,
      barrierPct,
      hitIndex,
      marketMovePct,
    );
    requestAnimationFrame(() => onReady());
  }, [
    candles,
    historyCount,
    futureCount,
    interactive,
    showBarriers,
    showOutcome,
    showAnnotation,
    annotation,
    barrierPct,
    hitIndex,
    marketMovePct,
    onReady,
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
        !showBarriers && !showOutcome && !showAnnotation ? "can-analyze" : ""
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
      {!interactive && !showBarriers && !showOutcome && !showAnnotation ? (
        <div className="chart-hold-hint">HOLD TO ANALYZE</div>
      ) : null}
      {interactive && !showBarriers && !showOutcome && !showAnnotation ? (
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
    createSeriesMarkers,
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
      vertLine: { color: "rgba(61,255,80,.38)", labelVisible: false },
      horzLine: { color: "rgba(61,255,80,.38)", labelVisible: false },
    },
    handleScroll: false,
    handleScale: false,
  });
  const series = chart.addSeries(CandlestickSeries, {
    upColor: "#3dff50",
    downColor: "#ff3045",
    borderUpColor: "#3dff50",
    borderDownColor: "#ff3045",
    wickUpColor: "#72ff7f",
    wickDownColor: "#ff6c7c",
    priceLineVisible: false,
    lastValueVisible: false,
  });
  const outcomeMarkers = createSeriesMarkers(series, []);
  let priceLines: Array<{ remove: () => void }> = [];
  let annotationFrame = 0;
  let latestAnnotation: ChartAnnotation | undefined;
  let annotationVisible = false;
  const annotationLayer = document.createElement("div");
  annotationLayer.className = "chart-annotation-layer";
  annotationLayer.setAttribute("aria-hidden", "true");
  container.append(annotationLayer);

  function drawAnnotation() {
    cancelAnimationFrame(annotationFrame);
    annotationFrame = requestAnimationFrame(() => {
      annotationLayer.replaceChildren();
      if (!annotationVisible || !latestAnnotation) return;

      const startX = chart.timeScale().timeToCoordinate(
        (latestAnnotation.startIndex + 1) as import("lightweight-charts").UTCTimestamp,
      );
      const endX = chart.timeScale().timeToCoordinate(
        (latestAnnotation.endIndex + 1) as import("lightweight-charts").UTCTimestamp,
      );
      if (startX === null || endX === null) return;

      const label = document.createElement("span");
      label.className = "chart-annotation-label";
      label.textContent = latestAnnotation.label;

      if (latestAnnotation.kind === "ZONE") {
        const lowY = series.priceToCoordinate(latestAnnotation.low);
        const highY = series.priceToCoordinate(latestAnnotation.high);
        if (lowY === null || highY === null) return;
        const zone = document.createElement("div");
        zone.className = "chart-annotation-zone";
        const left = Math.min(startX, endX);
        const top = Math.min(lowY, highY);
        zone.style.left = `${left}px`;
        zone.style.top = `${top}px`;
        zone.style.width = `${Math.max(30, Math.abs(endX - startX))}px`;
        zone.style.height = `${Math.max(10, Math.abs(lowY - highY))}px`;
        label.style.left = `${left}px`;
        label.style.top = `${Math.max(7, top - 23)}px`;
        annotationLayer.append(zone, label);
        return;
      }

      const startY = series.priceToCoordinate(latestAnnotation.startValue);
      const endY = series.priceToCoordinate(latestAnnotation.endValue);
      if (startY === null || endY === null) return;
      const line = document.createElement("div");
      line.className = "chart-annotation-line";
      const deltaX = endX - startX;
      const deltaY = endY - startY;
      line.style.left = `${startX}px`;
      line.style.top = `${startY}px`;
      line.style.width = `${Math.hypot(deltaX, deltaY)}px`;
      line.style.transform = `rotate(${Math.atan2(deltaY, deltaX)}rad)`;
      label.style.left = `${Math.min(startX, endX)}px`;
      label.style.top = `${Math.max(7, Math.min(startY, endY) - 23)}px`;
      annotationLayer.append(line, label);
    });
  }

  const resize = new ResizeObserver(([entry]) => {
    chart.applyOptions({
      width: Math.floor(entry.contentRect.width),
      height: Math.floor(entry.contentRect.height),
    });
    drawAnnotation();
  });
  resize.observe(container);

  return {
    update(
      nextCandles: NormalizedCandle[],
      historyCount: number,
      futureCount: number,
      interactive: boolean,
      showBarriers: boolean,
      showOutcome: boolean,
      showAnnotation: boolean,
      annotation: ChartAnnotation | undefined,
      barrierPct: number,
      hitIndex: number,
      marketMovePct: number | undefined,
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
      latestAnnotation = annotation;
      annotationVisible = showAnnotation;
      drawAnnotation();
      priceLines.forEach((line) => line.remove());
      priceLines = [];
      outcomeMarkers.setMarkers([]);
      if (showBarriers) {
        const target = series.createPriceLine({
          price: 100 + barrierPct,
          color: "rgba(61,255,80,.5)",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
          title: "",
        });
        const stop = series.createPriceLine({
          price: 100 - barrierPct,
          color: "rgba(255,48,69,.5)",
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
      if (showOutcome) {
        const entry = series.createPriceLine({
          price: 100,
          color: "rgba(255,255,255,.28)",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
          title: "",
        });
        priceLines.push({ remove: () => series.removePriceLine(entry) });
        if (nextCandles.length >= historyCount + futureCount && Number.isFinite(marketMovePct)) {
          const finalCandle = nextCandles.at(-1)!;
          const finish = series.createPriceLine({
            price: 100 + Number(marketMovePct),
            color: "rgba(255,255,255,.82)",
            lineWidth: 2,
            lineStyle: LineStyle.Solid,
            axisLabelVisible: false,
            title: "CLOSE",
          });
          priceLines.push({ remove: () => series.removePriceLine(finish) });
          outcomeMarkers.setMarkers([{
            time: (finalCandle.i + 1) as import("lightweight-charts").UTCTimestamp,
            position: "inBar",
            color: "#ffffff",
            shape: "circle",
            text: "CLOSE",
            size: 1,
          }]);
        }
      }
    },
    destroy() {
      cancelAnimationFrame(annotationFrame);
      resize.disconnect();
      chart.remove();
    },
  };
}
