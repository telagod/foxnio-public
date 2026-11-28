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
