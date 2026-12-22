import type { TodoPhase } from "../pi-types";
import { isRecord } from "../type-guards";

/** Five-state state machine for Living Fox Dot (fox-v2-design.md §2.2). */
export type FoxDotVisualState = "idle" | "reading" | "working" | "attention" | "done";

export type FoxEntityKind = "primary" | "mission";

/** Forward-compatible multi-role persona descriptor reserved for v2.5 Roster. */
export interface FoxPersona {
  slug: string;
  accentToken?: string;
  avatarVariant?: string;
}

/** Shared presence summary for Primary FOX and Topic Missions (fox-v2-design.md §3.2). */
export interface FoxPresenceSummary {
  entityId: string;
  kind: FoxEntityKind;
  /** Associated primary OMP session id (aggregates child workers via parentSession). */
  sessionId: string;
  hostId: string;
  title: string;
  /** Compact one-line dynamic summary, e.g. "2 running" or "Pending approval". */
  statusLine: string;
  updatedAt: string;
  visualState: FoxDotVisualState;
  runningWorkers: number;
  pendingApprovals: number;
  pendingAsks: number;
  awaitingSignOff: boolean;
  persona?: FoxPersona;
}

export type FoxBriefingItemKind = "deliverable" | "attention" | "error";

export interface FoxBriefingItem {
  id: string;
  kind: FoxBriefingItemKind;
  sessionId: string;
  hostId: string;
  hostLabel: string;
  sessionName: string;
  cwd: string;
  summary: string;
  detail?: string;
  at: number;
  requestId?: string;
}

export interface FoxBriefingHostStatus {
  hostId: string;
  label: string;
  status: string;
  online: boolean;
  sessionCount: number;
}

export interface FoxBriefingSnapshot {
  generatedAt: number;
  partial: boolean;
  offlineHosts: Array<{ hostId: string; label: string; status: string }>;
  hosts: FoxBriefingHostStatus[];
  counts: {
    totalSessions: number;
    running: number;
    awaitingInput: number;
    deliverables: number;
    errors: number;
    suppressedTransientErrors: number;
  };
  items: FoxBriefingItem[];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isBriefingItem(value: unknown): value is FoxBriefingItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string"
    && (value.kind === "deliverable" || value.kind === "attention" || value.kind === "error")
    && typeof value.sessionId === "string"
    && typeof value.hostId === "string"
    && typeof value.hostLabel === "string"
    && typeof value.sessionName === "string"
    && typeof value.cwd === "string"
    && typeof value.summary === "string"
    && (value.detail === undefined || typeof value.detail === "string")
    && isFiniteNumber(value.at)
    && (value.requestId === undefined || typeof value.requestId === "string")
  );
}

function isBriefingHostStatus(value: unknown): value is FoxBriefingHostStatus {
  if (!isRecord(value)) return false;
  return (
    typeof value.hostId === "string"
    && typeof value.label === "string"
    && typeof value.status === "string"
    && typeof value.online === "boolean"
    && isFiniteNumber(value.sessionCount)
  );
}

function isOfflineHost(value: unknown): value is { hostId: string; label: string; status: string } {
  if (!isRecord(value)) return false;
  return typeof value.hostId === "string" && typeof value.label === "string" && typeof value.status === "string";
}

/** Validate untrusted JSON responses for `GET /api/fox/briefing`. */
export function isFoxBriefingSnapshot(value: unknown): value is FoxBriefingSnapshot {
  if (!isRecord(value)) return false;
  if (!isFiniteNumber(value.generatedAt) || typeof value.partial !== "boolean") return false;
  if (!Array.isArray(value.offlineHosts) || !value.offlineHosts.every(isOfflineHost)) return false;
  if (!Array.isArray(value.hosts) || !value.hosts.every(isBriefingHostStatus)) return false;
  if (!isRecord(value.counts)) return false;
  const { counts } = value;
  if (
    !isFiniteNumber(counts.totalSessions)
    || !isFiniteNumber(counts.running)
    || !isFiniteNumber(counts.awaitingInput)
    || !isFiniteNumber(counts.deliverables)
    || !isFiniteNumber(counts.errors)
    || !isFiniteNumber(counts.suppressedTransientErrors)
  ) {
    return false;
  }
  return Array.isArray(value.items) && value.items.every(isBriefingItem);
}

export type FoxMissionStatus = "active" | "paused" | "completed" | "archived";

export interface FoxMissionBudget {
  maxConcurrentWorkers: number;
  maxDispatches: number;
  dispatchesUsed: number;
  maxReworkPerItem: number;
}

export interface FoxMissionRecord {
  missionId: string;
  title: string;
  objective: string;
  sessionId: string;
  hostId: string;
  cwd: string;
  workspaceRoots: string[];
  status: FoxMissionStatus;
  epoch: number;
  budget: FoxMissionBudget;
  persona?: FoxPersona;
  createdAt: number;
  updatedAt: number;
}

export interface FoxPrimaryPointer {
  sessionId: string | null;
  hostId: string;
  cwd: string | null;
  epoch: number;
  updatedAt: number;
}

export type FoxActionKind =
  | "file_write"
  | "create_worktree"
  | "run_mutating_command"
  | "git_commit"
  | "git_push"
  | "dispatch_worker";

export const FOX_ACTION_KINDS: readonly FoxActionKind[] = [
  "file_write",
  "create_worktree",
  "run_mutating_command",
  "git_commit",
  "git_push",
  "dispatch_worker",
];

export type FoxRuleScope =
  | { kind: "mission"; missionId: string }
  | { kind: "workspace"; canonicalRoot: string; hostId: string }
  | { kind: "global" };

export interface FoxCustomRule {
  id: string;
  label: string;
  effect: "allow" | "read_only_lock";
  actions: FoxActionKind[];
  scope: FoxRuleScope;
  enabled: boolean;
  createdAt: number;
  source: "approval_card" | "settings" | "manual";
}

export type FoxApprovalStatus = "pending" | "approved_once" | "approved_rule" | "denied" | "expired";

export type FoxApprovalDecision = "allow_once" | "always_allow" | "deny";

export interface FoxApprovalRequest {
  id: string;
  entityKind: FoxEntityKind;
  missionId: string | null;
  sessionId: string;
  workerSessionId?: string;
  hostId: string;
  hostLabel: string;
  intentSummary: string;
  action: FoxActionKind;
  canonicalTargetPath: string;
  requestedPath: string;
  paramsDigest: string;
  sessionEpoch: number;
  riskNotes: string[];
  status: FoxApprovalStatus;
  createdAt: number;
  resolvedAt?: number;
  denyReason?: string;
  createdRuleId?: string;
  ruleScopeKind?: "mission" | "workspace";
}

export interface FoxMissionLiveSummary extends FoxMissionRecord {
  runningWorkers: number;
  totalWorkers: number;
  pendingApprovals: number;
  visualState: FoxDotVisualState;
}

export type FoxProjectWorkerStatus = "running" | "idle" | "needs_input" | "error" | "archived";

export interface FoxProjectWorkerBinding {
  workerId: string;
  parentSessionId: string | null;
  missionId: string | null;
  projectRoot: string;
  projectName: string;
  hostId: string;
  lane: string;
  sessionId: string;
  cwd: string;
  branch: string | null;
  isWorktree: boolean;
  readOnly?: boolean;
  taskSummary: string;
  status: FoxProjectWorkerStatus;
  lastOutputPreview: string;
  changedFiles: string[];
  employeeId?: string;
  employeeName?: string;
  employeeSlug?: string;
  lastHeadSha?: string | null;
  handoffFrom?: string;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
}

export interface FoxProjectWorkerLiveSummary extends FoxProjectWorkerBinding {
  hostLabel: string;
  running: boolean;
  awaitingInput: boolean;
  errored: boolean;
  stalled: boolean;
  unreadCount: number;
}

export type FoxInboxEventKind = "completed" | "needs_input" | "error" | "routine";

export interface FoxInboxEvent {
  id: string;
  kind: FoxInboxEventKind;
  createdAt: number;
  read: boolean;
  workerId?: string;
  sessionId?: string;
  hostId?: string;
  hostLabel?: string;
  projectRoot?: string;
  projectName?: string;
  branch?: string | null;
  employeeId?: string;
  employeeName?: string;
  employeeSlug?: string;
  title: string;
  summary: string;
  changedFiles?: string[];
}

export interface FoxStateSnapshot {
  primary: FoxPrimaryPointer;
  workspaceDir?: string;
  missions: FoxMissionLiveSummary[];
  rules: FoxCustomRule[];
  pendingApprovals: FoxApprovalRequest[];
  recentApprovals: FoxApprovalRequest[];
  agentToolsEnabled: boolean;
  nonSandboxNotice: true;
  projectWorkers?: FoxProjectWorkerLiveSummary[];
  inbox?: FoxInboxEvent[];
  unreadInboxCount?: number;
  multiPersonaEnabled?: boolean;
  employees?: FoxEmployeeLiveSummary[];
}

export function isFoxActionKind(value: unknown): value is FoxActionKind {
  return typeof value === "string" && (FOX_ACTION_KINDS as readonly string[]).includes(value);
}

function isVisualState(value: unknown): value is FoxDotVisualState {
  return value === "idle" || value === "reading" || value === "working" || value === "attention" || value === "done";
}

function isPrimaryPointer(value: unknown): value is FoxPrimaryPointer {
  if (!isRecord(value)) return false;
  return (
    (value.sessionId === null || typeof value.sessionId === "string")
    && typeof value.hostId === "string"
    && (value.cwd === null || typeof value.cwd === "string")
    && isFiniteNumber(value.epoch)
    && isFiniteNumber(value.updatedAt)
  );
}

function isMissionSummary(value: unknown): value is FoxMissionLiveSummary {
  if (!isRecord(value)) return false;
  return (
    typeof value.missionId === "string"
    && typeof value.title === "string"
    && typeof value.objective === "string"
    && typeof value.sessionId === "string"
    && typeof value.hostId === "string"
    && typeof value.cwd === "string"
    && Array.isArray(value.workspaceRoots)
    && (value.status === "active" || value.status === "paused" || value.status === "completed" || value.status === "archived")
    && isFiniteNumber(value.epoch)
    && isRecord(value.budget)
    && isFiniteNumber(value.runningWorkers)
    && isFiniteNumber(value.totalWorkers)
    && isFiniteNumber(value.pendingApprovals)
    && isVisualState(value.visualState)
  );
}

function isCustomRule(value: unknown): value is FoxCustomRule {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string"
    && typeof value.label === "string"
    && (value.effect === "allow" || value.effect === "read_only_lock")
    && Array.isArray(value.actions)
    && value.actions.every(isFoxActionKind)
    && isRecord(value.scope)
    && typeof value.enabled === "boolean"
    && isFiniteNumber(value.createdAt)
  );
}

function isApprovalRequest(value: unknown): value is FoxApprovalRequest {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string"
    && (value.entityKind === "primary" || value.entityKind === "mission")
    && (value.missionId === null || typeof value.missionId === "string")
    && typeof value.sessionId === "string"
    && typeof value.hostId === "string"
    && typeof value.hostLabel === "string"
    && typeof value.intentSummary === "string"
    && isFoxActionKind(value.action)
    && typeof value.canonicalTargetPath === "string"
    && typeof value.requestedPath === "string"
    && typeof value.paramsDigest === "string"
    && isFiniteNumber(value.sessionEpoch)
    && Array.isArray(value.riskNotes)
    && (value.status === "pending" || value.status === "approved_once" || value.status === "approved_rule" || value.status === "denied" || value.status === "expired")
    && isFiniteNumber(value.createdAt)
  );
}

function isProjectWorkerStatus(value: unknown): value is FoxProjectWorkerStatus {
  return value === "running" || value === "idle" || value === "needs_input" || value === "error" || value === "archived";
}

function isProjectWorkerLiveSummary(value: unknown): value is FoxProjectWorkerLiveSummary {
  if (!isRecord(value)) return false;
  return (
    typeof value.workerId === "string"
    && (value.parentSessionId === null || typeof value.parentSessionId === "string")
    && (value.missionId === null || typeof value.missionId === "string")
    && typeof value.projectRoot === "string"
    && typeof value.projectName === "string"
    && typeof value.hostId === "string"
    && typeof value.hostLabel === "string"
    && typeof value.lane === "string"
    && typeof value.sessionId === "string"
    && typeof value.cwd === "string"
    && (value.branch === null || typeof value.branch === "string")
    && typeof value.isWorktree === "boolean"
    && (value.readOnly === undefined || typeof value.readOnly === "boolean")
    && typeof value.taskSummary === "string"
    && isProjectWorkerStatus(value.status)
    && typeof value.lastOutputPreview === "string"
    && Array.isArray(value.changedFiles)
    && typeof value.running === "boolean"
    && typeof value.awaitingInput === "boolean"
    && typeof value.errored === "boolean"
    && typeof value.stalled === "boolean"
    && isFiniteNumber(value.unreadCount)
    && isFiniteNumber(value.createdAt)
    && isFiniteNumber(value.updatedAt)
  );
}

function isInboxEvent(value: unknown): value is FoxInboxEvent {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string"
    && (value.kind === "completed" || value.kind === "needs_input" || value.kind === "error" || value.kind === "routine")
    && isFiniteNumber(value.createdAt)
    && typeof value.read === "boolean"
    && typeof value.title === "string"
    && typeof value.summary === "string"
    && (value.changedFiles === undefined || Array.isArray(value.changedFiles))
  );
}

/** Validate untrusted JSON responses for `GET /api/fox/state`. */
export function isFoxStateSnapshot(value: unknown): value is FoxStateSnapshot {
  if (!isRecord(value)) return false;
  return (
    isPrimaryPointer(value.primary)
    && (value.workspaceDir === undefined || typeof value.workspaceDir === "string")
    && Array.isArray(value.missions) && value.missions.every(isMissionSummary)
    && Array.isArray(value.rules) && value.rules.every(isCustomRule)
    && Array.isArray(value.pendingApprovals) && value.pendingApprovals.every(isApprovalRequest)
    && Array.isArray(value.recentApprovals) && value.recentApprovals.every(isApprovalRequest)
    && typeof value.agentToolsEnabled === "boolean"
    && value.nonSandboxNotice === true
    && (value.projectWorkers === undefined || (Array.isArray(value.projectWorkers) && value.projectWorkers.every(isProjectWorkerLiveSummary)))
    && (value.inbox === undefined || (Array.isArray(value.inbox) && value.inbox.every(isInboxEvent)))
    && (value.unreadInboxCount === undefined || isFiniteNumber(value.unreadInboxCount))
  );
}

export type FoxEvidenceKind = "check" | "artifact" | "worker_report" | "human_note";

export type FoxCriterionStatus = "passed" | "needs_reverify" | "blocked" | "stale";

export interface FoxEvidenceItem {
  id: string;
  missionId: string;
  criterionId: string;
  criterionLabel: string;
  kind: FoxEvidenceKind;
  summary: string;
  command?: string;
  observedOutput?: string;
  artifactPath?: string;
  workerSessionId?: string;
  hostId: string;
  cwd: string;
  boundGitSha: string | null;
  boundDirty?: boolean;
  capturedAt: number;
  stale?: boolean;
  staleReason?: string;
  status: FoxCriterionStatus;
  humanCheckedOff: boolean;
  checkedOffAt?: number;
}

export type FoxCompletionGateBlockerCode =
  | "no_evidence"
  | "criterion_not_passed"
  | "stale_evidence"
  | "pending_approvals"
  | "pending_asks"
  | "active_workers"
  | "uncertain_dispatch"
  | "human_signoff_required";

export interface FoxCompletionGateBlocker {
  code: FoxCompletionGateBlockerCode;
  message: string;
  itemId?: string;
}

export interface FoxCompletionGateResult {
  canComplete: boolean;
  blockers: FoxCompletionGateBlocker[];
  checkedOffCount: number;
  totalCriteriaCount: number;
  staleCount: number;
}

export interface FoxWorkerLiveSummary {
  sessionId: string;
  hostId: string;
  hostLabel: string;
  name: string;
  cwd: string;
  running: boolean;
  awaitingInput: boolean;
  errored: boolean;
  stalled: boolean;
  modified: string;
  lastOutputPreview: string;
  changedFiles: string[];
  workerId?: string;
  projectRoot?: string;
  projectName?: string;
  lane?: string;
  branch?: string | null;
  isWorktree?: boolean;
  readOnly?: boolean;
  unreadCount?: number;
  status?: FoxProjectWorkerStatus;
  employeeId?: string;
  employeeName?: string;
  employeeSlug?: string;
}

export interface FoxRepoGitState {
  hostId: string;
  cwd: string;
  headSha: string | null;
  dirty: boolean;
}

export interface FoxMissionWorkbenchSnapshot {
  mission: FoxMissionLiveSummary;
  todoPhases: TodoPhase[];
  workers: FoxWorkerLiveSummary[];
  repoStates: FoxRepoGitState[];
  evidence: FoxEvidenceItem[];
  completionGate: FoxCompletionGateResult;
  coordinatorOnlyTokenDisclaimer: true;
}

export interface FoxWorkerLiveSnapshot {
  sessionId: string;
  hostId: string;
  hostLabel: string;
  name: string;
  cwd: string;
  running: boolean;
  awaitingInput: boolean;
  recentMessages: Array<{ role: string; text: string; timestamp?: number }>;
  changedFiles: string[];
  workerId?: string;
  projectRoot?: string;
  projectName?: string;
  lane?: string;
  branch?: string | null;
  isWorktree?: boolean;
  readOnly?: boolean;
  unreadCount?: number;
  status?: FoxProjectWorkerStatus;
  employeeId?: string;
  employeeName?: string;
  employeeSlug?: string;
}

function isEvidenceItem(value: unknown): value is FoxEvidenceItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string"
    && typeof value.missionId === "string"
    && typeof value.criterionId === "string"
    && typeof value.criterionLabel === "string"
    && (value.kind === "check" || value.kind === "artifact" || value.kind === "worker_report" || value.kind === "human_note")
    && typeof value.summary === "string"
    && typeof value.hostId === "string"
    && typeof value.cwd === "string"
    && (value.boundGitSha === null || typeof value.boundGitSha === "string")
    && isFiniteNumber(value.capturedAt)
    && (value.status === "passed" || value.status === "needs_reverify" || value.status === "blocked" || value.status === "stale")
    && typeof value.humanCheckedOff === "boolean"
  );
}

function isWorkerSummary(value: unknown): value is FoxWorkerLiveSummary {
  if (!isRecord(value)) return false;
  return (
    typeof value.sessionId === "string"
    && typeof value.hostId === "string"
    && typeof value.hostLabel === "string"
    && typeof value.name === "string"
    && typeof value.cwd === "string"
    && typeof value.running === "boolean"
    && typeof value.awaitingInput === "boolean"
    && typeof value.errored === "boolean"
    && typeof value.stalled === "boolean"
    && typeof value.modified === "string"
    && typeof value.lastOutputPreview === "string"
    && Array.isArray(value.changedFiles)
  );
}

export function isFoxMissionWorkbenchSnapshot(value: unknown): value is FoxMissionWorkbenchSnapshot {
  if (!isRecord(value)) return false;
  return (
    isMissionSummary(value.mission)
    && Array.isArray(value.todoPhases)
    && Array.isArray(value.workers) && value.workers.every(isWorkerSummary)
    && Array.isArray(value.repoStates)
    && Array.isArray(value.evidence) && value.evidence.every(isEvidenceItem)
    && isRecord(value.completionGate) && typeof value.completionGate.canComplete === "boolean"
    && Array.isArray(value.completionGate.blockers)
    && value.coordinatorOnlyTokenDisclaimer === true
  );
}

export function isFoxWorkerLiveSnapshot(value: unknown): value is FoxWorkerLiveSnapshot {
  if (!isRecord(value)) return false;
  return (
    typeof value.sessionId === "string"
    && typeof value.hostId === "string"
    && typeof value.hostLabel === "string"
    && typeof value.name === "string"
    && typeof value.cwd === "string"
    && typeof value.running === "boolean"
    && typeof value.awaitingInput === "boolean"
    && Array.isArray(value.recentMessages)
    && Array.isArray(value.changedFiles)
    && (value.workerId === undefined || typeof value.workerId === "string")
    && (value.projectRoot === undefined || typeof value.projectRoot === "string")
    && (value.projectName === undefined || typeof value.projectName === "string")
    && (value.lane === undefined || typeof value.lane === "string")
    && (value.branch === undefined || value.branch === null || typeof value.branch === "string")
    && (value.isWorktree === undefined || typeof value.isWorktree === "boolean")
    && (value.readOnly === undefined || typeof value.readOnly === "boolean")
    && (value.unreadCount === undefined || isFiniteNumber(value.unreadCount))
    && (value.status === undefined || isProjectWorkerStatus(value.status))
  );
}

/** Phase 5D: Declarative Tier 1 read-only Routines, Quiet Hours, Attention Budget & v2.5 Roster. */
export type FoxRoutineTemplateId =
  | "morning_digest"
  | "stalled_worker_watch"
  | "post_merge_ci_check"
  | "memory_distill_watch"
  | "custom";

export type FoxRoutineTrigger =
  | { kind: "schedule"; timeOfDay: string; weekdaysOnly?: boolean }
  | { kind: "on_return"; minAwayMinutes: number }
  | { kind: "event"; event: "worker_stalled" | "repo_changed" };

export type FoxRoutineRunStatus =
  | "ok"
  | "suppressed_quiet"
  | "suppressed_budget"
  | "error";

export interface FoxRoutineRecord {
  id: string;
  template: FoxRoutineTemplateId;
  name: string;
  instruction: string;
  enabled: boolean;
  /** Unattended Routines are unconditionally locked to Tier 1 read-only inspection. */
  tier: "tier1_readonly";
  trigger: FoxRoutineTrigger;
  employeeId?: string;
  lastRunAt?: number;
  lastRunSummary?: string;
  lastRunStatus?: FoxRoutineRunStatus;
  createdAt: number;
  updatedAt: number;
}

export interface FoxQuietHoursConfig {
  enabled: boolean;
  /** Local wall-clock time (`HH:MM`). */
  start: string;
  /** Local wall-clock time (`HH:MM`). */
  end: string;
}

export interface FoxAttentionSettings {
  dailyProactiveCap: number;
  transientRetryCap: number;
  quietHours: FoxQuietHoursConfig;
  /** Architecturally true: quiet hours suppress proactive pings, never active Missions. */
  quietHoursNeverBlockMissions: true;
}

export type FoxEmployeeCategory =
  | "engineering"
  | "review"
  | "testing"
  | "ops"
  | "research"
  | "custom";

export interface FoxRosterProfile {
  id: string;
  name: string;
  role: string;
  persona: FoxPersona;
  defaultReadOnly: boolean;
  enabled: boolean;
  builtIn?: boolean;
  category?: FoxEmployeeCategory;
  instructions?: string;
  defaultModel?: string;
  ompAgentName?: string;
  boundSkills?: string[];
  allowedProjects?: string[];
  memoryBank?: string;
  hiredBy?: "auto" | "manual";
  hiredAt?: number;
  updatedAt?: number;
}

export interface FoxEmployeeTemplate {
  templateId: string;
  name: string;
  slug: string;
  role: string;
  category: FoxEmployeeCategory;
  accentToken: string;
  avatarVariant: string;
  defaultReadOnly: boolean;
  instructions: string;
  boundSkills: string[];
}

export interface FoxEmployeeLiveSummary extends FoxRosterProfile {
  activeWorkersCount: number;
  runningWorkersCount: number;
  unreadInboxCount: number;
  activeWorkers: Array<{
    workerId: string;
    sessionId: string;
    projectName: string;
    projectRoot: string;
    status: FoxProjectWorkerStatus;
    branch: string | null;
    updatedAt: number;
  }>;
  memoryPreview?: string;
}

export interface FoxRosterConfig {
  multiPersonaEnabled: boolean;
  profiles: FoxRosterProfile[];
}

export interface FoxProactiveUsageToday {
  dateKey: string;
  sentCount: number;
  suppressedQuietCount: number;
  suppressedBudgetCount: number;
  transientRetriesUsed: number;
}

export interface FoxRoutineRunResult {
  routineId: string;
  executedAt: number;
  status: FoxRoutineRunStatus;
  tierEnforced: "tier1_readonly";
  summary: string;
  findingsCount: number;
  authorizedMissionsUntouched: true;
  proactiveQuotaUsedToday: number;
  proactiveQuotaCap: number;
}

export interface FoxSettingsSnapshot {
  rules: FoxCustomRule[];
  routines: FoxRoutineRecord[];
  attention: FoxAttentionSettings;
  roster: FoxRosterConfig;
  proactiveUsageToday: FoxProactiveUsageToday;
  activeAuthorizedMissionsCount: number;
}

function isRoutineTrigger(value: unknown): value is FoxRoutineTrigger {
  if (!isRecord(value)) return false;
  if (value.kind === "schedule") return typeof value.timeOfDay === "string";
  if (value.kind === "on_return") return isFiniteNumber(value.minAwayMinutes);
  if (value.kind === "event") {
    return value.event === "worker_stalled" || value.event === "repo_changed";
  }
  return false;
}

function isRoutineRecord(value: unknown): value is FoxRoutineRecord {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string"
    && (
      value.template === "morning_digest"
      || value.template === "stalled_worker_watch"
      || value.template === "post_merge_ci_check"
      || value.template === "memory_distill_watch"
      || value.template === "custom"
    )
    && typeof value.name === "string"
    && typeof value.instruction === "string"
    && typeof value.enabled === "boolean"
    && value.tier === "tier1_readonly"
    && isRoutineTrigger(value.trigger)
    && isFiniteNumber(value.createdAt)
    && isFiniteNumber(value.updatedAt)
  );
}

function isRosterProfile(value: unknown): value is FoxRosterProfile {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string"
    && typeof value.name === "string"
    && typeof value.role === "string"
    && isRecord(value.persona) && typeof value.persona.slug === "string"
    && typeof value.defaultReadOnly === "boolean"
    && typeof value.enabled === "boolean"
  );
}

export function isFoxSettingsSnapshot(value: unknown): value is FoxSettingsSnapshot {
  if (!isRecord(value)) return false;
  if (!Array.isArray(value.rules) || !value.rules.every(isCustomRule)) return false;
  if (!Array.isArray(value.routines) || !value.routines.every(isRoutineRecord)) return false;
  if (!isRecord(value.attention) || !isFiniteNumber(value.attention.dailyProactiveCap) || !isFiniteNumber(value.attention.transientRetryCap)) {
    return false;
  }
  if (
    !isRecord(value.attention.quietHours)
    || typeof value.attention.quietHours.enabled !== "boolean"
    || typeof value.attention.quietHours.start !== "string"
    || typeof value.attention.quietHours.end !== "string"
    || value.attention.quietHoursNeverBlockMissions !== true
  ) {
    return false;
  }
  if (!isRecord(value.roster) || typeof value.roster.multiPersonaEnabled !== "boolean") return false;
  if (!Array.isArray(value.roster.profiles) || !value.roster.profiles.every(isRosterProfile)) return false;
  if (!isRecord(value.proactiveUsageToday) || typeof value.proactiveUsageToday.dateKey !== "string") return false;
  return isFiniteNumber(value.activeAuthorizedMissionsCount);
}

export class FoxStoreError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "FoxStoreError";
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }
}

export interface FoxMemorySnapshot {
  content: string;
  path: string;
  updatedAt: number | null;
  migratedFromPreferences?: boolean;
}

export interface FoxWorkspaceInfo {
  cwd: string;
  hostId: string;
  workspaceCount: number;
  onlineHostCount: number;
  agentToolsEnabled: boolean;
  memoryPath: string;
  memoryUpdatedAt: number | null;
}

export function isFoxMemorySnapshot(value: unknown): value is FoxMemorySnapshot {
  if (!isRecord(value)) return false;
  return (
    typeof value.content === "string"
    && typeof value.path === "string"
    && (value.updatedAt === null || isFiniteNumber(value.updatedAt))
    && (value.migratedFromPreferences === undefined || typeof value.migratedFromPreferences === "boolean")
  );
}

export function isFoxWorkspaceInfo(value: unknown): value is FoxWorkspaceInfo {
  if (!isRecord(value)) return false;
  return (
    typeof value.cwd === "string"
    && typeof value.hostId === "string"
    && isFiniteNumber(value.workspaceCount)
    && isFiniteNumber(value.onlineHostCount)
    && typeof value.agentToolsEnabled === "boolean"
    && typeof value.memoryPath === "string"
    && (value.memoryUpdatedAt === null || isFiniteNumber(value.memoryUpdatedAt))
  );
}
