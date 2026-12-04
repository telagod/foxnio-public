"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Eraser, MoreHorizontal, Pencil, Plus, RefreshCw, RotateCcw, Search, Sparkles, Trash2, Wand2, X } from "lucide-react";
import { Alert } from "@/components/ui/field";
import { ThemedSelect } from "@/components/ui/primitives";
import { useI18n } from "@/lib/i18n";
import { formatCost, formatTokens } from "@/lib/subagent-format";
import { SettingsGroup } from "./SettingsPrimitives";

interface BankSummary {
  bank: string;
  isDefault: boolean;
  workingCount: number;
  episodicCount: number;
  factsCount: number;
  triplesCount: number;
  totalCount: number;
  updatedAt: number;
}

interface MemoryEntry {
  id: string;
  bank: string;
  sourceTable: "working_memory" | "episodic_memory" | "facts";
  content: string;
  memoryType: string;
  scope: string;
  importance: number;
  source: string | null;
  timestamp: string | null;
  createdAt: string | null;
  recallCount: number;
  supersededBy?: string | null;
}

interface DistillCuratePreviewItemView {
  action: "rewrite" | "supersede" | "promote";
  bank: string;
  targetBank?: string;
  memoryType?: string;
  beforeSnippets: string[];
  afterContent?: string;
  reason?: string;
}

interface DistillApplySummaryView {
  skillsWritten: number;
  promptsUpdated: number;
  mergedCount: number;
  promotedCount: number;
  supersededCount: number;
  reclassifiedCount: number;
  skillsConsolidated?: number;
  skillsDemotedToMemory?: number;
  skillsNormalized?: number;
  skillsArchived?: number;
}

interface MemoryConfigStatus {
  backend: string;
  scoping: string;
  autoRecall: boolean;
  autoRetain: boolean;
  autolearnEnabled: boolean;
  legacyFoxMemoryExists?: boolean;
  legacyFoxMemoryPendingCount?: number;
}

interface MemoryHealthSummary {
  lastDistilledAt: string | null;
  lastBatchId: string | null;
  totalBanks: number;
  activeWorkingCount: number;
  activeEpisodicCount: number;
  newHighSignalSinceLastDistill: number;
  duplicateClusterCount: number;
  noiseTranscriptCount: number;
  fragmentBankEntryCount: number;
  staleZeroRecallCount: number;
  supersededCount: number;
}

interface BuiltinLocalModelInfoView {
  key: string;
  selector: string;
  repo: string;
  label: string;
  description: string;
  cached: boolean;
  recommended?: boolean;
}

interface DistillQueueSummaryView {
  totalActiveCount: number;
  reviewedCount: number;
  pendingAllCount: number;
  pendingSkillsCount: number;
  pendingCurateCount: number;
  pendingProposalCount: number;
  installedSkillCount?: number;
  skillIssueCount?: number;
  skillOverlapClusterCount?: number;
  pendingSkillAuditCount?: number;
  upToDate: boolean;
  lastCompletedAt: string | null;
}

interface DistillRuntimeView {
  configuredJudge: string;
  judgeModel: string;
  judgeMode: "jev-systemone" | "fast-llm-batch" | "omp-local-tiny" | "local-heuristic";
  synthesizerModel: string;
  availableSystemOneJudges: string[];
  recommendedSystemOneJudge: string | null;
  freeCloudJudge?: string | null;
  engineMode?: "configured" | "free_cloud" | "omp_local";
  localModelKey?: string;
  autoApplyCurate?: boolean;
  builtinLocalModels?: BuiltinLocalModelInfoView[];
}

interface DistillProposalView {
  id: string;
  kind: "skill" | "prompt" | "curate" | "skill_curate";
  status: "pending" | "applied" | "dismissed";
  title: string;
  rationale: string;
  confidence: number;
  evidenceIds: string[];
  payload: Record<string, unknown>;
}

interface DistillStageUsageView {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

interface DistillJobUsageView {
  stage1: DistillStageUsageView;
  stage2: DistillStageUsageView;
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalCostUsd: number;
  costKnown: boolean;
}

function formatDistillCost(costUsd: number, costKnown: boolean): string | null {
  if (!costKnown && costUsd <= 0) return null;
  if (costUsd <= 0) return "$0.00";
  if (costUsd < 0.0001) return "<$0.0001";
  return formatCost(costUsd) ?? "$0.00";
}

interface DistillJobView {
  id: string;
  focus: "all" | "skills" | "skill_audit" | "preferences" | "prompt_audit" | "memory_health";
  status: "running" | "completed" | "failed" | "cancelled";
  stage: "stage0_scan" | "stage1_judge" | "stage2_synthesize" | "done";
  progress: {
    stage1Done: number;
    stage1Total: number;
    stage2Done: number;
    stage2Total: number;
    statusNote?: string;
  };
  timings: {
    totalMs?: number;
  };
  runtime: DistillRuntimeView;
  usage?: DistillJobUsageView;
  proposals: DistillProposalView[];
  appliedBatchIds: string[];
  autoAppliedSummary?: DistillApplySummaryView;
  error?: string;
}

interface DistillStateResponse {
  activeJob: DistillJobView | null;
  recentJobs: DistillJobView[];
  runtime: DistillRuntimeView;
  queue?: DistillQueueSummaryView;
}

function formatProposalPreview(proposal: DistillProposalView): string {
  const p = proposal.payload ?? {};
  if (proposal.kind === "skill") {
    return typeof p.content === "string" ? p.content : JSON.stringify(p, null, 2);
  }
  if (proposal.kind === "prompt") {
    return typeof p.afterContent === "string" ? p.afterContent : JSON.stringify(p, null, 2);
  }
  const ops = Array.isArray(p.ops) ? p.ops : [];
  return JSON.stringify(ops, null, 2);
}

function formatBankLabel(bank: string, defaultLabel: string): string {
  if (bank === "default") return defaultLabel;
  const match = /^(.+)-[a-z0-9]{8,}$/.exec(bank);
  return match ? match[1] : bank;
}

function rowKey(entry: Pick<MemoryEntry, "bank" | "sourceTable" | "id">): string {
  return `${entry.bank}:${entry.sourceTable}:${entry.id}`;
}

export function OmpMemoryExplorer({ onRunFoxPrompt }: { onRunFoxPrompt?: (prompt: string) => void } = {}) {
  const { t } = useI18n();
  const [config, setConfig] = useState<MemoryConfigStatus | null>(null);
  const [health, setHealth] = useState<MemoryHealthSummary | null>(null);
  const [banks, setBanks] = useState<BankSummary[]>([]);
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedBank, setSelectedBank] = useState<string>("all");
  const [sourceTable, setSourceTable] = useState<string>("all");
  const [memoryStatus, setMemoryStatus] = useState<"active" | "curated" | "superseded">("active");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [addOpen, setAddOpen] = useState(false);
  const [newContent, setNewContent] = useState("");
  const [adding, setAdding] = useState(false);
  const [migrating, setMigrating] = useState(false);

  const [editingRowKey, setEditingRowKey] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState("");
  const [busyRowKey, setBusyRowKey] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const [distillState, setDistillState] = useState<DistillStateResponse | null>(null);
  const [startingDistill, setStartingDistill] = useState(false);
  const [distillBusyAction, setDistillBusyAction] = useState<string | null>(null);
  const [proposalFilter, setProposalFilter] = useState<"all" | "skill_curate" | "skill" | "prompt" | "curate">("all");
  const [selectedProposalIds, setSelectedProposalIds] = useState<Set<string>>(() => new Set());
  const [applyFeedback, setApplyFeedback] = useState<(DistillApplySummaryView & { batchId?: string }) | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const lastAutoSelectedJobIdRef = useRef<string | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const wasRunningJobIdRef = useRef<string | null>(null);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      setDebouncedQuery("");
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 90);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const syncSelectedProposalsFromJob = useCallback((job: DistillJobView | null | undefined) => {
    if (!job || job.status !== "completed") return;
    if (lastAutoSelectedJobIdRef.current === job.id) return;
    lastAutoSelectedJobIdRef.current = job.id;
    setSelectedProposalIds(new Set(job.proposals.filter((p) => p.status === "pending").map((p) => p.id)));
  }, []);

  const loadDistillState = useCallback(async () => {
    try {
      const res = await fetch("/api/omp-memory/distill", { method: "GET" });
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as DistillStateResponse | null;
      if (!data || !data.runtime) return;
      setDistillState(data);
      const latest = data.activeJob ?? data.recentJobs?.[0] ?? null;
      syncSelectedProposalsFromJob(latest);
    } catch {
      // Optional background status endpoint; keep silent when offline or unmocked.
    }
  }, [syncSelectedProposalsFromJob]);

  const loadMemories = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("bank", selectedBank);
      params.set("sourceTable", sourceTable);
      params.set("status", memoryStatus);
      if (debouncedQuery) params.set("q", debouncedQuery);
      params.set("limit", "80");

      const response = await fetch(`/api/omp-memory?${params.toString()}`, { method: "GET" });
      if (seq !== requestSeqRef.current) return;
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setError(body.error || `HTTP ${response.status}`);
        return;
      }
      const data = (await response.json().catch(() => ({}))) as {
        config?: MemoryConfigStatus;
        health?: MemoryHealthSummary;
        banks?: BankSummary[];
        entries?: MemoryEntry[];
      };
      if (seq !== requestSeqRef.current) return;
      if (data.config) setConfig(data.config);
      if (data.health) setHealth(data.health);
      if (Array.isArray(data.banks)) setBanks(data.banks);
      if (Array.isArray(data.entries)) setEntries(data.entries);
      setError(null);
    } catch (err) {
      if (seq === requestSeqRef.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [selectedBank, sourceTable, memoryStatus, debouncedQuery]);

  useEffect(() => {
    void loadMemories();
    void loadDistillState();
  }, [loadMemories, loadDistillState]);

  const activeRunningJob = distillState?.activeJob?.status === "running" ? distillState.activeJob : null;
  useEffect(() => {
    if (!activeRunningJob) return;
    const timer = setInterval(() => {
      void loadDistillState();
    }, 900);
    return () => clearInterval(timer);
  }, [activeRunningJob, loadDistillState]);

  useEffect(() => {
    if (activeRunningJob) {
      wasRunningJobIdRef.current = activeRunningJob.id;
      return;
    }
    const finishedId = wasRunningJobIdRef.current;
    if (!finishedId) return;
    wasRunningJobIdRef.current = null;
    const finishedJob = distillState?.recentJobs?.find((j) => j.id === finishedId);
    if (finishedJob && (finishedJob.autoAppliedSummary || (finishedJob.appliedBatchIds?.length ?? 0) > 0)) {
      void loadMemories();
    }
  }, [activeRunningJob, distillState?.recentJobs, loadMemories]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreMenuOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [moreMenuOpen]);

  const displayedJob = distillState?.activeJob ?? distillState?.recentJobs?.[0] ?? null;

  const handleStartDistill = async (
    focus: "all" | "skills" | "skill_audit" | "memory_health",
    options?: { since?: "incremental" | "all"; resetReviewed?: boolean },
  ) => {
    if (startingDistill || activeRunningJob) return;
    setMoreMenuOpen(false);
    setStartingDistill(true);
    setApplyFeedback(null);
    setError(null);
    try {
      const response = await fetch("/api/omp-memory/distill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "start",
          focus,
          since: options?.since ?? "incremental",
          autoApplyCurate: distillState?.runtime?.autoApplyCurate ?? true,
          ...(options?.resetReviewed ? { resetReviewed: true } : {}),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        job?: DistillJobView;
        runtime?: DistillRuntimeView;
        queue?: DistillQueueSummaryView;
      };
      if (!response.ok || body.error) {
        setError(body.error || `HTTP ${response.status}`);
        return;
      }
      if (body.job) {
        syncSelectedProposalsFromJob(body.job);
        setDistillState((prev) => ({
          activeJob: body.job!.status === "running" ? body.job! : null,
          recentJobs: [body.job!, ...(prev?.recentJobs ?? []).filter((j) => j.id !== body.job!.id)].slice(0, 10),
          runtime: body.runtime ?? prev?.runtime ?? body.job!.runtime,
          queue: body.queue ?? prev?.queue,
        }));
        if (
          body.job.status !== "running" &&
          (body.job.autoAppliedSummary || (body.job.appliedBatchIds?.length ?? 0) > 0)
        ) {
          await loadMemories();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingDistill(false);
    }
  };

  const handleSetEngine = async (input: {
    engineMode?: "configured" | "free_cloud" | "omp_local";
    localModelKey?: string;
    autoApplyCurate?: boolean;
  }) => {
    if (distillBusyAction || activeRunningJob) return;
    setDistillBusyAction("set_engine");
    setError(null);
    try {
      const res = await fetch("/api/omp-memory/distill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_engine", ...input }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; runtime?: DistillRuntimeView };
      if (!res.ok || body.error) {
        setError(body.error || `HTTP ${res.status}`);
        return;
      }
      if (body.runtime) {
        setDistillState((prev) => (prev ? { ...prev, runtime: body.runtime! } : prev));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDistillBusyAction(null);
    }
  };

  const handleCancelDistill = async (jobId: string) => {
    if (distillBusyAction) return;
    setDistillBusyAction("cancel");
    try {
      const res = await fetch("/api/omp-memory/distill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", jobId }),
      });
      if (res.ok) await loadDistillState();
    } finally {
      setDistillBusyAction(null);
    }
  };

  const handleApplySelected = async () => {
    if (!displayedJob || selectedProposalIds.size === 0 || distillBusyAction) return;
    setDistillBusyAction("apply");
    setError(null);
    try {
      const res = await fetch("/api/omp-memory/distill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply",
          jobId: displayedJob.id,
          proposalIds: [...selectedProposalIds],
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        job?: DistillJobView;
        health?: MemoryHealthSummary;
        batchIds?: string[];
        summary?: DistillApplySummaryView;
        queue?: DistillQueueSummaryView;
      };
      if (!res.ok || body.error) {
        setError(body.error || `HTTP ${res.status}`);
        return;
      }
      if (body.job) {
        setDistillState((prev) =>
          prev
            ? {
                ...prev,
                recentJobs: prev.recentJobs.map((j) => (j.id === body.job!.id ? body.job! : j)),
                ...(body.queue ? { queue: body.queue } : {}),
              }
            : prev,
        );
        setSelectedProposalIds(new Set());
      } else if (body.queue) {
        setDistillState((prev) => (prev ? { ...prev, queue: body.queue } : prev));
      }
      if (body.summary) {
        setApplyFeedback({ ...body.summary, batchId: body.batchIds?.[0] });
      } else {
        const appliedProps = (body.job?.proposals ?? displayedJob.proposals).filter((p) => selectedProposalIds.has(p.id));
        setApplyFeedback({
          skillsWritten: appliedProps.filter((p) => p.kind === "skill").length,
          promptsUpdated: appliedProps.filter((p) => p.kind === "prompt").length,
          mergedCount: 0,
          promotedCount: 0,
          supersededCount: 0,
          reclassifiedCount: 0,
          batchId: body.batchIds?.[0],
        });
      }
      if (body.health) setHealth(body.health);
      await loadMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDistillBusyAction(null);
    }
  };

  const handleDismissIds = async (ids: string[]) => {
    if (!displayedJob || ids.length === 0 || distillBusyAction) return;
    setDistillBusyAction("dismiss");
    setError(null);
    try {
      const res = await fetch("/api/omp-memory/distill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "dismiss",
          jobId: displayedJob.id,
          proposalIds: ids,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; job?: DistillJobView; queue?: DistillQueueSummaryView };
      if (!res.ok || body.error) {
        setError(body.error || `HTTP ${res.status}`);
        return;
      }
      if (body.job) {
        setDistillState((prev) =>
          prev
            ? {
                ...prev,
                recentJobs: prev.recentJobs.map((j) => (j.id === body.job!.id ? body.job! : j)),
                ...(body.queue ? { queue: body.queue } : {}),
              }
            : prev,
        );
        setSelectedProposalIds((prev) => {
          const next = new Set(prev);
          for (const id of ids) next.delete(id);
          return next;
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDistillBusyAction(null);
    }
  };

  const handleDismissSelected = () => handleDismissIds([...selectedProposalIds]);
  const handleDismissAll = (pendingIds: string[]) => handleDismissIds(pendingIds);

  const handleRollbackBatch = async (batchId: string) => {
    if (!displayedJob || distillBusyAction) return;
    setDistillBusyAction("rollback");
    setError(null);
    try {
      const res = await fetch("/api/omp-memory/distill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rollback", batchId, jobId: displayedJob.id }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        job?: DistillJobView | null;
        health?: MemoryHealthSummary;
        queue?: DistillQueueSummaryView;
      };
      if (!res.ok || body.error) {
        setError(body.error || `HTTP ${res.status}`);
        return;
      }
      if (body.job || body.queue) {
        setDistillState((prev) =>
          prev
            ? {
                ...prev,
                ...(body.job ? { recentJobs: prev.recentJobs.map((j) => (j.id === body.job!.id ? body.job! : j)) } : {}),
                ...(body.queue ? { queue: body.queue } : {}),
              }
            : prev,
        );
      }
      setApplyFeedback(null);
      if (body.job) {
        setSelectedProposalIds(new Set(body.job.proposals.filter((p) => p.status === "pending").map((p) => p.id)));
      }
      if (body.health) setHealth(body.health);
      await loadMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDistillBusyAction(null);
    }
  };

  const handleUseSystemOneJudge = async (modelSelector: string) => {
    if (distillBusyAction) return;
    setDistillBusyAction("set_judge");
    setError(null);
    try {
      const res = await fetch("/api/omp-memory/distill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "use_systemone_judge", modelSelector }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; runtime?: DistillRuntimeView };
      if (!res.ok || body.error) {
        setError(body.error || `HTTP ${res.status}`);
        return;
      }
      if (body.runtime) {
        setDistillState((prev) => (prev ? { ...prev, runtime: body.runtime! } : prev));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDistillBusyAction(null);
    }
  };

  const handleAddMemory = async (event: FormEvent) => {
    event.preventDefault();
    const content = newContent.trim();
    if (!content || adding) return;
    setAdding(true);
    setError(null);
    try {
      const targetBank = selectedBank === "all" ? "default" : selectedBank;
      const response = await fetch("/api/omp-memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content,
          bank: targetBank,
          scope: targetBank === "default" ? "global" : "project",
          memoryType: "instruction",
          importance: 0.85,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setError(body.error || `HTTP ${response.status}`);
        return;
      }
      setNewContent("");
      setAddOpen(false);
      await Promise.all([loadMemories(), loadDistillState()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(false);
    }
  };

  const handleMigrateLegacy = async () => {
    if (migrating) return;
    setMigrating(true);
    setError(null);
    try {
      const response = await fetch("/api/omp-memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "migrate_fox_memory_md",
          bank: selectedBank === "all" ? "default" : selectedBank,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setError(body.error || `HTTP ${response.status}`);
        return;
      }
      await Promise.all([loadMemories(), loadDistillState()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMigrating(false);
    }
  };

  const handleSaveEdit = async (entry: MemoryEntry) => {
    const trimmed = editingContent.trim();
    if (!trimmed || entry.sourceTable === "facts") return;
    const key = rowKey(entry);
    setBusyRowKey(key);
    setError(null);
    try {
      const response = await fetch("/api/omp-memory", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: entry.id,
          bank: entry.bank,
          sourceTable: entry.sourceTable,
          content: trimmed,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setError(body.error || `HTTP ${response.status}`);
        return;
      }
      setEditingRowKey(null);
      setEditingContent("");
      await Promise.all([loadMemories(), loadDistillState()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRowKey(null);
    }
  };

  const handleDeleteEntry = async (entry: MemoryEntry) => {
    const key = rowKey(entry);
    setBusyRowKey(key);
    setError(null);
    try {
      const response = await fetch("/api/omp-memory", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: entry.id,
          bank: entry.bank,
          sourceTable: entry.sourceTable,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setError(body.error || `HTTP ${response.status}`);
        return;
      }
      if (editingRowKey === key) {
        setEditingRowKey(null);
        setEditingContent("");
      }
      await Promise.all([loadMemories(), loadDistillState()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRowKey(null);
    }
  };

  const handleRestoreEntry = async (entry: MemoryEntry) => {
    if (entry.sourceTable !== "working_memory" && entry.sourceTable !== "episodic_memory") return;
    const key = rowKey(entry);
    setBusyRowKey(key);
    setError(null);
    try {
      const response = await fetch("/api/omp-memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "restore_entry",
          id: entry.id,
          bank: entry.bank,
          sourceTable: entry.sourceTable,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setError(body.error || `HTTP ${response.status}`);
        return;
      }
      const body = (await response.json().catch(() => ({}))) as { health?: MemoryHealthSummary };
      if (body.health) setHealth(body.health);
      await Promise.all([loadMemories(), loadDistillState()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRowKey(null);
    }
  };

  const totalAcrossBanks = banks.reduce((sum, b) => sum + b.totalCount, 0);
  const tableLabel = (table: MemoryEntry["sourceTable"]) => {
    if (table === "working_memory") return t("ompMemory.tableWorking");
    if (table === "episodic_memory") return t("ompMemory.tableEpisodic");
    return t("ompMemory.tableFacts");
  };

  return (
    <SettingsGroup
      testId="fox-settings-memory"
      searchId="fox-memory"
      title={t("ompMemory.title")}
      description={t("ompMemory.description")}
      action={(
        <div className="omp-memory-header-actions">
          <button
            type="button"
            className="settings-header-btn ui-focus-ring"
            data-testid="omp-memory-add-toggle"
            aria-expanded={addOpen}
            onClick={() => setAddOpen((prev) => !prev)}
          >
            <Plus size={12} aria-hidden="true" />
            <span>{t("ompMemory.addToggle")}</span>
          </button>
          <button
            type="button"
            className="fox-icon-btn ui-focus-ring"
            data-testid="omp-memory-refresh"
            title={t("ompMemory.refresh")}
            aria-label={t("ompMemory.refresh")}
            disabled={loading}
            onClick={() => { void loadMemories(); }}
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : undefined} aria-hidden="true" />
          </button>
        </div>
      )}
    >
      <div className="omp-memory-root">
        {error && (
          <div className="omp-memory-alert-band">
            <Alert variant="error" description={error} onDismiss={() => setError(null)} />
          </div>
        )}

        {config && (
          <div className="omp-memory-statusbar">
            <div className="omp-memory-status-info">
              <span
                className={`omp-memory-status-dot ${config.backend === "mnemopi" ? "is-active" : ""}`}
                aria-hidden="true"
              />
              <span>
                {t("ompMemory.statusBackend", { backend: config.backend })}
                {" · "}
                {t("ompMemory.statusScoping", { scoping: config.scoping })}
                {" · "}
                {config.autolearnEnabled ? t("ompMemory.statusAutolearnOn") : t("ompMemory.statusAutolearnOff")}
              </span>
            </div>
            <span className="omp-memory-status-count">
              {t("ompMemory.entriesSummary", { total: totalAcrossBanks, shown: entries.length })}
            </span>
          </div>
        )}

        {(health || distillState) && (() => {
          const runtime = distillState?.runtime;
          const engineMode = runtime?.engineMode ?? "configured";
          const localModels = runtime?.builtinLocalModels ?? [];
          const selectedLocalKey = runtime?.localModelKey ?? localModels[0]?.key ?? "lfm2-1.2b";
          const freeCloudJudge = runtime?.freeCloudJudge ?? null;
          const autoApplyCurate = runtime?.autoApplyCurate ?? true;
          const queue = distillState?.queue;
          const hasQueue = Boolean(queue);
          const pendingProposals =
            queue?.pendingProposalCount ??
            (displayedJob?.status === "completed"
              ? displayedJob.proposals.filter((p) => p.status === "pending").length
              : 0);
          const hasUndecidedProposals = pendingProposals > 0;
          const isRunning = Boolean(activeRunningJob);
          const isUpToDate = !isRunning && !hasUndecidedProposals && hasQueue && Boolean(queue?.upToDate);
          const cardState: "running" | "needs_review" | "up_to_date" | "ready" = isRunning
            ? "running"
            : hasUndecidedProposals
              ? "needs_review"
              : isUpToDate
                ? "up_to_date"
                : "ready";
          const pendingAll = queue?.pendingAllCount ?? 0;
          const pendingSkills = queue?.pendingSkillsCount ?? 0;
          const pendingCurate = queue?.pendingCurateCount ?? 0;
          const pendingSkillAudit = queue?.pendingSkillAuditCount ?? 0;
          const reviewedCount = queue?.reviewedCount ?? 0;
          const totalActiveCount = queue?.totalActiveCount ?? 0;
          const skillsDisabled =
            startingDistill || isRunning || hasUndecidedProposals || (hasQueue && pendingSkills === 0);
          const curateDisabled =
            startingDistill || isRunning || hasUndecidedProposals || (hasQueue && pendingCurate === 0);
          const skillAuditDisabled =
            startingDistill || isRunning || hasUndecidedProposals || (hasQueue && queue?.installedSkillCount === 0);
          const showRescanButton =
            hasQueue && !isRunning && !hasUndecidedProposals && (isUpToDate || reviewedCount > 0);
          const modeLabel = runtime
            ? runtime.judgeMode === "omp-local-tiny"
              ? t("ompMemory.distillModeOmpLocal")
              : runtime.judgeMode === "jev-systemone"
                ? t("ompMemory.distillModeJev")
                : runtime.judgeMode === "fast-llm-batch"
                  ? t("ompMemory.distillModeFastBatch")
                  : t("ompMemory.distillModeLocal")
            : null;
          const engineOptions = runtime
            ? [
                { value: "configured", label: t("ompMemory.distillEngineConfigured") },
                ...(freeCloudJudge || engineMode === "free_cloud"
                  ? [
                      {
                        value: "free_cloud",
                        label: t("ompMemory.distillEngineFreeCloud", {
                          model: freeCloudJudge || runtime.judgeModel || "jev-1.13-free",
                        }),
                      },
                    ]
                  : []),
                { value: "omp_local", label: t("ompMemory.distillEngineOmpLocal") },
              ]
            : [];
          const filteredProposals = displayedJob
            ? displayedJob.proposals.filter((p) => proposalFilter === "all" || p.kind === proposalFilter)
            : [];
          const pendingIds = displayedJob
            ? displayedJob.proposals.filter((p) => p.status === "pending").map((p) => p.id)
            : [];
          const selectedPendingCount = [...selectedProposalIds].filter((id) => pendingIds.includes(id)).length;
          const stageText =
            displayedJob?.status === "running"
              ? displayedJob.stage === "stage0_scan"
                ? t("ompMemory.distillStageScan")
                : displayedJob.stage === "stage1_judge"
                  ? t("ompMemory.distillStageJudge", {
                      done: displayedJob.progress.stage1Done,
                      total: displayedJob.progress.stage1Total,
                    })
                  : t("ompMemory.distillStageSynth", {
                      done: displayedJob.progress.stage2Done,
                      total: displayedJob.progress.stage2Total,
                    })
              : null;
          const progressPct =
            displayedJob?.status === "running"
              ? displayedJob.stage === "stage0_scan"
                ? 8
                : displayedJob.stage === "stage1_judge"
                  ? Math.min(
                      72,
                      10 +
                        Math.round(
                          (displayedJob.progress.stage1Done / Math.max(1, displayedJob.progress.stage1Total)) * 62,
                        ),
                    )
                  : Math.min(
                      96,
                      72 +
                        Math.round(
                          (displayedJob.progress.stage2Done / Math.max(1, displayedJob.progress.stage2Total)) * 24,
                        ),
                    )
              : 0;
          const lastBatchId = displayedJob?.appliedBatchIds?.[displayedJob.appliedBatchIds.length - 1];
          const autoSummary = displayedJob?.status === "completed" ? displayedJob.autoAppliedSummary : undefined;
          const autoAppliedCount = autoSummary
            ? autoSummary.supersededCount +
              autoSummary.mergedCount +
              autoSummary.promotedCount +
              autoSummary.reclassifiedCount
            : 0;

          return (
            <div className="omp-distill-card" data-testid="omp-distill-panel" data-state={cardState}>
              <div className="omp-distill-card-head">
                <div className="omp-distill-card-head-main">
                  <span className="omp-distill-panel-title">{t("ompMemory.distillPanelTitle")}</span>
                  {runtime && (
                    <div className="omp-distill-models">
                      <span className="omp-distill-model-chip">
                        <span>{t("ompMemory.distillJudgeLabel")}:</span>
                        <strong>{runtime.judgeModel || "local"}</strong>
                        {modeLabel && <span className="omp-distill-mode-tag">{modeLabel}</span>}
                      </span>
                      {runtime.synthesizerModel && (
                        <span className="omp-distill-model-chip">
                          <span>{t("ompMemory.distillSynthLabel")}:</span>
                          <strong>{runtime.synthesizerModel}</strong>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="omp-distill-card-controls">
                  {runtime && (
                    <ThemedSelect
                      className="omp-distill-engine-select"
                      data-testid="omp-distill-engine-select"
                      aria-label={t("ompMemory.distillEngineLabel")}
                      disabled={isRunning || Boolean(distillBusyAction) || startingDistill}
                      value={engineMode}
                      onChange={(nextMode) => {
                        const mode = nextMode as "configured" | "free_cloud" | "omp_local";
                        void handleSetEngine(
                          mode === "omp_local"
                            ? { engineMode: mode, localModelKey: selectedLocalKey }
                            : { engineMode: mode },
                        );
                      }}
                      options={engineOptions}
                    />
                  )}
                  {runtime && engineMode === "omp_local" && localModels.length > 0 && (
                    <ThemedSelect
                      className="omp-distill-local-select"
                      data-testid="omp-distill-local-model-select"
                      aria-label={t("ompMemory.distillLocalModelLabel")}
                      disabled={isRunning || Boolean(distillBusyAction) || startingDistill}
                      value={selectedLocalKey}
                      onChange={(nextKey) => {
                        void handleSetEngine({ engineMode: "omp_local", localModelKey: nextKey });
                      }}
                      options={localModels.map((m) => ({
                        value: m.key,
                        label: `${m.label} (${m.cached ? t("ompMemory.distillLocalModelCached") : t("ompMemory.distillLocalModelDownload")})`,
                      }))}
                    />
                  )}
                  <div className="omp-distill-more-wrap" ref={moreMenuRef}>
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring omp-distill-more-btn"
                      data-testid="omp-distill-more-btn"
                      aria-expanded={moreMenuOpen}
                      aria-haspopup="menu"
                      onClick={() => setMoreMenuOpen((prev) => !prev)}
                    >
                      <MoreHorizontal size={13} aria-hidden="true" />
                      <span>{t("ompMemory.distillMoreActions")}</span>
                    </button>
                    {moreMenuOpen && (
                      <div className="omp-distill-more-menu" data-testid="omp-distill-more-menu" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          className="omp-distill-more-item ui-focus-ring"
                          data-testid="omp-memory-action-skill-audit"
                          disabled={skillAuditDisabled || Boolean(distillBusyAction)}
                          onClick={() => {
                            void handleStartDistill("skill_audit");
                          }}
                        >
                          <Sparkles size={12} aria-hidden="true" />
                          <span>
                            {hasQueue && pendingSkillAudit > 0
                              ? t("ompMemory.distillSkillAuditCountButton", { count: pendingSkillAudit })
                              : t("ompMemory.distillSkillAuditButton")}
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="omp-distill-more-item ui-focus-ring"
                          data-testid="omp-memory-action-skills-prompts"
                          disabled={skillsDisabled || Boolean(distillBusyAction)}
                          onClick={() => {
                            void handleStartDistill("skills");
                          }}
                        >
                          <Wand2 size={12} aria-hidden="true" />
                          <span>
                            {hasQueue && pendingSkills > 0
                              ? t("ompMemory.distillSkillsPromptsCountButton", { count: pendingSkills })
                              : t("ompMemory.distillSkillsPromptsButton")}
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="omp-distill-more-item ui-focus-ring"
                          data-testid="omp-memory-action-curate"
                          disabled={curateDisabled || Boolean(distillBusyAction)}
                          onClick={() => {
                            void handleStartDistill("memory_health");
                          }}
                        >
                          <Eraser size={12} aria-hidden="true" />
                          <span>
                            {hasQueue && pendingCurate > 0
                              ? t("ompMemory.curateMemoriesCountButton", { count: pendingCurate })
                              : t("ompMemory.curateMemoriesButton")}
                          </span>
                        </button>
                        {showRescanButton && (
                          <button
                            type="button"
                            role="menuitem"
                            className="omp-distill-more-item ui-focus-ring"
                            data-testid="omp-memory-action-rescan-all"
                            disabled={Boolean(distillBusyAction)}
                            onClick={() => {
                              void handleStartDistill("all", { since: "all", resetReviewed: true });
                            }}
                          >
                            <RotateCcw size={12} aria-hidden="true" />
                            <span>{t("ompMemory.distillRescanAllButton")}</span>
                          </button>
                        )}
                        {lastBatchId && !isRunning && (
                          <button
                            type="button"
                            role="menuitem"
                            className="omp-distill-more-item ui-focus-ring"
                            data-testid="omp-distill-more-rollback-btn"
                            disabled={Boolean(distillBusyAction)}
                            onClick={() => {
                              setMoreMenuOpen(false);
                              void handleRollbackBatch(lastBatchId);
                            }}
                          >
                            <RotateCcw size={12} aria-hidden="true" />
                            <span>{t("ompMemory.distillRollbackBatch")}</span>
                          </button>
                        )}
                        {onRunFoxPrompt && (
                          <button
                            type="button"
                            role="menuitem"
                            className="omp-distill-more-item ui-focus-ring"
                            data-testid="omp-memory-action-open-chat"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              onRunFoxPrompt(t("ompMemory.distillAllPrompt"));
                            }}
                          >
                            <Sparkles size={12} aria-hidden="true" />
                            <span>{t("ompMemory.distillOpenInChat")}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {!isRunning && runtime?.recommendedSystemOneJudge && (
                <div className="omp-distill-recommend-banner">
                  <span>{t("ompMemory.distillRecommendSystemOne", { model: runtime.recommendedSystemOneJudge })}</span>
                  <button
                    type="button"
                    className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
                    data-testid="omp-distill-use-systemone-btn"
                    disabled={Boolean(distillBusyAction)}
                    onClick={() => {
                      void handleUseSystemOneJudge(runtime.recommendedSystemOneJudge!);
                    }}
                  >
                    <span>{t("ompMemory.distillUseSystemOneBtn")}</span>
                  </button>
                </div>
              )}

              {cardState === "running" && stageText && displayedJob && (
                <div className="omp-distill-progress" data-testid="omp-distill-progress">
                  <div className="omp-distill-progress-head">
                    <span className="omp-distill-progress-label">
                      <RefreshCw size={12} className="animate-spin" aria-hidden="true" />
                      <span>{stageText}</span>
                      {displayedJob.progress.statusNote && (
                        <span className="omp-distill-status-note" data-testid="omp-distill-status-note">
                          {displayedJob.progress.statusNote}
                        </span>
                      )}
                      {displayedJob.usage && displayedJob.usage.totalCalls > 0 && (() => {
                        const u = displayedJob.usage!;
                        const liveCost = formatDistillCost(u.totalCostUsd, u.costKnown);
                        const tok =
                          formatTokens(
                            u.totalInputTokens +
                              u.totalOutputTokens +
                              u.totalCacheReadTokens +
                              u.totalCacheWriteTokens,
                          ) ?? "0";
                        return (
                          <span className="omp-distill-live-cost" data-testid="omp-distill-live-cost">
                            {liveCost
                              ? t("ompMemory.distillCostLive", { cost: liveCost, tokens: tok })
                              : t("ompMemory.distillCostUnpriced", { tokens: tok })}
                          </span>
                        );
                      })()}
                    </span>
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                      data-testid="omp-distill-cancel-btn"
                      disabled={Boolean(distillBusyAction)}
                      onClick={() => {
                        void handleCancelDistill(displayedJob.id);
                      }}
                    >
                      <X size={12} aria-hidden="true" />
                      <span>{t("ompMemory.distillCancel")}</span>
                    </button>
                  </div>
                  <div className="omp-distill-progress-bar" aria-hidden="true">
                    <div className="omp-distill-progress-fill" style={{ width: `${progressPct}%` }} />
                  </div>
                </div>
              )}

              {cardState === "needs_review" && (
                <div className="omp-distill-state-row">
                  <span className="omp-memory-pending-hint" data-testid="omp-memory-pending-proposals-hint">
                    {t("ompMemory.distillPendingProposalsHint", { count: pendingProposals })}
                  </span>
                </div>
              )}

              {cardState === "up_to_date" && (
                <div className="omp-distill-state-row omp-distill-uptodate-row">
                  <span className="omp-memory-uptodate-badge" data-testid="omp-memory-uptodate-badge">
                    <Check size={12} aria-hidden="true" />
                    <span>
                      {t("ompMemory.distillUpToDateBadge", {
                        reviewed: reviewedCount,
                        total: totalActiveCount,
                      })}
                    </span>
                  </span>
                  <span className="omp-memory-health-stats">
                    {t("ompMemory.distillUpToDateSubtitle", {
                      reviewed: reviewedCount,
                      total: totalActiveCount,
                    })}
                  </span>
                </div>
              )}

              {cardState === "ready" && (
                <div className="omp-distill-ready-row">
                  <span className="omp-memory-health-stats">
                    {hasQueue
                      ? t("ompMemory.distillBacklogSummary", {
                          pending: pendingAll,
                          reviewed: reviewedCount,
                          signals: health?.newHighSignalSinceLastDistill ?? 0,
                          issues: (health?.duplicateClusterCount ?? 0) + (health?.noiseTranscriptCount ?? 0),
                          fragments: health?.fragmentBankEntryCount ?? 0,
                        })
                      : health
                        ? t("ompMemory.healthSummary", {
                            signals: health.newHighSignalSinceLastDistill,
                            issues: health.duplicateClusterCount + health.noiseTranscriptCount,
                            fragments: health.fragmentBankEntryCount,
                          })
                        : ""}
                    {hasQueue && pendingSkillAudit > 0
                      ? t("ompMemory.distillBacklogSkillsTag", { count: pendingSkillAudit })
                      : ""}
                  </span>
                  <div className="omp-distill-ready-controls">
                    {runtime && (
                      <label className="omp-distill-auto-apply">
                        <input
                          type="checkbox"
                          data-testid="omp-distill-auto-apply-toggle"
                          checked={autoApplyCurate}
                          disabled={Boolean(distillBusyAction) || startingDistill}
                          onChange={(e) => {
                            void handleSetEngine({ autoApplyCurate: e.target.checked });
                          }}
                        />
                        <span>{t("ompMemory.distillAutoApplyLabel")}</span>
                      </label>
                    )}
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
                      data-testid="omp-memory-action-distill-all"
                      disabled={startingDistill || Boolean(distillBusyAction)}
                      onClick={() => {
                        void handleStartDistill("all");
                      }}
                    >
                      <Sparkles size={12} aria-hidden="true" />
                      <span>
                        {hasQueue && pendingAll > 0
                          ? t("ompMemory.distillAllCountButton", { count: pendingAll })
                          : t("ompMemory.distillAllButton")}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {!isRunning && displayedJob?.status === "failed" && displayedJob.error && (
                <Alert variant="error" description={displayedJob.error} />
              )}

              {displayedJob && !isRunning && displayedJob.usage && displayedJob.usage.totalCalls > 0 && (() => {
                const u = displayedJob.usage!;
                const isLocalZero = displayedJob.runtime.judgeMode === "omp-local-tiny" && u.totalCostUsd === 0;
                const totalCost = formatDistillCost(u.totalCostUsd, u.costKnown);
                const s1Cost = u.costKnown ? (formatDistillCost(u.stage1.costUsd, true) ?? "$0.00") : "—";
                const s2Cost = u.costKnown ? (formatDistillCost(u.stage2.costUsd, true) ?? "$0.00") : "—";
                const totalTokens =
                  formatTokens(
                    u.totalInputTokens + u.totalOutputTokens + u.totalCacheReadTokens + u.totalCacheWriteTokens,
                  ) ?? "0";
                const inTokens =
                  formatTokens(u.totalInputTokens + u.totalCacheReadTokens + u.totalCacheWriteTokens) ?? "0";
                const outTokens = formatTokens(u.totalOutputTokens) ?? "0";
                return (
                  <div className="omp-distill-cost-bar" data-testid="omp-distill-cost-summary">
                    <span className="omp-distill-cost-total">
                      {isLocalZero
                        ? t("ompMemory.distillCostLocalFree", { calls: u.totalCalls })
                        : totalCost
                          ? t("ompMemory.distillCostTotal", { cost: totalCost })
                          : t("ompMemory.distillCostUnpriced", { tokens: totalTokens })}
                    </span>
                    <span className="omp-distill-cost-detail">
                      {t("ompMemory.distillCostBreakdown", {
                        s1Cost,
                        s1Calls: u.stage1.calls,
                        s2Cost,
                        s2Calls: u.stage2.calls,
                        input: inTokens,
                        output: outTokens,
                      })}
                    </span>
                  </div>
                );
              })()}

              {!isRunning && autoSummary && autoAppliedCount > 0 && (
                <div className="omp-distill-apply-feedback" data-testid="omp-distill-auto-applied-banner">
                  <span>
                    {t("ompMemory.distillAutoAppliedSummary", {
                      superseded: autoSummary.supersededCount,
                      merged: autoSummary.mergedCount,
                      promoted: autoSummary.promotedCount,
                    })}
                  </span>
                  <div className="omp-distill-apply-feedback-actions">
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                      onClick={() => {
                        setMemoryStatus("curated");
                        setSelectedBank("all");
                      }}
                    >
                      {t("ompMemory.distillJumpCurated")}
                    </button>
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                      onClick={() => {
                        setMemoryStatus("superseded");
                        setSelectedBank("all");
                      }}
                    >
                      {t("ompMemory.distillJumpSuperseded")}
                    </button>
                  </div>
                </div>
              )}

              {!isRunning && applyFeedback && (
                <div className="omp-distill-apply-feedback" data-testid="omp-distill-apply-feedback">
                  <span>
                    {t("ompMemory.distillApplyFeedback", {
                      superseded: applyFeedback.supersededCount,
                      merged: applyFeedback.mergedCount,
                      promoted: applyFeedback.promotedCount,
                      knowledge: applyFeedback.skillsWritten + applyFeedback.promptsUpdated,
                    })}
                    {((applyFeedback.skillsConsolidated ?? 0) +
                      (applyFeedback.skillsDemotedToMemory ?? 0) +
                      (applyFeedback.skillsNormalized ?? 0) +
                      (applyFeedback.skillsArchived ?? 0)) > 0
                      ? t("ompMemory.distillApplyFeedbackSkills", {
                          consolidated: applyFeedback.skillsConsolidated ?? 0,
                          demoted: applyFeedback.skillsDemotedToMemory ?? 0,
                          normalized: applyFeedback.skillsNormalized ?? 0,
                          archived: applyFeedback.skillsArchived ?? 0,
                        })
                      : ""}
                  </span>
                  <div className="omp-distill-apply-feedback-actions">
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                      data-testid="omp-distill-jump-curated"
                      onClick={() => {
                        setMemoryStatus("curated");
                        setSelectedBank("all");
                      }}
                    >
                      {t("ompMemory.distillJumpCurated")}
                    </button>
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                      data-testid="omp-distill-jump-superseded"
                      onClick={() => {
                        setMemoryStatus("superseded");
                        setSelectedBank("all");
                      }}
                    >
                      {t("ompMemory.distillJumpSuperseded")}
                    </button>
                    <button
                      type="button"
                      className="fox-icon-btn ui-focus-ring"
                      aria-label={t("ompMemory.cancel")}
                      onClick={() => setApplyFeedback(null)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {displayedJob && displayedJob.status === "completed" && !isRunning && (displayedJob.proposals.length > 0 || Boolean(lastBatchId)) && (
                <div className="omp-distill-inbox" data-testid="omp-distill-inbox">
                  <div className="omp-distill-inbox-toolbar">
                    <div className="omp-distill-filters">
                      {(["all", "skill_curate", "skill", "prompt", "curate"] as const).map((kindKey) => {
                        const labelKey =
                          kindKey === "all"
                            ? "ompMemory.distillFilterAll"
                            : kindKey === "skill_curate"
                              ? "ompMemory.distillFilterSkillCurate"
                              : kindKey === "skill"
                                ? "ompMemory.distillFilterSkill"
                                : kindKey === "prompt"
                                  ? "ompMemory.distillFilterPrompt"
                                  : "ompMemory.distillFilterCurate";
                        return (
                          <button
                            key={kindKey}
                            type="button"
                            className={`omp-distill-filter-btn ui-focus-ring${proposalFilter === kindKey ? " is-active" : ""}`}
                            onClick={() => setProposalFilter(kindKey)}
                          >
                            {t(labelKey)}
                          </button>
                        );
                      })}
                    </div>
                    <span className="omp-memory-status-count">
                      {t("ompMemory.distillCompletedIn", {
                        seconds: ((displayedJob.timings.totalMs ?? 0) / 1000).toFixed(1),
                        proposals: displayedJob.proposals.length,
                      })}
                    </span>
                  </div>

                  {filteredProposals.length === 0 ? (
                    <div className="fox-settings-empty">{t("ompMemory.distillEmptyProposals")}</div>
                  ) : (
                    <div className="omp-distill-proposal-list">
                      {filteredProposals.map((proposal) => {
                        const isChecked = selectedProposalIds.has(proposal.id);
                        const statusLabel =
                          proposal.status === "applied"
                            ? t("ompMemory.distillStatusApplied")
                            : proposal.status === "dismissed"
                              ? t("ompMemory.distillStatusDismissed")
                              : t("ompMemory.distillStatusPending");
                        return (
                          <div
                            key={proposal.id}
                            data-testid={`omp-distill-proposal-${proposal.id}`}
                            className={`omp-distill-proposal is-${proposal.status}`}
                          >
                            <div className="omp-distill-proposal-top">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                disabled={proposal.status !== "pending"}
                                aria-label={proposal.title}
                                onChange={(e) => {
                                  setSelectedProposalIds((prev) => {
                                    const next = new Set(prev);
                                    if (e.target.checked) next.add(proposal.id);
                                    else next.delete(proposal.id);
                                    return next;
                                  });
                                }}
                              />
                              <div className="omp-distill-proposal-main">
                                <div className="omp-distill-proposal-title-row">
                                  <span className="omp-distill-kind-pill">{proposal.kind}</span>
                                  <span className="omp-distill-proposal-title">{proposal.title}</span>
                                  <span className="omp-distill-status-pill">{statusLabel}</span>
                                  <span className="omp-distill-status-pill">{Math.round(proposal.confidence * 100)}%</span>
                                </div>
                                <div className="omp-distill-proposal-rationale">{proposal.rationale}</div>
                                <details className="omp-distill-preview">
                                  <summary>{t("ompMemory.distillPreviewToggle")}</summary>
                                  {proposal.kind === "curate" && Array.isArray(proposal.payload?.previewItems) && proposal.payload.previewItems.length > 0 ? (
                                    <div className="omp-distill-diff-list" data-testid="omp-distill-diff-preview">
                                      {(proposal.payload.previewItems as DistillCuratePreviewItemView[]).map((item, idx) => (
                                        <div key={`${proposal.id}-diff-${idx}`} className={`omp-distill-diff-item is-${item.action}`}>
                                          <div className="omp-distill-diff-head">
                                            <span className="omp-distill-kind-pill">
                                              {item.action === "rewrite"
                                                ? t("ompMemory.distillDiffAfter")
                                                : item.action === "promote"
                                                  ? t("ompMemory.distillDiffPromote")
                                                  : t("ompMemory.distillDiffArchive")}
                                            </span>
                                            <span>
                                              {formatBankLabel(item.bank, t("ompMemory.defaultBankLabel"))}
                                              {item.targetBank && item.targetBank !== item.bank
                                                ? ` -> ${formatBankLabel(item.targetBank, t("ompMemory.defaultBankLabel"))}`
                                                : ""}
                                              {item.memoryType ? ` · ${item.memoryType}` : ""}
                                            </span>
                                          </div>
                                          {item.beforeSnippets.length > 0 && (
                                            <div className="omp-distill-diff-before">
                                              <strong>{t("ompMemory.distillDiffBefore")}:</strong>{" "}
                                              {item.beforeSnippets.join(" | ")}
                                            </div>
                                          )}
                                          {item.afterContent && (
                                            <div className="omp-distill-diff-after">
                                              <strong>{t("ompMemory.distillDiffAfter")}:</strong> {item.afterContent}
                                            </div>
                                          )}
                                          {!item.afterContent && item.reason && (
                                            <div className="omp-distill-diff-reason">{item.reason}</div>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  ) : proposal.kind === "skill_curate" && proposal.payload?.op && typeof proposal.payload.op === "object" ? (() => {
                                    const op = proposal.payload.op as {
                                      action?: string;
                                      sourceSlugs?: string[];
                                      targetSlug?: string;
                                      afterContent?: string;
                                      memoryContent?: string;
                                      memoryBank?: string;
                                      memoryType?: string;
                                    };
                                    const snapshots = Array.isArray(proposal.payload.sourceSnapshots)
                                      ? (proposal.payload.sourceSnapshots as Array<{
                                          slug: string;
                                          score: number;
                                          health: string;
                                          issues: string[];
                                        }>)
                                      : [];
                                    const actionLabel =
                                      op.action === "merge_skills"
                                        ? t("ompMemory.distillSkillActionMerge", { count: op.sourceSlugs?.length ?? snapshots.length })
                                        : op.action === "demote_to_memory"
                                          ? t("ompMemory.distillSkillActionDemote")
                                          : op.action === "archive_skill"
                                            ? t("ompMemory.distillSkillActionArchive")
                                            : t("ompMemory.distillSkillActionRewrite");
                                    return (
                                      <div className="omp-distill-skill-diff" data-testid="omp-distill-skill-curate-preview">
                                        <div className="omp-distill-diff-head">
                                          <span className="omp-distill-kind-pill">{actionLabel}</span>
                                          <span>{t("ompMemory.distillSkillSourcesLabel")}: {(op.sourceSlugs ?? []).join(", ")}</span>
                                        </div>
                                        {snapshots.length > 0 && (
                                          <div className="omp-distill-skill-sources">
                                            {snapshots.map((snap) => (
                                              <div key={snap.slug} className="omp-distill-skill-source-row">
                                                <code>{snap.slug}</code>
                                                <span className="omp-distill-status-pill">{snap.score}/100</span>
                                                {snap.issues.length > 0 && (
                                                  <span className="omp-distill-diff-before">{snap.issues.join(", ")}</span>
                                                )}
                                              </div>
                                            ))}
                                          </div>
                                        )}
                                        {op.action === "demote_to_memory" && op.memoryContent && (
                                          <div className="omp-distill-diff-item is-rewrite">
                                            <div className="omp-distill-diff-head">
                                              <span>
                                                {t("ompMemory.distillSkillTargetMemoryLabel", {
                                                  bank: op.memoryBank || "default",
                                                  type: op.memoryType || "fact",
                                                })}
                                              </span>
                                            </div>
                                            <div className="omp-distill-diff-after">{op.memoryContent}</div>
                                          </div>
                                        )}
                                        {op.afterContent && (
                                          <div>
                                            <div className="omp-distill-diff-head" style={{ marginTop: 4 }}>
                                              <span>{t("ompMemory.distillSkillTargetSkillLabel")}: {op.targetSlug}</span>
                                            </div>
                                            <pre>{op.afterContent}</pre>
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })() : (
                                    <pre>{formatProposalPreview(proposal)}</pre>
                                  )}
                                </details>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {(pendingIds.length > 0 || Boolean(lastBatchId)) && (
                    <div className="omp-distill-inbox-actions">
                      <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                        {pendingIds.length > 0 && (
                          <>
                            <button
                              type="button"
                              className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                              onClick={() => setSelectedProposalIds(new Set(pendingIds))}
                            >
                              {t("ompMemory.distillSelectAll")}
                            </button>
                            <button
                              type="button"
                              className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                              onClick={() => setSelectedProposalIds(new Set())}
                            >
                              {t("ompMemory.distillClearSelection")}
                            </button>
                          </>
                        )}
                      </div>
                      <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                        {lastBatchId && (
                          <button
                            type="button"
                            className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                            data-testid="omp-distill-rollback-btn"
                            disabled={Boolean(distillBusyAction)}
                            onClick={() => { void handleRollbackBatch(lastBatchId); }}
                          >
                            <RotateCcw size={12} aria-hidden="true" />
                            <span>{t("ompMemory.distillRollbackBatch")}</span>
                          </button>
                        )}
                        {pendingIds.length > 0 && (
                          <>
                            <button
                              type="button"
                              className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                              data-testid="omp-distill-dismiss-all-btn"
                              disabled={Boolean(distillBusyAction)}
                              onClick={() => { void handleDismissAll(pendingIds); }}
                            >
                              <X size={12} aria-hidden="true" />
                              <span>{t("ompMemory.distillDismissAll")}</span>
                            </button>
                            <button
                              type="button"
                              className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                              disabled={selectedPendingCount === 0 || Boolean(distillBusyAction)}
                              onClick={() => { void handleDismissSelected(); }}
                            >
                              <X size={12} aria-hidden="true" />
                              <span>{t("ompMemory.distillDismissSelected")}</span>
                            </button>
                            <button
                              type="button"
                              className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
                              data-testid="omp-distill-apply-btn"
                              disabled={selectedPendingCount === 0 || Boolean(distillBusyAction)}
                              onClick={() => { void handleApplySelected(); }}
                            >
                              <Check size={12} aria-hidden="true" />
                              <span>
                                {distillBusyAction === "apply"
                                  ? t("ompMemory.distillApplying")
                                  : t("ompMemory.distillApplySelected", { count: selectedPendingCount })}
                              </span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {config && (config.legacyFoxMemoryPendingCount ?? 0) > 0 && (
          <div className="omp-memory-migrate-banner" data-testid="omp-memory-migrate-banner">
            <span className="omp-memory-migrate-text">
              <Sparkles size={13} aria-hidden="true" />
              <span>
                {t("ompMemory.migrateBannerTitle", { count: config.legacyFoxMemoryPendingCount ?? 0 })}
              </span>
            </span>
            <button
              type="button"
              className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
              data-testid="omp-memory-migrate-btn"
              disabled={migrating}
              onClick={() => { void handleMigrateLegacy(); }}
            >
              <span>{migrating ? t("ompMemory.migratingButton") : t("ompMemory.migrateButton")}</span>
            </button>
          </div>
        )}

        {addOpen && (
          <form className="omp-memory-add-drawer" onSubmit={(e) => { void handleAddMemory(e); }}>
            <input
              type="text"
              className="fox-settings-input"
              data-testid="omp-memory-add-input"
              aria-label={t("ompMemory.addPlaceholder")}
              placeholder={t("ompMemory.addPlaceholder")}
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
            />
            <div className="omp-memory-add-actions">
              <button
                type="submit"
                className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
                data-testid="omp-memory-add-btn"
                disabled={adding || !newContent.trim()}
              >
                <Plus size={12} aria-hidden="true" />
                <span>{adding ? t("ompMemory.addingButton") : t("ompMemory.addButton")}</span>
              </button>
              <button
                type="button"
                className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                disabled={adding}
                onClick={() => {
                  setAddOpen(false);
                  setNewContent("");
                }}
              >
                <span>{t("ompMemory.cancel")}</span>
              </button>
            </div>
          </form>
        )}

        <div className="omp-memory-status-tabs" data-testid="omp-memory-status-tabs">
          <button
            type="button"
            className={`omp-memory-status-tab ui-focus-ring${memoryStatus === "active" ? " is-active" : ""}`}
            data-testid="omp-memory-status-active"
            onClick={() => setMemoryStatus("active")}
          >
            {t("ompMemory.statusActive")}
          </button>
          <button
            type="button"
            className={`omp-memory-status-tab ui-focus-ring${memoryStatus === "curated" ? " is-active" : ""}`}
            data-testid="omp-memory-status-curated"
            onClick={() => setMemoryStatus("curated")}
          >
            {t("ompMemory.statusCurated")}
          </button>
          <button
            type="button"
            className={`omp-memory-status-tab ui-focus-ring${memoryStatus === "superseded" ? " is-active" : ""}`}
            data-testid="omp-memory-status-superseded"
            onClick={() => setMemoryStatus("superseded")}
          >
            {t("ompMemory.statusSuperseded", { count: health?.supersededCount ?? 0 })}
          </button>
        </div>

        <div className="omp-memory-toolbar">
          <div className="omp-memory-search-wrap">
            <Search size={13} className="omp-memory-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="fox-settings-input omp-memory-search-input"
              data-testid="omp-memory-search"
              aria-label={t("ompMemory.searchPlaceholder")}
              placeholder={t("ompMemory.searchPlaceholder")}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
          <ThemedSelect
            className="omp-memory-bank-select"
            data-testid="omp-memory-bank-select"
            aria-label={t("ompMemory.bankSelectLabel")}
            value={selectedBank}
            onChange={setSelectedBank}
            options={[
              { value: "all", label: t("ompMemory.allBanks", { count: totalAcrossBanks }) },
              ...banks.map((b) => ({
                value: b.bank,
                label: `${formatBankLabel(b.bank, t("ompMemory.defaultBankLabel"))} (${b.totalCount})`,
              })),
            ]}
          />
          <ThemedSelect
            className="omp-memory-table-select"
            data-testid="omp-memory-table-select"
            aria-label={t("ompMemory.allTables")}
            value={sourceTable}
            onChange={setSourceTable}
            options={[
              { value: "all", label: t("ompMemory.allTables") },
              { value: "working_memory", label: t("ompMemory.tableWorking") },
              { value: "episodic_memory", label: t("ompMemory.tableEpisodic") },
              { value: "facts", label: t("ompMemory.tableFacts") },
            ]}
          />
        </div>

        <div className="omp-memory-list-wrap" data-testid="omp-memory-list">
          {loading && entries.length === 0 ? (
            <div className="fox-settings-empty">{t("ompMemory.loading")}</div>
          ) : entries.length === 0 ? (
            <div className="fox-settings-empty">{t("ompMemory.empty")}</div>
          ) : (
            <ul className="fox-settings-list">
              {entries.map((entry) => {
                const key = rowKey(entry);
                const isEditing = editingRowKey === key;
                const isBusy = busyRowKey === key;
                const isSuperseded = Boolean(entry.supersededBy);
                const isCurated = !isSuperseded && entry.source === "fox-memory-curation";
                const metaParts = [
                  formatBankLabel(entry.bank, t("ompMemory.defaultBankLabel")),
                  tableLabel(entry.sourceTable),
                  entry.memoryType && entry.memoryType !== "unknown" ? entry.memoryType : null,
                  entry.scope,
                ].filter((part): part is string => Boolean(part));

                return (
                  <li
                    key={key}
                    className={`fox-settings-row omp-memory-row${isSuperseded ? " is-superseded" : ""}`}
                    data-testid={`omp-memory-row-${entry.id}`}
                  >
                    <div className="fox-settings-row-main">
                      {isEditing ? (
                        <div className="omp-memory-edit-box">
                          <input
                            type="text"
                            className="fox-settings-input"
                            data-testid={`omp-memory-edit-input-${entry.id}`}
                            value={editingContent}
                            onChange={(e) => setEditingContent(e.target.value)}
                            disabled={isBusy}
                          />
                          <button
                            type="button"
                            className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
                            data-testid={`omp-memory-edit-save-${entry.id}`}
                            disabled={isBusy || !editingContent.trim()}
                            onClick={() => { void handleSaveEdit(entry); }}
                          >
                            <Check size={12} aria-hidden="true" />
                            <span>{t("ompMemory.save")}</span>
                          </button>
                          <button
                            type="button"
                            className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                            disabled={isBusy}
                            onClick={() => {
                              setEditingRowKey(null);
                              setEditingContent("");
                            }}
                          >
                            <X size={12} aria-hidden="true" />
                            <span>{t("ompMemory.cancel")}</span>
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="omp-memory-entry-content">{entry.content}</div>
                          <div className="omp-memory-meta">
                            {isCurated && (
                              <span className="omp-memory-badge omp-memory-badge-curated">
                                {t("ompMemory.badgeCurated")}
                              </span>
                            )}
                            {isSuperseded && (
                              <span className="omp-memory-badge omp-memory-badge-superseded">
                                {entry.supersededBy?.includes(":merged:")
                                  ? t("ompMemory.badgeSupersededMerged")
                                  : t("ompMemory.badgeSupersededArchived")}
                              </span>
                            )}
                            <span>{metaParts.join(" · ")}</span>
                          </div>
                        </>
                      )}
                    </div>

                    {!isEditing && (
                      <div className="fox-settings-row-actions">
                        {entry.sourceTable !== "facts" && isSuperseded && (
                          <button
                            type="button"
                            className="fox-icon-btn ui-focus-ring"
                            data-testid={`omp-memory-restore-${entry.id}`}
                            title={t("ompMemory.restoreEntry")}
                            aria-label={t("ompMemory.restoreEntry")}
                            disabled={isBusy}
                            onClick={() => { void handleRestoreEntry(entry); }}
                          >
                            <RotateCcw size={13} aria-hidden="true" />
                          </button>
                        )}
                        {entry.sourceTable !== "facts" && !isSuperseded && (
                          <button
                            type="button"
                            className="fox-icon-btn ui-focus-ring"
                            data-testid={`omp-memory-edit-${entry.id}`}
                            title={t("ompMemory.edit")}
                            aria-label={t("ompMemory.edit")}
                            disabled={isBusy}
                            onClick={() => {
                              setEditingRowKey(key);
                              setEditingContent(entry.content);
                            }}
                          >
                            <Pencil size={13} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          className="fox-icon-btn fox-icon-btn-danger ui-focus-ring"
                          data-testid={`omp-memory-delete-${entry.id}`}
                          title={t("ompMemory.delete")}
                          aria-label={t("ompMemory.delete")}
                          disabled={isBusy}
                          onClick={() => { void handleDeleteEntry(entry); }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </SettingsGroup>
  );
}
