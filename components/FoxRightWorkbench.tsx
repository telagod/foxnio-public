"use client";

import { useState } from "react";
import { ArrowUpRight, CheckCircle2, CircleDot, FileText, Pause, Play, RefreshCw, Square } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type {
  FoxMissionWorkbenchSnapshot,
  FoxWorkerLiveSnapshot,
  FoxWorkerLiveSummary,
} from "@/lib/fox/types";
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

export function FoxLivePanel({
  workers,
  selectedWorkerId,
  onSelectWorker,
  workerLive,
  loading,
  onRefresh,
  onTakeOver,
  onOpenChangedFile,
}: {
  workers: readonly FoxWorkerLiveSummary[];
  selectedWorkerId: string | null;
  onSelectWorker: (sessionId: string) => void;
  workerLive: FoxWorkerLiveSnapshot | null;
  loading: boolean;
  onRefresh: () => void;
  onTakeOver: (worker: { sessionId: string; hostId: string; name: string }) => void;
  onOpenChangedFile?: (filePath: string, hostId: string, cwd: string, sessionId: string) => void;
}) {
  const { t } = useI18n();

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
                <span className="fox-fleet-chip-host">{worker.hostLabel}</span>
              </button>
            ))}
          </div>

          {workerLive && (
            <div className="fox-live-card">
              <div className="fox-wb-header">
                <div>
                  <div className="fox-wb-title">{workerLive.name}</div>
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
