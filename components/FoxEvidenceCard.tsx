"use client";

import { useState } from "react";
import { AlertTriangle, Check, CheckSquare, ChevronDown, ChevronRight, FileText, GitCommitHorizontal, Square } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { FoxCompletionGateResult, FoxEvidenceItem } from "@/lib/fox/types";
import type { WorkbenchActionOutcome } from "@/hooks/useFoxWorkbench";

export interface FoxEvidenceCardProps {
  evidence: readonly FoxEvidenceItem[];
  completionGate: FoxCompletionGateResult;
  onToggleCheckOff: (evidenceId: string, checkedOff: boolean) => Promise<WorkbenchActionOutcome>;
  onOpenArtifact?: (artifactPath: string, hostId: string, cwd: string, workerSessionId?: string) => void;
  onCompleteMission?: () => Promise<WorkbenchActionOutcome>;
}

/**
 * Structured two-layer verification & acceptance card (`fox.evidence`, fox-v2-design.md §5.4).
 * Enforces Git SHA staleness alerts, flags unbound evidence explicitly, and keeps human
 * check-off mandatory before completion.
 */
export function FoxEvidenceCard({
  evidence,
  completionGate,
  onToggleCheckOff,
  onOpenArtifact,
  onCompleteMission,
}: FoxEvidenceCardProps) {
  const { t } = useI18n();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSignOff = async (item: FoxEvidenceItem) => {
    if (busyId) return;
    setBusyId(item.id);
    setFeedbackError(null);
    try {
      const outcome = await onToggleCheckOff(item.id, !item.humanCheckedOff);
      if (!outcome.ok && outcome.error) setFeedbackError(outcome.error);
    } finally {
      setBusyId(null);
    }
  };

  const handleComplete = async () => {
    if (!onCompleteMission || completing || !completionGate.canComplete) return;
    setCompleting(true);
    setFeedbackError(null);
    try {
      const outcome = await onCompleteMission();
      if (!outcome.ok && outcome.error) setFeedbackError(outcome.error);
    } finally {
      setCompleting(false);
    }
  };

  return (
    <section
      className="fox-evidence-card"
      data-testid="fox-evidence-card"
      data-card-type="fox.evidence"
      aria-label={t("fox.evidence.title")}
    >
      <header className="fox-evidence-header">
        <div className="fox-evidence-title-group">
          <span className="fox-evidence-title">{t("fox.evidence.title")}</span>
          <span className="fox-evidence-progress" data-testid="fox-evidence-progress">
            {t("fox.evidence.signedCount", {
              checked: completionGate.checkedOffCount,
              total: completionGate.totalCriteriaCount,
            })}
          </span>
        </div>
        {completionGate.staleCount > 0 && (
          <span className="fox-evidence-stale-pill" data-testid="fox-evidence-stale-badge">
            <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
            <span>{t("fox.evidence.staleCount", { count: completionGate.staleCount })}</span>
          </span>
        )}
      </header>

      {feedbackError && (
        <div className="fox-approval-error" role="alert" data-testid="fox-evidence-error">
          {feedbackError}
        </div>
      )}

      {evidence.length === 0 ? (
        <div className="fox-evidence-empty">{t("fox.evidence.empty")}</div>
      ) : (
        <ul className="fox-evidence-list" data-testid="fox-evidence-list">
          {evidence.map((item) => {
            const isStale = item.stale === true || item.status === "stale";
            const expanded = expandedIds.has(item.id);
            const statusLabel = isStale
              ? t("fox.evidence.statusStale")
              : item.status === "passed"
                ? t("fox.evidence.statusPassed")
                : item.status === "blocked"
                  ? t("fox.evidence.statusBlocked")
                  : t("fox.evidence.statusReverify");

            return (
              <li
                key={item.id}
                className={`fox-evidence-item fox-evidence-status-${isStale ? "stale" : item.status}`}
                data-testid={`fox-evidence-item-${item.id}`}
                data-evidence-stale={isStale ? "true" : undefined}
              >
                <div className="fox-evidence-row-top">
                  <button
                    type="button"
                    className="fox-evidence-checkoff ui-focus-ring"
                    data-testid={`fox-evidence-checkoff-${item.id}`}
                    aria-pressed={item.humanCheckedOff}
                    aria-label={`${t("fox.evidence.signOffAction")}: ${item.criterionLabel}`}
                    disabled={isStale || item.status !== "passed" || busyId === item.id}
                    onClick={() => { void handleToggleSignOff(item); }}
                  >
                    {item.humanCheckedOff ? (
                      <CheckSquare size={15} strokeWidth={2} aria-hidden="true" />
                    ) : (
                      <Square size={15} strokeWidth={1.8} aria-hidden="true" />
                    )}
                  </button>

                  <div className="fox-evidence-main">
                    <div className="fox-evidence-label-row">
                      <span className="fox-evidence-criterion">{item.criterionLabel}</span>
                      <span className={`fox-evidence-status-pill fox-evidence-pill-${isStale ? "stale" : item.status}`}>
                        {statusLabel}
                      </span>
                      {item.boundGitSha ? (
                        <span className="fox-evidence-sha-pill" title={item.boundGitSha}>
                          <GitCommitHorizontal size={11} strokeWidth={2} aria-hidden="true" />
                          <span>{item.boundGitSha.slice(0, 7)}</span>
                        </span>
                      ) : (
                        <span className="fox-evidence-unbound-pill" data-testid={`fox-evidence-unbound-${item.id}`}>
                          {t("fox.evidence.unboundVersion")}
                        </span>
                      )}
                    </div>
                    <div className="fox-evidence-summary">{item.summary}</div>
                  </div>

                  {(item.command || item.observedOutput || item.artifactPath) && (
                    <button
                      type="button"
                      className="fox-briefing-icon-btn ui-focus-ring"
                      aria-expanded={expanded}
                      aria-label={t("fox.evidence.toggleDetails")}
                      onClick={() => toggleExpand(item.id)}
                    >
                      {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                    </button>
                  )}
                </div>

                {isStale && (
                  <div className="fox-evidence-stale-note">
                    {item.staleReason === "working_tree_modified"
                      ? t("fox.evidence.staleDirty")
                      : t("fox.evidence.staleSha")}
                  </div>
                )}

                {expanded && (
                  <div className="fox-evidence-details">
                    {item.command && (
                      <div className="fox-evidence-cmd">
                        <code>$ {item.command}</code>
                      </div>
                    )}
                    {item.observedOutput && (
                      <pre className="fox-evidence-output">{item.observedOutput}</pre>
                    )}
                    {item.artifactPath && onOpenArtifact && (
                      <button
                        type="button"
                        className="fox-evidence-artifact-link ui-focus-ring"
                        onClick={() => onOpenArtifact(item.artifactPath!, item.hostId, item.cwd, item.workerSessionId)}
                      >
                        <FileText size={12} strokeWidth={2} aria-hidden="true" />
                        <span>{item.artifactPath}</span>
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {onCompleteMission && (
        <div className="fox-evidence-gate-footer" data-testid="fox-completion-gate">
          {!completionGate.canComplete && completionGate.blockers.length > 0 && (
            <ul className="fox-evidence-blockers" data-testid="fox-completion-blockers">
              {completionGate.blockers.map((blocker, idx) => (
                <li key={`${blocker.code}-${idx}`}>
                  <AlertTriangle size={12} strokeWidth={1.9} aria-hidden="true" />
                  <span>{blocker.message}</span>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            className="fox-approval-btn fox-approval-btn-primary fox-evidence-complete-btn ui-focus-ring"
            data-testid="fox-complete-mission-btn"
            disabled={!completionGate.canComplete || completing}
            onClick={() => { void handleComplete(); }}
          >
            <Check size={14} strokeWidth={2.2} aria-hidden="true" />
            <span>{t("fox.evidence.completeMission")}</span>
          </button>
        </div>
      )}
    </section>
  );
}
