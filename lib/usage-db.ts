import { existsSync, mkdirSync, readdirSync, statSync } from "fs";
import { Database } from "bun:sqlite";
import { basename, dirname, join, posix, win32 } from "path";
import { customLocalLabel, LOCAL_HOST_ID } from "./hosts/registry";
import { readModelsConfig, type ModelsFileConfig } from "./omp/models-config";
import { getAgentDir, getSessionsDir } from "./omp/paths";
import { invalidateSessionFileListCache, listSessionArtifactTranscripts, listSessionFiles } from "./omp/session-files";
import {
  formatChartDateLabel,
  formatFullDateLabel,
  invalidateUsageCache,
  parseSessionUsage,
  toLocalDateString,
  toLocalMonthString,
  computeTimeRangeBounds,
  USAGE_PARSER_VERSION,
} from "./usage-service";
import { getProviderColor, getProviderDisplayName } from "./usage-rates";
import type {
  DayUsageSummary,
  HostUsageStatus,
  HostUsageSummary,
  ModelUsageSummary,
  ProjectUsageSummary,
  ProviderUsageSummary,
  TimeSeriesPoint,
  UsageQueryOptions,
  UsageReport,
  UsageSummary,
  UsageTranscriptRecords,
} from "./usage-types";

declare global {
  var __ompUsageDatabase: Database | undefined;
  var __ompUsageDatabasePath: string | undefined;
}

/**
 * Table layout version, kept in `PRAGMA user_version`. A database from an
 * older layout is dropped and rebuilt from the transcripts on disk: it is only
 * a cache. v3 adds `entry_id`, `subagent_file`, `session_started` and `parser_version` (v2 was
 * written by a pre-release build of this change with the old layout, so it
 * must be rebuilt too). v5 adds `host_id` (rows from linked hosts, `lib/hosts/usage-sync.ts`),
 * keys `synced_files` by (host_id, file_path) and adds `synced_hosts` (v4 was a
 * pre-release layout of the same change).
 */
const USAGE_DB_SCHEMA_VERSION = 5;

const USAGE_PERFORMANCE_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_usage_records_subagent ON usage_records(subagent_file) WHERE subagent_file IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_usage_records_ts_host ON usage_records(timestamp, host_id);
  CREATE INDEX IF NOT EXISTS idx_usage_records_host_file_ts ON usage_records(host_id, file_path, timestamp);
`;

const MAX_REPORT_CACHE_ENTRIES = 24;

interface DbCacheState {
  mutationSeq: number;
  uncountedMutationSeq: number;
  uncountedDataVersion: number;
  indexesEnsured: boolean;
  reportCache: Map<string, UsageReport>;
}

const dbCacheStates = new WeakMap<Database, DbCacheState>();

function getDbCacheState(db: Database): DbCacheState {
  let state = dbCacheStates.get(db);
  if (!state) {
    state = {
      mutationSeq: 0,
      uncountedMutationSeq: -1,
      uncountedDataVersion: -1,
      indexesEnsured: false,
      reportCache: new Map(),
    };
    dbCacheStates.set(db, state);
  }
  return state;
}

function markDbMutated(db: Database): void {
  const state = getDbCacheState(db);
  state.mutationSeq += 1;
  state.reportCache.clear();
}

function readDataVersion(db: Database): number {
  const row = db.prepare("PRAGMA data_version").get() as { data_version?: unknown } | null;
  return typeof row?.data_version === "number" ? row.data_version : 0;
}

function ensureUsagePerformanceIndexes(db: Database): void {
  const state = getDbCacheState(db);
  if (state.indexesEnsured) return;
  db.exec(USAGE_PERFORMANCE_INDEX_SQL);
  state.indexesEnsured = true;
}

/** Get the path to the usage SQLite database file (~/.omp/agent/usage.db). */
export function getUsageDbPath(): string {
  const dir = getAgentDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return join(dir, "usage.db");
}

/**
 * Bring an open usage.db to the current table layout. An up-to-date database
 * is left alone without taking the write lock. Otherwise the migration runs in
 * one write transaction and re-checks the version under the lock, so two
 * processes opening an old database cannot interleave a drop with the other's
 * rebuild. Throws, after rolling back, when the migration cannot run.
 */
function migrateUsageDatabase(db: Database): void {
  const readSchemaVersion = (): number => {
    const row = db.prepare("PRAGMA user_version").get() as { user_version?: unknown } | null;
    return typeof row?.user_version === "number" ? row.user_version : 0;
  };
  if (readSchemaVersion() >= USAGE_DB_SCHEMA_VERSION) return;
  try {
    db.exec("BEGIN IMMEDIATE;");
    if (readSchemaVersion() < USAGE_DB_SCHEMA_VERSION) {
      db.exec(`
        DROP TABLE IF EXISTS usage_records;
        DROP TABLE IF EXISTS synced_files;
        DROP TABLE IF EXISTS synced_hosts;

        CREATE TABLE synced_files (
          host_id TEXT NOT NULL DEFAULT 'local',
          file_path TEXT NOT NULL,
          mtime_ms REAL NOT NULL,
          file_size INTEGER NOT NULL,
          records_count INTEGER NOT NULL,
          synced_at INTEGER NOT NULL,
          parser_version INTEGER,
          PRIMARY KEY (host_id, file_path)
        );

        CREATE TABLE synced_hosts (
          host_id TEXT PRIMARY KEY,
          synced_at INTEGER NOT NULL
        );

        CREATE TABLE usage_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          host_id TEXT NOT NULL DEFAULT 'local',
          file_path TEXT NOT NULL,
          session_id TEXT NOT NULL,
          session_cwd TEXT NOT NULL,
          timestamp INTEGER NOT NULL,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          input_tokens INTEGER NOT NULL,
          output_tokens INTEGER NOT NULL,
          reasoning_tokens INTEGER NOT NULL,
          cache_read_tokens INTEGER NOT NULL,
          cache_write_tokens INTEGER NOT NULL,
          total_tokens INTEGER NOT NULL,
          cost REAL NOT NULL,
          cache_savings REAL NOT NULL,
          cost_quality TEXT NOT NULL,
          entry_id TEXT,
          subagent_file TEXT,
          session_started INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX idx_usage_records_timestamp ON usage_records(timestamp);
        CREATE INDEX idx_usage_records_file_path ON usage_records(file_path, host_id);
        CREATE INDEX idx_usage_records_host ON usage_records(host_id);
        CREATE INDEX idx_usage_records_provider ON usage_records(provider);
        CREATE INDEX idx_usage_records_session_cwd ON usage_records(session_cwd);
        CREATE INDEX idx_usage_records_entry ON usage_records(entry_id, timestamp);
        ${USAGE_PERFORMANCE_INDEX_SQL}

        PRAGMA user_version = ${USAGE_DB_SCHEMA_VERSION};
      `);
      const state = getDbCacheState(db);
      state.indexesEnsured = true;
      markDbMutated(db);
    }
    db.exec("COMMIT;");
  } catch (err) {
    if (db.inTransaction) db.exec("ROLLBACK;");
    throw err;
  }
}

/**
 * Open or reuse the persistent SQLite database for usage tracking.
 */
export function getUsageDatabase(customPath?: string): Database {
  const targetPath = customPath || getUsageDbPath();

  const cached = globalThis.__ompUsageDatabase;
  if (cached && globalThis.__ompUsageDatabasePath === targetPath) {
    // The connection lives on globalThis and outlives a dev hot reload, so the
    // database may still have the layout of the code that opened it.
    try {
      migrateUsageDatabase(cached);
      ensureUsagePerformanceIndexes(cached);
    } catch (err) {
      closeUsageDatabase();
      throw err;
    }
    return cached;
  }

  closeUsageDatabase();

  const dir = dirname(targetPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  const db = new Database(targetPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA synchronous = NORMAL;");
  try {
    migrateUsageDatabase(db);
    ensureUsagePerformanceIndexes(db);
  } catch (err) {
    // A failing close must not hide the migration error.
    try {
      db.close(true);
    } catch {
      // Ignore
    }
    throw err;
  }

  globalThis.__ompUsageDatabase = db;
  globalThis.__ompUsageDatabasePath = targetPath;
  return db;
}

/** Close the usage database instance. `close(true)` finalizes the statements still alive: without it the file stays open until GC, and Windows keeps it locked. */
export function closeUsageDatabase(): void {
  if (globalThis.__ompUsageDatabase) {
    try {
      globalThis.__ompUsageDatabase.close(true);
    } catch {
      // Ignore
    }
    globalThis.__ompUsageDatabase = undefined;
    globalThis.__ompUsageDatabasePath = undefined;
  }
}

export interface SyncStats {
  filesScanned: number;
  filesUpdated: number;
  filesDeleted: number;
  recordsInserted: number;
}

export interface StoredStamp {
  mtimeMs: number;
  size: number;
  parserVersion: number | null;
}

/** Transcripts stored for `hostId`, by path, as they were stamped when last read. */
export function storedStamps(db: Database, hostId: string): Map<string, StoredStamp> {
  const rows = db
    .prepare("SELECT file_path, mtime_ms, file_size, parser_version FROM synced_files WHERE host_id = ?")
    .all(hostId) as Array<{ file_path: string; mtime_ms: number; file_size: number; parser_version: number | null }>;
  return new Map(rows.map((row) => [row.file_path, { mtimeMs: row.mtime_ms, size: row.file_size, parserVersion: row.parser_version }]));
}

/** Whether `stored` is a copy of the transcript as `stamp` describes it, read by parser rules `parserVersion`. */
export function isUpToDate(stored: StoredStamp | undefined, stamp: { mtimeMs: number; size: number }, parserVersion: number): boolean {
  return stored !== undefined && stored.mtimeMs === stamp.mtimeMs && stored.size === stamp.size && stored.parserVersion === parserVersion;
}

/** Writes to one host's transcripts. A transcript's rows and its stamp change together. */
function transcriptWrites(db: Database, hostId: string) {
  const insertRecord = db.prepare(`
    INSERT INTO usage_records (
      host_id, file_path, session_id, session_cwd, timestamp, provider, model,
      input_tokens, output_tokens, reasoning_tokens, cache_read_tokens,
      cache_write_tokens, total_tokens, cost, cache_savings, cost_quality,
      entry_id, subagent_file, session_started
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?
    )
  `);
  const deleteRecords = db.prepare("DELETE FROM usage_records WHERE host_id = ? AND file_path = ?");
  const deleteStamp = db.prepare("DELETE FROM synced_files WHERE host_id = ? AND file_path = ?");
  const upsertStamp = db.prepare(`
    INSERT OR REPLACE INTO synced_files (host_id, file_path, mtime_ms, file_size, records_count, synced_at, parser_version)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  return {
    replace({ path, mtimeMs, size, records }: UsageTranscriptRecords, parserVersion: number, syncedAt: number): void {
      deleteRecords.run(hostId, path);
      for (const r of records) {
        insertRecord.run(
          hostId,
          path,
          r.sessionId,
          r.sessionCwd,
          r.timestamp,
          r.provider,
          r.model,
          r.input,
          r.output,
          r.reasoning,
          r.cacheRead,
          r.cacheWrite,
          r.totalTokens,
          r.cost,
          r.cacheSavings,
          r.costQuality,
          r.entryId ?? null,
          r.subagentFile ?? null,
          r.sessionStarted,
        );
      }
      upsertStamp.run(hostId, path, mtimeMs, size, records.length, syncedAt, parserVersion);
    },
    remove(path: string): void {
      deleteRecords.run(hostId, path);
      deleteStamp.run(hostId, path);
    },
  };
}

/**
 * Incrementally sync this machine's session .jsonl files, plus every transcript in each
 * session's artifacts directory (subagents, advisors, `/tan` clones, extension
 * sub-sessions — each bills its own model usage), into the usage database.
 * Artifact transcripts are attributed to the session they belong to. Only
 * files that are new, changed, or last synced by other parsing rules are parsed;
 * `refresh` parses all of them again, replacing their rows in the same transaction.
 * Rows of linked hosts are left alone.
 */
export function syncSessionFilesToDb(
  sessionFiles: string[],
  customModelsConfig: ModelsFileConfig = readModelsConfig(),
  customDb?: Database,
  refresh = false,
): SyncStats {
  const db = customDb || getUsageDatabase();
  const now = Date.now();
  const stored = storedStamps(db, LOCAL_HOST_ID);
  const writes = transcriptWrites(db, LOCAL_HOST_ID);

  let filesUpdated = 0;
  let recordsInserted = 0;

  const currentFilesSet = new Set<string>();
  const subdirsByParent = new Map<string, Set<string>>();
  const listParentSubdirs = (parentDir: string): Set<string> => {
    let dirs = subdirsByParent.get(parentDir);
    if (dirs) return dirs;
    dirs = new Set<string>();
    try {
      for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
        if (entry.isDirectory()) dirs.add(entry.name);
      }
    } catch {
      // Unreadable directories are tolerated; individual transcript stat handles existence.
    }
    subdirsByParent.set(parentDir, dirs);
    return dirs;
  };

  const transcripts = sessionFiles.flatMap((sessionFile) => {
    const hasArtifactsDir =
      sessionFile.endsWith(".jsonl") &&
      listParentSubdirs(dirname(sessionFile)).has(basename(sessionFile, ".jsonl"));
    const artifacts = hasArtifactsDir ? listSessionArtifactTranscripts(sessionFile) : [];
    return [sessionFile, ...artifacts].map((filePath) => ({ filePath, sessionFile }));
  });

  let filesDeleted = 0;
  let inTransaction = false;
  const ensureTransaction = () => {
    if (!inTransaction) {
      db.exec("BEGIN TRANSACTION;");
      inTransaction = true;
    }
  };

  try {
    for (const { filePath, sessionFile } of transcripts) {
      let stats;
      try {
        stats = statSync(filePath);
        if (!stats.isFile() || stats.size === 0) continue;
      } catch {
        continue;
      }
      currentFilesSet.add(filePath);
      if (!refresh && isUpToDate(stored.get(filePath), stats, USAGE_PARSER_VERSION)) continue;

      const records = parseSessionUsage(filePath, customModelsConfig, sessionFile);
      ensureTransaction();
      writes.replace({ path: filePath, mtimeMs: stats.mtimeMs, size: stats.size, records }, USAGE_PARSER_VERSION, now);
      recordsInserted += records.length;
      filesUpdated++;
    }

    for (const filePath of stored.keys()) {
      if (!currentFilesSet.has(filePath)) {
        ensureTransaction();
        writes.remove(filePath);
        filesDeleted++;
      }
    }

    if (inTransaction) db.exec("COMMIT;");
    if (filesUpdated > 0 || filesDeleted > 0) {
      markDbMutated(db);
    }
  } catch (err) {
    if (inTransaction) db.exec("ROLLBACK;");
    throw err;
  }

  return {
    filesScanned: transcripts.length,
    filesUpdated,
    filesDeleted,
    recordsInserted,
  };
}

/** Replace linked host `hostId`'s rows of each read transcript and drop those of `gone` paths, in one transaction. */
export function storeHostUsage(
  db: Database,
  hostId: string,
  parserVersion: number,
  files: UsageTranscriptRecords[],
  gone: string[],
): void {
  if (hostId === LOCAL_HOST_ID) throw new Error("This machine's usage is read from its own transcripts");
  const writes = transcriptWrites(db, hostId);
  const now = Date.now();
  db.transaction(() => {
    for (const file of files) writes.replace(file, parserVersion, now);
    for (const path of gone) writes.remove(path);
  })();
  if (files.length > 0 || gone.length > 0) {
    markDbMutated(db);
  }
}

/** Mark every stored transcript of linked host `hostId` as read by no parser, so the next pull reads it again. */
export function invalidateHostUsageStamps(db: Database, hostId: string): void {
  db.prepare("UPDATE synced_files SET parser_version = NULL WHERE host_id = ?").run(hostId);
}

/** Record that linked host `hostId`'s stored rows matched its transcripts at `syncedAt`. */
export function markHostSynced(db: Database, hostId: string, syncedAt: number): void {
  db.prepare("INSERT OR REPLACE INTO synced_hosts (host_id, synced_at) VALUES (?, ?)").run(hostId, syncedAt);
}

/** When each linked host was last marked synced, by host id. Kept in the database so it outlives a restart. */
export function hostSyncTimes(db: Database): Map<string, number> {
  const rows = db.prepare("SELECT host_id, synced_at FROM synced_hosts").all() as Array<{ host_id: string; synced_at: number }>;
  return new Map(rows.map((row) => [row.host_id, row.synced_at]));
}

/** Drop everything stored for linked hosts not in `keepHostIds` (revoked or deleted). */
export function pruneHostUsage(db: Database, keepHostIds: string[]): void {
  const keep = JSON.stringify([LOCAL_HOST_ID, ...keepHostIds]);
  const hasStale = db.prepare(`
    SELECT 1 WHERE
      EXISTS (SELECT 1 FROM synced_files WHERE host_id NOT IN (SELECT value FROM json_each(?)))
      OR EXISTS (SELECT 1 FROM synced_hosts WHERE host_id NOT IN (SELECT value FROM json_each(?)))
      OR EXISTS (SELECT 1 FROM usage_records WHERE host_id NOT IN (SELECT value FROM json_each(?)))
  `).get(keep, keep, keep);
  if (!hasStale) return;

  db.transaction(() => {
    db.prepare("DELETE FROM usage_records WHERE host_id NOT IN (SELECT value FROM json_each(?))").run(keep);
    db.prepare("DELETE FROM synced_files WHERE host_id NOT IN (SELECT value FROM json_each(?))").run(keep);
    db.prepare("DELETE FROM synced_hosts WHERE host_id NOT IN (SELECT value FROM json_each(?))").run(keep);
  })();
  markDbMutated(db);
}

/**
 * Rebuild `temp.uncounted_usage`: ids of stored rows the report must skip.
 * - Copies. omp copies transcript entries, `task` summaries included, with
 *   their ids and timestamps (`/tan` clones, `/fork` and branch copies, even
 *   into another project folder), so the same (entry_id, timestamp) in several
 *   files is one request. The row from the earliest-started owning session
 *   counts — the original, since every copy starts later; a `/tan` clone ties
 *   with its parent and loses on file path — and deleting that session hands
 *   the entry to the next copy. This holds across hosts: a session copied to
 *   another machine is still one request. Copies are rare, so they are found
 *   with one sequential scan of the (entry_id, timestamp) index before any
 *   row-by-row comparison.
 * - `task` result summaries whose subagent transcript, next to this summary or
 *   any copy of it on the copy's host, has usage from before the summary: that
 *   transcript is counted in full. A later transcript that merely reuses the
 *   subagent id (possible in a branch, which does not copy artifacts) does not cover it.
 * Computed once per report so the report's queries share it.
 */
function collectUncountedUsage(db: Database, dataVersion: number): void {
  const state = getDbCacheState(db);
  if (state.uncountedMutationSeq === state.mutationSeq && state.uncountedDataVersion === dataVersion) {
    return;
  }
  db.exec(`
    DROP TABLE IF EXISTS temp.uncounted_usage;
    CREATE TEMP TABLE uncounted_usage (id INTEGER PRIMARY KEY);
    INSERT OR IGNORE INTO temp.uncounted_usage (id)
      SELECT r.id
      FROM (
        SELECT entry_id, timestamp FROM usage_records
        WHERE entry_id IS NOT NULL
        GROUP BY entry_id, timestamp
        HAVING COUNT(*) > 1
      ) copied
      JOIN usage_records r ON r.entry_id = copied.entry_id AND r.timestamp = copied.timestamp
      WHERE EXISTS (
        SELECT 1 FROM usage_records o
        WHERE o.entry_id = r.entry_id AND o.timestamp = r.timestamp
          AND (o.session_started, o.file_path, o.id) < (r.session_started, r.file_path, r.id)
      )
      UNION
      SELECT s.id FROM usage_records s
      WHERE s.subagent_file IS NOT NULL AND (
        EXISTS (SELECT 1 FROM usage_records t WHERE t.host_id = s.host_id AND t.file_path = s.subagent_file AND t.timestamp <= s.timestamp)
        OR EXISTS (
          SELECT 1 FROM usage_records c
          JOIN usage_records t ON t.host_id = c.host_id AND t.file_path = c.subagent_file AND t.timestamp <= c.timestamp
          WHERE c.entry_id = s.entry_id AND c.timestamp = s.timestamp
        )
      );
  `);
  state.uncountedMutationSeq = state.mutationSeq;
  state.uncountedDataVersion = dataVersion;
}

/** Report filter: rows not listed by {@link collectUncountedUsage}. */
const COUNTED_ROWS = "NOT EXISTS (SELECT 1 FROM temp.uncounted_usage u WHERE u.id = usage_records.id)";

/**
 * Execute SQL analytics queries over the SQLite database to generate a full UsageReport.
 * This machine's transcripts are synced first. `linkedHosts` names and orders the other machines in
 * `hostBreakdown`; their rows were pulled by `lib/hosts/usage-sync.ts`.
 */
export async function getUsageReportFromDb(
  options: UsageQueryOptions = {},
  customDb?: Database,
  linkedHosts: HostUsageStatus[] = [],
): Promise<UsageReport> {
  const startTime = Date.now();
  const timeRange = options.range || "30d";
  const granularity = options.granularity || "daily";
  const projectFilter = options.project ? options.project.trim().toLowerCase() : undefined;

  const db = customDb || getUsageDatabase();
  ensureUsagePerformanceIndexes(db);
  const state = getDbCacheState(db);
  const refresh = options.forceRefresh === true;
  if (refresh) {
    // A cached parse keeps the prices it was read with.
    invalidateUsageCache();
    invalidateSessionFileListCache();
    state.reportCache.clear();
  }

  // Sync latest sessions (and the helper transcripts in their artifacts
  // directories) from disk before querying
  const sessionsDir = getSessionsDir();
  const sessionFiles = existsSync(sessionsDir) ? await listSessionFiles(sessionsDir) : [];
  syncSessionFilesToDb(sessionFiles, readModelsConfig(), db, refresh);

  const hosts: HostUsageStatus[] = [
    { hostId: LOCAL_HOST_ID, label: customLocalLabel(), state: "current", syncedAt: Date.now() },
    ...linkedHosts,
  ];
  const hasExplicitBounds =
    typeof options.from === "number" &&
    typeof options.to === "number" &&
    !isNaN(options.from) &&
    !isNaN(options.to);

  const { startMs, endMs } = hasExplicitBounds
    ? { startMs: options.from!, endMs: options.to! }
    : computeTimeRangeBounds(timeRange, startTime);

  const dataVersion = readDataVersion(db);
  const boundsKey = hasExplicitBounds ? `${startMs}:${endMs}` : String(Math.floor(startTime / 30_000));
  const linkedKey = linkedHosts.map((h) => `${h.hostId}:${h.label}:${h.state}:${h.syncedAt ?? ""}`).join("|");
  const reportCacheKey = [timeRange, granularity, projectFilter ?? "", boundsKey, linkedKey].join("\0");

  if (
    !refresh &&
    state.uncountedMutationSeq === state.mutationSeq &&
    state.uncountedDataVersion === dataVersion &&
    state.reportCache.has(reportCacheKey)
  ) {
    const cachedReport = state.reportCache.get(reportCacheKey)!;
    const now = Date.now();
    return {
      ...cachedReport,
      hostBreakdown: cachedReport.hostBreakdown.map((host, idx) => (idx === 0 ? { ...host, syncedAt: now } : host)),
      scanInfo: {
        ...cachedReport.scanInfo,
        durationSeconds: Math.max(0.001, parseFloat(((now - startTime) / 1000).toFixed(3))),
        scannedAt: now,
      },
    };
  }

  collectUncountedUsage(db, dataVersion);

  // Build WHERE clause
  const params: (number | string)[] = [startMs, endMs];
  let whereProject = "";
  if (projectFilter) {
    whereProject = " AND LOWER(session_cwd) LIKE ? ";
    params.push(`%${projectFilter}%`);
  }

  // 1. Single grouped scan powering summary, providers, time series, models, days, projects & host totals.
  const groupedRows = db
    .prepare(
      `
      SELECT
        strftime('%Y-%m-%d', timestamp / 1000, 'unixepoch', 'localtime') AS dayDate,
        host_id AS hostId,
        session_cwd AS project,
        provider,
        model,
        cost_quality AS costQuality,
        MIN(timestamp) AS minTimestamp,
        COUNT(*) AS recordsCount,
        COALESCE(SUM(cost), 0) AS cost,
        TOTAL(total_tokens) AS totalTokens,
        TOTAL(input_tokens) AS inputTokens,
        TOTAL(output_tokens) AS outputTokens,
        TOTAL(reasoning_tokens) AS reasoningTokens,
        TOTAL(cache_read_tokens) AS cacheReadTokens,
        TOTAL(cache_write_tokens) AS cacheWriteTokens,
        COALESCE(SUM(cache_savings), 0) AS cacheSavings
      FROM usage_records
      WHERE ${COUNTED_ROWS} AND timestamp >= ? AND timestamp <= ? ${whereProject}
      GROUP BY dayDate, host_id, session_cwd, provider, model, cost_quality
    `,
    )
    .all(...params) as Array<{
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
  }>;

  // 2. Distinct sessions per (host, project) & per host.
  const distinctSessions = db
    .prepare(
      `
      SELECT DISTINCT
        host_id AS hostId,
        session_cwd AS project,
        session_id AS sessionId
      FROM usage_records
      WHERE ${COUNTED_ROWS} AND timestamp >= ? AND timestamp <= ? ${whereProject}
    `,
    )
    .all(...params) as Array<{ hostId: string; project: string; sessionId: string }>;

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
        projectName: (project.startsWith("/") ? posix : win32).basename(project) || project,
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

  // Scan info
  const totalSyncedRow = db.prepare("SELECT COUNT(*) as c FROM synced_files").get() as { c: number };
  const inWindowSyncedRow = db
    .prepare(
      `
      SELECT COUNT(*) as c FROM (SELECT DISTINCT host_id, file_path
      FROM usage_records
      WHERE timestamp >= ? AND timestamp <= ? ${whereProject})
    `,
    )
    .get(...params) as { c: number };

  const transcriptsScanned = totalSyncedRow?.c ?? sessionFiles.length;
  const transcriptsInWindow = inWindowSyncedRow?.c ?? 0;
  const transcriptsOutsideWindow = Math.max(0, transcriptsScanned - transcriptsInWindow);
  const finishedAt = Date.now();
  const durationSeconds = Math.max(0.001, (finishedAt - startTime) / 1000);

  const report: UsageReport = {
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

  if (state.reportCache.size >= MAX_REPORT_CACHE_ENTRIES) {
    const oldestKey = state.reportCache.keys().next().value;
    if (oldestKey !== undefined) state.reportCache.delete(oldestKey);
  }
  state.reportCache.set(reportCacheKey, report);
  return report;
}
