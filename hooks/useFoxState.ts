"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveSessionsSnapshot } from "@/lib/live-sessions-store";
import {
  isFoxStateSnapshot,
  isFoxWorkspaceInfo,
  type FoxActionKind,
  type FoxApprovalDecision,
  type FoxApprovalRequest,
  type FoxCustomRule,
  type FoxEmployeeCategory,
  type FoxMissionStatus,
  type FoxProjectWorkerBinding,
  type FoxRosterProfile,
  type FoxRuleScope,
  type FoxStateSnapshot,
  type FoxWorkspaceInfo,
} from "@/lib/fox/types";

const FOX_STATE_CHANNEL = "omp-web:fox-state";
const FOX_STATE_STORAGE_PING = "omp-web:fox-state-ping";
const DEBOUNCE_REFRESH_MS = 400;

export interface DecideApprovalOutcome {
  ok: boolean;
  conflict?: boolean;
  error?: string;
  approval?: FoxApprovalRequest;
}

export interface WorkerActionOutcome {
  ok: boolean;
  error?: string;
  code?: string;
  dirty?: boolean;
  data?: Record<string, unknown>;
}

export interface HireFoxEmployeeInput {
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
}

export interface UpdateFoxEmployeeInput {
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
  memoryContent?: string;
}

export interface FoxEmployeeDetailResult {
  ok: boolean;
  error?: string;
  employee?: FoxRosterProfile;
  memory?: { path: string; content: string; preview: string };
  activeWorkers?: FoxProjectWorkerBinding[];
}

export interface FoxEmployeeMutationOutcome {
  ok: boolean;
  error?: string;
  code?: string;
  employee?: FoxRosterProfile;
}

export interface ResetEmployeeContextOutcome {
  ok: boolean;
  error?: string;
  archivedCount?: number;
}

export interface UseFoxStateResult {
  state: FoxStateSnapshot | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  ensureWorkspace: () => Promise<FoxWorkspaceInfo | null>;
  bindPrimarySession: (input: { sessionId: string | null; hostId?: string; cwd?: string | null; resetEpoch?: boolean }) => Promise<boolean>;
  createMission: (input: { title: string; objective: string; sessionId: string; hostId?: string; cwd: string; workspaceRoots?: string[] }) => Promise<FoxStateSnapshot["missions"][number] | null>;
  updateMission: (missionId: string, patch: { status?: FoxMissionStatus; title?: string; sessionId?: string; cwd?: string }) => Promise<boolean>;
  archiveMission: (missionId: string) => Promise<boolean>;
  decideApproval: (approvalId: string, input: { decision: FoxApprovalDecision; ruleScope?: "mission" | "workspace"; denyReason?: string }) => Promise<DecideApprovalOutcome>;
  createRule: (input: { label: string; effect: "allow" | "read_only_lock"; actions: FoxActionKind[]; scope: FoxRuleScope }) => Promise<FoxCustomRule | null>;
  updateRule: (ruleId: string, patch: { enabled?: boolean; label?: string; actions?: FoxActionKind[] }) => Promise<boolean>;
  deleteRule: (ruleId: string) => Promise<boolean>;
  markInboxRead: (ids?: string[] | "all") => Promise<boolean>;
  dismissInboxEvent: (id: string) => Promise<boolean>;
  runWorkerAction: (sessionId: string, body: Record<string, unknown>) => Promise<WorkerActionOutcome>;
  getEmployeeDetail: (id: string) => Promise<FoxEmployeeDetailResult>;
  hireEmployee: (input: HireFoxEmployeeInput) => Promise<FoxEmployeeMutationOutcome>;
  updateEmployee: (id: string, patch: UpdateFoxEmployeeInput) => Promise<FoxEmployeeMutationOutcome>;
  fireEmployee: (id: string) => Promise<{ ok: boolean; error?: string }>;
  resetEmployeeContext: (id: string, options?: { workerId?: string; projectRoot?: string }) => Promise<ResetEmployeeContextOutcome>;
}

function broadcastFoxStateChange(): void {
  if (typeof window === "undefined") return;
  try {
    if (typeof BroadcastChannel === "function") {
      const channel = new BroadcastChannel(FOX_STATE_CHANNEL);
      channel.postMessage({ type: "fox_state_changed", at: Date.now() });
      channel.close();
    }
  } catch {
    // ignore environments without BroadcastChannel
  }
  try {
    window.localStorage.setItem(FOX_STATE_STORAGE_PING, String(Date.now()));
  } catch {
    // ignore storage failures
  }
}

/**
 * Shared client state hook for Primary FOX, parallel Topic Missions,
 * non-blocking approval cards, and Custom Rules (with multi-tab sync).
 */
export function useFoxState({
  live,
  enabled = true,
}: {
  live: LiveSessionsSnapshot;
  enabled?: boolean;
}): UseFoxStateResult {
  const [state, setState] = useState<FoxStateSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const initialLoadedRef = useRef(false);

  const fetchState = useCallback(async () => {
    if (!enabled) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    try {
      const response = await fetch("/api/fox/state", {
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
      if (isFoxStateSnapshot(data)) {
        setState(data);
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

  const signature = `${live.sessions.length}:${live.runningSessionIds.size}:${live.awaitingInputIds.size}`;

  useEffect(() => {
    if (!enabled) return;
    if (!initialLoadedRef.current) {
      initialLoadedRef.current = true;
      void fetchState();
      return;
    }
    const timer = window.setTimeout(() => {
      void fetchState();
    }, DEBOUNCE_REFRESH_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [enabled, signature, fetchState]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    let channel: BroadcastChannel | null = null;
    const onSync = () => {
      void fetchState();
    };
    try {
      if (typeof BroadcastChannel === "function") {
        channel = new BroadcastChannel(FOX_STATE_CHANNEL);
        channel.onmessage = onSync;
      }
    } catch {
      channel = null;
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === FOX_STATE_STORAGE_PING) onSync();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      channel?.close();
      window.removeEventListener("storage", onStorage);
    };
  }, [enabled, fetchState]);

  const ensureWorkspace = useCallback(async (): Promise<FoxWorkspaceInfo | null> => {
    try {
      const response = await fetch("/api/fox/workspace", {
        method: "POST",
      });
      if (!response.ok) return null;
      const data: unknown = await response.json();
      return isFoxWorkspaceInfo(data) ? data : null;
    } catch {
      return null;
    }
  }, []);

  const bindPrimarySession = useCallback(async (input: {
    sessionId: string | null;
    hostId?: string;
    cwd?: string | null;
    resetEpoch?: boolean;
  }): Promise<boolean> => {
    try {
      const response = await fetch("/api/fox/state", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) return false;
      await fetchState();
      broadcastFoxStateChange();
      return true;
    } catch {
      return false;
    }
  }, [fetchState]);

  const createMission = useCallback(async (input: {
    title: string;
    objective: string;
    sessionId: string;
    hostId?: string;
    cwd: string;
    workspaceRoots?: string[];
  }) => {
    try {
      const response = await fetch("/api/fox/missions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { mission?: FoxStateSnapshot["missions"][number] };
      await fetchState();
      broadcastFoxStateChange();
      return data.mission ?? null;
    } catch {
      return null;
    }
  }, [fetchState]);

  const updateMission = useCallback(async (
    missionId: string,
    patch: { status?: FoxMissionStatus; title?: string; sessionId?: string; cwd?: string },
  ): Promise<boolean> => {
    try {
      const response = await fetch(`/api/fox/missions/${encodeURIComponent(missionId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!response.ok) return false;
      await fetchState();
      broadcastFoxStateChange();
      return true;
    } catch {
      return false;
    }
  }, [fetchState]);

  const archiveMission = useCallback(async (missionId: string): Promise<boolean> => {
    return updateMission(missionId, { status: "archived" });
  }, [updateMission]);

  const decideApproval = useCallback(async (
    approvalId: string,
    input: { decision: FoxApprovalDecision; ruleScope?: "mission" | "workspace"; denyReason?: string },
  ): Promise<DecideApprovalOutcome> => {
    try {
      const response = await fetch(`/api/fox/approvals/${encodeURIComponent(approvalId)}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        conflict?: boolean;
        approval?: FoxApprovalRequest;
      };
      if (response.status === 409 && data.conflict) {
        await fetchState();
        broadcastFoxStateChange();
        return { ok: false, conflict: true, approval: data.approval };
      }
      if (!response.ok) {
        return { ok: false, error: data.error || `HTTP ${response.status}` };
      }
      await fetchState();
      broadcastFoxStateChange();
      return { ok: true, approval: data.approval };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [fetchState]);

  const createRule = useCallback(async (input: {
    label: string;
    effect: "allow" | "read_only_lock";
    actions: FoxActionKind[];
    scope: FoxRuleScope;
  }): Promise<FoxCustomRule | null> => {
    try {
      const response = await fetch("/api/fox/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { rule?: FoxCustomRule };
      await fetchState();
      broadcastFoxStateChange();
      return data.rule ?? null;
    } catch {
      return null;
    }
  }, [fetchState]);

  const updateRule = useCallback(async (
    ruleId: string,
    patch: { enabled?: boolean; label?: string; actions?: FoxActionKind[] },
  ): Promise<boolean> => {
    try {
      const response = await fetch("/api/fox/rules", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: ruleId, ...patch }),
      });
      if (!response.ok) return false;
      await fetchState();
      broadcastFoxStateChange();
      return true;
    } catch {
      return false;
    }
  }, [fetchState]);

  const deleteRule = useCallback(async (ruleId: string): Promise<boolean> => {
    try {
      const response = await fetch(`/api/fox/rules?id=${encodeURIComponent(ruleId)}`, {
        method: "DELETE",
      });
      if (!response.ok) return false;
      await fetchState();
      broadcastFoxStateChange();
      return true;
    } catch {
      return false;
    }
  }, [fetchState]);

  const markInboxRead = useCallback(async (ids?: string[] | "all"): Promise<boolean> => {
    try {
      const response = await fetch("/api/fox/inbox", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_read", ids: ids ?? "all" }),
      });
      if (!response.ok) return false;
      await fetchState();
      broadcastFoxStateChange();
      return true;
    } catch {
      return false;
    }
  }, [fetchState]);

  const dismissInboxEvent = useCallback(async (id: string): Promise<boolean> => {
    try {
      const response = await fetch("/api/fox/inbox", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss", id }),
      });
      if (!response.ok) return false;
      await fetchState();
      broadcastFoxStateChange();
      return true;
    } catch {
      return false;
    }
  }, [fetchState]);

  const runWorkerAction = useCallback(async (
    sessionId: string,
    body: Record<string, unknown>,
  ): Promise<WorkerActionOutcome> => {
    try {
      const response = await fetch(`/api/fox/workers/${encodeURIComponent(sessionId)}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        return {
          ok: false,
          error: typeof data.error === "string" ? data.error : `HTTP ${response.status}`,
          ...(typeof data.code === "string" ? { code: data.code } : {}),
          ...(data.dirty === true ? { dirty: true } : {}),
          data,
        };
      }
      await fetchState();
      broadcastFoxStateChange();
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [fetchState]);

  const getEmployeeDetail = useCallback(async (id: string): Promise<FoxEmployeeDetailResult> => {
    try {
      const response = await fetch(`/api/fox/employees/${encodeURIComponent(id)}`, {
        cache: "no-store",
      });
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        return {
          ok: false,
          error: typeof data.error === "string" ? data.error : `HTTP ${response.status}`,
        };
      }
      return {
        ok: true,
        employee: data.employee as FoxRosterProfile | undefined,
        memory: data.memory as { path: string; content: string; preview: string } | undefined,
        activeWorkers: Array.isArray(data.activeWorkers)
          ? (data.activeWorkers as FoxProjectWorkerBinding[])
          : undefined,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, []);

  const hireEmployee = useCallback(async (input: HireFoxEmployeeInput): Promise<FoxEmployeeMutationOutcome> => {
    try {
      const response = await fetch("/api/fox/employees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        return {
          ok: false,
          error: typeof data.error === "string" ? data.error : `HTTP ${response.status}`,
          ...(typeof data.code === "string" ? { code: data.code } : {}),
        };
      }
      await fetchState();
      broadcastFoxStateChange();
      return { ok: true, employee: data.employee as FoxRosterProfile | undefined };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [fetchState]);

  const updateEmployee = useCallback(async (
    id: string,
    patch: UpdateFoxEmployeeInput,
  ): Promise<FoxEmployeeMutationOutcome> => {
    try {
      const response = await fetch(`/api/fox/employees/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        return {
          ok: false,
          error: typeof data.error === "string" ? data.error : `HTTP ${response.status}`,
          ...(typeof data.code === "string" ? { code: data.code } : {}),
        };
      }
      await fetchState();
      broadcastFoxStateChange();
      return { ok: true, employee: data.employee as FoxRosterProfile | undefined };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [fetchState]);

  const fireEmployee = useCallback(async (id: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      const response = await fetch(`/api/fox/employees/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        return {
          ok: false,
          error: typeof data.error === "string" ? data.error : `HTTP ${response.status}`,
        };
      }
      await fetchState();
      broadcastFoxStateChange();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [fetchState]);

  const resetEmployeeContext = useCallback(async (
    id: string,
    options?: { workerId?: string; projectRoot?: string },
  ): Promise<ResetEmployeeContextOutcome> => {
    try {
      const response = await fetch(`/api/fox/employees/${encodeURIComponent(id)}/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reset_context",
          ...(options?.workerId ? { workerId: options.workerId } : {}),
          ...(options?.projectRoot ? { projectRoot: options.projectRoot } : {}),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        return {
          ok: false,
          error: typeof data.error === "string" ? data.error : `HTTP ${response.status}`,
        };
      }
      await fetchState();
      broadcastFoxStateChange();
      return {
        ok: true,
        archivedCount: typeof data.archivedWorkers === "number" ? data.archivedWorkers : 0,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [fetchState]);

  return {
    state,
    loading,
    error,
    refresh: fetchState,
    ensureWorkspace,
    bindPrimarySession,
    createMission,
    updateMission,
    archiveMission,
    decideApproval,
    createRule,
    updateRule,
    deleteRule,
    markInboxRead,
    dismissInboxEvent,
    runWorkerAction,
    getEmployeeDetail,
    hireEmployee,
    updateEmployee,
    fireEmployee,
    resetEmployeeContext,
  };
}
