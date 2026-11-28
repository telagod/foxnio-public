"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveSessionsSnapshot } from "@/lib/live-sessions-store";
import { notificationHistory } from "@/lib/notification-history";
import { isFoxBriefingSnapshot, type FoxBriefingSnapshot } from "@/lib/fox/types";

const DISMISSED_STORAGE_KEY = "omp-web:fox-briefing-dismissed";
const DEBOUNCE_REFRESH_MS = 400;

function isPersistedNotificationId(id: string): boolean {
  return Boolean(id) && !id.startsWith("live-ask:") && !id.startsWith("exited:");
}

function filterDismissedBriefing(
  snapshot: FoxBriefingSnapshot,
  dismissedIds: ReadonlySet<string>,
): FoxBriefingSnapshot {
  if (dismissedIds.size === 0) return snapshot;
  const items = snapshot.items.filter((item) => !dismissedIds.has(item.id));
  if (items.length === snapshot.items.length) return snapshot;
  let awaitingInput = 0;
  let errors = 0;
  let deliverables = 0;
  for (const item of items) {
    if (item.kind === "attention") awaitingInput += 1;
    else if (item.kind === "error") errors += 1;
    else if (item.kind === "deliverable") deliverables += 1;
  }
  return {
    ...snapshot,
    items,
    counts: {
      ...snapshot.counts,
      awaitingInput,
      errors,
      deliverables,
    },
  };
}

function readDismissed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(DISMISSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDismissed(value: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (value) window.sessionStorage.setItem(DISMISSED_STORAGE_KEY, "1");
    else window.sessionStorage.removeItem(DISMISSED_STORAGE_KEY);
  } catch {
    // ignore privacy-mode storage failures
  }
}

export interface UseFoxBriefingResult {
  briefing: FoxBriefingSnapshot | null;
  loading: boolean;
  error: string | null;
  open: boolean;
  dismissed: boolean;
  setOpen: (open: boolean) => void;
  toggleOpen: () => void;
  dismiss: () => void;
  acknowledgeItem: (itemId: string) => Promise<void>;
  acknowledgeAll: () => Promise<void>;
  refresh: () => Promise<void>;
}

/**
 * Strictly read-only, zero-timer FOX v2 briefing hook.
 * Initial load runs once on mount, then refreshes only when the shared live
 * session / host state signature changes (debounced 400ms) or manually.
 */
export function useFoxBriefing({
  live,
  onlineHostCount,
  offlineHostCount,
  enabled = true,
}: {
  live: LiveSessionsSnapshot;
  onlineHostCount: number;
  offlineHostCount: number;
  enabled?: boolean;
}): UseFoxBriefingResult {
  const [briefing, setBriefing] = useState<FoxBriefingSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpenState] = useState(false);
  const [dismissed, setDismissed] = useState<boolean>(() => readDismissed());

  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const initialLoadedRef = useRef(false);
  const dismissedItemIdsRef = useRef<Set<string>>(new Set());
  const briefingRef = useRef<FoxBriefingSnapshot | null>(null);
  briefingRef.current = briefing;

  const fetchBriefing = useCallback(async () => {
    if (!enabled) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);

    try {
      const response = await fetch("/api/fox/briefing", {
        method: "GET",
        signal: controller.signal,
      });
      if (controller.signal.aborted || !mountedRef.current) return;
      if (!response.ok) {
        setError(`HTTP ${response.status}`);
        return;
      }
      const data: unknown = await response.json();
      if (controller.signal.aborted || !mountedRef.current) return;
      if (isFoxBriefingSnapshot(data)) {
        setBriefing(filterDismissedBriefing(data, dismissedItemIdsRef.current));
        setError(null);
      }
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!controller.signal.aborted && mountedRef.current) {
        setLoading(false);
      }
    }
  }, [enabled]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const signature = `${live.sessions.length}:${live.runningSessionIds.size}:${live.awaitingInputIds.size}:${live.unreadSessionIds.size}:${live.exitedSessions.length}:${onlineHostCount}:${offlineHostCount}`;

  useEffect(() => {
    if (!enabled) return;
    if (!initialLoadedRef.current) {
      initialLoadedRef.current = true;
      void fetchBriefing();
      return;
    }
    const timer = window.setTimeout(() => {
      void fetchBriefing();
    }, DEBOUNCE_REFRESH_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [enabled, signature, fetchBriefing]);

  const setOpen = useCallback((nextOpen: boolean) => {
    setOpenState(nextOpen);
    if (nextOpen) {
      setDismissed(false);
      writeDismissed(false);
    }
  }, []);

  const toggleOpen = useCallback(() => {
    setOpenState((current) => {
      const next = !current;
      if (next) {
        setDismissed(false);
        writeDismissed(false);
      }
      return next;
    });
  }, []);

  const dismiss = useCallback(() => {
    setOpenState(false);
    setDismissed(true);
    writeDismissed(true);
  }, []);

  const acknowledgeItem = useCallback(async (itemId: string) => {
    if (!itemId) return;
    dismissedItemIdsRef.current.add(itemId);
    setBriefing((current) => (current ? filterDismissedBriefing(current, dismissedItemIdsRef.current) : current));
    if (isPersistedNotificationId(itemId)) {
      notificationHistory.markRead(itemId);
      try {
        await fetch("/api/notifications/history", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: [itemId] }),
        });
      } catch {
        // local optimistic suppression remains intact until server catches up
      }
    }
  }, []);

  const acknowledgeAll = useCallback(async () => {
    const items = briefingRef.current?.items ?? [];
    if (items.length === 0) return;
    for (const item of items) dismissedItemIdsRef.current.add(item.id);
    setBriefing((current) => (current ? filterDismissedBriefing(current, dismissedItemIdsRef.current) : current));
    const persistedIds = items.map((item) => item.id).filter(isPersistedNotificationId);
    if (persistedIds.length > 0) {
      for (const id of persistedIds) notificationHistory.markRead(id);
      try {
        await fetch("/api/notifications/history", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: persistedIds }),
        });
      } catch {
        // non-fatal
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    await fetchBriefing();
  }, [fetchBriefing]);

  return {
    briefing,
    loading,
    error,
    open,
    dismissed,
    setOpen,
    toggleOpen,
    dismiss,
    acknowledgeItem,
    acknowledgeAll,
    refresh,
  };
}
