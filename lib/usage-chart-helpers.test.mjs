import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMonotoneSplinePath,
  buildStackedBars,
  computeNiceCeiling,
  formatCurrency,
  formatTokens,
  pickXAxisTickIndices,
} from "./usage-chart-helpers.ts";

test("computeNiceCeiling snaps axis bounds to clean 1/2/2.5/5 steps", () => {
  assert.equal(computeNiceCeiling(0, true), 0.01);
  assert.equal(computeNiceCeiling(6.25, true), 10);
  assert.equal(computeNiceCeiling(2.1, true), 2.5);
  assert.equal(computeNiceCeiling(1420, false), 2000);
  assert.equal(computeNiceCeiling(4800, false), 5000);
});

test("buildMonotoneSplinePath clamps sharp spike curves strictly inside [0, baselineY]", () => {
  const baselineY = 160;
  // Zero -> peak (20) -> zero -> zero: naive cubic splines dip below baselineY = 160.
  const { linePath, areaPath } = buildMonotoneSplinePath(
    [
      { x: 0, y: 160 },
      { x: 100, y: 20 },
      { x: 200, y: 160 },
      { x: 300, y: 160 },
    ],
    baselineY,
  );
  assert.ok(linePath.startsWith("M 0.00 160.00"));
  assert.ok(areaPath.endsWith("L 0.00 160.00 Z"));

  // Check every y coordinate emitted in cubic control points lies in [0, baselineY].
  const coords = [...linePath.matchAll(/[MC]\s*([^C]*)/g)]
    .flatMap((m) => m[1].trim().split(/[,\s]+/).map(Number))
    .filter((_, idx) => idx % 2 === 1);
  assert.ok(coords.length >= 4);
  for (const y of coords) {
    assert.ok(y >= 0 && y <= baselineY, `spline control Y=${y} exceeded [0, ${baselineY}]`);
  }
});

test("buildStackedBars handles __proto__ provider safely and keeps provider rank ordering", () => {
  const byProvider = Object.create(null);
  byProvider.__proto__ = { cost: 3, tokens: 300 };
  byProvider.anthropic = { cost: 7, tokens: 700 };

  const bars = buildStackedBars(
    [
      {
        date: "2026-12-03",
        label: "Dec 3",
        totalCost: 10,
        totalTokens: 1000,
        byProvider,
      },
    ],
    [
      { provider: "anthropic", color: "#d97706" },
      { provider: "__proto__", color: "#64748b" },
    ],
    true,
  );

  assert.equal(bars.length, 1);
  assert.equal(bars[0].total, 10);
  assert.deepEqual(
    bars[0].segments.map((s) => [s.provider, s.y0, s.y1]),
    [
      ["anthropic", 0, 7],
      ["__proto__", 7, 10],
    ],
  );
});

test("pickXAxisTickIndices includes endpoints without exceeding maxTicks", () => {
  assert.deepEqual(pickXAxisTickIndices(0, 5), []);
  assert.deepEqual(pickXAxisTickIndices(3, 5), [0, 1, 2]);
  const indices = pickXAxisTickIndices(31, 5);
  assert.equal(indices.length, 5);
  assert.equal(indices[0], 0);
  assert.equal(indices.at(-1), 30);
});

test("formatTokens and formatCurrency format zero and large magnitudes cleanly", () => {
  assert.equal(formatTokens(0), "0");
  assert.equal(formatTokens(1500), "1.5K");
  assert.equal(formatTokens(2_500_000), "2.50M");
  assert.equal(formatCurrency(0), "$0.00");
  assert.equal(formatCurrency(0.004), "$0.004");
  assert.equal(formatCurrency(1234.5), "$1,234.50");
});
