import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";


const { UsageConfig } = await import("./UsageConfig.tsx");
const { deviceUsageReport } = await import("../lib/usage-device.ts");

test("on-device usage uses the shared monthly chart, pricing quality and per-project session counts", () => {
  const january = new Date(2026, 0, 31, 23, 45).getTime();
  const february = new Date(2026, 1, 1, 0, 15).getTime();
  const first = {
    provider: "demo", model: "unlisted-local-model", timestamp: january,
    input: 20, output: 7, reasoning: 4, cacheRead: 10, cacheWrite: 2, totalTokens: 39, cost: 0,
  };
  const report = deviceUsageReport({
    transcriptsScanned: 3,
    sessions: [
      { id: "a", cwd: "/workspace/demo", records: [first, { ...first, timestamp: february }] },
      { id: "b", cwd: "/workspace/demo", records: [{ ...first, timestamp: february, cost: 0.02 }] },
    ],
  }, "all", "monthly", { startMs: 0, endMs: february });
  assert.deepEqual(report.timeSeries.map((point) => [point.date, point.totalTokens]), [["2026-01", 39], ["2026-02", 78]]);
  assert.equal(report.summary.totalTokens, 117);
  assert.equal(report.summary.totalCost, 0.02);
  assert.equal(report.summary.reasoningTokens, 12);
  assert.equal(report.summary.cacheReadTokens, 30);
  assert.equal(report.summary.activeDays, 2);
  assert.equal(Math.round(report.summary.costQuality.unpriced), 67);
  assert.equal(report.modelBreakdown[0].recordsCount, 3);
  assert.equal(report.projectBreakdown[0].projectName, "demo");
  assert.equal(report.projectBreakdown[0].sessionsCount, 2);
  assert.equal(report.scanInfo.transcriptsOutsideWindow, 1);
});

test("UsageConfig renders static markup without crashing", () => {
  const html = renderToStaticMarkup(React.createElement(UsageConfig));
  assert.ok(html.length > 0);
  // Initial state renders the loading indicator
  assert.ok(html.includes("Loading usage analytics") || html.includes("Usage"));
});
