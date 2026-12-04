"use client";

import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  buildMonotoneSplinePath,
  buildStackedBars,
  computeNiceCeiling,
  formatCurrency,
  formatTokens,
  pickXAxisTickIndices,
} from "@/lib/usage-chart-helpers";
import type { ProviderUsageSummary, TimeSeriesPoint, UsageMetricView } from "@/lib/usage-types";

export type UsageChartMode = "bars" | "trend";

export interface UsageChartProps {
  points: TimeSeriesPoint[];
  providers: ProviderUsageSummary[];
  metricView: UsageMetricView;
  chartMode: UsageChartMode;
  highlightedProvider: string | null;
  costLabel: string;
  tokensLabel: string;
  emptyLabel: string;
}

const CHART_HEIGHT = 204;
const PAD_TOP = 14;
const PAD_BOTTOM = 24;
const PAD_LEFT = 54;
const PAD_RIGHT = 12;
const FALLBACK_WIDTH = 680;

export const UsageChart = memo(function UsageChart({
  points,
  providers,
  metricView,
  chartMode,
  highlightedProvider,
  costLabel,
  tokensLabel,
  emptyLabel,
}: UsageChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const gradientId = useId();

  const [chartWidth, setChartWidth] = useState<number>(FALLBACK_WIDTH);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const hoverIndexRef = useRef<number | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const updateWidth = () => {
      const next = Math.round(el.clientWidth);
      if (next >= 240) {
        setChartWidth((prev) => (prev === next ? prev : next));
      }
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isCost = metricView === "cost";
  const plotWidth = Math.max(120, chartWidth - PAD_LEFT - PAD_RIGHT);
  const plotHeight = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;
  const baselineY = PAD_TOP + plotHeight;

  const providerMetaMap = useMemo(
    () => new Map(providers.map((p) => [p.provider, p])),
    [providers],
  );

  const geometry = useMemo(() => {
    if (points.length === 0) return null;

    const stackedBuckets = buildStackedBars(points, providers, isCost);
    const seriesValues = points.map((p, i) => {
      if (chartMode === "trend" && highlightedProvider) {
        const entry = Object.hasOwn(p.byProvider, highlightedProvider)
          ? p.byProvider[highlightedProvider]
          : undefined;
        return entry ? (isCost ? entry.cost : entry.tokens) : 0;
      }
      return Math.max(isCost ? p.totalCost : p.totalTokens, stackedBuckets[i]?.total ?? 0);
    });

    const rawMax = Math.max(...seriesValues, 0);
    const maxValue = computeNiceCeiling(rawMax, isCost);
    const formatVal = isCost ? formatCurrency : formatTokens;

    const bandWidth = plotWidth / points.length;
    const barWidth = Math.max(4, Math.min(28, bandWidth * 0.64));
    const stepX = points.length > 1 ? plotWidth / (points.length - 1) : 0;

    const barCols = stackedBuckets.map((bucket, idx) => {
      const cx = PAD_LEFT + bandWidth * (idx + 0.5);
      const x = cx - barWidth / 2;
      const toY = (v: number) => baselineY - (Math.min(maxValue, v) / maxValue) * plotHeight;
      const segRects = bucket.segments.map((seg, sIdx) => {
        const yTop = toY(seg.y1);
        const yBot = toY(seg.y0);
        return {
          provider: seg.provider,
          color: seg.color,
          y: yTop,
          height: Math.max(1, yBot - yTop),
          isTop: sIdx === bucket.segments.length - 1,
        };
      });
      if (segRects.length === 0 && bucket.total > 0) {
        const yTop = toY(bucket.total);
        segRects.push({
          provider: "__total__",
          color: "var(--accent)",
          y: yTop,
          height: Math.max(1, baselineY - yTop),
          isTop: true,
        });
      }
      return { cx, x, width: barWidth, bucket, segRects };
    });

    const trendCoords = seriesValues.map((val, idx) => {
      const x = points.length === 1 ? PAD_LEFT + plotWidth / 2 : PAD_LEFT + idx * stepX;
      const y = baselineY - (Math.min(maxValue, val) / maxValue) * plotHeight;
      return { x, y, val, point: points[idx] };
    });

    const spline = buildMonotoneSplinePath(trendCoords, baselineY);
    const trendStroke = highlightedProvider
      ? providerMetaMap.get(highlightedProvider)?.color ?? "var(--accent)"
      : "var(--accent)";

    const yTicks = [
      { y: baselineY, label: isCost ? "$0" : "0" },
      { y: PAD_TOP + plotHeight / 2, label: formatVal(maxValue / 2) },
      { y: PAD_TOP, label: formatVal(maxValue) },
    ];

    const maxXTicks = chartWidth < 460 ? 3 : 5;
    const xTickIndices = pickXAxisTickIndices(points.length, maxXTicks);
    const xTicks = xTickIndices.map((idx) => ({
      x: chartMode === "bars" ? barCols[idx].cx : trendCoords[idx].x,
      label: points[idx]?.label ?? "",
      isFirst: idx === 0,
      isLast: idx === points.length - 1 && points.length > 1,
    }));

    return {
      maxValue,
      bandWidth,
      barCols,
      trendCoords,
      spline,
      trendStroke,
      yTicks,
      xTicks,
    };
  }, [
    baselineY,
    chartMode,
    chartWidth,
    highlightedProvider,
    isCost,
    plotHeight,
    plotWidth,
    points,
    providerMetaMap,
    providers,
  ]);

  const setSafeHover = (next: number | null) => {
    if (hoverIndexRef.current === next) return;
    hoverIndexRef.current = next;
    setHoverIndex(next);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!geometry || !svgRef.current || points.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const scaleX = chartWidth / rect.width;
    const mouseX = (e.clientX - rect.left) * scaleX;

    let idx: number;
    if (chartMode === "bars") {
      idx = Math.floor((mouseX - PAD_LEFT) / geometry.bandWidth);
    } else if (points.length === 1) {
      idx = 0;
    } else {
      const stepX = plotWidth / (points.length - 1);
      idx = Math.round((mouseX - PAD_LEFT) / stepX);
    }
    const clamped = Math.max(0, Math.min(points.length - 1, idx));
    setSafeHover(clamped);
  };

  const handlePointerLeave = () => {
    setSafeHover(null);
  };

  const activeIndex = hoverIndex != null && hoverIndex < points.length ? hoverIndex : null;
  const activePoint = activeIndex != null ? points[activeIndex] : null;
  const activeCoord =
    activeIndex != null && geometry
      ? chartMode === "bars"
        ? {
            x: geometry.barCols[activeIndex].cx,
            y:
              geometry.barCols[activeIndex].segRects.at(-1)?.y ??
              baselineY,
          }
        : {
            x: geometry.trendCoords[activeIndex].x,
            y: geometry.trendCoords[activeIndex].y,
          }
      : null;

  const activeProvidersList = useMemo(() => {
    if (!activePoint) return [];
    return Object.entries(activePoint.byProvider)
      .filter(([, data]) => (isCost ? data.cost > 0 : data.tokens > 0))
      .sort(([, a], [, b]) => (isCost ? b.cost - a.cost : b.tokens - a.tokens));
  }, [activePoint, isCost]);

  const tooltipLeftPct = activeCoord ? (activeCoord.x / chartWidth) * 100 : 50;
  const tooltipTransform =
    tooltipLeftPct > 74
      ? "translate(-96%, -108%)"
      : tooltipLeftPct < 24
        ? "translate(-4%, -108%)"
        : "translate(-50%, -108%)";

  return (
    <div ref={containerRef} className="usage-chart-canvas">
      {!geometry ? (
        <div className="usage-chart-empty">{emptyLabel}</div>
      ) : (
        <svg
          ref={svgRef}
          viewBox={`0 0 ${chartWidth} ${CHART_HEIGHT}`}
          className="usage-chart-svg"
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={geometry.trendStroke} stopOpacity="0.24" />
              <stop offset="100%" stopColor={geometry.trendStroke} stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {geometry.yTicks.map((tick, i) => (
            <g key={i}>
              <line
                x1={PAD_LEFT}
                y1={tick.y}
                x2={chartWidth - PAD_RIGHT}
                y2={tick.y}
                stroke="var(--border)"
                strokeOpacity={i === 0 ? "0.9" : "0.55"}
                strokeDasharray={i === 0 ? undefined : "3 3"}
                strokeWidth="1"
              />
              <text
                x={PAD_LEFT - 8}
                y={tick.y + 3}
                textAnchor="end"
                fill="var(--text-dim)"
                fontSize="10"
                fontFamily="var(--font-mono, monospace)"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {geometry.xTicks.map((tick, i) => (
            <text
              key={i}
              x={tick.x}
              y={CHART_HEIGHT - 5}
              textAnchor={tick.isFirst ? "start" : tick.isLast ? "end" : "middle"}
              fill="var(--text-dim)"
              fontSize="10"
            >
              {tick.label}
            </text>
          ))}

          {chartMode === "bars" && activeIndex != null && geometry.barCols[activeIndex] && (
            <rect
              x={PAD_LEFT + activeIndex * geometry.bandWidth}
              y={PAD_TOP}
              width={geometry.bandWidth}
              height={plotHeight}
              fill="var(--bg-subtle)"
              opacity="0.7"
              rx="3"
              pointerEvents="none"
            />
          )}

          {chartMode === "bars" ? (
            <g>
              {geometry.barCols.map((col, idx) => (
                <g key={col.bucket.date || idx}>
                  {col.segRects.map((seg) => {
                    const dimmed =
                      highlightedProvider !== null &&
                      seg.provider !== highlightedProvider &&
                      seg.provider !== "__total__";
                    return (
                      <rect
                        key={seg.provider}
                        x={col.x}
                        y={seg.y}
                        width={col.width}
                        height={seg.height}
                        rx={seg.isTop ? 2 : 0}
                        fill={seg.color}
                        opacity={dimmed ? 0.18 : 0.94}
                      />
                    );
                  })}
                </g>
              ))}
            </g>
          ) : (
            <g>
              {geometry.spline.areaPath && (
                <path d={geometry.spline.areaPath} fill={`url(#${gradientId})`} />
              )}
              {geometry.spline.linePath && (
                <path
                  d={geometry.spline.linePath}
                  fill="none"
                  stroke={geometry.trendStroke}
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {points.length === 1 && geometry.trendCoords[0] && (
                <circle
                  cx={geometry.trendCoords[0].x}
                  cy={geometry.trendCoords[0].y}
                  r="4"
                  fill={geometry.trendStroke}
                />
              )}
            </g>
          )}

          {chartMode === "trend" && activeCoord && (
            <g pointerEvents="none">
              <line
                x1={activeCoord.x}
                y1={PAD_TOP}
                x2={activeCoord.x}
                y2={baselineY}
                stroke="var(--text-dim)"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
              <circle
                cx={activeCoord.x}
                cy={activeCoord.y}
                r="4"
                fill="var(--bg-panel)"
                stroke={geometry.trendStroke}
                strokeWidth="2.5"
              />
            </g>
          )}
        </svg>
      )}

      {activePoint && activeCoord && (
        <div
          className="usage-chart-tooltip"
          style={{
            left: `${Math.max(4, Math.min(96, tooltipLeftPct))}%`,
            top: Math.max(44, activeCoord.y),
            transform: tooltipTransform,
          }}
        >
          <div className="usage-chart-tooltip-title">{activePoint.label}</div>
          <div className="usage-chart-tooltip-row">
            <span style={{ color: "var(--text-muted)" }}>
              {isCost ? costLabel : tokensLabel}
            </span>
            <span style={{ fontWeight: 600, color: "var(--text)" }}>
              {isCost ? formatCurrency(activePoint.totalCost) : formatTokens(activePoint.totalTokens)}
            </span>
          </div>
          {activeProvidersList.slice(0, 5).map(([providerId, data]) => {
            const meta = providerMetaMap.get(providerId);
            return (
              <div key={providerId} className="usage-chart-tooltip-sub">
                <span className="usage-chart-tooltip-prov">
                  <span
                    className="usage-provider-dot"
                    style={{
                      width: 6,
                      height: 6,
                      backgroundColor: meta?.color ?? "var(--text-dim)",
                    }}
                  />
                  <span>{meta?.name ?? providerId}</span>
                </span>
                <span style={{ color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>
                  {isCost ? formatCurrency(data.cost) : formatTokens(data.tokens)}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
