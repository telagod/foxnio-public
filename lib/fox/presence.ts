import type { LiveSessionsSnapshot } from "../live-sessions-store";
import type {
  FoxBriefingSnapshot,
  FoxDotVisualState,
  FoxPresenceSummary,
} from "./types";

export type FoxPrimaryStatusKind =
  | "attention"
  | "error"
  | "working"
  | "reading"
  | "done"
  | "partial"
  | "idle";

export interface DerivedPrimaryFox {
  summary: FoxPresenceSummary;
  hasError: boolean;
  attentionCount: number;
  runningCount: number;
  deliverableCount: number;
  offlineHostCount: number;
  statusKind: FoxPrimaryStatusKind;
}

const ACCENT_TOKEN_RE = /^--[a-zA-Z0-9-]+$/;

/** Only allow CSS custom property names like `--accent` for forward-compatible persona styling. */
export function isSafeAccentToken(token: string | undefined): boolean {
  return typeof token === "string" && ACCENT_TOKEN_RE.test(token);
}

/**
 * Derive the 5-state Living Fox Dot state strictly matching fox-v2-design.md §2.2:
 * `attention` > `working` > `reading` > `done` > `idle`.
 */
export function deriveFoxDotVisualState(input: {
  pendingApprovals?: number;
  pendingAsks?: number;
  errorCount?: number;
  runningCount?: number;
  readingCount?: number;
  deliverableCount?: number;
}): FoxDotVisualState {
  if ((input.pendingApprovals ?? 0) > 0 || (input.pendingAsks ?? 0) > 0 || (input.errorCount ?? 0) > 0) {
    return "attention";
  }
  if ((input.runningCount ?? 0) > 0) return "working";
  if ((input.readingCount ?? 0) > 0) return "reading";
  if ((input.deliverableCount ?? 0) > 0) return "done";
  return "idle";
}

function isNonZeroExit(code: number | null, signal: string | null): boolean {
  return (code !== null && code !== 0) || signal !== null;
}

/** Merge live SSE session state with the cross-host read-only briefing snapshot. */
export function derivePrimaryFoxSummary(input: {
  live: LiveSessionsSnapshot;
  briefing: FoxBriefingSnapshot | null;
  onlineHostCount: number;
  offlineHostCount: number;
  pendingApprovals?: number;
  reading?: boolean;
  now?: number;
}): DerivedPrimaryFox {
  const {
    live,
    briefing,
    onlineHostCount,
    offlineHostCount,
    pendingApprovals = 0,
    reading = false,
    now = Date.now(),
  } = input;

  const runningCount = live.loaded
    ? live.runningSessionIds.size
    : (briefing?.counts.running ?? live.runningSessionIds.size);

  const awaitingIds = new Set<string>(live.awaitingInputIds);
  const errorIds = new Set<string>();
  if (briefing) {
    for (const item of briefing.items) {
      if (item.kind === "attention") awaitingIds.add(item.sessionId);
      else if (item.kind === "error") errorIds.add(item.sessionId);
    }
  }
  for (const exited of live.exitedSessions) {
    if (!live.runningSessionIds.has(exited.id) && isNonZeroExit(exited.code, exited.signal)) {
      errorIds.add(exited.id);
    }
  }

  const pendingAsks = Math.max(awaitingIds.size, briefing?.counts.awaitingInput ?? 0);
  const errorCount = Math.max(errorIds.size, briefing?.counts.errors ?? 0);
  const hasError = errorCount > 0;
  const normalizedApprovals = Math.max(0, Math.floor(pendingApprovals));
  const attentionCount = normalizedApprovals + pendingAsks + errorCount;

  let unreadReadyCount = 0;
  for (const id of live.unreadSessionIds) {
    if (!live.runningSessionIds.has(id) && !awaitingIds.has(id) && !errorIds.has(id)) {
      unreadReadyCount += 1;
    }
  }
  const deliverableCount = Math.max(unreadReadyCount, briefing?.counts.deliverables ?? 0);
  const effectiveOfflineHosts = Math.max(offlineHostCount, briefing?.offlineHosts.length ?? 0);

  const visualState = deriveFoxDotVisualState({
    pendingApprovals: normalizedApprovals,
    pendingAsks,
    errorCount,
    runningCount,
    readingCount: reading ? 1 : 0,
    deliverableCount,
  });

  let statusKind: FoxPrimaryStatusKind = "idle";
  let statusLine = `${onlineHostCount} online`;
  if (normalizedApprovals > 0 || pendingAsks > 0) {
    statusKind = "attention";
    statusLine = `${normalizedApprovals + pendingAsks} awaiting input`;
  } else if (hasError) {
    statusKind = "error";
    statusLine = `${errorCount} error`;
  } else if (runningCount > 0) {
    statusKind = "working";
    statusLine = `${runningCount} running`;
  } else if (reading) {
    statusKind = "reading";
    statusLine = "scanning nodes";
  } else if (deliverableCount > 0) {
    statusKind = "done";
    statusLine = `${deliverableCount} ready`;
  } else if (effectiveOfflineHosts > 0) {
    statusKind = "partial";
    statusLine = `${effectiveOfflineHosts} host offline`;
  }

  return {
    summary: {
      entityId: "primary",
      kind: "primary",
      sessionId: "fox:primary",
      hostId: "local",
      title: "FOX",
      statusLine,
      updatedAt: new Date(now).toISOString(),
      visualState,
      runningWorkers: runningCount,
      pendingApprovals: normalizedApprovals,
      pendingAsks,
      awaitingSignOff: deliverableCount > 0,
    },
    hasError,
    attentionCount,
    runningCount,
    deliverableCount,
    offlineHostCount: effectiveOfflineHosts,
    statusKind,
  };
}

/** Pick the highest-priority session to open from FOX telemetry, if any. */
export function pickHighestPriorityFoxTarget(
  live: LiveSessionsSnapshot,
  briefing: FoxBriefingSnapshot | null,
): { sessionId: string; hostId: string } | null {
  if (briefing) {
    const attention = briefing.items.find((item) => item.kind === "attention");
    if (attention) return { sessionId: attention.sessionId, hostId: attention.hostId };
    const errorItem = briefing.items.find((item) => item.kind === "error");
    if (errorItem) return { sessionId: errorItem.sessionId, hostId: errorItem.hostId };
  }

  for (const sessionId of live.awaitingInputIds) {
    const match = live.sessions.find((s) => s.id === sessionId);
    return { sessionId, hostId: match?.hostId ?? "local" };
  }

  for (const exited of live.exitedSessions) {
    if (!live.runningSessionIds.has(exited.id) && isNonZeroExit(exited.code, exited.signal)) {
      return { sessionId: exited.id, hostId: exited.hostId ?? "local" };
    }
  }

  if (briefing) {
    const deliverable = briefing.items.find((item) => item.kind === "deliverable");
    if (deliverable) return { sessionId: deliverable.sessionId, hostId: deliverable.hostId };
  }

  return null;
}
