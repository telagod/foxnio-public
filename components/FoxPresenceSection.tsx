"use client";

import { useState } from "react";
import { Archive, Pause, Play, Plus } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { FoxPrimaryStatusKind } from "@/lib/fox/presence";
import type { FoxDotVisualState, FoxMissionLiveSummary } from "@/lib/fox/types";
import { LivingFoxDot } from "./LivingFoxDot";

export interface FoxPresenceSectionProps {
  visualState: FoxDotVisualState;
  statusKind: FoxPrimaryStatusKind;
  hasError: boolean;
  runningCount: number;
  attentionCount: number;
  deliverableCount: number;
  offlineHostCount: number;
  active?: boolean;
  onOpenBriefing: () => void;
  missions?: FoxMissionLiveSummary[];
  activeMissionId?: string | null;
  canCreateMission?: boolean;
  onSelectMission?: (mission: FoxMissionLiveSummary) => void;
  onCreateMission?: (input: { title: string; objective: string }) => Promise<void> | void;
  onToggleMissionPause?: (mission: FoxMissionLiveSummary) => void;
  onArchiveMission?: (mission: FoxMissionLiveSummary) => void;
}

export function formatFoxStatusLine(
  t: (key: string, vars?: Record<string, string | number>) => string,
  props: {
    statusKind: FoxPrimaryStatusKind;
    runningCount: number;
    attentionCount: number;
    deliverableCount: number;
    offlineHostCount: number;
  },
): string {
  switch (props.statusKind) {
    case "attention":
      return t("fox.status.attention", { count: props.attentionCount });
    case "error":
      return t("fox.status.error", { count: props.attentionCount });
    case "working":
      return t("fox.status.working", { running: props.runningCount });
    case "reading":
      return t("fox.status.reading");
    case "done":
      return t("fox.status.done", { count: props.deliverableCount });
    case "partial":
      return t("fox.status.partial", { offline: props.offlineHostCount });
    default:
      return t("fox.status.idle");
  }
}

/**
 * Compact DSH-density Primary FOX entry + Topic Missions mounted in
 * `data-slot="sidebar.top-extension"`.
 */
export function FoxPresenceSection({
  visualState,
  statusKind,
  hasError,
  runningCount,
  attentionCount,
  deliverableCount,
  offlineHostCount,
  active = false,
  onOpenBriefing,
  missions = [],
  activeMissionId = null,
  canCreateMission = true,
  onSelectMission,
  onCreateMission,
  onToggleMissionPause,
  onArchiveMission,
}: FoxPresenceSectionProps) {
  const { t } = useI18n();
  const [composerOpen, setComposerOpen] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [objectiveDraft, setObjectiveDraft] = useState("");
  const [creating, setCreating] = useState(false);

  const statusText = formatFoxStatusLine(t, {
    statusKind,
    runningCount,
    attentionCount,
    deliverableCount,
    offlineHostCount,
  });

  const badgeCount = attentionCount > 0 ? attentionCount : runningCount > 0 ? runningCount : deliverableCount > 0 ? deliverableCount : 0;
  const badgeTone = attentionCount > 0 ? (hasError ? "error" : "attention") : runningCount > 0 ? "working" : deliverableCount > 0 ? "done" : "idle";
  const visibleMissions = missions.filter((m) => m.status !== "archived");

  const handleSubmitMission = async (event: React.FormEvent) => {
    event.preventDefault();
    const title = titleDraft.trim();
    if (!title || !onCreateMission || creating) return;
    setCreating(true);
    try {
      await onCreateMission({ title, objective: objectiveDraft.trim() || title });
      setTitleDraft("");
      setObjectiveDraft("");
      setComposerOpen(false);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="fox-presence-container">
      <div className="fox-presence-primary-wrap">
        <button
          type="button"
          className={`fox-presence-row ui-focus-ring${active ? " active" : ""}`}
          data-testid="fox-presence-primary"
          data-fox-state={visualState}
          aria-pressed={active}
          aria-label={`${t("fox.primaryTitle")}: ${statusText}`}
          title={`${t("fox.primaryTitle")} · ${statusText}`}
          onClick={onOpenBriefing}
        >
          <LivingFoxDot state={visualState} size={20} hasError={hasError} />
          <span className="fox-presence-text">
            <span className="fox-presence-title-row">
              <span className="fox-presence-title">{t("fox.primaryTitle")}</span>
              {offlineHostCount > 0 && (
                <span className="fox-presence-partial-dot" title={t("fox.status.partial", { offline: offlineHostCount })} aria-hidden="true" />
              )}
            </span>
            <span className="fox-presence-subtitle">{statusText}</span>
          </span>
          {badgeCount > 0 && (
            <span className={`fox-presence-badge fox-presence-badge-${badgeTone}`} aria-hidden="true">
              {badgeCount > 99 ? "99+" : badgeCount}
            </span>
          )}
        </button>

        {onCreateMission && (
          <button
            type="button"
            className="fox-new-mission-btn ui-focus-ring"
            data-testid="fox-new-mission-btn"
            aria-label={t("fox.mission.new")}
            aria-expanded={composerOpen}
            title={canCreateMission ? t("fox.mission.new") : t("fox.mission.needWorkspace")}
            disabled={!canCreateMission}
            onClick={() => setComposerOpen((prev) => !prev)}
          >
            <Plus size={14} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>

      {composerOpen && onCreateMission && (
        <form className="fox-mission-form" data-testid="fox-mission-form" onSubmit={(e) => { void handleSubmitMission(e); }}>
          <input
            type="text"
            className="fox-mission-input ui-focus-ring"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            placeholder={t("fox.mission.titlePlaceholder")}
            aria-label={t("fox.mission.titlePlaceholder")}
            maxLength={140}
            required
          />
          <input
            type="text"
            className="fox-mission-input ui-focus-ring"
            value={objectiveDraft}
            onChange={(e) => setObjectiveDraft(e.target.value)}
            placeholder={t("fox.mission.objectivePlaceholder")}
            aria-label={t("fox.mission.objectivePlaceholder")}
            maxLength={1000}
          />
          <div className="fox-mission-form-actions">
            <button
              type="button"
              className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
              onClick={() => { setComposerOpen(false); setTitleDraft(""); setObjectiveDraft(""); }}
              disabled={creating}
            >
              {t("fox.mission.cancel")}
            </button>
            <button
              type="submit"
              className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
              disabled={!titleDraft.trim() || creating}
            >
              {t("fox.mission.create")}
            </button>
          </div>
        </form>
      )}

      {visibleMissions.length > 0 && (
        <ul className="fox-missions-list" data-testid="fox-missions-list">
          {visibleMissions.map((mission) => {
            const isSelected = activeMissionId === mission.missionId;
            const dotState = mission.status === "paused" ? "idle" : mission.visualState;
            const subtitle = mission.status === "paused"
              ? t("fox.mission.statusPaused")
              : mission.pendingApprovals > 0
                ? t("fox.mission.statusPendingApproval", { count: mission.pendingApprovals })
                : mission.runningWorkers > 0
                  ? t("fox.mission.statusRunning", { running: mission.runningWorkers, used: mission.budget.dispatchesUsed, max: mission.budget.maxDispatches })
                  : t("fox.mission.statusIdle", { used: mission.budget.dispatchesUsed, max: mission.budget.maxDispatches });

            return (
              <li key={mission.missionId} className={`fox-mission-item${isSelected ? " active" : ""}`}>
                <button
                  type="button"
                  className="fox-mission-row ui-focus-ring"
                  data-testid={`fox-mission-${mission.missionId}`}
                  data-mission-status={mission.status}
                  onClick={() => onSelectMission?.(mission)}
                  title={`${mission.title} · ${subtitle}`}
                >
                  <LivingFoxDot state={dotState} size={16} />
                  <span className="fox-mission-text">
                    <span className="fox-mission-title">{mission.title}</span>
                    <span className="fox-mission-subtitle">{subtitle}</span>
                  </span>
                  {mission.pendingApprovals > 0 && (
                    <span className="fox-presence-badge fox-presence-badge-attention" aria-hidden="true">
                      {mission.pendingApprovals}
                    </span>
                  )}
                </button>
                {(onToggleMissionPause || onArchiveMission) && (
                  <span className="fox-mission-row-actions">
                    {onToggleMissionPause && mission.status !== "completed" && (
                      <button
                        type="button"
                        className="fox-mission-action-btn ui-focus-ring"
                        aria-label={mission.status === "paused" ? t("fox.mission.resume") : t("fox.mission.pause")}
                        title={mission.status === "paused" ? t("fox.mission.resume") : t("fox.mission.pause")}
                        onClick={() => onToggleMissionPause(mission)}
                      >
                        {mission.status === "paused" ? <Play size={12} strokeWidth={2} aria-hidden="true" /> : <Pause size={12} strokeWidth={2} aria-hidden="true" />}
                      </button>
                    )}
                    {onArchiveMission && (
                      <button
                        type="button"
                        className="fox-mission-action-btn ui-focus-ring"
                        aria-label={t("fox.mission.archive")}
                        title={t("fox.mission.archive")}
                        onClick={() => onArchiveMission(mission)}
                      >
                        <Archive size={12} strokeWidth={2} aria-hidden="true" />
                      </button>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
