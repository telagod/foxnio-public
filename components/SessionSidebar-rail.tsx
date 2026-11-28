"use client";

import { Archive, FolderPlus, PanelLeftOpen, Search, Settings2, SquarePen } from "lucide-react";
import { useI18n } from "@/lib/i18n";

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
}: SessionSidebarRailProps) {
  const { t } = useI18n();
  const expandLabel = expandShortcutHint
    ? `${t("sessionSidebar.expandSidebar")} (${expandShortcutHint})`
    : t("sessionSidebar.expandSidebar");

  return (
    <div
      className={`sidebar-rail-root${railIn ? " sidebar-rail-in" : ""}`}
      data-testid="sidebar-rail"
    >
      <div className="sidebar-rail-group">
        <button
          type="button"
          className="sidebar-rail-btn sidebar-rail-toggle ui-focus-ring"
          onClick={onExpandSidebar}
          aria-label={expandLabel}
          title={expandLabel}
        >
          <span className="sidebar-rail-brand" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
              <rect x="2.5" y="2.5" width="19" height="19" rx="6" stroke="var(--accent)" strokeWidth="1.9" />
              <path d="M8 9.25L11.25 12L8 14.75" stroke="var(--accent)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M12.75 14.75H16.25" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
            </svg>
          </span>
          <span className="sidebar-rail-expand-icon" aria-hidden="true">
            <PanelLeftOpen size={18} strokeWidth={1.85} />
          </span>
        </button>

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
