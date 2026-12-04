"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveSessionsSnapshot } from "@/lib/live-sessions-store";
import {
  isFoxMissionWorkbenchSnapshot,
  isFoxWorkerLiveSnapshot,
  type FoxMissionWorkbenchSnapshot,
  type FoxWorkerLiveSnapshot,
} from "@/lib/fox/types";

const DEBOUNCE_REFRESH_MS = 400;

export interface WorkbenchActionOutcome {
  ok: boolean;
  error?: string;
  blockers?: Array<{ code: string; message: string; itemId?: string }>;
}

export interface UseFoxWorkbenchResult {
  workbench: FoxMissionWorkbenchSnapshot | null;
  loading: boolean;
  error: string | null;
  selectedWorkerId: string | null;
  setSelectedWorkerId: (sessionId: string | null) => void;
  workerLive: FoxWorkerLiveSnapshot | null;
  workerLiveLoading: boolean;
  refreshWorkbench: () => Promise<void>;
  refreshWorkerLive: (sessionId?: string) => Promise<void>;
  runMissionAction: (action: "pause" | "resume" | "stop" | "complete") => Promise<WorkbenchActionOutcome>;
  toggleEvidenceCheckOff: (evidenceId: string, checkedOff: boolean) => Promise<WorkbenchActionOutcome>;
}

/**
 * Zero-timer React hook managing Phase 5C right-panel Mission workbench
 * (`fox-tasks`, `fox-live`, `fox-artifacts`) and on-demand worker observation.
 */
export function useFoxWorkbench({
  missionId,
  live,
  onStateMutated,
}: {
  missionId: string | null;
  live: LiveSessionsSnapshot;
  onStateMutated?: () => Promise<void> | void;
}): UseFoxWorkbenchResult {
  const [workbench, setWorkbench] = useState<FoxMissionWorkbenchSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [workerLive, setWorkerLive] = useState<FoxWorkerLiveSnapshot | null>(null);
  const [workerLiveLoading, setWorkerLiveLoading] = useState(false);

  const wbAbortRef = useRef<AbortController | null>(null);
  const workerAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const prevMissionRef = useRef<string | null>(null);

  const fetchWorkbench = useCallback(async (targetMissionId: string | null) => {
    wbAbortRef.current?.abort();
    if (!targetMissionId) {
      setWorkbench(null);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    wbAbortRef.current = controller;
    setLoading(true);
    try {
      const response = await fetch(`/api/fox/missions/${encodeURIComponent(targetMissionId)}/workbench`, {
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
      if (isFoxMissionWorkbenchSnapshot(data)) {
        setWorkbench(data);
        setError(null);
        setSelectedWorkerId((current) => {
          if (current && data.workers.some((w) => w.sessionId === current)) return current;
          return data.workers[0]?.sessionId ?? null;
        });
      }
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!controller.signal.aborted && mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const fetchWorkerLive = useCallback(async (targetSessionId: string | null) => {
    workerAbortRef.current?.abort();
    if (!targetSessionId) {
      setWorkerLive(null);
      setWorkerLiveLoading(false);
      return;
    }
    const controller = new AbortController();
    workerAbortRef.current = controller;
    setWorkerLiveLoading(true);
    try {
      const response = await fetch(`/api/fox/workers/${encodeURIComponent(targetSessionId)}/live`, {
        method: "GET",
        signal: controller.signal,
      });
      if (controller.signal.aborted || !mountedRef.current) return;
      if (!response.ok) return;
      const data: unknown = await response.json();
      if (controller.signal.aborted || !mountedRef.current) return;
      if (isFoxWorkerLiveSnapshot(data)) {
        setWorkerLive(data);
      }
    } finally {
      if (!controller.signal.aborted && mountedRef.current) {
        setWorkerLiveLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      wbAbortRef.current?.abort();
      workerAbortRef.current?.abort();
    };
  }, []);

  const liveSignature = `${live.sessions.length}:${live.runningSessionIds.size}:${live.awaitingInputIds.size}`;

  useEffect(() => {
    if (missionId !== prevMissionRef.current) {
      const previousMission = prevMissionRef.current;
      prevMissionRef.current = missionId;
      if (!missionId && previousMission !== null) {
        setSelectedWorkerId(null);
        setWorkerLive(null);
      }
      void fetchWorkbench(missionId);
      return;
    }
    if (!missionId) return;
    const timer = window.setTimeout(() => {
      void fetchWorkbench(missionId);
    }, DEBOUNCE_REFRESH_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [missionId, liveSignature, fetchWorkbench]);

  useEffect(() => {
    void fetchWorkerLive(selectedWorkerId);
  }, [selectedWorkerId, liveSignature, fetchWorkerLive]);

  const refreshWorkbench = useCallback(async () => {
    await fetchWorkbench(missionId);
  }, [missionId, fetchWorkbench]);

  const refreshWorkerLive = useCallback(async (sessionId?: string) => {
    await fetchWorkerLive(sessionId ?? selectedWorkerId);
  }, [selectedWorkerId, fetchWorkerLive]);

  const runMissionAction = useCallback(async (
    action: "pause" | "resume" | "stop" | "complete",
  ): Promise<WorkbenchActionOutcome> => {
    if (!missionId) return { ok: false, error: "No active mission" };
    try {
      const response = await fetch(`/api/fox/missions/${encodeURIComponent(missionId)}/workbench`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        blockers?: Array<{ code: string; message: string; itemId?: string }>;
      };
      if (!response.ok) {
        return {
          ok: false,
          error: data.error || `HTTP ${response.status}`,
          ...(Array.isArray(data.blockers) ? { blockers: data.blockers } : {}),
        };
      }
      await fetchWorkbench(missionId);
      await onStateMutated?.();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [missionId, fetchWorkbench, onStateMutated]);

  const toggleEvidenceCheckOff = useCallback(async (
    evidenceId: string,
    checkedOff: boolean,
  ): Promise<WorkbenchActionOutcome> => {
    if (!missionId) return { ok: false, error: "No active mission" };
    try {
      const response = await fetch(`/api/fox/missions/${encodeURIComponent(missionId)}/evidence`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ evidenceId, checkedOff }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        await fetchWorkbench(missionId);
        return { ok: false, error: data.error || `HTTP ${response.status}` };
      }
      await fetchWorkbench(missionId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [missionId, fetchWorkbench]);

  return {
    workbench,
    loading,
    error,
    selectedWorkerId,
    setSelectedWorkerId,
    workerLive,
    workerLiveLoading,
    refreshWorkbench,
    refreshWorkerLive,
    runMissionAction,
    toggleEvidenceCheckOff,
  };
}
