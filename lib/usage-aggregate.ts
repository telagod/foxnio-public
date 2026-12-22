import { getProviderColor, getProviderDisplayName } from "./usage-rates";
import type {
  DayUsageSummary,
  HostUsageStatus,
  HostUsageSummary,
  ModelUsageSummary,
  ProjectUsageSummary,
  ProviderUsageSummary,
  TimeSeriesPoint,
  UsageGranularity,
  UsageReport,
  UsageSummary,
  UsageTimeRange,
} from "./usage-types";

/**
 * Format a Date object to "YYYY-MM-DD" in local time.
 */
export function toLocalDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Format a Date object to "YYYY-MM" in local time.
 */
export function toLocalMonthString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Format date for short chart axis label: e.g. "Aug 3" or "2026-08".
 */
export function formatChartDateLabel(dateStr: string, isMonthly: boolean): string {
  if (isMonthly) {
    const parts = dateStr.split("-");
    if (parts.length >= 2) {
      const monthIdx = parseInt(parts[1], 10) - 1;
      return `${MONTH_NAMES[monthIdx] || parts[1]} ${parts[0]}`;
    }
    return dateStr;
  }
  const parts = dateStr.split("-");
  if (parts.length >= 3) {
    const monthIdx = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    return `${MONTH_NAMES[monthIdx] || parts[1]} ${day}`;
  }
  return dateStr;
}

/**
 * Format full date for table display: e.g. "Aug 3, 2026".
 */
export function formatFullDateLabel(dateStr: string): string {
  const parts = dateStr.split("-");
  if (parts.length >= 3) {
    const monthIdx = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    return `${MONTH_NAMES[monthIdx] || parts[1]} ${day}, ${parts[0]}`;
  }
  return dateStr;
}

/**
 * Compute timestamp range [startMs, endMs] for a given time range preset.
 */
export function computeTimeRangeBounds(
  range: UsageTimeRange = "30d",
  now: number = Date.now(),
): { startMs: number; endMs: number } {
  const nowDate = new Date(now);
  const endMs = now;

  switch (range) {
    case "today": {
      const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
      return { startMs: todayStart, endMs };
    }
    case "7d": {
      return { startMs: now - 7 * 86400 * 1000, endMs };
    }
    case "30d": {
      return { startMs: now - 30 * 86400 * 1000, endMs };
    }
    case "90d": {
      return { startMs: now - 90 * 86400 * 1000, endMs };
    }
    case "month": {
      const monthStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1).getTime();
      return { startMs: monthStart, endMs };
    }
    case "all": {
      return { startMs: 0, endMs };
    }
    default:
      return { startMs: now - 30 * 86400 * 1000, endMs };
  }
}

/** The same report accepts a grouped database row or one recorded on-device completion. */
export interface UsageGroup {
  dayDate: string | null;
  hostId: string;
  project: string;
  provider: string;
  model: string;
  costQuality: string;
  minTimestamp: number;
  recordsCount: number;
  cost: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheSavings: number;
}

export function aggregateUsage({
  timeRange, granularity, startMs, endMs, startTime, groupedRows, distinctSessions,
  hosts, transcriptsScanned, transcriptsOutsideWindow, projectBasename,
}: {
  timeRange: UsageTimeRange;
  granularity: UsageGranularity;
  startMs: number;
  endMs: number;
  startTime: number;
  groupedRows: UsageGroup[];
  distinctSessions: Array<{ hostId: string; project: string; sessionId: string }>;
  hosts: HostUsageStatus[];
  transcriptsScanned: number;
  transcriptsOutsideWindow: number;
  projectBasename: (project: string) => string;
}): UsageReport {
  const isMonthly = granularity === "monthly";
  const timeSeriesMap = new Map<
    string,
    {
      timestamp: number;
      totalCost: number;
      totalTokens: number;
      byProvider: Record<string, { cost: number; tokens: number }>;
      seeded: boolean;
    }
  >();

  // Continuous bucket interpolation (bounded to prevent multi-decade stalls)
  if (startMs > 0 && endMs >= startMs) {
    const cur = new Date(startMs);
    const end = new Date(endMs);
    const maxDailySpanMs = 730 * 86400 * 1000;
    const maxMonthlySpanMonths = 120;

    if (isMonthly) {
      cur.setDate(1);
      let monthsCount = 0;
      while (
        (cur <= end || toLocalMonthString(cur) === toLocalMonthString(end)) &&
        monthsCount < maxMonthlySpanMonths
      ) {
        const key = toLocalMonthString(cur);
        if (!timeSeriesMap.has(key)) {
          timeSeriesMap.set(key, {
            timestamp: cur.getTime(),
            totalCost: 0,
            totalTokens: 0,
            byProvider: Object.create(null),
            seeded: true,
          });
        }
        cur.setMonth(cur.getMonth() + 1);
        monthsCount++;
      }
    } else {
      if (end.getTime() - cur.getTime() > maxDailySpanMs) {
        cur.setTime(end.getTime() - maxDailySpanMs);
      }
      let daysCount = 0;
      while ((cur <= end || toLocalDateString(cur) === toLocalDateString(end)) && daysCount < 730) {
        const key = toLocalDateString(cur);
        if (!timeSeriesMap.has(key)) {
          timeSeriesMap.set(key, {
            timestamp: cur.getTime(),
            totalCost: 0,
            totalTokens: 0,
            byProvider: Object.create(null),
            seeded: true,
          });
        }
        cur.setDate(cur.getDate() + 1);
        daysCount++;
      }
    }
  }

  let totalRecords = 0;
  let totalCost = 0;
  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let cacheSavings = 0;
  let providerReportedCount = 0;
  let modelPricedCount = 0;
  let unpricedCount = 0;
  const activeDaysSet = new Set<string>();

  const providerTotals = new Map<string, { cost: number; tokens: number }>();
  const modelTotals = new Map<
    string,
    {
      model: string;
      provider: string;
      cost: number;
      tokens: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      reasoningTokens: number;
      recordsCount: number;
    }
  >();
  const dayTotals = new Map<
    string,
    {
      date: string;
      cost: number;
      tokens: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
    }
  >();
  const projectTotals = new Map<string, { hostId: string; project: string; cost: number; tokens: number }>();
  const hostTotals = new Map<string, { cost: number; tokens: number }>();

  for (const row of groupedRows) {
    const dayDate = row.dayDate || "1970-01-01";
    activeDaysSet.add(dayDate);

    totalRecords += row.recordsCount;
    totalCost += row.cost;
    totalTokens += row.totalTokens;
    inputTokens += row.inputTokens;
    outputTokens += row.outputTokens;
    reasoningTokens += row.reasoningTokens;
    cacheReadTokens += row.cacheReadTokens;
    cacheWriteTokens += row.cacheWriteTokens;
    cacheSavings += row.cacheSavings;

    if (row.costQuality === "provider_reported") providerReportedCount += row.recordsCount;
    else if (row.costQuality === "model_priced") modelPricedCount += row.recordsCount;
    else if (row.costQuality === "unpriced") unpricedCount += row.recordsCount;

    // Providers
    let prov = providerTotals.get(row.provider);
    if (!prov) {
      prov = { cost: 0, tokens: 0 };
      providerTotals.set(row.provider, prov);
    }
    prov.cost += row.cost;
    prov.tokens += row.totalTokens;

    // Time Series bucket
    const bucketKey = isMonthly ? dayDate.slice(0, 7) : dayDate;
    let bucket = timeSeriesMap.get(bucketKey);
    if (!bucket) {
      bucket = {
        timestamp: row.minTimestamp,
        totalCost: 0,
        totalTokens: 0,
        byProvider: Object.create(null),
        seeded: false,
      };
      timeSeriesMap.set(bucketKey, bucket);
    } else if (!bucket.seeded && row.minTimestamp < bucket.timestamp) {
      bucket.timestamp = row.minTimestamp;
    }
    bucket.totalCost += row.cost;
    bucket.totalTokens += row.totalTokens;
    let bucketProv = Object.hasOwn(bucket.byProvider, row.provider) ? bucket.byProvider[row.provider] : undefined;
    if (!bucketProv) {
      bucketProv = { cost: 0, tokens: 0 };
      bucket.byProvider[row.provider] = bucketProv;
    }
    bucketProv.cost += row.cost;
    bucketProv.tokens += row.totalTokens;

    // Model Breakdown
    const modelKey = `${row.provider}\0${row.model}`;
    let mod = modelTotals.get(modelKey);
    if (!mod) {
      mod = {
        model: row.model,
        provider: row.provider,
        cost: 0,
        tokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        recordsCount: 0,
      };
      modelTotals.set(modelKey, mod);
    }
    mod.cost += row.cost;
    mod.tokens += row.totalTokens;
    mod.inputTokens += row.inputTokens;
    mod.outputTokens += row.outputTokens;
    mod.cacheReadTokens += row.cacheReadTokens;
    mod.cacheWriteTokens += row.cacheWriteTokens;
    mod.reasoningTokens += row.reasoningTokens;
    mod.recordsCount += row.recordsCount;

    // Day Breakdown
    let day = dayTotals.get(dayDate);
    if (!day) {
      day = {
        date: dayDate,
        cost: 0,
        tokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
      };
      dayTotals.set(dayDate, day);
    }
    day.cost += row.cost;
    day.tokens += row.totalTokens;
    day.inputTokens += row.inputTokens;
    day.outputTokens += row.outputTokens;
    day.cacheReadTokens += row.cacheReadTokens;

    // Project Breakdown
    const projKey = `${row.hostId}\0${row.project}`;
    let proj = projectTotals.get(projKey);
    if (!proj) {
      proj = { hostId: row.hostId, project: row.project, cost: 0, tokens: 0 };
      projectTotals.set(projKey, proj);
    }
    proj.cost += row.cost;
    proj.tokens += row.totalTokens;

    // Host Breakdown
    let hostRow = hostTotals.get(row.hostId);
    if (!hostRow) {
      hostRow = { cost: 0, tokens: 0 };
      hostTotals.set(row.hostId, hostRow);
    }
    hostRow.cost += row.cost;
    hostRow.tokens += row.totalTokens;
  }

  const projectSessionSets = new Map<string, Set<string>>();
  const hostSessionSets = new Map<string, Set<string>>();
  for (const row of distinctSessions) {
    const projKey = `${row.hostId}\0${row.project}`;
    let pSet = projectSessionSets.get(projKey);
    if (!pSet) {
      pSet = new Set<string>();
      projectSessionSets.set(projKey, pSet);
    }
    pSet.add(row.sessionId);

    let hSet = hostSessionSets.get(row.hostId);
    if (!hSet) {
      hSet = new Set<string>();
      hostSessionSets.set(row.hostId, hSet);
    }
    hSet.add(row.sessionId);
  }

  const activeDays = activeDaysSet.size;
  const costQuality = {
    providerReported: totalRecords > 0 ? (providerReportedCount / totalRecords) * 100 : 0,
    modelPriced: totalRecords > 0 ? (modelPricedCount / totalRecords) * 100 : 0,
    unpriced: totalRecords > 0 ? (unpricedCount / totalRecords) * 100 : 0,
  };
  const tokensPerActiveDay = activeDays > 0 ? Math.round(totalTokens / activeDays) : 0;
  const cachePercentage =
    cacheReadTokens + inputTokens > 0 ? (cacheReadTokens / (cacheReadTokens + inputTokens)) * 100 : 0;
  /** Share of the total cost, or of the total tokens while nothing is priced. */
  const shareOf = (cost: number, tokens: number): number =>
    totalCost > 0 ? (cost / totalCost) * 100 : totalTokens > 0 ? (tokens / totalTokens) * 100 : 0;

  const summary: UsageSummary = {
    totalCost,
    totalTokens,
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheSavings,
    activeDays,
    tokensPerActiveDay,
    cachePercentage,
    costQuality,
  };

  const providers: ProviderUsageSummary[] = Array.from(providerTotals.entries())
    .sort(([, a], [, b]) => b.cost - a.cost || b.tokens - a.tokens)
    .map(([provider, totals]) => ({
      provider,
      name: getProviderDisplayName(provider),
      cost: totals.cost,
      tokens: totals.tokens,
      share: shareOf(totals.cost, totals.tokens),
      color: getProviderColor(provider),
    }));

  const timeSeries: TimeSeriesPoint[] = Array.from(timeSeriesMap.entries())
    .map(([date, data]) => ({
      date,
      label: formatChartDateLabel(date, isMonthly),
      timestamp: data.timestamp,
      totalCost: data.totalCost,
      totalTokens: data.totalTokens,
      byProvider: data.byProvider,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const modelBreakdown: ModelUsageSummary[] = Array.from(modelTotals.values())
    .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens)
    .map((row) => ({
      ...row,
      share: shareOf(row.cost, row.tokens),
    }));

  const dayBreakdown: DayUsageSummary[] = Array.from(dayTotals.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((row) => ({
      ...row,
      label: formatFullDateLabel(row.date),
      share: shareOf(row.cost, row.tokens),
    }));

  const hostLabels = new Map(hosts.map((host) => [host.hostId, host.label]));
  const projectBreakdown: ProjectUsageSummary[] = Array.from(projectTotals.entries())
    .sort(([, a], [, b]) => b.cost - a.cost || b.tokens - a.tokens)
    .map(([projKey, row]) => {
      const project = row.project || "Default Project";
      return {
        project,
        // A linked host's paths follow its own OS, not this server's.
        projectName: projectBasename(project) || project,
        hostId: row.hostId,
        hostLabel: hostLabels.get(row.hostId) ?? row.hostId,
        cost: row.cost,
        tokens: row.tokens,
        share: shareOf(row.cost, row.tokens),
        sessionsCount: projectSessionSets.get(projKey)?.size ?? 0,
      };
    });

  const hostBreakdown: HostUsageSummary[] = hosts.map((host) => {
    const row = hostTotals.get(host.hostId);
    const cost = row?.cost ?? 0;
    const tokens = row?.tokens ?? 0;
    return {
      ...host,
      cost,
      tokens,
      share: shareOf(cost, tokens),
      sessionsCount: hostSessionSets.get(host.hostId)?.size ?? 0,
    };
  });

  const finishedAt = Date.now();
  const durationSeconds = Math.max(0.001, (finishedAt - startTime) / 1000);

  return {
    timeRange,
    granularity,
    summary,
    providers,
    timeSeries,
    modelBreakdown,
    dayBreakdown,
    projectBreakdown,
    hostBreakdown,
    scanInfo: {
      transcriptsScanned,
      transcriptsOutsideWindow,
      usageRecordsCount: totalRecords,
      durationSeconds: parseFloat(durationSeconds.toFixed(3)),
      scannedAt: finishedAt,
    },
  };
}
