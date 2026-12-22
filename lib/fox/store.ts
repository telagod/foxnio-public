import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { comparableProjectPath } from "../comparable-path";
import { getHost, hostsSnapshot } from "../hosts/hub";
import { DEFAULT_LOCAL_LABEL, LOCAL_HOST_ID } from "../hosts/registry";
import { listSessionsAllHosts } from "../hosts/session-index";
import { getAgentDir } from "../omp/paths";
import type { TodoPhase } from "../pi-types";
import { getExitedRpcSessions, getRpcSession, getRunningRpcSessions } from "../rpc-manager";
import type { AgentMessage, SessionInfo } from "../types";
import { isRecord } from "../type-guards";
import { readWebServerSettingsFromDisk } from "../web-settings";
import { evaluateCompletionGate, evaluateEvidenceStaleness, probeGitRepoState } from "./evidence";
import type { OmpMemoryDistillHealthSummary } from "../omp/memory-distill";
import { getFoxWorkspaceDir } from "./workspace-path";
import {
  canonicalizePhysicalPath,
  evaluateFoxActionPolicy,
  getFoxTokenLedger,
  type ActiveMutatingWriter,
  type FoxPolicyDecision,
} from "./policy";
import { deriveFoxDotVisualState } from "./presence";
import {
  defaultFoxAttentionSettings,
  defaultFoxRosterConfig,
  defaultFoxRoutines,
  executeReadOnlyRoutineScan,
  isValidClockTime,
  localDateKey,
} from "./routines";
import {
  ensureEmployeeMemoryFile,
  getFoxEmployeeTemplate,
  readEmployeeMemory,
  resolveFoxEmployee,
  sanitizeEmployeeSlug,
} from "./employees";
import {
  FOX_ACTION_KINDS,
  FoxStoreError,
  type FoxActionKind,
  type FoxApprovalDecision,
  type FoxApprovalRequest,
  type FoxAttentionSettings,
  type FoxBriefingSnapshot,
  type FoxCriterionStatus,
  type FoxCustomRule,
  type FoxEmployeeCategory,
  type FoxEmployeeLiveSummary,
  type FoxEntityKind,
  type FoxEvidenceItem,
  type FoxEvidenceKind,
  type FoxInboxEvent,
  type FoxInboxEventKind,
  type FoxMissionBudget,
  type FoxMissionLiveSummary,
  type FoxMissionRecord,
  type FoxMissionStatus,
  type FoxMissionWorkbenchSnapshot,
  type FoxPersona,
  type FoxPrimaryPointer,
  type FoxProactiveUsageToday,
  type FoxProjectWorkerBinding,
  type FoxProjectWorkerLiveSummary,
  type FoxProjectWorkerStatus,
  type FoxQuietHoursConfig,
  type FoxRepoGitState,
  type FoxRosterConfig,
  type FoxRosterProfile,
  type FoxRoutineRecord,
  type FoxRoutineRunResult,
  type FoxRoutineTemplateId,
  type FoxRoutineTrigger,
  type FoxRuleScope,
  type FoxSettingsSnapshot,
  type FoxStateSnapshot,
  type FoxWorkerLiveSnapshot,
  type FoxWorkerLiveSummary,
} from "./types";

const MAX_RESOLVED_APPROVALS = 80;
const MAX_RECENT_SNAPSHOT_APPROVALS = 30;
const MAX_INBOX_EVENTS = 60;
const MAX_SNAPSHOT_INBOX_EVENTS = 30;
const MAX_DENY_REASON_CHARS = 500;

export { FoxStoreError };

interface PersistedFoxState {
  version: 1;
  primary: FoxPrimaryPointer;
  missions: FoxMissionRecord[];
  rules: FoxCustomRule[];
  approvals: FoxApprovalRequest[];
  evidence: FoxEvidenceItem[];
  routines: FoxRoutineRecord[];
  attention: FoxAttentionSettings;
  roster: FoxRosterConfig;
  proactiveUsage: FoxProactiveUsageToday;
  projectWorkers: FoxProjectWorkerBinding[];
  inbox: FoxInboxEvent[];
}

function emptyUsage(now = new Date()): FoxProactiveUsageToday {
  return {
    dateKey: localDateKey(now),
    sentCount: 0,
    suppressedQuietCount: 0,
    suppressedBudgetCount: 0,
    transientRetriesUsed: 0,
  };
}

function currentProactiveUsage(
  usage: FoxProactiveUsageToday | undefined,
  now = new Date(),
): FoxProactiveUsageToday {
  const today = localDateKey(now);
  if (usage && usage.dateKey === today) return usage;
  return emptyUsage(now);
}

function defaultBudget(): FoxMissionBudget {
  return {
    maxConcurrentWorkers: 4,
    maxDispatches: 64,
    dispatchesUsed: 0,
    maxReworkPerItem: 3,
  };
}

function emptyState(): PersistedFoxState {
  return {
    version: 1,
    primary: {
      sessionId: null,
      hostId: LOCAL_HOST_ID,
      cwd: null,
      epoch: 1,
      updatedAt: 0,
    },
    missions: [],
    rules: [],
    approvals: [],
    evidence: [],
    routines: defaultFoxRoutines(),
    attention: defaultFoxAttentionSettings(),
    roster: defaultFoxRosterConfig(),
    proactiveUsage: emptyUsage(),
    projectWorkers: [],
    inbox: [],
  };
}

function foxStatePath(): string {
  return resolve(getAgentDir(), "omp-web", "fox-v2-state.json");
}

function foxLockPath(): string {
  return resolve(getAgentDir(), "omp-web", "fox-v2-state.lock.sqlite");
}

function normalizePersistedState(raw: unknown): PersistedFoxState {
  if (!isRecord(raw)) return emptyState();
  const base = emptyState();
  const primary = isRecord(raw.primary)
    ? {
        sessionId: typeof raw.primary.sessionId === "string" ? raw.primary.sessionId : null,
        hostId: typeof raw.primary.hostId === "string" && raw.primary.hostId ? raw.primary.hostId : LOCAL_HOST_ID,
        cwd: typeof raw.primary.cwd === "string" ? raw.primary.cwd : null,
        epoch: typeof raw.primary.epoch === "number" && Number.isFinite(raw.primary.epoch) ? raw.primary.epoch : 1,
        updatedAt: typeof raw.primary.updatedAt === "number" && Number.isFinite(raw.primary.updatedAt) ? raw.primary.updatedAt : 0,
      }
    : base.primary;

  const routines = Array.isArray(raw.routines) && raw.routines.length > 0
    ? (() => {
        const persisted = (raw.routines as FoxRoutineRecord[]).map((item) => ({
          ...item,
          tier: "tier1_readonly" as const,
        }));
        const existingIds = new Set(persisted.map((item) => item.id));
        const missingBuiltins = base.routines.filter((item) => !existingIds.has(item.id));
        return [...persisted, ...missingBuiltins];
      })()
    : base.routines;

  const rawAttention = isRecord(raw.attention) ? raw.attention : null;
  const rawQuiet = rawAttention && isRecord(rawAttention.quietHours) ? rawAttention.quietHours : null;
  const attention: FoxAttentionSettings = {
    dailyProactiveCap:
      rawAttention && typeof rawAttention.dailyProactiveCap === "number" && Number.isFinite(rawAttention.dailyProactiveCap)
        ? Math.max(0, Math.min(20, Math.floor(rawAttention.dailyProactiveCap)))
        : base.attention.dailyProactiveCap,
    transientRetryCap:
      rawAttention && typeof rawAttention.transientRetryCap === "number" && Number.isFinite(rawAttention.transientRetryCap)
        ? Math.max(0, Math.min(5, Math.floor(rawAttention.transientRetryCap)))
        : base.attention.transientRetryCap,
    quietHours: {
      enabled: rawQuiet?.enabled === true,
      start: typeof rawQuiet?.start === "string" && isValidClockTime(rawQuiet.start) ? rawQuiet.start.trim() : base.attention.quietHours.start,
      end: typeof rawQuiet?.end === "string" && isValidClockTime(rawQuiet.end) ? rawQuiet.end.trim() : base.attention.quietHours.end,
    },
    quietHoursNeverBlockMissions: true,
  };

  const baseProfilesById = new Map(base.roster.profiles.map((p) => [p.id, p]));
  const rawRoster = isRecord(raw.roster) ? raw.roster : null;
  const rawProfiles =
    Array.isArray(rawRoster?.profiles) && rawRoster.profiles.length > 0
      ? (rawRoster.profiles as FoxRosterProfile[]).map((item) => {
          const fallback = baseProfilesById.get(item.id);
          return {
            ...item,
            ...(item.builtIn !== undefined ? { builtIn: item.builtIn } : fallback?.builtIn !== undefined ? { builtIn: fallback.builtIn } : {}),
            ...(item.category !== undefined ? { category: item.category } : fallback?.category !== undefined ? { category: fallback.category } : {}),
            ...(item.instructions !== undefined ? { instructions: item.instructions } : fallback?.instructions !== undefined ? { instructions: fallback.instructions } : {}),
            ...(item.boundSkills !== undefined ? { boundSkills: item.boundSkills } : fallback?.boundSkills !== undefined ? { boundSkills: fallback.boundSkills } : {}),
            ...(item.memoryBank !== undefined ? { memoryBank: item.memoryBank } : fallback?.memoryBank !== undefined ? { memoryBank: fallback.memoryBank } : {}),
            ...(item.hiredBy === "auto" || item.hiredBy === "manual" ? { hiredBy: item.hiredBy } : {}),
          };
        })
      : base.roster.profiles;
  const roster: FoxRosterConfig = {
    multiPersonaEnabled: rawRoster?.multiPersonaEnabled === true,
    profiles: rawProfiles,
  };

  const rawUsage = isRecord(raw.proactiveUsage) ? raw.proactiveUsage : null;
  const proactiveUsage: FoxProactiveUsageToday = rawUsage && typeof rawUsage.dateKey === "string"
    ? {
        dateKey: rawUsage.dateKey,
        sentCount: typeof rawUsage.sentCount === "number" && Number.isFinite(rawUsage.sentCount) ? rawUsage.sentCount : 0,
        suppressedQuietCount:
          typeof rawUsage.suppressedQuietCount === "number" && Number.isFinite(rawUsage.suppressedQuietCount)
            ? rawUsage.suppressedQuietCount
            : 0,
        suppressedBudgetCount:
          typeof rawUsage.suppressedBudgetCount === "number" && Number.isFinite(rawUsage.suppressedBudgetCount)
            ? rawUsage.suppressedBudgetCount
            : 0,
        transientRetriesUsed:
          typeof rawUsage.transientRetriesUsed === "number" && Number.isFinite(rawUsage.transientRetriesUsed)
            ? rawUsage.transientRetriesUsed
            : 0,
      }
    : base.proactiveUsage;

  const normalizeProjectWorkers = (items: unknown): FoxProjectWorkerBinding[] => {
    if (!Array.isArray(items)) return [];
    const normalized: FoxProjectWorkerBinding[] = [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      if (typeof item.workerId !== "string" || typeof item.sessionId !== "string" || typeof item.projectRoot !== "string" || typeof item.cwd !== "string") continue;
      const status: FoxProjectWorkerStatus =
        item.status === "running" || item.status === "idle" || item.status === "needs_input" || item.status === "error" || item.status === "archived"
          ? item.status
          : "idle";
      normalized.push({
        workerId: item.workerId,
        parentSessionId: typeof item.parentSessionId === "string" ? item.parentSessionId : null,
        missionId: typeof item.missionId === "string" ? item.missionId : null,
        projectRoot: canonicalizePhysicalPath(item.projectRoot),
        projectName: typeof item.projectName === "string" && item.projectName.trim() ? item.projectName.trim() : item.projectRoot,
        hostId: typeof item.hostId === "string" && item.hostId.trim() ? item.hostId.trim() : LOCAL_HOST_ID,
        lane: typeof item.lane === "string" && item.lane.trim() ? item.lane.trim() : "default",
        sessionId: item.sessionId,
        cwd: item.cwd,
        branch: typeof item.branch === "string" ? item.branch : null,
        isWorktree: item.isWorktree === true,
        ...(typeof item.readOnly === "boolean" ? { readOnly: item.readOnly } : {}),
        taskSummary: typeof item.taskSummary === "string" ? item.taskSummary : "",
        status,
        lastOutputPreview: typeof item.lastOutputPreview === "string" ? item.lastOutputPreview : "",
        changedFiles: Array.isArray(item.changedFiles) ? item.changedFiles.filter((f): f is string => typeof f === "string") : [],
        ...(typeof item.employeeId === "string" ? { employeeId: item.employeeId } : {}),
        ...(typeof item.employeeName === "string" ? { employeeName: item.employeeName } : {}),
        ...(typeof item.employeeSlug === "string" ? { employeeSlug: item.employeeSlug } : {}),
        ...(item.lastHeadSha === null || typeof item.lastHeadSha === "string" ? { lastHeadSha: item.lastHeadSha } : {}),
        ...(typeof item.handoffFrom === "string" ? { handoffFrom: item.handoffFrom } : {}),
        createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : 0,
        updatedAt: typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : 0,
        ...(typeof item.archivedAt === "number" && Number.isFinite(item.archivedAt) ? { archivedAt: item.archivedAt } : {}),
      });
    }
    return normalized;
  };

  const normalizeInbox = (items: unknown): FoxInboxEvent[] => {
    if (!Array.isArray(items)) return [];
    const normalized: FoxInboxEvent[] = [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      if (typeof item.id !== "string" || typeof item.title !== "string" || typeof item.summary !== "string") continue;
      const kind: FoxInboxEventKind =
        item.kind === "completed" || item.kind === "needs_input" || item.kind === "error" || item.kind === "routine"
          ? item.kind
          : "routine";
      normalized.push({
        id: item.id,
        kind,
        createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : 0,
        read: item.read === true,
        ...(typeof item.workerId === "string" ? { workerId: item.workerId } : {}),
        ...(typeof item.sessionId === "string" ? { sessionId: item.sessionId } : {}),
        ...(typeof item.hostId === "string" ? { hostId: item.hostId } : {}),
        ...(typeof item.hostLabel === "string" ? { hostLabel: item.hostLabel } : {}),
        ...(typeof item.projectRoot === "string" ? { projectRoot: item.projectRoot } : {}),
        ...(typeof item.projectName === "string" ? { projectName: item.projectName } : {}),
        ...(item.branch === null || typeof item.branch === "string" ? { branch: item.branch } : {}),
        ...(typeof item.employeeId === "string" ? { employeeId: item.employeeId } : {}),
        ...(typeof item.employeeName === "string" ? { employeeName: item.employeeName } : {}),
        ...(typeof item.employeeSlug === "string" ? { employeeSlug: item.employeeSlug } : {}),
        title: item.title,
        summary: item.summary,
        ...(Array.isArray(item.changedFiles) ? { changedFiles: item.changedFiles.filter((f): f is string => typeof f === "string") } : {}),
      });
    }
    return normalized.slice(0, MAX_INBOX_EVENTS);
  };

  return {
    version: 1,
    primary,
    missions: Array.isArray(raw.missions) ? (raw.missions as FoxMissionRecord[]) : [],
    rules: Array.isArray(raw.rules) ? (raw.rules as FoxCustomRule[]) : [],
    approvals: Array.isArray(raw.approvals) ? (raw.approvals as FoxApprovalRequest[]) : [],
    evidence: Array.isArray(raw.evidence) ? (raw.evidence as FoxEvidenceItem[]) : [],
    routines,
    attention,
    roster,
    proactiveUsage: currentProactiveUsage(proactiveUsage),
    projectWorkers: normalizeProjectWorkers(raw.projectWorkers),
    inbox: normalizeInbox(raw.inbox),
  };
}

declare global {
  var __foxTrackedWorkerSessions: { agentDir: string; sessionIds: Set<string> } | undefined;
}

function updateTrackedWorkerCache(state: PersistedFoxState): Set<string> {
  const agentDir = getAgentDir();
  const ids = new Set<string>();
  for (const worker of state.projectWorkers) {
    if (worker.status !== "archived" && worker.sessionId) {
      ids.add(worker.sessionId);
    }
  }
  globalThis.__foxTrackedWorkerSessions = { agentDir, sessionIds: ids };
  return ids;
}

/** O(1) active project-worker session lookup used by the runtime frame observer. */
export function getTrackedFoxWorkerSessionIds(): Set<string> {
  const agentDir = getAgentDir();
  const cached = globalThis.__foxTrackedWorkerSessions;
  if (cached && cached.agentDir === agentDir) {
    return cached.sessionIds;
  }
  const state = readStateFromDisk();
  return updateTrackedWorkerCache(state);
}

function readStateFromDisk(): PersistedFoxState {
  const path = foxStatePath();
  if (!existsSync(path)) {
    const empty = emptyState();
    updateTrackedWorkerCache(empty);
    return empty;
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    const normalized = normalizePersistedState(raw);
    updateTrackedWorkerCache(normalized);
    return normalized;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      const empty = emptyState();
      updateTrackedWorkerCache(empty);
      return empty;
    }
    throw error;
  }
}

function withLockedFoxState<T>(fn: (state: PersistedFoxState) => { next?: PersistedFoxState; result: T }): T {
  const filePath = foxStatePath();
  mkdirSync(resolve(filePath, ".."), { recursive: true });
  const lockPath = foxLockPath();
  closeSync(openSync(lockPath, "a", 0o600));
  chmodSync(lockPath, 0o600);
  const lock = new DatabaseSync(lockPath);
  const temp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    lock.exec("PRAGMA busy_timeout = 5000");
    lock.exec("BEGIN IMMEDIATE");
    const current = readStateFromDisk();
    const { next, result } = fn(structuredClone(current));
    if (next) {
      writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      renameSync(temp, filePath);
      updateTrackedWorkerCache(next);
    }
    lock.exec("COMMIT");
    return result;
  } catch (error) {
    if (lock.isTransaction) lock.exec("ROLLBACK");
    throw error;
  } finally {
    try {
      if (existsSync(temp)) rmSync(temp);
    } catch {
      // ignore cleanup failures
    }
    lock.close();
  }
}

export function loadFoxPersistedState(): PersistedFoxState {
  return readStateFromDisk();
}

export function bindPrimaryFoxSession(input: {
  sessionId: string | null;
  hostId?: string;
  cwd?: string | null;
  resetEpoch?: boolean;
}): FoxPrimaryPointer {
  return withLockedFoxState((state) => {
    const now = Date.now();
    const nextEpoch = input.resetEpoch ? state.primary.epoch + 1 : state.primary.epoch;
    if (input.resetEpoch && state.primary.sessionId) {
      getFoxTokenLedger().revokeForSession(state.primary.sessionId);
    }
    state.primary = {
      sessionId: input.sessionId,
      hostId: input.hostId || state.primary.hostId || LOCAL_HOST_ID,
      cwd: input.cwd !== undefined ? input.cwd : state.primary.cwd,
      epoch: nextEpoch,
      updatedAt: now,
    };
    return { next: state, result: { ...state.primary } };
  });
}

export function createFoxMission(input: {
  title: string;
  objective: string;
  sessionId: string;
  hostId?: string;
  cwd: string;
  workspaceRoots?: string[];
  persona?: FoxPersona;
}): FoxMissionRecord {
  const title = input.title.trim();
  const objective = input.objective.trim();
  const cwd = input.cwd.trim();
  if (!title) throw new FoxStoreError(400, "invalid_mission_title", "Mission title is required.");
  if (!cwd) throw new FoxStoreError(400, "invalid_mission_cwd", "Mission workspace directory is required.");

  const canonicalCwd = canonicalizePhysicalPath(cwd);
  const rootsRaw = input.workspaceRoots && input.workspaceRoots.length > 0 ? input.workspaceRoots : [canonicalCwd];
  const canonicalRoots = [...new Set(rootsRaw.map((root) => canonicalizePhysicalPath(root)).filter(Boolean))];
  const now = Date.now();

  return withLockedFoxState((state) => {
    const mission: FoxMissionRecord = {
      missionId: randomUUID(),
      title: title.slice(0, 140),
      objective: (objective || title).slice(0, 1000),
      sessionId: input.sessionId.trim() || `fox-mission:${randomUUID()}`,
      hostId: input.hostId?.trim() || LOCAL_HOST_ID,
      cwd: canonicalCwd,
      workspaceRoots: canonicalRoots.length > 0 ? canonicalRoots : [canonicalCwd],
      status: "active",
      epoch: 1,
      budget: defaultBudget(),
      ...(input.persona ? { persona: input.persona } : {}),
      createdAt: now,
      updatedAt: now,
    };
    state.missions.unshift(mission);
    return { next: state, result: { ...mission } };
  });
}

export function updateFoxMission(
  missionId: string,
  patch: {
    status?: FoxMissionStatus;
    title?: string;
    objective?: string;
    sessionId?: string;
    cwd?: string;
    workspaceRoots?: string[];
    incrementDispatches?: number;
    bumpEpoch?: boolean;
  },
): FoxMissionRecord {
  return withLockedFoxState((state) => {
    const idx = state.missions.findIndex((item) => item.missionId === missionId);
    if (idx < 0) throw new FoxStoreError(404, "mission_not_found", `Mission not found: ${missionId}`);
    const current = state.missions[idx];

    if (patch.status !== undefined) {
      if (patch.status === "active" && (current.status === "archived" || current.status === "completed")) {
        throw new FoxStoreError(409, "mission_closed", "Completed or archived missions cannot be resumed.");
      }
      if (
        patch.status === "active"
        && current.status === "paused"
        && current.budget.dispatchesUsed >= current.budget.maxDispatches
      ) {
        throw new FoxStoreError(409, "mission_budget_exhausted", "Mission dispatch budget is exhausted.");
      }
    }

    const nextBudget = { ...current.budget };
    if (typeof patch.incrementDispatches === "number" && Number.isFinite(patch.incrementDispatches) && patch.incrementDispatches > 0) {
      const nextUsed = nextBudget.dispatchesUsed + Math.floor(patch.incrementDispatches);
      if (nextUsed > nextBudget.maxDispatches) {
        throw new FoxStoreError(409, "mission_budget_exhausted", "Mission dispatch budget is exhausted.");
      }
      nextBudget.dispatchesUsed = nextUsed;
    }

    const sessionChanged = typeof patch.sessionId === "string" && patch.sessionId.trim() !== current.sessionId;
    if (sessionChanged || patch.bumpEpoch) {
      getFoxTokenLedger().revokeForSession(current.sessionId);
    }

    const nextCwd = typeof patch.cwd === "string" && patch.cwd.trim() ? canonicalizePhysicalPath(patch.cwd) : current.cwd;
    const nextRoots = Array.isArray(patch.workspaceRoots)
      ? [...new Set(patch.workspaceRoots.map((r) => canonicalizePhysicalPath(r)).filter(Boolean))]
      : current.workspaceRoots;

    const updated: FoxMissionRecord = {
      ...current,
      status: patch.status ?? current.status,
      title: typeof patch.title === "string" && patch.title.trim() ? patch.title.trim().slice(0, 140) : current.title,
      objective: typeof patch.objective === "string" && patch.objective.trim() ? patch.objective.trim().slice(0, 1000) : current.objective,
      sessionId: typeof patch.sessionId === "string" && patch.sessionId.trim() ? patch.sessionId.trim() : current.sessionId,
      cwd: nextCwd,
      workspaceRoots: nextRoots.length > 0 ? nextRoots : [nextCwd],
      epoch: sessionChanged || patch.bumpEpoch ? current.epoch + 1 : current.epoch,
      budget: nextBudget,
      updatedAt: Date.now(),
    };

    state.missions[idx] = updated;
    return { next: state, result: { ...updated } };
  });
}

export function deleteFoxMission(missionId: string): { deleted: true } {
  return withLockedFoxState((state) => {
    const idx = state.missions.findIndex((item) => item.missionId === missionId);
    if (idx < 0) throw new FoxStoreError(404, "mission_not_found", `Mission not found: ${missionId}`);
    if (state.missions[idx].status !== "archived") {
      throw new FoxStoreError(409, "mission_not_archived", "Archive a mission before removing it.");
    }
    state.missions.splice(idx, 1);
    return { next: state, result: { deleted: true as const } };
  });
}

function pruneApprovals(approvals: FoxApprovalRequest[]): FoxApprovalRequest[] {
  const pending = approvals.filter((item) => item.status === "pending");
  const resolved = approvals
    .filter((item) => item.status !== "pending")
    .sort((a, b) => (b.resolvedAt ?? b.createdAt) - (a.resolvedAt ?? a.createdAt))
    .slice(0, MAX_RESOLVED_APPROVALS);
  return [...pending, ...resolved];
}

export interface EvaluateOrQueueApprovalInput {
  entityKind: FoxEntityKind;
  missionId: string | null;
  sessionId: string;
  workerSessionId?: string;
  hostId?: string;
  hostLabel?: string;
  intentSummary: string;
  action: FoxActionKind;
  requestedPath: string;
  riskNotes?: string[];
  readOnly?: boolean;
  mutating?: boolean;
  isNativeAskAnswer?: boolean;
  containsSensitivePrompt?: boolean;
  uncertainAfterRestart?: boolean;
  activeMissionWorkers?: number;
  activeMutatingWriters?: readonly ActiveMutatingWriter[];
  params?: Record<string, unknown>;
  agentToolsEnabled?: boolean;
}

export function evaluateAndCreateFoxApproval(input: EvaluateOrQueueApprovalInput): {
  decision: FoxPolicyDecision;
  approval: FoxApprovalRequest | null;
  tokenId: string | null;
} {
  const intentSummary = input.intentSummary.trim();
  if (!intentSummary) {
    throw new FoxStoreError(400, "invalid_intent_summary", "intentSummary is required.");
  }
  const hostId = input.hostId?.trim() || LOCAL_HOST_ID;
  const hostLabel = input.hostLabel?.trim() || hostId;
  const agentToolsEnabled = input.agentToolsEnabled ?? readWebServerSettingsFromDisk().agentToolsEnabled;

  return withLockedFoxState<{
    decision: FoxPolicyDecision;
    approval: FoxApprovalRequest | null;
    tokenId: string | null;
  }>((state) => {
    const mission = input.missionId
      ? state.missions.find((item) => item.missionId === input.missionId) ?? null
      : null;
    if (input.missionId && !mission) {
      throw new FoxStoreError(404, "mission_not_found", `Mission not found: ${input.missionId}`);
    }

    const sessionEpoch = mission ? mission.epoch : state.primary.epoch;
    const decision = evaluateFoxActionPolicy({
      action: input.action,
      hostId,
      targetPath: input.requestedPath,
      missionId: input.missionId,
      mission,
      rules: state.rules,
      agentToolsEnabled,
      readOnly: input.readOnly,
      mutating: input.mutating,
      isNativeAskAnswer: input.isNativeAskAnswer,
      containsSensitivePrompt: input.containsSensitivePrompt,
      uncertainAfterRestart: input.uncertainAfterRestart,
      activeMissionWorkers: input.activeMissionWorkers,
      activeMutatingWriters: input.activeMutatingWriters,
      workerSessionId: input.workerSessionId,
      params: input.params,
    });

    if (!decision.allowed && decision.tier === 3) {
      throw new FoxStoreError(403, decision.code, decision.reason);
    }

    if (decision.allowed && decision.tier === 1) {
      return { result: { decision, approval: null, tokenId: null } };
    }

    if (decision.allowed && decision.tier === 2) {
      const token = getFoxTokenLedger().issueToken({
        approvalId: `rule:${decision.matchedRuleId ?? "matched"}`,
        action: input.action,
        canonicalTargetPath: decision.canonicalTargetPath,
        paramsDigest: decision.paramsDigest,
        sessionId: input.sessionId,
        sessionEpoch,
      });
      return { result: { decision, approval: null, tokenId: token.tokenId } };
    }

    const approval: FoxApprovalRequest = {
      id: randomUUID(),
      entityKind: input.entityKind,
      missionId: input.missionId,
      sessionId: input.sessionId,
      ...(input.workerSessionId ? { workerSessionId: input.workerSessionId } : {}),
      hostId,
      hostLabel,
      intentSummary: intentSummary.slice(0, 500),
      action: input.action,
      canonicalTargetPath: decision.canonicalTargetPath,
      requestedPath: input.requestedPath,
      paramsDigest: decision.paramsDigest,
      sessionEpoch,
      riskNotes: (input.riskNotes ?? []).slice(0, 6),
      status: "pending",
      createdAt: Date.now(),
    };
    state.approvals = pruneApprovals([approval, ...state.approvals]);
    return { next: state, result: { decision, approval, tokenId: null } };
  });
}

export function listFoxApprovals(filter?: { sessionId?: string | null; missionId?: string | null }): FoxApprovalRequest[] {
  const state = readStateFromDisk();
  return state.approvals.filter((item) => {
    if (filter?.sessionId && item.sessionId !== filter.sessionId) return false;
    if (filter?.missionId && item.missionId !== filter.missionId) return false;
    return true;
  });
}

function defaultRuleLabel(approval: FoxApprovalRequest): string {
  const actionLabel = approval.action.replace(/_/g, " ");
  return `Allow ${actionLabel} in ${approval.canonicalTargetPath}`;
}

export function decideFoxApproval(
  approvalId: string,
  input: {
    decision: FoxApprovalDecision;
    ruleScope?: "mission" | "workspace";
    ruleLabel?: string;
    denyReason?: string;
    agentToolsEnabled?: boolean;
  },
): {
  conflict: boolean;
  approval: FoxApprovalRequest;
  rule?: FoxCustomRule;
  tokenId?: string;
} {
  return withLockedFoxState<{
    conflict: boolean;
    approval: FoxApprovalRequest;
    rule?: FoxCustomRule;
    tokenId?: string;
  }>((state) => {
    const idx = state.approvals.findIndex((item) => item.id === approvalId);
    if (idx < 0) throw new FoxStoreError(404, "approval_not_found", `Approval request not found: ${approvalId}`);
    const current = state.approvals[idx];

    if (current.status !== "pending") {
      return { result: { conflict: true, approval: { ...current } } };
    }

    const now = Date.now();
    if (input.decision === "deny") {
      const denyReason = input.denyReason?.trim().slice(0, MAX_DENY_REASON_CHARS);
      const denied: FoxApprovalRequest = {
        ...current,
        status: "denied",
        resolvedAt: now,
        ...(denyReason ? { denyReason } : {}),
      };
      state.approvals[idx] = denied;
      state.approvals = pruneApprovals(state.approvals);
      return { next: state, result: { conflict: false, approval: { ...denied } } };
    }

    const mission = current.missionId
      ? state.missions.find((item) => item.missionId === current.missionId) ?? null
      : null;
    const expectedEpoch = mission ? mission.epoch : state.primary.epoch;
    if (current.sessionEpoch !== expectedEpoch) {
      const expired: FoxApprovalRequest = { ...current, status: "expired", resolvedAt: now };
      state.approvals[idx] = expired;
      return {
        next: state,
        result: { conflict: true, approval: { ...expired } },
      };
    }

    const agentToolsEnabled = input.agentToolsEnabled ?? readWebServerSettingsFromDisk().agentToolsEnabled;
    const recheck = evaluateFoxActionPolicy({
      action: current.action,
      hostId: current.hostId,
      targetPath: current.canonicalTargetPath,
      pathAliases: [current.requestedPath],
      missionId: current.missionId,
      mission,
      rules: state.rules,
      agentToolsEnabled,
    });
    if (!recheck.allowed && recheck.tier === 3) {
      throw new FoxStoreError(403, recheck.code, recheck.reason);
    }

    const token = getFoxTokenLedger().issueToken({
      approvalId: current.id,
      action: current.action,
      canonicalTargetPath: current.canonicalTargetPath,
      paramsDigest: current.paramsDigest,
      sessionId: current.sessionId,
      sessionEpoch: current.sessionEpoch,
      now,
    });

    if (input.decision === "allow_once") {
      const updated: FoxApprovalRequest = {
        ...current,
        status: "approved_once",
        resolvedAt: now,
      };
      state.approvals[idx] = updated;
      state.approvals = pruneApprovals(state.approvals);
      return { next: state, result: { conflict: false, approval: { ...updated }, tokenId: token.tokenId } };
    }

    const scopeKind: "mission" | "workspace" = current.missionId && input.ruleScope === "mission" ? "mission" : "workspace";
    const scope: FoxRuleScope = scopeKind === "mission"
      ? { kind: "mission", missionId: current.missionId! }
      : { kind: "workspace", canonicalRoot: current.canonicalTargetPath, hostId: current.hostId };

    const rule: FoxCustomRule = {
      id: randomUUID(),
      label: input.ruleLabel?.trim().slice(0, 160) || defaultRuleLabel(current),
      effect: "allow",
      actions: [current.action],
      scope,
      enabled: true,
      createdAt: now,
      source: "approval_card",
    };

    const updated: FoxApprovalRequest = {
      ...current,
      status: "approved_rule",
      resolvedAt: now,
      createdRuleId: rule.id,
      ruleScopeKind: scopeKind,
    };

    state.rules.unshift(rule);
    state.approvals[idx] = updated;
    state.approvals = pruneApprovals(state.approvals);
    return {
      next: state,
      result: { conflict: false, approval: { ...updated }, rule: { ...rule }, tokenId: token.tokenId },
    };
  });
}

function normalizeRuleScope(scope: FoxRuleScope): FoxRuleScope {
  if (scope.kind === "workspace") {
    return {
      kind: "workspace",
      hostId: scope.hostId.trim() || LOCAL_HOST_ID,
      canonicalRoot: canonicalizePhysicalPath(scope.canonicalRoot),
    };
  }
  return scope;
}

export function listFoxRules(): FoxCustomRule[] {
  return readStateFromDisk().rules;
}

export function createFoxRule(input: {
  label: string;
  effect: "allow" | "read_only_lock";
  actions: FoxActionKind[];
  scope: FoxRuleScope;
  enabled?: boolean;
  source?: "approval_card" | "settings" | "manual";
}): FoxCustomRule {
  const label = input.label.trim();
  if (!label) throw new FoxStoreError(400, "invalid_rule_label", "Rule label is required.");
  const actions = input.actions.filter((action) => FOX_ACTION_KINDS.includes(action));
  if (input.effect === "allow" && actions.length === 0) {
    throw new FoxStoreError(400, "invalid_rule_actions", "Allow rule must specify at least one action.");
  }

  return withLockedFoxState((state) => {
    const rule: FoxCustomRule = {
      id: randomUUID(),
      label: label.slice(0, 160),
      effect: input.effect,
      actions,
      scope: normalizeRuleScope(input.scope),
      enabled: input.enabled !== false,
      createdAt: Date.now(),
      source: input.source ?? "settings",
    };
    state.rules.unshift(rule);
    return { next: state, result: { ...rule } };
  });
}

export function updateFoxRule(
  ruleId: string,
  patch: { label?: string; enabled?: boolean; actions?: FoxActionKind[] },
): FoxCustomRule {
  return withLockedFoxState((state) => {
    const idx = state.rules.findIndex((item) => item.id === ruleId);
    if (idx < 0) throw new FoxStoreError(404, "rule_not_found", `Rule not found: ${ruleId}`);
    const current = state.rules[idx];
    const nextActions = patch.actions ? patch.actions.filter((a) => FOX_ACTION_KINDS.includes(a)) : current.actions;
    if (current.effect === "allow" && nextActions.length === 0) {
      throw new FoxStoreError(400, "invalid_rule_actions", "Allow rule must retain at least one action.");
    }
    const updated: FoxCustomRule = {
      ...current,
      label: typeof patch.label === "string" && patch.label.trim() ? patch.label.trim().slice(0, 160) : current.label,
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
      actions: nextActions,
    };
    state.rules[idx] = updated;
    return { next: state, result: { ...updated } };
  });
}

export function deleteFoxRule(ruleId: string): { deleted: true } {
  return withLockedFoxState((state) => {
    const idx = state.rules.findIndex((item) => item.id === ruleId);
    if (idx < 0) throw new FoxStoreError(404, "rule_not_found", `Rule not found: ${ruleId}`);
    state.rules.splice(idx, 1);
    return { next: state, result: { deleted: true as const } };
  });
}

function normalizeLane(lane?: string): string {
  const cleaned = (lane ?? "default").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "default";
}

export function listFoxProjectWorkers(filter?: {
  includeArchived?: boolean;
  projectRoot?: string;
  hostId?: string;
  parentSessionId?: string | null;
  missionId?: string | null;
}): FoxProjectWorkerBinding[] {
  const state = readStateFromDisk();
  const rootKey = filter?.projectRoot ? comparableProjectPath(canonicalizePhysicalPath(filter.projectRoot)) : null;
  return state.projectWorkers
    .filter((worker) => {
      if (!filter?.includeArchived && worker.status === "archived") return false;
      if (rootKey && comparableProjectPath(worker.projectRoot) !== rootKey) return false;
      if (filter?.hostId && worker.hostId !== filter.hostId) return false;
      if (filter?.parentSessionId !== undefined && worker.parentSessionId !== filter.parentSessionId) return false;
      if (filter?.missionId !== undefined && worker.missionId !== filter.missionId) return false;
      return true;
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function findActiveFoxProjectWorker(input: {
  projectRoot: string;
  hostId?: string;
  lane?: string;
}): FoxProjectWorkerBinding | null {
  const state = readStateFromDisk();
  const rootKey = comparableProjectPath(canonicalizePhysicalPath(input.projectRoot));
  const hostId = input.hostId?.trim() || LOCAL_HOST_ID;
  const lane = normalizeLane(input.lane);
  const matches = state.projectWorkers.filter(
    (worker) =>
      worker.status !== "archived"
      && comparableProjectPath(worker.projectRoot) === rootKey
      && worker.hostId === hostId
      && normalizeLane(worker.lane) === lane,
  );
  if (matches.length === 0) return null;
  return matches.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

export function findFoxProjectWorkerBySession(sessionId: string): FoxProjectWorkerBinding | null {
  const state = readStateFromDisk();
  return state.projectWorkers.find((worker) => worker.sessionId === sessionId || worker.workerId === sessionId) ?? null;
}

export function upsertFoxProjectWorker(input: {
  workerId?: string;
  parentSessionId?: string | null;
  missionId?: string | null;
  projectRoot: string;
  projectName?: string;
  hostId?: string;
  lane?: string;
  sessionId: string;
  cwd: string;
  branch?: string | null;
  isWorktree?: boolean;
  readOnly?: boolean;
  taskSummary?: string;
  status?: FoxProjectWorkerStatus;
  lastOutputPreview?: string;
  changedFiles?: string[];
  employeeId?: string;
  employeeName?: string;
  employeeSlug?: string;
  lastHeadSha?: string | null;
  handoffFrom?: string;
}): FoxProjectWorkerBinding {
  const canonicalRoot = canonicalizePhysicalPath(input.projectRoot);
  const hostId = input.hostId?.trim() || LOCAL_HOST_ID;
  const lane = normalizeLane(input.lane);
  const projectName = input.projectName?.trim() || canonicalRoot.split(/[\\/]/).filter(Boolean).pop() || canonicalRoot;
  const now = Date.now();

  return withLockedFoxState((state) => {
    const existingIdx = state.projectWorkers.findIndex((worker) =>
      (input.workerId && worker.workerId === input.workerId)
      || worker.sessionId === input.sessionId
      || (
        worker.status !== "archived"
        && comparableProjectPath(worker.projectRoot) === comparableProjectPath(canonicalRoot)
        && worker.hostId === hostId
        && normalizeLane(worker.lane) === lane
      ),
    );

    const existing = existingIdx >= 0 ? state.projectWorkers[existingIdx] : null;
    const record: FoxProjectWorkerBinding = {
      workerId: existing?.workerId ?? input.workerId ?? randomUUID(),
      parentSessionId: input.parentSessionId !== undefined ? input.parentSessionId : (existing?.parentSessionId ?? state.primary.sessionId ?? null),
      missionId: input.missionId !== undefined ? input.missionId : (existing?.missionId ?? null),
      projectRoot: canonicalRoot,
      projectName,
      hostId,
      lane,
      sessionId: input.sessionId,
      cwd: input.cwd,
      branch: input.branch !== undefined ? input.branch : (existing?.branch ?? null),
      isWorktree: input.isWorktree ?? existing?.isWorktree ?? false,
      ...(input.readOnly !== undefined ? { readOnly: input.readOnly } : existing?.readOnly !== undefined ? { readOnly: existing.readOnly } : {}),
      taskSummary: (input.taskSummary ?? existing?.taskSummary ?? "").slice(0, 500),
      status: input.status ?? existing?.status ?? "running",
      lastOutputPreview: (input.lastOutputPreview ?? existing?.lastOutputPreview ?? "").slice(0, 1000),
      changedFiles: input.changedFiles ?? existing?.changedFiles ?? [],
      ...(input.employeeId !== undefined ? { employeeId: input.employeeId } : existing?.employeeId ? { employeeId: existing.employeeId } : {}),
      ...(input.employeeName !== undefined ? { employeeName: input.employeeName } : existing?.employeeName ? { employeeName: existing.employeeName } : {}),
      ...(input.employeeSlug !== undefined ? { employeeSlug: input.employeeSlug } : existing?.employeeSlug ? { employeeSlug: existing.employeeSlug } : {}),
      ...(input.lastHeadSha !== undefined ? { lastHeadSha: input.lastHeadSha } : existing?.lastHeadSha !== undefined ? { lastHeadSha: existing.lastHeadSha } : {}),
      ...(input.handoffFrom !== undefined ? { handoffFrom: input.handoffFrom } : existing?.handoffFrom ? { handoffFrom: existing.handoffFrom } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (existingIdx >= 0) {
      state.projectWorkers.splice(existingIdx, 1);
    }
    state.projectWorkers.unshift(record);
    return { next: state, result: { ...record } };
  });
}

export function updateFoxProjectWorker(
  workerIdOrSessionId: string,
  patch: Partial<Pick<FoxProjectWorkerBinding, "taskSummary" | "status" | "lastOutputPreview" | "changedFiles" | "cwd" | "branch" | "isWorktree" | "readOnly" | "archivedAt" | "missionId" | "parentSessionId" | "employeeId" | "employeeName" | "employeeSlug" | "lastHeadSha" | "handoffFrom">>,
): FoxProjectWorkerBinding | null {
  return withLockedFoxState((state) => {
    const idx = state.projectWorkers.findIndex(
      (worker) => worker.workerId === workerIdOrSessionId || worker.sessionId === workerIdOrSessionId,
    );
    if (idx < 0) return { result: null };
    const current = state.projectWorkers[idx];
    const updated: FoxProjectWorkerBinding = {
      ...current,
      ...(patch.taskSummary !== undefined ? { taskSummary: patch.taskSummary.slice(0, 500) } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.lastOutputPreview !== undefined ? { lastOutputPreview: patch.lastOutputPreview.slice(0, 1000) } : {}),
      ...(patch.changedFiles !== undefined ? { changedFiles: patch.changedFiles.slice(0, 40) } : {}),
      ...(patch.cwd !== undefined ? { cwd: patch.cwd } : {}),
      ...(patch.branch !== undefined ? { branch: patch.branch } : {}),
      ...(patch.isWorktree !== undefined ? { isWorktree: patch.isWorktree } : {}),
      ...(patch.readOnly !== undefined ? { readOnly: patch.readOnly } : {}),
      ...(patch.archivedAt !== undefined ? { archivedAt: patch.archivedAt } : {}),
      ...(patch.missionId !== undefined ? { missionId: patch.missionId } : {}),
      ...(patch.parentSessionId !== undefined ? { parentSessionId: patch.parentSessionId } : {}),
      ...(patch.employeeId !== undefined ? { employeeId: patch.employeeId } : {}),
      ...(patch.employeeName !== undefined ? { employeeName: patch.employeeName } : {}),
      ...(patch.employeeSlug !== undefined ? { employeeSlug: patch.employeeSlug } : {}),
      ...(patch.lastHeadSha !== undefined ? { lastHeadSha: patch.lastHeadSha } : {}),
      ...(patch.handoffFrom !== undefined ? { handoffFrom: patch.handoffFrom } : {}),
      updatedAt: Date.now(),
    };
    state.projectWorkers[idx] = updated;
    return { next: state, result: { ...updated } };
  });
}

export function rebindFoxWorkerSessionId(oldSessionId: string, newSessionId: string): boolean {
  if (!oldSessionId || !newSessionId || oldSessionId === newSessionId) return false;
  return withLockedFoxState((state) => {
    let changed = false;
    if (state.primary.sessionId === oldSessionId) {
      state.primary = { ...state.primary, sessionId: newSessionId, updatedAt: Date.now() };
      changed = true;
    }
    state.missions = state.missions.map((mission) => {
      if (mission.sessionId === oldSessionId) {
        changed = true;
        return { ...mission, sessionId: newSessionId, updatedAt: Date.now() };
      }
      return mission;
    });
    state.projectWorkers = state.projectWorkers.map((worker) => {
      let nextWorker = worker;
      if (worker.sessionId === oldSessionId) {
        changed = true;
        nextWorker = { ...nextWorker, sessionId: newSessionId, updatedAt: Date.now() };
      }
      if (worker.parentSessionId === oldSessionId) {
        changed = true;
        nextWorker = { ...nextWorker, parentSessionId: newSessionId };
      }
      return nextWorker;
    });
    state.inbox = state.inbox.map((ev) => {
      if (ev.sessionId === oldSessionId) {
        changed = true;
        return { ...ev, sessionId: newSessionId };
      }
      return ev;
    });
    return changed ? { next: state, result: true } : { result: false };
  });
}

export function archiveFoxProjectWorker(workerIdOrSessionId: string): FoxProjectWorkerBinding | null {
  return updateFoxProjectWorker(workerIdOrSessionId, {
    status: "archived",
    archivedAt: Date.now(),
  });
}

export function listFoxInbox(filter?: {
  unreadOnly?: boolean;
  projectRoot?: string;
  limit?: number;
}): FoxInboxEvent[] {
  const state = readStateFromDisk();
  const rootKey = filter?.projectRoot ? comparableProjectPath(canonicalizePhysicalPath(filter.projectRoot)) : null;
  const limit = Math.max(1, Math.min(MAX_INBOX_EVENTS, filter?.limit ?? MAX_INBOX_EVENTS));
  return state.inbox
    .filter((ev) => {
      if (filter?.unreadOnly && ev.read) return false;
      if (rootKey && (!ev.projectRoot || comparableProjectPath(canonicalizePhysicalPath(ev.projectRoot)) !== rootKey)) return false;
      return true;
    })
    .slice(0, limit);
}

export function appendFoxInboxEvent(
  input: Omit<FoxInboxEvent, "id" | "createdAt" | "read">,
): FoxInboxEvent {
  return withLockedFoxState((state) => {
    const now = Date.now();
    const newest = state.inbox[0];
    if (
      newest
      && !newest.read
      && newest.kind === input.kind
      && newest.sessionId === input.sessionId
      && newest.summary === input.summary
      && now - newest.createdAt < 10_000
    ) {
      return { result: { ...newest } };
    }
    const event: FoxInboxEvent = {
      id: randomUUID(),
      kind: input.kind,
      createdAt: now,
      read: false,
      ...(input.workerId ? { workerId: input.workerId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.hostId ? { hostId: input.hostId } : {}),
      ...(input.hostLabel ? { hostLabel: input.hostLabel } : {}),
      ...(input.projectRoot ? { projectRoot: input.projectRoot } : {}),
      ...(input.projectName ? { projectName: input.projectName } : {}),
      ...(input.branch !== undefined ? { branch: input.branch } : {}),
      ...(input.employeeId ? { employeeId: input.employeeId } : {}),
      ...(input.employeeName ? { employeeName: input.employeeName } : {}),
      ...(input.employeeSlug ? { employeeSlug: input.employeeSlug } : {}),
      title: input.title.slice(0, 160),
      summary: input.summary.slice(0, 800),
      ...(input.changedFiles ? { changedFiles: input.changedFiles.slice(0, 20) } : {}),
    };
    state.inbox = [event, ...state.inbox].slice(0, MAX_INBOX_EVENTS);
    return { next: state, result: { ...event } };
  });
}

export function markFoxInboxRead(ids?: string[] | "all"): { updated: number; unreadInboxCount: number } {
  return withLockedFoxState((state) => {
    const targetAll = ids === undefined || ids === "all";
    const idSet = targetAll ? null : new Set(ids);
    let updated = 0;
    state.inbox = state.inbox.map((ev) => {
      if (!ev.read && (targetAll || idSet?.has(ev.id))) {
        updated += 1;
        return { ...ev, read: true };
      }
      return ev;
    });
    const unreadInboxCount = state.inbox.filter((ev) => !ev.read).length;
    return updated > 0
      ? { next: state, result: { updated, unreadInboxCount } }
      : { result: { updated: 0, unreadInboxCount } };
  });
}

export function dismissFoxInboxEvent(id: string): boolean {
  return withLockedFoxState((state) => {
    const idx = state.inbox.findIndex((ev) => ev.id === id);
    if (idx < 0) return { result: false };
    state.inbox.splice(idx, 1);
    return { next: state, result: true };
  });
}

function resolveMissionWorkerIds(state: PersistedFoxState, sessions: SessionInfo[], mission: FoxMissionRecord): string[] {
  const ids = new Set<string>();
  for (const session of sessions) {
    if (session.parentSessionId === mission.sessionId) ids.add(session.id);
  }
  for (const worker of state.projectWorkers) {
    if (worker.status === "archived") continue;
    if (worker.missionId === mission.missionId || worker.parentSessionId === mission.sessionId) {
      ids.add(worker.sessionId);
    }
  }
  return [...ids];
}

function summarizeMissionsWithLiveLineage(
  state: PersistedFoxState,
  sessions: SessionInfo[],
  runningIds: Set<string>,
  awaitingIds: Set<string>,
): FoxMissionLiveSummary[] {
  return state.missions.map((mission) => {
    const workerIds = resolveMissionWorkerIds(state, sessions, mission);
    let runningWorkers = runningIds.has(mission.sessionId) ? 1 : 0;
    let awaitingAsks = awaitingIds.has(mission.sessionId) ? 1 : 0;
    for (const workerId of workerIds) {
      if (runningIds.has(workerId)) runningWorkers += 1;
      if (awaitingIds.has(workerId)) awaitingAsks += 1;
    }
    const pendingApprovals = state.approvals.filter(
      (approval) => approval.missionId === mission.missionId && approval.status === "pending",
    ).length;

    const visualState = deriveFoxDotVisualState({
      pendingApprovals,
      pendingAsks: awaitingAsks,
      errorCount: 0,
      runningCount: mission.status === "paused" ? 0 : runningWorkers,
      deliverableCount: mission.status === "completed" ? 1 : 0,
    });

    return {
      ...mission,
      runningWorkers,
      totalWorkers: workerIds.length,
      pendingApprovals,
      visualState,
    };
  });
}

export function summarizeEmployeesLive(
  state: PersistedFoxState,
  projectWorkers: FoxProjectWorkerLiveSummary[],
): FoxEmployeeLiveSummary[] {
  return state.roster.profiles.map((profile) => {
    const active = projectWorkers.filter(
      (w) =>
        w.employeeId === profile.id ||
        (!w.employeeId && w.employeeSlug === profile.persona.slug),
    );
    const unreadInboxCount = state.inbox.filter(
      (ev) => !ev.read && (ev.employeeId === profile.id || ev.employeeSlug === profile.persona.slug),
    ).length;
    const mem = readEmployeeMemory(profile.persona.slug);
    return {
      ...profile,
      activeWorkersCount: active.length,
      runningWorkersCount: active.filter((w) => w.running).length,
      unreadInboxCount,
      activeWorkers: active.slice(0, 12).map((w) => ({
        workerId: w.workerId,
        sessionId: w.sessionId,
        projectName: w.projectName,
        projectRoot: w.projectRoot,
        status: w.status,
        branch: w.branch,
        updatedAt: w.updatedAt,
      })),
      ...(mem.preview ? { memoryPreview: mem.preview } : {}),
    };
  });
}

export async function buildFoxStateSnapshot(): Promise<FoxStateSnapshot> {
  const state = readStateFromDisk();
  let sessions: SessionInfo[] = [];
  try {
    sessions = await listSessionsAllHosts();
  } catch {
    sessions = [];
  }

  const running = getRunningRpcSessions();
  const runningIds = new Set(running.map((item) => item.id));
  const awaitingIds = new Set(running.filter((item) => item.awaitingInput).map((item) => item.id));
  const exitedById = new Map(getExitedRpcSessions().map((item) => [item.id, item]));
  const labels = hostLabelMap();
  const agentToolsEnabled = readWebServerSettingsFromDisk().agentToolsEnabled;

  const pendingApprovals = state.approvals
    .filter((item) => item.status === "pending")
    .sort((a, b) => b.createdAt - a.createdAt);
  const recentApprovals = state.approvals
    .filter((item) => item.status !== "pending")
    .sort((a, b) => (b.resolvedAt ?? b.createdAt) - (a.resolvedAt ?? a.createdAt))
    .slice(0, MAX_RECENT_SNAPSHOT_APPROVALS);

  let unreadInboxCount = 0;
  for (const ev of state.inbox) {
    if (!ev.read) unreadInboxCount += 1;
  }

  const projectWorkers: FoxProjectWorkerLiveSummary[] = state.projectWorkers
    .filter((worker) => worker.status !== "archived")
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((worker) => {
      const isRunning = runningIds.has(worker.sessionId);
      const isAwaiting = awaitingIds.has(worker.sessionId);
      const exited = exitedById.get(worker.sessionId);
      const isErrored = worker.status === "error" || Boolean(exited && ((exited.code !== null && exited.code !== 0) || exited.signal !== null));
      const effectiveStatus: FoxProjectWorkerStatus = isAwaiting
        ? "needs_input"
        : isRunning
          ? "running"
          : worker.status === "running"
            ? (isErrored ? "error" : "idle")
            : worker.status;
      const unreadCount = state.inbox.filter(
        (ev) => !ev.read && (ev.workerId === worker.workerId || ev.sessionId === worker.sessionId),
      ).length;
      return {
        ...worker,
        status: effectiveStatus,
        hostLabel: labels.get(worker.hostId) ?? worker.hostId,
        running: isRunning,
        awaitingInput: isAwaiting,
        errored: isErrored,
        stalled: false,
        unreadCount,
      };
    });

  const employees = summarizeEmployeesLive(state, projectWorkers);

  return {
    primary: state.primary,
    workspaceDir: getFoxWorkspaceDir(),
    missions: summarizeMissionsWithLiveLineage(state, sessions, runningIds, awaitingIds),
    rules: state.rules,
    pendingApprovals,
    recentApprovals,
    agentToolsEnabled,
    nonSandboxNotice: true,
    projectWorkers,
    inbox: state.inbox.slice(0, MAX_SNAPSHOT_INBOX_EVENTS),
    unreadInboxCount,
    multiPersonaEnabled: state.roster.multiPersonaEnabled,
    employees,
  };
}

function extractMessageText(message: AgentMessage): string {
  if ("content" in message) {
    if (typeof message.content === "string") return message.content.trim().slice(0, 360);
    if (Array.isArray(message.content)) {
      const parts: string[] = [];
      for (const block of message.content) {
        if (isRecord(block) && block.type === "text" && typeof block.text === "string" && block.text.trim()) {
          parts.push(block.text.trim());
        }
      }
      return parts.join("\n").trim().slice(0, 360);
    }
  }
  if (message.role === "bashExecution") return `$ ${message.command}\n${message.output}`.trim().slice(0, 360);
  if (message.role === "pythonExecution") return `${message.code}\n${message.output}`.trim().slice(0, 360);
  return "";
}

async function readNativeSessionContextSafe(sessionId: string, hostId: string): Promise<{
  todoPhases: TodoPhase[];
  messages: AgentMessage[];
}> {
  let todoPhases: TodoPhase[] = [];
  let messages: AgentMessage[] = [];

  if (!sessionId || sessionId.startsWith("fox-mission:")) {
    return { todoPhases, messages };
  }

  const rpc = getRpcSession(sessionId);
  if (rpc?.isAlive()) {
    try {
      const state = (await rpc.send({ type: "get_state" })) as { todoPhases?: TodoPhase[] } | null;
      if (state && Array.isArray(state.todoPhases)) todoPhases = state.todoPhases;
    } catch {
      // fall back to persisted context below
    }
  }

  try {
    const host = getHost(hostId);
    if (host) {
      const ctx = await host.sessionOps.readContext(sessionId, undefined, {
        deferThinking: true,
        deferMedia: true,
        includePreCompaction: false,
        boundary: false,
        sync: null,
      });
      if (ctx.ok && isRecord(ctx.value) && isRecord(ctx.value.context)) {
        const sessionCtx = ctx.value.context;
        if (todoPhases.length === 0 && Array.isArray(sessionCtx.todoPhases)) {
          todoPhases = sessionCtx.todoPhases as TodoPhase[];
        }
        if (Array.isArray(sessionCtx.messages)) {
          messages = sessionCtx.messages as AgentMessage[];
        }
      }
    }
  } catch {
    // non-fatal for newly initialized or offline-host sessions
  }

  return { todoPhases, messages };
}

async function readChangedFilesSafe(hostId: string, cwd: string): Promise<string[]> {
  if (!cwd) return [];
  try {
    const host = getHost(hostId);
    if (!host) return [];
    const status = await host.workspaceOps.gitStatus(cwd);
    if (!status.ok) return [];
    return status.value.files.slice(0, 20).map((item) => item.filePath);
  } catch {
    return [];
  }
}

function hostLabelMap(): Map<string, string> {
  const labels = new Map<string, string>();
  try {
    for (const host of hostsSnapshot().hosts) {
      const label = host.id === LOCAL_HOST_ID && !host.label ? DEFAULT_LOCAL_LABEL : (host.label || host.id);
      labels.set(host.id, label);
    }
  } catch {
    labels.set(LOCAL_HOST_ID, DEFAULT_LOCAL_LABEL);
  }
  return labels;
}

export function recordFoxEvidence(
  missionId: string,
  input: {
    criterionId: string;
    criterionLabel: string;
    kind: FoxEvidenceKind;
    summary: string;
    command?: string;
    observedOutput?: string;
    artifactPath?: string;
    workerSessionId?: string;
    hostId?: string;
    cwd: string;
    boundGitSha: string | null;
    boundDirty?: boolean;
    status?: FoxCriterionStatus;
  },
): FoxEvidenceItem {
  const criterionLabel = input.criterionLabel.trim();
  const summary = input.summary.trim();
  const cwd = input.cwd.trim();
  if (!criterionLabel || !summary || !cwd) {
    throw new FoxStoreError(400, "invalid_evidence", "criterionLabel, summary, and cwd are required.");
  }

  return withLockedFoxState((state) => {
    const mission = state.missions.find((item) => item.missionId === missionId);
    if (!mission) throw new FoxStoreError(404, "mission_not_found", `Mission not found: ${missionId}`);

    const evidence: FoxEvidenceItem = {
      id: randomUUID(),
      missionId,
      criterionId: input.criterionId.trim() || randomUUID(),
      criterionLabel: criterionLabel.slice(0, 200),
      kind: input.kind,
      summary: summary.slice(0, 1000),
      ...(input.command?.trim() ? { command: input.command.trim().slice(0, 500) } : {}),
      ...(input.observedOutput?.trim() ? { observedOutput: input.observedOutput.trim().slice(0, 4000) } : {}),
      ...(input.artifactPath?.trim() ? { artifactPath: input.artifactPath.trim() } : {}),
      ...(input.workerSessionId?.trim() ? { workerSessionId: input.workerSessionId.trim() } : {}),
      hostId: input.hostId?.trim() || mission.hostId || LOCAL_HOST_ID,
      cwd: canonicalizePhysicalPath(cwd),
      boundGitSha: input.boundGitSha ? input.boundGitSha.trim() : null,
      ...(typeof input.boundDirty === "boolean" ? { boundDirty: input.boundDirty } : {}),
      capturedAt: Date.now(),
      status: input.status ?? "passed",
      humanCheckedOff: false,
    };
    state.evidence = [evidence, ...state.evidence];
    return { next: state, result: { ...evidence } };
  });
}

export async function setFoxEvidenceCheckOff(
  missionId: string,
  evidenceId: string,
  checkedOff: boolean,
): Promise<FoxEvidenceItem> {
  const preState = readStateFromDisk();
  const existing = preState.evidence.find((item) => item.missionId === missionId && item.id === evidenceId);
  if (!existing) throw new FoxStoreError(404, "evidence_not_found", `Evidence not found: ${evidenceId}`);

  let refreshedRepoState: FoxRepoGitState | null = null;
  if (checkedOff && existing.boundGitSha !== null) {
    refreshedRepoState = await probeGitRepoState(existing.hostId, existing.cwd);
    const [evaluated] = evaluateEvidenceStaleness([existing], [refreshedRepoState]);
    if (evaluated?.stale) {
      withLockedFoxState((state) => {
        const idx = state.evidence.findIndex((item) => item.missionId === missionId && item.id === evidenceId);
        if (idx >= 0) {
          state.evidence[idx] = {
            ...state.evidence[idx],
            stale: true,
            staleReason: evaluated.staleReason,
            status: "stale",
            humanCheckedOff: false,
            checkedOffAt: undefined,
          };
        }
        return { next: state, result: null };
      });
      throw new FoxStoreError(
        409,
        "stale_evidence",
        "Evidence is stale after repository changes and must be re-verified before sign-off.",
      );
    }
  }

  return withLockedFoxState((state) => {
    const idx = state.evidence.findIndex((item) => item.missionId === missionId && item.id === evidenceId);
    if (idx < 0) throw new FoxStoreError(404, "evidence_not_found", `Evidence not found: ${evidenceId}`);
    const current = state.evidence[idx];
    if (checkedOff && current.status !== "passed") {
      throw new FoxStoreError(409, "criterion_not_passed", `Cannot sign off non-passing criterion (${current.status}).`);
    }
    const updated: FoxEvidenceItem = {
      ...current,
      humanCheckedOff: checkedOff,
      ...(checkedOff ? { checkedOffAt: Date.now() } : { checkedOffAt: undefined }),
    };
    state.evidence[idx] = updated;
    return { next: state, result: { ...updated } };
  });
}

export async function stopFoxMission(missionId: string): Promise<{
  mission: FoxMissionRecord;
  abortedWorkers: string[];
  failedAborts: string[];
  sideEffectsNotice: true;
}> {
  let childIds: string[] = [];
  try {
    const sessions = await listSessionsAllHosts();
    const state = readStateFromDisk();
    const target = state.missions.find((m) => m.missionId === missionId);
    if (target) {
      childIds = resolveMissionWorkerIds(state, sessions, target);
    }
  } catch {
    childIds = [];
  }

  const mission = withLockedFoxState((state) => {
    const idx = state.missions.findIndex((item) => item.missionId === missionId);
    if (idx < 0) throw new FoxStoreError(404, "mission_not_found", `Mission not found: ${missionId}`);
    const current = state.missions[idx];

    getFoxTokenLedger().revokeForSession(current.sessionId);
    const now = Date.now();
    state.approvals = state.approvals.map((approval) =>
      approval.missionId === missionId && approval.status === "pending"
        ? { ...approval, status: "expired", resolvedAt: now }
        : approval,
    );

    const stopped: FoxMissionRecord = {
      ...current,
      status: current.status === "archived" ? "archived" : "paused",
      epoch: current.epoch + 1,
      updatedAt: now,
    };
    state.missions[idx] = stopped;
    return { next: state, result: { ...stopped } };
  });

  const targetSessionIds = [...new Set([mission.sessionId, ...childIds])];
  const abortedWorkers: string[] = [];
  const failedAborts: string[] = [];

  await Promise.all(
    targetSessionIds.map(async (id) => {
      if (id.startsWith("fox-mission:")) return;
      const rpc = getRpcSession(id);
      if (!rpc?.isAlive()) return;
      try {
        await rpc.send({ type: "abort" });
        abortedWorkers.push(id);
      } catch {
        failedAborts.push(id);
      }
    }),
  );

  return {
    mission,
    abortedWorkers,
    failedAborts,
    sideEffectsNotice: true,
  };
}

export async function buildMissionWorkbenchSnapshot(missionId: string): Promise<FoxMissionWorkbenchSnapshot> {
  const state = readStateFromDisk();
  const mission = state.missions.find((item) => item.missionId === missionId);
  if (!mission) throw new FoxStoreError(404, "mission_not_found", `Mission not found: ${missionId}`);

  let sessions: SessionInfo[] = [];
  try {
    sessions = await listSessionsAllHosts();
  } catch {
    sessions = [];
  }

  const running = getRunningRpcSessions();
  const runningIds = new Set(running.map((item) => item.id));
  const awaitingIds = new Set(running.filter((item) => item.awaitingInput).map((item) => item.id));
  const exitedById = new Map(getExitedRpcSessions().map((item) => [item.id, item]));
  const labels = hostLabelMap();

  const missionSummary = summarizeMissionsWithLiveLineage(state, sessions, runningIds, awaitingIds)
    .find((item) => item.missionId === missionId)!;

  const { todoPhases } = await readNativeSessionContextSafe(mission.sessionId, mission.hostId);

  const missionWorkerIds = new Set(resolveMissionWorkerIds(state, sessions, mission));
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  const bindingBySession = new Map(state.projectWorkers.map((worker) => [worker.sessionId, worker]));
  const workerDescriptors = [...missionWorkerIds].map((id) => ({
    sessionId: id,
    session: sessionById.get(id),
    binding: bindingBySession.get(id),
  }));
  const workers: FoxWorkerLiveSummary[] = await Promise.all(
    workerDescriptors.map(async ({ sessionId, session, binding }) => {
      const workerHostId = session?.hostId ?? binding?.hostId ?? LOCAL_HOST_ID;
      const workerCwd = session?.cwd ?? binding?.cwd ?? mission.cwd;
      const workerRunning = runningIds.has(sessionId);
      const workerAwaiting = awaitingIds.has(sessionId);
      const exited = exitedById.get(sessionId);
      const errored = binding?.status === "error" || Boolean(exited && ((exited.code !== null && exited.code !== 0) || exited.signal !== null));
      const [ctx, changedFiles] = await Promise.all([
        readNativeSessionContextSafe(sessionId, workerHostId),
        readChangedFilesSafe(workerHostId, workerCwd),
      ]);
      const lastMsg = [...ctx.messages].reverse().find((msg) => extractMessageText(msg).length > 0);
      const lastOutputPreview = lastMsg ? extractMessageText(lastMsg) : (session?.firstMessage || binding?.lastOutputPreview || "");
      const hasIncompleteTodo = ctx.todoPhases.some((phase) =>
        phase.tasks.some((task) => task.status === "in_progress" || task.status === "pending"),
      );

      return {
        sessionId,
        hostId: workerHostId,
        hostLabel: labels.get(workerHostId) ?? workerHostId,
        name: session?.name || binding?.projectName || session?.firstMessage || sessionId,
        cwd: workerCwd,
        running: workerRunning,
        awaitingInput: workerAwaiting,
        errored,
        stalled: !workerRunning && !errored && !workerAwaiting && hasIncompleteTodo,
        modified: session?.modified ?? new Date(binding?.updatedAt ?? Date.now()).toISOString(),
        lastOutputPreview,
        changedFiles,
        ...(binding ? {
          workerId: binding.workerId,
          projectRoot: binding.projectRoot,
          projectName: binding.projectName,
          lane: binding.lane,
          branch: binding.branch,
          isWorktree: binding.isWorktree,
          status: binding.status,
        } : {}),
      };
    }),
  );

  const missionEvidence = state.evidence.filter((item) => item.missionId === missionId);
  const uniqueTargets = new Map<string, { hostId: string; cwd: string }>();
  const addTarget = (hostId: string, cwd: string) => {
    const key = `${hostId}:${comparableProjectPath(cwd)}`;
    if (cwd && !uniqueTargets.has(key)) uniqueTargets.set(key, { hostId, cwd });
  };
  addTarget(mission.hostId, mission.cwd);
  for (const root of mission.workspaceRoots) addTarget(mission.hostId, root);
  for (const item of missionEvidence) addTarget(item.hostId, item.cwd);

  const repoStates = await Promise.all(
    [...uniqueTargets.values()].map((target) => probeGitRepoState(target.hostId, target.cwd)),
  );
  const evaluatedEvidence = evaluateEvidenceStaleness(missionEvidence, repoStates);

  const pendingApprovals = state.approvals.filter(
    (item) => item.missionId === missionId && item.status === "pending",
  ).length;
  const activeWorkers = workers.filter((w) => w.running).length;
  const pendingAsks = workers.filter((w) => w.awaitingInput).length + (awaitingIds.has(mission.sessionId) ? 1 : 0);

  const completionGate = evaluateCompletionGate({
    evidence: evaluatedEvidence,
    pendingApprovals,
    pendingAsks,
    activeWorkers,
  });

  return {
    mission: missionSummary,
    todoPhases,
    workers,
    repoStates,
    evidence: evaluatedEvidence,
    completionGate,
    coordinatorOnlyTokenDisclaimer: true,
  };
}

export async function completeFoxMission(missionId: string): Promise<FoxMissionRecord> {
  const snapshot = await buildMissionWorkbenchSnapshot(missionId);
  if (!snapshot.completionGate.canComplete) {
    throw new FoxStoreError(
      409,
      "completion_gate_blocked",
      snapshot.completionGate.blockers[0]?.message ?? "Mission completion is blocked by unmet acceptance gates.",
      { blockers: snapshot.completionGate.blockers },
    );
  }
  return updateFoxMission(missionId, { status: "completed" });
}

export async function buildWorkerLiveSnapshot(sessionId: string): Promise<FoxWorkerLiveSnapshot> {
  const state = readStateFromDisk();
  const binding = state.projectWorkers.find((w) => w.sessionId === sessionId || w.workerId === sessionId);
  const targetSessionId = binding?.sessionId ?? sessionId;

  let sessions: SessionInfo[] = [];
  try {
    sessions = await listSessionsAllHosts();
  } catch {
    sessions = [];
  }
  const running = getRunningRpcSessions();
  const runningEntry = running.find((item) => item.id === targetSessionId);
  const session = sessions.find((item) => item.id === targetSessionId);
  if (!session && !runningEntry && !binding) {
    throw new FoxStoreError(404, "worker_session_not_found", `Worker session not found: ${sessionId}`);
  }

  const hostId = session?.hostId ?? runningEntry?.hostId ?? binding?.hostId ?? LOCAL_HOST_ID;
  const cwd = session?.cwd ?? runningEntry?.cwd ?? binding?.cwd ?? "";
  const labels = hostLabelMap();

  const [ctx, changedFiles] = await Promise.all([
    readNativeSessionContextSafe(targetSessionId, hostId),
    readChangedFilesSafe(hostId, cwd),
  ]);

  const recentMessages = ctx.messages
    .map((msg) => ({
      role: msg.role,
      text: extractMessageText(msg),
      ...(typeof msg.timestamp === "number" ? { timestamp: msg.timestamp } : {}),
    }))
    .filter((entry) => entry.text.length > 0)
    .slice(-8);

  const unreadCount = binding
    ? state.inbox.filter((ev) => !ev.read && (ev.workerId === binding.workerId || ev.sessionId === binding.sessionId)).length
    : state.inbox.filter((ev) => !ev.read && ev.sessionId === targetSessionId).length;

  return {
    sessionId: targetSessionId,
    hostId,
    hostLabel: labels.get(hostId) ?? hostId,
    name: session?.name || binding?.projectName || session?.firstMessage || targetSessionId,
    cwd,
    running: Boolean(runningEntry),
    awaitingInput: Boolean(runningEntry?.awaitingInput),
    recentMessages,
    changedFiles,
    ...(binding ? {
      workerId: binding.workerId,
      projectRoot: binding.projectRoot,
      projectName: binding.projectName,
      lane: binding.lane,
      branch: binding.branch,
      isWorktree: binding.isWorktree,
      ...(binding.readOnly !== undefined ? { readOnly: binding.readOnly } : {}),
      ...(binding.employeeId ? { employeeId: binding.employeeId } : {}),
      ...(binding.employeeName ? { employeeName: binding.employeeName } : {}),
      ...(binding.employeeSlug ? { employeeSlug: binding.employeeSlug } : {}),
      status: binding.status,
      unreadCount,
    } : {}),
  };
}

function toSettingsSnapshot(state: PersistedFoxState, now = new Date()): FoxSettingsSnapshot {
  const activeAuthorizedMissionsCount = state.missions.filter((m) => m.status === "active").length;
  return {
    rules: state.rules,
    routines: state.routines,
    attention: { ...state.attention, quietHoursNeverBlockMissions: true },
    roster: state.roster,
    proactiveUsageToday: currentProactiveUsage(state.proactiveUsage, now),
    activeAuthorizedMissionsCount,
  };
}

export function getFoxSettingsSnapshot(): FoxSettingsSnapshot {
  return toSettingsSnapshot(readStateFromDisk());
}

export function updateFoxAttentionSettings(patch: {
  dailyProactiveCap?: number;
  transientRetryCap?: number;
  quietHours?: Partial<FoxQuietHoursConfig>;
}): FoxSettingsSnapshot {
  return withLockedFoxState((state) => {
    const nextAttention: FoxAttentionSettings = {
      ...state.attention,
      quietHours: { ...state.attention.quietHours },
      quietHoursNeverBlockMissions: true,
    };

    if (patch.dailyProactiveCap !== undefined) {
      if (typeof patch.dailyProactiveCap !== "number" || !Number.isFinite(patch.dailyProactiveCap)) {
        throw new FoxStoreError(400, "invalid_attention_cap", "dailyProactiveCap must be a finite number.");
      }
      nextAttention.dailyProactiveCap = Math.max(0, Math.min(20, Math.floor(patch.dailyProactiveCap)));
    }
    if (patch.transientRetryCap !== undefined) {
      if (typeof patch.transientRetryCap !== "number" || !Number.isFinite(patch.transientRetryCap)) {
        throw new FoxStoreError(400, "invalid_retry_cap", "transientRetryCap must be a finite number.");
      }
      nextAttention.transientRetryCap = Math.max(0, Math.min(5, Math.floor(patch.transientRetryCap)));
    }
    if (patch.quietHours) {
      if (typeof patch.quietHours.enabled === "boolean") {
        nextAttention.quietHours.enabled = patch.quietHours.enabled;
      }
      if (patch.quietHours.start !== undefined) {
        if (typeof patch.quietHours.start !== "string" || !isValidClockTime(patch.quietHours.start)) {
          throw new FoxStoreError(400, "invalid_quiet_hours_time", "quietHours.start must match HH:MM (24-hour).");
        }
        nextAttention.quietHours.start = patch.quietHours.start.trim();
      }
      if (patch.quietHours.end !== undefined) {
        if (typeof patch.quietHours.end !== "string" || !isValidClockTime(patch.quietHours.end)) {
          throw new FoxStoreError(400, "invalid_quiet_hours_time", "quietHours.end must match HH:MM (24-hour).");
        }
        nextAttention.quietHours.end = patch.quietHours.end.trim();
      }
    }

    state.attention = nextAttention;
    return { next: state, result: toSettingsSnapshot(state) };
  });
}

export function updateFoxRosterConfig(patch: {
  multiPersonaEnabled?: boolean;
  toggleProfile?: { id: string; enabled: boolean };
}): FoxSettingsSnapshot {
  return withLockedFoxState((state) => {
    const nextRoster: FoxRosterConfig = {
      multiPersonaEnabled: typeof patch.multiPersonaEnabled === "boolean"
        ? patch.multiPersonaEnabled
        : state.roster.multiPersonaEnabled,
      profiles: state.roster.profiles.map((profile) => {
        if (profile.id === "fox-coordinator") return { ...profile, enabled: true };
        if (patch.toggleProfile && profile.id === patch.toggleProfile.id) {
          return { ...profile, enabled: Boolean(patch.toggleProfile.enabled) };
        }
        return profile;
      }),
    };
    if (patch.toggleProfile && !nextRoster.profiles.some((p) => p.id === patch.toggleProfile?.id)) {
      throw new FoxStoreError(404, "roster_profile_not_found", `Roster profile not found: ${patch.toggleProfile.id}`);
    }
    state.roster = nextRoster;
    return { next: state, result: toSettingsSnapshot(state) };
  });
}

export function listFoxEmployees(): FoxRosterProfile[] {
  return readStateFromDisk().roster.profiles;
}

export function getFoxEmployee(idOrSlug: string): FoxRosterProfile | null {
  return resolveFoxEmployee(idOrSlug, readStateFromDisk().roster.profiles);
}

function normalizeStringArray(values: unknown, max = 32): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  const cleaned = [...new Set(
    values
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter(Boolean),
  )].slice(0, max);
  return cleaned;
}

export function hireFoxEmployee(input: {
  templateId?: string;
  name?: string;
  slug?: string;
  role?: string;
  category?: FoxEmployeeCategory;
  instructions?: string;
  defaultReadOnly?: boolean;
  defaultModel?: string;
  ompAgentName?: string;
  boundSkills?: string[];
  allowedProjects?: string[];
  accentToken?: string;
  avatarVariant?: string;
  hiredBy?: "auto" | "manual";
}): { employee: FoxRosterProfile; settings: FoxSettingsSnapshot } {
  const tpl = input.templateId ? getFoxEmployeeTemplate(input.templateId) : null;
  if (input.templateId && !tpl) {
    throw new FoxStoreError(404, "employee_template_not_found", `Unknown employee template: ${input.templateId}`);
  }

  const name = (input.name?.trim() || tpl?.name || "").slice(0, 80);
  const rawSlug = input.slug?.trim() || tpl?.slug || name;
  const slug = sanitizeEmployeeSlug(rawSlug);
  const role = (input.role?.trim() || tpl?.role || "").slice(0, 240);
  if (!name || !role) {
    throw new FoxStoreError(400, "invalid_employee", "Employee name and role are required.");
  }
  if (slug === "fox") {
    throw new FoxStoreError(400, "reserved_employee_slug", "The slug 'fox' is reserved for Primary FOX.");
  }

  const now = Date.now();
  return withLockedFoxState((state) => {
    const existingBySlug = state.roster.profiles.find(
      (p) => p.persona.slug.toLowerCase() === slug,
    );
    if (existingBySlug) {
      // If a built-in template profile was disabled (e.g. fox-reviewer or fox-ops), hiring re-enables & updates it cleanly.
      if (existingBySlug.builtIn && !existingBySlug.enabled) {
        const reactivated: FoxRosterProfile = {
          ...existingBySlug,
          enabled: true,
          name,
          role,
          defaultReadOnly: input.defaultReadOnly ?? tpl?.defaultReadOnly ?? existingBySlug.defaultReadOnly,
          ...(input.category ?? tpl?.category ? { category: input.category ?? tpl?.category } : {}),
          ...(input.instructions !== undefined || tpl?.instructions ? { instructions: (input.instructions ?? tpl?.instructions ?? "").slice(0, 4000) } : {}),
          ...(input.defaultModel !== undefined ? { defaultModel: input.defaultModel.trim() || undefined } : {}),
          ...(input.ompAgentName !== undefined ? { ompAgentName: input.ompAgentName.trim() || undefined } : {}),
          ...(input.boundSkills !== undefined || tpl?.boundSkills ? { boundSkills: normalizeStringArray(input.boundSkills) ?? tpl?.boundSkills } : {}),
          ...(input.allowedProjects !== undefined ? { allowedProjects: normalizeStringArray(input.allowedProjects) } : {}),
          memoryBank: existingBySlug.memoryBank ?? `employee:${slug}`,
          hiredBy: input.hiredBy ?? "manual",
          hiredAt: existingBySlug.hiredAt ?? now,
          updatedAt: now,
        };
        state.roster = {
          multiPersonaEnabled: true,
          profiles: state.roster.profiles.map((p) => (p.id === existingBySlug.id ? reactivated : p)),
        };
        ensureEmployeeMemoryFile(reactivated);
        return { next: state, result: { employee: reactivated, settings: toSettingsSnapshot(state) } };
      }
      throw new FoxStoreError(409, "employee_slug_exists", `An AI employee with @${slug} is already hired.`);
    }

    const baseId = `emp-${slug}`;
    const uniqueId = state.roster.profiles.some((p) => p.id === baseId)
      ? `${baseId}-${randomUUID().slice(0, 4)}`
      : baseId;

    const employee: FoxRosterProfile = {
      id: uniqueId,
      name,
      role,
      persona: {
        slug,
        accentToken: input.accentToken?.trim() || tpl?.accentToken || "--accent",
        avatarVariant: input.avatarVariant?.trim() || tpl?.avatarVariant || "user",
      },
      defaultReadOnly: input.defaultReadOnly ?? tpl?.defaultReadOnly ?? false,
      enabled: true,
      builtIn: false,
      category: input.category ?? tpl?.category ?? "custom",
      ...(input.instructions !== undefined || tpl?.instructions
        ? { instructions: (input.instructions ?? tpl?.instructions ?? "").trim().slice(0, 4000) }
        : {}),
      ...(input.defaultModel?.trim() ? { defaultModel: input.defaultModel.trim() } : {}),
      ...(input.ompAgentName?.trim() ? { ompAgentName: input.ompAgentName.trim() } : {}),
      boundSkills: normalizeStringArray(input.boundSkills) ?? tpl?.boundSkills ?? [],
      ...(input.allowedProjects ? { allowedProjects: normalizeStringArray(input.allowedProjects) } : {}),
      memoryBank: `employee:${slug}`,
      hiredBy: input.hiredBy ?? "manual",
      hiredAt: now,
      updatedAt: now,
    };

    ensureEmployeeMemoryFile(employee);
    state.roster = {
      multiPersonaEnabled: true,
      profiles: [...state.roster.profiles, employee],
    };
    return { next: state, result: { employee, settings: toSettingsSnapshot(state) } };
  });
}

export function updateFoxEmployee(
  id: string,
  patch: {
    name?: string;
    role?: string;
    category?: FoxEmployeeCategory;
    instructions?: string;
    defaultReadOnly?: boolean;
    defaultModel?: string | null;
    ompAgentName?: string | null;
    boundSkills?: string[];
    allowedProjects?: string[];
    enabled?: boolean;
    accentToken?: string;
    avatarVariant?: string;
  },
): { employee: FoxRosterProfile; settings: FoxSettingsSnapshot } {
  return withLockedFoxState((state) => {
    const idx = state.roster.profiles.findIndex(
      (p) => p.id === id || p.persona.slug.toLowerCase() === id.replace(/^@+/, "").toLowerCase(),
    );
    if (idx < 0) {
      throw new FoxStoreError(404, "employee_not_found", `Employee not found: ${id}`);
    }
    const current = state.roster.profiles[idx];
    const nextEnabled =
      current.id === "fox-coordinator"
        ? true
        : typeof patch.enabled === "boolean"
          ? patch.enabled
          : current.enabled;
    const updated: FoxRosterProfile = {
      ...current,
      name: typeof patch.name === "string" && patch.name.trim() ? patch.name.trim().slice(0, 80) : current.name,
      role: typeof patch.role === "string" && patch.role.trim() ? patch.role.trim().slice(0, 240) : current.role,
      enabled: nextEnabled,
      defaultReadOnly: typeof patch.defaultReadOnly === "boolean" ? patch.defaultReadOnly : current.defaultReadOnly,
      ...(patch.category ? { category: patch.category } : {}),
      ...(typeof patch.instructions === "string" ? { instructions: patch.instructions.trim().slice(0, 4000) } : {}),
      ...(patch.defaultModel === null
        ? { defaultModel: undefined }
        : typeof patch.defaultModel === "string"
          ? { defaultModel: patch.defaultModel.trim() || undefined }
          : {}),
      ...(patch.ompAgentName === null
        ? { ompAgentName: undefined }
        : typeof patch.ompAgentName === "string"
          ? { ompAgentName: patch.ompAgentName.trim() || undefined }
          : {}),
      ...(patch.boundSkills !== undefined ? { boundSkills: normalizeStringArray(patch.boundSkills) } : {}),
      ...(patch.allowedProjects !== undefined ? { allowedProjects: normalizeStringArray(patch.allowedProjects) } : {}),
      persona: {
        ...current.persona,
        ...(patch.accentToken?.trim() ? { accentToken: patch.accentToken.trim() } : {}),
        ...(patch.avatarVariant?.trim() ? { avatarVariant: patch.avatarVariant.trim() } : {}),
      },
      updatedAt: Date.now(),
    };
    state.roster = {
      ...state.roster,
      profiles: state.roster.profiles.map((p, i) => (i === idx ? updated : p)),
    };
    ensureEmployeeMemoryFile(updated);
    return { next: state, result: { employee: updated, settings: toSettingsSnapshot(state) } };
  });
}

export function fireFoxEmployee(id: string): {
  removed: boolean;
  disabledOnly?: boolean;
  archivedWorkers: number;
  settings: FoxSettingsSnapshot;
} {
  return withLockedFoxState<{
    removed: boolean;
    disabledOnly?: boolean;
    archivedWorkers: number;
    settings: FoxSettingsSnapshot;
  }>((state) => {
    const idx = state.roster.profiles.findIndex(
      (p) => p.id === id || p.persona.slug.toLowerCase() === id.replace(/^@+/, "").toLowerCase(),
    );
    if (idx < 0) {
      throw new FoxStoreError(404, "employee_not_found", `Employee not found: ${id}`);
    }
    const target = state.roster.profiles[idx];
    if (target.id === "fox-coordinator") {
      throw new FoxStoreError(400, "coordinator_protected", "Primary FOX cannot be fired.");
    }

    const now = Date.now();
    let archivedWorkers = 0;
    state.projectWorkers = state.projectWorkers.map((w) => {
      if (
        w.status !== "archived" &&
        (w.employeeId === target.id || w.employeeSlug === target.persona.slug)
      ) {
        archivedWorkers += 1;
        return { ...w, status: "archived", archivedAt: now, updatedAt: now };
      }
      return w;
    });

    if (target.builtIn) {
      state.roster = {
        ...state.roster,
        profiles: state.roster.profiles.map((p, i) =>
          i === idx ? { ...p, enabled: false, updatedAt: now } : p,
        ),
      };
      return {
        next: state,
        result: {
          removed: false,
          disabledOnly: true,
          archivedWorkers,
          settings: toSettingsSnapshot(state),
        },
      };
    }

    state.roster = {
      ...state.roster,
      profiles: state.roster.profiles.filter((_, i) => i !== idx),
    };
    return {
      next: state,
      result: {
        removed: true,
        archivedWorkers,
        settings: toSettingsSnapshot(state),
      },
    };
  });
}

export function listFoxRoutines(): FoxRoutineRecord[] {
  return readStateFromDisk().routines;
}

export function createFoxRoutine(input: {
  name: string;
  instruction: string;
  template?: FoxRoutineTemplateId;
  trigger?: FoxRoutineTrigger;
  enabled?: boolean;
}): FoxRoutineRecord {
  const name = input.name.trim();
  const instruction = input.instruction.trim();
  if (!name || !instruction) {
    throw new FoxStoreError(400, "invalid_routine", "Routine name and read-only instruction are required.");
  }
  const now = Date.now();
  const routine: FoxRoutineRecord = {
    id: `routine-${randomUUID()}`,
    template: input.template ?? "custom",
    name: name.slice(0, 120),
    instruction: instruction.slice(0, 1000),
    enabled: input.enabled !== false,
    tier: "tier1_readonly",
    trigger: input.trigger ?? { kind: "schedule", timeOfDay: "09:00", weekdaysOnly: true },
    createdAt: now,
    updatedAt: now,
  };
  return withLockedFoxState((state) => {
    state.routines = [...state.routines, routine];
    return { next: state, result: routine };
  });
}

export function updateFoxRoutine(
  id: string,
  patch: {
    name?: string;
    instruction?: string;
    enabled?: boolean;
    trigger?: FoxRoutineTrigger;
  },
): FoxRoutineRecord {
  return withLockedFoxState((state) => {
    const idx = state.routines.findIndex((item) => item.id === id);
    if (idx < 0) throw new FoxStoreError(404, "routine_not_found", `Routine not found: ${id}`);
    const current = state.routines[idx];
    const next: FoxRoutineRecord = {
      ...current,
      name: typeof patch.name === "string" && patch.name.trim() ? patch.name.trim().slice(0, 120) : current.name,
      instruction:
        typeof patch.instruction === "string" && patch.instruction.trim()
          ? patch.instruction.trim().slice(0, 1000)
          : current.instruction,
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
      trigger: patch.trigger ?? current.trigger,
      tier: "tier1_readonly",
      updatedAt: Date.now(),
    };
    state.routines[idx] = next;
    return { next: state, result: next };
  });
}

export function deleteFoxRoutine(id: string): boolean {
  return withLockedFoxState((state) => {
    const target = state.routines.find((item) => item.id === id);
    if (!target) return { result: false };
    if (target.template !== "custom") {
      throw new FoxStoreError(400, "builtin_routine_protected", "Built-in routines cannot be deleted; disable them instead.");
    }
    state.routines = state.routines.filter((item) => item.id !== id);
    return { next: state, result: true };
  });
}

export async function executeFoxRoutine(
  id: string,
  options?: {
    manual?: boolean;
    now?: Date;
    collectBriefing?: () => Promise<FoxBriefingSnapshot>;
    collectMemoryHealth?: () => OmpMemoryDistillHealthSummary;
  },
): Promise<{
  routine: FoxRoutineRecord;
  result: FoxRoutineRunResult;
  settings: FoxSettingsSnapshot;
}> {
  const preState = readStateFromDisk();
  const routine = preState.routines.find((item) => item.id === id);
  if (!routine) throw new FoxStoreError(404, "routine_not_found", `Routine not found: ${id}`);

  const now = options?.now ?? new Date();
  const usageBefore = currentProactiveUsage(preState.proactiveUsage, now);
  const execution = await executeReadOnlyRoutineScan({
    routine,
    attention: preState.attention,
    sentToday: usageBefore.sentCount,
    manual: options?.manual,
    now,
    collectBriefing: options?.collectBriefing,
    collectMemoryHealth: options?.collectMemoryHealth,
  });

  return withLockedFoxState((state) => {
    const idx = state.routines.findIndex((item) => item.id === id);
    if (idx < 0) throw new FoxStoreError(404, "routine_not_found", `Routine not found: ${id}`);

    const usage = { ...currentProactiveUsage(state.proactiveUsage, now) };
    usage.transientRetriesUsed += execution.transientRetriesUsed;
    if (execution.consumedQuota) usage.sentCount += 1;
    if (execution.suppressedReason === "quiet_hours") usage.suppressedQuietCount += 1;
    if (execution.suppressedReason === "daily_cap") usage.suppressedBudgetCount += 1;
    state.proactiveUsage = usage;

    const updatedRoutine: FoxRoutineRecord = {
      ...state.routines[idx],
      tier: "tier1_readonly",
      lastRunAt: execution.result.executedAt,
      lastRunSummary: execution.result.summary,
      lastRunStatus: execution.result.status,
      updatedAt: Date.now(),
    };
    state.routines[idx] = updatedRoutine;

    return {
      next: state,
      result: {
        routine: updatedRoutine,
        result: {
          ...execution.result,
          proactiveQuotaUsedToday: usage.sentCount,
        },
        settings: toSettingsSnapshot(state, now),
      },
    };
  });
}
