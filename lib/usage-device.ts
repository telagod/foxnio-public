import { aggregateUsage, toLocalDateString, type UsageGroup } from "./usage-aggregate";
import { calculateCacheSavings, calculateUsageCost, resolveModelRates } from "./usage-rates";
import type { UsageGranularity, UsageRecord, UsageReport, UsageTimeRange } from "./usage-types";

interface DeviceUsage {
  transcriptsScanned: number;
  sessions: Array<{
    id: string;
    cwd: string;
    records: Array<Pick<UsageRecord,
      "timestamp" | "provider" | "model" | "input" | "output" | "reasoning" | "cacheRead" | "cacheWrite" | "totalTokens" | "cost"
    >>;
  }>;
}

/** Use the WebView's local calendar for both the request window and chart buckets. */
export function deviceUsageReport(
  { transcriptsScanned, sessions }: DeviceUsage,
  timeRange: UsageTimeRange,
  granularity: UsageGranularity,
  { startMs, endMs }: { startMs: number; endMs: number },
): UsageReport {
  const groupedRows: UsageGroup[] = [];
  for (const { cwd, records } of sessions) {
    for (const usage of records) {
      const { provider, model, timestamp } = usage;
      const rates = resolveModelRates(provider, model);
      const { cost, quality } = calculateUsageCost(usage, rates);
      groupedRows.push({
        dayDate: toLocalDateString(new Date(timestamp)),
        hostId: "local", project: cwd, provider, model, minTimestamp: timestamp, recordsCount: 1,
        cost, costQuality: quality, cacheSavings: calculateCacheSavings(usage, rates),
        totalTokens: usage.totalTokens, inputTokens: usage.input, outputTokens: usage.output,
        reasoningTokens: usage.reasoning, cacheReadTokens: usage.cacheRead, cacheWriteTokens: usage.cacheWrite,
      });
    }
  }
  return aggregateUsage({
    timeRange, granularity, startMs, endMs, startTime: endMs, groupedRows,
    hosts: [{ hostId: "local", label: "FOXNIO", state: "current", syncedAt: endMs }],
    distinctSessions: sessions.map(({ id, cwd }) => ({ hostId: "local", project: cwd, sessionId: id })),
    transcriptsScanned, transcriptsOutsideWindow: transcriptsScanned - sessions.length,
    projectBasename: (path) => path.slice(path.lastIndexOf("/") + 1),
  });
}
