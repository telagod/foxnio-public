import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { getFoxMemoryPath } from "../fox/workspace-path";
import { readFoxMemory } from "../fox/workspace";
import { getAgentDir } from "./paths";
import { readNativeSettings } from "./settings-config";

export type OmpMemorySourceTable = "working_memory" | "episodic_memory" | "facts";
export type OmpMemoryStatusFilter = "active" | "curated" | "superseded" | "all";

export interface OmpMemoryBankSummary {
  bank: string;
  isDefault: boolean;
  dbPath: string;
  workingCount: number;
  episodicCount: number;
  factsCount: number;
  triplesCount: number;
  totalCount: number;
  updatedAt: number;
}

export interface OmpMemoryEntry {
  id: string;
  bank: string;
  sourceTable: OmpMemorySourceTable;
  content: string;
  memoryType: string;
  scope: string;
  importance: number;
  source: string | null;
  timestamp: string | null;
  createdAt: string | null;
  recallCount: number;
  trustTier: string;
  veracity: string;
  supersededBy?: string | null;
  subject?: string;
  predicate?: string;
  object?: string;
}

export interface OmpMemoryQueryOptions {
  agentDir?: string;
  bank?: string;
  sourceTable?: "all" | OmpMemorySourceTable;
  status?: OmpMemoryStatusFilter;
  query?: string;
  limit?: number;
}

export interface OmpMemoryConfigStatus {
  backend: string;
  scoping: string;
  autoRecall: boolean;
  autoRetain: boolean;
  autolearnEnabled: boolean;
  mnemopiRoot: string;
  legacyFoxMemoryPath: string;
  legacyFoxMemoryExists: boolean;
  legacyFoxMemoryPendingCount: number;
}

export interface OmpMemoryMigrationResult {
  migrated: number;
  skipped: number;
  total: number;
}

export interface OmpMnemopiMergeResult {
  banksCopied: number;
  rowsMerged: number;
}

const VALID_BANK_NAME_RE = /^[a-zA-Z0-9._-]+$/;
const DEFAULT_LIMIT = 60;
const MAX_LIMIT = 200;
export const FOX_DISTILL_CHECKPOINT_SOURCE = "fox-distill-checkpoint";

function makeHttpError(message: string, statusCode: number): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

export function getMnemopiRoot(agentDir?: string): string {
  return path.join(agentDir ?? getAgentDir(), "memories", "mnemopi");
}

export function isValidBankName(bank: string): boolean {
  return bank === "default" || (bank !== "." && bank !== ".." && VALID_BANK_NAME_RE.test(bank));
}

export function resolveBankDbPath(bank: string, agentDir?: string): string {
  if (!isValidBankName(bank)) {
    throw makeHttpError(`Invalid Mnemopi bank name: ${bank}`, 400);
  }
  const root = getMnemopiRoot(agentDir);
  if (bank === "default") {
    return path.join(root, "mnemopi.db");
  }
  return path.join(root, "banks", bank, "mnemopi.db");
}

export function isRegularNonSymlinkFile(filePath: string): boolean {
  try {
    const stat = lstatSync(filePath);
    return !stat.isSymbolicLink() && stat.isFile();
  } catch {
    return false;
  }
}

export function isRealDirectory(dirPath: string): boolean {
  try {
    const stat = lstatSync(dirPath);
    return !stat.isSymbolicLink() && stat.isDirectory();
  } catch {
    return false;
  }
}

export function openReadOnlyDb(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 3000");
  if (process.platform !== "darwin" || typeof Bun === "undefined") return db;
  // Apple SQLite can fail the first read of a closed WAL bank without sidecars (oven-sh/bun#45171).
  try {
    db.exec("PRAGMA schema_version");
    return db;
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode !== 14) throw error;
  }
  // Allow SQLite to coordinate the WAL without creating a missing database or permitting SQL writes.
  const reader = new DatabaseSync(`${pathToFileURL(dbPath).href}?mode=rw`);
  reader.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 3000");
  return reader;
}

export function openWritableDb(dbPath: string): DatabaseSync {
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA journal_mode = WAL");
  ensureMinimalMnemopiSchema(db);
  return db;
}

export function existingTables(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
    .all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

export function tableColumns(db: DatabaseSync, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

function ensureMinimalMnemopiSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS working_memory (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      embed_text TEXT DEFAULT NULL,
      source TEXT,
      timestamp TEXT,
      session_id TEXT DEFAULT 'default',
      importance REAL DEFAULT 0.5,
      metadata_json TEXT,
      veracity TEXT DEFAULT 'unknown',
      memory_type TEXT DEFAULT 'unknown',
      consolidated_at TEXT,
      recall_count INTEGER DEFAULT 0,
      last_recalled TIMESTAMP DEFAULT NULL,
      valid_until TIMESTAMP DEFAULT NULL,
      superseded_by TEXT DEFAULT NULL,
      scope TEXT DEFAULT 'global',
      author_id TEXT DEFAULT NULL,
      author_type TEXT DEFAULT NULL,
      channel_id TEXT DEFAULT NULL,
      trust_tier TEXT DEFAULT 'STATED',
      validator TEXT DEFAULT NULL,
      validated_at TIMESTAMP DEFAULT NULL,
      validation_count INTEGER DEFAULT 0,
      event_date TEXT DEFAULT NULL,
      event_date_precision TEXT DEFAULT 'unknown',
      temporal_tags TEXT DEFAULT '[]',
      corrected_by INTEGER DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_wm_session ON working_memory(session_id);
    CREATE INDEX IF NOT EXISTS idx_wm_timestamp ON working_memory(timestamp);
    CREATE TABLE IF NOT EXISTS episodic_memory (
      rowid INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT UNIQUE NOT NULL,
      content TEXT NOT NULL,
      source TEXT,
      timestamp TEXT,
      session_id TEXT DEFAULT 'default',
      importance REAL DEFAULT 0.5,
      metadata_json TEXT,
      summary_of TEXT DEFAULT '',
      veracity TEXT DEFAULT 'unknown',
      tier INTEGER DEFAULT 1,
      degraded_at TEXT,
      memory_type TEXT DEFAULT 'unknown',
      binary_vector BLOB,
      recall_count INTEGER DEFAULT 0,
      last_recalled TIMESTAMP DEFAULT NULL,
      valid_until TIMESTAMP DEFAULT NULL,
      superseded_by TEXT DEFAULT NULL,
      scope TEXT DEFAULT 'global',
      author_id TEXT DEFAULT NULL,
      author_type TEXT DEFAULT NULL,
      channel_id TEXT DEFAULT NULL,
      trust_tier TEXT DEFAULT 'STATED',
      validator TEXT DEFAULT NULL,
      validated_at TIMESTAMP DEFAULT NULL,
      validation_count INTEGER DEFAULT 0,
      event_date TEXT DEFAULT NULL,
      event_date_precision TEXT DEFAULT 'unknown',
      temporal_tags TEXT DEFAULT '[]',
      corrected_by INTEGER DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_em_session ON episodic_memory(session_id);
    CREATE INDEX IF NOT EXISTS idx_em_timestamp ON episodic_memory(timestamp);
    CREATE TABLE IF NOT EXISTS facts (
      fact_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      subject TEXT NOT NULL,
      predicate TEXT NOT NULL,
      object TEXT NOT NULL,
      timestamp TEXT,
      source_msg_id TEXT,
      confidence REAL DEFAULT 1.0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_facts_subject ON facts(subject);
    CREATE TABLE IF NOT EXISTS triples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subject TEXT NOT NULL,
      predicate TEXT NOT NULL,
      object TEXT NOT NULL,
      valid_from TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      valid_until TEXT,
      source TEXT,
      confidence REAL DEFAULT 1.0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_working USING fts5(id UNINDEXED, content);
    CREATE TRIGGER IF NOT EXISTS wm_ai AFTER INSERT ON working_memory BEGIN
      INSERT INTO fts_working(id, content) VALUES (new.id, COALESCE(new.embed_text, new.content));
    END;
    CREATE TRIGGER IF NOT EXISTS wm_au AFTER UPDATE OF content, embed_text ON working_memory BEGIN
      DELETE FROM fts_working WHERE id = old.id;
      INSERT INTO fts_working(id, content) VALUES (new.id, COALESCE(new.embed_text, new.content));
    END;
    CREATE TRIGGER IF NOT EXISTS wm_ad AFTER DELETE ON working_memory BEGIN
      DELETE FROM fts_working WHERE id = old.id;
    END;
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_episodes USING fts5(content, content='episodic_memory', content_rowid='rowid');
    CREATE TRIGGER IF NOT EXISTS em_ai AFTER INSERT ON episodic_memory BEGIN
      INSERT INTO fts_episodes(rowid, content) VALUES (new.rowid, new.content);
    END;
    CREATE TRIGGER IF NOT EXISTS em_au AFTER UPDATE ON episodic_memory BEGIN
      INSERT INTO fts_episodes(fts_episodes, rowid, content) VALUES ('delete', old.rowid, old.content);
      INSERT INTO fts_episodes(rowid, content) VALUES (new.rowid, new.content);
    END;
    CREATE TRIGGER IF NOT EXISTS em_ad AFTER DELETE ON episodic_memory BEGIN
      INSERT INTO fts_episodes(fts_episodes, rowid, content) VALUES ('delete', old.rowid, old.content);
    END;
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_facts USING fts5(subject, predicate, object, content='facts');
    CREATE TRIGGER IF NOT EXISTS facts_ai AFTER INSERT ON facts BEGIN
      INSERT INTO fts_facts(rowid, subject, predicate, object) VALUES (new.rowid, new.subject, new.predicate, new.object);
    END;
    CREATE TRIGGER IF NOT EXISTS facts_ad AFTER DELETE ON facts BEGIN
      INSERT INTO fts_facts(fts_facts, rowid, subject, predicate, object) VALUES ('delete', old.rowid, old.subject, old.predicate, old.object);
    END;
  `);
}

function countRows(db: DatabaseSync, tables: Set<string>, table: string, where = ""): number {
  if (!tables.has(table)) return 0;
  try {
    const sql = where ? `SELECT COUNT(*) AS count FROM ${table} WHERE ${where}` : `SELECT COUNT(*) AS count FROM ${table}`;
    const row = db.prepare(sql).get() as { count?: number } | undefined;
    return typeof row?.count === "number" ? row.count : 0;
  } catch {
    return 0;
  }
}

function summarizeBank(bank: string, dbPath: string): OmpMemoryBankSummary | null {
  if (!isRegularNonSymlinkFile(dbPath)) return null;
  let db: DatabaseSync | null = null;
  try {
    const stat = statSync(dbPath);
    db = openReadOnlyDb(dbPath);
    const tables = existingTables(db);
    const wmCols = tables.has("working_memory") ? new Set(tableColumns(db, "working_memory")) : new Set<string>();
    const emCols = tables.has("episodic_memory") ? new Set(tableColumns(db, "episodic_memory")) : new Set<string>();
    const wmClauses: string[] = [];
    if (wmCols.has("superseded_by")) wmClauses.push("superseded_by IS NULL");
    if (wmCols.has("source")) wmClauses.push(`COALESCE(source, '') != '${FOX_DISTILL_CHECKPOINT_SOURCE}'`);
    const wmWhere = wmClauses.join(" AND ");
    const emWhere = emCols.has("superseded_by") ? "superseded_by IS NULL" : "";
    const workingCount = countRows(db, tables, "working_memory", wmWhere);
    const episodicCount = countRows(db, tables, "episodic_memory", emWhere);
    const factsCount = countRows(db, tables, "facts");
    const triplesCount = countRows(db, tables, "triples");
    return {
      bank,
      isDefault: bank === "default",
      dbPath,
      workingCount,
      episodicCount,
      factsCount,
      triplesCount,
      totalCount: workingCount + episodicCount + factsCount,
      updatedAt: Math.floor(stat.mtimeMs),
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error.
    }
  }
}

export function listOmpMemoryBanks(agentDir?: string): OmpMemoryBankSummary[] {
  const root = getMnemopiRoot(agentDir);
  if (!existsSync(root)) return [];

  const banks: OmpMemoryBankSummary[] = [];
  const defaultSummary = summarizeBank("default", path.join(root, "mnemopi.db"));
  if (defaultSummary) {
    banks.push(defaultSummary);
  }

  const banksDir = path.join(root, "banks");
  if (isRealDirectory(banksDir)) {
    const entries = readdirSync(banksDir, { withFileTypes: true });
    const named: OmpMemoryBankSummary[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (!isValidBankName(entry.name) || entry.name === "default") continue;
      const summary = summarizeBank(entry.name, path.join(banksDir, entry.name, "mnemopi.db"));
      if (summary) named.push(summary);
    }
    named.sort((a, b) => b.totalCount - a.totalCount || b.updatedAt - a.updatedAt || a.bank.localeCompare(b.bank));
    banks.push(...named);
  }

  return banks;
}

function tokenizeQuery(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .slice(0, 8);
}

function queryBank(
  bank: string,
  dbPath: string,
  sourceTable: "all" | OmpMemorySourceTable,
  tokens: string[],
  limitPerBank: number,
  status: OmpMemoryStatusFilter,
): OmpMemoryEntry[] {
  if (!isRegularNonSymlinkFile(dbPath)) return [];
  let db: DatabaseSync | null = null;
  const results: OmpMemoryEntry[] = [];
  try {
    db = openReadOnlyDb(dbPath);
    const tables = existingTables(db);

    const runMemoryTableQuery = (table: "working_memory" | "episodic_memory") => {
      if (!tables.has(table)) return;
      const cols = new Set(tableColumns(db!, table));
      const conditions: string[] = [];
      const params: SQLInputValue[] = [];
      const hasSuperseded = cols.has("superseded_by");
      const hasSource = cols.has("source");
      if (hasSuperseded) {
        conditions.push("COALESCE(superseded_by, '') NOT LIKE 'fox-rollback:%'");
        if (status === "active" || status === "curated") {
          conditions.push("superseded_by IS NULL");
        } else if (status === "superseded") {
          conditions.push("superseded_by IS NOT NULL");
        }
      } else if (status === "superseded") {
        return;
      }
      if (status === "curated") {
        if (!hasSource) return;
        conditions.push("source = 'fox-memory-curation'");
      }
      if (table === "working_memory" && hasSource) {
        conditions.push(`COALESCE(source, '') != '${FOX_DISTILL_CHECKPOINT_SOURCE}'`);
      }
      for (const token of tokens) {
        const pattern = `%${token}%`;
        const parts = ["LOWER(content) LIKE ?"];
        params.push(pattern);
        if (cols.has("memory_type")) {
          parts.push("LOWER(COALESCE(memory_type, '')) LIKE ?");
          params.push(pattern);
        }
        if (cols.has("source")) {
          parts.push("LOWER(COALESCE(source, '')) LIKE ?");
          params.push(pattern);
        }
        conditions.push(`(${parts.join(" OR ")})`);
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const selectCols = [
        "id",
        "content",
        cols.has("memory_type") ? "memory_type" : "'unknown' AS memory_type",
        cols.has("scope") ? "scope" : "'global' AS scope",
        cols.has("importance") ? "importance" : "0.5 AS importance",
        hasSource ? "source" : "NULL AS source",
        cols.has("timestamp") ? "timestamp" : "NULL AS timestamp",
        cols.has("created_at") ? "created_at" : "NULL AS created_at",
        cols.has("recall_count") ? "recall_count" : "0 AS recall_count",
        cols.has("trust_tier") ? "trust_tier" : "'STATED' AS trust_tier",
        cols.has("veracity") ? "veracity" : "'unknown' AS veracity",
        hasSuperseded ? "superseded_by" : "NULL AS superseded_by",
      ];
      const orderExpr = cols.has("created_at")
        ? "COALESCE(timestamp, created_at) DESC, importance DESC"
        : "importance DESC";
      const sql = `SELECT ${selectCols.join(", ")} FROM ${table} ${whereClause} ORDER BY ${orderExpr} LIMIT ?`;
      params.push(limitPerBank);
      const rows = db!.prepare(sql).all(...params) as Array<Record<string, unknown>>;
      for (const row of rows) {
        results.push({
          id: String(row.id ?? ""),
          bank,
          sourceTable: table,
          content: String(row.content ?? ""),
          memoryType: String(row.memory_type ?? "unknown"),
          scope: String(row.scope ?? "global"),
          importance: typeof row.importance === "number" ? row.importance : Number(row.importance ?? 0.5),
          source: typeof row.source === "string" ? row.source : null,
          timestamp: typeof row.timestamp === "string" ? row.timestamp : null,
          createdAt: typeof row.created_at === "string" ? row.created_at : null,
          recallCount: typeof row.recall_count === "number" ? row.recall_count : 0,
          trustTier: String(row.trust_tier ?? "STATED"),
          veracity: String(row.veracity ?? "unknown"),
          supersededBy: typeof row.superseded_by === "string" ? row.superseded_by : null,
        });
      }
    };

    if (sourceTable === "all" || sourceTable === "working_memory") {
      runMemoryTableQuery("working_memory");
    }
    if (sourceTable === "all" || sourceTable === "episodic_memory") {
      runMemoryTableQuery("episodic_memory");
    }
    if ((sourceTable === "all" || sourceTable === "facts") && status !== "curated" && status !== "superseded" && tables.has("facts")) {
      const conditions: string[] = [];
      const params: SQLInputValue[] = [];
      for (const token of tokens) {
        const pattern = `%${token}%`;
        conditions.push("(LOWER(subject) LIKE ? OR LOWER(predicate) LIKE ? OR LOWER(object) LIKE ?)");
        params.push(pattern, pattern, pattern);
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const sql = `SELECT fact_id, subject, predicate, object, confidence, timestamp, created_at FROM facts ${whereClause} ORDER BY COALESCE(timestamp, created_at) DESC, confidence DESC LIMIT ?`;
      params.push(limitPerBank);
      const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const subject = String(row.subject ?? "");
        const predicate = String(row.predicate ?? "");
        const object = String(row.object ?? "");
        results.push({
          id: String(row.fact_id ?? ""),
          bank,
          sourceTable: "facts",
          content: `${subject} ${predicate} ${object}`.trim(),
          memoryType: "fact",
          scope: bank === "default" ? "global" : "project",
          importance: typeof row.confidence === "number" ? row.confidence : 1.0,
          source: null,
          timestamp: typeof row.timestamp === "string" ? row.timestamp : null,
          createdAt: typeof row.created_at === "string" ? row.created_at : null,
          recallCount: 0,
          trustTier: "STATED",
          veracity: "confirmed",
          subject,
          predicate,
          object,
        });
      }
    }

    return results;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error.
    }
  }
}

function sortTimestamp(entry: OmpMemoryEntry): string {
  return entry.timestamp ?? entry.createdAt ?? "";
}

export function queryOmpMemories(options: OmpMemoryQueryOptions = {}): OmpMemoryEntry[] {
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(options.limit ?? DEFAULT_LIMIT)));
  const bankFilter = options.bank?.trim() || "all";
  const sourceTable = options.sourceTable ?? "all";
  const status: OmpMemoryStatusFilter = options.status ?? "active";
  const tokens = tokenizeQuery(options.query);

  let targetBanks: OmpMemoryBankSummary[];
  if (bankFilter === "all") {
    targetBanks = listOmpMemoryBanks(options.agentDir);
  } else {
    const dbPath = resolveBankDbPath(bankFilter, options.agentDir);
    if (!isRegularNonSymlinkFile(dbPath)) return [];
    targetBanks = [{
      bank: bankFilter,
      isDefault: bankFilter === "default",
      dbPath,
      workingCount: 0,
      episodicCount: 0,
      factsCount: 0,
      triplesCount: 0,
      totalCount: 0,
      updatedAt: 0,
    }];
  }

  const allEntries: OmpMemoryEntry[] = [];
  const perBankLimit = bankFilter === "all" && targetBanks.length > 4
    ? Math.max(15, Math.ceil(limit / 2))
    : limit;
  for (const bankSummary of targetBanks) {
    allEntries.push(...queryBank(bankSummary.bank, bankSummary.dbPath, sourceTable, tokens, perBankLimit, status));
  }

  allEntries.sort((a, b) => {
    if (!tokens.length && bankFilter === "all" && a.bank !== b.bank) {
      if (a.bank === "default") return -1;
      if (b.bank === "default") return 1;
    }
    return sortTimestamp(b).localeCompare(sortTimestamp(a)) || b.importance - a.importance;
  });

  return allEntries.slice(0, limit);
}

export function createOmpGlobalMemory(
  input: {
    content: string;
    memoryType?: string;
    importance?: number;
    scope?: string;
    bank?: string;
    source?: string;
    metadata?: Record<string, unknown>;
  },
  agentDir?: string,
): OmpMemoryEntry {
  const content = input.content.trim();
  if (!content) {
    throw makeHttpError("Memory content cannot be empty.", 400);
  }
  const bank = input.bank?.trim() || "default";
  const dbPath = resolveBankDbPath(bank, agentDir);
  const scope = input.scope?.trim() || (bank === "default" ? "global" : "project");
  const memoryType = input.memoryType?.trim() || "instruction";
  const rawImportance = input.importance;
  const importance =
    typeof rawImportance === "number" && Number.isFinite(rawImportance)
      ? Math.max(0, Math.min(1, rawImportance))
      : 0.85;
  const id = `mem_${randomUUID()}`;
  const nowIso = new Date().toISOString();
  const source = input.source?.trim() || "foxnio-ui";
  const metadataJson = input.metadata ? JSON.stringify(input.metadata) : null;

  const db = openWritableDb(dbPath);
  try {
    db.prepare(`
      INSERT INTO working_memory (
        id, content, source, timestamp, session_id, importance, metadata_json,
        veracity, memory_type, scope, trust_tier, created_at
      ) VALUES (?, ?, ?, ?, 'default', ?, ?, 'confirmed', ?, ?, 'STATED', ?)
    `).run(id, content, source, nowIso, importance, metadataJson, memoryType, scope, nowIso);
  } finally {
    db.close();
  }

  return {
    id,
    bank,
    sourceTable: "working_memory",
    content,
    memoryType,
    scope,
    importance,
    source,
    timestamp: nowIso,
    createdAt: nowIso,
    recallCount: 0,
    trustTier: "STATED",
    veracity: "confirmed",
  };
}

export function updateOmpMemory(
  input: {
    id: string;
    bank: string;
    sourceTable: "working_memory" | "episodic_memory";
    content?: string;
    importance?: number;
    memoryType?: string;
    scope?: string;
  },
  agentDir?: string,
): OmpMemoryEntry | null {
  const dbPath = resolveBankDbPath(input.bank, agentDir);
  if (!isRegularNonSymlinkFile(dbPath)) return null;
  if (input.sourceTable !== "working_memory" && input.sourceTable !== "episodic_memory") {
    throw makeHttpError(`Unsupported editable memory table: ${input.sourceTable}`, 400);
  }

  const updates: string[] = [];
  const params: SQLInputValue[] = [];
  if (typeof input.content === "string") {
    const trimmed = input.content.trim();
    if (!trimmed) throw makeHttpError("Memory content cannot be empty.", 400);
    updates.push("content = ?");
    params.push(trimmed);
  }
  if (typeof input.importance === "number" && Number.isFinite(input.importance)) {
    updates.push("importance = ?");
    params.push(Math.max(0, Math.min(1, input.importance)));
  }
  if (typeof input.memoryType === "string" && input.memoryType.trim()) {
    updates.push("memory_type = ?");
    params.push(input.memoryType.trim());
  }
  if (typeof input.scope === "string" && input.scope.trim()) {
    updates.push("scope = ?");
    params.push(input.scope.trim());
  }
  if (updates.length === 0) {
    throw makeHttpError("No editable fields supplied.", 400);
  }

  const db = openWritableDb(dbPath);
  try {
    params.push(input.id);
    const info = db
      .prepare(`UPDATE ${input.sourceTable} SET ${updates.join(", ")} WHERE id = ?`)
      .run(...params);
    if (!info.changes) return null;
    const row = db
      .prepare(
        `SELECT id, content, memory_type, scope, importance, source, timestamp, created_at, recall_count, trust_tier, veracity FROM ${input.sourceTable} WHERE id = ?`,
      )
      .get(input.id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id ?? input.id),
      bank: input.bank,
      sourceTable: input.sourceTable,
      content: String(row.content ?? ""),
      memoryType: String(row.memory_type ?? "unknown"),
      scope: String(row.scope ?? "global"),
      importance: typeof row.importance === "number" ? row.importance : 0.5,
      source: typeof row.source === "string" ? row.source : null,
      timestamp: typeof row.timestamp === "string" ? row.timestamp : null,
      createdAt: typeof row.created_at === "string" ? row.created_at : null,
      recallCount: typeof row.recall_count === "number" ? row.recall_count : 0,
      trustTier: String(row.trust_tier ?? "STATED"),
      veracity: String(row.veracity ?? "unknown"),
    };
  } finally {
    db.close();
  }
}

export function deleteOmpMemory(
  input: {
    id: string;
    bank: string;
    sourceTable: OmpMemorySourceTable;
  },
  agentDir?: string,
): boolean {
  const dbPath = resolveBankDbPath(input.bank, agentDir);
  if (!isRegularNonSymlinkFile(dbPath)) return false;

  const idColumn = input.sourceTable === "facts" ? "fact_id" : "id";
  const db = openWritableDb(dbPath);
  try {
    const tables = existingTables(db);
    if (!tables.has(input.sourceTable)) return false;
    const info = db.prepare(`DELETE FROM ${input.sourceTable} WHERE ${idColumn} = ?`).run(input.id);
    return Number(info.changes ?? 0) > 0;
  } finally {
    db.close();
  }
}

export function restoreOmpMemory(
  input: {
    id: string;
    bank: string;
    sourceTable: "working_memory" | "episodic_memory";
  },
  agentDir?: string,
): boolean {
  if (input.sourceTable !== "working_memory" && input.sourceTable !== "episodic_memory") {
    return false;
  }
  const dbPath = resolveBankDbPath(input.bank, agentDir);
  if (!isRegularNonSymlinkFile(dbPath)) return false;

  const db = openWritableDb(dbPath);
  try {
    const tables = existingTables(db);
    if (!tables.has(input.sourceTable)) return false;
    const cols = new Set(tableColumns(db, input.sourceTable));
    if (!cols.has("superseded_by")) return false;
    const info = db
      .prepare(`UPDATE ${input.sourceTable} SET superseded_by = NULL WHERE id = ? AND superseded_by IS NOT NULL`)
      .run(input.id);
    return Number(info.changes ?? 0) > 0;
  } finally {
    db.close();
  }
}

export function parseLegacyFoxMemoryLines(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/);
  const items: string[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("<!--") && trimmed.endsWith("-->")) continue;
    if (/^[-*_]{3,}$/.test(trimmed)) continue;
    const cleaned = trimmed.replace(/^(?:[-*+]|\d+\.)\s+/, "").trim();
    if (cleaned) items.push(cleaned);
  }
  return items;
}

export function normalizeMemoryText(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function existingDefaultMemoryContentSet(agentDir?: string): Set<string> {
  const dbPath = resolveBankDbPath("default", agentDir);
  const existing = new Set<string>();
  if (!isRegularNonSymlinkFile(dbPath)) return existing;
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnlyDb(dbPath);
    const tables = existingTables(db);
    for (const table of ["working_memory", "episodic_memory"]) {
      if (!tables.has(table)) continue;
      const rows = db.prepare(`SELECT content FROM ${table}`).all() as Array<{ content?: string }>;
      for (const row of rows) {
        if (typeof row.content === "string") {
          existing.add(normalizeMemoryText(row.content));
        }
      }
    }
  } catch {
    // Ignore read errors when probing existing entries.
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error.
    }
  }
  return existing;
}

export function migrateLegacyFoxMemoryMdToNative(
  agentDir?: string,
  markdownOverride?: string,
): OmpMemoryMigrationResult {
  const content = markdownOverride ?? readFoxMemory().content;
  const items = parseLegacyFoxMemoryLines(content);
  if (items.length === 0) {
    return { migrated: 0, skipped: 0, total: 0 };
  }

  const existing = existingDefaultMemoryContentSet(agentDir);
  let migrated = 0;
  let skipped = 0;

  for (const item of items) {
    const normalized = normalizeMemoryText(item);
    if (existing.has(normalized)) {
      skipped += 1;
      continue;
    }
    createOmpGlobalMemory(
      {
        content: item,
        memoryType: "instruction",
        importance: 0.9,
        scope: "global",
        bank: "default",
        source: "fox-memory-md-migration",
        metadata: { migratedFrom: "fox/MEMORY.md" },
      },
      agentDir,
    );
    existing.add(normalized);
    migrated += 1;
  }

  return { migrated, skipped, total: items.length };
}

export function readOmpMemoryConfigStatus(agentDir?: string): OmpMemoryConfigStatus {
  const { settings } = readNativeSettings();
  const legacyPath = getFoxMemoryPath();
  const legacyExists = isRegularNonSymlinkFile(legacyPath);
  let pendingCount = 0;
  if (legacyExists) {
    try {
      const items = parseLegacyFoxMemoryLines(readFoxMemory().content);
      if (items.length > 0) {
        const existing = existingDefaultMemoryContentSet(agentDir);
        pendingCount = items.filter((item) => !existing.has(normalizeMemoryText(item))).length;
      }
    } catch {
      pendingCount = 0;
    }
  }
  return {
    backend: settings.memory?.backend ?? "off",
    scoping: settings.mnemopi?.scoping ?? "per-project-tagged",
    autoRecall: settings.mnemopi?.autoRecall ?? true,
    autoRetain: settings.mnemopi?.autoRetain ?? true,
    autolearnEnabled: settings.autolearn?.enabled ?? false,
    mnemopiRoot: getMnemopiRoot(agentDir),
    legacyFoxMemoryPath: legacyPath,
    legacyFoxMemoryExists: legacyExists,
    legacyFoxMemoryPendingCount: pendingCount,
  };
}

function mergeKeyedTable(
  srcDb: DatabaseSync,
  dstDb: DatabaseSync,
  table: string,
  excludeCols: Set<string>,
): number {
  const srcCols = tableColumns(srcDb, table);
  const dstColSet = new Set(tableColumns(dstDb, table));
  const sharedCols = srcCols.filter((c) => dstColSet.has(c) && !excludeCols.has(c));
  if (sharedCols.length === 0) return 0;

  const colList = sharedCols.join(", ");
  const placeholders = sharedCols.map(() => "?").join(", ");
  const selectStmt = srcDb.prepare(`SELECT ${colList} FROM ${table}`);
  const insertStmt = dstDb.prepare(`INSERT OR IGNORE INTO ${table} (${colList}) VALUES (${placeholders})`);

  let merged = 0;
  for (const row of selectStmt.all() as Array<Record<string, SQLInputValue>>) {
    const values = sharedCols.map((col) => row[col] ?? null);
    const info = insertStmt.run(...values);
    merged += Number(info.changes ?? 0);
  }
  return merged;
}

function mergeTriplesTable(srcDb: DatabaseSync, dstDb: DatabaseSync): number {
  const existingRows = dstDb
    .prepare("SELECT subject, predicate, object, COALESCE(valid_from, '') AS valid_from FROM triples")
    .all() as Array<{ subject: string; predicate: string; object: string; valid_from: string }>;
  const seen = new Set(
    existingRows.map((r) => `${r.subject}\u0000${r.predicate}\u0000${r.object}\u0000${r.valid_from}`),
  );

  const srcCols = tableColumns(srcDb, "triples");
  const dstColSet = new Set(tableColumns(dstDb, "triples"));
  const sharedCols = srcCols.filter((c) => dstColSet.has(c) && c !== "id");
  if (!sharedCols.includes("subject") || !sharedCols.includes("predicate") || !sharedCols.includes("object")) {
    return 0;
  }

  const colList = sharedCols.join(", ");
  const placeholders = sharedCols.map(() => "?").join(", ");
  const insertStmt = dstDb.prepare(`INSERT INTO triples (${colList}) VALUES (${placeholders})`);

  let merged = 0;
  for (const row of srcDb.prepare(`SELECT ${colList} FROM triples`).all() as Array<Record<string, SQLInputValue>>) {
    const key = `${String(row.subject ?? "")}\u0000${String(row.predicate ?? "")}\u0000${String(row.object ?? "")}\u0000${String(row.valid_from ?? "")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    insertStmt.run(...sharedCols.map((col) => row[col] ?? null));
    merged += 1;
  }
  return merged;
}

function mergeMemoriaTable(
  srcDb: DatabaseSync,
  dstDb: DatabaseSync,
  table: string,
  pkCol: string,
  dedupeCols: string[],
): number {
  const srcCols = tableColumns(srcDb, table);
  const dstColSet = new Set(tableColumns(dstDb, table));
  const sharedCols = srcCols.filter((c) => dstColSet.has(c) && c !== pkCol);
  if (sharedCols.length === 0 || !dedupeCols.every((c) => dstColSet.has(c) && srcCols.includes(c))) {
    return 0;
  }

  const existing = dstDb
    .prepare(`SELECT ${dedupeCols.join(", ")} FROM ${table}`)
    .all() as Array<Record<string, unknown>>;
  const seen = new Set(
    existing.map((row) => dedupeCols.map((c) => String(row[c] ?? "")).join("\u0000")),
  );

  const colList = sharedCols.join(", ");
  const placeholders = sharedCols.map(() => "?").join(", ");
  const insertStmt = dstDb.prepare(`INSERT INTO ${table} (${colList}) VALUES (${placeholders})`);

  let merged = 0;
  for (const row of srcDb.prepare(`SELECT ${colList} FROM ${table}`).all() as Array<Record<string, SQLInputValue>>) {
    const key = dedupeCols.map((c) => String(row[c] ?? "")).join("\u0000");
    if (seen.has(key)) continue;
    seen.add(key);
    insertStmt.run(...sharedCols.map((col) => row[col] ?? null));
    merged += 1;
  }
  return merged;
}

const OPTIONAL_MNEMOPI_TABLES = [
  "memory_embeddings",
  "annotations",
  "graph_edges",
  "gists",
  "memoria_facts",
  "memoria_instructions",
  "memoria_preferences",
  "memoria_timelines",
  "memoria_kg",
] as const;

function ensureOptionalTableFromSource(
  srcDb: DatabaseSync,
  dstDb: DatabaseSync,
  srcTables: Set<string>,
  dstTables: Set<string>,
  table: string,
): void {
  if (!srcTables.has(table) || dstTables.has(table)) return;
  const row = srcDb
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { sql?: string } | undefined;
  if (typeof row?.sql !== "string" || !row.sql.trim()) return;
  dstDb.exec(row.sql.replace(/^CREATE\s+TABLE\s+/i, "CREATE TABLE IF NOT EXISTS "));
  const indexRows = srcDb
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL")
    .all(table) as Array<{ sql?: string }>;
  for (const idx of indexRows) {
    if (typeof idx.sql !== "string" || !idx.sql.trim()) continue;
    dstDb.exec(idx.sql.replace(/^CREATE\s+(UNIQUE\s+)?INDEX\s+/i, "CREATE $1INDEX IF NOT EXISTS "));
  }
  dstTables.add(table);
}

function mergeSingleMnemopiDb(srcDbPath: string, dstDbPath: string): { bankCreated: boolean; rowsMerged: number } {
  const existedBefore = isRegularNonSymlinkFile(dstDbPath);
  const srcDb = openReadOnlyDb(srcDbPath);
  const dstDb = openWritableDb(dstDbPath);

  try {
    const srcTables = existingTables(srcDb);
    const dstTables = existingTables(dstDb);
    let rowsMerged = 0;

    for (const table of OPTIONAL_MNEMOPI_TABLES) {
      ensureOptionalTableFromSource(srcDb, dstDb, srcTables, dstTables, table);
    }

    dstDb.exec("BEGIN IMMEDIATE");
    try {
      if (srcTables.has("working_memory") && dstTables.has("working_memory")) {
        rowsMerged += mergeKeyedTable(srcDb, dstDb, "working_memory", new Set());
      }
      if (srcTables.has("episodic_memory") && dstTables.has("episodic_memory")) {
        rowsMerged += mergeKeyedTable(srcDb, dstDb, "episodic_memory", new Set(["rowid"]));
      }
      if (srcTables.has("facts") && dstTables.has("facts")) {
        rowsMerged += mergeKeyedTable(srcDb, dstDb, "facts", new Set());
      }
      if (srcTables.has("triples") && dstTables.has("triples")) {
        rowsMerged += mergeTriplesTable(srcDb, dstDb);
      }
      if (srcTables.has("memory_embeddings") && dstTables.has("memory_embeddings")) {
        rowsMerged += mergeKeyedTable(srcDb, dstDb, "memory_embeddings", new Set());
      }
      if (srcTables.has("annotations") && dstTables.has("annotations")) {
        rowsMerged += mergeKeyedTable(srcDb, dstDb, "annotations", new Set(["id"]));
      }
      if (srcTables.has("graph_edges") && dstTables.has("graph_edges")) {
        rowsMerged += mergeKeyedTable(srcDb, dstDb, "graph_edges", new Set(["id"]));
      }
      if (srcTables.has("gists") && dstTables.has("gists")) {
        rowsMerged += mergeKeyedTable(srcDb, dstDb, "gists", new Set());
      }
      if (srcTables.has("memoria_facts") && dstTables.has("memoria_facts")) {
        rowsMerged += mergeMemoriaTable(srcDb, dstDb, "memoria_facts", "id", ["session_id", "fact_type", "key", "value"]);
      }
      if (srcTables.has("memoria_instructions") && dstTables.has("memoria_instructions")) {
        rowsMerged += mergeMemoriaTable(srcDb, dstDb, "memoria_instructions", "id", ["session_id", "instruction"]);
      }
      if (srcTables.has("memoria_preferences") && dstTables.has("memoria_preferences")) {
        rowsMerged += mergeMemoriaTable(srcDb, dstDb, "memoria_preferences", "id", ["session_id", "preference", "topic"]);
      }
      if (srcTables.has("memoria_timelines") && dstTables.has("memoria_timelines")) {
        rowsMerged += mergeMemoriaTable(srcDb, dstDb, "memoria_timelines", "event_id", ["session_id", "date", "description"]);
      }
      if (srcTables.has("memoria_kg") && dstTables.has("memoria_kg")) {
        rowsMerged += mergeMemoriaTable(srcDb, dstDb, "memoria_kg", "id", ["session_id", "subject", "predicate", "object"]);
      }
      dstDb.exec("COMMIT");
    } catch (error) {
      if (dstDb.isTransaction) dstDb.exec("ROLLBACK");
      throw error;
    }

    return { bankCreated: !existedBefore, rowsMerged };
  } finally {
    try {
      srcDb.close();
    } catch {
      // Ignore close error.
    }
    try {
      dstDb.close();
    } catch {
      // Ignore close error.
    }
  }
}

export function mergeOmpMnemopiDir(sourceAgentDir: string, targetAgentDir: string): OmpMnemopiMergeResult {
  const srcRoot = getMnemopiRoot(sourceAgentDir);
  if (!isRealDirectory(srcRoot)) {
    return { banksCopied: 0, rowsMerged: 0 };
  }
  const dstRoot = getMnemopiRoot(targetAgentDir);
  mkdirSync(dstRoot, { recursive: true });

  let banksCopied = 0;
  let rowsMerged = 0;

  const srcDefaultDb = path.join(srcRoot, "mnemopi.db");
  if (isRegularNonSymlinkFile(srcDefaultDb)) {
    const res = mergeSingleMnemopiDb(srcDefaultDb, path.join(dstRoot, "mnemopi.db"));
    if (res.bankCreated) banksCopied += 1;
    rowsMerged += res.rowsMerged;
  }

  const srcBanksDir = path.join(srcRoot, "banks");
  if (isRealDirectory(srcBanksDir)) {
    for (const entry of readdirSync(srcBanksDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (!isValidBankName(entry.name) || entry.name === "default") continue;
      const srcBankDb = path.join(srcBanksDir, entry.name, "mnemopi.db");
      if (!isRegularNonSymlinkFile(srcBankDb)) continue;
      const dstBankDb = path.join(dstRoot, "banks", entry.name, "mnemopi.db");
      const res = mergeSingleMnemopiDb(srcBankDb, dstBankDb);
      if (res.bankCreated) banksCopied += 1;
      rowsMerged += res.rowsMerged;
    }
  }

  return { banksCopied, rowsMerged };
}
