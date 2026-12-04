import type { TimeSeriesPoint } from "./usage-types";

export function formatTokens(count: number): string {
  if (count == null || Number.isNaN(count) || count === 0) return "0";
  if (count < 1000) return Math.round(count).toLocaleString("en-US");
  if (count < 1_000_000) {
    const k = count / 1000;
    return k % 1 === 0 ? `${k}K` : `${k.toFixed(1)}K`;
  }
  if (count < 1_000_000_000) {
    const m = count / 1_000_000;
    return m % 1 === 0 ? `${m}M` : `${m.toFixed(2)}M`;
  }
  const b = count / 1_000_000_000;
  return `${b.toFixed(2)}B`;
}

export function formatCurrency(amount: number): string {
  if (amount == null || Number.isNaN(amount) || amount === 0) return "$0.00";
  if (amount > 0 && amount < 0.01) {
    return `$${amount.toFixed(3)}`;
  }
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Round an axis upper bound up to a clean 1 / 2 / 2.5 / 5 × 10^n tick step. */
export function computeNiceCeiling(rawMax: number, isCost: boolean): number {
  const floor = isCost ? 0.01 : 100;
  const target = Number.isFinite(rawMax) && rawMax > floor ? rawMax : floor;
  const exponent = Math.floor(Math.log10(target));
  const magnitude = Math.pow(10, exponent);
  const normalized = target / magnitude;

  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
  const result = step * magnitude;
  return Math.max(floor, Number(result.toPrecision(12)));
}

/**
 * Fritsch-Carlson monotone cubic spline converted to SVG cubic Beziers.
 * Clamps control points inside `[0, baselineY]` so overshoot never crosses zero/floor.
 */
export function buildMonotoneSplinePath(
  points: ReadonlyArray<{ x: number; y: number }>,
  baselineY: number,
): { linePath: string; areaPath: string } {
  const n = points.length;
  if (n === 0) return { linePath: "", areaPath: "" };

  const clampY = (y: number) => Math.max(0, Math.min(baselineY, y));

  if (n === 1) {
    const p = points[0];
    const y = clampY(p.y);
    return {
      linePath: `M ${p.x.toFixed(2)} ${y.toFixed(2)}`,
      areaPath: "",
    };
  }

  const dx: number[] = new Array(n - 1);
  const slopes: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const h = points[i + 1].x - points[i].x;
    dx[i] = h;
    slopes[i] = h > 0 ? (clampY(points[i + 1].y) - clampY(points[i].y)) / h : 0;
  }

  const tangents: number[] = new Array(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (slopes[i - 1] + slopes[i]) / 2;
    }
  }

  // Enforce Fritsch-Carlson monotonicity constraint
  for (let i = 0; i < n - 1; i++) {
    if (slopes[i] === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const alpha = tangents[i] / slopes[i];
    const beta = tangents[i + 1] / slopes[i];
    const hyp = Math.hypot(alpha, beta);
    if (hyp > 3) {
      const scale = 3 / hyp;
      tangents[i] = scale * alpha * slopes[i];
      tangents[i + 1] = scale * beta * slopes[i];
    }
  }

  const first = points[0];
  let linePath = `M ${first.x.toFixed(2)} ${clampY(first.y).toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const segDx = dx[i] / 3;
    const cx1 = p0.x + segDx;
    const cy1 = clampY(clampY(p0.y) + tangents[i] * segDx);
    const cx2 = p1.x - segDx;
    const cy2 = clampY(clampY(p1.y) - tangents[i + 1] * segDx);
    linePath += ` C ${cx1.toFixed(2)} ${cy1.toFixed(2)}, ${cx2.toFixed(2)} ${cy2.toFixed(2)}, ${p1.x.toFixed(2)} ${clampY(p1.y).toFixed(2)}`;
  }

  const last = points[n - 1];
  const areaPath = `${linePath} L ${last.x.toFixed(2)} ${baselineY.toFixed(2)} L ${first.x.toFixed(2)} ${baselineY.toFixed(2)} Z`;
  return { linePath, areaPath };
}

export interface StackedBarSegment {
  provider: string;
  color: string;
  value: number;
  y0: number;
  y1: number;
}

export interface StackedBarBucket {
  date: string;
  label: string;
  total: number;
  segments: StackedBarSegment[];
}

export function buildStackedBars(
  points: ReadonlyArray<TimeSeriesPoint>,
  providerOrder: ReadonlyArray<{ provider: string; color: string }>,
  isCost: boolean,
): StackedBarBucket[] {
  const knownColors = new Map(providerOrder.map((p) => [p.provider, p.color]));

  return points.map((point) => {
    const segments: StackedBarSegment[] = [];
    const seen = new Set<string>();
    let cumulative = 0;

    const pushProvider = (provider: string, color: string) => {
      if (!Object.hasOwn(point.byProvider, provider)) return;
      const entry = point.byProvider[provider];
      const value = entry ? (isCost ? entry.cost : entry.tokens) : 0;
      if (!Number.isFinite(value) || value <= 0) return;
      const y0 = cumulative;
      cumulative += value;
      segments.push({ provider, color, value, y0, y1: cumulative });
      seen.add(provider);
    };

    for (const p of providerOrder) {
      pushProvider(p.provider, p.color);
    }
    for (const provider of Object.keys(point.byProvider)) {
      if (!seen.has(provider)) {
        pushProvider(provider, knownColors.get(provider) ?? "var(--accent)");
      }
    }

    const rawTotal = isCost ? point.totalCost : point.totalTokens;
    return {
      date: point.date,
      label: point.label,
      total: segments.length > 0 ? Math.max(cumulative, rawTotal) : rawTotal,
      segments,
    };
  });
}

export function pickXAxisTickIndices(length: number, maxTicks = 5): number[] {
  if (length <= 0) return [];
  if (length <= maxTicks) return Array.from({ length }, (_, idx) => idx);
  const clampedMax = Math.max(2, maxTicks);
  const out = new Set<number>([0]);
  for (let i = 1; i < clampedMax - 1; i++) {
    out.add(Math.round((i / (clampedMax - 1)) * (length - 1)));
  }
  out.add(length - 1);
  return Array.from(out).sort((a, b) => a - b);
}
