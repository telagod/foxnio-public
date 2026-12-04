import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { getAllowedFileRoots, isPathWithinRoots } from "../file-access";
import { discoverSkills, parseSkillFrontmatter } from "../skills-service";
import { isFoxWorkspacePath } from "../fox/workspace-path";
import { getAgentDir } from "./paths";
import {
  FOX_DISTILL_CHECKPOINT_SOURCE,
  existingTables,
  isRegularNonSymlinkFile,
  listOmpMemoryBanks,
  normalizeMemoryText,
  openReadOnlyDb,
  openWritableDb,
  resolveBankDbPath,
  tableColumns,
  type OmpMemoryBankSummary,
  type OmpMemorySourceTable,
} from "./memory-store";

export type DistillFocus = "all" | "skills" | "skill_audit" | "preferences" | "prompt_audit" | "memory_health";

export interface OmpMemoryDistillCheckpoint {
  lastDistilledAt: string | null;
  lastBatchId: string | null;
  dismissedFingerprints: string[];
}

export interface OmpMemoryDistillHealthSummary {
  lastDistilledAt: string | null;
  lastBatchId: string | null;
  totalBanks: number;
  activeWorkingCount: number;
  activeEpisodicCount: number;
  newHighSignalSinceLastDistill: number;
  duplicateClusterCount: number;
  noiseTranscriptCount: number;
  fragmentBankEntryCount: number;
  staleZeroRecallCount: number;
  supersededCount: number;
}

export interface DistillSignalEntry {
  id: string;
  bank: string;
  projectPath: string | null;
  sourceTable: "working_memory" | "episodic_memory" | "memoria_preferences" | "memoria_instructions";
  source: string | null;
  memoryType: string;
  scope: string;
  importance: number;
  recallCount: number;
  trustTier: string;
  timestamp: string | null;
  charLength: number;
  preview: string;
  truncated: boolean;
  fingerprint: string;
  trappedInProjectBank?: boolean;
}

export interface DuplicateMemoryMember {
  id: string;
  bank: string;
  sourceTable: "working_memory" | "episodic_memory";
  source: string | null;
  recallCount: number;
  importance: number;
  timestamp: string | null;
  preview: string;
}

export interface DuplicateMemoryCluster {
  fingerprint: string;
  count: number;
  banks: string[];
  members: DuplicateMemoryMember[];
}

export interface NoiseMemoryCandidate {
  id: string;
  bank: string;
  sourceTable: "working_memory" | "episodic_memory";
  reason: "interrupted_resume_template" | "oversized_transcript";
  charLength: number;
  recallCount: number;
  timestamp: string | null;
  preview: string;
}

export interface StaleMemoryCandidate {
  id: string;
  bank: string;
  sourceTable: "working_memory" | "episodic_memory";
  ageDays: number;
  source: string | null;
  importance: number;
  timestamp: string | null;
  preview: string;
}

export interface PromptFileBaseline {
  exists: boolean;
  path: string;
  bytes: number;
  truncated: boolean;
  content: string;
}

export interface DiscoveredSkillSummary {
  name: string;
  description: string;
  source: string;
  scope: string;
  filePath: string;
  disableModelInvocation: boolean;
}

export interface OmpMemoryDistillDigest {
  generatedAt: string;
  checkpoint: OmpMemoryDistillCheckpoint;
  appliedSince: string | null;
  bankProjectMap: Record<string, string | null>;
  skillSignals: DistillSignalEntry[];
  preferenceSignals: DistillSignalEntry[];
  promptBaseline: {
    globalRules: PromptFileBaseline;
    globalAgents: PromptFileBaseline;
    projectAgents: Array<{ projectPath: string; file: PromptFileBaseline }>;
    installedSkills: DiscoveredSkillSummary[];
  } | null;
  memoryHealth: {
    summary: OmpMemoryDistillHealthSummary;
    duplicateClusters: DuplicateMemoryCluster[];
    noiseCandidates: NoiseMemoryCandidate[];
    fragmentBankHighlights: DistillSignalEntry[];
    staleCandidates: StaleMemoryCandidate[];
    recentBatches: string[];
  } | null;
}

export type WriteOmpKnowledgeInput =
  | {
      kind: "skill";
      scope: "global" | "project";
      slug: string;
      projectPath?: string;
      content: string;
      overwrite?: boolean;
    }
  | {
      kind: "prompt";
      target: "global_rules" | "global_agents" | "project_agents";
      projectPath?: string;
      content: string;
    };

export interface WriteOmpKnowledgeResult {
  written: true;
  kind: "skill" | "prompt";
  path: string;
  backupPath: string | null;
  bytes: number;
  updatedAt: string;
}

export type MemoryCurationOp =
  | {
      op: "merge_supersede";
      targetBank: string;
      content: string;
      memoryType?: string;
      scope?: string;
      importance?: number;
      sourceEntries: Array<{
        bank: string;
        sourceTable: "working_memory" | "episodic_memory";
        id: string;
      }>;
    }
  | {
      op: "promote";
      fromBank: string;
      sourceTable: "working_memory" | "episodic_memory";
      id: string;
      toBank?: string;
      scope?: string;
      contentOverride?: string;
      memoryType?: string;
      importance?: number;
    }
  | {
      op: "supersede";
      bank: string;
      sourceTable: "working_memory" | "episodic_memory";
      id: string;
      reason: string;
    }
  | {
      op: "reclassify";
      bank: string;
      sourceTable: "working_memory" | "episodic_memory";
      id: string;
      memoryType?: string;
      importance?: number;
      scope?: string;
      validUntil?: string | null;
    }
  | {
      op: "hard_delete";
      bank: string;
      sourceTable: OmpMemorySourceTable;
      id: string;
    }
  | {
      op: "record_checkpoint";
      dismissedFingerprints?: string[];
    }
  | {
      op: "rollback_batch";
      batchId: string;
    };

export interface CurateOmpMemoriesResult {
  applied: boolean;
  dryRun: boolean;
  batchId: string;
  summary: {
    mergedCount: number;
    promotedCount: number;
    supersededCount: number;
    reclassifiedCount: number;
    hardDeletedCount: number;
    rolledBackRestoredCount: number;
    rolledBackRevertedCount: number;
    checkpointRecorded: boolean;
  };
  results: Array<{ op: string; ok: boolean; detail: string }>;
}

const VALID_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VALID_BATCH_ID_RE = /^[a-zA-Z0-9._-]{4,80}$/;
const FRAGMENT_BANK_RE = /^(tmp-|default-|fox-)/;
const HIGH_SIGNAL_SOURCES = new Set([
  "coding-agent-learn",
  "coding-agent-retain",
  "foxnio-ui",
  "fox-memory-md-migration",
  "fox-memory-curation",
]);
const PREFERENCE_MEM_TYPES = new Set(["instruction", "preference", "decision"]);
const PREFERENCE_TEXT_RE =
  /不要|必须|严禁|始终|反感|讨厌|偏好|一律|优先|规则|硬标准|\b(never|always|prefer|must\s+not|avoid|do\s+not)\b/i;
const INTERRUPTED_RESUME_RE =
  /session\s+interrupted(?:\s+and|\s*\+)\s*resumed|resuming\s+from\s+interrupted\s+task|goal\s+remains:/i;
const TRIVIAL_CHAT_ACK_RE =
  /^(?:reply\s+with\s+only\s+ok(?:\s+ok)?|ok+|ping|pong|test|hello|hi|继续|好|好的|收到|嗯+|谢谢|done)[.!?。！？\s]*$/i;

export function isDeterministicNoiseMemory(content: string, source?: string | null): boolean {
  const trimmed = content.trim();
  if (!trimmed) return true;
  if (INTERRUPTED_RESUME_RE.test(trimmed)) return true;

  const isTranscriptLike =
    source === "coding-agent-transcript"
    || source === "sleep_consolidation"
    || /^\[(?:role:\s*user|coding-agent-transcript)\]/i.test(trimmed);
  if (!isTranscriptLike) return false;

  const stripped = trimmed
    .replace(/\[(?:role:\s*(?:user|assistant)|user:end|assistant:end|coding-agent-transcript)\]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped) return true;
  if (stripped.length <= 64 && TRIVIAL_CHAT_ACK_RE.test(stripped)) return true;
  const tokens = stripped.split(" ").filter(Boolean);
  if (tokens.length <= 6 && tokens.every((tok) => /^(?:ok|继续|好|好的|yes|ping)$/i.test(tok))) {
    return true;
  }
  return false;
}

export function isEphemeralTempPath(
  targetPath?: string | null,
  allowedProjectRoots?: Set<string> | string[],
): boolean {
  const raw = targetPath?.trim();
  if (!raw) return false;
  const resolved = existsSync(raw) ? realpathSync(raw) : path.resolve(raw);
  if (allowedProjectRoots) {
    const allowedSet = new Set(
      Array.from(allowedProjectRoots, (r) => (existsSync(r) ? realpathSync(r) : path.resolve(r))),
    );
    if (isPathWithinRoots(resolved, allowedSet)) return false;
  }
  const tempRoots = new Set<string>(["/tmp", "/var/tmp", path.resolve(tmpdir())]);
  for (const candidate of [...tempRoots]) {
    if (existsSync(candidate)) tempRoots.add(realpathSync(candidate));
  }
  for (const root of tempRoots) {
    if (resolved === root || resolved.startsWith(`${root}${path.sep}`)) return true;
  }
  return false;
}

const DAY_MS = 86_400_000;
const MAX_DISMISSED_FINGERPRINTS = 500;
const MAX_SKILL_BYTES = 64 * 1024;
const MAX_GLOBAL_RULES_BYTES = 16 * 1024;
const MAX_AGENTS_MD_BYTES = 32 * 1024;
const MAX_BASELINE_PREVIEW_CHARS = 12_000;
const MAX_SIGNAL_PREVIEW_CHARS = 600;
const DEFAULT_DIGEST_LIMIT = 40;
const MAX_DIGEST_LIMIT = 2000;
export const MAX_CURATION_BATCH_OPS = 2000;

function makeError(message: string, statusCode = 400): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

export function fingerprintContent(text: string): string {
  const normalized = normalizeMemoryText(text).slice(0, 160);
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

function previewText(text: string, maxChars = MAX_SIGNAL_PREVIEW_CHARS): { preview: string; truncated: boolean } {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return { preview: trimmed, truncated: false };
  }
  return { preview: `${trimmed.slice(0, maxChars)}…`, truncated: true };
}

function formatTimestampCompact(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${y}${m}${d}-${hh}${mm}${ss}`;
}

function sanitizeSupersedeReason(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._:/-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return cleaned || "curated";
}

function parseJsonObjectSafe(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function readDistillCheckpoint(agentDir?: string): OmpMemoryDistillCheckpoint {
  const empty: OmpMemoryDistillCheckpoint = {
    lastDistilledAt: null,
    lastBatchId: null,
    dismissedFingerprints: [],
  };
  let dbPath: string;
  try {
    dbPath = resolveBankDbPath("default", agentDir);
  } catch {
    return empty;
  }
  if (!isRegularNonSymlinkFile(dbPath)) return empty;

  let db: DatabaseSync | null = null;
  try {
    db = openReadOnlyDb(dbPath);
    const tables = existingTables(db);
    if (!tables.has("working_memory")) return empty;
    const cols = new Set(tableColumns(db, "working_memory"));
    if (!cols.has("source")) return empty;

    const whereClauses = [`source = ?`];
    if (cols.has("superseded_by")) {
      whereClauses.push("superseded_by IS NULL");
    }
    const orderExpr = cols.has("created_at") ? "COALESCE(timestamp, created_at) DESC" : "timestamp DESC";
    const row = db
      .prepare(`SELECT content, metadata_json, timestamp FROM working_memory WHERE ${whereClauses.join(" AND ")} ORDER BY ${orderExpr} LIMIT 1`)
      .get(FOX_DISTILL_CHECKPOINT_SOURCE) as { content?: string; metadata_json?: string; timestamp?: string } | undefined;
    if (!row) return empty;

    const parsedMeta = parseJsonObjectSafe(row.metadata_json) ?? parseJsonObjectSafe(row.content);
    const lastDistilledAt =
      typeof parsedMeta?.lastDistilledAt === "string"
        ? parsedMeta.lastDistilledAt
        : typeof row.timestamp === "string"
          ? row.timestamp
          : null;
    const lastBatchId = typeof parsedMeta?.lastBatchId === "string" ? parsedMeta.lastBatchId : null;
    const dismissed = Array.isArray(parsedMeta?.dismissedFingerprints)
      ? parsedMeta.dismissedFingerprints.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
    return {
      lastDistilledAt,
      lastBatchId,
      dismissedFingerprints: [...new Set(dismissed)].slice(-MAX_DISMISSED_FINGERPRINTS),
    };
  } catch {
    return empty;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error.
    }
  }
}

export function recordDistillCheckpoint(
  input: {
    batchId?: string | null;
    dismissedFingerprints?: string[];
  },
  agentDir?: string,
): OmpMemoryDistillCheckpoint {
  const previous = readDistillCheckpoint(agentDir);
  const mergedFingerprints = [...new Set([
    ...previous.dismissedFingerprints,
    ...(input.dismissedFingerprints ?? []).map((s) => s.trim()).filter(Boolean),
  ])].slice(-MAX_DISMISSED_FINGERPRINTS);

  const nowIso = new Date().toISOString();
  const nextCheckpoint: OmpMemoryDistillCheckpoint = {
    lastDistilledAt: nowIso,
    lastBatchId: input.batchId ?? previous.lastBatchId ?? null,
    dismissedFingerprints: mergedFingerprints,
  };

  const dbPath = resolveBankDbPath("default", agentDir);
  const db = openWritableDb(dbPath);
  const id = `chk_${randomUUID()}`;
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        "UPDATE working_memory SET superseded_by = ? WHERE source = ? AND superseded_by IS NULL",
      ).run(`superseded:${id}`, FOX_DISTILL_CHECKPOINT_SOURCE);

      const payloadJson = JSON.stringify(nextCheckpoint);
      db.prepare(`
        INSERT INTO working_memory (
          id, content, source, timestamp, session_id, importance, metadata_json,
          veracity, memory_type, scope, trust_tier, created_at
        ) VALUES (?, ?, ?, ?, 'default', 0.1, ?, 'confirmed', 'distill_checkpoint', 'bank', 'STATED', ?)
      `).run(
        id,
        `FOX distill checkpoint @ ${nowIso}`,
        FOX_DISTILL_CHECKPOINT_SOURCE,
        nowIso,
        payloadJson,
        nowIso,
      );
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }

  return nextCheckpoint;
}

export function loadRegisteredProjectPaths(agentDir?: string): string[] {
  const dir = agentDir ?? getAgentDir();
  const projectsPath = path.join(dir, "projects.json");
  if (!existsSync(projectsPath)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(projectsPath, "utf8"));
    const items = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { projects?: unknown }).projects)
        ? (parsed as { projects: unknown[] }).projects
        : [];
    const results: string[] = [];
    for (const item of items) {
      const p = typeof item === "string"
        ? item
        : item && typeof item === "object" && typeof (item as { path?: unknown }).path === "string"
          ? (item as { path: string }).path
          : null;
      if (p && p.trim() && !isFoxWorkspacePath(p)) {
        results.push(path.resolve(p.trim()));
      }
    }
    return [...new Set(results)];
  } catch {
    return [];
  }
}

function resolveBankProjectPath(
  bank: string,
  registeredPaths: string[],
  cwdHints: string[],
): string | null {
  if (bank === "default") return null;

  for (const hint of cwdHints) {
    if (!hint || hint === "/tmp" || isFoxWorkspacePath(hint)) continue;
    const base = path.basename(hint).toLowerCase();
    if (base && (bank.toLowerCase().startsWith(`${base}-`) || bank.toLowerCase() === base)) {
      return hint;
    }
  }

  const slugMatch = /^(.+)-[a-z0-9]{6,}$/i.exec(bank);
  const bankSlug = (slugMatch ? slugMatch[1] : bank).toLowerCase();
  for (const proj of registeredPaths) {
    if (path.basename(proj).toLowerCase() === bankSlug) {
      return proj;
    }
  }

  for (const hint of cwdHints) {
    if (hint && hint !== "/tmp" && !isFoxWorkspacePath(hint)) {
      return hint;
    }
  }
  return null;
}

function extractBatchIdFromSupersededBy(value: string): string | null {
  const match = /^fox-batch:([^:]+):/.exec(value);
  return match ? match[1] : null;
}

interface InternalScanResult {
  summary: OmpMemoryDistillHealthSummary;
  bankProjectMap: Record<string, string | null>;
  skillSignals: DistillSignalEntry[];
  preferenceSignals: DistillSignalEntry[];
  duplicateClusters: DuplicateMemoryCluster[];
  noiseCandidates: NoiseMemoryCandidate[];
  fragmentBankHighlights: DistillSignalEntry[];
  staleCandidates: StaleMemoryCandidate[];
  recentBatches: string[];
}

function scanBanksForDistillation(options: {
  agentDir?: string;
  banks?: string[];
  sinceIso: string | null;
  dismissed: Set<string>;
  registeredProjectPaths?: string[];
  nowMs?: number;
}): InternalScanResult {
  const nowMs = options.nowMs ?? Date.now();
  const sinceMs = options.sinceIso ? Date.parse(options.sinceIso) : Number.NaN;
  const hasValidSince = Number.isFinite(sinceMs);
  const checkpoint = readDistillCheckpoint(options.agentDir);
  const registeredPaths = [
    ...new Set([
      ...(options.registeredProjectPaths ?? []),
      ...loadRegisteredProjectPaths(options.agentDir),
    ]),
  ];

  const allBanks: OmpMemoryBankSummary[] = listOmpMemoryBanks(options.agentDir);
  const bankFilter = options.banks && options.banks.length > 0 ? new Set(options.banks) : null;
  const targetBanks = bankFilter ? allBanks.filter((b) => bankFilter.has(b.bank)) : allBanks;

  let activeWorkingCount = 0;
  let activeEpisodicCount = 0;
  let newHighSignalSinceLastDistill = 0;
  let noiseTranscriptCount = 0;
  let fragmentBankEntryCount = 0;
  let staleZeroRecallCount = 0;
  let supersededCount = 0;

  const bankProjectMap: Record<string, string | null> = {};
  const skillSignals: DistillSignalEntry[] = [];
  const preferenceSignals: DistillSignalEntry[] = [];
  const fragmentBankHighlights: DistillSignalEntry[] = [];
  const noiseCandidates: NoiseMemoryCandidate[] = [];
  const staleCandidates: StaleMemoryCandidate[] = [];
  const recentBatchesSet = new Set<string>();

  const dupBuckets = new Map<string, DuplicateMemoryMember[]>();

  for (const bankSummary of targetBanks) {
    const bank = bankSummary.bank;
    if (!isRegularNonSymlinkFile(bankSummary.dbPath)) continue;
    let db: DatabaseSync | null = null;
    try {
      db = openReadOnlyDb(bankSummary.dbPath);
      const tables = existingTables(db);
      const cwdHints: string[] = [];

      const scanMemoryTable = (table: "working_memory" | "episodic_memory") => {
        if (!tables.has(table)) return;
        const cols = new Set(tableColumns(db!, table));
        const selectExprs = [
          "id",
          "content",
          cols.has("source") ? "source" : "NULL AS source",
          cols.has("memory_type") ? "memory_type" : "'unknown' AS memory_type",
          cols.has("scope") ? "scope" : "'bank' AS scope",
          cols.has("importance") ? "importance" : "0.5 AS importance",
          cols.has("recall_count") ? "recall_count" : "0 AS recall_count",
          cols.has("trust_tier") ? "trust_tier" : "'STATED' AS trust_tier",
          cols.has("superseded_by") ? "superseded_by" : "NULL AS superseded_by",
          cols.has("metadata_json") ? "metadata_json" : "NULL AS metadata_json",
          cols.has("timestamp") ? "timestamp" : "NULL AS timestamp",
          cols.has("created_at") ? "created_at" : "NULL AS created_at",
        ];
        const rows = db!.prepare(`SELECT ${selectExprs.join(", ")} FROM ${table}`).all() as Array<Record<string, unknown>>;

        const perRowEntries: Array<{
          id: string;
          content: string;
          source: string | null;
          memoryType: string;
          scope: string;
          importance: number;
          recallCount: number;
          trustTier: string;
          timestamp: string | null;
          fingerprint: string;
          isHighSignal: boolean;
          isPreference: boolean;
        }> = [];

        for (const row of rows) {
          const source = typeof row.source === "string" ? row.source : null;
          if (source === FOX_DISTILL_CHECKPOINT_SOURCE) continue;

          const supersededBy = typeof row.superseded_by === "string" ? row.superseded_by : null;
          if (supersededBy) {
            supersededCount += 1;
            const batchId = extractBatchIdFromSupersededBy(supersededBy);
            if (batchId) recentBatchesSet.add(batchId);
            continue;
          }

          if (table === "working_memory") activeWorkingCount += 1;
          else activeEpisodicCount += 1;

          const meta = parseJsonObjectSafe(row.metadata_json);
          if (typeof meta?.cwd === "string") cwdHints.push(meta.cwd);

          const id = String(row.id ?? "");
          const content = String(row.content ?? "");
          const memoryType = String(row.memory_type ?? "unknown");
          const scope = String(row.scope ?? "bank");
          const importance = typeof row.importance === "number" ? row.importance : Number(row.importance ?? 0.5);
          const recallCount = typeof row.recall_count === "number" ? row.recall_count : 0;
          const trustTier = String(row.trust_tier ?? "STATED");
          const timestamp =
            typeof row.timestamp === "string"
              ? row.timestamp
              : typeof row.created_at === "string"
                ? row.created_at
                : null;
          const rowMs = timestamp ? Date.parse(timestamp) : Number.NaN;
          const passesSince = !hasValidSince || !Number.isFinite(rowMs) || rowMs > sinceMs;

          const isFragmentBank = bank !== "default" && FRAGMENT_BANK_RE.test(bank);
          if (isFragmentBank) fragmentBankEntryCount += 1;

          const isDeterministicNoise = isDeterministicNoiseMemory(content, source);
          const isOversizedTranscript = source === "coding-agent-transcript" && content.length > 2000;
          if (source !== "fox-memory-curation" && (isDeterministicNoise || isOversizedTranscript)) {
            noiseTranscriptCount += 1;
            const { preview } = previewText(content, 240);
            noiseCandidates.push({
              id,
              bank,
              sourceTable: table,
              reason: isDeterministicNoise ? "interrupted_resume_template" : "oversized_transcript",
              charLength: content.length,
              recallCount,
              timestamp,
              preview,
            });
          }

          if (source !== "coding-agent-transcript" && source !== "fox-memory-curation" && recallCount === 0 && Number.isFinite(rowMs)) {
            const ageDays = Math.floor((nowMs - rowMs) / DAY_MS);
            if (ageDays > 14) {
              staleZeroRecallCount += 1;
              const { preview } = previewText(content, 240);
              staleCandidates.push({
                id,
                bank,
                sourceTable: table,
                ageDays,
                source,
                importance,
                timestamp,
                preview,
              });
            }
          }

          const normPrefix = normalizeMemoryText(content).slice(0, 120);
          if (!isDeterministicNoise && normPrefix.length > 30) {
            const { preview } = previewText(content, 220);
            const bucket = dupBuckets.get(normPrefix) ?? [];
            bucket.push({ id, bank, sourceTable: table, source, recallCount, importance, timestamp, preview });
            dupBuckets.set(normPrefix, bucket);
          }

          const isHighSignalSource = source !== null && HIGH_SIGNAL_SOURCES.has(source);
          const isPrefType = PREFERENCE_MEM_TYPES.has(memoryType);
          const isHighSignal = isHighSignalSource || isPrefType || (table === "episodic_memory" && !isDeterministicNoise);
          const isPreference =
            isPrefType || (PREFERENCE_TEXT_RE.test(content) && (isHighSignalSource || trustTier === "STATED"));

          if ((isHighSignalSource || isPrefType) && passesSince) {
            newHighSignalSinceLastDistill += 1;
          }

          const fp = fingerprintContent(content);
          if (!passesSince || options.dismissed.has(fp) || isDeterministicNoise) continue;

          perRowEntries.push({
            id,
            content,
            source,
            memoryType,
            scope,
            importance,
            recallCount,
            trustTier,
            timestamp,
            fingerprint: fp,
            isHighSignal,
            isPreference,
          });
        }

        const resolvedProj = resolveBankProjectPath(bank, registeredPaths, cwdHints);
        bankProjectMap[bank] = resolvedProj;

        for (const item of perRowEntries) {
          const { preview, truncated } = previewText(item.content);
          const baseEntry: DistillSignalEntry = {
            id: item.id,
            bank,
            projectPath: resolvedProj,
            sourceTable: table,
            source: item.source,
            memoryType: item.memoryType,
            scope: item.scope,
            importance: item.importance,
            recallCount: item.recallCount,
            trustTier: item.trustTier,
            timestamp: item.timestamp,
            charLength: item.content.length,
            preview,
            truncated,
            fingerprint: item.fingerprint,
          };

          const keepAsSkillSignal =
            item.isHighSignal
            || item.recallCount >= 6
            || (item.source !== "coding-agent-transcript" && item.recallCount >= 2)
            || (item.source === "coding-agent-transcript" && item.content.length >= 180 && (item.importance >= 0.8 || item.recallCount >= 2));
          if (keepAsSkillSignal) {
            skillSignals.push(baseEntry);
          }
          if (item.isPreference) {
            preferenceSignals.push({
              ...baseEntry,
              trappedInProjectBank: bank !== "default",
            });
          }
          if (bank !== "default" && FRAGMENT_BANK_RE.test(bank) && item.isHighSignal && item.source !== "fox-memory-curation") {
            fragmentBankHighlights.push(baseEntry);
          }
        }
      };

      scanMemoryTable("working_memory");
      scanMemoryTable("episodic_memory");
      if (!(bank in bankProjectMap)) {
        bankProjectMap[bank] = resolveBankProjectPath(bank, registeredPaths, cwdHints);
      }

      if (tables.has("memoria_preferences")) {
        const rows = db.prepare("SELECT id, preference, topic FROM memoria_preferences").all() as Array<{
          id: unknown;
          preference?: unknown;
          topic?: unknown;
        }>;
        for (const row of rows) {
          const text = String(row.preference ?? "").trim();
          if (!text) continue;
          if (!checkpoint.lastDistilledAt) newHighSignalSinceLastDistill += 1;
          const fp = fingerprintContent(text);
          if (options.dismissed.has(fp)) continue;
          const { preview, truncated } = previewText(
            row.topic ? `[${String(row.topic)}] ${text}` : text,
          );
          preferenceSignals.push({
            id: `mp:${String(row.id ?? "")}`,
            bank,
            projectPath: bankProjectMap[bank] ?? null,
            sourceTable: "memoria_preferences",
            source: "memoria_preferences",
            memoryType: "preference",
            scope: bank === "default" ? "global" : "bank",
            importance: 0.9,
            recallCount: 0,
            trustTier: "STATED",
            timestamp: null,
            charLength: text.length,
            preview,
            truncated,
            fingerprint: fp,
            trappedInProjectBank: bank !== "default",
          });
        }
      }

      if (tables.has("memoria_instructions")) {
        const cols = new Set(tableColumns(db, "memoria_instructions"));
        const where = cols.has("active") ? "WHERE active = 1" : "";
        const rows = db.prepare(`SELECT id, instruction, topic FROM memoria_instructions ${where}`).all() as Array<{
          id: unknown;
          instruction?: unknown;
          topic?: unknown;
        }>;
        for (const row of rows) {
          const text = String(row.instruction ?? "").trim();
          if (!text) continue;
          if (!checkpoint.lastDistilledAt) newHighSignalSinceLastDistill += 1;
          const fp = fingerprintContent(text);
          if (options.dismissed.has(fp)) continue;
          const { preview, truncated } = previewText(
            row.topic ? `[${String(row.topic)}] ${text}` : text,
          );
          preferenceSignals.push({
            id: `mi:${String(row.id ?? "")}`,
            bank,
            projectPath: bankProjectMap[bank] ?? null,
            sourceTable: "memoria_instructions",
            source: "memoria_instructions",
            memoryType: "instruction",
            scope: bank === "default" ? "global" : "bank",
            importance: 0.9,
            recallCount: 0,
            trustTier: "STATED",
            timestamp: null,
            charLength: text.length,
            preview,
            truncated,
            fingerprint: fp,
            trappedInProjectBank: bank !== "default",
          });
        }
      }
    } catch {
      // Skip unreadable/corrupted bank cleanly.
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close error.
      }
    }
  }

  const duplicateClusters: DuplicateMemoryCluster[] = [];
  for (const [normPrefix, members] of dupBuckets.entries()) {
    if (members.length < 2) continue;
    duplicateClusters.push({
      fingerprint: fingerprintContent(normPrefix),
      count: members.length,
      banks: [...new Set(members.map((m) => m.bank))],
      members: members.slice(0, 12),
    });
  }
  duplicateClusters.sort((a, b) => b.count - a.count);

  const byRank = (a: DistillSignalEntry, b: DistillSignalEntry) =>
    b.recallCount - a.recallCount
    || b.importance - a.importance
    || (b.timestamp ?? "").localeCompare(a.timestamp ?? "");

  skillSignals.sort(byRank);
  preferenceSignals.sort((a, b) =>
    Number(Boolean(b.trappedInProjectBank)) - Number(Boolean(a.trappedInProjectBank))
    || byRank(a, b),
  );
  fragmentBankHighlights.sort(byRank);
  noiseCandidates.sort((a, b) =>
    (a.reason === "interrupted_resume_template" ? 0 : 1) - (b.reason === "interrupted_resume_template" ? 0 : 1)
    || b.charLength - a.charLength,
  );
  staleCandidates.sort((a, b) => b.ageDays - a.ageDays || b.importance - a.importance);

  const summary: OmpMemoryDistillHealthSummary = {
    lastDistilledAt: checkpoint.lastDistilledAt,
    lastBatchId: checkpoint.lastBatchId,
    totalBanks: targetBanks.length,
    activeWorkingCount,
    activeEpisodicCount,
    newHighSignalSinceLastDistill,
    duplicateClusterCount: duplicateClusters.length,
    noiseTranscriptCount,
    fragmentBankEntryCount,
    staleZeroRecallCount,
    supersededCount,
  };

  return {
    summary,
    bankProjectMap,
    skillSignals,
    preferenceSignals,
    duplicateClusters,
    noiseCandidates,
    fragmentBankHighlights,
    staleCandidates,
    recentBatches: [...recentBatchesSet].sort().reverse().slice(0, 10),
  };
}

export function summarizeMemoryDistillationStatus(agentDir?: string): OmpMemoryDistillHealthSummary {
  const checkpoint = readDistillCheckpoint(agentDir);
  return scanBanksForDistillation({
    agentDir,
    sinceIso: checkpoint.lastDistilledAt,
    dismissed: new Set(checkpoint.dismissedFingerprints),
  }).summary;
}

function readPromptBaselineFile(filePath: string): PromptFileBaseline {
  if (!isRegularNonSymlinkFile(filePath)) {
    return { exists: false, path: filePath, bytes: 0, truncated: false, content: "" };
  }
  try {
    const raw = readFileSync(filePath, "utf8");
    const bytes = Buffer.byteLength(raw, "utf8");
    const truncated = raw.length > MAX_BASELINE_PREVIEW_CHARS;
    return {
      exists: true,
      path: filePath,
      bytes,
      truncated,
      content: truncated ? `${raw.slice(0, MAX_BASELINE_PREVIEW_CHARS)}\n…(truncated)` : raw,
    };
  } catch {
    return { exists: false, path: filePath, bytes: 0, truncated: false, content: "" };
  }
}

export async function collectMemoryDistillationDigest(options: {
  agentDir?: string;
  banks?: string[];
  since?: string;
  focus?: DistillFocus;
  limit?: number;
  includeBaseline?: boolean;
  registeredProjectPaths?: string[];
  ompBin?: string | null;
} = {}): Promise<OmpMemoryDistillDigest> {
  const agentDir = options.agentDir ?? getAgentDir();
  const focus: DistillFocus = options.focus ?? "all";
  const limit = Math.max(1, Math.min(MAX_DIGEST_LIMIT, Math.floor(options.limit ?? DEFAULT_DIGEST_LIMIT)));
  const checkpoint = readDistillCheckpoint(agentDir);
  const rawSince = options.since?.trim();
  const appliedSince = rawSince === "all" ? null : rawSince || checkpoint.lastDistilledAt;

  const scan = scanBanksForDistillation({
    agentDir,
    banks: options.banks,
    sinceIso: appliedSince,
    dismissed: new Set(checkpoint.dismissedFingerprints),
    registeredProjectPaths: options.registeredProjectPaths,
  });

  const includeBaseline = options.includeBaseline !== false && focus !== "memory_health";
  let promptBaseline: OmpMemoryDistillDigest["promptBaseline"] = null;
  if (includeBaseline) {
    const mappedProjects = [...new Set(Object.values(scan.bankProjectMap).filter((p): p is string => Boolean(p)))];
    const projectAgents = mappedProjects.slice(0, 5).map((projectPath) => ({
      projectPath,
      file: readPromptBaselineFile(path.join(projectPath, "AGENTS.md")),
    }));

    const skillByKey = new Map<string, DiscoveredSkillSummary>();
    const addDiscovered = (items: Awaited<ReturnType<typeof discoverSkills>>["skills"]) => {
      for (const s of items) {
        const key = `${s.name}\0${s.filePath}`;
        if (!skillByKey.has(key)) {
          skillByKey.set(key, {
            name: s.name,
            description: s.description,
            source: s.sourceInfo?.source ?? "",
            scope: s.sourceInfo?.scope ?? "",
            filePath: s.filePath,
            disableModelInvocation: s.disableModelInvocation === true,
          });
        }
      }
    };

    try {
      const userSkills = await discoverSkills(agentDir, options.ompBin, "user");
      addDiscovered(userSkills.skills);
      for (const proj of mappedProjects.slice(0, 3)) {
        if (existsSync(proj)) {
          const projSkills = await discoverSkills(proj, options.ompBin);
          addDiscovered(projSkills.skills.filter((s) => s.sourceInfo?.scope === "project"));
        }
      }
    } catch {
      // Ignore skill scan errors; return whatever resolved.
    }

    promptBaseline = {
      globalRules: readPromptBaselineFile(path.join(agentDir, "RULES.md")),
      globalAgents: readPromptBaselineFile(path.join(agentDir, "AGENTS.md")),
      projectAgents,
      installedSkills: [...skillByKey.values()],
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    checkpoint,
    appliedSince,
    bankProjectMap: scan.bankProjectMap,
    skillSignals: focus === "all" || focus === "skills" ? scan.skillSignals.slice(0, limit) : [],
    preferenceSignals:
      focus === "all" || focus === "preferences" || focus === "prompt_audit"
        ? scan.preferenceSignals.slice(0, limit)
        : [],
    promptBaseline,
    memoryHealth:
      focus === "all" || focus === "memory_health"
        ? {
            summary: scan.summary,
            duplicateClusters: scan.duplicateClusters.slice(0, Math.min(200, Math.max(15, limit))),
            noiseCandidates: scan.noiseCandidates.slice(0, Math.min(1000, Math.max(25, limit))),
            fragmentBankHighlights: scan.fragmentBankHighlights.slice(0, Math.min(1000, Math.max(20, limit))),
            staleCandidates: scan.staleCandidates.slice(0, Math.min(1000, Math.max(20, limit))),
            recentBatches: scan.recentBatches,
          }
        : null,
  };
}

function writeFileAtomicWithBackup(filePath: string, content: string, now: Date): string | null {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  let backupPath: string | null = null;
  if (existsSync(filePath)) {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw makeError(`Refusing to overwrite symlink or non-file target: ${filePath}`, 400);
    }
    const existing = readFileSync(filePath, "utf8");
    if (existing !== content) {
      backupPath = `${filePath}.bak-${formatTimestampCompact(now)}`;
      copyFileSync(filePath, backupPath);
    }
  }

  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
    renameSync(tempPath, filePath);
  } finally {
    try {
      if (existsSync(tempPath)) rmSync(tempPath);
    } catch {
      // Ignore temp cleanup error.
    }
  }
  return backupPath;
}

function assertNoSymlinkEscape(rootDir: string, relativeSegments: string[]): string {
  const realRoot = realpathSync(rootDir);
  let cursor = realRoot;
  for (const segment of relativeSegments) {
    cursor = path.join(cursor, segment);
    if (existsSync(cursor)) {
      const st = lstatSync(cursor);
      if (st.isSymbolicLink()) {
        throw makeError(`Symlink target rejected inside allowed root: ${cursor}`, 400);
      }
      const realCursor = realpathSync(cursor);
      const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
      if (realCursor !== realRoot && !realCursor.startsWith(prefix)) {
        throw makeError(`Path escapes allowed root: ${cursor}`, 403);
      }
    }
  }
  return cursor;
}

export async function resolveAllowedProjectDir(
  projectPath: string,
  agentDir: string,
  allowedProjectRoots?: Set<string> | string[],
): Promise<string> {
  const candidate = projectPath.trim();
  if (!candidate) throw makeError("projectPath is required for project-scoped writes.", 400);
  if (!existsSync(candidate)) throw makeError(`Project directory does not exist: ${candidate}`, 404);
  if (isFoxWorkspacePath(candidate)) {
    throw makeError("Project target cannot point to the managed FOX workspace directory.", 403);
  }

  const realTarget = realpathSync(candidate);
  const stat = statSync(realTarget);
  if (!stat.isDirectory()) throw makeError(`Project path is not a directory: ${candidate}`, 400);

  let roots: Set<string>;
  if (allowedProjectRoots) {
    roots = new Set(Array.from(allowedProjectRoots, (r) => path.resolve(r)));
  } else {
    const fileRoots = await getAllowedFileRoots();
    const realAgent = existsSync(agentDir) ? realpathSync(agentDir) : path.resolve(agentDir);
    roots = new Set<string>();
    for (const root of fileRoots) {
      const resolvedRoot = path.resolve(root);
      if (resolvedRoot === realAgent || isFoxWorkspacePath(resolvedRoot)) continue;
      roots.add(resolvedRoot);
    }
    for (const reg of loadRegisteredProjectPaths(agentDir)) {
      roots.add(existsSync(reg) ? realpathSync(reg) : path.resolve(reg));
    }
  }

  if (!isPathWithinRoots(realTarget, roots)) {
    throw makeError(`Project path is outside registered/allowed project roots: ${candidate}`, 403);
  }
  if (!allowedProjectRoots && isEphemeralTempPath(realTarget)) {
    throw makeError(`Refusing to write project target into ephemeral temp directory: ${candidate}`, 400);
  }
  return realTarget;
}

export async function writeOmpKnowledge(
  input: WriteOmpKnowledgeInput,
  options?: {
    agentDir?: string;
    allowedProjectRoots?: Set<string> | string[];
    now?: Date;
  },
): Promise<WriteOmpKnowledgeResult> {
  const agentDir = options?.agentDir ?? getAgentDir();
  mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  const now = options?.now ?? new Date();
  const normalizedContent = input.content.replace(/\r\n/g, "\n");
  if (!normalizedContent.trim()) {
    throw makeError("Content cannot be empty.", 400);
  }
  const bytes = Buffer.byteLength(normalizedContent, "utf8");

  if (input.kind === "skill") {
    const slug = input.slug.trim();
    if (!VALID_SKILL_SLUG_RE.test(slug)) {
      throw makeError(`Invalid skill slug "${input.slug}". Use lowercase alphanumeric with dashes (a-z0-9-).`, 400);
    }
    if (bytes > MAX_SKILL_BYTES) {
      throw makeError(`SKILL.md exceeds ${MAX_SKILL_BYTES} bytes limit.`, 400);
    }
    const { frontmatter } = parseSkillFrontmatter(normalizedContent);
    const fmName = typeof frontmatter.name === "string" ? frontmatter.name.trim() : "";
    const fmDesc = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
    if (!fmName || !fmDesc) {
      throw makeError("SKILL.md must include valid YAML frontmatter with non-empty 'name' and 'description'.", 400);
    }

    let targetPath: string;
    if (input.scope === "global") {
      targetPath = assertNoSymlinkEscape(agentDir, ["skills", slug, "SKILL.md"]);
    } else if (input.scope === "project") {
      if (!input.projectPath) {
        throw makeError("projectPath is required when writing a project-scoped skill.", 400);
      }
      const projectRoot = await resolveAllowedProjectDir(input.projectPath, agentDir, options?.allowedProjectRoots);
      targetPath = assertNoSymlinkEscape(projectRoot, [".omp", "skills", slug, "SKILL.md"]);
    } else {
      throw makeError(`Unsupported skill scope: ${String((input as { scope?: unknown }).scope)}`, 400);
    }

    if (existsSync(targetPath) && input.overwrite === false) {
      throw makeError(`Skill already exists at ${targetPath} and overwrite is false.`, 409);
    }

    const backupPath = writeFileAtomicWithBackup(targetPath, normalizedContent, now);
    return {
      written: true,
      kind: "skill",
      path: targetPath,
      backupPath,
      bytes,
      updatedAt: now.toISOString(),
    };
  }

  if (input.kind === "prompt") {
    let targetPath: string;
    let maxBytes: number;
    if (input.target === "global_rules") {
      targetPath = assertNoSymlinkEscape(agentDir, ["RULES.md"]);
      maxBytes = MAX_GLOBAL_RULES_BYTES;
    } else if (input.target === "global_agents") {
      targetPath = assertNoSymlinkEscape(agentDir, ["AGENTS.md"]);
      maxBytes = MAX_AGENTS_MD_BYTES;
    } else if (input.target === "project_agents") {
      if (!input.projectPath) {
        throw makeError("projectPath is required when target is project_agents.", 400);
      }
      const projectRoot = await resolveAllowedProjectDir(input.projectPath, agentDir, options?.allowedProjectRoots);
      targetPath = assertNoSymlinkEscape(projectRoot, ["AGENTS.md"]);
      maxBytes = MAX_AGENTS_MD_BYTES;
    } else {
      throw makeError(`Unsupported prompt target: ${String((input as { target?: unknown }).target)}`, 400);
    }

    if (bytes > maxBytes) {
      throw makeError(`Prompt content (${bytes} bytes) exceeds ${maxBytes} bytes budget for ${input.target}.`, 400);
    }

    const backupPath = writeFileAtomicWithBackup(targetPath, normalizedContent, now);
    return {
      written: true,
      kind: "prompt",
      path: targetPath,
      backupPath,
      bytes,
      updatedAt: now.toISOString(),
    };
  }

  throw makeError("Invalid knowledge write payload.", 400);
}

function rollbackInSingleDb(dbPath: string, batchId: string): { restored: number; reverted: number } {
  if (!isRegularNonSymlinkFile(dbPath)) return { restored: 0, reverted: 0 };
  const db = openWritableDb(dbPath);
  const supersedePrefix = `fox-batch:${batchId}:`;
  let restored = 0;
  let reverted = 0;

  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const table of ["working_memory", "episodic_memory"] as const) {
        const cols = new Set(tableColumns(db, table));
        if (!cols.has("superseded_by")) continue;
        const restoreInfo = db
          .prepare(`UPDATE ${table} SET superseded_by = NULL WHERE superseded_by IS NOT NULL AND instr(superseded_by, ?) = 1`)
          .run(supersedePrefix);
        restored += Number(restoreInfo.changes ?? 0);

        if (cols.has("metadata_json")) {
          const candidates = db
            .prepare(`SELECT id, metadata_json FROM ${table} WHERE superseded_by IS NULL AND metadata_json IS NOT NULL`)
            .all() as Array<{ id: string; metadata_json: string }>;
          const revertStmt = db.prepare(`UPDATE ${table} SET superseded_by = ? WHERE id = ? AND superseded_by IS NULL`);
          for (const row of candidates) {
            const meta = parseJsonObjectSafe(row.metadata_json);
            if (meta?.curatedBatchId === batchId) {
              const res = revertStmt.run(`fox-rollback:${batchId}`, row.id);
              reverted += Number(res.changes ?? 0);
            }
          }
        }
      }
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }

  return { restored, reverted };
}

export function rollbackCurationBatch(
  batchId: string,
  agentDir?: string,
): { batchId: string; restored: number; reverted: number } {
  const cleanId = batchId.trim();
  if (!VALID_BATCH_ID_RE.test(cleanId)) {
    throw makeError(`Invalid batchId: ${batchId}`, 400);
  }
  const banks = listOmpMemoryBanks(agentDir);
  let restored = 0;
  let reverted = 0;
  for (const bank of banks) {
    const res = rollbackInSingleDb(bank.dbPath, cleanId);
    restored += res.restored;
    reverted += res.reverted;
  }
  return { batchId: cleanId, restored, reverted };
}

function assertEditableMemoryTable(table: unknown): "working_memory" | "episodic_memory" {
  if (table === "working_memory" || table === "episodic_memory") return table;
  throw makeError(`Unsupported editable memory table: ${String(table)}. Must be working_memory or episodic_memory.`, 400);
}

function assertAnyMemoryTable(table: unknown): OmpMemorySourceTable {
  if (table === "working_memory" || table === "episodic_memory" || table === "facts") return table;
  throw makeError(`Unsupported memory table: ${String(table)}. Must be working_memory, episodic_memory, or facts.`, 400);
}

export function curateOmpMemories(
  input: {
    dryRun?: boolean;
    allowHardDelete?: boolean;
    operations: MemoryCurationOp[];
  },
  agentDir?: string,
): CurateOmpMemoriesResult {
  if (!Array.isArray(input.operations) || input.operations.length === 0) {
    throw makeError("operations must be a non-empty array.", 400);
  }
  if (input.operations.length > MAX_CURATION_BATCH_OPS) {
    throw makeError(`operations exceeds maximum batch size of ${MAX_CURATION_BATCH_OPS}.`, 400);
  }

  const dryRun = input.dryRun === true;
  const allowHardDelete = input.allowHardDelete === true;
  const batchId = `${formatTimestampCompact(new Date())}-${randomUUID().slice(0, 4)}`;

  const summary = {
    mergedCount: 0,
    promotedCount: 0,
    supersededCount: 0,
    reclassifiedCount: 0,
    hardDeletedCount: 0,
    rolledBackRestoredCount: 0,
    rolledBackRevertedCount: 0,
    checkpointRecorded: false,
  };
  const results: Array<{ op: string; ok: boolean; detail: string }> = [];

  for (const op of input.operations) {
    if (op.op === "hard_delete") {
      const sourceTable = assertAnyMemoryTable(op.sourceTable);
      if (!allowHardDelete) {
        throw makeError(
          "hard_delete is blocked unless allowHardDelete: true is explicitly passed. Prefer reversible 'supersede'.",
          403,
        );
      }
      const dbPath = resolveBankDbPath(op.bank, agentDir);
      if (!isRegularNonSymlinkFile(dbPath)) {
        results.push({ op: "hard_delete", ok: false, detail: `Bank not found: ${op.bank}` });
        continue;
      }
      if (dryRun) {
        summary.hardDeletedCount += 1;
        results.push({ op: "hard_delete", ok: true, detail: `[dryRun] Would delete ${op.bank}/${sourceTable}:${op.id}` });
        continue;
      }
      const idCol = sourceTable === "facts" ? "fact_id" : "id";
      const db = openWritableDb(dbPath);
      try {
        const info = db.prepare(`DELETE FROM ${sourceTable} WHERE ${idCol} = ?`).run(op.id);
        const changed = Number(info.changes ?? 0);
        summary.hardDeletedCount += changed;
        results.push({ op: "hard_delete", ok: changed > 0, detail: `Deleted ${changed} row(s) (${op.bank}/${op.id})` });
      } finally {
        db.close();
      }
      continue;
    }

    if (op.op === "supersede") {
      const sourceTable = assertEditableMemoryTable(op.sourceTable);
      const dbPath = resolveBankDbPath(op.bank, agentDir);
      if (!isRegularNonSymlinkFile(dbPath)) {
        results.push({ op: "supersede", ok: false, detail: `Bank not found: ${op.bank}` });
        continue;
      }
      const tag = `fox-batch:${batchId}:${sanitizeSupersedeReason(op.reason)}`;
      if (dryRun) {
        const ro = openReadOnlyDb(dbPath);
        try {
          const exists = ro.prepare(`SELECT id FROM ${sourceTable} WHERE id = ? AND superseded_by IS NULL`).get(op.id);
          if (exists) summary.supersededCount += 1;
          results.push({ op: "supersede", ok: Boolean(exists), detail: `[dryRun] ${exists ? "Would mark" : "Not found/already superseded"} ${op.bank}/${op.id}` });
        } finally {
          ro.close();
        }
        continue;
      }
      const db = openWritableDb(dbPath);
      try {
        const info = db
          .prepare(`UPDATE ${sourceTable} SET superseded_by = ? WHERE id = ? AND superseded_by IS NULL`)
          .run(tag, op.id);
        const changed = Number(info.changes ?? 0);
        summary.supersededCount += changed;
        results.push({ op: "supersede", ok: changed > 0, detail: `Superseded ${op.bank}/${op.id} (${tag})` });
      } finally {
        db.close();
      }
      continue;
    }

    if (op.op === "reclassify") {
      const sourceTable = assertEditableMemoryTable(op.sourceTable);
      const dbPath = resolveBankDbPath(op.bank, agentDir);
      if (!isRegularNonSymlinkFile(dbPath)) {
        results.push({ op: "reclassify", ok: false, detail: `Bank not found: ${op.bank}` });
        continue;
      }
      const sets: string[] = [];
      const params: Array<string | number | null> = [];
      if (typeof op.memoryType === "string" && op.memoryType.trim()) {
        sets.push("memory_type = ?");
        params.push(op.memoryType.trim());
      }
      if (typeof op.importance === "number" && Number.isFinite(op.importance)) {
        sets.push("importance = ?");
        params.push(Math.max(0, Math.min(1, op.importance)));
      }
      if (typeof op.scope === "string" && op.scope.trim()) {
        sets.push("scope = ?");
        params.push(op.scope.trim());
      }
      if (op.validUntil !== undefined) {
        sets.push("valid_until = ?");
        params.push(op.validUntil === null ? null : String(op.validUntil).trim() || null);
      }
      if (sets.length === 0) throw makeError("reclassify requires at least one field to update.", 400);

      if (dryRun) {
        summary.reclassifiedCount += 1;
        results.push({ op: "reclassify", ok: true, detail: `[dryRun] Would reclassify ${op.bank}/${op.id}` });
        continue;
      }
      const db = openWritableDb(dbPath);
      try {
        params.push(op.id);
        const info = db
          .prepare(`UPDATE ${sourceTable} SET ${sets.join(", ")} WHERE id = ? AND superseded_by IS NULL`)
          .run(...params);
        const changed = Number(info.changes ?? 0);
        summary.reclassifiedCount += changed;
        results.push({ op: "reclassify", ok: changed > 0, detail: `Reclassified ${changed} row(s) (${op.bank}/${op.id})` });
      } finally {
        db.close();
      }
      continue;
    }

    if (op.op === "promote") {
      const sourceTable = assertEditableMemoryTable(op.sourceTable);
      const fromPath = resolveBankDbPath(op.fromBank, agentDir);
      const toBank = op.toBank?.trim() || "default";
      const toPath = resolveBankDbPath(toBank, agentDir);
      if (!isRegularNonSymlinkFile(fromPath)) {
        results.push({ op: "promote", ok: false, detail: `Source bank not found: ${op.fromBank}` });
        continue;
      }

      const ro = openReadOnlyDb(fromPath);
      let sourceRow: Record<string, unknown> | undefined;
      try {
        sourceRow = ro
          .prepare(`SELECT id, content, memory_type, importance, timestamp FROM ${sourceTable} WHERE id = ? AND superseded_by IS NULL`)
          .get(op.id) as Record<string, unknown> | undefined;
      } finally {
        ro.close();
      }

      if (!sourceRow) {
        results.push({ op: "promote", ok: false, detail: `Active source row not found: ${op.fromBank}/${op.id}` });
        continue;
      }

      const targetContent = (op.contentOverride?.trim() || String(sourceRow.content ?? "").trim());
      if (!targetContent) throw makeError("Promoted memory content cannot be empty.", 400);
      const targetScope = op.scope?.trim() || (toBank === "default" ? "global" : "project");
      const targetType = op.memoryType?.trim() || (String(sourceRow.memory_type || "unknown") === "unknown" ? "fact" : String(sourceRow.memory_type));
      const targetImportance =
        typeof op.importance === "number" && Number.isFinite(op.importance)
          ? Math.max(0, Math.min(1, op.importance))
          : Math.max(0.75, Number(sourceRow.importance ?? 0.75));

      if (dryRun) {
        summary.promotedCount += 1;
        results.push({ op: "promote", ok: true, detail: `[dryRun] Would promote ${op.fromBank}/${op.id} -> ${toBank} (${targetScope})` });
        continue;
      }

      const normTarget = normalizeMemoryText(targetContent);
      const nowIso = new Date().toISOString();
      let promotedId = `mem_${randomUUID()}`;
      const dstDb = openWritableDb(toPath);
      try {
        const existingRows = dstDb
          .prepare("SELECT id, content FROM working_memory WHERE superseded_by IS NULL")
          .all() as Array<{ id: string; content: string }>;
        const dup = existingRows.find((r) => normalizeMemoryText(r.content) === normTarget);
        if (dup) {
          promotedId = dup.id;
        } else {
          dstDb.prepare(`
            INSERT INTO working_memory (
              id, content, source, timestamp, session_id, importance, metadata_json,
              veracity, memory_type, scope, trust_tier, created_at
            ) VALUES (?, ?, 'fox-memory-curation', ?, 'default', ?, ?, 'confirmed', ?, ?, 'STATED', ?)
          `).run(
            promotedId,
            targetContent,
            nowIso,
            targetImportance,
            JSON.stringify({
              curatedBatchId: batchId,
              promotedFrom: { bank: op.fromBank, sourceTable, id: op.id },
            }),
            targetType,
            targetScope,
            nowIso,
          );
        }
      } finally {
        dstDb.close();
      }

      const srcDb = openWritableDb(fromPath);
      try {
        srcDb
          .prepare(`UPDATE ${sourceTable} SET superseded_by = ? WHERE id = ? AND superseded_by IS NULL`)
          .run(`fox-batch:${batchId}:promoted:${toBank}:${promotedId}`, op.id);
      } finally {
        srcDb.close();
      }

      summary.promotedCount += 1;
      results.push({ op: "promote", ok: true, detail: `Promoted ${op.fromBank}/${op.id} -> ${toBank}/${promotedId}` });
      continue;
    }

    if (op.op === "merge_supersede") {
      const content = op.content.trim();
      if (!content) throw makeError("merge_supersede requires non-empty content.", 400);
      if (!Array.isArray(op.sourceEntries) || op.sourceEntries.length === 0) {
        throw makeError("merge_supersede requires non-empty sourceEntries.", 400);
      }
      const validatedSources = op.sourceEntries.map((entry) => ({
        bank: String(entry.bank),
        sourceTable: assertEditableMemoryTable(entry.sourceTable),
        id: String(entry.id),
      }));
      const targetPath = resolveBankDbPath(op.targetBank, agentDir);
      const targetScope = op.scope?.trim() || (op.targetBank === "default" ? "global" : "project");
      const targetType = op.memoryType?.trim() || "instruction";
      const importance =
        typeof op.importance === "number" && Number.isFinite(op.importance)
          ? Math.max(0, Math.min(1, op.importance))
          : 0.9;

      if (dryRun) {
        summary.mergedCount += 1;
        summary.supersededCount += validatedSources.length;
        results.push({
          op: "merge_supersede",
          ok: true,
          detail: `[dryRun] Would merge ${validatedSources.length} entries into ${op.targetBank}`,
        });
        continue;
      }

      const newId = `mem_${randomUUID()}`;
      const nowIso = new Date().toISOString();
      const targetDb = openWritableDb(targetPath);
      try {
        targetDb.prepare(`
          INSERT INTO working_memory (
            id, content, source, timestamp, session_id, importance, metadata_json,
            veracity, memory_type, scope, trust_tier, created_at
          ) VALUES (?, ?, 'fox-memory-curation', ?, 'default', ?, ?, 'confirmed', ?, ?, 'STATED', ?)
        `).run(
          newId,
          content,
          nowIso,
          importance,
          JSON.stringify({ curatedBatchId: batchId, mergedFrom: validatedSources }),
          targetType,
          targetScope,
          nowIso,
        );
      } finally {
        targetDb.close();
      }

      const tag = `fox-batch:${batchId}:merged:${newId}`;
      const byBank = new Map<string, Array<{ sourceTable: "working_memory" | "episodic_memory"; id: string }>>();
      for (const src of validatedSources) {
        const list = byBank.get(src.bank) ?? [];
        list.push({ sourceTable: src.sourceTable, id: src.id });
        byBank.set(src.bank, list);
      }
      for (const [bankName, entries] of byBank.entries()) {
        const srcPath = resolveBankDbPath(bankName, agentDir);
        if (!isRegularNonSymlinkFile(srcPath)) continue;
        const srcDb = openWritableDb(srcPath);
        try {
          srcDb.exec("BEGIN IMMEDIATE");
          try {
            for (const entry of entries) {
              const info = srcDb
                .prepare(`UPDATE ${entry.sourceTable} SET superseded_by = ? WHERE id = ? AND superseded_by IS NULL`)
                .run(tag, entry.id);
              summary.supersededCount += Number(info.changes ?? 0);
            }
            srcDb.exec("COMMIT");
          } catch (error) {
            if (srcDb.isTransaction) srcDb.exec("ROLLBACK");
            throw error;
          }
        } finally {
          srcDb.close();
        }
      }

      summary.mergedCount += 1;
      results.push({
        op: "merge_supersede",
        ok: true,
        detail: `Merged ${validatedSources.length} source(s) into ${op.targetBank}/${newId}`,
      });
      continue;
    }

    if (op.op === "record_checkpoint") {
      if (!dryRun) {
        recordDistillCheckpoint(
          { batchId, dismissedFingerprints: op.dismissedFingerprints },
          agentDir,
        );
      }
      summary.checkpointRecorded = true;
      results.push({
        op: "record_checkpoint",
        ok: true,
        detail: dryRun ? "[dryRun] Would update distill checkpoint" : `Updated distill checkpoint (${batchId})`,
      });
      continue;
    }

    if (op.op === "rollback_batch") {
      if (dryRun) {
        results.push({ op: "rollback_batch", ok: true, detail: `[dryRun] Would roll back batch ${op.batchId}` });
        continue;
      }
      const rb = rollbackCurationBatch(op.batchId, agentDir);
      summary.rolledBackRestoredCount += rb.restored;
      summary.rolledBackRevertedCount += rb.reverted;
      results.push({
        op: "rollback_batch",
        ok: true,
        detail: `Rolled back batch ${rb.batchId} (restored=${rb.restored}, reverted=${rb.reverted})`,
      });
      continue;
    }

    throw makeError(`Unsupported curation op: ${String((op as { op?: unknown }).op)}`, 400);
  }

  return {
    applied: !dryRun,
    dryRun,
    batchId,
    summary,
    results,
  };
}
