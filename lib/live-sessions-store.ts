"use client";

import { useSyncExternalStore } from "react";
import type { ExitedRpcSession, SessionInfo } from "./types";

export interface LiveSessionsSnapshot {
  sessions: SessionInfo[];
  runningSessionIds: ReadonlySet<string>;
  awaitingInputIds: ReadonlySet<string>;
  unreadSessionIds: ReadonlySet<string>;
  exitedSessions: readonly ExitedRpcSession[];
  loaded: boolean;
  updatedAt: number;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_EXITED: readonly ExitedRpcSession[] = [];

function createInitialSnapshot(): LiveSessionsSnapshot {
  return {
    sessions: [],
    runningSessionIds: EMPTY_SET,
    awaitingInputIds: EMPTY_SET,
    unreadSessionIds: EMPTY_SET,
    exitedSessions: EMPTY_EXITED,
    loaded: false,
    updatedAt: 0,
  };
}

let currentSnapshot: LiveSessionsSnapshot = createInitialSnapshot();
let ownerCount = 0;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Mark an authoritative producer (e.g. `SessionSidebar`) as owning the
 * `/api/sessions` + SSE `running` stream lifecycle. Returns a cleanup release.
 */
export function acquireLiveSessionsOwner(): () => void {
  ownerCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    ownerCount = Math.max(0, ownerCount - 1);
  };
}

export function hasLiveSessionsOwner(): boolean {
  return ownerCount > 0;
}

export function publishLiveSessionsSnapshot(
  next: Omit<LiveSessionsSnapshot, "updatedAt" | "exitedSessions"> & {
    exitedSessions?: readonly ExitedRpcSession[];
  },
): void {
  const exitedSessions = next.exitedSessions ?? EMPTY_EXITED;
  if (
    currentSnapshot.sessions === next.sessions &&
    currentSnapshot.runningSessionIds === next.runningSessionIds &&
    currentSnapshot.awaitingInputIds === next.awaitingInputIds &&
    currentSnapshot.unreadSessionIds === next.unreadSessionIds &&
    currentSnapshot.exitedSessions === exitedSessions &&
    currentSnapshot.loaded === next.loaded
  ) {
    return;
  }

  currentSnapshot = {
    sessions: next.sessions,
    runningSessionIds: next.runningSessionIds,
    awaitingInputIds: next.awaitingInputIds,
    unreadSessionIds: next.unreadSessionIds,
    exitedSessions,
    loaded: next.loaded,
    updatedAt: Date.now(),
  };
  notifyListeners();
}

export function getLiveSessionsSnapshot(): LiveSessionsSnapshot {
  return currentSnapshot;
}

export function subscribeLiveSessions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React hook consuming the zero-redundancy shared live sessions snapshot. */
export function useLiveSessionsSnapshot(): LiveSessionsSnapshot {
  return useSyncExternalStore(
    subscribeLiveSessions,
    getLiveSessionsSnapshot,
    getLiveSessionsSnapshot,
  );
}

/**
 * Attention summary selector shared by `SessionTabs`, sidebar badges, and the
 * Phase 5 FOX v2 presence/briefing layer.
 */
export function selectLiveSessionAttention(snapshot: LiveSessionsSnapshot): {
  runningCount: number;
  awaitingCount: number;
  unreadCount: number;
  attentionIds: string[];
} {
  const ordered = new Set<string>();
  for (const id of snapshot.awaitingInputIds) ordered.add(id);
  for (const id of snapshot.runningSessionIds) ordered.add(id);
  for (const id of snapshot.unreadSessionIds) ordered.add(id);

  return {
    runningCount: snapshot.runningSessionIds.size,
    awaitingCount: snapshot.awaitingInputIds.size,
    unreadCount: snapshot.unreadSessionIds.size,
    attentionIds: [...ordered],
  };
}

/** Reset module-level store state for deterministic unit tests. */
export function resetLiveSessionsStore(): void {
  ownerCount = 0;
  currentSnapshot = createInitialSnapshot();
  listeners.clear();
}
