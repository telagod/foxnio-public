import { pullAllHostUsage } from "./hosts/usage-sync";
import { getUsageDatabase, getUsageReportFromDb } from "./usage-db";
import type { UsageQueryOptions, UsageReport } from "./usage-types";

declare global {
  var __ompUsageInFlight: Map<string, Promise<UsageReport>> | undefined;
}

/**
 * Usage of this machine's sessions plus every linked host's, from the persistent SQLite usage database.
 * Kept out of usage-service.ts, which the host daemon loads under Node, where `bun:sqlite` does not exist.
 */
export async function getUsageReport(options: UsageQueryOptions = {}): Promise<UsageReport> {
  if (options.forceRefresh === true) {
    const db = getUsageDatabase();
    return getUsageReportFromDb(options, db, await pullAllHostUsage(db, true));
  }

  const inFlight = (globalThis.__ompUsageInFlight ??= new Map());
  const key = [
    options.range ?? "30d",
    options.granularity ?? "daily",
    options.project ?? "",
    options.from ?? "",
    options.to ?? "",
  ].join("\0");

  const existing = inFlight.get(key);
  if (existing) return existing;

  const task = (async () => {
    const db = getUsageDatabase();
    return getUsageReportFromDb(options, db, await pullAllHostUsage(db, false));
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, task);
  return task;
}
