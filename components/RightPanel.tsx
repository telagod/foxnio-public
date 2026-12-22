"use client";

import { memo, useCallback, useEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import {
  Activity,
  AtSign,
  ChevronsDownUp,
  Copy,
  Download,
  FileX,
  Files,
  Folder,
  GitBranch,
  GitFork,
  LocateFixed,
  Maximize2,
  Minimize2,
  PanelRightClose,
  RefreshCw,
  Search,
  Upload,
} from "lucide-react";
import { TabBar, type Tab, type TabBarCustomTab } from "./TabBar";
import { FileExplorer, type FileExplorerHandle } from "./FileExplorer";
import { GitChangesPanel } from "./GitChangesPanel";
import { FileViewer, type FileOpenOptions } from "./FileViewer";
import { DiffReviewTab } from "./DiffReviewTab";
import { SubagentSidePanel } from "./SubagentSidePanel";
import { NotificationActions, NotificationList } from "./NotificationList";
import { useUnreadNotificationCount } from "@/lib/notification-history";
import { WorktreesPanel } from "./WorktreesPanel";
import { ConnectionDiagnosticsPanel } from "./ConnectionDiagnostics";
import type { WorktreeContext } from "./SessionSidebar-helpers";
import type { SubagentInfo } from "@/hooks/useAgentSession";
import type { SubagentActivityEvent } from "@/lib/subagent-types";
import type { GitFileStatus } from "@/lib/git-types";
import type { RightPanelTab, RightPanelView } from "@/lib/right-panel-state";
import { useI18n } from "@/lib/i18n";
import { getFileName } from "@/lib/file-paths";
import type { WorkspaceFileSource } from "@/lib/workspace-types";

export type { RightPanelView };

export interface RightPanelCustomTab extends Omit<TabBarCustomTab, "selected" | "onSelect"> {
  id: `custom:${string}`;
  render: () => ReactNode;
}

export interface RightPanelSubagentSnapshot {
  sessionId: string | null;
  subagents: SubagentInfo[];
  subagentEvents: Record<string, SubagentActivityEvent[]>;
  subagentTranscriptVersions: Record<string, number>;
}

interface Props {
  fileTabs: Tab[];
  activeFileTabId: string | null;
  rightView: RightPanelView;
  onSelectView: (view: RightPanelView) => void;
  rightPanelOpen: boolean;
  onClose: () => void;
  rightPanelWidth: number | null;
  rightPanelResizing: boolean;
  rightPanelRef: Ref<HTMLDivElement>;
  fileExplorerRef: RefObject<FileExplorerHandle | null>;
  revealPath: string | null;
  onRevealDone: () => void;
  explorerCwd: string | null;
  sourceSessionId?: string | null;
  hostId: string;
  /** Active Git workspace's worktrees (null when it is not a Git top-level repo). */
  worktrees: WorktreeContext | null;
  /** Connection diagnostics are on in this browser: the Connection tab is shown. */
  connectionDiagnosticsOn: boolean;
  explorerRefreshKey: number;
  fileSearchOpen: boolean;
  onToggleFileSearch: () => void;
  onFileSearchOpenChange: (open: boolean) => void;
  explorerUploadBusy: boolean;
  onUploadBusyChange: (busy: boolean) => void;
  explorerGitCount: number;
  explorerIsRepo: boolean;
  explorerRefreshing: boolean;
  isMobile: boolean;
  isCompactOverlay: boolean;
  onOpenFile: (filePath: string, fileName: string, source: WorkspaceFileSource, options?: FileOpenOptions) => void;
  onOpenDiffTab?: (
    filePath: string,
    fileName: string,
    source: WorkspaceFileSource,
    options?: { patch?: string | null; status?: GitFileStatus["status"] },
  ) => void;
  onSelectFileTab: (id: string) => void;
  onCloseFileTab: (id: string) => void;
  onCloseOtherFileTabs: () => void;
  onCloseAllFileTabs: () => void;
  onUpdateFileTab?: (
    tabId: string,
    patch: Partial<Pick<RightPanelTab, "rendererMode" | "wrapLines" | "scrollTop" | "diffLayout">>,
  ) => void;
  onMentionActiveFile: () => void;
  onCopyActiveFilePath: () => void;
  onDownloadActiveFile: () => void;
  onRevealActiveFile: () => void;
  onExplorerRefresh: () => void;
  onExplorerRefreshDone: () => void;
  onAtMention: (relativePath: string, isDir: boolean) => void;
  onAtMentions: (relativePaths: string[]) => void;
  onMentionLines: (relativePath: string, startLine: number, endLine: number) => void;
  onExplorerGitStatus: (changedCount: number, isRepo: boolean) => void;
  onResetRightPanelWidth: () => void;
  onRightPanelResizeStart: (e: React.MouseEvent) => void;
  onRightPanelResizeKey: (e: React.KeyboardEvent) => void;
  rightPanelMode?: "push" | "fullscreen";
  rightPanelDerivedCollapsed?: boolean;
  rightPanelTrackWidth?: number;
  settingsOpen?: boolean;
  onToggleFullscreen?: () => void;
  revealFlash?: { tabId: string; nonce: number } | null;
  companionTreeOpen?: boolean;
  companionTreeWidth?: number;
  onCompanionTreeOpenChange?: (open: boolean) => void;
  onCompanionTreeWidthChange?: (width: number) => void;
  liveSubagentSnapshot?: RightPanelSubagentSnapshot | null;
  customTabs?: RightPanelCustomTab[];
  /** Specialized companion mode (Primary FOX): hide repository Explorer/Git/Worktrees tabs & landing. */
  hideWorkspaceTabs?: boolean;
}

export const RightPanel = memo(function RightPanel({
  fileTabs,
  activeFileTabId,
  rightView,
  onSelectView,
  rightPanelOpen,
  onClose,
  rightPanelWidth,
  rightPanelResizing,
  rightPanelRef,
  fileExplorerRef,
  revealPath,
  onRevealDone,
  explorerCwd,
  sourceSessionId,
  hostId,
  worktrees,
  connectionDiagnosticsOn,
  explorerRefreshKey,
  fileSearchOpen,
  onToggleFileSearch,
  onFileSearchOpenChange,
  explorerUploadBusy,
  onUploadBusyChange,
  explorerGitCount,
  explorerIsRepo,
  explorerRefreshing,
  isMobile,
  isCompactOverlay,
  onOpenFile,
  onOpenDiffTab,
  onSelectFileTab,
  onCloseFileTab,
  onCloseOtherFileTabs,
  onCloseAllFileTabs,
  onUpdateFileTab,
  onMentionActiveFile,
  onCopyActiveFilePath,
  onDownloadActiveFile,
  onRevealActiveFile,
  onExplorerRefresh,
  onExplorerRefreshDone,
  onAtMention,
  onAtMentions,
  onMentionLines,
  onExplorerGitStatus,
  onResetRightPanelWidth,
  onRightPanelResizeStart,
  onRightPanelResizeKey,
  rightPanelMode = "push",
  rightPanelDerivedCollapsed = false,
  rightPanelTrackWidth,
  settingsOpen = false,
  onToggleFullscreen,
  revealFlash = null,
  companionTreeOpen = false,
  companionTreeWidth,
  onCompanionTreeOpenChange,
  onCompanionTreeWidthChange,
  liveSubagentSnapshot = null,
  customTabs = [],
  hideWorkspaceTabs = false,
}: Props) {
  const { t } = useI18n();
  const isFullscreen = rightPanelMode === "fullscreen";
  const panelEffectivelyVisible = rightPanelOpen && !rightPanelDerivedCollapsed;
  const effectiveRightView: RightPanelView =
    hideWorkspaceTabs && (
      rightView === "empty"
      || rightView === "explorer"
      || rightView === "git"
      || rightView === "worktrees"
      || (rightView === "file" && fileTabs.length === 0)
    )
      ? (customTabs[0]?.id ?? rightView)
      : rightView;
  const effectiveWidthStyle =
    !isMobile && !isFullscreen && !rightPanelDerivedCollapsed
      ? (rightPanelTrackWidth && rightPanelTrackWidth > 0
          ? { "--right-panel-width": `${rightPanelTrackWidth}px` }
          : rightPanelWidth !== null
            ? { "--right-panel-width": `${rightPanelWidth}px` }
            : {})
      : {};
  const openWorkspaceFile = useCallback((filePath: string, fileName: string) => {
    onOpenFile(filePath, fileName, { hostId, sessionId: sourceSessionId ?? null, cwd: explorerCwd });
  }, [onOpenFile, hostId, sourceSessionId, explorerCwd]);
  const activeFileTab = fileTabs.find((tab) => tab.id === activeFileTabId) ?? null;
  const activeTabKind = activeFileTab?.kind ?? "file";
  const activeFileMatchesSource =
    activeFileTab?.hostId === hostId &&
    (activeFileTab?.sourceSessionId ?? null) === (sourceSessionId ?? null);
  const gitBadge = explorerIsRepo ? explorerGitCount : 0;
  const unreadNotifications = useUnreadNotificationCount();

  const [visitedViews, setVisitedViews] = useState<Set<RightPanelView>>(() => new Set([effectiveRightView]));
  useEffect(() => {
    setVisitedViews((previous) => {
      if (previous.has(effectiveRightView)) return previous;
      const next = new Set(previous);
      next.add(effectiveRightView);
      return next;
    });
  }, [effectiveRightView]);

  const stageRef = useRef<HTMLDivElement>(null);
  const [revealFlashing, setRevealFlashing] = useState(false);
  useEffect(() => {
    if (!revealFlash || !panelEffectivelyVisible || effectiveRightView !== "file" || activeFileTabId !== revealFlash.tabId) {
      return;
    }
    const stageEl = stageRef.current;
    if (stageEl) {
      stageEl.style.animation = "none";
      void stageEl.offsetHeight;
      stageEl.style.animation = "";
    }
    setRevealFlashing(true);
    const timer = setTimeout(() => setRevealFlashing(false), 600);
    return () => clearTimeout(timer);
  }, [activeFileTabId, panelEffectivelyVisible, revealFlash, effectiveRightView]);

  const showEmptyLanding = !hideWorkspaceTabs && (effectiveRightView === "empty" || (effectiveRightView === "file" && fileTabs.length === 0));

  return (
    <>
      {!isMobile && panelEffectivelyVisible && !isFullscreen && (
        <div
          className="right-panel-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("appShell.resizeFilePanel")}
          tabIndex={0}
          onMouseDown={onRightPanelResizeStart}
          onDoubleClick={onResetRightPanelWidth}
          onKeyDown={onRightPanelResizeKey}
          title={t("appShell.resizeFilePanelTitle")}
          style={{
            width: 5,
            flexShrink: 0,
            marginRight: -5,
            cursor: "col-resize",
            background: "transparent",
            zIndex: 205,
            outline: "none",
            transition: "background var(--dur-fast) var(--ease-out-warm)",
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = "color-mix(in srgb, var(--accent) 35%, transparent)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
          onFocus={(e) => { e.currentTarget.style.background = "color-mix(in srgb, var(--accent) 35%, transparent)"; }}
          onBlur={(e) => { e.currentTarget.style.background = "transparent"; }}
        />
      )}
      <aside
        id="workspace-file-panel"
        ref={rightPanelRef}
        className={`right-panel-container${panelEffectivelyVisible ? " right-panel-open" : " right-panel-closed"}${rightPanelResizing ? " right-panel-resizing" : ""}${isFullscreen ? " right-panel-fullscreen" : ""}${rightPanelDerivedCollapsed ? " right-panel-derived-collapsed" : ""}`}
        role={isCompactOverlay || isFullscreen ? "dialog" : undefined}
        aria-modal={isCompactOverlay || isFullscreen ? true : undefined}
        aria-label={t("appShell.filePanel")}
        aria-hidden={!panelEffectivelyVisible}
        tabIndex={isCompactOverlay || isFullscreen ? -1 : undefined}
        inert={!panelEffectivelyVisible || settingsOpen ? true : undefined}
        style={{
          display: "flex",
          flexDirection: "column",
          borderLeft: isFullscreen || rightPanelDerivedCollapsed ? "none" : "1px solid var(--border)",
          background: "var(--bg)",
          zIndex: isCompactOverlay || isFullscreen ? 260 : undefined,
          ...effectiveWidthStyle,
        }}
      >
        {/* Minimal zero-redundant Chrome: TabBar forms the panel top edge, with fullscreen & collapse flush at the end */}
        <div
          className="right-panel-toolbar"
          style={{
            display: "flex",
            alignItems: "center",
            flexShrink: 0,
            background: "var(--bg-panel)",
            borderBottom: "1px solid var(--border)",
            minHeight: "var(--shell-topbar-height)",
            flexWrap: isMobile ? "wrap" : "nowrap",
          }}
        >
          <div style={{ flex: isMobile && !hideWorkspaceTabs ? "1 0 100%" : "1 1 0%", overflow: "hidden", minWidth: 0 }}>
            <TabBar
              tabs={fileTabs}
              activeTabId={effectiveRightView === "file" ? activeFileTabId ?? "" : ""}
              onSelectTab={onSelectFileTab}
              onCloseTab={onCloseFileTab}
              explorerSelected={effectiveRightView === "explorer"}
              onSelectExplorer={hideWorkspaceTabs ? undefined : () => onSelectView("explorer")}
              explorerBadge={gitBadge}
              gitSelected={effectiveRightView === "git"}
              onSelectGit={hideWorkspaceTabs ? undefined : () => onSelectView("git")}
              gitBadge={gitBadge}
              notificationsSelected={effectiveRightView === "notifications"}
              onSelectNotifications={isMobile ? () => onSelectView("notifications") : undefined}
              notificationsBadge={unreadNotifications}
              worktreesSelected={effectiveRightView === "worktrees"}
              onSelectWorktrees={hideWorkspaceTabs ? undefined : () => onSelectView("worktrees")}
              connectionSelected={effectiveRightView === "connection"}
              onSelectConnection={connectionDiagnosticsOn ? () => onSelectView("connection") : undefined}
              customTabs={customTabs.map((customTab) => ({
                ...customTab,
                selected: effectiveRightView === customTab.id,
                onSelect: () => onSelectView(customTab.id),
              }))}
            />
          </div>
          {!hideWorkspaceTabs && effectiveRightView === "explorer" ? (
            explorerCwd && (
              <div style={{ display: "flex", alignItems: "center", flexShrink: 0, padding: "0 2px" }} role="toolbar" aria-label={t("sessionSidebar.explorer")}>
                <button
                  onClick={onToggleFileSearch}
                  title={t("fileExplorer.searchFiles")}
                  aria-label={t("fileExplorer.searchFiles")}
                  aria-pressed={fileSearchOpen}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, padding: 0, background: fileSearchOpen ? "var(--bg-hover)" : "none", border: "none", borderRadius: "var(--radius-control)", color: fileSearchOpen ? "var(--accent)" : "var(--text-dim)", cursor: "pointer" }}
                  onMouseEnter={(e) => { if (fileSearchOpen) return; e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { if (fileSearchOpen) return; e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
                >
                  <Search size={13} strokeWidth={2} aria-hidden="true" />
                </button>
                <button
                  onClick={() => fileExplorerRef.current?.openUploadPicker()}
                  disabled={explorerUploadBusy}
                  title={t("sessionSidebar.uploadFilesTitle")}
                  aria-label={t("sessionSidebar.uploadFiles")}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, padding: 0, background: "none", border: "none", borderRadius: "var(--radius-control)", color: "var(--text-dim)", cursor: explorerUploadBusy ? "default" : "pointer", opacity: explorerUploadBusy ? 0.6 : 1 }}
                  onMouseEnter={(e) => { if (explorerUploadBusy) return; e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { if (explorerUploadBusy) return; e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
                >
                  <Upload size={13} strokeWidth={2} aria-hidden="true" />
                </button>
                <button
                  onClick={() => fileExplorerRef.current?.collapseAll()}
                  title={t("sessionSidebar.collapseExplorer")}
                  aria-label={t("sessionSidebar.collapseExplorer")}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, width: isMobile ? "auto" : 26, height: 26, padding: isMobile ? "0 8px" : 0, background: "none", border: "none", borderRadius: "var(--radius-control)", color: "var(--text-muted)", cursor: "pointer", fontSize: 11 }}
                  onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "none"; }}
                >
                  <ChevronsDownUp size={isMobile ? 16 : 13} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0 }} />
                  {isMobile && <span>{t("sessionSidebar.collapseExplorer")}</span>}
                </button>
                <button
                  aria-label={t("sessionSidebar.refreshExplorer")}
                  onClick={onExplorerRefresh}
                  title={t("sessionSidebar.refreshExplorer")}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, padding: 0, background: "none", border: "none", borderRadius: "var(--radius-control)", color: explorerRefreshing ? "var(--accent)" : "var(--text-dim)", cursor: "pointer" }}
                  onMouseEnter={(e) => { if (explorerRefreshing) return; e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { if (explorerRefreshing) return; e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
                >
                  <RefreshCw size={13} strokeWidth={2} aria-hidden="true" className={explorerRefreshing ? "icon-spin" : undefined} />
                </button>
              </div>
            )
          ) : !hideWorkspaceTabs && effectiveRightView === "git" ? (
            explorerCwd && (
              <div style={{ display: "flex", alignItems: "center", flexShrink: 0, padding: "0 2px" }} role="toolbar" aria-label={t("tabBar.git")}>
                <button
                  aria-label={t("gitChanges.refreshChanges")}
                  onClick={onExplorerRefresh}
                  title={t("gitChanges.refreshChanges")}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, padding: 0, background: "none", border: "none", borderRadius: "var(--radius-control)", color: explorerRefreshing ? "var(--accent)" : "var(--text-dim)", cursor: "pointer" }}
                  onMouseEnter={(e) => { if (explorerRefreshing) return; e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { if (explorerRefreshing) return; e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
                >
                  <RefreshCw size={13} strokeWidth={2} aria-hidden="true" className={explorerRefreshing ? "icon-spin" : undefined} />
                </button>
              </div>
            )
          ) : effectiveRightView === "notifications" ? (
            <NotificationActions />
          ) : effectiveRightView === "file" && activeFileTab && (
            <div style={{ display: "flex", alignItems: "center", flexShrink: 0, padding: "0 2px" }} role="toolbar" aria-label={activeFileTab.filePath}>
              {activeTabKind !== "subagent" && (
                <>
                  <button
                    onClick={onMentionActiveFile}
                    disabled={!activeFileMatchesSource}
                    title={t("appShell.mentionFileInChat")}
                    aria-label={t("appShell.mentionFileInChat")}
                    style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, padding: 0, background: "none", border: "none", borderRadius: "var(--radius-control)", color: "var(--accent)", cursor: activeFileMatchesSource ? "pointer" : "default", opacity: activeFileMatchesSource ? 1 : 0.45 }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
                  >
                    <AtSign size={13} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                  <button
                    onClick={onCopyActiveFilePath}
                    title={t("appShell.copyFilePath")}
                    aria-label={t("appShell.copyFilePath")}
                    style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, padding: 0, background: "none", border: "none", borderRadius: "var(--radius-control)", color: "var(--text-dim)", cursor: "pointer" }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
                  >
                    <Copy size={13} strokeWidth={2} aria-hidden="true" />
                  </button>
                </>
              )}
              {activeTabKind === "file" && (
                <>
                  <button
                    onClick={onRevealActiveFile}
                    disabled={!activeFileMatchesSource}
                    title={t(activeFileMatchesSource ? "appShell.revealInExplorer" : "appShell.revealSourceSession")}
                    aria-label={t("appShell.revealInExplorer")}
                    style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, padding: 0, background: revealPath ? "var(--bg-hover)" : "none", border: "none", borderRadius: "var(--radius-control)", color: revealPath ? "var(--accent)" : "var(--text-dim)", cursor: activeFileMatchesSource ? "pointer" : "not-allowed", opacity: activeFileMatchesSource ? 1 : 0.5 }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = revealPath ? "var(--accent)" : "var(--text-dim)"; e.currentTarget.style.background = revealPath ? "var(--bg-hover)" : "none"; }}
                  >
                    <LocateFixed size={13} strokeWidth={2} aria-hidden="true" />
                  </button>
                  <button
                    onClick={onDownloadActiveFile}
                    title={t("fileExplorer.downloadFile")}
                    aria-label={t("fileExplorer.downloadFile")}
                    style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, padding: 0, background: "none", border: "none", borderRadius: "var(--radius-control)", color: "var(--text-dim)", cursor: "pointer" }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
                  >
                    <Download size={13} strokeWidth={2} aria-hidden="true" />
                  </button>
                </>
              )}
              {fileTabs.length > 1 && (
                <button
                  onClick={onCloseOtherFileTabs}
                  title={t("appShell.closeOtherTabs")}
                  aria-label={t("appShell.closeOtherTabs")}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 26, padding: "0 7px", background: "none", border: "none", borderRadius: "var(--radius-control)", color: "var(--text-dim)", cursor: "pointer", fontSize: 11, fontWeight: 600, whiteSpace: "nowrap" }}
                  onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
                >
                  {t("appShell.closeOthers")}
                </button>
              )}
              <button
                onClick={onCloseAllFileTabs}
                title={t("appShell.closeAllTabs")}
                aria-label={t("appShell.closeAllTabs")}
                style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, padding: 0, background: "none", border: "none", borderRadius: "var(--radius-control)", color: "var(--text-dim)", cursor: "pointer" }}
                onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
              >
                <FileX size={13} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          )}
          <div className="right-panel-chrome-actions">
            {!isMobile && onToggleFullscreen && (
              <button
                type="button"
                onClick={onToggleFullscreen}
                title={t(isFullscreen ? "appShell.exitFullscreenPanel" : "appShell.fullscreenPanel")}
                aria-label={t(isFullscreen ? "appShell.exitFullscreenPanel" : "appShell.fullscreenPanel")}
                aria-pressed={isFullscreen}
                className="shell-toolbar-btn ui-focus-ring"
              >
                {isFullscreen ? <Minimize2 size={14} strokeWidth={1.9} aria-hidden="true" /> : <Maximize2 size={14} strokeWidth={1.9} aria-hidden="true" />}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title={t("appShell.hideFilePanel")}
              aria-label={t("appShell.hideFilePanel")}
              className="shell-toolbar-btn right-panel-close-button ui-focus-ring"
            >
              <PanelRightClose size={15} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Empty-state quick-action landing page */}
        {showEmptyLanding && (
          <div className="right-panel-empty-state" data-right-empty="true">
            <div className="right-panel-empty-hero">
              <Files size={26} strokeWidth={1.5} aria-hidden="true" style={{ color: "var(--accent)" }} />
              <div className="right-panel-empty-title">{t("rightPanel.emptyTitle")}</div>
              <div className="right-panel-empty-subtitle">{t("rightPanel.emptySubtitle")}</div>
            </div>
            <div className="right-panel-empty-actions">
              <button
                type="button"
                className="right-panel-empty-action ui-focus-ring"
                onClick={() => onSelectView("explorer")}
              >
                <Folder size={15} strokeWidth={1.8} aria-hidden="true" style={{ color: "var(--accent)" }} />
                <span>
                  <strong>{t("rightPanel.quickExplorer")}</strong>
                  <small>{t("rightPanel.quickExplorerHint")}</small>
                </span>
              </button>
              <button
                type="button"
                className="right-panel-empty-action ui-focus-ring"
                onClick={() => onSelectView("git")}
              >
                <GitBranch size={15} strokeWidth={1.8} aria-hidden="true" style={{ color: "var(--status-modified)" }} />
                <span>
                  <strong>
                    {t("rightPanel.quickGit")}
                    {gitBadge > 0 && <span className="right-panel-empty-badge">{gitBadge}</span>}
                  </strong>
                  <small>{t("rightPanel.quickGitHint")}</small>
                </span>
              </button>
              <button
                type="button"
                className="right-panel-empty-action ui-focus-ring"
                onClick={() => onSelectView("worktrees")}
              >
                <GitFork size={15} strokeWidth={1.8} aria-hidden="true" style={{ color: "var(--text-muted)" }} />
                <span>
                  <strong>{t("rightPanel.quickWorktrees")}</strong>
                  <small>{t("rightPanel.quickWorktreesHint")}</small>
                </span>
              </button>
              {connectionDiagnosticsOn && (
                <button
                  type="button"
                  className="right-panel-empty-action ui-focus-ring"
                  onClick={() => onSelectView("connection")}
                >
                  <Activity size={15} strokeWidth={1.8} aria-hidden="true" style={{ color: "var(--text-muted)" }} />
                  <span>
                    <strong>{t("rightPanel.quickConnection")}</strong>
                    <small>{t("rightPanel.quickConnectionHint")}</small>
                  </span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Explorer tab view — kept mounted so expansion survives tab switches. */}
        {!hideWorkspaceTabs && (
        <div id="workspace-file-panel-explorer" role="tabpanel" aria-label={t("sessionSidebar.explorer")} style={{ display: effectiveRightView === "explorer" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
          {visitedViews.has("explorer") && (explorerCwd ? (
            <>
              <div
                title={explorerCwd}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 7,
                  margin: "8px 8px 4px",
                  padding: "5px 8px",
                  background: "var(--bg-subtle)",
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-control)",
                  color: "var(--text-muted)",
                  minWidth: 0,
                  flexShrink: 0,
                }}
              >
                <Folder size={13} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0, color: "var(--accent)" }} />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {getFileName(explorerCwd)}
                  </span>
                  <span style={{ display: "block", fontSize: 10, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)" }}>
                    {explorerCwd}
                  </span>
                </span>
                {explorerIsRepo && (
                  <span
                    title={explorerGitCount > 0 ? t("sessionSidebar.explorerChanged", { count: explorerGitCount }) : t("sessionSidebar.explorerClean")}
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: "50%",
                      flexShrink: 0,
                      background: explorerGitCount > 0 ? "var(--status-modified)" : "var(--status-success)",
                    }}
                  />
                )}
              </div>
              <div style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
                <FileExplorer
                  key={`${hostId}:${sourceSessionId ?? ""}:${explorerCwd}`}
                  ref={fileExplorerRef}
                  hostId={hostId}
                  cwd={explorerCwd}
                  sourceSessionId={sourceSessionId}
                  onOpenFile={openWorkspaceFile}
                  refreshKey={explorerRefreshKey}
                  onAtMention={onAtMention}
                  onAtMentions={onAtMentions}
                  onUploadBusyChange={onUploadBusyChange}
                  onRefreshDone={onExplorerRefreshDone}
                  fileSearchOpen={fileSearchOpen}
                  onFileSearchOpenChange={onFileSearchOpenChange}
                  activeFilePath={activeFileMatchesSource ? activeFileTab?.filePath ?? null : null}
                  revealPath={revealPath}
                  onRevealDone={onRevealDone}
                  onGitStatusChange={onExplorerGitStatus}
                />
              </div>
            </>
          ) : (
            <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, textAlign: "center" }}>
              <Folder size={26} strokeWidth={1.5} aria-hidden="true" style={{ color: "var(--text-dim)" }} />
              <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 600 }}>{t("sessionSidebar.explorer")}</div>
              <div style={{ color: "var(--text-dim)", fontSize: 11, lineHeight: 1.6, maxWidth: 260 }}>{t("sessionSidebar.selectProjectFirst")}</div>
            </div>
          ))}
        </div>
        )}

        {/* Git changes tab view */}
        {!hideWorkspaceTabs && (
        <div id="workspace-file-panel-git" role="tabpanel" aria-label={t("tabBar.git")} style={{ display: effectiveRightView === "git" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
          {visitedViews.has("git") && (explorerCwd ? (
            <GitChangesPanel
              key={`${hostId}:${sourceSessionId ?? ""}:${explorerCwd}`}
              hostId={hostId}
              cwd={explorerCwd}
              sourceSessionId={sourceSessionId}
              refreshKey={explorerRefreshKey}
              onOpenFile={openWorkspaceFile}
              onOpenDiffTab={
                onOpenDiffTab
                  ? (filePath, fileName, opts) =>
                      onOpenDiffTab(
                        filePath,
                        fileName,
                        { hostId, sessionId: opts.sourceSessionId ?? sourceSessionId ?? null, cwd: explorerCwd },
                        { patch: opts.patch, status: opts.status },
                      )
                  : undefined
              }
              onAtMention={onAtMention}
              onRefreshDone={onExplorerRefreshDone}
            />
          ) : (
            <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, textAlign: "center" }}>
              <GitBranch size={26} strokeWidth={1.5} aria-hidden="true" style={{ color: "var(--text-dim)" }} />
              <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 600 }}>{t("tabBar.git")}</div>
              <div style={{ color: "var(--text-dim)", fontSize: 11, lineHeight: 1.6, maxWidth: 260 }}>{t("sessionSidebar.selectProjectFirst")}</div>
            </div>
          ))}
        </div>
        )}

        <div id="workspace-file-panel-notifications" role="tabpanel" tabIndex={-1} aria-label={t("appShell.notifications")} className="ui-focus-ring" style={{ display: effectiveRightView === "notifications" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden", outline: "none" }}>
          {isMobile && visitedViews.has("notifications") && <NotificationList />}
        </div>

        {!hideWorkspaceTabs && (
        <div id="workspace-file-panel-worktrees" role="tabpanel" aria-label={t("tabBar.worktrees")} style={{ display: effectiveRightView === "worktrees" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
          {visitedViews.has("worktrees") && <WorktreesPanel key={worktrees ? `${worktrees.hostId}:${worktrees.projectRoot}` : ""} ctx={worktrees} />}
        </div>
        )}

        {connectionDiagnosticsOn && (
          <div id="workspace-file-panel-connection" role="tabpanel" aria-label={t("tabBar.connection")} style={{ display: effectiveRightView === "connection" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
            <ConnectionDiagnosticsPanel active={effectiveRightView === "connection" && rightPanelOpen} />
          </div>
        )}

        {/* Extensible custom panels (Phase 5 FOX v2 seam) */}
        {customTabs.map((customTab) => (
          <div
            key={customTab.id}
            id={customTab.panelId}
            role="tabpanel"
            aria-label={customTab.label}
            style={{ display: effectiveRightView === customTab.id ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}
          >
            {visitedViews.has(customTab.id) && customTab.render()}
          </div>
        ))}

        {/* Keep open viewers mounted per session so switching tabs preserves scroll and preview state. */}
        <div
          ref={stageRef}
          id="workspace-file-panel-file"
          role="tabpanel"
          aria-label={activeFileTab?.filePath ?? t("appShell.filePanel")}
          className={`right-panel-tab-stage${revealFlashing ? " is-reveal-flash" : ""}`}
          data-reveal-flash={revealFlashing ? "true" : undefined}
          style={{
            display: effectiveRightView === "file" && fileTabs.length > 0 ? "block" : "none",
            flex: 1,
            minHeight: 0,
            overflow: "hidden",
          }}
        >
          {fileTabs.map((tab) => {
            const tabActive = tab.id === activeFileTabId && rightPanelOpen && effectiveRightView === "file";
            const tabSourceSession = tab.sourceSessionId ?? sourceSessionId ?? null;
            const liveMatchesSession =
              liveSubagentSnapshot !== null && tabSourceSession === liveSubagentSnapshot.sessionId;
            const subagentKey = tab.subagentId ?? tab.filePath;
            const liveSubagent = liveMatchesSession
              ? liveSubagentSnapshot.subagents.find((candidate) => candidate.id === subagentKey) ?? null
              : null;

            return (
              <div key={tab.id} style={{ display: tab.id === activeFileTabId ? "block" : "none", height: "100%" }}>
                {tab.kind === "diff" ? (
                  <DiffReviewTab
                    filePath={tab.filePath}
                    hostId={tab.hostId}
                    cwd={tab.sourceCwd ?? explorerCwd}
                    sourceSessionId={tab.sourceSessionId}
                    patch={tab.diffPatch}
                    status={tab.diffStatus}
                    layout={tab.diffLayout}
                    active={tabActive}
                    onLayoutChange={(layout) => onUpdateFileTab?.(tab.id, { diffLayout: layout })}
                    onOpenFullFile={() =>
                      onOpenFile(tab.filePath, getFileName(tab.filePath), {
                        hostId: tab.hostId,
                        cwd: tab.sourceCwd,
                        sessionId: tab.sourceSessionId ?? null,
                      })
                    }
                  />
                ) : tab.kind === "subagent" ? (
                  <SubagentSidePanel
                    subagentId={subagentKey}
                    sessionId={tabSourceSession}
                    hostId={tab.hostId}
                    cwd={tab.sourceCwd ?? explorerCwd}
                    agent={tab.subagentAgent}
                    description={tab.subagentDescription}
                    task={tab.subagentTask}
                    liveSubagent={liveSubagent}
                    events={liveMatchesSession ? liveSubagentSnapshot.subagentEvents[subagentKey] : undefined}
                    transcriptVersion={
                      liveMatchesSession ? (liveSubagentSnapshot.subagentTranscriptVersions[subagentKey] ?? 0) : 0
                    }
                    active={tabActive}
                    onOpenFile={(filePath) =>
                      onOpenFile(filePath, getFileName(filePath), {
                        hostId: tab.hostId,
                        cwd: tab.sourceCwd ?? explorerCwd,
                        sessionId: tabSourceSession,
                      })
                    }
                  />
                ) : (
                  <FileViewer
                    filePath={tab.filePath}
                    hostId={tab.hostId}
                    cwd={tab.sourceCwd ?? undefined}
                    sourceSessionId={tab.sourceSessionId}
                    gitRefreshKey={explorerRefreshKey}
                    active={tabActive}
                    lineTarget={tab.lineTarget}
                    initialRendererMode={tab.rendererMode}
                    initialWrapLines={tab.wrapLines}
                    initialScrollTop={tab.scrollTop}
                    onViewerPrefsChange={(patch) => onUpdateFileTab?.(tab.id, patch)}
                    companionTreeOpen={companionTreeOpen}
                    companionTreeWidth={companionTreeWidth}
                    onCompanionTreeOpenChange={onCompanionTreeOpenChange}
                    onCompanionTreeWidthChange={onCompanionTreeWidthChange}
                    isMobile={isMobile}
                    onMentionLines={tabActive && activeFileMatchesSource ? onMentionLines : undefined}
                    onOpenFile={(filePath, options) =>
                      onOpenFile(
                        filePath,
                        getFileName(filePath),
                        { hostId: tab.hostId, cwd: tab.sourceCwd, sessionId: tab.sourceSessionId ?? null },
                        options,
                      )
                    }
                  />
                )}
              </div>
            );
          })}
        </div>
      </aside>
    </>
  );
});
