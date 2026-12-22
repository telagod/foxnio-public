"use client";

import { useEffect, useState } from "react";
import {
  Archive,
  ArrowUpRight,
  CheckCheck,
  CheckCircle2,
  CircleDot,
  FileDiff,
  FileText,
  Folder,
  GitBranch,
  GitMerge,
  MessageSquarePlus,
  Pause,
  Play,
  RefreshCw,
  Send,
  Square,
  Trash2,
} from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type {
  FoxInboxEvent,
  FoxMissionWorkbenchSnapshot,
  FoxWorkerLiveSnapshot,
  FoxWorkerLiveSummary,
} from "@/lib/fox/types";
import type { FoxWorkerDiffSummary } from "@/lib/fox/worktree-ops";
import type { WorkbenchActionOutcome } from "@/hooks/useFoxWorkbench";
import { StateDot } from "./SessionSidebar-hovercard";
import { FoxEvidenceCard } from "./FoxEvidenceCard";

export function FoxTasksPanel({
  workbench,
  onInspectWorker,
  onRunAction,
}: {
  workbench: FoxMissionWorkbenchSnapshot;
  onInspectWorker: (workerSessionId: string) => void;
  onRunAction: (action: "pause" | "resume" | "stop") => Promise<WorkbenchActionOutcome>;
}) {
  const { t } = useI18n();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { mission, todoPhases, workers } = workbench;

  const trigger = async (action: "pause" | "resume" | "stop") => {
    if (busyAction) return;
    setBusyAction(action);
    setError(null);
    try {
      const outcome = await onRunAction(action);
      if (!outcome.ok && outcome.error) setError(outcome.error);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="fox-wb-panel" data-testid="fox-tasks-panel">
      <div className="fox-wb-section">
        <div className="fox-wb-header">
          <div>
            <div className="fox-wb-title">{mission.title}</div>
            <div className="fox-wb-subtitle">{mission.objective}</div>
          </div>
          <div className="fox-wb-controls">
            {mission.status === "paused" ? (
              <button
                type="button"
                className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
                data-testid="fox-wb-resume-btn"
                disabled={busyAction !== null}
                onClick={() => { void trigger("resume"); }}
              >
                <Play size={12} aria-hidden="true" />
                <span>{t("fox.mission.resume")}</span>
              </button>
            ) : mission.status === "active" ? (
              <button
                type="button"
                className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                data-testid="fox-wb-pause-btn"
                disabled={busyAction !== null}
                onClick={() => { void trigger("pause"); }}
              >
                <Pause size={12} aria-hidden="true" />
                <span>{t("fox.mission.pause")}</span>
              </button>
            ) : null}
            {mission.status !== "completed" && mission.status !== "archived" && (
              <button
                type="button"
                className="fox-approval-btn fox-approval-btn-deny ui-focus-ring"
                data-testid="fox-wb-stop-btn"
                disabled={busyAction !== null}
                onClick={() => { void trigger("stop"); }}
              >
                <Square size={12} aria-hidden="true" />
                <span>{t("fox.workbench.stop")}</span>
              </button>
            )}
          </div>
        </div>
        {error && <div className="fox-approval-error">{error}</div>}
      </div>

      <div className="fox-wb-section">
        <h3 className="fox-wb-section-title">{t("fox.workbench.todoPhasesTitle")}</h3>
        {todoPhases.length === 0 ? (
          <div className="fox-wb-muted">{t("fox.workbench.todoPhasesEmpty")}</div>
        ) : (
          <div className="fox-wb-phases">
            {todoPhases.map((phase, phaseIdx) => (
              <div key={phase.id ?? `${phase.name}-${phaseIdx}`} className="fox-wb-phase">
                <div className="fox-wb-phase-name">{phase.name}</div>
                <ul className="fox-wb-task-list">
                  {phase.tasks.map((task, taskIdx) => (
                    <li key={task.id ?? `${taskIdx}-${task.content}`} className={`fox-wb-task fox-wb-task-${task.status}`}>
                      {task.status === "completed" ? (
                        <CheckCircle2 size={13} strokeWidth={2} aria-hidden="true" />
                      ) : (
                        <CircleDot size={13} strokeWidth={2} aria-hidden="true" />
                      )}
                      <span>{task.content}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="fox-wb-section">
        <h3 className="fox-wb-section-title">
          {t("fox.workbench.workersTitle", { count: workers.length })}
        </h3>
        {workers.length === 0 ? (
          <div className="fox-wb-muted">{t("fox.workbench.workersEmpty")}</div>
        ) : (
          <ul className="fox-wb-workers">
            {workers.map((worker: FoxWorkerLiveSummary) => {
              const dotState = worker.awaitingInput
                ? "warning"
                : worker.errored
                  ? "error"
                  : worker.running
                    ? "ongoing"
                    : "done";
              return (
                <li key={worker.sessionId}>
                  <button
                    type="button"
                    className="fox-wb-worker-row ui-focus-ring"
                    onClick={() => onInspectWorker(worker.sessionId)}
                  >
                    <StateDot state={dotState} size={11} />
                    <span className="fox-wb-worker-name">{worker.name}</span>
                    <span className="fox-briefing-item-host">{worker.hostLabel}</span>
                    {worker.stalled && (
                      <span className="fox-wb-stalled-pill">{t("fox.workbench.workerStalled")}</span>
                    )}
                    <ArrowUpRight size={12} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <details className="fox-wb-budget-details" data-testid="fox-wb-budget-details">
        <summary>{t("fox.workbench.budgetTitle")}</summary>
        <div className="fox-wb-budget-grid">
          <div>
            <span>{t("fox.workbench.budgetConcurrent")}</span>
            <strong>{mission.runningWorkers} / {mission.budget.maxConcurrentWorkers}</strong>
          </div>
          <div>
            <span>{t("fox.workbench.budgetDispatches")}</span>
            <strong>
              {mission.budget.maxDispatches - mission.budget.dispatchesUsed} / {mission.budget.maxDispatches}
            </strong>
          </div>
          <div>
            <span>{t("fox.workbench.budgetRework")}</span>
            <strong>{mission.budget.maxReworkPerItem}</strong>
          </div>
        </div>
        <p className="fox-wb-token-disclaimer" data-testid="fox-wb-token-disclaimer">
          {t("fox.workbench.coordinatorTokenDisclaimer")}
        </p>
      </details>
    </div>
  );
}

export interface FoxWorkerControlActionOutcome {
  ok: boolean;
  error?: string;
  dirty?: boolean;
  data?: Record<string, unknown>;
}

export function FoxProjectsPanel({
  workers,
  inbox = [],
  workspaces = [],
  onInspectWorker,
  onTakeOver,
  onArchiveWorker,
  onMarkInboxRead,
  onAskFox,
  onDispatchWorkspace,
}: {
  workers: readonly FoxWorkerLiveSummary[];
  inbox?: readonly FoxInboxEvent[];
  workspaces?: ReadonlyArray<{ path: string; name: string }>;
  onInspectWorker: (workerSessionId: string) => void;
  onTakeOver: (worker: { sessionId: string; hostId: string; name: string }) => void;
  onArchiveWorker?: (sessionId: string) => Promise<void> | void;
  onMarkInboxRead?: () => void;
  onAskFox?: (item: FoxInboxEvent) => void;
  onDispatchWorkspace?: (workspace: { path: string; name: string }) => void;
}) {
  const { t } = useI18n();
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const unreadCount = inbox.filter((ev) => !ev.read).length;

  return (
    <div className="fox-wb-panel" data-testid="fox-projects-panel">
      <div className="fox-wb-section">
        <div className="fox-wb-header">
          <div>
            <div className="fox-wb-title">{t("fox.projects.title")}</div>
            <div className="fox-wb-subtitle">{t("fox.projects.subtitle", { count: workers.length })}</div>
          </div>
        </div>
        {workers.length === 0 ? (
          <div className="fox-wb-muted">{t("fox.projects.empty")}</div>
        ) : (
          <ul className="fox-project-list">
            {workers.map((worker) => {
              const dotState = worker.awaitingInput
                ? "warning"
                : worker.errored
                  ? "error"
                  : worker.running
                    ? "ongoing"
                    : "done";
              return (
                <li key={worker.sessionId} className="fox-project-card" data-testid={`fox-project-card-${worker.sessionId}`}>
                  <div className="fox-project-card-top">
                    <div className="fox-project-card-ident">
                      <StateDot state={dotState} size={11} />
                      <span className="fox-wb-worker-name">{worker.name}</span>
                      {worker.employeeSlug && (
                        <span className="fox-emp-slug-badge">@{worker.employeeSlug}</span>
                      )}
                      <span className="fox-briefing-item-host">{worker.hostLabel}</span>
                      {worker.isWorktree && worker.branch && (
                        <span className="fox-fleet-chip-branch">
                          <GitBranch size={10} aria-hidden="true" />
                          <span>{worker.branch}</span>
                        </span>
                      )}
                      {worker.changedFiles.length > 0 && (
                        <span className="fox-fleet-chip-files">+{worker.changedFiles.length}</span>
                      )}
                      {(worker.unreadCount ?? 0) > 0 && (
                        <span className="fox-fleet-chip-unread">{worker.unreadCount}</span>
                      )}
                    </div>
                    <div className="fox-project-card-actions">
                      <button
                        type="button"
                        className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                        data-testid={`fox-project-inspect-${worker.sessionId}`}
                        onClick={() => onInspectWorker(worker.sessionId)}
                      >
                        <span>{t("fox.inbox.inspect")}</span>
                      </button>
                      <button
                        type="button"
                        className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
                        data-testid={`fox-project-takeover-${worker.sessionId}`}
                        onClick={() => onTakeOver({ sessionId: worker.sessionId, hostId: worker.hostId, name: worker.name })}
                      >
                        <ArrowUpRight size={11} aria-hidden="true" />
                        <span>{t("fox.takeOver.action")}</span>
                      </button>
                      {onArchiveWorker && (
                        <button
                          type="button"
                          className="fox-briefing-icon-btn ui-focus-ring"
                          data-testid={`fox-project-archive-${worker.sessionId}`}
                          disabled={archivingId === worker.sessionId}
                          title={t("fox.worktree.archive")}
                          aria-label={t("fox.worktree.archive")}
                          onClick={() => {
                            setArchivingId(worker.sessionId);
                            void Promise.resolve(onArchiveWorker(worker.sessionId)).finally(() => {
                              setArchivingId((cur) => (cur === worker.sessionId ? null : cur));
                            });
                          }}
                        >
                          <Archive size={12} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="fox-project-card-path">{worker.cwd}</div>
                  {worker.lastOutputPreview && (
                    <div className="fox-project-card-preview">{worker.lastOutputPreview}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {inbox.length > 0 && (
        <div className="fox-wb-section">
          <div className="fox-wb-header">
            <h3 className="fox-wb-section-title">
              {t("fox.inbox.recentTitle", { unread: unreadCount })}
            </h3>
            {unreadCount > 0 && onMarkInboxRead && (
              <button
                type="button"
                className="fox-briefing-clear-btn ui-focus-ring"
                onClick={onMarkInboxRead}
              >
                <CheckCheck size={12} aria-hidden="true" />
                <span>{t("fox.inbox.markAllRead")}</span>
              </button>
            )}
          </div>
          <ul className="fox-inbox-list">
            {inbox.slice(0, 12).map((item) => (
              <li key={item.id} className={`fox-inbox-item fox-inbox-item-${item.kind}${item.read ? " is-read" : ""}`}>
                <span className={`fox-inbox-dot fox-inbox-dot-${item.kind}`} aria-hidden="true" />
                <div className="fox-inbox-item-main">
                  <div className="fox-inbox-item-top">
                    <span className="fox-inbox-item-title">{item.title}</span>
                    {item.employeeSlug && (
                      <span className="fox-emp-slug-badge">@{item.employeeSlug}</span>
                    )}
                  </div>
                  <div className="fox-inbox-item-summary">{item.summary}</div>
                </div>
                {onAskFox && (
                  <button
                    type="button"
                    className="fox-briefing-icon-btn ui-focus-ring"
                    onClick={() => onAskFox(item)}
                    title={t("fox.inbox.askFox")}
                    aria-label={t("fox.inbox.askFox")}
                  >
                    <MessageSquarePlus size={12} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {workspaces.length > 0 && (
        <div className="fox-wb-section">
          <div className="fox-wb-header">
            <div className="fox-wb-title">{t("fox.projects.workspacesTitle")}</div>
          </div>
          <ul className="fox-project-list">
            {workspaces.map((ws) => (
              <li key={ws.path} className="fox-ws-dispatch-row" data-testid={`fox-project-ws-${ws.name}`}>
                <Folder size={13} strokeWidth={1.8} style={{ color: "var(--accent)", flexShrink: 0 }} aria-hidden="true" />
                <div className="fox-ws-dispatch-info">
                  <div className="fox-ws-dispatch-name">{ws.name}</div>
                  <div className="fox-project-card-path">{ws.path}</div>
                </div>
                {onDispatchWorkspace && (
                  <button
                    type="button"
                    className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
                    data-testid={`fox-project-dispatch-${ws.name}`}
                    onClick={() => onDispatchWorkspace(ws)}
                  >
                    <MessageSquarePlus size={11} aria-hidden="true" />
                    <span>{t("fox.projects.dispatchWorkspace")}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function FoxLivePanel({
  workers,
  selectedWorkerId,
  onSelectWorker,
  workerLive,
  loading,
  onRefresh,
  onTakeOver,
  onOpenChangedFile,
  onSendFollowUp,
  onRunWorktreeAction,
}: {
  workers: readonly FoxWorkerLiveSummary[];
  selectedWorkerId: string | null;
  onSelectWorker: (sessionId: string) => void;
  workerLive: FoxWorkerLiveSnapshot | null;
  loading: boolean;
  onRefresh: () => void;
  onTakeOver: (worker: { sessionId: string; hostId: string; name: string }) => void;
  onOpenChangedFile?: (filePath: string, hostId: string, cwd: string, sessionId: string) => void;
  onSendFollowUp?: (sessionId: string, message: string) => Promise<FoxWorkerControlActionOutcome>;
  onRunWorktreeAction?: (
    sessionId: string,
    action: "diff" | "merge" | "cleanup" | "archive" | "abort",
    options?: { force?: boolean },
  ) => Promise<FoxWorkerControlActionOutcome>;
}) {
  const { t } = useI18n();
  const [followUpDraft, setFollowUpDraft] = useState("");
  const [followUpBusy, setFollowUpBusy] = useState(false);
  const [wtBusy, setWtBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [diffSummary, setDiffSummary] = useState<FoxWorkerDiffSummary | null>(null);
  const [dirtyCleanupPending, setDirtyCleanupPending] = useState(false);

  const liveSessionId = workerLive?.sessionId ?? null;
  useEffect(() => {
    setFeedback(null);
    setDiffSummary(null);
    setDirtyCleanupPending(false);
  }, [liveSessionId]);

  const selectedSummary = workers.find((w) => w.sessionId === (workerLive?.sessionId ?? selectedWorkerId));
  const branch = workerLive?.branch ?? selectedSummary?.branch ?? null;
  const isWorktree = workerLive?.isWorktree ?? selectedSummary?.isWorktree ?? false;

  const submitFollowUp = async (event: React.FormEvent) => {
    event.preventDefault();
    const message = followUpDraft.trim();
    if (!message || !workerLive || !onSendFollowUp || followUpBusy) return;
    setFollowUpBusy(true);
    setFeedback(null);
    try {
      const outcome = await onSendFollowUp(workerLive.sessionId, message);
      if (outcome.ok) {
        setFollowUpDraft("");
        setFeedback({ kind: "ok", text: t("fox.live.followUpSent") });
        onRefresh();
      } else {
        setFeedback({ kind: "error", text: outcome.error || t("fox.live.actionFailed") });
      }
    } finally {
      setFollowUpBusy(false);
    }
  };

  const triggerWorktreeAction = async (
    action: "diff" | "merge" | "cleanup" | "archive" | "abort",
    force = false,
  ) => {
    if (!workerLive || !onRunWorktreeAction || wtBusy) return;
    setWtBusy(action);
    setFeedback(null);
    if (!force) setDirtyCleanupPending(false);
    try {
      const outcome = await onRunWorktreeAction(workerLive.sessionId, action, force ? { force: true } : undefined);
      if (!outcome.ok) {
        if (action === "cleanup" && outcome.dirty) {
          setDirtyCleanupPending(true);
        }
        setFeedback({ kind: "error", text: outcome.error || t("fox.live.actionFailed") });
        return;
      }
      if (action === "diff" && outcome.data?.diff) {
        setDiffSummary(outcome.data.diff as FoxWorkerDiffSummary);
        return;
      }
      if (action === "merge") {
        setFeedback({
          kind: "ok",
          text: t("fox.worktree.mergedSuccess", {
            branch: typeof outcome.data?.mergedBranch === "string" ? outcome.data.mergedBranch : (branch ?? ""),
            sha: typeof outcome.data?.mainHeadSha === "string" ? outcome.data.mainHeadSha : "",
          }),
        });
        onRefresh();
        return;
      }
      if (action === "cleanup") {
        setDirtyCleanupPending(false);
        setDiffSummary(null);
        setFeedback({ kind: "ok", text: t("fox.worktree.cleanedSuccess") });
        return;
      }
      if (action === "archive") {
        setFeedback({ kind: "ok", text: t("fox.worktree.archivedSuccess") });
        return;
      }
      if (action === "abort") {
        setFeedback({ kind: "ok", text: t("fox.live.aborted") });
        onRefresh();
      }
    } finally {
      setWtBusy(null);
    }
  };

  return (
    <div className="fox-wb-panel" data-testid="fox-live-panel">
      {workers.length === 0 ? (
        <div className="fox-wb-muted">{t("fox.workbench.workersEmpty")}</div>
      ) : (
        <>
          <div className="fox-live-selector">
            {workers.map((worker) => (
              <button
                key={worker.sessionId}
                type="button"
                className={`fox-fleet-chip ui-focus-ring${worker.sessionId === selectedWorkerId ? " active" : ""}`}
                onClick={() => onSelectWorker(worker.sessionId)}
              >
                <span>{worker.name}</span>
                {worker.employeeSlug && (
                  <span className="fox-emp-slug-badge">@{worker.employeeSlug}</span>
                )}
                {worker.isWorktree && worker.branch && (
                  <span className="fox-fleet-chip-branch">{worker.branch}</span>
                )}
                <span className="fox-fleet-chip-host">{worker.hostLabel}</span>
              </button>
            ))}
          </div>

          {workerLive && (
            <div className="fox-live-card">
              <div className="fox-wb-header">
                <div>
                  <div className="fox-wb-title">
                    <span>{workerLive.name}</span>
                    {workerLive.employeeSlug && (
                      <span className="fox-emp-slug-badge" style={{ marginLeft: 6 }}>
                        @{workerLive.employeeSlug}
                      </span>
                    )}
                    {isWorktree && branch && (
                      <span className="fox-fleet-chip-branch" style={{ marginLeft: 6 }}>
                        <GitBranch size={10} aria-hidden="true" />
                        <span>{branch}</span>
                      </span>
                    )}
                  </div>
                  <div className="fox-wb-subtitle">{workerLive.hostLabel} · {workerLive.cwd}</div>
                </div>
                <div className="fox-wb-controls">
                  <button
                    type="button"
                    className="fox-briefing-icon-btn ui-focus-ring"
                    onClick={onRefresh}
                    disabled={loading}
                    aria-label={t("fox.workbench.refreshLive")}
                    title={t("fox.workbench.refreshLive")}
                  >
                    <RefreshCw size={13} className={loading ? "animate-spin" : undefined} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
                    data-testid="fox-takeover-btn"
                    onClick={() => onTakeOver({ sessionId: workerLive.sessionId, hostId: workerLive.hostId, name: workerLive.name })}
                  >
                    <ArrowUpRight size={13} aria-hidden="true" />
                    <span>{t("fox.takeOver.action")}</span>
                  </button>
                </div>
              </div>

              {onRunWorktreeAction && (
                <div className="fox-live-worktree-actions" data-testid="fox-live-worktree-actions">
                  <button
                    type="button"
                    className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                    data-testid="fox-live-diff-btn"
                    disabled={wtBusy !== null}
                    onClick={() => { void triggerWorktreeAction("diff"); }}
                  >
                    <FileDiff size={12} aria-hidden="true" />
                    <span>{t("fox.worktree.diff")}</span>
                  </button>
                  {isWorktree && branch && (
                    <>
                      <button
                        type="button"
                        className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
                        data-testid="fox-live-merge-btn"
                        disabled={wtBusy !== null || workerLive.running}
                        onClick={() => { void triggerWorktreeAction("merge"); }}
                      >
                        <GitMerge size={12} aria-hidden="true" />
                        <span>{t("fox.worktree.merge")}</span>
                      </button>
                      <button
                        type="button"
                        className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                        data-testid="fox-live-cleanup-btn"
                        disabled={wtBusy !== null || workerLive.running}
                        onClick={() => { void triggerWorktreeAction("cleanup"); }}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        <span>{t("fox.worktree.cleanup")}</span>
                      </button>
                    </>
                  )}
                  {dirtyCleanupPending && (
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-deny ui-focus-ring"
                      data-testid="fox-live-force-cleanup-btn"
                      disabled={wtBusy !== null}
                      onClick={() => { void triggerWorktreeAction("cleanup", true); }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      <span>{t("fox.worktree.forceCleanup")}</span>
                    </button>
                  )}
                  {workerLive.running && (
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-deny ui-focus-ring"
                      data-testid="fox-live-abort-btn"
                      disabled={wtBusy !== null}
                      onClick={() => { void triggerWorktreeAction("abort"); }}
                    >
                      <Square size={11} aria-hidden="true" />
                      <span>{t("fox.workbench.stop")}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                    data-testid="fox-live-archive-btn"
                    disabled={wtBusy !== null}
                    onClick={() => { void triggerWorktreeAction("archive"); }}
                  >
                    <Archive size={12} aria-hidden="true" />
                    <span>{t("fox.worktree.archive")}</span>
                  </button>
                </div>
              )}

              {feedback && (
                <div className={feedback.kind === "error" ? "fox-approval-error" : "fox-live-feedback-ok"}>
                  {feedback.text}
                </div>
              )}

              {diffSummary && (
                <div className="fox-live-diff-box" data-testid="fox-live-diff-box">
                  <div className="fox-wb-section-title">
                    {t("fox.worktree.diffTitle", {
                      commits: diffSummary.aheadCommits.length,
                      files: diffSummary.changedFiles.length,
                    })}
                  </div>
                  {diffSummary.aheadCommits.length > 0 && (
                    <pre className="fox-live-diff-pre">{diffSummary.aheadCommits.join("\n")}</pre>
                  )}
                  {diffSummary.diffStat && (
                    <pre className="fox-live-diff-pre">{diffSummary.diffStat}</pre>
                  )}
                  {diffSummary.diffPreview ? (
                    <pre className="fox-live-diff-pre">{diffSummary.diffPreview}</pre>
                  ) : (
                    <div className="fox-wb-muted">{t("fox.worktree.noDiff")}</div>
                  )}
                </div>
              )}

              {onSendFollowUp && (
                <form
                  className="fox-live-followup"
                  data-testid="fox-live-followup-form"
                  onSubmit={(e) => { void submitFollowUp(e); }}
                >
                  <input
                    type="text"
                    className="fox-mission-input ui-focus-ring"
                    data-testid="fox-live-followup-input"
                    value={followUpDraft}
                    onChange={(e) => setFollowUpDraft(e.target.value)}
                    placeholder={t("fox.live.followUpPlaceholder")}
                    disabled={followUpBusy}
                  />
                  <button
                    type="submit"
                    className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
                    data-testid="fox-live-followup-send"
                    disabled={!followUpDraft.trim() || followUpBusy}
                  >
                    <Send size={12} aria-hidden="true" />
                    <span>{t("fox.live.sendFollowUp")}</span>
                  </button>
                </form>
              )}

              {workerLive.changedFiles.length > 0 && (
                <div className="fox-wb-section">
                  <div className="fox-wb-section-title">{t("fox.workbench.changedFiles")}</div>
                  <div className="fox-live-files">
                    {workerLive.changedFiles.map((filePath) => (
                      <button
                        key={filePath}
                        type="button"
                        className="fox-evidence-artifact-link ui-focus-ring"
                        onClick={() => onOpenChangedFile?.(filePath, workerLive.hostId, workerLive.cwd, workerLive.sessionId)}
                      >
                        <FileText size={12} aria-hidden="true" />
                        <span>{filePath}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="fox-wb-section">
                <div className="fox-wb-section-title">{t("fox.workbench.recentTranscript")}</div>
                {workerLive.recentMessages.length === 0 ? (
                  <div className="fox-wb-muted">{t("fox.workbench.noTranscriptYet")}</div>
                ) : (
                  <div className="fox-live-messages">
                    {workerLive.recentMessages.map((msg, idx) => (
                      <div key={idx} className={`fox-live-msg fox-live-msg-${msg.role}`}>
                        <span className="fox-live-msg-role">{msg.role}</span>
                        <div className="fox-live-msg-text">{msg.text}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function FoxArtifactsPanel({
  workbench,
  onToggleCheckOff,
  onOpenArtifact,
  onCompleteMission,
}: {
  workbench: FoxMissionWorkbenchSnapshot;
  onToggleCheckOff: (evidenceId: string, checkedOff: boolean) => Promise<WorkbenchActionOutcome>;
  onOpenArtifact?: (artifactPath: string, hostId: string, cwd: string, workerSessionId?: string) => void;
  onCompleteMission: () => Promise<WorkbenchActionOutcome>;
}) {
  return (
    <div className="fox-wb-panel" data-testid="fox-artifacts-panel">
      <FoxEvidenceCard
        evidence={workbench.evidence}
        completionGate={workbench.completionGate}
        onToggleCheckOff={onToggleCheckOff}
        onOpenArtifact={onOpenArtifact}
        onCompleteMission={onCompleteMission}
      />
    </div>
  );
}
