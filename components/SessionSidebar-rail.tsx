"use client";

import { Archive, FolderPlus, PanelLeftOpen, Search, Settings2, SquarePen } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { FoxDotVisualState } from "@/lib/fox/types";
import { LivingFoxDot } from "./LivingFoxDot";
import FoxnioLogo from "./FoxnioLogo";
import { SessionHoverCard, StateDot } from "./SessionSidebar-hovercard";

export interface SessionSidebarRailFoxConfig {
  state: FoxDotVisualState;
  hasError?: boolean;
  runningCount: number;
  attentionCount: number;
  deliverableCount: number;
  offlineHostCount: number;
  statusLine: string;
  active?: boolean;
  onClick: () => void;
}

export interface SessionSidebarRailProps {
  railIn?: boolean;
  onExpandSidebar: () => void;
  onNewSession?: () => void;
  onExpandAndSearch: () => void;
  onAddWorkspace: () => void;
  onOpenArchive?: () => void;
  onOpenSettings?: () => void;
  settingsOpen?: boolean;
  updateAvailable?: boolean;
  expandShortcutHint?: string;
  foxRail?: SessionSidebarRailFoxConfig;
  /** Desktop unified topbar: hide the redundant rail logo/expand toggle since it lives in the topbar. */
  hideTopToggle?: boolean;
}

/**
 * 56px DSH-style compact rail rendered after the wide sidebar settles closed.
 * Top mark swaps to an expand toggle on hover/focus; upper actions align along
 * one vertical axis; archive and settings stay pinned to the foot.
 */
export function SessionSidebarRail({
  railIn = false,
  onExpandSidebar,
  onNewSession,
  onExpandAndSearch,
  onAddWorkspace,
  onOpenArchive,
  onOpenSettings,
  settingsOpen = false,
  updateAvailable = false,
  expandShortcutHint,
  foxRail,
  hideTopToggle = false,
}: SessionSidebarRailProps) {
  const { t } = useI18n();
  const expandLabel = expandShortcutHint
    ? `${t("sessionSidebar.expandSidebar")} (${expandShortcutHint})`
    : t("sessionSidebar.expandSidebar");

  return (
    <div
      className={`sidebar-rail-root${railIn ? " sidebar-rail-in" : ""}${hideTopToggle ? " is-unified-rail" : ""}`}
      data-testid="sidebar-rail"
    >
      <div className="sidebar-rail-group">
        {!hideTopToggle && (
          <button
            type="button"
            className="sidebar-rail-btn sidebar-rail-toggle ui-focus-ring"
            onClick={onExpandSidebar}
            aria-label={expandLabel}
            title={expandLabel}
          >
            <span className="sidebar-rail-brand" aria-hidden="true">
              <FoxnioLogo size={24} />
            </span>
            <span className="sidebar-rail-expand-icon" aria-hidden="true">
              <PanelLeftOpen size={18} strokeWidth={1.85} />
            </span>
          </button>
        )}

        {foxRail && (
          <SessionHoverCard
            anchor={
              <button
                type="button"
                className={`sidebar-rail-btn sidebar-rail-item sidebar-rail-fox ui-focus-ring${foxRail.active ? " active" : ""}`}
                data-testid="sidebar-rail-fox"
                data-fox-state={foxRail.state}
                aria-pressed={Boolean(foxRail.active)}
                aria-label={`${t("fox.primaryTitle")}: ${foxRail.statusLine}`}
                title={`${t("fox.primaryTitle")} · ${foxRail.statusLine}`}
                onClick={foxRail.onClick}
              >
                <LivingFoxDot state={foxRail.state} size={26} hasError={foxRail.hasError} />
              </button>
            }
            content={
              <div className="sidebar-hovercard-body fox-rail-hovercard" data-testid="fox-rail-hovercard">
                <div className="fox-rail-hovercard-header">
                  <LivingFoxDot state={foxRail.state} size={18} hasError={foxRail.hasError} />
                  <span className="sidebar-hovercard-title">{t("fox.primaryTitle")}</span>
                  <span className="fox-briefing-readonly-pill">{t("fox.readOnlyBadge")}</span>
                </div>
                <div className="sidebar-hovercard-path">{foxRail.statusLine}</div>
                <div className="fox-rail-hovercard-metrics">
                  <span>{`${t("fox.metric.running")}: ${foxRail.runningCount}`}</span>
                  <span>{`${t("fox.metric.waiting")}: ${foxRail.attentionCount}`}</span>
                  <span>{`${t("fox.metric.deliverables")}: ${foxRail.deliverableCount}`}</span>
                </div>
                {foxRail.offlineHostCount > 0 && (
                  <div className="sidebar-hovercard-status fox-rail-hovercard-warning">
                    <StateDot state="warning" size={10} />
                    <span>{t("fox.status.partial", { offline: foxRail.offlineHostCount })}</span>
                  </div>
                )}
                <div className="sidebar-hovercard-meta">{t("fox.railHoverHint")}</div>
              </div>
            }
          />
        )}

        {onNewSession && (
          <button
            type="button"
            className="sidebar-rail-btn sidebar-rail-item ui-focus-ring"
            onClick={onNewSession}
            aria-label={t("sessionSidebar.new")}
            title={t("sessionSidebar.new")}
          >
            <SquarePen size={18} strokeWidth={1.85} aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          className="sidebar-rail-btn sidebar-rail-item ui-focus-ring"
          onClick={onExpandAndSearch}
          aria-label={t("sessionSidebar.quickSearch")}
          title={t("sessionSidebar.quickSearch")}
        >
          <Search size={18} strokeWidth={1.85} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="sidebar-rail-btn sidebar-rail-item ui-focus-ring"
          onClick={onAddWorkspace}
          aria-label={t("projects.add")}
          title={t("projects.add")}
        >
          <FolderPlus size={18} strokeWidth={1.85} aria-hidden="true" />
        </button>
      </div>

      <div className="sidebar-rail-foot">
        {onOpenArchive && (
          <button
            type="button"
            className="sidebar-rail-btn ui-focus-ring"
            onClick={onOpenArchive}
            aria-label={t("sessionSidebar.archiveBrowser")}
            title={t("sessionSidebar.archiveBrowser")}
          >
            <Archive size={17} strokeWidth={1.85} aria-hidden="true" />
          </button>
        )}

        {onOpenSettings && (
          <button
            type="button"
            className={`sidebar-rail-btn sidebar-rail-settings ui-focus-ring${settingsOpen ? " active" : ""}`}
            onClick={onOpenSettings}
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            aria-label={t("chatInput.settings")}
            title={t("chatInput.settings")}
          >
            <span style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <Settings2 size={18} strokeWidth={1.85} aria-hidden="true" />
              {updateAvailable && (
                <span
                  aria-label={t("skillsConfig.updateAvailable")}
                  role="status"
                  className="sidebar-rail-update-dot"
                />
              )}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
