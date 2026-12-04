import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidateModelsCache } from "../models-cache";
import {
  authGatewayRequest,
  listAuthGatewayJudgeModels,
  type AuthGatewayJudgeModel,
  type AuthGatewayResponse,
} from "./auth-gateway";
import { readModelRoles, writeModelRoles } from "./model-roles";
import { readModelsConfigFile, type ModelsFileConfig } from "./models-config";
import { getAgentDir } from "./paths";
import { resolveModelRates } from "../usage-rates";
import type { ModelRates } from "../usage-types";
import {
  collectMemoryDistillationDigest,
  curateOmpMemories,
  fingerprintContent,
  isDeterministicNoiseMemory,
  isEphemeralTempPath,
  loadRegisteredProjectPaths,
  MAX_CURATION_BATCH_OPS,
  readDistillCheckpoint,
  recordDistillCheckpoint,
  rollbackCurationBatch,
  summarizeMemoryDistillationStatus,
  writeOmpKnowledge,
  type DistillFocus,
  type DistillSignalEntry,
  type DuplicateMemoryCluster,
  type MemoryCurationOp,
  type OmpMemoryDistillDigest,
} from "./memory-distill";
import { parseSkillFrontmatter } from "../skills-service";
import {
  applySkillCurationOps,
  auditSkillDocument,
  auditSkillLibrary,
  rollbackSkillCurationBatch,
  SKILL_SLUG_RE,
  type SkillAuditEntry,
  type SkillCurationAction,
  type SkillCurationOp,
  type SkillCurationProposalPayload,
  type SkillLibraryAuditReport,
} from "./skill-curation";
import {
  existingTables,
  isRegularNonSymlinkFile,
  openReadOnlyDb,
  resolveBankDbPath,
  tableColumns,
} from "./memory-store";
import {
  DEFAULT_BUILTIN_LOCAL_MODEL_KEY,
  extractBuiltinLocalModelKey,
  isBuiltinLocalModelKey,
  listBuiltinLocalModels,
  tinyLocalChat,
  tinyLocalLoad,
  type BuiltinLocalModelInfo,
  type BuiltinLocalModelKey,
  type TinyLocalChatMessage,
  type TinyLocalProgressEvent,
} from "./tiny-local-worker";

export type DistillJudgeMode = "jev-systemone" | "fast-llm-batch" | "omp-local-tiny" | "local-heuristic";
export type DistillEngineMode = "configured" | "free_cloud" | "omp_local";
export type DistillStage = "stage0_scan" | "stage1_judge" | "stage2_synthesize" | "done";
export type DistillJobStatus = "running" | "completed" | "failed" | "cancelled";
export type DistillSince = "incremental" | "all";
export type DistillProposalStatus = "pending" | "applied" | "dismissed";

export type DistillVerdict =
  | "reusable_skill"
  | "cross_project_preference"
  | "prompt_rule"
  | "migrate_project_bank"
  | "cleanup_noise"
  | "keep_as_is";

export interface DistillCuratePreviewItem {
  action: "rewrite" | "supersede" | "promote";
  bank: string;
  targetBank?: string;
  memoryType?: string;
  beforeSnippets: string[];
  afterContent?: string;
  reason?: string;
}

export interface DistillApplySummary {
  skillsWritten: number;
  promptsUpdated: number;
  mergedCount: number;
  promotedCount: number;
  supersededCount: number;
  reclassifiedCount: number;
  skillsConsolidated?: number;
  skillsDemotedToMemory?: number;
  skillsNormalized?: number;
  skillsArchived?: number;
}

export type DistillProposalPayload =
  | {
      scope: "global" | "project";
      slug: string;
      projectPath?: string;
      content: string;
    }
  | {
      target: "global_rules" | "global_agents" | "project_agents";
      projectPath?: string;
      beforeContent: string;
      afterContent: string;
    }
  | {
      ops: MemoryCurationOp[];
      appliedBatchId?: string;
      previewItems?: DistillCuratePreviewItem[];
    }
  | SkillCurationProposalPayload;

export interface DistillProposal {
  id: string;
  kind: "skill" | "prompt" | "curate" | "skill_curate";
  status: DistillProposalStatus;
  title: string;
  rationale: string;
  confidence: number;
  evidenceIds: string[];
  payload: DistillProposalPayload;
}

export interface DistillEngineConfig {
  engineMode: DistillEngineMode;
  localModelKey: BuiltinLocalModelKey;
  autoApplyCurate: boolean;
}

export interface DistillQueueSummary {
  totalActiveCount: number;
  reviewedCount: number;
  pendingAllCount: number;
  pendingSkillsCount: number;
  pendingCurateCount: number;
  pendingProposalCount: number;
  installedSkillCount?: number;
  skillIssueCount?: number;
  skillOverlapClusterCount?: number;
  pendingSkillAuditCount?: number;
  upToDate: boolean;
  lastCompletedAt: string | null;
}

export interface DistillRuntimeInfo {
  configuredJudge: string;
  judgeModel: string;
  judgeMode: DistillJudgeMode;
  synthesizerModel: string;
  availableSystemOneJudges: string[];
  recommendedSystemOneJudge: string | null;
  freeCloudJudge: string | null;
  engineMode: DistillEngineMode;
  localModelKey: BuiltinLocalModelKey;
  autoApplyCurate: boolean;
  builtinLocalModels: BuiltinLocalModelInfo[];
}

export interface DistillStageUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

export interface DistillJobUsage {
  stage1: DistillStageUsage;
  stage2: DistillStageUsage;
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalCostUsd: number;
  costKnown: boolean;
}

export interface DistillJob {
  id: string;
  focus: DistillFocus;
  since: DistillSince;
  status: DistillJobStatus;
  stage: DistillStage;
  progress: {
    stage1Done: number;
    stage1Total: number;
    stage2Done: number;
    stage2Total: number;
    statusNote?: string;
  };
  startedAt: string;
  finishedAt?: string;
  timings: {
    stage0Ms?: number;
    stage1Ms?: number;
    stage2Ms?: number;
    totalMs?: number;
  };
  runtime: DistillRuntimeInfo;
  usage?: DistillJobUsage;
  stats: {
    scannedBanks: number;
    scannedSignals: number;
    survivorCount: number;
    stage1FallbackCount: number;
    proposalCount: number;
  };
  proposals: DistillProposal[];
  appliedBatchIds: string[];
  autoAppliedSummary?: DistillApplySummary;
  error?: string;
}

export interface DistillPipelineDeps {
  agentDir?: string;
  readRoles?: () => Record<string, string>;
  readModelsConfig?: () => ModelsFileConfig;
  readEngineConfig?: () => DistillEngineConfig;
  listLocalModels?: (agentDir?: string) => BuiltinLocalModelInfo[];
  listJudgeModels?: (signal?: AbortSignal) => Promise<AuthGatewayJudgeModel[]>;
  gatewayRequest?: (path: string, body: unknown, signal: AbortSignal) => Promise<AuthGatewayResponse>;
  tinyLocalLoad?: (
    modelKey: BuiltinLocalModelKey,
    signal: AbortSignal,
    onProgress?: (event: TinyLocalProgressEvent) => void,
  ) => Promise<void>;
  tinyLocalChat?: (
    modelKey: BuiltinLocalModelKey,
    messages: readonly TinyLocalChatMessage[],
    options: {
      maxNewTokens?: number;
      prefill?: string;
      stop?: string;
      signal: AbortSignal;
      onProgress?: (event: TinyLocalProgressEvent) => void;
    },
  ) => Promise<string>;
  allowedProjectRoots?: Set<string> | string[];
}

interface TriageCandidate {
  id: string;
  bank: string;
  projectPath: string | null;
  sourceTable: "working_memory" | "episodic_memory";
  source: string | null;
  memoryType: string;
  importance: number;
  recallCount: number;
  timestamp: string | null;
  content: string;
  bucketHint: "skill" | "preference" | "fragment" | "noise" | "stale";
}

interface TriageDecision {
  candidate: TriageCandidate;
  verdict: DistillVerdict;
  confidence: number;
  valueScore: number;
  targetBank?: string;
  reason: string;
}

const JUDGMENT_APIS = new Set([
  "typesafe",
  "openai-decisions",
  "openrouter-decisions",
  "google-decisions",
  "workers-ai-systemone",
  "liquid-systemone",
  "nace-systemone",
]);

const MAX_STORED_JOBS = 10;
const MAX_TRIAGE_JEV = 2000;
const MAX_TRIAGE_BATCH = 800;
const MAX_TRIAGE_OMP_LOCAL = 60;
const MAX_SCAN_CANDIDATES = 2000;
const JEV_CONCURRENCY = 20;
const CHAT_JUDGE_BATCH_SIZE = 20;
const CHAT_JUDGE_CONCURRENCY = 8;
const GATEWAY_CALL_TIMEOUT_MS = 45_000;
const STAGE2_SYNTH_TIMEOUT_MS = 90_000;
const OMP_LOCAL_TIMEOUT_MS = 60_000;
const MAX_CURATE_CLEANUP_OPS = 2000;
const MAX_REWRITE_GROUPS = 200;
const MAX_REWRITE_GROUPS_OMP_LOCAL = 20;
const REWRITE_BATCH_SIZE = 5;
const REWRITE_CONCURRENCY = 4;
const MAX_PREVIEW_ITEMS = 40;
const MAX_SKILL_SURVIVORS_CLOUD = 36;
const MAX_SKILL_SURVIVORS_LOCAL = 12;
const MAX_SKILL_PROPOSALS = 8;
const MAX_PROMPT_SURVIVORS_CLOUD = 30;
const MAX_PROMPT_SURVIVORS_LOCAL = 10;
const MAX_SKILL_AUDIT_TARGETS = 24;
const MAX_SKILL_AUDIT_PROPOSALS = 12;
const VALID_CURATED_MEMORY_TYPES = new Set(["fact", "procedural", "preference", "decision", "instruction"]);

interface PipelineProcessState {
  runningControllers: Map<string, AbortController>;
  jobsCacheByDir: Map<string, DistillJob[]>;
}

interface DistillReviewedLedger {
  version: 1;
  updatedAt: string;
  lastCompletedAt: string | null;
  entries: Record<string, string>;
  clusters: Record<string, string>;
  skills: Record<string, string>;
  pendingByJob: Record<string, Record<string, string>>;
  pendingClustersByJob: Record<string, Record<string, string>>;
  pendingSkillsByJob: Record<string, Record<string, string>>;
}

declare global {
  var __foxDistillPipelineState: PipelineProcessState | undefined;
}

function getPipelineState(): PipelineProcessState {
  if (!globalThis.__foxDistillPipelineState) {
    globalThis.__foxDistillPipelineState = {
      runningControllers: new Map(),
      jobsCacheByDir: new Map(),
    };
  }
  return globalThis.__foxDistillPipelineState;
}

function makeError(message: string, statusCode: number): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  writeFileSync(tempPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  renameSync(tempPath, filePath);
}

function jobsFilePath(agentDir: string): string {
  return path.join(agentDir, "omp-web", "distill-jobs.json");
}

function configFilePath(agentDir: string): string {
  return path.join(agentDir, "omp-web", "distill-config.json");
}

function reviewedFilePath(agentDir: string): string {
  return path.join(agentDir, "omp-web", "distill-reviewed.json");
}

function createEmptyReviewedLedger(): DistillReviewedLedger {
  return {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    lastCompletedAt: null,
    entries: {},
    clusters: {},
    skills: {},
    pendingByJob: {},
    pendingClustersByJob: {},
    pendingSkillsByJob: {},
  };
}

function readStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" && k.trim()) out[k] = v;
  }
  return out;
}

function readNestedStringMap(raw: unknown): Record<string, Record<string, string>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, Record<string, string>> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.trim() && v && typeof v === "object" && !Array.isArray(v)) {
      const inner = readStringMap(v);
      if (Object.keys(inner).length > 0) out[k] = inner;
    }
  }
  return out;
}

function normalizeEngineMode(raw: unknown): DistillEngineMode {
  if (raw === "omp_local" || raw === "free_cloud") return raw;
  return "configured";
}

export function readDistillConfig(agentDir = getAgentDir()): DistillEngineConfig {
  const defaults: DistillEngineConfig = {
    engineMode: "configured",
    localModelKey: DEFAULT_BUILTIN_LOCAL_MODEL_KEY,
    autoApplyCurate: true,
  };
  const filePath = configFilePath(agentDir);
  if (!existsSync(filePath)) return defaults;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const engineMode = normalizeEngineMode(parsed?.engineMode);
    const rawLocalKey = typeof parsed?.localModelKey === "string" ? parsed.localModelKey.trim() : "";
    const localModelKey: BuiltinLocalModelKey = isBuiltinLocalModelKey(rawLocalKey)
      ? rawLocalKey
      : DEFAULT_BUILTIN_LOCAL_MODEL_KEY;
    const autoApplyCurate = typeof parsed?.autoApplyCurate === "boolean" ? parsed.autoApplyCurate : true;
    return { engineMode, localModelKey, autoApplyCurate };
  } catch {
    return defaults;
  }
}

export function writeDistillConfig(config: DistillEngineConfig, agentDir = getAgentDir()): DistillEngineConfig {
  const normalized: DistillEngineConfig = {
    engineMode: normalizeEngineMode(config.engineMode),
    localModelKey: isBuiltinLocalModelKey(config.localModelKey)
      ? config.localModelKey
      : DEFAULT_BUILTIN_LOCAL_MODEL_KEY,
    autoApplyCurate: config.autoApplyCurate !== false,
  };
  writeJsonAtomic(configFilePath(agentDir), { version: 1, updatedAt: new Date().toISOString(), ...normalized });
  return normalized;
}

function readReviewedLedger(agentDir: string): DistillReviewedLedger {
  const filePath = reviewedFilePath(agentDir);
  if (!existsSync(filePath)) return createEmptyReviewedLedger();
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    return {
      version: 1,
      updatedAt: typeof parsed?.updatedAt === "string" ? parsed.updatedAt : new Date(0).toISOString(),
      lastCompletedAt: typeof parsed?.lastCompletedAt === "string" ? parsed.lastCompletedAt : null,
      entries: readStringMap(parsed?.entries),
      clusters: readStringMap(parsed?.clusters),
      skills: readStringMap(parsed?.skills),
      pendingByJob: readNestedStringMap(parsed?.pendingByJob),
      pendingClustersByJob: readNestedStringMap(parsed?.pendingClustersByJob),
      pendingSkillsByJob: readNestedStringMap(parsed?.pendingSkillsByJob),
    };
  } catch {
    return createEmptyReviewedLedger();
  }
}

function writeReviewedLedger(agentDir: string, ledger: DistillReviewedLedger): void {
  writeJsonAtomic(reviewedFilePath(agentDir), {
    ...ledger,
    version: 1,
    updatedAt: new Date().toISOString(),
  });
}

function resetReviewedLedger(agentDir: string): DistillReviewedLedger {
  const empty = createEmptyReviewedLedger();
  writeReviewedLedger(agentDir, empty);
  return empty;
}

function candidateLedgerKey(ref: { bank: string; sourceTable: string; id: string }): string {
  return `${ref.bank}:${ref.sourceTable}:${ref.id}`;
}

function candidateFingerprint(candidate: Pick<TriageCandidate, "content">): string {
  return fingerprintContent(candidate.content);
}

function editableClusterSignature(cluster: DuplicateMemoryCluster): string {
  return cluster.members
    .filter((m) => m.sourceTable === "working_memory" || m.sourceTable === "episodic_memory")
    .map((m) => candidateLedgerKey({ bank: m.bank, sourceTable: m.sourceTable, id: m.id }))
    .sort()
    .join("|");
}

function isClusterReviewed(cluster: DuplicateMemoryCluster, ledger: DistillReviewedLedger): boolean {
  const sig = editableClusterSignature(cluster);
  if (!sig) return true;
  return ledger.clusters[cluster.fingerprint] === sig;
}

function filterUnreviewedCandidates(candidates: TriageCandidate[], ledger: DistillReviewedLedger): TriageCandidate[] {
  return candidates.filter((c) => ledger.entries[candidateLedgerKey(c)] !== candidateFingerprint(c));
}

function filterUnreviewedDuplicateClusters(
  clusters: DuplicateMemoryCluster[],
  ledger: DistillReviewedLedger,
): DuplicateMemoryCluster[] {
  return clusters.filter((c) => !isClusterReviewed(c, ledger));
}

function collectProposalTouchedIds(proposal: DistillProposal): Set<string> {
  const ids = new Set<string>(proposal.evidenceIds ?? []);
  if (proposal.kind === "curate") {
    const ops = Array.isArray((proposal.payload as { ops?: unknown }).ops)
      ? ((proposal.payload as { ops: MemoryCurationOp[] }).ops)
      : [];
    for (const op of ops) {
      if (op.op === "merge_supersede") {
        for (const s of op.sourceEntries) ids.add(s.id);
      } else if ("id" in op && typeof op.id === "string") {
        ids.add(op.id);
      }
    }
  }
  return ids;
}

function collectProposalTouchedSkillPaths(proposal: DistillProposal): Set<string> {
  const paths = new Set<string>();
  if (proposal.kind === "skill_curate") {
    const op = (proposal.payload as SkillCurationProposalPayload | undefined)?.op;
    if (op && Array.isArray(op.sourceSkillPaths)) {
      for (const p of op.sourceSkillPaths) {
        if (typeof p === "string" && p.trim()) paths.add(p);
      }
    }
  }
  return paths;
}

function promoteCompletedJobPendingInLedger(ledger: DistillReviewedLedger, job: DistillJob): boolean {
  let dirty = false;
  const hasPending = job.proposals.some((p) => p.status === "pending");
  const jobPending = ledger.pendingByJob[job.id];
  const jobPendingClusters = ledger.pendingClustersByJob[job.id];
  const jobPendingSkills = ledger.pendingSkillsByJob[job.id];

  const remainingIds = new Set<string>();
  const remainingSkillPaths = new Set<string>();
  for (const p of job.proposals) {
    if (p.status !== "pending") continue;
    for (const id of collectProposalTouchedIds(p)) remainingIds.add(id);
    for (const sp of collectProposalTouchedSkillPaths(p)) remainingSkillPaths.add(sp);
  }

  if (jobPending) {
    for (const [key, fp] of Object.entries(jobPending)) {
      const idPart = key.split(":").slice(2).join(":");
      if (!hasPending || !remainingIds.has(idPart)) {
        ledger.entries[key] = fp;
        delete jobPending[key];
        dirty = true;
      }
    }
    if (Object.keys(jobPending).length === 0 || !hasPending) {
      delete ledger.pendingByJob[job.id];
      dirty = true;
    }
  }

  if (!hasPending && jobPendingClusters) {
    for (const [fp, sig] of Object.entries(jobPendingClusters)) {
      ledger.clusters[fp] = sig;
    }
    delete ledger.pendingClustersByJob[job.id];
    dirty = true;
  }

  if (jobPendingSkills) {
    for (const [filePath, hash] of Object.entries(jobPendingSkills)) {
      if (!hasPending || !remainingSkillPaths.has(filePath)) {
        ledger.skills[filePath] = hash;
        delete jobPendingSkills[filePath];
        dirty = true;
      }
    }
    if (Object.keys(jobPendingSkills).length === 0 || !hasPending) {
      delete ledger.pendingSkillsByJob[job.id];
      dirty = true;
    }
  }

  if (!hasPending) {
    ledger.lastCompletedAt = new Date().toISOString();
    dirty = true;
  }
  return dirty;
}

function loadJobsFromDisk(agentDir: string): DistillJob[] {
  const state = getPipelineState();
  const cached = state.jobsCacheByDir.get(agentDir);
  if (cached) return cached;

  const filePath = jobsFilePath(agentDir);
  let loaded: DistillJob[] = [];
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as { jobs?: unknown };
      if (Array.isArray(parsed?.jobs)) {
        loaded = parsed.jobs.filter((item): item is DistillJob => Boolean(item && typeof item === "object" && typeof (item as DistillJob).id === "string"));
      }
    } catch {
      loaded = [];
    }
  }

  let modified = false;
  for (const job of loaded) {
    if (job.status === "running" && !state.runningControllers.has(job.id)) {
      job.status = "failed";
      job.stage = "done";
      job.finishedAt = job.finishedAt ?? new Date().toISOString();
      job.error = job.error || "Background job interrupted before completion.";
      modified = true;
    }
  }
  state.jobsCacheByDir.set(agentDir, loaded);
  if (modified) persistJobsToDisk(agentDir, loaded);
  return loaded;
}

function persistJobsToDisk(agentDir: string, jobs: DistillJob[]): void {
  const trimmed = jobs.slice(0, MAX_STORED_JOBS);
  getPipelineState().jobsCacheByDir.set(agentDir, trimmed);
  writeJsonAtomic(jobsFilePath(agentDir), { version: 1, updatedAt: new Date().toISOString(), jobs: trimmed });
}

function capEffortForBackground(selector: string, maxEffort: "low" | "medium"): string {
  const trimmed = selector.trim();
  if (!trimmed) return "";
  const idx = trimmed.lastIndexOf(":");
  if (idx <= 0 || trimmed.includes(",")) return trimmed;
  const effort = trimmed.slice(idx + 1).trim().toLowerCase();
  if (effort === "max" || effort === "xhigh" || effort === "high") {
    return `${trimmed.slice(0, idx)}:${maxEffort}`;
  }
  return trimmed;
}

function isJudgmentCustomModel(selector: string, config: ModelsFileConfig): boolean {
  const raw = selector.trim();
  const slashIdx = raw.indexOf("/");
  if (slashIdx <= 0) return false;
  const providerId = raw.slice(0, slashIdx);
  const rest = raw.slice(slashIdx + 1);
  const modelId = rest.replace(/:(?:off|minimal|low|medium|high|xhigh|max)$/i, "");
  const provider = config.providers?.[providerId];
  if (!provider) return false;
  if (provider.api && JUDGMENT_APIS.has(provider.api)) return true;
  const modelDef = provider.models?.find((m) => m.id === modelId);
  if (modelDef?.api && JUDGMENT_APIS.has(modelDef.api)) return true;
  return false;
}

function pickFreeCloudJudge(
  availableJudges: string[],
  modelsConfig: ModelsFileConfig,
  agentDir: string,
): string | null {
  if (availableJudges.length === 0) return null;
  const byName = availableJudges.find((id) => /(?:^|\/|-)free(?:-|$)/i.test(id) || id.toLowerCase().includes("free"));
  if (byName) return byName;
  const dbRates = loadModelsDbRates(agentDir);
  for (const id of availableJudges) {
    const rates = lookupDistillModelRates(id, modelsConfig, dbRates);
    if (rates && rates.input === 0 && rates.output === 0) return id;
  }
  return null;
}

export async function resolveDistillRuntime(
  deps: Pick<
    DistillPipelineDeps,
    "agentDir" | "readRoles" | "readModelsConfig" | "listJudgeModels" | "readEngineConfig" | "listLocalModels"
  > = {},
): Promise<DistillRuntimeInfo> {
  const agentDir = deps.agentDir ?? getAgentDir();
  const engineConfig = deps.readEngineConfig ? deps.readEngineConfig() : readDistillConfig(agentDir);
  const builtinLocalModels = deps.listLocalModels ? deps.listLocalModels(agentDir) : listBuiltinLocalModels(agentDir);
  const roles = deps.readRoles ? deps.readRoles() : readModelRoles().roles;
  const modelsConfig = deps.readModelsConfig ? deps.readModelsConfig() : readModelsConfigFile().config;
  const judgeEntries = await (deps.listJudgeModels ? deps.listJudgeModels() : listAuthGatewayJudgeModels()).catch(() => []);
  const availableSystemOneJudges = judgeEntries.map((m) => `${m.provider}/${m.id}`);
  const systemOneSet = new Set(availableSystemOneJudges);
  const freeCloudJudge = pickFreeCloudJudge(availableSystemOneJudges, modelsConfig, agentDir);

  const configuredJudge = (roles.judge ?? "").trim();
  const rawSynth = (roles.memory ?? "").trim() || (roles.default ?? "").trim() || (roles.smol ?? "").trim();
  const synthesizerModel = capEffortForBackground(rawSynth, "medium");

  if (engineConfig.engineMode === "omp_local") {
    const localSelector = `local/${engineConfig.localModelKey}`;
    return {
      configuredJudge,
      judgeModel: localSelector,
      judgeMode: "omp-local-tiny",
      synthesizerModel: localSelector,
      availableSystemOneJudges,
      recommendedSystemOneJudge: null,
      freeCloudJudge,
      engineMode: "omp_local",
      localModelKey: engineConfig.localModelKey,
      autoApplyCurate: engineConfig.autoApplyCurate,
      builtinLocalModels,
    };
  }

  if (engineConfig.engineMode === "free_cloud" && freeCloudJudge) {
    return {
      configuredJudge,
      judgeModel: freeCloudJudge,
      judgeMode: "jev-systemone",
      synthesizerModel,
      availableSystemOneJudges,
      recommendedSystemOneJudge: null,
      freeCloudJudge,
      engineMode: "free_cloud",
      localModelKey: engineConfig.localModelKey,
      autoApplyCurate: engineConfig.autoApplyCurate,
      builtinLocalModels,
    };
  }

  const resolvedJudge =
    configuredJudge ||
    (roles.tiny ?? "").trim() ||
    (roles.smol ?? "").trim() ||
    (roles.default ?? "").trim() ||
    availableSystemOneJudges[0] ||
    "";

  let judgeMode: DistillJudgeMode = "local-heuristic";
  if (resolvedJudge) {
    const cleanId = resolvedJudge.replace(/:(?:off|minimal|low|medium|high|xhigh|max)$/i, "");
    if (cleanId.startsWith("local/") && extractBuiltinLocalModelKey(cleanId)) {
      judgeMode = "omp-local-tiny";
    } else if (
      systemOneSet.has(cleanId) ||
      isJudgmentCustomModel(cleanId, modelsConfig) ||
      cleanId.includes("typesafe/jev") ||
      cleanId.endsWith("-decisions")
    ) {
      judgeMode = "jev-systemone";
    } else {
      judgeMode = "fast-llm-batch";
    }
  }

  const recommendedSystemOneJudge =
    judgeMode !== "jev-systemone" && judgeMode !== "omp-local-tiny" && availableSystemOneJudges.length > 0
      ? availableSystemOneJudges[0]
      : null;

  return {
    configuredJudge,
    judgeModel: resolvedJudge,
    judgeMode,
    synthesizerModel,
    availableSystemOneJudges,
    recommendedSystemOneJudge,
    freeCloudJudge,
    engineMode: "configured",
    localModelKey: engineConfig.localModelKey,
    autoApplyCurate: engineConfig.autoApplyCurate,
    builtinLocalModels,
  };
}

function buildTriageCandidates(digest: OmpMemoryDistillDigest, focus: DistillFocus, maxItems: number): TriageCandidate[] {
  const byKey = new Map<string, TriageCandidate>();
  const addSignal = (entry: DistillSignalEntry, bucketHint: TriageCandidate["bucketHint"]) => {
    if (entry.sourceTable !== "working_memory" && entry.sourceTable !== "episodic_memory") return;
    if ((bucketHint === "fragment" || bucketHint === "noise") && entry.source === "fox-memory-curation") return;
    const key = `${entry.bank}:${entry.sourceTable}:${entry.id}`;
    if (byKey.has(key)) return;
    byKey.set(key, {
      id: entry.id,
      bank: entry.bank,
      projectPath: entry.projectPath,
      sourceTable: entry.sourceTable,
      source: entry.source ?? null,
      memoryType: entry.memoryType,
      importance: entry.importance,
      recallCount: entry.recallCount,
      timestamp: entry.timestamp,
      content: entry.preview,
      bucketHint,
    });
  };

  if (focus === "all" || focus === "skills") {
    for (const s of digest.skillSignals) addSignal(s, "skill");
  }
  if (focus === "all" || focus === "preferences" || focus === "prompt_audit") {
    for (const p of digest.preferenceSignals) addSignal(p, "preference");
  }
  if ((focus === "all" || focus === "memory_health") && digest.memoryHealth) {
    for (const f of digest.memoryHealth.fragmentBankHighlights) addSignal(f, "fragment");
    for (const n of digest.memoryHealth.noiseCandidates) {
      const key = `${n.bank}:${n.sourceTable}:${n.id}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          id: n.id,
          bank: n.bank,
          projectPath: digest.bankProjectMap[n.bank] ?? null,
          sourceTable: n.sourceTable,
          source: n.reason === "oversized_transcript" ? "coding-agent-transcript" : null,
          memoryType: "unknown",
          importance: 0.2,
          recallCount: n.recallCount,
          timestamp: n.timestamp,
          content: n.preview,
          bucketHint: "noise",
        });
      }
    }
    for (const st of digest.memoryHealth.staleCandidates) {
      if (st.source === "fox-memory-curation") continue;
      const key = `${st.bank}:${st.sourceTable}:${st.id}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          id: st.id,
          bank: st.bank,
          projectPath: digest.bankProjectMap[st.bank] ?? null,
          sourceTable: st.sourceTable,
          source: st.source ?? null,
          memoryType: "unknown",
          importance: st.importance,
          recallCount: 0,
          timestamp: st.timestamp,
          content: st.preview,
          bucketHint: "stale",
        });
      }
    }
  }

  return [...byKey.values()].slice(0, maxItems);
}

function classifyLocally(candidate: TriageCandidate, digest: OmpMemoryDistillDigest): TriageDecision {
  const lower = candidate.content.toLowerCase();
  if (candidate.bucketHint === "noise" || lower.includes("goal remains:") || lower.includes("resuming from")) {
    return {
      candidate,
      verdict: "cleanup_noise",
      confidence: 0.84,
      valueScore: 1,
      reason: "Interrupted template or oversized raw transcript noise.",
    };
  }
  if (candidate.bucketHint === "fragment" && candidate.bank.startsWith("tmp-")) {
    const matchedBank = Object.entries(digest.bankProjectMap).find(
      ([bankName, proj]) =>
        proj &&
        !bankName.startsWith("tmp-") &&
        !bankName.startsWith("default-") &&
        candidate.content.includes(path.basename(proj)),
    );
    return {
      candidate,
      verdict: matchedBank ? "migrate_project_bank" : "cleanup_noise",
      confidence: 0.72,
      valueScore: matchedBank ? 3 : 1,
      targetBank: matchedBank?.[0],
      reason: matchedBank
        ? `Matches registered project ${matchedBank[1]} inside temp bank.`
        : "Temporary workspace entry with low retention utility.",
    };
  }
  if (candidate.bucketHint === "skill" || /```|npm |bun |cargo |docker |systemctl |steps?:|workflow/i.test(candidate.content)) {
    return {
      candidate,
      verdict: "reusable_skill",
      confidence: 0.78,
      valueScore: 4,
      reason: "Procedural workflow / CLI commands suitable for a reusable Skill.",
    };
  }
  if (
    candidate.bucketHint === "preference" ||
    /always |never |prefer |规则|偏好|回复|禁止|must |avoid /i.test(candidate.content)
  ) {
    return {
      candidate,
      verdict: candidate.importance >= 0.82 ? "prompt_rule" : "cross_project_preference",
      confidence: 0.76,
      valueScore: 4,
      reason: "Durable user preference or behavioral constraint.",
    };
  }
  if (candidate.bucketHint === "stale") {
    return {
      candidate,
      verdict: "cleanup_noise",
      confidence: 0.68,
      valueScore: 2,
      reason: "Stale zero-recall entry older than retention threshold.",
    };
  }
  return {
    candidate,
    verdict: "keep_as_is",
    confidence: 0.7,
    valueScore: 3,
    reason: "Valid project context best kept in existing bank.",
  };
}

const VALID_VERDICTS = new Set<DistillVerdict>([
  "reusable_skill",
  "cross_project_preference",
  "prompt_rule",
  "migrate_project_bank",
  "cleanup_noise",
  "keep_as_is",
]);

function normalizeVerdict(raw: unknown): DistillVerdict | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase() as DistillVerdict;
  return VALID_VERDICTS.has(cleaned) ? cleaned : null;
}

function guessProjectBank(candidate: TriageCandidate, bankProjectMap: Record<string, string | null>): string | undefined {
  for (const [bankName, proj] of Object.entries(bankProjectMap)) {
    if (!proj || bankName.startsWith("tmp-") || bankName.startsWith("default-")) continue;
    const base = path.basename(proj);
    if (base.length >= 2 && candidate.content.toLowerCase().includes(base.toLowerCase())) {
      return bankName;
    }
  }
  return undefined;
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  signal: AbortSignal,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      if (signal.aborted) throw new Error("Cancelled");
      const current = cursor++;
      results[current] = await worker(items[current], current);
    }
  }
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

function createEmptyStageUsage(): DistillStageUsage {
  return { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
}

function createEmptyJobUsage(): DistillJobUsage {
  return {
    stage1: createEmptyStageUsage(),
    stage2: createEmptyStageUsage(),
    totalCalls: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheReadTokens: 0,
    totalCacheWriteTokens: 0,
    totalCostUsd: 0,
    costKnown: false,
  };
}

function toNonNegInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function toRatesFromCostObj(costObj: unknown): ModelRates | null {
  if (!costObj || typeof costObj !== "object") return null;
  const c = costObj as Record<string, unknown>;
  if (typeof c.input !== "number" && typeof c.output !== "number") return null;
  const input = typeof c.input === "number" && Number.isFinite(c.input) ? c.input : 0;
  const output = typeof c.output === "number" && Number.isFinite(c.output) ? c.output : 0;
  return {
    input,
    output,
    cacheRead: typeof c.cacheRead === "number" && Number.isFinite(c.cacheRead) ? c.cacheRead : 0,
    cacheWrite: typeof c.cacheWrite === "number" && Number.isFinite(c.cacheWrite) ? c.cacheWrite : 0,
  };
}

function loadModelsDbRates(agentDir: string): Map<string, ModelRates> {
  const rates = new Map<string, ModelRates>();
  const dbPath = path.join(agentDir, "models.db");
  if (!isRegularNonSymlinkFile(dbPath)) return rates;
  let db: ReturnType<typeof openReadOnlyDb> | null = null;
  try {
    db = openReadOnlyDb(dbPath);
    const tables = existingTables(db);
    if (!tables.has("model_cache")) return rates;
    const rows = db.prepare("SELECT provider_id, models FROM model_cache").all() as Array<{
      provider_id?: unknown;
      models?: unknown;
    }>;
    for (const row of rows) {
      const providerRaw = typeof row.provider_id === "string" ? row.provider_id.trim() : "";
      if (!providerRaw || typeof row.models !== "string") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.models);
      } catch {
        continue;
      }
      if (!Array.isArray(parsed)) continue;
      const baseProvider = providerRaw.split(":")[0].toLowerCase();
      const exactProvider = providerRaw.toLowerCase();
      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const m = item as { id?: unknown; cost?: unknown };
        const modelId = typeof m.id === "string" ? m.id.trim().toLowerCase() : "";
        if (!modelId) continue;
        const modelRates = toRatesFromCostObj(m.cost);
        if (!modelRates) continue;
        rates.set(`${exactProvider}/${modelId}`, modelRates);
        if (baseProvider && !rates.has(`${baseProvider}/${modelId}`)) {
          rates.set(`${baseProvider}/${modelId}`, modelRates);
        }
      }
    }
  } catch {
    // Ignore unreadable models.db; fall back to models.yml and static rate catalog.
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error.
    }
  }
  return rates;
}

function lookupDistillModelRates(
  modelSelector: string,
  modelsConfig: ModelsFileConfig,
  dbRates: Map<string, ModelRates>,
): ModelRates | null {
  const clean = modelSelector.trim().replace(/:(?:off|minimal|low|medium|high|xhigh|max)$/i, "");
  if (!clean) return null;
  const slashIdx = clean.indexOf("/");
  const provider = slashIdx >= 0 ? clean.slice(0, slashIdx) : "";
  const modelId = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
  const normProvider = provider.toLowerCase();
  const normModel = modelId.toLowerCase();

  if (normProvider === "local") {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  }

  if (modelsConfig.providers) {
    for (const [pKey, pDef] of Object.entries(modelsConfig.providers)) {
      if (normProvider && pKey.toLowerCase() !== normProvider) continue;
      const matched = pDef.models?.find((m) => m.id.toLowerCase() === normModel);
      const customRates = toRatesFromCostObj(matched?.cost);
      if (customRates) return customRates;
    }
  }

  const dbKey = normProvider ? `${normProvider}/${normModel}` : normModel;
  const fromDb = dbRates.get(dbKey);
  if (fromDb) return fromDb;

  return resolveModelRates(provider, modelId, modelsConfig);
}

function extractCallUsage(
  body: unknown,
  rates: ModelRates | null,
): {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  costKnown: boolean;
} {
  const raw =
    body && typeof body === "object" ? (body as { usage?: unknown }).usage : undefined;
  if (!raw || typeof raw !== "object") {
    return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, costKnown: false };
  }
  const u = raw as Record<string, unknown>;
  const promptDetails =
    u.prompt_tokens_details && typeof u.prompt_tokens_details === "object"
      ? (u.prompt_tokens_details as Record<string, unknown>)
      : undefined;
  const inputTokens = toNonNegInt(u.input_tokens ?? u.prompt_tokens ?? u.input);
  const outputTokens = toNonNegInt(u.output_tokens ?? u.completion_tokens ?? u.output);
  const cacheReadTokens = toNonNegInt(u.cache_read_input_tokens ?? u.cacheRead ?? promptDetails?.cached_tokens);
  const cacheWriteTokens = toNonNegInt(u.cache_creation_input_tokens ?? u.cacheWrite);

  if (typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost > 0) {
    return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: u.cost, costKnown: true };
  }
  if (u.cost && typeof u.cost === "object") {
    const c = u.cost as Record<string, unknown>;
    if (typeof c.total === "number" && Number.isFinite(c.total) && c.total > 0) {
      return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: c.total, costKnown: true };
    }
    const partSum =
      (typeof c.input === "number" && Number.isFinite(c.input) ? c.input : 0)
      + (typeof c.output === "number" && Number.isFinite(c.output) ? c.output : 0)
      + (typeof c.cacheRead === "number" && Number.isFinite(c.cacheRead) ? c.cacheRead : 0)
      + (typeof c.cacheWrite === "number" && Number.isFinite(c.cacheWrite) ? c.cacheWrite : 0);
    if (partSum > 0) {
      return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: partSum, costKnown: true };
    }
  }

  if (rates !== null) {
    const computed =
      (inputTokens * rates.input
        + outputTokens * rates.output
        + cacheReadTokens * rates.cacheRead
        + cacheWriteTokens * rates.cacheWrite)
      / 1_000_000;
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      costUsd: Number.isFinite(computed) && computed > 0 ? computed : 0,
      costKnown: true,
    };
  }

  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: 0, costKnown: false };
}

type StageUsageRecorder = (stage: "stage1" | "stage2", modelSelector: string, body: unknown) => void;

async function triageWithSystemOne(
  candidates: TriageCandidate[],
  digest: OmpMemoryDistillDigest,
  judgeModel: string,
  gatewayRequest: (path: string, body: unknown, signal: AbortSignal) => Promise<AuthGatewayResponse>,
  signal: AbortSignal,
  onProgress: (done: number) => void,
  onUsage?: StageUsageRecorder,
): Promise<{ decisions: TriageDecision[]; fallbackCount: number }> {
  const rulesSnippet = digest.promptBaseline?.globalRules.content.slice(0, 600) ?? "";
  const knownProjects = Object.entries(digest.bankProjectMap)
    .filter(([, p]) => Boolean(p))
    .slice(0, 12)
    .map(([b, p]) => `${b} -> ${p}`);

  let done = 0;
  let fallbackCount = 0;

  const decisions = await runWithConcurrency(candidates, JEV_CONCURRENCY, signal, async (candidate) => {
    try {
      const body = {
        model: judgeModel,
        state: {
          bank: candidate.bank,
          projectPath: candidate.projectPath,
          memoryType: candidate.memoryType,
          importance: candidate.importance,
          recallCount: candidate.recallCount,
          bucketHint: candidate.bucketHint,
          content: candidate.content.slice(0, 1200),
          knownProjects,
          existingRulesSnippet: rulesSnippet,
        },
        questions: {
          verdict: {
            type: "choice",
            instructions: "Choose the single best curation verdict for this AI coding agent memory entry.",
            criteria: {
              reusable_skill: "Repeatable multi-step command, debugging recipe, or workflow suitable as SKILL.md",
              cross_project_preference: "User preference, style, language, or workflow rule applicable across projects",
              prompt_rule: "Core discipline suitable for concise inclusion in RULES.md or project AGENTS.md",
              migrate_project_bank: "Project-specific entry trapped in default or tmp-* bank that belongs in a project bank",
              cleanup_noise: "Interrupted resume boilerplate, duplicate chatter, raw log fragment, or stale low-value noise",
              keep_as_is: "Valid contextual memory that should remain untouched",
            },
          },
          value: {
            type: "score",
            instructions: "Score long-term retention value from 1 (noise) to 5 (essential).",
            criteria: [
              "1 noise or obsolete fragment",
              "2 ephemeral observation",
              "3 useful single-project context",
              "4 strong reusable insight or preference",
              "5 core invariant rule or SOP",
            ],
          },
        },
      };
      const callSignal = AbortSignal.any([signal, AbortSignal.timeout(GATEWAY_CALL_TIMEOUT_MS)]);
      const res = await gatewayRequest("/v1/systemone", body, callSignal);
      if (res.status === 200 && res.body && typeof res.body === "object") {
        onUsage?.("stage1", judgeModel, res.body);
        const answers = (res.body as { answers?: Record<string, unknown> }).answers;
        const verdictAns = answers?.verdict as { choice?: unknown; confidence?: unknown } | undefined;
        const valueAns = answers?.value as { score?: unknown } | undefined;
        const verdict = normalizeVerdict(verdictAns?.choice);
        if (verdict) {
          const confidence =
            typeof verdictAns?.confidence === "number" && Number.isFinite(verdictAns.confidence)
              ? Math.max(0.1, Math.min(1, verdictAns.confidence))
              : 0.85;
          const valueScore =
            typeof valueAns?.score === "number" && Number.isFinite(valueAns.score)
              ? Math.max(1, Math.min(5, valueAns.score))
              : 3;
          return {
            candidate,
            verdict,
            confidence,
            valueScore,
            targetBank: verdict === "migrate_project_bank" ? guessProjectBank(candidate, digest.bankProjectMap) : undefined,
            reason: `System-1 ${judgeModel}: ${verdict} (${Math.round(confidence * 100)}%, score ${valueScore}/5)`,
          } satisfies TriageDecision;
        }
      }
      fallbackCount += 1;
      return classifyLocally(candidate, digest);
    } catch {
      if (signal.aborted) throw new Error("Cancelled");
      fallbackCount += 1;
      return classifyLocally(candidate, digest);
    } finally {
      done += 1;
      onProgress(done);
    }
  });

  return { decisions, fallbackCount };
}

function parseJsonPayload<T>(text: string): T | null {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const rawJson = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(rawJson) as T;
  } catch {
    const startArr = rawJson.indexOf("[");
    const endArr = rawJson.lastIndexOf("]");
    if (startArr >= 0 && endArr > startArr) {
      try {
        return JSON.parse(rawJson.slice(startArr, endArr + 1)) as T;
      } catch {
        // continue
      }
    }
    const startObj = rawJson.indexOf("{");
    const endObj = rawJson.lastIndexOf("}");
    if (startObj >= 0 && endObj > startObj) {
      try {
        return JSON.parse(rawJson.slice(startObj, endObj + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function extractChatReplyText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const choices = (body as { choices?: Array<{ message?: { content?: unknown } }> }).choices;
  const content = choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
      .join("");
  }
  return "";
}

async function triageWithFastLlmBatch(
  candidates: TriageCandidate[],
  digest: OmpMemoryDistillDigest,
  judgeModel: string,
  gatewayRequest: (path: string, body: unknown, signal: AbortSignal) => Promise<AuthGatewayResponse>,
  signal: AbortSignal,
  onProgress: (done: number) => void,
  onUsage?: StageUsageRecorder,
): Promise<{ decisions: TriageDecision[]; fallbackCount: number }> {
  const fastSelector = capEffortForBackground(judgeModel, "low");
  const batches: TriageCandidate[][] = [];
  for (let i = 0; i < candidates.length; i += CHAT_JUDGE_BATCH_SIZE) {
    batches.push(candidates.slice(i, i + CHAT_JUDGE_BATCH_SIZE));
  }

  let done = 0;
  let fallbackCount = 0;
  const decisionsByKey = new Map<string, TriageDecision>();
  const knownBanks = Object.entries(digest.bankProjectMap)
    .filter(([, p]) => Boolean(p))
    .slice(0, 12)
    .map(([b, p]) => `${b}: ${p}`)
    .join("\n");

  await runWithConcurrency(batches, CHAT_JUDGE_CONCURRENCY, signal, async (batch) => {
    try {
      const payload = batch.map((c) => ({
        id: c.id,
        bank: c.bank,
        type: c.memoryType,
        hint: c.bucketHint,
        text: c.content.slice(0, 500),
      }));
      const callSignal = AbortSignal.any([signal, AbortSignal.timeout(GATEWAY_CALL_TIMEOUT_MS)]);
      const res = await gatewayRequest(
        "/v1/chat/completions",
        {
          model: fastSelector,
          temperature: 0.1,
          max_tokens: 1400,
          messages: [
            {
              role: "system",
              content:
                "Classify memory items strictly as JSON array: [{\"id\":\"...\",\"verdict\":\"reusable_skill|cross_project_preference|prompt_rule|migrate_project_bank|cleanup_noise|keep_as_is\",\"confidence\":0.85,\"value\":4,\"targetBank\":null,\"reason\":\"short\"}]. Return JSON only.",
            },
            {
              role: "user",
              content: `Known project banks:\n${knownBanks || "(none)"}\n\nItems:\n${JSON.stringify(payload)}`,
            },
          ],
        },
        callSignal,
      );
      if (res.status === 200) {
        onUsage?.("stage1", fastSelector, res.body);
        const parsed = parseJsonPayload<Array<{ id?: unknown; verdict?: unknown; confidence?: unknown; value?: unknown; targetBank?: unknown; reason?: unknown }>>(
          extractChatReplyText(res.body),
        );
        if (Array.isArray(parsed)) {
          const mapById = new Map(parsed.map((item) => [String(item.id ?? ""), item]));
          for (const candidate of batch) {
            const match = mapById.get(candidate.id);
            const verdict = normalizeVerdict(match?.verdict);
            if (verdict) {
              decisionsByKey.set(`${candidate.bank}:${candidate.id}`, {
                candidate,
                verdict,
                confidence:
                  typeof match?.confidence === "number" && Number.isFinite(match.confidence)
                    ? Math.max(0.1, Math.min(1, match.confidence))
                    : 0.8,
                valueScore:
                  typeof match?.value === "number" && Number.isFinite(match.value)
                    ? Math.max(1, Math.min(5, match.value))
                    : 3,
                targetBank:
                  typeof match?.targetBank === "string" && match.targetBank.trim()
                    ? match.targetBank.trim()
                    : verdict === "migrate_project_bank"
                      ? guessProjectBank(candidate, digest.bankProjectMap)
                      : undefined,
                reason: typeof match?.reason === "string" && match.reason.trim() ? match.reason.trim() : `${fastSelector}: ${verdict}`,
              });
            } else {
              fallbackCount += 1;
              decisionsByKey.set(`${candidate.bank}:${candidate.id}`, classifyLocally(candidate, digest));
            }
          }
          return;
        }
      }
      fallbackCount += batch.length;
      for (const candidate of batch) {
        decisionsByKey.set(`${candidate.bank}:${candidate.id}`, classifyLocally(candidate, digest));
      }
    } catch {
      if (signal.aborted) throw new Error("Cancelled");
      fallbackCount += batch.length;
      for (const candidate of batch) {
        decisionsByKey.set(`${candidate.bank}:${candidate.id}`, classifyLocally(candidate, digest));
      }
    } finally {
      done += batch.length;
      onProgress(Math.min(candidates.length, done));
    }
  });

  return {
    decisions: candidates.map((c) => decisionsByKey.get(`${c.bank}:${c.id}`) ?? classifyLocally(c, digest)),
    fallbackCount,
  };
}

const LOCAL_LABEL_TO_VERDICT: Record<string, DistillVerdict> = {
  skill: "reusable_skill",
  reusable_skill: "reusable_skill",
  pref: "cross_project_preference",
  preference: "cross_project_preference",
  cross_project_preference: "cross_project_preference",
  rule: "prompt_rule",
  prompt_rule: "prompt_rule",
  migrate: "migrate_project_bank",
  migrate_project_bank: "migrate_project_bank",
  noise: "cleanup_noise",
  cleanup_noise: "cleanup_noise",
  keep: "keep_as_is",
  keep_as_is: "keep_as_is",
};

function parseLocalVerdictLine(rawText: string): { verdict: DistillVerdict; valueScore: number } | null {
  const cleaned = rawText
    .replace(/^verdict\s*:\s*/i, "")
    .trim()
    .toLowerCase();
  if (!cleaned) return null;
  const labelMatch = /\b(reusable_skill|cross_project_preference|prompt_rule|migrate_project_bank|cleanup_noise|keep_as_is|skill|pref|preference|rule|migrate|noise|keep)\b/.exec(cleaned);
  if (!labelMatch) return null;
  const verdict = LOCAL_LABEL_TO_VERDICT[labelMatch[1]];
  if (!verdict) return null;
  const scoreMatch = /\b([1-5])\b/.exec(cleaned);
  const defaultScore =
    verdict === "cleanup_noise" ? 1 : verdict === "keep_as_is" ? 3 : 4;
  const valueScore = scoreMatch ? Number(scoreMatch[1]) : defaultScore;
  return { verdict, valueScore };
}

async function triageWithOmpLocalTiny(
  candidates: TriageCandidate[],
  digest: OmpMemoryDistillDigest,
  localKey: BuiltinLocalModelKey,
  chatLocal: NonNullable<DistillPipelineDeps["tinyLocalChat"]>,
  signal: AbortSignal,
  onProgress: (done: number) => void,
  onUsage?: StageUsageRecorder,
): Promise<{ decisions: TriageDecision[]; fallbackCount: number }> {
  const modelSelector = `local/${localKey}`;
  const systemPrompt =
    "Classify this AI coding agent memory item. Output ONLY `<label> <score 1-5>` on one line.\n" +
    "Labels: skill (reusable workflow/SOP), pref (user cross-project preference), rule (strict AGENTS/RULES instruction), " +
    "migrate (project-specific note trapped in default or tmp bank), noise (chatter/log fragment/stale), keep (valid normal memory).";

  const decisions: TriageDecision[] = [];
  let done = 0;
  let fallbackCount = 0;

  for (const candidate of candidates) {
    if (signal.aborted) throw new Error("Cancelled");
    const userPrompt = `bank=${candidate.bank} type=${candidate.memoryType} hint=${candidate.bucketHint}\n${candidate.content.slice(0, 260)}`;
    try {
      const raw = await chatLocal(
        localKey,
        [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        {
          maxNewTokens: 12,
          prefill: "Verdict: ",
          stop: "\n",
          signal: AbortSignal.any([signal, AbortSignal.timeout(OMP_LOCAL_TIMEOUT_MS)]),
        },
      );
      onUsage?.("stage1", modelSelector, {
        usage: {
          input_tokens: Math.ceil((systemPrompt.length + userPrompt.length) / 4),
          output_tokens: Math.max(1, Math.ceil(raw.length / 4)),
          cost: 0,
        },
      });
      const parsed = parseLocalVerdictLine(raw);
      if (parsed) {
        decisions.push({
          candidate,
          verdict: parsed.verdict,
          confidence: 0.78,
          valueScore: parsed.valueScore,
          targetBank:
            parsed.verdict === "migrate_project_bank" ? guessProjectBank(candidate, digest.bankProjectMap) : undefined,
          reason: `OMP local (${localKey}): ${parsed.verdict} (score ${parsed.valueScore}/5)`,
        });
      } else {
        fallbackCount += 1;
        decisions.push(classifyLocally(candidate, digest));
      }
    } catch {
      if (signal.aborted) throw new Error("Cancelled");
      fallbackCount += 1;
      decisions.push(classifyLocally(candidate, digest));
    } finally {
      done += 1;
      onProgress(done);
    }
  }

  return { decisions, fallbackCount };
}

function slugifyCandidate(text: string, fallback: string): string {
  const ascii = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  return /^[a-z0-9][a-z0-9-]*$/.test(ascii) ? ascii : fallback;
}

function buildFallbackSkillProposal(
  decisions: TriageDecision[],
  allowedProjectRoots?: Set<string> | string[],
): DistillProposal[] {
  const skillItems = decisions.filter((d) => d.verdict === "reusable_skill").slice(0, 6);
  if (skillItems.length === 0) return [];
  const byProject = new Map<string, TriageDecision[]>();
  for (const item of skillItems) {
    const rawProj = item.candidate.projectPath;
    const validProj = rawProj && !isEphemeralTempPath(rawProj, allowedProjectRoots) ? rawProj : null;
    const key = validProj || "__global__";
    const list = byProject.get(key) ?? [];
    list.push(item);
    byProject.set(key, list);
  }
  const proposals: DistillProposal[] = [];
  let idx = 1;
  for (const [projKey, items] of byProject) {
    const isGlobal = projKey === "__global__";
    const baseName = isGlobal ? "workspace-workflow" : `${slugifyCandidate(path.basename(projKey), "project")}-workflow`;
    const slug = `${baseName}-sop-${idx++}`.slice(0, 56);
    const stepLines = items.map(
      (d, i) => `${i + 1}. ${d.candidate.content.replace(/\r?\n+/g, " ").slice(0, 320)}`,
    );
    const desc = sanitizeSkillDescForFrontmatter(
      `Use when applying recurring workflow procedures distilled from ${items.length} session signal(s) for ${isGlobal ? "workspace tasks" : path.basename(projKey)}.`,
    );
    const content = [
      "---",
      `name: ${slug}`,
      `description: ${JSON.stringify(desc)}`,
      "---",
      "",
      `# ${slug}`,
      "",
      "## When to Use",
      "",
      `Use this skill when performing the repeatable ${isGlobal ? "workspace" : path.basename(projKey)} procedures below.`,
      "",
      "## Steps",
      "",
      ...stepLines,
      "",
      "## Verification",
      "",
      "- Confirm each command/check passes before marking the task complete.",
      "",
    ].join("\n");
    proposals.push({
      id: `prop-skill-${randomUUID().slice(0, 8)}`,
      kind: "skill",
      status: "pending",
      title: `Skill: ${slug}`,
      rationale: `Consolidated from ${items.length} Stage-1 workflow/SOP memory signal(s).`,
      confidence: Number((items.reduce((s, d) => s + d.confidence, 0) / items.length).toFixed(2)),
      evidenceIds: items.map((d) => d.candidate.id),
      payload: {
        scope: isGlobal ? "global" : "project",
        slug,
        ...(isGlobal ? {} : { projectPath: projKey }),
        content,
      },
    });
  }
  return proposals;
}

function buildFallbackPromptProposal(
  decisions: TriageDecision[],
  digest: OmpMemoryDistillDigest,
): DistillProposal[] {
  const ruleItems = decisions.filter((d) => d.verdict === "cross_project_preference" || d.verdict === "prompt_rule").slice(0, 8);
  const globalRules = digest.promptBaseline?.globalRules;
  if (ruleItems.length === 0 || !globalRules) return [];
  const beforeContent = globalRules.exists ? globalRules.content : "";
  const existingLines = new Set(
    beforeContent
      .split(/\r?\n/)
      .map((l) => l.trim().toLowerCase())
      .filter(Boolean),
  );
  const additions = ruleItems
    .map((d) => `- ${d.candidate.content.replace(/\s+/g, " ").trim().slice(0, 220)}`)
    .filter((line) => !existingLines.has(line.toLowerCase()));
  if (additions.length === 0) return [];
  const afterContent = [
    beforeContent.trimEnd(),
    beforeContent.trim() ? "" : "# Global Rules",
    "## Distilled Preferences",
    ...additions,
    "",
  ]
    .filter((l, i, arr) => !(l === "" && arr[i - 1] === ""))
    .join("\n");
  return [
    {
      id: `prop-prompt-${randomUUID().slice(0, 8)}`,
      kind: "prompt",
      status: "pending",
      title: "Update Global RULES.md with distilled preferences",
      rationale: `Promotes ${additions.length} cross-project preference/rule signal(s) missing from RULES.md.`,
      confidence: Number((ruleItems.reduce((s, d) => s + d.confidence, 0) / ruleItems.length).toFixed(2)),
      evidenceIds: ruleItems.map((d) => d.candidate.id),
      payload: {
        target: "global_rules",
        beforeContent,
        afterContent,
      },
    },
  ];
}

const RAW_TRANSCRIPT_WRAPPER_RE = /\[(?:role:\s*(?:user|assistant)|user:end|assistant:end|coding-agent-transcript)\]/i;

interface FullMemoryRecord {
  content: string;
  memoryType: string;
  source: string | null;
}

interface MemoryRef {
  bank: string;
  sourceTable: "working_memory" | "episodic_memory";
  id: string;
}

interface RewriteGroup {
  groupId: string;
  targetBank: string;
  entries: MemoryRef[];
  sourceTextForPrompt: string[];
  beforeSnippets: string[];
  fallbackMemoryType: string;
  isRawTranscript: boolean;
}

function memoryRefKey(ref: MemoryRef): string {
  return `${ref.bank}:${ref.sourceTable}:${ref.id}`;
}

function looksLikeRawTranscript(content: string, source?: string | null): boolean {
  return source === "coding-agent-transcript" || RAW_TRANSCRIPT_WRAPPER_RE.test(content);
}

function cleanNonTranscriptPrefix(text: string): string {
  return text.replace(/^\[coding-agent-[^\]]+\]\s*/i, "").trim();
}

function compactSnippet(text: string, maxChars = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= maxChars ? flat : `${flat.slice(0, maxChars)}…`;
}

function readFullMemoryMap(agentDir: string, refs: MemoryRef[]): Map<string, FullMemoryRecord> {
  const out = new Map<string, FullMemoryRecord>();
  const byBankTable = new Map<string, { bank: string; sourceTable: "working_memory" | "episodic_memory"; ids: string[] }>();
  for (const ref of refs) {
    const key = `${ref.bank}\0${ref.sourceTable}`;
    const entry = byBankTable.get(key) ?? { bank: ref.bank, sourceTable: ref.sourceTable, ids: [] };
    if (!entry.ids.includes(ref.id)) entry.ids.push(ref.id);
    byBankTable.set(key, entry);
  }

  for (const { bank, sourceTable, ids } of byBankTable.values()) {
    const dbPath = resolveBankDbPath(bank, agentDir);
    if (!isRegularNonSymlinkFile(dbPath) || ids.length === 0) continue;
    let db: ReturnType<typeof openReadOnlyDb> | null = null;
    try {
      db = openReadOnlyDb(dbPath);
      const tables = existingTables(db);
      if (!tables.has(sourceTable)) continue;
      const cols = new Set(tableColumns(db, sourceTable));
      const selectCols = [
        "id",
        "content",
        cols.has("memory_type") ? "memory_type" : "'unknown' AS memory_type",
        cols.has("source") ? "source" : "NULL AS source",
      ];
      const placeholders = ids.map(() => "?").join(", ");
      const supWhere = cols.has("superseded_by") ? " AND superseded_by IS NULL" : "";
      const rows = db
        .prepare(`SELECT ${selectCols.join(", ")} FROM ${sourceTable} WHERE id IN (${placeholders})${supWhere}`)
        .all(...ids) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const id = String(row.id ?? "");
        out.set(`${bank}:${sourceTable}:${id}`, {
          content: String(row.content ?? ""),
          memoryType: String(row.memory_type ?? "unknown"),
          source: typeof row.source === "string" ? row.source : null,
        });
      }
    } catch {
      // Skip unreadable bank gracefully.
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close error.
      }
    }
  }
  return out;
}

function cleanLocalRewrittenOutput(raw: string): string {
  return raw
    .trim()
    .replace(/^[-*•]\s+/, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
}

async function synthesizeMemoryRewriteProposal(
  agentDir: string,
  digest: OmpMemoryDistillDigest,
  decisions: TriageDecision[],
  runtime: DistillRuntimeInfo,
  gatewayRequest: (path: string, body: unknown, signal: AbortSignal) => Promise<AuthGatewayResponse>,
  chatLocal: NonNullable<DistillPipelineDeps["tinyLocalChat"]>,
  signal: AbortSignal,
  claimedKeys: Set<string>,
  dropNoiseEntries: Array<MemoryRef & { reason: string; preview: string }>,
  onChunkProgress?: (done: number, total: number) => void,
  onUsage?: StageUsageRecorder,
): Promise<DistillProposal[]> {
  const localSynthKey = extractBuiltinLocalModelKey(runtime.synthesizerModel);
  const maxGroups = localSynthKey ? MAX_REWRITE_GROUPS_OMP_LOCAL : MAX_REWRITE_GROUPS;

  const candidateRefs: MemoryRef[] = [];
  const rawGroups: Array<{
    groupId: string;
    targetBank: string;
    entries: MemoryRef[];
    fallbackMemoryType: string;
  }> = [];
  const usedInRewrite = new Set<string>(claimedKeys);

  let groupIdx = 1;
  if (digest.memoryHealth) {
    for (const cluster of digest.memoryHealth.duplicateClusters) {
      if (rawGroups.length >= maxGroups) break;
      const editable = cluster.members.filter(
        (m): m is typeof m & { sourceTable: "working_memory" | "episodic_memory" } =>
          m.sourceTable === "working_memory" || m.sourceTable === "episodic_memory",
      );
      if (editable.length < 2) continue;
      if (editable.some((m) => isDeterministicNoiseMemory(m.preview, m.source))) continue;
      if (editable.some((m) => usedInRewrite.has(memoryRefKey(m)))) continue;

      const entries: MemoryRef[] = editable.map((m) => ({ bank: m.bank, sourceTable: m.sourceTable, id: m.id }));
      const targetBank = editable.find((m) => m.bank === "default")?.bank ?? editable[0].bank;
      for (const e of entries) {
        usedInRewrite.add(memoryRefKey(e));
        candidateRefs.push(e);
      }
      rawGroups.push({
        groupId: `g${groupIdx++}`,
        targetBank,
        entries,
        fallbackMemoryType: "fact",
      });
    }
  }

  for (const d of decisions) {
    if (rawGroups.length >= maxGroups) break;
    if (d.verdict === "cleanup_noise" || d.valueScore < 3) continue;
    if (d.candidate.source === "fox-memory-curation") continue;
    const ref: MemoryRef = { bank: d.candidate.bank, sourceTable: d.candidate.sourceTable, id: d.candidate.id };
    if (usedInRewrite.has(memoryRefKey(ref))) continue;
    if (!looksLikeRawTranscript(d.candidate.content, d.candidate.source)) continue;
    usedInRewrite.add(memoryRefKey(ref));
    candidateRefs.push(ref);
    rawGroups.push({
      groupId: `g${groupIdx++}`,
      targetBank: d.candidate.bank,
      entries: [ref],
      fallbackMemoryType: d.verdict === "cross_project_preference" || d.verdict === "prompt_rule" ? "preference" : "fact",
    });
  }

  if (rawGroups.length === 0) return [];
  const fullMap = readFullMemoryMap(agentDir, candidateRefs);

  const groups: RewriteGroup[] = [];
  for (const rg of rawGroups) {
    const records = rg.entries.map((e) => fullMap.get(memoryRefKey(e))).filter((r): r is FullMemoryRecord => Boolean(r));
    if (records.length === 0) continue;
    if (records.some((r) => isDeterministicNoiseMemory(r.content, r.source))) {
      for (const e of rg.entries) {
        const rec = fullMap.get(memoryRefKey(e));
        if (!rec) continue;
        dropNoiseEntries.push({
          ...e,
          reason: "Deterministic resume/chatter noise in cluster",
          preview: compactSnippet(rec.content),
        });
      }
      continue;
    }
    const isRawTranscript = records.some((r) => looksLikeRawTranscript(r.content, r.source));
    if (rg.entries.length === 1 && isRawTranscript && records[0].content.trim().length < 160) {
      continue;
    }
    const firstTyped = records.find((r) => VALID_CURATED_MEMORY_TYPES.has(r.memoryType))?.memoryType;
    groups.push({
      groupId: rg.groupId,
      targetBank: rg.targetBank,
      entries: rg.entries,
      sourceTextForPrompt: records.map((r) => r.content.slice(0, 900)),
      beforeSnippets: records.map((r) => compactSnippet(r.content, 160)),
      fallbackMemoryType: firstTyped ?? rg.fallbackMemoryType,
      isRawTranscript,
    });
  }

  if (groups.length === 0) return [];

  const ops: MemoryCurationOp[] = [];
  const previewItems: DistillCuratePreviewItem[] = [];
  const evidenceIds: string[] = [];

  if (localSynthKey) {
    const rewriteSelector = `local/${localSynthKey}`;
    onChunkProgress?.(0, groups.length);
    let doneGroups = 0;
    const sysPrompt =
      "Distill this memory group into one concise, self-contained factual statement (same language, no [role: user]/[role: assistant] wrappers). If pure chatter/log fragment/transient noise with no reusable insight, reply ONLY: DROP_NOISE";
    for (const group of groups) {
      if (signal.aborted) throw new Error("Cancelled");
      try {
        const userText = group.sourceTextForPrompt.map((s, idx) => `(${idx + 1}) ${s.slice(0, 400)}`).join("\n\n");
        const raw = await chatLocal(
          localSynthKey,
          [
            { role: "system", content: sysPrompt },
            { role: "user", content: userText },
          ],
          {
            maxNewTokens: 160,
            signal: AbortSignal.any([signal, AbortSignal.timeout(OMP_LOCAL_TIMEOUT_MS)]),
          },
        );
        onUsage?.("stage2", rewriteSelector, {
          usage: {
            input_tokens: Math.ceil((sysPrompt.length + userText.length) / 4),
            output_tokens: Math.max(1, Math.ceil(raw.length / 4)),
            cost: 0,
          },
        });
        const trimmed = raw.trim();
        if (/^drop_noise\b/i.test(trimmed)) {
          for (const [idx, e] of group.entries.entries()) {
            dropNoiseEntries.push({
              ...e,
              reason: `OMP local (${localSynthKey}) marked trivial/transient noise`,
              preview: group.beforeSnippets[idx] ?? e.id,
            });
          }
          continue;
        }
        const rewritten = cleanLocalRewrittenOutput(trimmed);
        if (
          rewritten.length >= 12 &&
          !isDeterministicNoiseMemory(rewritten) &&
          !RAW_TRANSCRIPT_WRAPPER_RE.test(rewritten)
        ) {
          for (const e of group.entries) {
            claimedKeys.add(memoryRefKey(e));
            evidenceIds.push(e.id);
          }
          ops.push({
            op: "merge_supersede",
            targetBank: group.targetBank,
            content: rewritten,
            memoryType: group.fallbackMemoryType,
            importance: 0.85,
            sourceEntries: group.entries,
          });
          if (previewItems.length < MAX_PREVIEW_ITEMS) {
            previewItems.push({
              action: "rewrite",
              bank: group.entries[0]?.bank ?? group.targetBank,
              targetBank: group.targetBank,
              memoryType: group.fallbackMemoryType,
              beforeSnippets: group.beforeSnippets.slice(0, 3),
              afterContent: rewritten,
              reason: `Distilled by ${rewriteSelector}`,
            });
          }
        }
      } catch {
        if (signal.aborted) throw new Error("Cancelled");
      } finally {
        doneGroups += 1;
        onChunkProgress?.(doneGroups, groups.length);
      }
    }
  } else if (runtime.synthesizerModel) {
    const rewriteModel = capEffortForBackground(runtime.synthesizerModel, "low");
    const groupById = new Map(groups.map((g) => [g.groupId, g]));
    const chunks: RewriteGroup[][] = [];
    for (let i = 0; i < groups.length; i += REWRITE_BATCH_SIZE) {
      chunks.push(groups.slice(i, i + REWRITE_BATCH_SIZE));
    }
    let doneChunks = 0;
    onChunkProgress?.(0, chunks.length);

    await runWithConcurrency(chunks, REWRITE_CONCURRENCY, signal, async (chunk) => {
      try {
        const res = await gatewayRequest(
          "/v1/chat/completions",
          {
            model: rewriteModel,
            temperature: 0.15,
            max_tokens: 1800,
            messages: [
              {
                role: "system",
                content:
                  "Distill each memory group into a crisp, self-contained knowledge memory without [role: user]/[role: assistant]/[user:end]/[assistant:end] wrappers. If a group is pure chatter/log fragment/transient noise with no reusable insight, set action='drop_noise'. Preserve source language. Return strict JSON array only: [{\"groupId\":\"g1\",\"action\":\"rewrite|drop_noise\",\"memoryType\":\"fact|procedural|preference|decision|instruction\",\"importance\":0.85,\"rewrittenContent\":\"concise knowledge statement\",\"reason\":\"short rationale\"}].",
              },
              {
                role: "user",
                content: JSON.stringify(
                  chunk.map((g) => ({
                    groupId: g.groupId,
                    targetBank: g.targetBank,
                    count: g.entries.length,
                    entries: g.sourceTextForPrompt,
                  })),
                ),
              },
            ],
          },
          AbortSignal.any([signal, AbortSignal.timeout(STAGE2_SYNTH_TIMEOUT_MS)]),
        );

        if (res.status === 200) {
          onUsage?.("stage2", rewriteModel, res.body);
          const parsed = parseJsonPayload<
            Array<{
              groupId?: unknown;
              action?: unknown;
              memoryType?: unknown;
              importance?: unknown;
              rewrittenContent?: unknown;
              reason?: unknown;
            }>
          >(extractChatReplyText(res.body));
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              const group = typeof item.groupId === "string" ? groupById.get(item.groupId.trim()) : undefined;
              if (!group) continue;
              if (group.entries.some((e) => claimedKeys.has(memoryRefKey(e)))) continue;

              if (item.action === "drop_noise") {
                for (const [idx, e] of group.entries.entries()) {
                  dropNoiseEntries.push({
                    ...e,
                    reason: typeof item.reason === "string" && item.reason.trim() ? item.reason.trim().slice(0, 120) : "System-2 marked trivial/transient noise",
                    preview: group.beforeSnippets[idx] ?? e.id,
                  });
                }
                continue;
              }

              const rewritten = typeof item.rewrittenContent === "string" ? item.rewrittenContent.trim() : "";
              if (!rewritten || isDeterministicNoiseMemory(rewritten) || RAW_TRANSCRIPT_WRAPPER_RE.test(rewritten)) {
                continue;
              }
              const rawType = typeof item.memoryType === "string" ? item.memoryType.trim().toLowerCase() : "";
              const memoryType = VALID_CURATED_MEMORY_TYPES.has(rawType) ? rawType : group.fallbackMemoryType;
              const importance =
                typeof item.importance === "number" && Number.isFinite(item.importance)
                  ? Math.max(0.5, Math.min(1, item.importance))
                  : 0.85;
              const reason = typeof item.reason === "string" && item.reason.trim() ? item.reason.trim() : `Synthesized by ${rewriteModel}`;

              for (const e of group.entries) {
                claimedKeys.add(memoryRefKey(e));
                evidenceIds.push(e.id);
              }
              ops.push({
                op: "merge_supersede",
                targetBank: group.targetBank,
                content: rewritten,
                memoryType,
                importance,
                sourceEntries: group.entries,
              });
              if (previewItems.length < MAX_PREVIEW_ITEMS) {
                previewItems.push({
                  action: "rewrite",
                  bank: group.entries[0]?.bank ?? group.targetBank,
                  targetBank: group.targetBank,
                  memoryType,
                  beforeSnippets: group.beforeSnippets.slice(0, 3),
                  afterContent: rewritten,
                  reason,
                });
              }
            }
          }
        }
      } catch {
        if (signal.aborted) throw new Error("Cancelled");
      } finally {
        doneChunks += 1;
        onChunkProgress?.(doneChunks, chunks.length);
      }
    });
  }

  // Deterministic fallback ONLY for clean non-transcript duplicates (never raw transcripts or noise).
  if (ops.length === 0) {
    for (const group of groups) {
      if (group.entries.length < 2 || group.isRawTranscript) continue;
      if (group.entries.some((e) => claimedKeys.has(memoryRefKey(e)))) continue;
      const longestClean = [...group.sourceTextForPrompt]
        .map(cleanNonTranscriptPrefix)
        .filter((txt) => txt.length > 20 && !isDeterministicNoiseMemory(txt) && !RAW_TRANSCRIPT_WRAPPER_RE.test(txt))
        .sort((a, b) => b.length - a.length)[0];
      if (!longestClean) continue;

      for (const e of group.entries) {
        claimedKeys.add(memoryRefKey(e));
        evidenceIds.push(e.id);
      }
      ops.push({
        op: "merge_supersede",
        targetBank: group.targetBank,
        content: longestClean,
        memoryType: group.fallbackMemoryType,
        importance: 0.85,
        sourceEntries: group.entries,
      });
      if (previewItems.length < MAX_PREVIEW_ITEMS) {
        previewItems.push({
          action: "rewrite",
          bank: group.entries[0]?.bank ?? group.targetBank,
          targetBank: group.targetBank,
          memoryType: group.fallbackMemoryType,
          beforeSnippets: group.beforeSnippets.slice(0, 3),
          afterContent: longestClean,
          reason: "Deduplicated exact memory cluster (full text preserved)",
        });
      }
    }
  }

  if (ops.length === 0) return [];
  const totalReplaced = ops.reduce((sum, op) => sum + (op.op === "merge_supersede" ? op.sourceEntries.length : 0), 0);
  return [
    {
      id: `prop-rewrite-${randomUUID().slice(0, 8)}`,
      kind: "curate",
      status: "pending",
      title: `Memory Rewrite & Merge (${totalReplaced} entries -> ${ops.length} distilled facts)`,
      rationale: `Distills verbose transcripts and duplicate memories via ${runtime.synthesizerModel || "clean deduplicator"} and replaces noisy originals.`,
      confidence: 0.88,
      evidenceIds: [...new Set(evidenceIds)],
      payload: { ops, previewItems },
    },
  ];
}

function buildCleanupAndMigrateProposal(
  digest: OmpMemoryDistillDigest,
  decisions: TriageDecision[],
  claimedKeys: Set<string>,
  dropNoiseEntries: Array<MemoryRef & { reason: string; preview: string }>,
  allowedProjectRoots?: Set<string> | string[],
): DistillProposal[] {
  const ops: MemoryCurationOp[] = [];
  const previewItems: DistillCuratePreviewItem[] = [];
  const evidence: string[] = [];

  const pushSupersede = (ref: MemoryRef, reason: string, snippet: string) => {
    if (ops.length >= MAX_CURATE_CLEANUP_OPS) return;
    const key = memoryRefKey(ref);
    if (claimedKeys.has(key)) return;
    claimedKeys.add(key);
    ops.push({
      op: "supersede",
      bank: ref.bank,
      sourceTable: ref.sourceTable,
      id: ref.id,
      reason: reason.slice(0, 120),
    });
    evidence.push(ref.id);
    if (previewItems.length < MAX_PREVIEW_ITEMS) {
      previewItems.push({
        action: "supersede",
        bank: ref.bank,
        beforeSnippets: [snippet],
        reason: reason.slice(0, 120),
      });
    }
  };

  for (const drop of dropNoiseEntries) {
    pushSupersede(drop, drop.reason, drop.preview);
  }

  if (digest.memoryHealth) {
    for (const cluster of digest.memoryHealth.duplicateClusters) {
      const editable = cluster.members.filter(
        (m): m is typeof m & { sourceTable: "working_memory" | "episodic_memory" } =>
          m.sourceTable === "working_memory" || m.sourceTable === "episodic_memory",
      );
      if (editable.some((m) => isDeterministicNoiseMemory(m.preview, m.source))) {
        for (const m of editable) {
          pushSupersede(
            { bank: m.bank, sourceTable: m.sourceTable, id: m.id },
            "Deterministic resume/ack noise cluster",
            compactSnippet(m.preview),
          );
        }
      }
    }
    // Only archive deterministic template noise unconditionally; oversized transcripts go through Stage-1 Jev + Stage-2 rewrite.
    for (const n of digest.memoryHealth.noiseCandidates) {
      if (n.reason !== "interrupted_resume_template") continue;
      pushSupersede(
        { bank: n.bank, sourceTable: n.sourceTable, id: n.id },
        "Interrupted/ack template noise",
        compactSnippet(n.preview),
      );
    }
  }

  for (const decision of decisions) {
    if (ops.length >= MAX_CURATE_CLEANUP_OPS) break;
    const ref: MemoryRef = {
      bank: decision.candidate.bank,
      sourceTable: decision.candidate.sourceTable,
      id: decision.candidate.id,
    };
    if (decision.verdict === "cleanup_noise" || (decision.candidate.bucketHint === "noise" && decision.valueScore <= 2)) {
      pushSupersede(ref, decision.reason, compactSnippet(decision.candidate.content));
      continue;
    }
    if (claimedKeys.has(memoryRefKey(ref))) continue;

    if (
      decision.verdict === "migrate_project_bank" &&
      decision.targetBank &&
      decision.targetBank !== decision.candidate.bank &&
      !isEphemeralTempPath(digest.bankProjectMap[decision.targetBank], allowedProjectRoots)
    ) {
      claimedKeys.add(memoryRefKey(ref));
      ops.push({
        op: "promote",
        fromBank: decision.candidate.bank,
        sourceTable: decision.candidate.sourceTable,
        id: decision.candidate.id,
        toBank: decision.targetBank,
        scope: "project",
      });
      evidence.push(decision.candidate.id);
      if (previewItems.length < MAX_PREVIEW_ITEMS) {
        previewItems.push({
          action: "promote",
          bank: decision.candidate.bank,
          targetBank: decision.targetBank,
          beforeSnippets: [compactSnippet(decision.candidate.content)],
          reason: decision.reason,
        });
      }
    } else if (decision.verdict === "cross_project_preference" && decision.candidate.bank !== "default") {
      claimedKeys.add(memoryRefKey(ref));
      ops.push({
        op: "promote",
        fromBank: decision.candidate.bank,
        sourceTable: decision.candidate.sourceTable,
        id: decision.candidate.id,
        toBank: "default",
        scope: "global",
      });
      evidence.push(decision.candidate.id);
      if (previewItems.length < MAX_PREVIEW_ITEMS) {
        previewItems.push({
          action: "promote",
          bank: decision.candidate.bank,
          targetBank: "default",
          beforeSnippets: [compactSnippet(decision.candidate.content)],
          reason: decision.reason,
        });
      }
    }
  }

  if (ops.length === 0) return [];
  const supersedeCount = ops.filter((o) => o.op === "supersede").length;
  const promoteCount = ops.filter((o) => o.op === "promote").length;
  return [
    {
      id: `prop-curate-${randomUUID().slice(0, 8)}`,
      kind: "curate",
      status: "pending",
      title: `Noise Archive & Bank Migration (${supersedeCount} archived, ${promoteCount} promoted)`,
      rationale: "Reversible Mnemopi noise archival & cross-bank promotion screened by Stage 0 rules and Stage 1 Judge.",
      confidence: 0.86,
      evidenceIds: [...new Set(evidence)],
      payload: { ops, previewItems },
    },
  ];
}

type RawSkillProposalItem = {
  slug?: unknown;
  scope?: unknown;
  projectPath?: unknown;
  title?: unknown;
  rationale?: unknown;
  evidenceIds?: unknown;
  content?: unknown;
};

type RawPromptProposalItem = {
  target?: unknown;
  projectPath?: unknown;
  title?: unknown;
  rationale?: unknown;
  evidenceIds?: unknown;
  afterContent?: unknown;
};

function sanitizeSkillDescForFrontmatter(raw: string): string {
  const clean = raw
    .replace(/[\r\n\x00-\x1f]/g, " ")
    .replace(/[<>`]/g, "")
    .replace(/~{2,}/g, "~")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > 220 ? `${clean.slice(0, 217).trim()}...` : clean;
}

function parseSkillProposalItems(
  rawText: string,
  candidates: TriageDecision[],
  synthesizerLabel: string,
  existingSkillSlugs: Set<string>,
  seenSlugs: Set<string>,
  allowedProjectRoots?: Set<string> | string[],
): DistillProposal[] {
  const parsed = parseJsonPayload<RawSkillProposalItem[]>(rawText);
  if (!Array.isArray(parsed) || parsed.length === 0) return [];
  const valid: DistillProposal[] = [];
  for (const item of parsed.slice(0, 6)) {
    const rawSlug = typeof item.slug === "string" ? slugifyCandidate(item.slug, "") : "";
    const content = typeof item.content === "string" ? item.content.trim() : "";
    if (!rawSlug || !SKILL_SLUG_RE.test(rawSlug) || !content.startsWith("---")) continue;
    const { frontmatter, body } = parseSkillFrontmatter(content);
    const fmName = typeof frontmatter.name === "string" ? frontmatter.name.trim() : "";
    const fmDesc = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
    if (!fmName || !SKILL_SLUG_RE.test(fmName) || !fmDesc || !body.trim()) continue;
    if (/[<>`]|~~~|[\r\n]/.test(fmDesc) || fmDesc.length > 260) continue;
    if (seenSlugs.has(rawSlug) || existingSkillSlugs.has(rawSlug)) continue;
    seenSlugs.add(rawSlug);
    const rawProjPath = typeof item.projectPath === "string" && item.projectPath.trim() ? item.projectPath.trim() : undefined;
    const validProjPath = rawProjPath && !isEphemeralTempPath(rawProjPath, allowedProjectRoots) ? rawProjPath : undefined;
    const scope = item.scope === "project" && validProjPath ? "project" : "global";
    valid.push({
      id: `prop-skill-${randomUUID().slice(0, 8)}`,
      kind: "skill",
      status: "pending",
      title: typeof item.title === "string" && item.title.trim() ? item.title.trim() : `Skill: ${rawSlug}`,
      rationale:
        typeof item.rationale === "string" && item.rationale.trim()
          ? item.rationale.trim()
          : `Synthesized by ${synthesizerLabel}.`,
      confidence: 0.86,
      evidenceIds: Array.isArray(item.evidenceIds) ? item.evidenceIds.map(String) : candidates.map((s) => s.candidate.id),
      payload: {
        scope,
        slug: rawSlug,
        ...(scope === "project" && validProjPath ? { projectPath: validProjPath } : {}),
        content,
      },
    });
  }
  return valid;
}

function parsePromptProposalItems(
  rawText: string,
  candidates: TriageDecision[],
  digest: OmpMemoryDistillDigest,
  synthesizerLabel: string,
  allowedProjectRoots?: Set<string> | string[],
): DistillProposal[] {
  const parsed = parseJsonPayload<RawPromptProposalItem[]>(rawText);
  if (!Array.isArray(parsed) || parsed.length === 0) return [];
  const valid: DistillProposal[] = [];
  const seenTargets = new Set<string>();
  for (const item of parsed.slice(0, 3)) {
    const rawProjPath = typeof item.projectPath === "string" && item.projectPath.trim() ? item.projectPath.trim() : undefined;
    const validProjPath = rawProjPath && !isEphemeralTempPath(rawProjPath, allowedProjectRoots) ? rawProjPath : undefined;
    const target =
      item.target === "global_agents"
        ? "global_agents"
        : item.target === "project_agents" && validProjPath
          ? "project_agents"
          : "global_rules";
    const targetKey = `${target}:${target === "project_agents" ? validProjPath ?? "" : ""}`;
    if (seenTargets.has(targetKey)) continue;
    const afterContent = typeof item.afterContent === "string" ? item.afterContent.trim() : "";
    if (!afterContent) continue;
    const beforeContent =
      target === "global_rules"
        ? (digest.promptBaseline?.globalRules.content ?? "")
        : target === "global_agents"
          ? (digest.promptBaseline?.globalAgents.content ?? "")
          : "";
    if (afterContent === beforeContent.trim()) continue;
    seenTargets.add(targetKey);
    valid.push({
      id: `prop-prompt-${randomUUID().slice(0, 8)}`,
      kind: "prompt",
      status: "pending",
      title: typeof item.title === "string" && item.title.trim() ? item.title.trim() : `Update ${target}`,
      rationale:
        typeof item.rationale === "string" && item.rationale.trim()
          ? item.rationale.trim()
          : `Synthesized by ${synthesizerLabel}.`,
      confidence: 0.84,
      evidenceIds: Array.isArray(item.evidenceIds) ? item.evidenceIds.map(String) : candidates.map((p) => p.candidate.id),
      payload: {
        target,
        ...(target === "project_agents" && validProjPath ? { projectPath: validProjPath } : {}),
        beforeContent,
        afterContent,
      },
    });
  }
  return valid;
}

type RawSkillAuditProposalItem = {
  action?: unknown;
  sourceSkillPaths?: unknown;
  sourceSlugs?: unknown;
  targetSlug?: unknown;
  targetScope?: unknown;
  targetProjectPath?: unknown;
  title?: unknown;
  rationale?: unknown;
  afterContent?: unknown;
  memoryContent?: unknown;
  memoryBank?: unknown;
  memoryType?: unknown;
  memoryScope?: unknown;
};

const VALID_SKILL_AUDIT_ACTIONS = new Set<SkillCurationAction>([
  "merge_skills",
  "demote_to_memory",
  "rewrite_skill",
  "archive_skill",
]);

function collectAuditedSkillTargets(
  auditReport: SkillLibraryAuditReport,
  focus: DistillFocus,
  since: DistillSince,
  ledger: DistillReviewedLedger,
): SkillAuditEntry[] {
  if (focus !== "all" && focus !== "skill_audit") return [];
  const editableNonHealthy = auditReport.entries.filter((e) => e.editable && e.health !== "healthy");
  if (editableNonHealthy.length === 0) return [];
  if (focus === "skill_audit" || since === "all") {
    return editableNonHealthy.slice(0, MAX_SKILL_AUDIT_TARGETS);
  }

  const bySlug = new Map<string, SkillAuditEntry>();
  for (const e of auditReport.entries) {
    if (e.editable && !bySlug.has(e.slug)) bySlug.set(e.slug, e);
  }
  const wanted = new Map<string, SkillAuditEntry>();
  for (const e of editableNonHealthy) {
    if (ledger.skills[e.filePath] !== e.contentHash) {
      wanted.set(e.filePath, e);
    }
  }
  for (const cluster of auditReport.overlapClusters) {
    const members = cluster.slugs
      .map((s) => bySlug.get(s))
      .filter((m): m is SkillAuditEntry => Boolean(m));
    if (members.some((m) => wanted.has(m.filePath))) {
      for (const m of members) wanted.set(m.filePath, m);
    }
  }
  return [...wanted.values()].slice(0, MAX_SKILL_AUDIT_TARGETS);
}

function buildSkillSnapshots(sources: readonly SkillAuditEntry[]): NonNullable<SkillCurationProposalPayload["sourceSnapshots"]> {
  return sources.map((s) => ({
    slug: s.slug,
    filePath: s.filePath,
    score: s.score,
    health: s.health,
    issues: s.issues.map((i) => i.code),
    preview: s.preview,
  }));
}

function resolveDefaultMemoryBank(
  sources: readonly SkillAuditEntry[],
  digest: OmpMemoryDistillDigest,
): string {
  const projPath = sources.find((s) => s.projectPath)?.projectPath;
  if (projPath) {
    for (const [bank, mapped] of Object.entries(digest.bankProjectMap ?? {})) {
      if (mapped && path.resolve(mapped) === path.resolve(projPath)) {
        return bank;
      }
    }
  }
  return "default";
}

function stripSkillFrontmatterAndTitle(entry: SkillAuditEntry): string {
  const raw = entry.fullContent ?? entry.preview;
  const { body } = parseSkillFrontmatter(raw);
  const lines = body.trim().split(/\r?\n/);
  if (lines.length > 0 && /^#\s+/.test(lines[0])) {
    lines.shift();
  }
  return lines.join("\n").trim();
}

function buildNormalizedSkillMarkdown(
  targetSlug: string,
  descriptionRaw: string,
  bodyRaw: string,
): string {
  let desc = sanitizeSkillDescForFrontmatter(descriptionRaw);
  const hasTrigger =
    /\b(?:when|use when|used when|for|how to|steps?|checklist|workflow|guide|diagnos\w*|migrat\w*|manag\w*|prevent\w*|audit\w*|avoid\w*|convert\w*|pattern|pitfall|fix\w*|troubleshoot\w*)\b/i.test(
      desc,
    ) ||
    /(?:当|用于|适用|如何|步骤|清单|指南|排查|迁移|管理|规范|必须|不要|避免|防止|绝不能|避坑|流程|诊断|修复)/.test(
      desc,
    );
  if (!desc) {
    desc = `Use when handling ${targetSlug.replace(/-/g, " ")} workflows and checks.`;
  } else if (!hasTrigger) {
    desc = sanitizeSkillDescForFrontmatter(`Use when working with ${targetSlug.replace(/-/g, " ")}: ${desc}`);
  }

  const cleanBody = bodyRaw.trim();
  const hasHeading = /^#{2,3}\s+\S/m.test(cleanBody);
  const hasSteps = /^\s*(?:\d+[.)]\s+\S|- \[[ xX]\]\s+\S)/m.test(cleanBody);

  const parts = ["---", `name: ${targetSlug}`, `description: ${JSON.stringify(desc)}`, "---", "", `# ${targetSlug}`, ""];
  if (!hasHeading) {
    parts.push("## When to Use", "", `${desc}`, "");
  }
  if (!hasSteps) {
    parts.push("## Steps", "");
    const rawLines = cleanBody
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^#\s+/.test(l));
    let stepIdx = 1;
    for (const line of rawLines) {
      const stripped = line.replace(/^[-*]\s+/, "").replace(/^#{2,3}\s+/, "");
      parts.push(`${stepIdx++}. ${stripped}`);
    }
    if (stepIdx === 1) {
      parts.push(`1. Apply ${targetSlug} guidance carefully.`);
    }
    parts.push("", "## Verification", "", "- Verify the expected outcome before concluding.", "");
  } else {
    parts.push(cleanBody, "");
  }
  return parts.join("\n");
}

function buildFallbackSkillAuditProposals(
  targets: readonly SkillAuditEntry[],
  auditReport: SkillLibraryAuditReport,
  digest: OmpMemoryDistillDigest,
  allowedProjectRoots?: Set<string> | string[],
): DistillProposal[] {
  const byFile = new Map(targets.map((e) => [e.filePath, e]));
  const bySlug = new Map(targets.map((e) => [e.slug, e]));
  const usedPaths = new Set<string>();
  const proposals: DistillProposal[] = [];

  for (const cluster of auditReport.overlapClusters) {
    if (proposals.length >= MAX_SKILL_AUDIT_PROPOSALS) break;
    const members = cluster.slugs
      .map((slug) => bySlug.get(slug))
      .filter((m): m is SkillAuditEntry => Boolean(m && !usedPaths.has(m.filePath)));
    if (members.length < 2) continue;

    members.sort((a, b) => b.score - a.score || b.bodyChars - a.bodyChars);
    const primary = members[0];
    const targetSlug = SKILL_SLUG_RE.test(primary.slug)
      ? primary.slug
      : slugifyCandidate(primary.slug, "consolidated-skill");
    const validProjPath =
      primary.projectPath && !isEphemeralTempPath(primary.projectPath, allowedProjectRoots)
        ? primary.projectPath
        : undefined;
    const targetScope = primary.scope === "project" && validProjPath ? "project" : "global";

    const sectionBlocks = members.map((m, i) => {
      const snippet = stripSkillFrontmatterAndTitle(m) || m.preview;
      return `## Part ${i + 1}: ${m.slug}\n\n${snippet}`;
    });
    const combinedDesc =
      primary.description ||
      members.map((m) => m.description).find(Boolean) ||
      `Use when handling ${targetSlug.replace(/-/g, " ")} workflows (consolidated from ${members.length} overlapping skills).`;
    const mergedBody = [
      "## When to Use",
      "",
      `Use this consolidated workflow covering: ${members.map((m) => m.slug).join(", ")}.`,
      "",
      "## Steps",
      "",
      ...members.map((m, i) => `${i + 1}. Follow ${m.slug} checks and precautions listed below.`),
      "",
      ...sectionBlocks,
      "",
      "## Verification",
      "",
      "- Confirm end-to-end checks pass before finishing.",
    ].join("\n");

    const afterContent = buildNormalizedSkillMarkdown(targetSlug, combinedDesc, mergedBody);
    const check = auditSkillDocument({
      slug: targetSlug,
      content: afterContent,
      filePath: path.join("<pending>", targetSlug, "SKILL.md"),
      baseDir: path.join("<pending>", targetSlug),
      rootKind: targetScope === "project" ? "omp_project" : "omp_user",
      includeFullContent: false,
    });
    if (check.issues.some((i) => i.severity === "error")) continue;

    for (const m of members) usedPaths.add(m.filePath);
    const op: SkillCurationOp = {
      action: "merge_skills",
      sourceSkillPaths: members.map((m) => m.filePath),
      sourceSlugs: members.map((m) => m.slug),
      targetSlug,
      targetScope,
      ...(targetScope === "project" && validProjPath ? { targetProjectPath: validProjPath } : {}),
      afterContent,
      rationale: `Consolidate ${members.length} overlapping skills (${members.map((m) => m.slug).join(", ")}) into "${targetSlug}".`,
    };
    proposals.push({
      id: `prop-skill-curate-${randomUUID().slice(0, 8)}`,
      kind: "skill_curate",
      status: "pending",
      title: `Merge ${members.length} overlapping skills → ${targetSlug}`,
      rationale: op.rationale!,
      confidence: 0.84,
      evidenceIds: members.map((m) => m.slug),
      payload: {
        op,
        sourceSnapshots: buildSkillSnapshots(members),
      },
    });
  }

  for (const entry of targets) {
    if (proposals.length >= MAX_SKILL_AUDIT_PROPOSALS) break;
    if (usedPaths.has(entry.filePath) || !byFile.has(entry.filePath)) continue;
    const issueCodes = new Set(entry.issues.map((i) => i.code));
    usedPaths.add(entry.filePath);

    if (issueCodes.has("too_short_like_memory") && !entry.hasStepStructure) {
      const bodyText = stripSkillFrontmatterAndTitle(entry) || entry.description || entry.preview;
      const memoryContent = `[From skill ${entry.slug}] ${entry.description ? `${entry.description} — ` : ""}${bodyText.replace(/\s+/g, " ").trim()}`;
      const isRule = /(?:never|must|禁止|绝不能|不要|always|必须)/i.test(memoryContent);
      const memoryBank = resolveDefaultMemoryBank([entry], digest);
      const op: SkillCurationOp = {
        action: "demote_to_memory",
        sourceSkillPaths: [entry.filePath],
        sourceSlugs: [entry.slug],
        memoryContent,
        memoryBank,
        memoryType: isRule ? "instruction" : "fact",
        memoryScope: memoryBank === "default" ? "global" : "project",
        rationale: `Skill "${entry.slug}" (${entry.bodyChars} body chars, no multi-step workflow) behaves like a single rule/fact and belongs in Mnemopi memory.`,
      };
      proposals.push({
        id: `prop-skill-curate-${randomUUID().slice(0, 8)}`,
        kind: "skill_curate",
        status: "pending",
        title: `Demote short skill → Memory: ${entry.slug}`,
        rationale: op.rationale!,
        confidence: 0.86,
        evidenceIds: [entry.slug],
        payload: {
          op,
          sourceSnapshots: buildSkillSnapshots([entry]),
        },
      });
      continue;
    }

    const targetSlug = SKILL_SLUG_RE.test(entry.slug) ? entry.slug : slugifyCandidate(entry.slug, "normalized-skill");
    const validProjPath =
      entry.projectPath && !isEphemeralTempPath(entry.projectPath, allowedProjectRoots)
        ? entry.projectPath
        : undefined;
    const targetScope = entry.scope === "project" && validProjPath ? "project" : "global";
    const afterContent = buildNormalizedSkillMarkdown(
      targetSlug,
      entry.description,
      stripSkillFrontmatterAndTitle(entry) || entry.preview,
    );
    const check = auditSkillDocument({
      slug: targetSlug,
      content: afterContent,
      filePath: path.join("<pending>", targetSlug, "SKILL.md"),
      baseDir: path.join("<pending>", targetSlug),
      rootKind: targetScope === "project" ? "omp_project" : "omp_user",
      includeFullContent: false,
    });
    if (check.issues.some((i) => i.severity === "error")) continue;

    const op: SkillCurationOp = {
      action: "rewrite_skill",
      sourceSkillPaths: [entry.filePath],
      sourceSlugs: [entry.slug],
      targetSlug,
      targetScope,
      ...(targetScope === "project" && validProjPath ? { targetProjectPath: validProjPath } : {}),
      afterContent,
      rationale: `Normalize frontmatter & workflow sections for "${entry.slug}" (${entry.issues.map((i) => i.code).join(", ")}).`,
    };
    proposals.push({
      id: `prop-skill-curate-${randomUUID().slice(0, 8)}`,
      kind: "skill_curate",
      status: "pending",
      title: `Normalize SKILL.md: ${entry.slug}`,
      rationale: op.rationale!,
      confidence: 0.84,
      evidenceIds: [entry.slug],
      payload: {
        op,
        sourceSnapshots: buildSkillSnapshots([entry]),
      },
    });
  }

  return proposals;
}

function parseSkillAuditProposalItems(
  rawText: string,
  targets: readonly SkillAuditEntry[],
  digest: OmpMemoryDistillDigest,
  synthesizerLabel: string,
  allowedProjectRoots?: Set<string> | string[],
): DistillProposal[] {
  const parsed = parseJsonPayload<RawSkillAuditProposalItem[]>(rawText);
  if (!Array.isArray(parsed) || parsed.length === 0) return [];

  const byPath = new Map(targets.map((e) => [e.filePath, e]));
  const bySlug = new Map(targets.map((e) => [e.slug, e]));
  const usedPaths = new Set<string>();
  const valid: DistillProposal[] = [];

  for (const item of parsed.slice(0, MAX_SKILL_AUDIT_PROPOSALS)) {
    const rawAction = typeof item.action === "string" ? item.action.trim() : "";
    if (!VALID_SKILL_AUDIT_ACTIONS.has(rawAction as SkillCurationAction)) continue;
    const action = rawAction as SkillCurationAction;

    const resolvedSources: SkillAuditEntry[] = [];
    const seenInOp = new Set<string>();
    const pushSource = (candidate: SkillAuditEntry | undefined) => {
      if (!candidate || !candidate.editable) return;
      if (usedPaths.has(candidate.filePath) || seenInOp.has(candidate.filePath)) return;
      seenInOp.add(candidate.filePath);
      resolvedSources.push(candidate);
    };

    if (Array.isArray(item.sourceSkillPaths)) {
      for (const p of item.sourceSkillPaths) {
        if (typeof p === "string") pushSource(byPath.get(p.trim()));
      }
    }
    if (resolvedSources.length === 0 && Array.isArray(item.sourceSlugs)) {
      for (const s of item.sourceSlugs) {
        if (typeof s === "string") pushSource(bySlug.get(s.trim()));
      }
    }
    if (resolvedSources.length === 0) continue;

    if (action === "merge_skills" && resolvedSources.length < 2) continue;
    if (action === "rewrite_skill" && resolvedSources.length !== 1) continue;

    const rationale =
      typeof item.rationale === "string" && item.rationale.trim()
        ? item.rationale.trim()
        : `Synthesized by ${synthesizerLabel}.`;

    if (action === "merge_skills" || action === "rewrite_skill") {
      const rawTarget = typeof item.targetSlug === "string" ? slugifyCandidate(item.targetSlug, "") : "";
      const targetSlug = SKILL_SLUG_RE.test(rawTarget) ? rawTarget : resolvedSources[0].slug;
      if (!SKILL_SLUG_RE.test(targetSlug)) continue;
      const rawContent = typeof item.afterContent === "string" ? item.afterContent.trim() : "";
      if (!rawContent || !rawContent.startsWith("---")) continue;

      const auditCheck = auditSkillDocument({
        slug: targetSlug,
        content: rawContent,
        filePath: path.join("<pending>", targetSlug, "SKILL.md"),
        baseDir: path.join("<pending>", targetSlug),
        rootKind: resolvedSources[0].rootKind,
        includeFullContent: false,
      });
      if (auditCheck.issues.some((i) => i.severity === "error") || auditCheck.bodyChars === 0) {
        continue;
      }

      const rawProj =
        typeof item.targetProjectPath === "string" && item.targetProjectPath.trim()
          ? item.targetProjectPath.trim()
          : resolvedSources.find((s) => s.projectPath)?.projectPath;
      const validProj = rawProj && !isEphemeralTempPath(rawProj, allowedProjectRoots) ? rawProj : undefined;
      const targetScope =
        (item.targetScope === "project" || resolvedSources.every((s) => s.scope === "project")) && validProj
          ? "project"
          : "global";

      for (const s of resolvedSources) usedPaths.add(s.filePath);
      const op: SkillCurationOp = {
        action,
        sourceSkillPaths: resolvedSources.map((s) => s.filePath),
        sourceSlugs: resolvedSources.map((s) => s.slug),
        targetSlug,
        targetScope,
        ...(targetScope === "project" && validProj ? { targetProjectPath: validProj } : {}),
        afterContent: `${rawContent}\n`,
        rationale,
      };
      const defaultTitle =
        action === "merge_skills"
          ? `Merge ${resolvedSources.length} skills → ${targetSlug}`
          : `Normalize SKILL.md: ${targetSlug}`;
      valid.push({
        id: `prop-skill-curate-${randomUUID().slice(0, 8)}`,
        kind: "skill_curate",
        status: "pending",
        title: typeof item.title === "string" && item.title.trim() ? item.title.trim() : defaultTitle,
        rationale,
        confidence: 0.87,
        evidenceIds: resolvedSources.map((s) => s.slug),
        payload: {
          op,
          sourceSnapshots: buildSkillSnapshots(resolvedSources),
        },
      });
    } else if (action === "demote_to_memory") {
      const memoryContent = typeof item.memoryContent === "string" ? item.memoryContent.trim() : "";
      if (memoryContent.length < 12) continue;
      const memoryBank =
        typeof item.memoryBank === "string" && item.memoryBank.trim()
          ? item.memoryBank.trim()
          : resolveDefaultMemoryBank(resolvedSources, digest);
      const memoryType =
        item.memoryType === "procedural" ||
        item.memoryType === "preference" ||
        item.memoryType === "decision" ||
        item.memoryType === "instruction"
          ? item.memoryType
          : "fact";
      const memoryScope =
        item.memoryScope === "project" || (item.memoryScope !== "global" && memoryBank !== "default")
          ? "project"
          : "global";

      for (const s of resolvedSources) usedPaths.add(s.filePath);
      const op: SkillCurationOp = {
        action,
        sourceSkillPaths: resolvedSources.map((s) => s.filePath),
        sourceSlugs: resolvedSources.map((s) => s.slug),
        memoryContent,
        memoryBank,
        memoryType,
        memoryScope,
        rationale,
      };
      valid.push({
        id: `prop-skill-curate-${randomUUID().slice(0, 8)}`,
        kind: "skill_curate",
        status: "pending",
        title:
          typeof item.title === "string" && item.title.trim()
            ? item.title.trim()
            : `Demote to memory: ${resolvedSources.map((s) => s.slug).join(", ")}`,
        rationale,
        confidence: 0.87,
        evidenceIds: resolvedSources.map((s) => s.slug),
        payload: {
          op,
          sourceSnapshots: buildSkillSnapshots(resolvedSources),
        },
      });
    } else if (action === "archive_skill") {
      for (const s of resolvedSources) usedPaths.add(s.filePath);
      const op: SkillCurationOp = {
        action,
        sourceSkillPaths: resolvedSources.map((s) => s.filePath),
        sourceSlugs: resolvedSources.map((s) => s.slug),
        rationale,
      };
      valid.push({
        id: `prop-skill-curate-${randomUUID().slice(0, 8)}`,
        kind: "skill_curate",
        status: "pending",
        title:
          typeof item.title === "string" && item.title.trim()
            ? item.title.trim()
            : `Archive redundant skill: ${resolvedSources.map((s) => s.slug).join(", ")}`,
        rationale,
        confidence: 0.85,
        evidenceIds: resolvedSources.map((s) => s.slug),
        payload: {
          op,
          sourceSnapshots: buildSkillSnapshots(resolvedSources),
        },
      });
    }
  }

  return valid;
}

async function synthesizeSkillAuditProposals(
  auditReport: SkillLibraryAuditReport,
  targets: readonly SkillAuditEntry[],
  digest: OmpMemoryDistillDigest,
  runtime: DistillRuntimeInfo,
  gatewayRequest: (path: string, body: unknown, signal: AbortSignal) => Promise<AuthGatewayResponse>,
  chatLocal: NonNullable<DistillPipelineDeps["tinyLocalChat"]>,
  signal: AbortSignal,
  allowedProjectRoots?: Set<string> | string[],
  onUsage?: StageUsageRecorder,
): Promise<DistillProposal[]> {
  if (targets.length === 0) return [];
  const localSynthKey = extractBuiltinLocalModelKey(runtime.synthesizerModel);

  if (runtime.synthesizerModel) {
    const sysPrompt = [
      "Audit and consolidate bloated, overlapping, or memory-like SKILL.md files into clean Agent Skills spec.",
      "Rules:",
      "- merge_skills: combine 2+ overlapping/fragmented skills into ONE cohesive spec-compliant SKILL.md.",
      "- demote_to_memory: convert a short single rule/fact/gotcha (too_short_like_memory with no multi-step procedure) into a concise memory item.",
      "- rewrite_skill: fix frontmatter (name matches targetSlug, single-line <=220 char trigger description with no <> or backticks) and structure (## When to Use, numbered ## Steps, ## Verification).",
      "- archive_skill: retire strictly redundant duplicate skills already covered elsewhere.",
      "Every sourceSkillPaths item may appear in AT MOST one proposal.",
      'Return JSON array of {"action":"merge_skills|demote_to_memory|rewrite_skill|archive_skill","sourceSkillPaths":[],"sourceSlugs":[],"targetSlug":"...","targetScope":"global|project","targetProjectPath":null,"title":"...","rationale":"...","afterContent":"---\\nname: ...\\ndescription: ...\\n---\\n...","memoryContent":"...","memoryBank":"default","memoryType":"fact|instruction"}. Return valid JSON only.',
    ].join("\n");

    const maxBody = localSynthKey ? 600 : 2200;
    const healthySummary = auditReport.entries
      .filter((e) => e.health === "healthy")
      .slice(0, 20)
      .map((e) => ({ slug: e.slug, description: e.description }));
    const userPayload = JSON.stringify({
      overlapClusters: auditReport.overlapClusters,
      healthySkills: healthySummary,
      nonHealthyEditableSkills: targets.map((e) => ({
        slug: e.slug,
        filePath: e.filePath,
        scope: e.scope,
        projectPath: e.projectPath ?? null,
        score: e.score,
        issues: e.issues.map((i) => `${i.code}${i.detail ? `(${i.detail})` : ""}`),
        content: (e.fullContent ?? e.preview).slice(0, maxBody),
      })),
    });

    try {
      let rawText = "";
      if (localSynthKey) {
        rawText = await chatLocal(
          localSynthKey,
          [
            { role: "system", content: sysPrompt },
            { role: "user", content: userPayload },
          ],
          {
            maxNewTokens: 800,
            signal: AbortSignal.any([signal, AbortSignal.timeout(OMP_LOCAL_TIMEOUT_MS)]),
          },
        );
        onUsage?.("stage2", runtime.synthesizerModel, {
          usage: {
            input_tokens: Math.ceil((sysPrompt.length + userPayload.length) / 4),
            output_tokens: Math.max(1, Math.ceil(rawText.length / 4)),
            cost: 0,
          },
        });
      } else {
        const res = await gatewayRequest(
          "/v1/chat/completions",
          {
            model: runtime.synthesizerModel,
            temperature: 0.2,
            max_tokens: 3600,
            messages: [
              { role: "system", content: sysPrompt },
              { role: "user", content: userPayload },
            ],
          },
          AbortSignal.any([signal, AbortSignal.timeout(STAGE2_SYNTH_TIMEOUT_MS)]),
        );
        if (res.status === 200) {
          onUsage?.("stage2", runtime.synthesizerModel, res.body);
          rawText = extractChatReplyText(res.body);
        }
      }
      if (rawText) {
        const parsed = parseSkillAuditProposalItems(
          rawText,
          targets,
          digest,
          runtime.synthesizerModel,
          allowedProjectRoots,
        );
        if (parsed.length > 0) return parsed;
      }
    } catch {
      if (signal.aborted) throw new Error("Cancelled");
    }
  }

  return buildFallbackSkillAuditProposals(targets, auditReport, digest, allowedProjectRoots);
}

async function synthesizeStage2Proposals(
  agentDir: string,
  focus: DistillFocus,
  digest: OmpMemoryDistillDigest,
  decisions: TriageDecision[],
  runtime: DistillRuntimeInfo,
  gatewayRequest: (path: string, body: unknown, signal: AbortSignal) => Promise<AuthGatewayResponse>,
  chatLocal: NonNullable<DistillPipelineDeps["tinyLocalChat"]>,
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void,
  allowedProjectRoots?: Set<string> | string[],
  onUsage?: StageUsageRecorder,
  skillAuditContext?: {
    auditReport: SkillLibraryAuditReport | null;
    auditedTargetSkills: SkillAuditEntry[];
  },
): Promise<DistillProposal[]> {
  const proposals: DistillProposal[] = [];
  const wantsSkills = focus === "all" || focus === "skills";
  const wantsSkillAudit = focus === "all" || focus === "skill_audit";
  const wantsPrompts = focus === "all" || focus === "preferences" || focus === "prompt_audit";
  const wantsCurate = focus === "all" || focus === "memory_health" || focus === "preferences";

  const localSynthKey = extractBuiltinLocalModelKey(runtime.synthesizerModel);
  const rankByValue = (a: TriageDecision, b: TriageDecision) =>
    b.valueScore - a.valueScore || b.confidence - a.confidence || b.candidate.recallCount - a.candidate.recallCount;

  const skillSurvivors = wantsSkills
    ? decisions
        .filter((d) => d.verdict === "reusable_skill")
        .sort(rankByValue)
        .slice(0, localSynthKey ? MAX_SKILL_SURVIVORS_LOCAL : MAX_SKILL_SURVIVORS_CLOUD)
    : [];
  const promptSurvivors = wantsPrompts
    ? decisions
        .filter((d) => d.verdict === "cross_project_preference" || d.verdict === "prompt_rule")
        .sort(rankByValue)
        .slice(0, localSynthKey ? MAX_PROMPT_SURVIVORS_LOCAL : MAX_PROMPT_SURVIVORS_CLOUD)
    : [];

  const synthTasks: Array<() => Promise<DistillProposal[]>> = [];
  const existingSkillSlugs = new Set(
    (digest.promptBaseline?.installedSkills ?? []).map((s) => slugifyCandidate(s.name, s.name.toLowerCase())),
  );

  if (skillSurvivors.length > 0 && runtime.synthesizerModel) {
    const skillSysPrompt =
      "Distill reusable skills (multi-step workflows ONLY; never single facts/configs/reminders — those belong in memory) into JSON array [{\"slug\":\"lowercase-dash\",\"scope\":\"global|project\",\"projectPath\":null,\"title\":\"...\",\"rationale\":\"...\",\"evidenceIds\":[],\"content\":\"---\\nname: ...\\ndescription: Single-line trigger description <=220 chars, NO <> or backticks\\n---\\n## When to Use\\n...\\n## Steps\\n1. ...\\n## Verification\\n...\"}]. Return up to 6 genuinely distinct workflows; skip topics already in existingSkills. Return valid JSON only.";

    const buildSkillPayload = (chunk: TriageDecision[], maxContentLen: number) =>
      JSON.stringify({
        existingSkills: (digest.promptBaseline?.installedSkills ?? []).map((s) => s.name),
        signals: chunk.map((d) => ({
          id: d.candidate.id,
          projectPath:
            d.candidate.projectPath && !isEphemeralTempPath(d.candidate.projectPath, allowedProjectRoots)
              ? d.candidate.projectPath
              : null,
          reason: d.reason,
          content: d.candidate.content.slice(0, maxContentLen),
        })),
      });

    if (localSynthKey) {
      synthTasks.push(async () => {
        try {
          const userText = buildSkillPayload(skillSurvivors, 320);
          const raw = await chatLocal(
            localSynthKey,
            [
              { role: "system", content: skillSysPrompt },
              { role: "user", content: userText },
            ],
            {
              maxNewTokens: 700,
              signal: AbortSignal.any([signal, AbortSignal.timeout(OMP_LOCAL_TIMEOUT_MS)]),
            },
          );
          onUsage?.("stage2", runtime.synthesizerModel, {
            usage: {
              input_tokens: Math.ceil((skillSysPrompt.length + userText.length) / 4),
              output_tokens: Math.max(1, Math.ceil(raw.length / 4)),
              cost: 0,
            },
          });
          const seenSlugs = new Set<string>();
          const valid = parseSkillProposalItems(
            raw,
            skillSurvivors,
            runtime.synthesizerModel,
            existingSkillSlugs,
            seenSlugs,
            allowedProjectRoots,
          );
          if (valid.length > 0) return valid.slice(0, MAX_SKILL_PROPOSALS);
        } catch {
          if (signal.aborted) throw new Error("Cancelled");
        }
        return buildFallbackSkillProposal(skillSurvivors, allowedProjectRoots);
      });
    } else {
      const skillChunks: TriageDecision[][] = [];
      for (let i = 0; i < skillSurvivors.length; i += 18) {
        skillChunks.push(skillSurvivors.slice(i, i + 18));
      }
      synthTasks.push(async () => {
        const seenSlugs = new Set<string>();
        const combined: DistillProposal[] = [];
        try {
          const batchResults = await Promise.all(
            skillChunks.map(async (chunk) => {
              const res = await gatewayRequest(
                "/v1/chat/completions",
                {
                  model: runtime.synthesizerModel,
                  temperature: 0.2,
                  max_tokens: 3200,
                  messages: [
                    { role: "system", content: skillSysPrompt },
                    { role: "user", content: buildSkillPayload(chunk, 700) },
                  ],
                },
                AbortSignal.any([signal, AbortSignal.timeout(STAGE2_SYNTH_TIMEOUT_MS)]),
              );
              if (res.status !== 200) return [];
              onUsage?.("stage2", runtime.synthesizerModel, res.body);
              return parseSkillProposalItems(
                extractChatReplyText(res.body),
                chunk,
                runtime.synthesizerModel,
                existingSkillSlugs,
                seenSlugs,
                allowedProjectRoots,
              );
            }),
          );
          for (const items of batchResults) combined.push(...items);
          if (combined.length > 0) return combined.slice(0, MAX_SKILL_PROPOSALS);
        } catch {
          if (signal.aborted) throw new Error("Cancelled");
        }
        return buildFallbackSkillProposal(skillSurvivors, allowedProjectRoots);
      });
    }
  } else if (skillSurvivors.length > 0) {
    synthTasks.push(async () => buildFallbackSkillProposal(skillSurvivors, allowedProjectRoots));
  }

  if (promptSurvivors.length > 0 && digest.promptBaseline && runtime.synthesizerModel) {
    const promptSysPrompt =
      "Draft concise prompt improvements as JSON array [{\"target\":\"global_rules|global_agents|project_agents\",\"projectPath\":null,\"title\":\"...\",\"rationale\":\"...\",\"evidenceIds\":[],\"afterContent\":\"full updated markdown\"}]. Keep rules crisp and non-duplicative. Return JSON only.";
    const buildPromptPayload = (maxContentLen: number) =>
      JSON.stringify({
        globalRules: digest.promptBaseline?.globalRules.content ?? "",
        globalAgents: digest.promptBaseline?.globalAgents.content ?? "",
        signals: promptSurvivors.map((d) => ({
          id: d.candidate.id,
          verdict: d.verdict,
          projectPath:
            d.candidate.projectPath && !isEphemeralTempPath(d.candidate.projectPath, allowedProjectRoots)
              ? d.candidate.projectPath
              : null,
          content: d.candidate.content.slice(0, maxContentLen),
        })),
      });

    synthTasks.push(async () => {
      try {
        if (localSynthKey) {
          const userText = buildPromptPayload(320);
          const raw = await chatLocal(
            localSynthKey,
            [
              { role: "system", content: promptSysPrompt },
              { role: "user", content: userText },
            ],
            {
              maxNewTokens: 700,
              signal: AbortSignal.any([signal, AbortSignal.timeout(OMP_LOCAL_TIMEOUT_MS)]),
            },
          );
          onUsage?.("stage2", runtime.synthesizerModel, {
            usage: {
              input_tokens: Math.ceil((promptSysPrompt.length + userText.length) / 4),
              output_tokens: Math.max(1, Math.ceil(raw.length / 4)),
              cost: 0,
            },
          });
          const valid = parsePromptProposalItems(raw, promptSurvivors, digest, runtime.synthesizerModel, allowedProjectRoots);
          if (valid.length > 0) return valid;
        } else {
          const res = await gatewayRequest(
            "/v1/chat/completions",
            {
              model: runtime.synthesizerModel,
              temperature: 0.15,
              max_tokens: 2800,
              messages: [
                { role: "system", content: promptSysPrompt },
                { role: "user", content: buildPromptPayload(500) },
              ],
            },
            AbortSignal.any([signal, AbortSignal.timeout(STAGE2_SYNTH_TIMEOUT_MS)]),
          );
          if (res.status === 200) {
            onUsage?.("stage2", runtime.synthesizerModel, res.body);
            const valid = parsePromptProposalItems(
              extractChatReplyText(res.body),
              promptSurvivors,
              digest,
              runtime.synthesizerModel,
              allowedProjectRoots,
            );
            if (valid.length > 0) return valid;
          }
        }
      } catch {
        if (signal.aborted) throw new Error("Cancelled");
      }
      return buildFallbackPromptProposal(decisions, digest);
    });
  } else if (promptSurvivors.length > 0) {
    synthTasks.push(async () => buildFallbackPromptProposal(decisions, digest));
  }

  if (
    wantsSkillAudit &&
    skillAuditContext?.auditReport &&
    skillAuditContext.auditedTargetSkills.length > 0
  ) {
    const auditReport = skillAuditContext.auditReport;
    const auditedTargets = skillAuditContext.auditedTargetSkills;
    synthTasks.push(() =>
      synthesizeSkillAuditProposals(
        auditReport,
        auditedTargets,
        digest,
        runtime,
        gatewayRequest,
        chatLocal,
        signal,
        allowedProjectRoots,
        onUsage,
      ),
    );
  }

  const claimedKeys = new Set<string>();
  const dropNoiseEntries: Array<MemoryRef & { reason: string; preview: string }> = [];

  const nonRewriteTotal = synthTasks.length + (wantsCurate ? 1 : 0);
  let nonRewriteDone = 0;
  let rewriteChunksDone = 0;
  let rewriteChunksTotal = 0;
  const emitProgress = () => {
    onProgress(nonRewriteDone + rewriteChunksDone, Math.max(1, nonRewriteTotal + rewriteChunksTotal));
  };
  emitProgress();

  const parallelNonCuratePromise = Promise.all(
    synthTasks.map(async (run) => {
      const res = await run();
      nonRewriteDone += 1;
      emitProgress();
      return res;
    }),
  );

  if (wantsCurate) {
    const rewriteProps = await synthesizeMemoryRewriteProposal(
      agentDir,
      digest,
      decisions,
      runtime,
      gatewayRequest,
      chatLocal,
      signal,
      claimedKeys,
      dropNoiseEntries,
      (done, total) => {
        rewriteChunksDone = done;
        rewriteChunksTotal = total;
        emitProgress();
      },
      onUsage,
    );
    proposals.push(...rewriteProps);
    emitProgress();

    const cleanupProps = buildCleanupAndMigrateProposal(
      digest,
      decisions,
      claimedKeys,
      dropNoiseEntries,
      allowedProjectRoots,
    );
    proposals.push(...cleanupProps);
    nonRewriteDone += 1;
    emitProgress();
  }

  const taskOutputs = await parallelNonCuratePromise;
  for (const out of taskOutputs) proposals.push(...out);

  const dismissedSet = new Set(
    digest.checkpoint?.dismissedFingerprints ?? readDistillCheckpoint(agentDir).dismissedFingerprints,
  );
  return proposals.filter(
    (p) => !dismissedSet.has(fingerprintContent(`${p.kind}:${p.title}:${p.rationale}`)),
  );
}

function preScreenForOmpLocal(candidates: TriageCandidate[]): {
  preScreened: TriageDecision[];
  ambiguous: TriageCandidate[];
} {
  const preScreened: TriageDecision[] = [];
  const ambiguous: TriageCandidate[] = [];
  const highSignalCueRe = /```|npm |bun |cargo |docker |systemctl |steps?:|workflow|always |never |prefer |规则|偏好|回复|禁止|must |avoid /i;
  const typedHighSignal = new Set(["preference", "instruction", "procedural", "decision"]);

  for (const c of candidates) {
    if (
      c.bucketHint !== "noise" &&
      c.bucketHint !== "stale" &&
      c.bucketHint !== "fragment" &&
      !looksLikeRawTranscript(c.content, c.source) &&
      !typedHighSignal.has(c.memoryType) &&
      c.importance < 0.85 &&
      c.recallCount < 2 &&
      !highSignalCueRe.test(c.content)
    ) {
      preScreened.push({
        candidate: c,
        verdict: "keep_as_is",
        confidence: 0.82,
        valueScore: 3,
        reason: "OMP local fast pre-screen: routine project context kept",
      });
    } else {
      ambiguous.push(c);
    }
  }
  return { preScreened, ambiguous };
}

function executeCurateProposalOps(
  proposal: DistillProposal,
  job: DistillJob,
  agentDir: string,
  summary: DistillApplySummary,
  batchIds: string[],
): boolean {
  if (proposal.kind !== "curate" || proposal.status !== "pending") return false;
  const payload = proposal.payload as { ops: MemoryCurationOp[]; appliedBatchId?: string };
  if (Array.isArray(payload.ops) && payload.ops.length > 0) {
    const chunkSize = Math.max(1, MAX_CURATION_BATCH_OPS);
    for (let i = 0; i < payload.ops.length; i += chunkSize) {
      const res = curateOmpMemories({ operations: payload.ops.slice(i, i + chunkSize) }, agentDir);
      payload.appliedBatchId = res.batchId;
      batchIds.push(res.batchId);
      if (!job.appliedBatchIds.includes(res.batchId)) job.appliedBatchIds.push(res.batchId);
      summary.mergedCount += res.summary.mergedCount;
      summary.promotedCount += res.summary.promotedCount;
      summary.supersededCount += res.summary.supersededCount;
      summary.reclassifiedCount += res.summary.reclassifiedCount;
    }
  }
  proposal.status = "applied";
  return true;
}

async function executeDistillJob(
  job: DistillJob,
  deps: DistillPipelineDeps,
  signal: AbortSignal,
  options: { resetReviewed?: boolean; autoApplyCurate?: boolean } = {},
): Promise<void> {
  const agentDir = deps.agentDir ?? getAgentDir();
  const gateway = deps.gatewayRequest ?? authGatewayRequest;
  const loadLocal = deps.tinyLocalLoad ?? tinyLocalLoad;
  const chatLocal = deps.tinyLocalChat ?? tinyLocalChat;
  const jobs = loadJobsFromDisk(agentDir);
  const save = () => persistJobsToDisk(agentDir, jobs);
  const totalStart = Date.now();
  const modelsConfig = deps.readModelsConfig ? deps.readModelsConfig() : readModelsConfigFile().config;
  const dbRates = loadModelsDbRates(agentDir);
  const recordUsage: StageUsageRecorder = (stage, modelSelector, body) => {
    const usage = (job.usage ??= createEmptyJobUsage());
    const rates = lookupDistillModelRates(modelSelector, modelsConfig, dbRates);
    const extracted = extractCallUsage(body, rates);
    const target = usage[stage];
    target.calls += 1;
    target.inputTokens += extracted.inputTokens;
    target.outputTokens += extracted.outputTokens;
    target.cacheReadTokens += extracted.cacheReadTokens;
    target.cacheWriteTokens += extracted.cacheWriteTokens;
    target.costUsd += extracted.costUsd;
    usage.totalCalls = usage.stage1.calls + usage.stage2.calls;
    usage.totalInputTokens = usage.stage1.inputTokens + usage.stage2.inputTokens;
    usage.totalOutputTokens = usage.stage1.outputTokens + usage.stage2.outputTokens;
    usage.totalCacheReadTokens = usage.stage1.cacheReadTokens + usage.stage2.cacheReadTokens;
    usage.totalCacheWriteTokens = usage.stage1.cacheWriteTokens + usage.stage2.cacheWriteTokens;
    usage.totalCostUsd = usage.stage1.costUsd + usage.stage2.costUsd;
    usage.costKnown = usage.costKnown || extracted.costKnown;
  };

  try {
    // Stage 0: Full-scope local scan filtered against reviewed-entry ledger in incremental mode
    const s0Start = Date.now();
    if (options.resetReviewed) {
      resetReviewedLedger(agentDir);
    }
    const ledger = readReviewedLedger(agentDir);
    const digest = await collectMemoryDistillationDigest({
      agentDir,
      focus: job.focus,
      since: "all",
      limit: MAX_SCAN_CANDIDATES,
    });
    const knownProjectPaths = [
      ...new Set([
        ...loadRegisteredProjectPaths(agentDir),
        ...Object.values(digest.bankProjectMap).filter((p): p is string => Boolean(p)),
      ]),
    ];
    const wantsSkillAudit = job.focus === "all" || job.focus === "skill_audit";
    const skillAuditReport = wantsSkillAudit
      ? await auditSkillLibrary({
          agentDir,
          projectPaths: knownProjectPaths,
          allowedProjectRoots: deps.allowedProjectRoots,
        })
      : null;
    const auditedTargetSkills = skillAuditReport
      ? collectAuditedSkillTargets(skillAuditReport, job.focus, job.since, ledger)
      : [];

    let candidates =
      job.focus === "skill_audit" ? [] : buildTriageCandidates(digest, job.focus, MAX_SCAN_CANDIDATES);
    if (job.focus !== "skill_audit" && job.since === "incremental") {
      candidates = filterUnreviewedCandidates(candidates, ledger);
      if (digest.memoryHealth) {
        digest.memoryHealth.duplicateClusters = filterUnreviewedDuplicateClusters(
          digest.memoryHealth.duplicateClusters,
          ledger,
        );
      }
    }

    const preClassified: TriageDecision[] = [];
    let semanticPool: TriageCandidate[] = [];
    for (const c of candidates) {
      if (isDeterministicNoiseMemory(c.content, c.source)) {
        preClassified.push({
          candidate: c,
          verdict: "cleanup_noise",
          confidence: 0.98,
          valueScore: 1,
          reason: "Deterministic resume/ack noise filter",
        });
      } else {
        semanticPool.push(c);
      }
    }

    if (job.runtime.judgeMode === "omp-local-tiny") {
      const screened = preScreenForOmpLocal(semanticPool);
      preClassified.push(...screened.preScreened);
      semanticPool = screened.ambiguous;
    }

    const semanticCap =
      job.runtime.judgeMode === "omp-local-tiny"
        ? MAX_TRIAGE_OMP_LOCAL
        : job.runtime.judgeMode === "fast-llm-batch"
          ? MAX_TRIAGE_BATCH
          : MAX_TRIAGE_JEV;
    const semanticCandidates = semanticPool.slice(0, semanticCap);
    const activeCandidates = [...preClassified.map((d) => d.candidate), ...semanticCandidates];

    job.timings.stage0Ms = Date.now() - s0Start;
    job.stats.scannedBanks = Object.keys(digest.bankProjectMap).length;
    job.stats.scannedSignals = activeCandidates.length;
    job.stage = "stage1_judge";
    job.progress.stage1Total = activeCandidates.length;
    job.progress.stage1Done = preClassified.length;
    save();

    if (signal.aborted) throw new Error("Cancelled");

    const hasClusterWork =
      job.focus !== "skill_audit" && (digest.memoryHealth?.duplicateClusters?.length ?? 0) > 0;
    const hasSkillAuditWork = auditedTargetSkills.length > 0;
    const localJudgeKey = extractBuiltinLocalModelKey(job.runtime.judgeModel);
    const localSynthKey = extractBuiltinLocalModelKey(job.runtime.synthesizerModel);
    const needsLocalModel =
      (job.runtime.judgeMode === "omp-local-tiny" && semanticCandidates.length > 0) ||
      Boolean(localSynthKey && (activeCandidates.length > 0 || hasClusterWork || hasSkillAuditWork));

    if (needsLocalModel) {
      const targetKey = localJudgeKey ?? localSynthKey ?? job.runtime.localModelKey;
      const spec = job.runtime.builtinLocalModels.find((m) => m.key === targetKey);
      const label = spec?.label ?? targetKey;
      let lastNoteAt = 0;
      job.progress.statusNote = spec?.cached ? `Loading ${label}...` : `Downloading/loading ${label}...`;
      save();
      await loadLocal(targetKey, signal, (ev) => {
        const now = Date.now();
        if (now - lastNoteAt < 800 && ev.status !== "ready") return;
        lastNoteAt = now;
        const pct =
          typeof ev.progress === "number" && Number.isFinite(ev.progress)
            ? ` (${Math.max(0, Math.min(100, Math.round(ev.progress)))}%)`
            : "";
        job.progress.statusNote = `${label}: ${ev.status}${pct}`;
        save();
      });
      delete job.progress.statusNote;
      save();
    }

    if (signal.aborted) throw new Error("Cancelled");

    // Stage 1: Pluggable Judge Triage
    const s1Start = Date.now();
    let stage1Result: { decisions: TriageDecision[]; fallbackCount: number };
    const reportEvery = job.runtime.judgeMode === "omp-local-tiny" ? 5 : 25;
    const reportStage1 = (done: number) => {
      job.progress.stage1Done = preClassified.length + done;
      if (done === semanticCandidates.length || done % reportEvery === 0) {
        save();
      }
    };
    if (semanticCandidates.length === 0) {
      stage1Result = { decisions: [], fallbackCount: 0 };
    } else if (job.runtime.judgeMode === "jev-systemone") {
      stage1Result = await triageWithSystemOne(semanticCandidates, digest, job.runtime.judgeModel, gateway, signal, reportStage1, recordUsage);
    } else if (job.runtime.judgeMode === "fast-llm-batch") {
      stage1Result = await triageWithFastLlmBatch(semanticCandidates, digest, job.runtime.judgeModel, gateway, signal, reportStage1, recordUsage);
    } else if (job.runtime.judgeMode === "omp-local-tiny") {
      const tinyKey = localJudgeKey ?? job.runtime.localModelKey;
      stage1Result = await triageWithOmpLocalTiny(semanticCandidates, digest, tinyKey, chatLocal, signal, reportStage1, recordUsage);
    } else {
      stage1Result = {
        decisions: semanticCandidates.map((c) => classifyLocally(c, digest)),
        fallbackCount: 0,
      };
      job.progress.stage1Done = activeCandidates.length;
    }

    const allDecisions = [...preClassified, ...stage1Result.decisions];
    job.timings.stage1Ms = Date.now() - s1Start;
    job.stats.stage1FallbackCount = stage1Result.fallbackCount;
    const survivors = allDecisions.filter((d) => d.verdict !== "keep_as_is");
    job.stats.survivorCount = survivors.length;
    job.stage = "stage2_synthesize";
    save();

    if (signal.aborted) throw new Error("Cancelled");

    // Stage 2: Tool-free synthesis + parallel System-2 / local memory rewrite
    const s2Start = Date.now();
    const proposals =
      activeCandidates.length === 0 && !hasClusterWork && !hasSkillAuditWork
        ? []
        : await synthesizeStage2Proposals(
            agentDir,
            job.focus,
            digest,
            allDecisions,
            job.runtime,
            gateway,
            chatLocal,
            signal,
            (done, total) => {
              job.progress.stage2Done = done;
              job.progress.stage2Total = total;
              save();
            },
            deps.allowedProjectRoots,
            recordUsage,
            { auditReport: skillAuditReport, auditedTargetSkills },
          );
    job.timings.stage2Ms = Date.now() - s2Start;
    if (options.autoApplyCurate) {
      const autoSummary: DistillApplySummary = {
        skillsWritten: 0,
        promptsUpdated: 0,
        mergedCount: 0,
        promotedCount: 0,
        supersededCount: 0,
        reclassifiedCount: 0,
      };
      const autoBatchIds: string[] = [];
      let didAutoApply = false;
      for (const proposal of proposals) {
        if (executeCurateProposalOps(proposal, job, agentDir, autoSummary, autoBatchIds)) {
          didAutoApply = true;
        }
      }
      if (didAutoApply) {
        job.autoAppliedSummary = autoSummary;
        recordDistillCheckpoint({ batchId: autoBatchIds[0] ?? job.id }, agentDir);
      }
    }

    job.timings.totalMs = Date.now() - totalStart;
    job.proposals = proposals;
    job.stats.proposalCount = proposals.length;
    job.stage = "done";
    job.status = "completed";
    job.finishedAt = new Date().toISOString();
    delete job.progress.statusNote;
    save();

    // Record reviewed progress in ledger (pending items stay staged until applied/dismissed).
    const nextLedger = readReviewedLedger(agentDir);
    const pendingProposalIds = new Set<string>();
    const pendingSkillPaths = new Set<string>();
    let hasPendingProposals = false;
    for (const p of proposals) {
      if (p.status !== "pending") continue;
      hasPendingProposals = true;
      for (const id of collectProposalTouchedIds(p)) pendingProposalIds.add(id);
      for (const sp of collectProposalTouchedSkillPaths(p)) pendingSkillPaths.add(sp);
    }
    const stagedPending: Record<string, string> = {};
    for (const c of activeCandidates) {
      const key = candidateLedgerKey(c);
      const fp = candidateFingerprint(c);
      if (!hasPendingProposals || !pendingProposalIds.has(c.id)) {
        nextLedger.entries[key] = fp;
      } else {
        stagedPending[key] = fp;
      }
    }
    if (Object.keys(stagedPending).length > 0) {
      nextLedger.pendingByJob[job.id] = stagedPending;
    }

    const clusters = job.focus === "skill_audit" ? [] : (digest.memoryHealth?.duplicateClusters ?? []);
    if (clusters.length > 0) {
      const stagedClusters: Record<string, string> = {};
      for (const cluster of clusters) {
        const sig = editableClusterSignature(cluster);
        if (!sig) continue;
        const anyInPending = cluster.members.some((m) => pendingProposalIds.has(m.id));
        if (!hasPendingProposals || !anyInPending) {
          nextLedger.clusters[cluster.fingerprint] = sig;
        } else {
          stagedClusters[cluster.fingerprint] = sig;
        }
      }
      if (Object.keys(stagedClusters).length > 0) {
        nextLedger.pendingClustersByJob[job.id] = stagedClusters;
      }
    }

    if (auditedTargetSkills.length > 0) {
      const stagedSkills: Record<string, string> = {};
      for (const entry of auditedTargetSkills) {
        if (!hasPendingProposals || !pendingSkillPaths.has(entry.filePath)) {
          nextLedger.skills[entry.filePath] = entry.contentHash;
        } else {
          stagedSkills[entry.filePath] = entry.contentHash;
        }
      }
      if (Object.keys(stagedSkills).length > 0) {
        nextLedger.pendingSkillsByJob[job.id] = stagedSkills;
      }
    }

    if (!hasPendingProposals) {
      nextLedger.lastCompletedAt = job.finishedAt;
    }
    writeReviewedLedger(agentDir, nextLedger);
  } catch (error) {
    delete job.progress.statusNote;
    job.timings.totalMs = Date.now() - totalStart;
    job.stage = "done";
    job.finishedAt = new Date().toISOString();
    if (signal.aborted) {
      job.status = "cancelled";
      job.error = "Cancelled by user.";
    } else {
      job.status = "failed";
      job.error = error instanceof Error ? error.message : String(error);
    }
    save();
  } finally {
    getPipelineState().runningControllers.delete(job.id);
  }
}

export async function computeDistillQueueSummary(
  deps: Pick<DistillPipelineDeps, "agentDir" | "allowedProjectRoots"> = {},
): Promise<DistillQueueSummary> {
  const agentDir = deps.agentDir ?? getAgentDir();
  const ledger = readReviewedLedger(agentDir);
  const jobs = loadJobsFromDisk(agentDir);
  const digest = await collectMemoryDistillationDigest({
    agentDir,
    focus: "all",
    since: "all",
    limit: MAX_SCAN_CANDIDATES,
    includeBaseline: false,
  });

  const knownProjectPaths = [
    ...new Set([
      ...loadRegisteredProjectPaths(agentDir),
      ...Object.values(digest.bankProjectMap).filter((p): p is string => Boolean(p)),
    ]),
  ];
  const skillAudit = await auditSkillLibrary({
    agentDir,
    projectPaths: knownProjectPaths,
    allowedProjectRoots: deps.allowedProjectRoots,
    includeFullContent: false,
  });
  const installedSkillCount = skillAudit.totalSkills;
  const skillIssueCount = skillAudit.entries.filter((e) => e.health !== "healthy").length;
  const skillOverlapClusterCount = skillAudit.overlapClusterCount;
  const pendingSkillAuditCount = skillAudit.entries.filter(
    (e) => e.editable && e.health !== "healthy" && ledger.skills[e.filePath] !== e.contentHash,
  ).length;

  const allRaw = buildTriageCandidates(digest, "all", MAX_SCAN_CANDIDATES);
  const skillsRaw = buildTriageCandidates(digest, "skills", MAX_SCAN_CANDIDATES);
  const prefsRaw = buildTriageCandidates(digest, "preferences", MAX_SCAN_CANDIDATES);
  const curateRaw = buildTriageCandidates(digest, "memory_health", MAX_SCAN_CANDIDATES);

  const unreviewedAll = filterUnreviewedCandidates(allRaw, ledger);
  const unreviewedSkillsAndPrefs = filterUnreviewedCandidates([...skillsRaw, ...prefsRaw], ledger);
  const unreviewedCurate = filterUnreviewedCandidates(curateRaw, ledger);

  const allKeySet = new Set(allRaw.map(candidateLedgerKey));
  const curateKeySet = new Set(curateRaw.map(candidateLedgerKey));
  const unreviewedClusters = filterUnreviewedDuplicateClusters(digest.memoryHealth?.duplicateClusters ?? [], ledger);
  const extraClustersAll = unreviewedClusters.filter(
    (cluster) =>
      !cluster.members.some(
        (m) =>
          (m.sourceTable === "working_memory" || m.sourceTable === "episodic_memory") &&
          allKeySet.has(candidateLedgerKey({ bank: m.bank, sourceTable: m.sourceTable, id: m.id })),
      ),
  );
  const extraClustersCurate = unreviewedClusters.filter(
    (cluster) =>
      !cluster.members.some(
        (m) =>
          (m.sourceTable === "working_memory" || m.sourceTable === "episodic_memory") &&
          curateKeySet.has(candidateLedgerKey({ bank: m.bank, sourceTable: m.sourceTable, id: m.id })),
      ),
  );

  const totalActiveCount =
    (digest.memoryHealth?.summary.activeWorkingCount ?? 0) +
    (digest.memoryHealth?.summary.activeEpisodicCount ?? 0);
  const reviewedCount = allRaw.length - unreviewedAll.length;
  const pendingAllCount = unreviewedAll.length + extraClustersAll.length + pendingSkillAuditCount;
  const pendingSkillsCount = new Set(unreviewedSkillsAndPrefs.map(candidateLedgerKey)).size;
  const pendingCurateCount = unreviewedCurate.length + extraClustersCurate.length;

  const displayed = jobs.find((j) => j.status === "running") ?? jobs[0] ?? null;
  const pendingProposalCount =
    displayed && displayed.status === "completed"
      ? displayed.proposals.filter((p) => p.status === "pending").length
      : 0;

  return {
    totalActiveCount,
    reviewedCount,
    pendingAllCount,
    pendingSkillsCount,
    pendingCurateCount,
    pendingProposalCount,
    installedSkillCount,
    skillIssueCount,
    skillOverlapClusterCount,
    pendingSkillAuditCount,
    upToDate: (totalActiveCount > 0 || installedSkillCount > 0) && pendingAllCount === 0 && pendingProposalCount === 0,
    lastCompletedAt: ledger.lastCompletedAt ?? jobs.find((j) => j.status === "completed")?.finishedAt ?? null,
  };
}

export async function getDistillState(deps: DistillPipelineDeps = {}): Promise<{
  activeJob: DistillJob | null;
  recentJobs: DistillJob[];
  runtime: DistillRuntimeInfo;
  queue: DistillQueueSummary;
}> {
  const agentDir = deps.agentDir ?? getAgentDir();
  const jobs = loadJobsFromDisk(agentDir);
  const [runtime, queue] = await Promise.all([
    resolveDistillRuntime(deps),
    computeDistillQueueSummary({ agentDir, allowedProjectRoots: deps.allowedProjectRoots }),
  ]);
  const activeJob = jobs.find((j) => j.status === "running") ?? null;
  return {
    activeJob,
    recentJobs: jobs,
    runtime,
    queue,
  };
}

export async function startDistillJob(
  options: { focus?: DistillFocus; since?: DistillSince; resetReviewed?: boolean; autoApplyCurate?: boolean; awaitCompletion?: boolean } = {},
  deps: DistillPipelineDeps = {},
): Promise<{ job: DistillJob; runtime: DistillRuntimeInfo; queue: DistillQueueSummary; promise: Promise<void> }> {
  const agentDir = deps.agentDir ?? getAgentDir();
  const jobs = loadJobsFromDisk(agentDir);
  const existingRunning = jobs.find((j) => j.status === "running");
  const runtime = await resolveDistillRuntime(deps);
  if (existingRunning) {
    const queue = await computeDistillQueueSummary({ agentDir, allowedProjectRoots: deps.allowedProjectRoots });
    return { job: existingRunning, runtime, queue, promise: Promise.resolve() };
  }

  if (options.resetReviewed) {
    resetReviewedLedger(agentDir);
  }

  const job: DistillJob = {
    id: `distill-${randomUUID().slice(0, 8)}`,
    focus: options.focus ?? "all",
    since: options.since ?? "incremental",
    status: "running",
    stage: "stage0_scan",
    progress: { stage1Done: 0, stage1Total: 0, stage2Done: 0, stage2Total: 0 },
    startedAt: new Date().toISOString(),
    timings: {},
    runtime,
    usage: createEmptyJobUsage(),
    stats: { scannedBanks: 0, scannedSignals: 0, survivorCount: 0, stage1FallbackCount: 0, proposalCount: 0 },
    proposals: [],
    appliedBatchIds: [],
  };

  jobs.unshift(job);
  persistJobsToDisk(agentDir, jobs);

  const controller = new AbortController();
  getPipelineState().runningControllers.set(job.id, controller);
  const promise = executeDistillJob(job, deps, controller.signal, {
    resetReviewed: options.resetReviewed,
    autoApplyCurate: options.autoApplyCurate === true,
  });
  if (options.awaitCompletion) await promise;

  const queue = await computeDistillQueueSummary({ agentDir, allowedProjectRoots: deps.allowedProjectRoots });
  return { job, runtime, queue, promise };
}

export function cancelDistillJob(jobId: string, deps: Pick<DistillPipelineDeps, "agentDir"> = {}): DistillJob {
  const agentDir = deps.agentDir ?? getAgentDir();
  const jobs = loadJobsFromDisk(agentDir);
  const job = jobs.find((j) => j.id === jobId);
  if (!job) throw makeError(`Distill job not found: ${jobId}`, 404);
  const controller = getPipelineState().runningControllers.get(jobId);
  if (controller) controller.abort();
  if (job.status === "running") {
    job.status = "cancelled";
    job.stage = "done";
    job.finishedAt = new Date().toISOString();
    job.error = "Cancelled by user.";
    persistJobsToDisk(agentDir, jobs);
  }
  return job;
}

export async function applyDistillProposals(
  jobId: string,
  proposalIds: string[],
  deps: Pick<DistillPipelineDeps, "agentDir" | "allowedProjectRoots"> = {},
): Promise<{ job: DistillJob; appliedCount: number; batchIds: string[]; summary: DistillApplySummary; queue: DistillQueueSummary }> {
  const agentDir = deps.agentDir ?? getAgentDir();
  const jobs = loadJobsFromDisk(agentDir);
  const job = jobs.find((j) => j.id === jobId);
  if (!job) throw makeError(`Distill job not found: ${jobId}`, 404);

  const wanted = new Set(proposalIds);
  const batchIds: string[] = [];
  const appliedSkillsToMark: Array<{ filePath: string; contentHash: string }> = [];
  const appliedDemotedMemoriesToMark: Array<{ id: string; bank: string; sourceTable: "working_memory"; content?: string }> = [];
  let appliedCount = 0;
  const summary: DistillApplySummary = {
    skillsWritten: 0,
    promptsUpdated: 0,
    mergedCount: 0,
    promotedCount: 0,
    supersededCount: 0,
    reclassifiedCount: 0,
  };

  for (const proposal of job.proposals) {
    if (!wanted.has(proposal.id) || proposal.status !== "pending") continue;
    if (proposal.kind === "skill") {
      const payload = proposal.payload as Extract<DistillProposalPayload, { slug: string }>;
      const written = await writeOmpKnowledge(
        {
          kind: "skill",
          scope: payload.scope,
          slug: payload.slug,
          projectPath: payload.projectPath,
          content: payload.content,
          overwrite: true,
        },
        { agentDir, allowedProjectRoots: deps.allowedProjectRoots },
      );
      if (existsSync(written.path)) {
        const realPath = realpathSync(written.path);
        const hash = createHash("sha256")
          .update(readFileSync(realPath, "utf8").replace(/\r\n/g, "\n"), "utf8")
          .digest("hex");
        appliedSkillsToMark.push({ filePath: realPath, contentHash: hash });
      }
      proposal.status = "applied";
      appliedCount += 1;
      summary.skillsWritten += 1;
    } else if (proposal.kind === "prompt") {
      const payload = proposal.payload as Extract<DistillProposalPayload, { target: string }>;
      await writeOmpKnowledge(
        {
          kind: "prompt",
          target: payload.target,
          projectPath: payload.projectPath,
          content: payload.afterContent,
        },
        { agentDir, allowedProjectRoots: deps.allowedProjectRoots },
      );
      proposal.status = "applied";
      appliedCount += 1;
      summary.promptsUpdated += 1;
    } else if (proposal.kind === "curate") {
      if (executeCurateProposalOps(proposal, job, agentDir, summary, batchIds)) {
        appliedCount += 1;
      }
    } else if (proposal.kind === "skill_curate") {
      const payload = proposal.payload as SkillCurationProposalPayload;
      if (payload?.op) {
        const res = await applySkillCurationOps([payload.op], {
          agentDir,
          allowedProjectRoots: deps.allowedProjectRoots,
        });
        payload.appliedBatchId = res.batchId;
        batchIds.push(res.batchId);
        if (!job.appliedBatchIds.includes(res.batchId)) job.appliedBatchIds.push(res.batchId);
        summary.skillsConsolidated = (summary.skillsConsolidated ?? 0) + res.summary.skillsConsolidated;
        summary.skillsDemotedToMemory = (summary.skillsDemotedToMemory ?? 0) + res.summary.skillsDemotedToMemory;
        summary.skillsNormalized = (summary.skillsNormalized ?? 0) + res.summary.skillsNormalized;
        summary.skillsArchived = (summary.skillsArchived ?? 0) + res.summary.skillsArchived;
        for (const mem of res.manifest.insertedMemories ?? []) {
          appliedDemotedMemoriesToMark.push(mem);
        }
        if (payload.op.action === "merge_skills" || payload.op.action === "rewrite_skill") {
          const slug = payload.op.targetSlug ?? payload.op.sourceSlugs[0];
          const proj = payload.op.targetProjectPath;
          const targetFile =
            payload.op.targetScope === "project" && proj
              ? path.join(proj, ".omp", "skills", slug, "SKILL.md")
              : path.join(agentDir, "skills", slug, "SKILL.md");
          if (existsSync(targetFile)) {
            const realPath = realpathSync(targetFile);
            const hash = createHash("sha256")
              .update(readFileSync(realPath, "utf8").replace(/\r\n/g, "\n"), "utf8")
              .digest("hex");
            appliedSkillsToMark.push({ filePath: realPath, contentHash: hash });
          }
        }
        proposal.status = "applied";
        appliedCount += 1;
      }
    }
  }

  if (appliedCount > 0) {
    recordDistillCheckpoint(
      {
        batchId: batchIds[0] ?? job.id,
      },
      agentDir,
    );
    persistJobsToDisk(agentDir, jobs);
    const ledger = readReviewedLedger(agentDir);
    let ledgerChanged = promoteCompletedJobPendingInLedger(ledger, job);
    for (const item of appliedSkillsToMark) {
      if (ledger.skills[item.filePath] !== item.contentHash) {
        ledger.skills[item.filePath] = item.contentHash;
        ledgerChanged = true;
      }
    }
    for (const mem of appliedDemotedMemoriesToMark) {
      if (mem.content) {
        const memKey = candidateLedgerKey(mem);
        const memFp = fingerprintContent(mem.content);
        if (ledger.entries[memKey] !== memFp) {
          ledger.entries[memKey] = memFp;
          ledgerChanged = true;
        }
      }
    }
    if (ledgerChanged) {
      writeReviewedLedger(agentDir, ledger);
    }
  }

  const queue = await computeDistillQueueSummary({ agentDir, allowedProjectRoots: deps.allowedProjectRoots });
  return { job, appliedCount, batchIds, summary, queue };
}

export function dismissDistillProposals(
  jobId: string,
  proposalIds: string[],
  deps: Pick<DistillPipelineDeps, "agentDir"> = {},
): DistillJob {
  const agentDir = deps.agentDir ?? getAgentDir();
  const jobs = loadJobsFromDisk(agentDir);
  const job = jobs.find((j) => j.id === jobId);
  if (!job) throw makeError(`Distill job not found: ${jobId}`, 404);

  const wanted = new Set(proposalIds);
  const dismissedFingerprints: string[] = [];
  for (const proposal of job.proposals) {
    if (!wanted.has(proposal.id) || proposal.status !== "pending") continue;
    proposal.status = "dismissed";
    dismissedFingerprints.push(fingerprintContent(`${proposal.kind}:${proposal.title}:${proposal.rationale}`));
  }

  if (dismissedFingerprints.length > 0) {
    recordDistillCheckpoint(
      {
        dismissedFingerprints,
      },
      agentDir,
    );
    persistJobsToDisk(agentDir, jobs);
    const ledger = readReviewedLedger(agentDir);
    if (promoteCompletedJobPendingInLedger(ledger, job)) {
      writeReviewedLedger(agentDir, ledger);
    }
  }
  return job;
}

export function rollbackDistillBatch(
  batchId: string,
  jobId?: string,
  deps: Pick<DistillPipelineDeps, "agentDir"> = {},
): { job: DistillJob | null; rollback: { batchId: string; restored: number; reverted: number } } {
  const agentDir = deps.agentDir ?? getAgentDir();
  const isSkillBatch = batchId.trim().startsWith("skill-batch-");
  const rollback = isSkillBatch
    ? rollbackSkillCurationBatch(batchId, agentDir)
    : rollbackCurationBatch(batchId, agentDir);
  const jobs = loadJobsFromDisk(agentDir);
  const job = jobId
    ? jobs.find((j) => j.id === jobId) ?? null
    : jobs.find((j) => j.appliedBatchIds.includes(rollback.batchId)) ?? null;
  if (job) {
    job.appliedBatchIds = job.appliedBatchIds.filter((id) => id !== rollback.batchId);
    if (job.appliedBatchIds.length === 0) {
      delete job.autoAppliedSummary;
    }
    const revertedIds = new Set<string>();
    const revertedSkillPaths = new Set<string>();
    for (const proposal of job.proposals) {
      if (proposal.kind === "curate" && !isSkillBatch) {
        const payload = proposal.payload as { appliedBatchId?: string };
        if (payload.appliedBatchId === rollback.batchId) {
          delete payload.appliedBatchId;
          proposal.status = "pending";
          for (const id of collectProposalTouchedIds(proposal)) revertedIds.add(id);
        }
      } else if (proposal.kind === "skill_curate" && isSkillBatch) {
        const payload = proposal.payload as SkillCurationProposalPayload;
        if (payload.appliedBatchId === rollback.batchId) {
          delete payload.appliedBatchId;
          proposal.status = "pending";
          for (const sp of collectProposalTouchedSkillPaths(proposal)) revertedSkillPaths.add(sp);
        }
      }
    }
    persistJobsToDisk(agentDir, jobs);

    if (revertedIds.size > 0 || revertedSkillPaths.size > 0) {
      const ledger = readReviewedLedger(agentDir);
      let changed = false;
      for (const key of Object.keys(ledger.entries)) {
        const idPart = key.split(":").slice(2).join(":");
        if (revertedIds.has(idPart)) {
          (ledger.pendingByJob[job.id] ??= {})[key] = ledger.entries[key];
          delete ledger.entries[key];
          changed = true;
        }
      }
      for (const [fp, sig] of Object.entries(ledger.clusters)) {
        const memberIds = sig.split("|").map((m) => m.split(":").slice(2).join(":"));
        if (memberIds.some((id) => revertedIds.has(id))) {
          (ledger.pendingClustersByJob[job.id] ??= {})[fp] = sig;
          delete ledger.clusters[fp];
          changed = true;
        }
      }
      for (const filePath of Object.keys(ledger.skills)) {
        if (revertedSkillPaths.has(filePath)) {
          (ledger.pendingSkillsByJob[job.id] ??= {})[filePath] = ledger.skills[filePath];
          delete ledger.skills[filePath];
          changed = true;
        }
      }
      if (changed) writeReviewedLedger(agentDir, ledger);
    }
  }
  return { job, rollback };
}

export async function setJudgeModelRole(
  modelSelector: string,
  deps: DistillPipelineDeps = {},
): Promise<DistillRuntimeInfo> {
  const clean = modelSelector.trim();
  if (!clean) throw makeError("modelSelector must be a non-empty string.", 400);
  const roles = deps.readRoles ? { ...deps.readRoles() } : readModelRoles().roles;
  roles.judge = clean;
  writeModelRoles(roles);
  invalidateModelsCache();
  return resolveDistillRuntime({
    ...deps,
    readRoles: () => roles,
  });
}

export async function setDistillEngineConfig(
  input: { engineMode?: DistillEngineMode; localModelKey?: string; autoApplyCurate?: boolean },
  deps: DistillPipelineDeps = {},
): Promise<DistillRuntimeInfo> {
  const agentDir = deps.agentDir ?? getAgentDir();
  const current = deps.readEngineConfig ? deps.readEngineConfig() : readDistillConfig(agentDir);
  let nextMode: DistillEngineMode = current.engineMode;
  if (input.engineMode !== undefined) {
    if (input.engineMode !== "configured" && input.engineMode !== "free_cloud" && input.engineMode !== "omp_local") {
      throw makeError("engineMode must be 'configured', 'free_cloud', or 'omp_local'.", 400);
    }
    nextMode = input.engineMode;
  }
  let nextLocalKey: BuiltinLocalModelKey = current.localModelKey;
  if (input.localModelKey !== undefined) {
    const clean = input.localModelKey.trim();
    const extracted = extractBuiltinLocalModelKey(clean);
    if (!extracted) {
      throw makeError(`Unsupported OMP built-in local model: ${input.localModelKey}`, 400);
    }
    nextLocalKey = extracted;
  }
  const nextAutoApply = typeof input.autoApplyCurate === "boolean" ? input.autoApplyCurate : current.autoApplyCurate;
  const saved = writeDistillConfig(
    { engineMode: nextMode, localModelKey: nextLocalKey, autoApplyCurate: nextAutoApply },
    agentDir,
  );
  return resolveDistillRuntime({
    ...deps,
    agentDir,
    readEngineConfig: () => saved,
  });
}

export async function resetDistillReviewedState(
  deps: Pick<DistillPipelineDeps, "agentDir"> = {},
): Promise<DistillQueueSummary> {
  const agentDir = deps.agentDir ?? getAgentDir();
  resetReviewedLedger(agentDir);
  return computeDistillQueueSummary({ agentDir });
}

export function getDistillHealthSummary(agentDir?: string) {
  return summarizeMemoryDistillationStatus(agentDir);
}
