import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LOCAL_HOST_ID } from "../hosts/registry";
import { listSessionsAllHosts } from "../hosts/session-index";
import { getAgentDir } from "../omp/paths";
import { getRunningRpcSessions } from "../rpc-manager";
import type { SessionInfo } from "../types";
import { isRecord } from "../type-guards";
import { readWebServerSettingsFromDisk } from "../web-settings";
import {
  canonicalizePhysicalPath,
  evaluateFoxActionPolicy,
  getFoxTokenLedger,
  type ActiveMutatingWriter,
  type FoxPolicyDecision,
} from "./policy";
import { deriveFoxDotVisualState } from "./presence";
import {
  FOX_ACTION_KINDS,
  type FoxActionKind,
  type FoxApprovalDecision,
  type FoxApprovalRequest,
  type FoxCustomRule,
  type FoxEntityKind,
  type FoxMissionBudget,
  type FoxMissionLiveSummary,
  type FoxMissionRecord,
  type FoxMissionStatus,
  type FoxPersona,
  type FoxPrimaryPointer,
  type FoxRuleScope,
  type FoxStateSnapshot,
} from "./types";

const MAX_RESOLVED_APPROVALS = 80;
const MAX_RECENT_SNAPSHOT_APPROVALS = 30;
const MAX_DENY_REASON_CHARS = 500;

export class FoxStoreError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "FoxStoreError";
    this.status = status;
    this.code = code;
  }
}

interface PersistedFoxState {
  version: 1;
  primary: FoxPrimaryPointer;
  missions: FoxMissionRecord[];
  rules: FoxCustomRule[];
  approvals: FoxApprovalRequest[];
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

  return {
    version: 1,
    primary,
    missions: Array.isArray(raw.missions) ? (raw.missions as FoxMissionRecord[]) : [],
    rules: Array.isArray(raw.rules) ? (raw.rules as FoxCustomRule[]) : [],
    approvals: Array.isArray(raw.approvals) ? (raw.approvals as FoxApprovalRequest[]) : [],
  };
}

function readStateFromDisk(): PersistedFoxState {
  const path = foxStatePath();
  if (!existsSync(path)) return emptyState();
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    return normalizePersistedState(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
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

function summarizeMissionsWithLiveLineage(
  state: PersistedFoxState,
  sessions: SessionInfo[],
  runningIds: Set<string>,
  awaitingIds: Set<string>,
): FoxMissionLiveSummary[] {
  return state.missions.map((mission) => {
    const workers = sessions.filter((session) => session.parentSessionId === mission.sessionId);
    let runningWorkers = runningIds.has(mission.sessionId) ? 1 : 0;
    let awaitingAsks = awaitingIds.has(mission.sessionId) ? 1 : 0;
    for (const worker of workers) {
      if (runningIds.has(worker.id)) runningWorkers += 1;
      if (awaitingIds.has(worker.id)) awaitingAsks += 1;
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
      totalWorkers: workers.length,
      pendingApprovals,
      visualState,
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
  const agentToolsEnabled = readWebServerSettingsFromDisk().agentToolsEnabled;

  const pendingApprovals = state.approvals
    .filter((item) => item.status === "pending")
    .sort((a, b) => b.createdAt - a.createdAt);
  const recentApprovals = state.approvals
    .filter((item) => item.status !== "pending")
    .sort((a, b) => (b.resolvedAt ?? b.createdAt) - (a.resolvedAt ?? a.createdAt))
    .slice(0, MAX_RECENT_SNAPSHOT_APPROVALS);

  return {
    primary: state.primary,
    missions: summarizeMissionsWithLiveLineage(state, sessions, runningIds, awaitingIds),
    rules: state.rules,
    pendingApprovals,
    recentApprovals,
    agentToolsEnabled,
    nonSandboxNotice: true,
  };
}
