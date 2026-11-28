import { isLinkUp, type HostStatus } from "../hosts/host";
import { hostsSnapshot } from "../hosts/hub";
import { DEFAULT_LOCAL_LABEL, LOCAL_HOST_ID } from "../hosts/registry";
import { listSessionsAllHosts } from "../hosts/session-index";
import type { NotificationHistoryEntry } from "../notification-events";
import { listHistory } from "../notification-store";
import { getExitedRpcSessions, getRunningRpcSessions } from "../rpc-manager";
import type { ExitedRpcSession, SessionInfo } from "../types";
import type {
  FoxBriefingHostStatus,
  FoxBriefingItem,
  FoxBriefingItemKind,
  FoxBriefingSnapshot,
} from "./types";

const DEFAULT_DELIVERABLE_WINDOW_MS = 24 * 60 * 60 * 1000;
const SELF_HEAL_ACTIVITY_GRACE_MS = 2_000;
const MAX_BRIEFING_ITEMS = 12;

const KIND_PRIORITY: Record<FoxBriefingItemKind, number> = {
  attention: 0,
  error: 1,
  deliverable: 2,
};

function parseTimestampMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function firstLine(text: string | undefined): string {
  if (!text) return "";
  const trimmed = text.trim();
  if (!trimmed || trimmed === "(no messages)") return "";
  return trimmed.split(/\r?\n/, 1)[0]?.slice(0, 120) ?? "";
}

function upsertBriefingItem(map: Map<string, FoxBriefingItem>, item: FoxBriefingItem): void {
  const key = `${item.kind}:${item.sessionId}`;
  const existing = map.get(key);
  if (!existing || item.at > existing.at) {
    map.set(key, item);
  }
}

export interface AggregateFoxBriefingInput {
  now: number;
  hosts: Array<{ id: string; label: string; status: string }>;
  sessions: SessionInfo[];
  runningSessions: Array<{ id: string; cwd?: string; hostId?: string; awaitingInput?: boolean }>;
  exitedSessions: ExitedRpcSession[];
  notifications: NotificationHistoryEntry[];
  deliverableWindowMs?: number;
}

/**
 * Pure, strictly read-only cross-host briefing aggregator.
 * - Reports offline/unlinked hosts honestly via `partial` and `offlineHosts`.
 * - Suppresses transient errors that were superseded by recovery (`running`,
 *   newer `completed`, or newer session activity without an exited crash).
 * - Orders exception-first (`attention` -> `error` -> `deliverable`) and caps
 *   returned items at 12 while keeping full `counts`.
 */
export function aggregateFoxBriefing(input: AggregateFoxBriefingInput): FoxBriefingSnapshot {
  const windowMs = input.deliverableWindowMs ?? DEFAULT_DELIVERABLE_WINDOW_MS;

  const sessionById = new Map<string, SessionInfo>();
  const sessionCountByHost = new Map<string, number>();
  for (const session of input.sessions) {
    sessionById.set(session.id, session);
    const hostId = session.hostId ?? LOCAL_HOST_ID;
    sessionCountByHost.set(hostId, (sessionCountByHost.get(hostId) ?? 0) + 1);
  }

  const hostStatusMap = new Map<string, FoxBriefingHostStatus>();
  const offlineHosts: Array<{ hostId: string; label: string; status: string }> = [];
  const hosts: FoxBriefingHostStatus[] = [];

  for (const host of input.hosts) {
    const label = host.id === LOCAL_HOST_ID && !host.label ? DEFAULT_LOCAL_LABEL : (host.label || host.id);
    const online = isLinkUp(host.status as HostStatus);
    const entry: FoxBriefingHostStatus = {
      hostId: host.id,
      label,
      status: host.status,
      online,
      sessionCount: sessionCountByHost.get(host.id) ?? 0,
    };
    hosts.push(entry);
    hostStatusMap.set(host.id, entry);
    if (!online) {
      offlineHosts.push({ hostId: host.id, label, status: host.status });
    }
  }

  const runningById = new Map<string, { id: string; cwd?: string; hostId?: string; awaitingInput?: boolean }>();
  const runningIds = new Set<string>();
  for (const running of input.runningSessions) {
    runningById.set(running.id, running);
    runningIds.add(running.id);
  }

  const exitedById = new Map<string, ExitedRpcSession>();
  for (const exited of input.exitedSessions) {
    exitedById.set(exited.id, exited);
  }

  const completedAtBySession = new Map<string, number>();
  for (const entry of input.notifications) {
    if (entry.event.type !== "completed") continue;
    const ids = [entry.event.sessionId, ...(entry.event.aliases ?? [])];
    for (const id of ids) {
      const prev = completedAtBySession.get(id) ?? -1;
      if (entry.at > prev) completedAtBySession.set(id, entry.at);
    }
  }

  const resolveSession = (sessionId: string, aliases?: string[]): SessionInfo | undefined => {
    const direct = sessionById.get(sessionId);
    if (direct) return direct;
    if (!aliases) return undefined;
    for (const alias of aliases) {
      const aliased = sessionById.get(alias);
      if (aliased) return aliased;
    }
    return undefined;
  };

  const resolveHostInfo = (hostId: string | undefined): { hostId: string; hostLabel: string } => {
    const resolvedId = hostId || LOCAL_HOST_ID;
    const hostInfo = hostStatusMap.get(resolvedId);
    if (hostInfo) return { hostId: resolvedId, hostLabel: hostInfo.label };
    return {
      hostId: resolvedId,
      hostLabel: resolvedId === LOCAL_HOST_ID ? DEFAULT_LOCAL_LABEL : resolvedId,
    };
  };

  const itemsByKey = new Map<string, FoxBriefingItem>();
  let suppressedTransientErrors = 0;

  for (const entry of input.notifications) {
    if (entry.read) continue;
    const { event } = entry;
    if (event.type === "test" || event.type === "modelSwitch") continue;

    const session = resolveSession(event.sessionId, event.aliases);
    const running = runningById.get(event.sessionId);
    const allIds = [event.sessionId, ...(event.aliases ?? [])];
    const targetSessionId = session?.id ?? event.sessionId;
    const { hostId, hostLabel } = resolveHostInfo(session?.hostId ?? running?.hostId);
    const sessionName = event.sessionName || session?.name || firstLine(session?.firstMessage) || targetSessionId;
    const cwd = session?.cwd ?? running?.cwd ?? "";

    if (event.type === "input") {
      const dialogTitle = event.dialog?.title?.trim();
      const summary = dialogTitle || event.detail?.trim() || "Awaiting user input";
      const detail = dialogTitle && event.detail && event.detail.trim() !== dialogTitle ? event.detail.trim() : undefined;
      upsertBriefingItem(itemsByKey, {
        id: entry.id,
        kind: "attention",
        sessionId: targetSessionId,
        hostId,
        hostLabel,
        sessionName,
        cwd,
        summary,
        ...(detail ? { detail } : {}),
        at: entry.at,
        ...(event.requestId ?? event.dialog?.requestId ? { requestId: event.requestId ?? event.dialog?.requestId } : {}),
      });
      continue;
    }

    if (event.type === "error") {
      const currentlyRunning = allIds.some((id) => runningIds.has(id));
      const newerCompletion = allIds.some((id) => (completedAtBySession.get(id) ?? -1) > entry.at);
      const hasExitedCrash = allIds.some((id) => exitedById.has(id));
      const sessionActivityAt = Math.max(
        parseTimestampMs(session?.lastMessageAt),
        parseTimestampMs(session?.modified),
      );
      const laterTurnActivity = !hasExitedCrash && sessionActivityAt > entry.at + SELF_HEAL_ACTIVITY_GRACE_MS;

      if (currentlyRunning || newerCompletion || laterTurnActivity) {
        suppressedTransientErrors += 1;
        continue;
      }

      upsertBriefingItem(itemsByKey, {
        id: entry.id,
        kind: "error",
        sessionId: targetSessionId,
        hostId,
        hostLabel,
        sessionName,
        cwd,
        summary: event.detail?.trim() || "Session reported an error",
        at: entry.at,
      });
      continue;
    }

    if (event.type === "completed") {
      if (input.now - entry.at > windowMs) continue;
      if (!session && !running) continue;
      if (allIds.some((id) => runningIds.has(id))) continue;
      upsertBriefingItem(itemsByKey, {
        id: entry.id,
        kind: "deliverable",
        sessionId: targetSessionId,
        hostId,
        hostLabel,
        sessionName,
        cwd,
        summary: event.detail?.trim() || "Turn completed",
        at: entry.at,
      });
    }
  }

  for (const running of input.runningSessions) {
    if (!running.awaitingInput) continue;
    const key = `attention:${running.id}`;
    if (itemsByKey.has(key)) continue;
    const session = sessionById.get(running.id);
    const { hostId, hostLabel } = resolveHostInfo(session?.hostId ?? running.hostId);
    upsertBriefingItem(itemsByKey, {
      id: `live-ask:${running.id}`,
      kind: "attention",
      sessionId: running.id,
      hostId,
      hostLabel,
      sessionName: session?.name || firstLine(session?.firstMessage) || running.id,
      cwd: session?.cwd ?? running.cwd ?? "",
      summary: "Awaiting user input",
      at: input.now,
    });
  }

  for (const exited of input.exitedSessions) {
    if (runningIds.has(exited.id)) continue;
    const nonZero = (exited.code !== null && exited.code !== 0) || exited.signal !== null;
    if (!nonZero) continue;
    const session = sessionById.get(exited.id);
    const { hostId, hostLabel } = resolveHostInfo(exited.hostId ?? session?.hostId);
    const reason = exited.signal ? `signal ${exited.signal}` : `exit ${exited.code}`;
    upsertBriefingItem(itemsByKey, {
      id: `exited:${exited.id}`,
      kind: "error",
      sessionId: exited.id,
      hostId,
      hostLabel,
      sessionName: session?.name || firstLine(session?.firstMessage) || exited.id,
      cwd: session?.cwd ?? exited.cwd ?? "",
      summary: exited.detail?.trim() || `Process exited (${reason})`,
      at: exited.at,
    });
  }

  const allItems = [...itemsByKey.values()].sort(
    (a, b) => KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind] || b.at - a.at,
  );

  let awaitingInput = 0;
  let errors = 0;
  let deliverables = 0;
  for (const item of allItems) {
    if (item.kind === "attention") awaitingInput += 1;
    else if (item.kind === "error") errors += 1;
    else if (item.kind === "deliverable") deliverables += 1;
  }

  return {
    generatedAt: input.now,
    partial: offlineHosts.length > 0,
    offlineHosts,
    hosts,
    counts: {
      totalSessions: input.sessions.length,
      running: input.runningSessions.length,
      awaitingInput,
      deliverables,
      errors,
      suppressedTransientErrors,
    },
    items: allItems.slice(0, MAX_BRIEFING_ITEMS),
  };
}

/** Gather read-only cross-host telemetry and build the Phase 5A FOX briefing snapshot. */
export async function buildServerFoxBriefing(): Promise<FoxBriefingSnapshot> {
  const { hosts } = hostsSnapshot();
  const [sessions, runningSessions, exitedSessions] = await Promise.all([
    listSessionsAllHosts(),
    Promise.resolve(getRunningRpcSessions()),
    Promise.resolve(getExitedRpcSessions()),
  ]);

  let notifications: NotificationHistoryEntry[] = [];
  try {
    notifications = listHistory();
  } catch {
    notifications = [];
  }

  return aggregateFoxBriefing({
    now: Date.now(),
    hosts: hosts.map((host) => ({
      id: host.id,
      label: host.label,
      status: host.status,
    })),
    sessions,
    runningSessions: runningSessions.map((session) => ({
      id: session.id,
      cwd: session.cwd,
      ...(session.hostId ? { hostId: session.hostId } : {}),
      ...(session.awaitingInput ? { awaitingInput: true } : {}),
    })),
    exitedSessions,
    notifications,
  });
}
