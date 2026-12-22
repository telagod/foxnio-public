"use client";

import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { memo, useEffect, useLayoutEffect, useState, useCallback, useRef, useMemo, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { ExitedRpcSession, ManagedProject, ProjectLaunchConfig, SessionInfo } from "@/lib/types";
import { useI18n } from "@/lib/i18n";
import { formatApiError } from "@/lib/i18n/api-error";
import { DirectoryPicker } from "./DirectoryPicker";
import { WorkspaceRenameDialog } from "./WorkspaceRenameDialog";
import { HostResourcesBar } from "./HostResources";
import { Tooltip } from "./ui/primitives";
import { toast } from "./ui/toast";
import { workspaceKeyOf } from "@/lib/workspace-memory";
import { LOCAL_HOST_ID, foldedHostProjectKey, groupProjectsByHost, groupSessionsByProject, hostProjectKey, projectIdentity, projectTargetId, nextPinOrder, orderProjects, projectActivityCounts, remoteHostId, type ProjectSortMode } from "@/lib/project-ordering";
import { isLinkUp } from "@/lib/hosts/host";
import { useHostRows } from "@/hooks/useHostRows";
import { HOST_STATUS_COLOR, hostName, hostStatusText } from "./host-status";
import { partitionPinnedSessions, pinBeforeForDrop, restoreSessionPin, withSessionPinned, withSessionPinPlaced } from "@/lib/session-pins";
import { comparableProjectPath } from "@/lib/comparable-path";
import type { WorktreeCleanup } from "@/lib/workspace-types";
import { initialSessionMatches } from "@/lib/initial-navigation";
import type { SearchMatchTarget } from "./SessionSearchMatches";
import { Archive, ArrowLeft, ArrowRight, Check, ChevronRight, FileUp, FolderPlus, ListFilter, PanelLeftClose, RefreshCw, RotateCcw, Settings2, X } from "lucide-react";
import { publishSessionsChanged } from "@/lib/session-change-bus";
import { acquireLiveSessionsOwner, publishLiveSessionsSnapshot } from "@/lib/live-sessions-store";
import { openEventStream } from "@/lib/event-stream";
import {
  loadRecentRuns,
  recordCompletedRun,
  removeActiveFromCompleted,
  saveRecentRuns,
  seedRecentRuns,
  type RecentRunEntry,
} from "@/lib/recent-runs";
import { useRecentRunsLimit } from "@/hooks/useRecentRunsLimit";
import {
  EMPTY_PROJECT_SET,
  INITIAL_RESTORE_MAX_ATTEMPTS,
  INITIAL_RESTORE_RETRY_MS,
  UNREAD_SESSIONS_STORAGE_KEY,
  buildSessionTree,
  formatRelativeTime,
  livePlace,
  loadExpandedProjects,
  loadPinnedSessionsCollapsed,
  loadProjectSortMode,
  loadUnreadSessionIds,
  normalizeProjectKey,
  pickInitialLocalProject,
  projectLabel,
  saveExpandedProjects,
  savePinnedSessionsCollapsed,
  saveProjectSortMode,
  saveUnreadSessionIds,
  type LivePlace,
  type WorktreeContext,
  type WorktreeEntry,
  type WorktreeState,
  hostsCameOnline,
} from "./SessionSidebar-helpers";
import { OmpWebTitle, SIDEBAR_BUTTON_TRANSITION, SidebarIconButton, SidebarPortalMenu } from "./SessionSidebar-chrome";
import { HostGroup, isSessionDrag, PinnedSessionsGroup, ProjectRow, SessionItem, SubagentRowsContext, type HostNodeLabel, type SubagentRowsProps } from "./SessionSidebar-rows";
import { SessionSidebarRail, type SessionSidebarRailFoxConfig } from "./SessionSidebar-rail";
import type { ArchivedSessionInfo } from "@/lib/types";
import {
  SIDEBAR_DEFAULT_VISIBLE_SESSIONS,
  buildProjectHierarchy,
  computeMonotonicWatermark,
  loadSidebarArchiveFilter,
  loadSidebarGroupMode,
  loadSidebarManualOrder,
  loadSidebarSessionOrder,
  reconcileManualOrder,
  saveSidebarArchiveFilter,
  saveSidebarGroupMode,
  saveSidebarManualOrder,
  saveSidebarSessionOrder,
  type ProjectHierarchyNode,
  type SidebarArchiveFilter,
  type SidebarGroupMode,
  type SidebarSessionOrder,
} from "@/lib/sidebar-model";

/** Deadline for one /api/sessions fetch. A wedged-but-listening server never
 * answers; without this the initial spinner would pend forever. */
const SESSIONS_FETCH_TIMEOUT_MS = 15_000;
/** Stable empty list: sort modes that ignore sessions keep their memo inputs fixed. */
const NO_SESSIONS: SessionInfo[] = [];

declare global {
  interface Window {
    piDesktop?: {
      selectDirectory: () => Promise<string | null>;
    };
  }
}

interface Props extends SubagentRowsProps {
  selectedSessionId: string | null;
  /** The active session can exist in memory before its JSONL file is flushed. */
  optimisticSession?: SessionInfo | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean) => void;
  onNewSession?: (sessionId: string, cwd: string | null, hostId?: string, project?: ManagedProject) => void;
  initialSessionId?: string | null;
  initialSessionHostId?: string;
  skipInitialProjectSelection?: boolean;
  onInitialRestoreDone?: () => void;
  refreshKey?: number;
  onSessionDeleted?: (sessionId: string) => void;
  selectedCwd?: string | null;
  /** Host `selectedCwd` lives on (this machine when absent). */
  selectedHostId?: string | null;
  selectedLogicalProjectKey?: string | null;
  onCwdChange?: (cwd: string | null, projectRoot: string | null, hostId: string, project?: ManagedProject) => void;
  onWorkspaceOptionsChange?: (projects: ManagedProject[], selectedProject: string | null, cwd: string | null, hostId: string, ready?: boolean) => void;
  /** The active Git workspace's worktrees and actions (null when the active
   *  workspace is not a Git top-level repo); rendered by the file panel. */
  onWorktreeContextChange?: (ctx: WorktreeContext | null) => void;
  addProjectOpen: boolean;
  /** Host the open add-workspace picker is for (this machine when absent). */
  addProjectHostId?: string;
  setAddProjectOpen: (open: boolean, hostId?: string) => void;
  /** Shows the provider usage bar above Settings; toggle lives in Settings. */
  usageVisible?: boolean;
  /** Opens the app settings (pinned sidebar footer row). */
  onOpenSettings?: () => void;
  /** True when an omp/ompweb update is available — shows a badge on the gear. */
  updateAvailable?: boolean;
  /** Opens the archived sessions browser (standalone header / legacy). */
  onOpenArchive?: () => void;
  /** Opens archived sessions from toast actions (unified search/archive palette). */
  onViewArchived?: () => void;
  /** In-app back/forward over visited chat views (sidebar header buttons). */
  navigation?: {
    canBack: boolean;
    canForward: boolean;
    onBack: () => void;
    onForward: () => void;
    /** Platform shortcut label for the tooltip, e.g. "⌘[" / "Alt+←". */
    backShortcut: string;
    forwardShortcut: string;
  };
  /** True when settings full-page view is currently open. */
  settingsOpen?: boolean;
  /** Mobile full-screen drawer only: shows a top-left close control. */
  onClose?: () => void;
  /** The trimmed search query ("" while no search runs): the chat highlights its hits. */
  onSearchQueryChange?: (query: string) => void;
  /** A hit picked from a session's match list; the session is opened too. */
  onOpenSearchMatch?: (target: SearchMatchTarget) => void;
  /** Desktop: whether the sidebar is collapsed to the 56px compact rail. */
  collapsed?: boolean;
  /** Desktop: resolved track width in CSS pixels. */
  columnWidth?: number;
  /** Desktop: toggle sidebar collapsed state. */
  onToggleSidebar?: () => void;
  /** Monotonically bumped when rail Quick Search triggers expand + search focus. */
  pendingSearchFocus?: number;
  /** Desktop rail helper: expand sidebar and open inline search cleanly. */
  onExpandAndSearch?: () => void;
  /** Active unsent blank session's workspace key for showing a temporary sidebar entry. */
  activeBlankProjectKey?: string | null;
  onFocusBlankSession?: () => void;
  /** Phase 5A: Primary FOX presence slot (rendered inside sidebar.top-extension). */
  foxPresence?: ReactNode;
  /** Phase 5A: Living Fox Dot rail button + HoverCard snapshot. */
  foxRail?: SessionSidebarRailFoxConfig;
  /** Specialized Primary FOX console rendered instead of the directory list while viewing Primary FOX. */
  foxModeActive?: boolean;
  foxSidebar?: ReactNode;
  /** Desktop unified topbar: chrome utilities move to top/bottom edges so sidebar stays clean. */
  unifiedTopBar?: boolean;
  /** Called after a local workspace directory is renamed on disk so AppShell can update active session/tab paths. */
  onProjectRenamed?: (oldPath: string, newPath: string, project: ManagedProject) => void;
}






/** The host a project or session belongs to: this machine unless it says otherwise. */
const hostOf = (item: { hostId?: string }): string => item.hostId ?? LOCAL_HOST_ID;
const projectRequestTarget = (project: ManagedProject) => project.poolId && project.projectId
  ? { poolId: project.poolId, projectId: project.projectId }
  : { cwd: project.path, hostId: remoteHostId(project.hostId) };
const THIS_MACHINE = { id: LOCAL_HOST_ID, label: "" };
const COLLAPSED_HOSTS_STORAGE_KEY = "omp-web:collapsed-hosts";

function loadCollapsedHosts(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_HOSTS_STORAGE_KEY) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export const SessionSidebar = memo(function SessionSidebar({ selectedSessionId, subagent, onSelectSubagent, optimisticSession, onSelectSession, onNewSession, initialSessionId, initialSessionHostId, skipInitialProjectSelection, onInitialRestoreDone, refreshKey, onSessionDeleted, selectedCwd: selectedCwdProp, selectedHostId: selectedHostIdProp, selectedLogicalProjectKey, onCwdChange, onWorkspaceOptionsChange, onWorktreeContextChange, addProjectOpen, addProjectHostId = LOCAL_HOST_ID, setAddProjectOpen, onOpenSettings, onOpenArchive, onViewArchived, navigation, updateAvailable, settingsOpen = false, onClose, collapsed = false, columnWidth, onToggleSidebar, activeBlankProjectKey = null, onFocusBlankSession, foxPresence, foxRail, foxModeActive = false, foxSidebar, unifiedTopBar = false, onProjectRenamed }: Props) {


  const subagentRows = useMemo(() => ({ subagent, onSelectSubagent }), [subagent, onSelectSubagent]);
  const viewedSessionId = subagent ? null : selectedSessionId;
  const { t, locale } = useI18n();
  const [allSessions, setAllSessions] = useState<SessionInfo[]>([]);
  // Pinned session ids in sidebar order (server-side, shared by every device).
  // The ref mirrors every write so the optimistic toggle can read the current
  // list outside a state updater; write only through commitPinnedSessionIds.
  const [pinnedSessionIds, setPinnedSessionIds] = useState<readonly string[]>([]);
  const pinnedSessionIdsRef = useRef<readonly string[]>([]);
  const commitPinnedSessionIds = useCallback((next: readonly string[]) => {
    pinnedSessionIdsRef.current = next;
    setPinnedSessionIds(next);
  }, []);
  const [loading, setLoading] = useState(true);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [localSyncPending, setLocalSyncPending] = useState(false);
  const [localSyncEpoch, setLocalSyncEpoch] = useState(0);
  const [provisioningDefaultWorkspace, setProvisioningDefaultWorkspace] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const pendingLocalSyncRef = useRef<{ sessions: boolean; projects: boolean } | null>(null);
  const defaultWorkspaceProvisionedRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(null);
  // Host of selectedCwd: the same path can be a workspace on several hosts.
  const [selectedHostId, setSelectedHostId] = useState<string>(LOCAL_HOST_ID);
  const [selectedPoolKey, setSelectedPoolKey] = useState<string | null>(null);
  const { hosts, pools, poolsLoaded, poolsFailed } = useHostRows();
  const hostList = useMemo(() => {
    // Physical groups keep existing owner-bound work visible; only creation controls filter members.
    return [...(hosts ?? [THIS_MACHINE]), ...pools.map((pool) => ({ id: `pool:${pool.id}`, label: pool.label }))];
  }, [hosts, pools]);
  const selectedWorkspaceRef = useRef("");
  selectedWorkspaceRef.current = hostProjectKey(selectedHostId, selectedCwd ?? "");
  const selectedFoldedRef = useRef("");
  selectedFoldedRef.current = foldedHostProjectKey(selectedHostId, selectedCwd ?? "");
  // Host group headers only exist once a remote host is linked.
  const showHostGroups = hostList.some((host) => host.id !== LOCAL_HOST_ID);
  // The server renders no groups; collapse state is read after mount.
  const [collapsedHosts, setCollapsedHosts] = useState<Set<string>>(() => new Set());
  useEffect(() => setCollapsedHosts(loadCollapsedHosts()), []);
  const toggleHostCollapsed = useCallback((hostId: string) => {
    setCollapsedHosts((prev) => {
      const next = new Set(prev);
      if (!next.delete(hostId)) next.add(hostId);
      try {
        window.localStorage.setItem(COLLAPSED_HOSTS_STORAGE_KEY, JSON.stringify([...next]));
      } catch {
        // Collapse state is a convenience; ignore storage errors.
      }
      return next;
    });
  }, []);
  // Why a host's sessions cannot be opened or started right now (null when they can).
  const hostUnavailableReason = useCallback((hostId: string): string | null => {
    const row = hosts?.find((host) => host.id === hostId);
    if (!row || isLinkUp(row.status)) return null;
    return t("hosts.unavailableReason", { host: hostName(t, row), status: hostStatusText(t, row) });
  }, [hosts, t]);
  // Managed + session-discovered projects (server-merged, hidden excluded).
  const [projects, setProjects] = useState<ManagedProject[]>([]);
  const selectedPoolProject = projects.find((project) => project.poolId && projectIdentity(project) === selectedPoolKey);
  const [dragState, setDragState] = useState<{
    sourceKey: string;
    groupKey: string;
    targetKey: string | null;
    position: "before" | "after" | null;
  } | null>(null);
  const [optimisticGroupOrder, setOptimisticGroupOrder] = useState<Record<string, string[]>>({});
  const suppressDragClickRef = useRef(false);
  const suppressDragClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    dragCleanupRef.current?.();
    if (suppressDragClickTimerRef.current) clearTimeout(suppressDragClickTimerRef.current);
  }, []);
  // A session row is being dragged: an empty Pinned group shows as a drop zone.
  // Set a tick after dragstart (DOM changes inside dragstart can abort the
  // drag in Chrome); the ref lets a drag that ended first cancel it.
  const [sessionDragActive, setSessionDragActive] = useState(false);
  const sessionDragRef = useRef(false);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  // Add-project picker state.
  const [addProjectBusy, setAddProjectBusy] = useState(false);
  const [addProjectError, setAddProjectError] = useState<string | null>(null);
  // Per-project expansion, persisted to localStorage (null = nothing stored).
  const [expandedProjects, setExpandedProjects] = useState<Set<string> | null>(() => loadExpandedProjects());
  // Project currently being removed (hide) — serializes remove requests.
  const [removeProjectKey, setRemoveProjectKey] = useState<string | null>(null);
  const [renameProject, setRenameProject] = useState<ManagedProject | null>(null);
  // Worktree/branch/Git state is scoped per repository. It is cached in a
  // map keyed by the normalized repository root so switching workspaces never
  // leaks one project's branch/worktree data into another's UI (each project
  // keeps its own loaded Git state; a late async response for a previous repo
  // only updates that repo's entry, never the active one).
  const [worktreeStateByProject, setWorktreeStateByProject] = useState<Record<string, WorktreeState>>({});
  const [sessionRefreshDone, setSessionRefreshDone] = useState(false);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const [runningSessionPlaces, setRunningSessionPlaces] = useState<Record<string, LivePlace>>({});
  const [exitedSessions, setExitedSessions] = useState<Map<string, ExitedRpcSession>>(() => new Map());
  const awaitingInputIds = useMemo(() => new Set(Object.keys(runningSessionPlaces).filter((id) => runningSessionPlaces[id].awaitingInput)), [runningSessionPlaces]);
  const knownRunningPlacesRef = useRef<Map<string, LivePlace>>(new Map());
  const { limit: recentRunsLimit } = useRecentRunsLimit();
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(() => loadUnreadSessionIds());
  const [recentCompletedRuns, setRecentCompletedRuns] = useState<RecentRunEntry[]>(() => loadRecentRuns());
  const effectiveRecentCompletedSet = useMemo(() => {
    const timestampMap = new Map<string, number>();

    // 1. Live and persisted recent completed runs
    for (const r of recentCompletedRuns) {
      if (!runningSessionIds.has(r.sessionId)) {
        timestampMap.set(r.sessionId, r.completedAt);
      }
    }

    // 2. On-disk active sessions (fallback & recency backfill)
    for (const s of allSessions) {
      if (runningSessionIds.has(s.id)) continue;
      const isValid = (s.firstMessage && s.firstMessage !== "(no messages)") || s.messageCount > 0 || Boolean(s.name);
      if (!isValid) continue;
      const ts = new Date(s.modified).getTime();
      const existing = timestampMap.get(s.id);
      if (existing === undefined || ts > existing) {
        timestampMap.set(s.id, ts);
      }
    }

    // Sort by latest timestamp descending, pick top dynamic limit
    const sorted = [...timestampMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, recentRunsLimit);

    return new Set(sorted.map(([id]) => id));
  }, [recentCompletedRuns, allSessions, runningSessionIds, recentRunsLimit]);
  const previousRunningSessionIdsRef = useRef<Set<string>>(new Set());
  // Relative session times must age while the sidebar stays open; one shared
  // minute clock avoids a timer per session row.
  const [relativeTimeNow, setRelativeTimeNow] = useState(() => Date.now());
  // Client-side workspace/session filtering (Workspaces header controls).
  const [runningOnly, setRunningOnly] = useState(false);
  const [sidebarSurfaceMode, setSidebarSurfaceMode] = useState<"fox" | "workspaces">(() => (
    foxModeActive ? "fox" : "workspaces"
  ));
  useEffect(() => {
    setSidebarSurfaceMode(foxModeActive ? "fox" : "workspaces");
  }, [foxModeActive]);
  const showFoxSidebarSurface = Boolean(foxModeActive && foxSidebar && sidebarSurfaceMode === "fox");
  // Workspace sort (per browser). Pins apply only while a sort is active.
  // The sidebar is server-rendered: start at "updated" and read storage after mount.
  const [projectSortMode, setProjectSortMode] = useState<ProjectSortMode>("updated");
  useEffect(() => setProjectSortMode(loadProjectSortMode()), []);
  const [pinnedCollapsed, setPinnedCollapsed] = useState(false);
  useEffect(() => setPinnedCollapsed(loadPinnedSessionsCollapsed()), []);

  // DSH Phase 1C state: 150ms no-reflow collapse choreography & 2s quiet scrollbar
  const [collapseSettled, setCollapseSettled] = useState(collapsed);
  useEffect(() => {
    if (!collapsed) {
      setCollapseSettled(false);
      return;
    }
    const timer = window.setTimeout(() => setCollapseSettled(true), 150);
    return () => window.clearTimeout(timer);
  }, [collapsed]);
  const wide = !collapsed || !collapseSettled;
  const lastWideWidthRef = useRef(columnWidth && columnWidth > 56 ? columnWidth : 216);
  if (!collapsed && columnWidth && columnWidth > 56) lastWideWidthRef.current = columnWidth;
  const everWideRef = useRef(!collapsed);
  if (!collapsed) everWideRef.current = true;

  const columnRef = useRef<HTMLDivElement>(null);
  const [pointerInside, setPointerInside] = useState(false);
  const scrollbarLingerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armScrollbarLinger = useCallback(() => {
    if (scrollbarLingerRef.current !== null) return;
    scrollbarLingerRef.current = setTimeout(() => {
      scrollbarLingerRef.current = null;
      setPointerInside(false);
    }, 2000);
  }, []);
  const cancelScrollbarLinger = useCallback(() => {
    if (scrollbarLingerRef.current !== null) {
      clearTimeout(scrollbarLingerRef.current);
      scrollbarLingerRef.current = null;
    }
  }, []);
  useEffect(() => {
    if (!pointerInside) return;
    const onMove = (event: PointerEvent) => {
      const rect = columnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const inside = event.clientX >= rect.left && event.clientX < rect.right
        && event.clientY >= rect.top && event.clientY < rect.bottom;
      if (inside) cancelScrollbarLinger();
      else armScrollbarLinger();
    };
    document.addEventListener("pointermove", onMove);
    return () => {
      document.removeEventListener("pointermove", onMove);
      cancelScrollbarLinger();
    };
  }, [pointerInside, armScrollbarLinger, cancelScrollbarLinger]);

  // View options (grouping mode, session order, archive filter) + monotonic watermarks
  const [groupMode, setGroupMode] = useState<SidebarGroupMode>(() => loadSidebarGroupMode());
  const [archiveFilter, setArchiveFilter] = useState<SidebarArchiveFilter>(() => loadSidebarArchiveFilter());
  const [sessionOrder, setSessionOrder] = useState<SidebarSessionOrder>(() => loadSidebarSessionOrder());
  const [manualOrderByAccount, setManualOrderByAccount] = useState<Record<string, string[]>>(() => loadSidebarManualOrder());
  const [flatDragState, setFlatDragState] = useState<{
    sourceId: string;
    overId: string | null;
    half: "before" | "after" | null;
  } | null>(null);
  const [projectWatermarks, setProjectWatermarks] = useState<Record<string, number>>({});
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuButtonRef = useRef<HTMLButtonElement>(null);
  const closeViewMenu = useCallback(() => setViewMenuOpen(false), []);

  const chooseGroupMode = useCallback((mode: SidebarGroupMode) => {
    setGroupMode(mode);
    saveSidebarGroupMode(mode);
  }, []);
  const chooseArchiveFilter = useCallback((filter: SidebarArchiveFilter) => {
    setArchiveFilter(filter);
    saveSidebarArchiveFilter(filter);
  }, []);
  const chooseSessionOrder = useCallback((order: SidebarSessionOrder) => {
    setSessionOrder(order);
    saveSidebarSessionOrder(order);
  }, []);

  const [archivedEntries, setArchivedEntries] = useState<ArchivedSessionInfo[]>([]);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const [restoringArchiveKey, setRestoringArchiveKey] = useState<string | null>(null);
  const loadArchivedSessions = useCallback(async () => {
    setArchivedLoading(true);
    try {
      const res = await fetch("/api/sessions/archive", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json() as { archives?: ArchivedSessionInfo[] };
      setArchivedEntries(Array.isArray(data.archives) ? data.archives : []);
    } catch {
      // ignore network fetch failure for auxiliary archive view
    } finally {
      setArchivedLoading(false);
    }
  }, []);

  useEffect(() => {
    if (archiveFilter !== "hide") {
      void loadArchivedSessions();
    }
  }, [archiveFilter, refreshKey, loadArchivedSessions]);

  const expandProjectMore = useCallback((key: string, currentCount: number) => {
    setProjectWatermarks((prev) => ({
      ...prev,
      [key]: Math.max(prev[key] ?? SIDEBAR_DEFAULT_VISIBLE_SESSIONS, currentCount) + 10,
    }));
  }, []);

  const resetProjectWatermark = useCallback((key: string) => {
    setProjectWatermarks((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);
  const pinsActive = projectSortMode !== "none";

  // Once the SSE stream has delivered a frame it is the source of truth for
  // running state; late /api/sessions responses must not overwrite it.
  const sseAuthoritativeRef = useRef(false);
  const sessionRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sessionsEtagRef = useRef<string | null>(null);
  const sessionsAbortRef = useRef<AbortController | null>(null);
  // Set once the first /api/sessions fetch settles (success OR failure) so the
  // initial-restore effect can stop waiting on a load that never yields rows.
  const initialLoadedRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const loadSessions = useCallback(async function loadSessions(showLoading = false, background = false): Promise<void> {
    // Repeated activity can otherwise cancel every download before its body arrives.
    // Explicit refreshes and mutations still supersede an in-flight read.
    if (background && sessionsAbortRef.current) {
      refreshQueuedRef.current = true;
      return;
    }
    refreshQueuedRef.current = false;
    sessionsAbortRef.current?.abort();
    const controller = new AbortController();
    sessionsAbortRef.current = controller;
    // A wedged-but-listening server (the long-idle failure mode) accepts the
    // TCP connection and never answers: without a deadline the fetch pends
    // forever and the sidebar shows its initial spinner indefinitely. Abort
    // with a TimeoutError so the catch surfaces an error and the
    // visibility/online recovery below can retry later.
    const timeout = setTimeout(() => controller.abort(new DOMException("Session list request timed out", "TimeoutError")), SESSIONS_FETCH_TIMEOUT_MS);
    try {
      if (showLoading) setLoading(true);
      const headers: Record<string, string> = {};
      if (sessionsEtagRef.current) headers["If-None-Match"] = sessionsEtagRef.current;
      const res = await fetch("/api/sessions", { headers, signal: controller.signal });
      controller.signal.throwIfAborted();
      if (res.status === 304) {
        setError(null);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as { sessions: SessionInfo[]; runningSessionIds?: string[]; runningSessions?: Array<LivePlace & { id: string }>; pinnedSessionIds?: string[] };
      controller.signal.throwIfAborted();
      // A truncated body must not leave a validator for rows we never received.
      sessionsEtagRef.current = res.headers.get("ETag");
      setAllSessions(data.sessions);
      const pins = data.pinnedSessionIds ?? [];
      const currentPins = pinnedSessionIdsRef.current;
      if (currentPins.length !== pins.length || currentPins.some((id, index) => id !== pins[index])) commitPinnedSessionIds(pins);
      if (data.runningSessions) {
        for (const rs of data.runningSessions) {
          if (rs.id && rs.cwd) knownRunningPlacesRef.current.set(rs.id, rs);
        }
      }
      // Treat the fetched running set as an initial fallback only. Once SSE is
      // live it owns this state, so a slow fetch can't revive a stale snapshot.
      if (!sseAuthoritativeRef.current) {
        setRunningSessionIds(new Set(data.runningSessionIds ?? []));
        if (data.runningSessions) {
          const nextPlaces: Record<string, LivePlace> = {};
          for (const rs of data.runningSessions) {
            if (rs.id && rs.cwd) nextPlaces[rs.id] = rs;
          }
          setRunningSessionPlaces(nextPlaces);
        }
      }
      // A queued update may include a session that finished after this snapshot.
      if (!refreshQueuedRef.current) {
        const existingIds = new Set(data.sessions.map((s) => s.id));
        setUnreadSessionIds((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set([...prev].filter((id) => existingIds.has(id)));
          return next.size === prev.size ? prev : next;
        });
      }
      setError(null);
      if (!showLoading) {
        setSessionRefreshDone(true);
        if (sessionRefreshTimerRef.current) clearTimeout(sessionRefreshTimerRef.current);
        sessionRefreshTimerRef.current = setTimeout(() => setSessionRefreshDone(false), 2000);
      }
    } catch (e) {
      if (sessionsAbortRef.current !== controller || (e as Error)?.name === "AbortError") return;
      setError(t("sessionSidebar.loadFailed", { detail: e instanceof Error ? e.message : String(e) }));
    } finally {
      clearTimeout(timeout);
      if (sessionsAbortRef.current === controller) {
        sessionsAbortRef.current = null;
        initialLoadedRef.current = true;
        if (pendingLocalSyncRef.current) {
          pendingLocalSyncRef.current.sessions = false;
          if (!pendingLocalSyncRef.current.projects) {
            pendingLocalSyncRef.current = null;
            setLocalSyncPending(false);
            setLocalSyncEpoch((n) => n + 1);
          }
        }
        setSessionsLoaded(true);
        setLoading(false);
        if (refreshQueuedRef.current) void loadSessions(false, true);
      }
    }
  }, [t, commitPinnedSessionIds]);

  useEffect(() => () => {
    sessionsAbortRef.current?.abort();
    sessionsAbortRef.current = null;
  }, []);

  useEffect(() => () => {
    sessionsAbortRef.current?.abort();
    sessionsAbortRef.current = null;
  }, []);

  const initialLoadDone = useRef(false);
  useEffect(() => {
    const isFirst = !initialLoadDone.current;
    initialLoadDone.current = true;
    loadSessions(isFirst);
  }, [loadSessions, refreshKey]);

  const projectsLoadSeqRef = useRef(0);
  const loadProjects = useCallback(async () => {
    const seq = ++projectsLoadSeqRef.current;
    try {
      const res = await fetch("/api/projects");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as { projects?: ManagedProject[] };
      // A newer request superseded this one — drop the stale response.
      if (seq !== projectsLoadSeqRef.current) return;
      setProjects(data.projects ?? []);
      setProjectsError(null);
      projectsLoadedRef.current = true;
    } catch (e) {
      if (seq !== projectsLoadSeqRef.current) return;
      setProjectsError(t("projects.loadFailed", { detail: e instanceof Error ? e.message : String(e) }));
    } finally {
      if (seq === projectsLoadSeqRef.current) {
        if (pendingLocalSyncRef.current) {
          pendingLocalSyncRef.current.projects = false;
          if (!pendingLocalSyncRef.current.sessions) {
            pendingLocalSyncRef.current = null;
            setLocalSyncPending(false);
            setLocalSyncEpoch((n) => n + 1);
          }
        }
        setProjectsLoaded(true);
      }
    }
  }, [t]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects, refreshKey]);

  useEffect(() => {
    const interval = setInterval(() => setRelativeTimeNow(Date.now()), 60_000);
    return () => clearInterval(interval);
  }, []);

  // Persist expansion state; null means nothing was stored yet.
  useEffect(() => {
    if (expandedProjects === null) return;
    saveExpandedProjects(expandedProjects);
  }, [expandedProjects]);

  // Persist unread markers so they survive a browser refresh before the user
  // has actually opened the completed session.
  useEffect(() => {
    saveUnreadSessionIds(unreadSessionIds);
  }, [unreadSessionIds]);
  useEffect(() => {
    saveRecentRuns(recentCompletedRuns, undefined, recentRunsLimit);
  }, [recentCompletedRuns, recentRunsLimit]);

  useEffect(() => {
    if (allSessions.length === 0) return;
    setRecentCompletedRuns((prev) => {
      const seeded = seedRecentRuns(allSessions, recentRunsLimit);
      if (prev.length === 0) return seeded;
      const newestPrev = Math.max(...prev.map((p) => p.completedAt), 0);
      const newestSeeded = Math.max(...seeded.map((s) => s.completedAt), 0);
      if (newestSeeded > newestPrev) {
        return seeded;
      }
      return prev;
    });
  }, [allSessions, recentRunsLimit]);


  // Debounce refresh bursts (agent_start + session_info_update + file-appear signal can fire within 250ms)
  const pendingRefreshRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefresh = useCallback(() => {
    if (pendingRefreshRef.current) return;
    pendingRefreshRef.current = setTimeout(() => {
      pendingRefreshRef.current = null;
      void loadSessions(false, true);
    }, 300);
  }, [loadSessions]);
  useEffect(() => () => {
    if (sessionRefreshTimerRef.current) {
      clearTimeout(sessionRefreshTimerRef.current);
      sessionRefreshTimerRef.current = null;
    }
  }, []);

  // A host's sessions and workspaces only exist server-side once its link is
  // up, and nothing else tells the list so: refetch both when a host comes online.
  const prevHostsRef = useRef<typeof hosts>(null);
  useEffect(() => {
    if (!hosts) return;
    const prevHosts = prevHostsRef.current;
    const prevLocalUp = prevHosts?.some((host) => host.id === LOCAL_HOST_ID && isLinkUp(host.status)) ?? false;
    const nowLocalUp = hosts.some((host) => host.id === LOCAL_HOST_ID && isLinkUp(host.status));
    const localBecameOnline = Boolean(prevHosts) && !prevLocalUp && nowLocalUp;

    if (localBecameOnline) {
      pendingLocalSyncRef.current = { sessions: true, projects: true };
      setLocalSyncPending(true);
      void loadSessions(false);
      void loadProjects();
    } else if (hostsCameOnline(prevHosts, hosts)) {
      scheduleRefresh();
      void loadProjects();
    }
    prevHostsRef.current = hosts;
  }, [hosts, loadProjects, loadSessions, scheduleRefresh]);

  // A join or leave changes which projects the server lists and which project its sessions belong to (it tags them
  // with the bindings when they are fetched), not only their grouping. Frames repeat unchanged pools, and the first
  // load fetches on its own: refetch both only when the loaded content changes.
  const loadedPoolsRef = useRef<string | null>(null);
  useEffect(() => {
    if (!poolsLoaded) return;
    const loaded = JSON.stringify(pools);
    if (loadedPoolsRef.current !== null && loadedPoolsRef.current !== loaded) {
      void loadSessions(false);
      void loadProjects();
    }
    loadedPoolsRef.current = loaded;
  }, [pools, poolsLoaded, loadProjects, loadSessions]);

  useEffect(() => {
    // Live running status and session-list invalidations arrive on the shared
    // event stream; the sidebar never has to poll while an agent is working.
    const source = openEventStream({ kind: "running" });

    source.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data) as {
          type?: string;
          runningSessionIds?: string[];
          runningSessions?: Array<LivePlace & { id: string }>;
          exitedSessions?: ExitedRpcSession[];
          refreshSessionList?: boolean;
          sessionIds?: string[];
        };
        if (data.type === "running") {
          sseAuthoritativeRef.current = true;
          setRunningSessionIds(new Set(data.runningSessionIds ?? []));
          setExitedSessions(new Map((data.exitedSessions ?? []).map((session) => [session.id, session])));
          if (data.runningSessions) {
            const nextPlaces: Record<string, LivePlace> = {};
            for (const rs of data.runningSessions) {
              if (rs.id && rs.cwd) {
                knownRunningPlacesRef.current.set(rs.id, rs);
                nextPlaces[rs.id] = rs;
              }
            }
            setRunningSessionPlaces(nextPlaces);
          }
          if (data.refreshSessionList) scheduleRefresh();
        } else if (data.type === "sessions-changed") {
          if (data.refreshSessionList) scheduleRefresh();
          publishSessionsChanged(data.sessionIds ?? []);
        }
      } catch {
        // ignore malformed frames
      }
    };

    source.onerror = () => {
      // The stream reconnects on its own; until a fresh frame arrives, let the
      // polled /api/sessions fallback own running state again.
      sseAuthoritativeRef.current = false;
    };
    return () => {
      if (pendingRefreshRef.current) clearTimeout(pendingRefreshRef.current);
      source.close();
    };
  }, [loadSessions, scheduleRefresh]);
  // Long-idle recovery: while the tab is hidden the SSE connection can die
  // (laptop sleep, network change, tab freeze) and its EventSource reconnect
  // carries no list invalidation. Refresh whenever the user actually comes
  // back or the network returns, so the list is never left stale/empty.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadSessions(false, true);
    };
    const onOnline = () => void loadSessions(false, true);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, [loadSessions]);

  useEffect(() => acquireLiveSessionsOwner(), []);

  // The green check ("finished in the background, not opened yet") comes from
  // this running-to-idle comparison, per browser. Two known boundaries:
  // - A run that starts and finishes while every tab of this browser is closed
  //   is never seen leaving the running set, so it gets no check.
  // - When omp moves a running conversation to a new session id, the running
  //   channel lists only the new id, so (by reading the code) the old id can
  //   read as finished here and its preserved file get a check. Telling a move
  //   from a finish needs the channel to carry the move, which it does not.
  useEffect(() => {
    const previous = previousRunningSessionIdsRef.current;
    const allCompleted = [...previous].filter((id) => !runningSessionIds.has(id));
    const completedInBackground = allCompleted.filter((id) => id !== viewedSessionId);
    const newlyRunning = [...runningSessionIds].filter((id) => !previous.has(id));

    if (allCompleted.length > 0 || newlyRunning.length > 0) {
      setRecentCompletedRuns((prev) => {
        let updated = prev;
        if (newlyRunning.length > 0) {
          updated = removeActiveFromCompleted(updated, runningSessionIds);
        }
        for (const id of allCompleted) {
          updated = recordCompletedRun(updated, id, undefined, recentRunsLimit);
        }
        return updated;
      });
    }

    if (completedInBackground.length > 0 || newlyRunning.length > 0) {
      setUnreadSessionIds((prev) => {
        const next = new Set(prev);
        newlyRunning.forEach((id) => next.delete(id));
        completedInBackground.forEach((id) => next.add(id));
        return next;
      });
    }
    // A brand-new session's JSONL does not exist until the first assistant
    // turn makes progress — but its running badge must show immediately
    // via the optimistic row. Once any session completes (or a new session
    // appears on disk), reload so it replaces the optimistic placeholder
    // without waiting for another refresh trigger.
    if (completedInBackground.length > 0 || newlyRunning.length > 0) {
      void loadSessions(false, true);
    }

    previousRunningSessionIdsRef.current = runningSessionIds;
  }, [runningSessionIds, viewedSessionId, loadSessions, recentRunsLimit]);

  useEffect(() => {
    if (!viewedSessionId) return;
    setUnreadSessionIds((prev) => {
      if (!prev.has(viewedSessionId)) return prev;
      const next = new Set(prev);
      next.delete(viewedSessionId);
      return next;
    });
  }, [viewedSessionId]);
  // Keep this browser's other tabs in step: opening a finished session in one
  // tab clears its check everywhere. The session open in this tab counts as
  // seen, so it never adopts a check (dropping it is written back).
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== UNREAD_SESSIONS_STORAGE_KEY) return;
      const stored = loadUnreadSessionIds();
      // Write the drop back here: when this tab's set already equals the rest,
      // no state change would reach the persistence effect.
      if (viewedSessionId && stored.delete(viewedSessionId)) saveUnreadSessionIds(stored);
      setUnreadSessionIds((prev) => (prev.size === stored.size && [...stored].every((id) => prev.has(id)) ? prev : stored));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [viewedSessionId]);


  const restoredRef = useRef(false);
  /** Set once the first /api/projects fetch succeeds; guards the expansion
   *  prune against running on an empty (still-loading) project list. */
  const projectsLoadedRef = useRef(false);

  /** Resolve the project root for a cwd from the freshest data available.
   *  The worktree/branch cache is keyed per repository, so this lookup is
   *  scoped: a worktree belongs to the repository whose cached GitState lists
   *  it — never to a different repository's state. */
  const projectRootFor = useCallback((cwd: string | null, hostId: string = LOCAL_HOST_ID): string | null => {
    if (!cwd) return null;
    for (const state of Object.values(worktreeStateByProject)) {
      if (state.hostId === hostId && state.worktrees.some((w) => normalizeProjectKey(w.path) === normalizeProjectKey(cwd))) return state.projectRoot;
    }
    // Fall back to the project registry, then to session cwd→root matches, so
    // a session whose projectKey was normalized server-side still resolves to
    // the registry's case-preserved path — the caller gets a canonical value.
    const registered = projects.find((p) => !p.poolId && hostOf(p) === hostId && comparableProjectPath(p.path) === comparableProjectPath(cwd));
    if (registered) return registered.path;
    const foldedCwd = comparableProjectPath(cwd);
    const match = allSessions.find((s) => hostOf(s) === hostId && comparableProjectPath(s.cwd) === foldedCwd);
    return match?.projectRoot ?? cwd;
  }, [worktreeStateByProject, allSessions, projects]);

  // ---- Expansion (used by the sync/notify effects below, so declared first) --
  // Keys are stored in comparableProjectPath form so case-variant spellings of
  // the same Windows path map to one entry (the server lowercases projectKey
  // on win32, while project.path preserves registry casing).
  const expandProject = useCallback((path: string, hostId: string = LOCAL_HOST_ID) => {
    const key = foldedHostProjectKey(hostId, path);
    setExpandedProjects((prev) => {
      if (prev?.has(key)) return prev;
      const next = new Set(prev ?? []);
      next.add(key);
      return next;
    });
  }, []);

  const collapseProject = useCallback((path: string, hostId: string = LOCAL_HOST_ID) => {
    const key = foldedHostProjectKey(hostId, path);
    setExpandedProjects((prev) => {
      if (!prev?.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const toggleProjectExpanded = useCallback((project: ManagedProject) => {
    const key = foldedHostProjectKey(project.hostId, workspaceKeyOf(project));
    setExpandedProjects((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(key)) {
        next.delete(key);
        resetProjectWatermark(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, [resetProjectWatermark]);


  /** Activate a project (effective cwd = its root) and expand it, without
   *  opening a session. */
  const activateProject = useCallback((project: ManagedProject) => {
    provisionalSelectionRef.current = false;
    setSelectedPoolKey(project.poolId ? projectIdentity(project) : null);
    setSelectedCwd(project.poolId ? null : project.path);
    setSelectedHostId(projectTargetId(project));
    expandProject(workspaceKeyOf(project), projectTargetId(project));
  }, [expandProject]);

  // Notify parent only when the effective cwd actually changes (not when
  // projectRootFor identity changes due to session/worktree refreshes).
  const lastNotifiedCwdRef = useRef<string | null>(null);
  useEffect(() => {
    const notifyKey = selectedPoolKey ?? (selectedCwd === null ? null : hostProjectKey(selectedHostId, selectedCwd));
    if (lastNotifiedCwdRef.current === notifyKey) return;
    if (selectedPoolKey && !selectedPoolProject) return;
    lastNotifiedCwdRef.current = notifyKey;
    onCwdChange?.(selectedPoolProject ? null : selectedCwd, selectedPoolProject ? selectedPoolKey : projectRootFor(selectedCwd, selectedHostId), selectedHostId, selectedPoolProject);
  }, [selectedCwd, selectedHostId, selectedPoolKey, selectedPoolProject, onCwdChange, projectRootFor]);

  // Sync the worktree switcher to the selected session's cwd. Sessions of all
  // worktrees in a project share one list, so clicking a session from another
  // worktree should move the effective cwd there. Only fires when the prop
  // value changes, so a manual switcher change is not snapped back. Sessions
  // picked outside the sidebar (URL restore, command palette) also expand
  // their containing project.
  const lastSyncedCwdPropRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedLogicalProjectKey?.startsWith("pool:")) {
      if (lastSyncedCwdPropRef.current !== selectedLogicalProjectKey) {
        lastSyncedCwdPropRef.current = selectedLogicalProjectKey;
        setSelectedPoolKey(selectedLogicalProjectKey);
        if (selectedCwdProp) setSelectedCwd(selectedCwdProp);
        setSelectedHostId(selectedHostIdProp ?? LOCAL_HOST_ID);
        expandProject(selectedLogicalProjectKey);
      }
      return;
    }
    // A withdrawn command must not swallow the next one: without this reset,
    // re-commanding a cwd the sidebar already synced (A -> sidebar B -> A)
    // stays stuck on B.
    if (!selectedCwdProp) {
      lastSyncedCwdPropRef.current = null;
      return;
    }
    const hostId = selectedHostIdProp ?? LOCAL_HOST_ID;
    const syncKey = hostProjectKey(hostId, selectedCwdProp);
    if (syncKey !== lastSyncedCwdPropRef.current) {
      provisionalSelectionRef.current = false;
      lastSyncedCwdPropRef.current = syncKey;
      setSelectedCwd(selectedCwdProp);
      setSelectedPoolKey(null);
      setSelectedHostId(hostId);
      const project = projectRootFor(selectedCwdProp, hostId);
      if (project) expandProject(project, hostId);
    }
  }, [selectedCwdProp, selectedHostIdProp, selectedLogicalProjectKey, projectRootFor, expandProject]);

  // Load worktrees/branch data for the repository containing the current
  // effective cwd. Results are cached in worktreeStateByProject keyed by the
  // normalized repository root, so each workspace keeps its own Git context:
  //  • switching to another repo leaves this repo's cached state intact, and
  //  • a late response for the previously-selected repo writes only that
  //    repo's entry (never the active repo's, so it can't overwrite the UI).
  const [wtRefreshKey, setWtRefreshKey] = useState(0);
  const storeWorktreeState = useCallback((requestedCwd: string, hostId: string, d: { projectRoot?: string; isGit?: boolean; isTopLevel?: boolean; worktrees?: WorktreeEntry[]; error?: string; code?: string }) => {
    if (!d.projectRoot && !d.error) return;
    setWorktreeStateByProject((prev) => {
      const prior = Object.values(prev).find((state) => state.hostId === hostId && (
        normalizeProjectKey(state.forCwd) === normalizeProjectKey(requestedCwd)
        || state.worktrees.some((tree) => normalizeProjectKey(tree.path) === normalizeProjectKey(requestedCwd))));
      const projectRoot = d.projectRoot ?? prior?.projectRoot ?? requestedCwd;
      const entry: WorktreeState = {
        hostId, forCwd: requestedCwd, projectRoot,
        isGit: d.isGit ?? prior?.isGit ?? false,
        isTopLevel: d.isTopLevel ?? prior?.isTopLevel ?? false,
        worktrees: d.worktrees ?? prior?.worktrees ?? [],
        error: d.error ? formatApiError(d) : undefined,
      };
      return { ...prev, [hostProjectKey(hostId, normalizeProjectKey(projectRoot))]: entry };
    });
  }, []);
  useLayoutEffect(() => {
    if (!selectedCwd || selectedPoolKey || isEmbeddedCore()) return;
    let cancelled = false;
    const requestedCwd = selectedCwd;
    const requestedHost = selectedHostId;
    fetch(`/api/worktrees?${new URLSearchParams({ cwd: requestedCwd, hostId: requestedHost })}`)
      .then((r) => r.json())
      .then((d) => { if (!cancelled) storeWorktreeState(requestedCwd, requestedHost, d); })
      .catch((error: unknown) => { if (!cancelled) storeWorktreeState(requestedCwd, requestedHost, { error: error instanceof Error ? error.message : String(error) }); });
    return () => { cancelled = true; };
  }, [selectedCwd, selectedHostId, selectedPoolKey, wtRefreshKey, refreshKey, storeWorktreeState]);

  // Keep a just-created session and its project visible while omp is still
  // flushing the JSONL file. The server list remains authoritative once it
  // contains the same id.
  // IMPORTANT: derive synchronously — the previous projectRootFor(cwd) needs
  // the async /api/worktrees git lookup, so the optimistic row would park in
  // cwd-bucket then jump to repo bucket. Use registered-project match first.
  const optimisticProjectRoot = (() => {
    if (!optimisticSession) return null;
    if (optimisticSession.projectRoot) return optimisticSession.projectRoot;
    if (optimisticSession.projectKey && !optimisticSession.poolId) return optimisticSession.projectKey;
    const cw = optimisticSession.cwd ?? "";
    if (!cw) return null;
    const reg = projects.find((p) => hostOf(p) === hostOf(optimisticSession) && comparableProjectPath(p.path) === comparableProjectPath(cw));
    if (reg) return reg.path;
    return cw;
  })();
  // Stable placeholder timestamps: Date.now() inside the memo would churn every refresh and bust downstream memos.
  const placeholderTsRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (optimisticSession?.id && optimisticSession.cwd) {
      const { id, cwd, hostId, poolId, projectId, projectKey } = optimisticSession;
      const place = { cwd, hostId, poolId, projectId, projectKey };
      knownRunningPlacesRef.current.set(id, place);
      setRunningSessionPlaces((prev) => ({ ...prev, [id]: place }));
    }
  }, [optimisticSession]);
  const visibleSessions = useMemo(() => {
    let base = allSessions;
    if (optimisticSession && !base.some((session) => session.id === optimisticSession.id)) {
      const stableRoot = optimisticProjectRoot ?? optimisticSession.cwd;
      const stableKey = optimisticSession.poolId ? workspaceKeyOf(optimisticSession) : stableRoot ? comparableProjectPath(stableRoot) : undefined;
      base = [...base, { ...optimisticSession, projectRoot: stableRoot ?? optimisticSession.cwd, ...(stableKey ? { projectKey: stableKey } : {}) }];
    }
    // A running session's JSONL may not exist yet (first turn still
    // streaming). Keep it in the list so navigating away never hides it
    // until the file lands and the next refresh replaces the placeholder.
    const known = new Set(base.map((s) => s.id));
    const placeholders: SessionInfo[] = [];
    const visibleLiveIds = new Set(runningSessionIds);
    for (const id of exitedSessions.keys()) visibleLiveIds.add(id);
    for (const id of visibleLiveIds) {
      if (known.has(id)) continue;
      let ts = placeholderTsRef.current.get(id);
      if (!ts) {
        ts = new Date().toISOString();
        placeholderTsRef.current.set(id, ts);
      }
      const isOptimistic = optimisticSession?.id === id;
      const place = livePlace(id, optimisticSession, runningSessionPlaces, exitedSessions, knownRunningPlacesRef.current, { cwd: selectedCwd ?? "", hostId: selectedHostId });
      const hostId = remoteHostId(place.hostId);
      const resolvedRoot = isOptimistic
        ? (optimisticProjectRoot ?? optimisticSession.projectRoot ?? optimisticSession.cwd)
        : (projectRootFor(place.cwd, hostOf(place)) ?? place.cwd);
      const phRoot = resolvedRoot ?? "";
      const phKey = phRoot ? comparableProjectPath(phRoot) : undefined;
      placeholders.push({
        id,
        path: "",
        cwd: place.cwd,
        name: undefined,
        created: ts,
        modified: ts,
        messageCount: 1,
        firstMessage: "",
        projectRoot: phRoot,
        ...(place.poolId && place.projectId ? { poolId: place.poolId, projectId: place.projectId, projectKey: workspaceKeyOf(place) } : phKey ? { projectKey: phKey } : {}),
        ...(hostId ? { hostId } : {}),
      });
    }
    // Prune timestamps and known cwds for ids that are now materialized or no longer live.
    if (placeholderTsRef.current.size > placeholders.length) {
      for (const key of [...placeholderTsRef.current.keys()]) {
        if (!visibleLiveIds.has(key) || known.has(key)) placeholderTsRef.current.delete(key);
      }
    }
    if (knownRunningPlacesRef.current.size > visibleLiveIds.size + (optimisticSession ? 1 : 0)) {
      if (optimisticSession) visibleLiveIds.add(optimisticSession.id);
      for (const key of [...knownRunningPlacesRef.current.keys()]) {
        if (!visibleLiveIds.has(key) && known.has(key)) knownRunningPlacesRef.current.delete(key);
      }
    }
    return placeholders.length ? [...base, ...placeholders] : base;
  }, [allSessions, optimisticSession, optimisticProjectRoot, runningSessionIds, runningSessionPlaces, exitedSessions, projectRootFor, selectedCwd, selectedHostId]);

  // Share the live sessions & running/awaiting/unread state with SessionTabs
  // (and Phase 5 FOX v2) so secondary UI surfaces require zero polling timers.
  const exitedSessionsList = useMemo(() => [...exitedSessions.values()], [exitedSessions]);
  useEffect(() => {
    publishLiveSessionsSnapshot({
      sessions: visibleSessions,
      runningSessionIds,
      awaitingInputIds,
      unreadSessionIds,
      exitedSessions: exitedSessionsList,
      loaded: initialLoadedRef.current,
    });
  }, [visibleSessions, runningSessionIds, awaitingInputIds, unreadSessionIds, exitedSessionsList, loading]);
  const visibleProjects = useMemo(() => {
    let base = projects;
    const hasOpt = optimisticSession ? base.some((p) => projectIdentity(p) === hostProjectKey(optimisticSession.hostId, workspaceKeyOf(optimisticSession))) : false;
    if (optimisticProjectRoot && !hasOpt && !optimisticSession?.poolId) {
      base = [...base, { path: optimisticProjectRoot, ...(optimisticSession?.hostId ? { hostId: optimisticSession.hostId } : {}) }];
    }
    // Running placeholders may belong to a project not yet in the managed list
    // (new session's cwd wasn't registered as a project). Keep that workspace
    // visible so the placeholder row has a bucket to render in.
    const knownFolded = new Set(base.map((p) => foldedHostProjectKey(p.hostId, workspaceKeyOf(p))));
    const visibleLiveIds = new Set(runningSessionIds);
    for (const id of exitedSessions.keys()) visibleLiveIds.add(id);
    for (const id of visibleLiveIds) {
      if (allSessions.some((s) => s.id === id)) continue;
      const isOptimistic = optimisticSession?.id === id;
      const place = livePlace(id, optimisticSession, runningSessionPlaces, exitedSessions, knownRunningPlacesRef.current, { cwd: selectedCwd ?? "", hostId: selectedHostId });
      if (place.poolId) continue;
      const hostId = remoteHostId(place.hostId);
      const resolvedRoot = isOptimistic
        ? (optimisticProjectRoot ?? optimisticSession.projectRoot ?? optimisticSession.cwd)
        : (projectRootFor(place.cwd, hostOf(place)) ?? place.cwd);
      const phPath = resolvedRoot ?? "";
      // Only the running session's own cwd is known; it stays under its own host.
      if (phPath && !knownFolded.has(foldedHostProjectKey(hostId, phPath))) {
        base = [...base, { path: phPath, ...(hostId ? { hostId } : {}) }];
        knownFolded.add(foldedHostProjectKey(hostId, phPath));
      }
    }
    return base;
  }, [optimisticProjectRoot, projects, runningSessionIds, runningSessionPlaces, exitedSessions, allSessions, optimisticSession, projectRootFor, selectedCwd, selectedHostId]);

  // ---- Derived project list ---------------------------------------------------
  const selectedProject = useMemo(() => selectedPoolKey ?? projectRootFor(selectedCwd, selectedHostId), [selectedPoolKey, projectRootFor, selectedCwd, selectedHostId]);
  // While a fresh optimistic/placeholder is pending (JSONL not yet on disk),
  // freeze ordering so the new project row does not flicker optimistic ->
  // confirmed position. New projects are allowed to append at the end. A
  // user ordering action (sort mode, pin, manual order) ends the freeze, and
  // frozen rows still show the fresh project data.
  const hasPendingNewSession = Boolean(
    optimisticSession
    || [...runningSessionIds, ...exitedSessions.keys()].some((id) => !allSessions.some((session) => session.id === id)),
  );
  // Only "Last updated" reads sessions; other modes must not re-sort on every session refresh.
  const orderingSessions = projectSortMode === "updated" ? visibleSessions : NO_SESSIONS;
  const sortedProjectsBase = useMemo(
    () => orderProjects(visibleProjects, projectSortMode, orderingSessions, (project) => project.alias ?? project.name ?? projectLabel(project.path), runningSessionIds),
    [visibleProjects, projectSortMode, orderingSessions, runningSessionIds],
  );
  const orderingKey = useMemo(
    () => [projectSortMode, ...projects.map((p) => `${projectIdentity(p)}\t${p.sortOrder ?? ""}\t${p.pinOrder ?? ""}`)].join("\n"),
    [projectSortMode, projects],
  );
  const sortedProjectsRef = useRef<{ key: string; list: ManagedProject[] } | null>(null);
  const sortedProjects = useMemo(() => {
    const prev = sortedProjectsRef.current;
    if (hasPendingNewSession && prev && prev.key === orderingKey) {
      const fresh = new Map(sortedProjectsBase.map((p) => [projectIdentity(p), p]));
      const next = prev.list.map((p) => fresh.get(projectIdentity(p)) ?? p);
      const prevKeys = new Set(prev.list.map(projectIdentity));
      for (const p of sortedProjectsBase) if (!prevKeys.has(projectIdentity(p))) next.push(p);
      return next;
    }
    return sortedProjectsBase;
  }, [sortedProjectsBase, hasPendingNewSession, orderingKey]);
  // Snapshot only committed orders; render work React discards must not leak into the freeze.
  useEffect(() => {
    const prev = sortedProjectsRef.current;
    if (!hasPendingNewSession || !prev || prev.key !== orderingKey) {
      sortedProjectsRef.current = { key: orderingKey, list: sortedProjectsBase };
    }
  }, [hasPendingNewSession, orderingKey, sortedProjectsBase]);
  useEffect(() => {
    const ready = sessionsLoaded && projectsLoaded && !localSyncPending && !provisioningDefaultWorkspace && !pendingLocalSyncRef.current;
    onWorkspaceOptionsChange?.(sortedProjects, selectedProject, selectedCwd, selectedHostId, ready);
  }, [onWorkspaceOptionsChange, sortedProjects, selectedProject, selectedCwd, selectedHostId, sessionsLoaded, projectsLoaded, localSyncPending, localSyncEpoch, provisioningDefaultWorkspace]);
  const filtersActive = runningOnly || archiveFilter === "only";
  // At rest, pinned sessions leave their workspace for the Pinned group; while
  // filtering they stay in place so results read as one ranked list.
  const pinnedSessionSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds]);
  const parentSessionIds = useMemo(
    () => new Set(visibleSessions.flatMap((session) => (session.parentSessionId ? [session.parentSessionId] : []))),
    [visibleSessions],
  );
  const { pinned: pinnedSessions, rest: workspaceSessions } = useMemo(
    () => (filtersActive ? { pinned: NO_SESSIONS, rest: visibleSessions } : partitionPinnedSessions(visibleSessions, pinnedSessionIds)),
    [filtersActive, visibleSessions, pinnedSessionIds],
  );
  // The Pinned group sits above the host groups, so with a remote host linked
  // each pinned row names the host its session lives on (and dims while that
  // host cannot be used), like a cluster member's project row.
  const pinnedHostNodes = useMemo(() => {
    const nodes = new Map<string, HostNodeLabel>();
    if (!showHostGroups) return nodes;
    for (const session of pinnedSessions) {
      const host = hosts?.find((candidate) => candidate.id === hostOf(session));
      if (!host) continue;
      const unavailable = hostUnavailableReason(host.id);
      nodes.set(session.id, { label: hostName(t, host), statusText: unavailable ? hostStatusText(t, host) : null, unavailableReason: unavailable });
    }
    return nodes;
  }, [showHostGroups, pinnedSessions, hosts, hostUnavailableReason, t]);
  const sessionsByProject = useMemo(
    () => groupSessionsByProject(sortedProjects, workspaceSessions),
    [sortedProjects, workspaceSessions],
  );
  const projectActivity = useMemo(
    () => projectActivityCounts(workspaceSessions, runningSessionIds, unreadSessionIds, exitedSessions.keys()),
    [workspaceSessions, runningSessionIds, unreadSessionIds, exitedSessions],
  );

  const visibleProjectEntries = useMemo(() => {
    const entries: { project: ManagedProject; hostId?: string; sessions: SessionInfo[]; scores?: Map<string, number>; rank: number }[] = [];
    for (const project of sortedProjects) {
      let list = sessionsByProject.get(projectIdentity(project)) ?? [];
      if (runningOnly) list = list.filter((s) => runningSessionIds.has(s.id) || effectiveRecentCompletedSet.has(s.id));
      if (list.length === 0 && runningOnly) continue;
      entries.push({ project, hostId: projectTargetId(project), sessions: list, rank: 0 });
    }
    return entries;
  }, [sortedProjects, sessionsByProject, runningOnly, runningSessionIds, effectiveRecentCompletedSet]);

  const treesByProject = useMemo(() => {
    const m = new Map<string, ReturnType<typeof buildSessionTree>>();
    for (const { project, sessions, scores } of visibleProjectEntries) m.set(projectIdentity(project), buildSessionTree(sessions, scores));
    return m;
  }, [visibleProjectEntries]);

  const activeWatermarkIds = useMemo(() => {
    const ids = new Set<string>(runningSessionIds);
    for (const id of awaitingInputIds) ids.add(id);
    for (const id of unreadSessionIds) ids.add(id);
    return ids;
  }, [runningSessionIds, awaitingInputIds, unreadSessionIds]);

  const effectiveWatermarks = useMemo(() => {
    const result = new Map<string, number>();
    for (const { project } of visibleProjectEntries) {
      const pKey = foldedHostProjectKey(project.hostId, workspaceKeyOf(project));
      const tree = treesByProject.get(projectIdentity(project)) ?? [];
      const rootSessions = tree.map((node) => node.session);
      const next = computeMonotonicWatermark({
        sessions: rootSessions,
        previousWatermark: projectWatermarks[pKey] ?? 0,
        activeIds: activeWatermarkIds,
        selectedSessionId,
      });
      result.set(pKey, next);
    }
    return result;
  }, [visibleProjectEntries, treesByProject, projectWatermarks, activeWatermarkIds, selectedSessionId]);

  // Persist lifted watermarks monotonically so finishing tasks do not shrink expanded lists.
  useEffect(() => {
    setProjectWatermarks((prev) => {
      let changed = false;
      const next: Record<string, number> = { ...prev };
      for (const [pKey, limit] of effectiveWatermarks) {
        if (limit > (prev[pKey] ?? SIDEBAR_DEFAULT_VISIBLE_SESSIONS)) {
          next[pKey] = limit;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [effectiveWatermarks]);

  // Smart auto-expand on first paint before the user has persisted explicit folder choices:
  // expand the active workspace plus any workspace holding active/awaiting/unread work.
  const smartAutoExpandedRef = useRef(false);
  useEffect(() => {
    if (smartAutoExpandedRef.current || expandedProjects !== null || visibleProjectEntries.length === 0) return;
    smartAutoExpandedRef.current = true;
    const autoKeys = new Set<string>();
    let recentExpanded = 0;
    for (const { project, sessions } of visibleProjectEntries) {
      const pKey = foldedHostProjectKey(project.hostId, workspaceKeyOf(project));
      const containsSelected = selectedProject !== null
        && (project.poolId ? selectedProject === projectIdentity(project) : !selectedPoolKey && selectedHostId === hostOf(project) && comparableProjectPath(selectedProject) === comparableProjectPath(project.path));
      const containsActive = sessions.some((s) => activeWatermarkIds.has(s.id) || s.id === selectedSessionId);
      const isTopRecent = sessions.length > 0 && recentExpanded < 5;
      if (isTopRecent) recentExpanded += 1;
      if (containsSelected || containsActive || isTopRecent) autoKeys.add(pKey);
    }
    if (autoKeys.size > 0) setExpandedProjects(autoKeys);
  }, [expandedProjects, visibleProjectEntries, selectedProject, selectedPoolKey, selectedHostId, activeWatermarkIds, selectedSessionId]);

  const archivedByProjectKey = useMemo(() => {
    const map = new Map<string, ArchivedSessionInfo[]>();
    if (archiveFilter === "hide" || archivedEntries.length === 0) return map;
    for (const entry of archivedEntries) {
      const entryHost = entry.hostId ?? LOCAL_HOST_ID;
      const entryPath = comparableProjectPath(entry.cwd ?? "");
      const matched = visibleProjectEntries.find(({ project }) => (
        !project.poolId
        && hostOf(project) === entryHost
        && comparableProjectPath(project.path) === entryPath
      ));
      const bucketKey = matched
        ? foldedHostProjectKey(matched.project.hostId, workspaceKeyOf(matched.project))
        : foldedHostProjectKey(entryHost, entryPath);
      const list = map.get(bucketKey) ?? [];
      list.push(entry);
      map.set(bucketKey, list);
    }
    return map;
  }, [archiveFilter, archivedEntries, visibleProjectEntries]);

  const flatOrderedSessions = useMemo(() => {
    if (groupMode !== "flat") return [];
    const seen = new Set<string>();
    const all: SessionInfo[] = [];
    for (const { sessions } of visibleProjectEntries) {
      for (const session of sessions) {
        if (seen.has(session.id)) continue;
        seen.add(session.id);
        all.push(session);
      }
    }
    if (sessionOrder === "manual" && !filtersActive) {
      const byId = new Map(all.map((s) => [s.id, s]));
      const ids = reconcileManualOrder(all.map((s) => s.id), manualOrderByAccount["__flat__"]);
      return ids.map((id) => byId.get(id)).filter((s): s is SessionInfo => Boolean(s));
    }
    return [...all].sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime());
  }, [groupMode, visibleProjectEntries, sessionOrder, filtersActive, manualOrderByAccount]);

  const handleFlatSessionDrop = useCallback((sourceId: string, targetId: string, half: "before" | "after") => {
    if (sourceId === targetId) return;
    const currentIds = flatOrderedSessions.map((s) => s.id);
    const filtered = currentIds.filter((id) => id !== sourceId);
    const targetIdx = filtered.indexOf(targetId);
    if (targetIdx < 0) return;
    const insertIdx = half === "before" ? targetIdx : targetIdx + 1;
    filtered.splice(insertIdx, 0, sourceId);
    setManualOrderByAccount((prev) => {
      const next = { ...prev, __flat__: filtered };
      saveSidebarManualOrder(next);
      return next;
    });
  }, [flatOrderedSessions]);

  // Drop persisted expansion keys whose project no longer exists (removed or
  // vanished), so the storage stays bounded to real projects. Only runs after
  // the first project fetch — an empty list mid-load must never wipe storage.
  useEffect(() => {
    if (expandedProjects === null || !projectsLoadedRef.current) return;
    const known = new Set(sortedProjects.map((p) => foldedHostProjectKey(p.hostId, workspaceKeyOf(p))));
    const stale = [...expandedProjects].filter((path) => !known.has(path.startsWith("pool:") ? path : comparableProjectPath(path)));
    if (stale.length === 0) return;
    setExpandedProjects((prev) => {
      if (!prev) return prev;
      const next = new Set(prev);
      stale.forEach((path) => next.delete(path));
      return next;
    });
  }, [expandedProjects, sortedProjects]);

  // True while the auto-selected project was chosen before projects loaded
  // (ordering incomplete); cleared by any manual activation.
  const provisionalSelectionRef = useRef(false);

  // A just-started session's JSONL is not flushed until its first turn makes
  // progress, so a URL reopened in that window has no list entry yet. Retry
  // the list a few times before declaring the restore failed.
  const restoreRetryRef = useRef(0);
  const restoreRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (restoreRetryTimerRef.current) {
      clearTimeout(restoreRetryTimerRef.current);
      restoreRetryTimerRef.current = null;
    }
  }, []);

  // Auto-select cwd and restore session from URL on first load
  useEffect(() => {
    if (skipInitialProjectSelection) return;

    // If restoring a session, set cwd to match that session
    if (initialSessionId && !restoredRef.current) {
      // An empty list only blocks while the first load is still in flight —
      // a settled-but-empty or failed load means the target will never appear
      // (shared ?session= link, deleted session), so fall through to the
      // retry/exhaustion path below instead of returning forever.
      if (allSessions.length === 0 && !initialLoadedRef.current) return; // wait for sessions to load
      const target = allSessions.find((session) => initialSessionMatches(session, { sessionId: initialSessionId, hostId: initialSessionHostId }));
      if (target) {
        restoreRetryRef.current = 0;
        restoredRef.current = true;
        setSelectedCwd(target.cwd);
        setSelectedPoolKey(target.poolId ? workspaceKeyOf(target) : null);
        setSelectedHostId(hostOf(target));
        expandProject(workspaceKeyOf(target), hostOf(target));
        onSelectSession(target, true);
        return;
      }
      if (restoreRetryRef.current < INITIAL_RESTORE_MAX_ATTEMPTS) {
        restoreRetryRef.current += 1;
        if (restoreRetryTimerRef.current) {
          clearTimeout(restoreRetryTimerRef.current);
          restoreRetryTimerRef.current = null;
        }
        restoreRetryTimerRef.current = setTimeout(() => {
          restoreRetryTimerRef.current = null;
          void loadSessions(false);
        }, INITIAL_RESTORE_RETRY_MS);
        return;
      }
      restoreRetryRef.current = 0;
      restoredRef.current = true;
      // Session not found — notify parent so it can show the placeholder
      onInitialRestoreDone?.();
    }
    // No restore target: activate the top project (most recently added) so New
    // Session and Explorer have a context. When projects have not loaded yet
    // the ordering is provisional — re-pick once they arrive, unless the user
    // already activated a project by hand.
    if ((selectedCwd !== null || selectedPoolKey !== null) && !provisionalSelectionRef.current) return;
    // Only this machine's projects: a remote host may be offline.
    const top = pickInitialLocalProject(sortedProjects, allSessions);
    if (!top) return;
    setSelectedPoolKey(top.poolId ? projectIdentity(top) : null);
    setSelectedCwd(top.poolId ? null : top.path);
    setSelectedHostId(projectTargetId(top));
    expandProject(workspaceKeyOf(top), projectTargetId(top));
    provisionalSelectionRef.current = allSessions.length === 0;
  }, [allSessions, selectedCwd, selectedPoolKey, initialSessionId, initialSessionHostId, skipInitialProjectSelection, onSelectSession, onInitialRestoreDone, sortedProjects, expandProject, loadSessions]);

  // First-run default workspace: when no workspaces or OMP sessions exist on a linked
  // local host, auto-create and select a persistent ~/foxnio-workspace directory.
  useEffect(() => {
    if (skipInitialProjectSelection) return;
    if (localSyncPending || pendingLocalSyncRef.current) return;
    if (!sessionsLoaded || !projectsLoaded) return;
    if (error || projectsError) return;
    if (sortedProjects.length > 0 || allSessions.length > 0) return;
    if (selectedCwd !== null || selectedPoolKey !== null) return;
    if (!hosts || !hosts.some((host) => host.id === LOCAL_HOST_ID && isLinkUp(host.status))) return;
    if (defaultWorkspaceProvisionedRef.current) return;

    defaultWorkspaceProvisionedRef.current = true;
    setProvisioningDefaultWorkspace(true);
    void (async () => {
      try {
        const res = await fetch("/api/default-cwd?register=1", { method: "POST" });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({})) as { cwd?: string; project?: ManagedProject };
        if (!mountedRef.current || !data.cwd) return;
        if (data.project) {
          const createdProject = data.project;
          setProjects((prev) => (prev.length === 0 ? [createdProject] : prev));
        }
        setSelectedPoolKey(null);
        setSelectedCwd(data.cwd);
        setSelectedHostId(LOCAL_HOST_ID);
        expandProject(data.cwd, LOCAL_HOST_ID);
        void loadProjects();
      } catch {
        // Best-effort: fallback to manual workspace picker on failure.
      } finally {
        if (mountedRef.current) setProvisioningDefaultWorkspace(false);
      }
    })();
  }, [skipInitialProjectSelection, localSyncPending, localSyncEpoch, sessionsLoaded, projectsLoaded, error, projectsError, sortedProjects.length, allSessions.length, selectedCwd, selectedPoolKey, hosts, expandProject, loadProjects]);

  // Default expansion: when the user has never stored an expansion choice,
  // expand only the active project.
  const defaultExpandedRef = useRef(false);
  useEffect(() => {
    if (defaultExpandedRef.current) return;
    const project = selectedProject;
    if (!project) return;
    defaultExpandedRef.current = true;
    if (expandedProjects === null) expandProject(project, selectedHostId);
  }, [selectedProject, selectedHostId, expandedProjects, expandProject]);

  const commitAddProject = useCallback(async (candidate?: string, launchConfig?: ProjectLaunchConfig) => {
    const path = (candidate ?? "").trim();
    if (!path || addProjectBusy) return;

    setAddProjectBusy(true);
    setAddProjectError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(addProjectHostId.startsWith("pool:")
          ? { poolId: addProjectHostId.slice(5), origin: path, launchConfig }
          : { cwd: path, launchConfig, hostId: remoteHostId(addProjectHostId) }),
      });
      const data = await res.json().catch(() => ({})) as { project?: ManagedProject; error?: string; code?: string };
      if (!res.ok || data.error || !data.project) {
        setAddProjectError(formatApiError({ ...data, error: data.error ?? `HTTP ${res.status}` }));
        return;
      }
      await loadProjects();
      // Activate + expand the newly added project and close the picker.
      activateProject(data.project);
      setAddProjectOpen(false);
    } catch (e) {
      setAddProjectError(e instanceof Error ? e.message : String(e));
    } finally {
      setAddProjectBusy(false);
    }
  }, [addProjectBusy, addProjectHostId, loadProjects, activateProject, setAddProjectOpen]);

  const handleUpdateProjectPresentation = useCallback(async (project: ManagedProject, updates: { alias?: string | null; sortOrder?: number | null; pinOrder?: number | null; launchConfig?: ProjectLaunchConfig | null }) => {
    try {
      const response = await fetch("/api/projects", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...projectRequestTarget(project), ...updates }) });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
        throw new Error(body.error || body.code ? formatApiError(body) : t("projects.updateFailed"));
      }
      await loadProjects();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }, [loadProjects, t]);

  /** Projects of one sidebar group that Move up/down and drag can reorder: all
   *  of them in manual mode, only the pinned ones while a sort is active (the
   *  rest follow the sort). Order and pins are per group; the cluster is one
   *  group, pool projects and its members' own projects together. */
  const reorderableProjects = useCallback(
    (targetId: string) => sortedProjects.filter((project) => projectTargetId(project, pools) === targetId && (!pinsActive || project.pinOrder !== undefined)),
    [pinsActive, pools, sortedProjects],
  );

  // One ordering write (reorder or pin) at a time: each computes its payload
  // from the list on screen, which is stale until the previous write reloads it.
  const orderWriteBusyRef = useRef(false);

  /** Persist one group's whole order: one batched PATCH per store (the pool
   *  registry, or one host's registry), each project at its index in `next`. */
  const persistProjectOrder = useCallback(async (next: ManagedProject[]) => {
    if (orderWriteBusyRef.current) return;
    orderWriteBusyRef.current = true;
    // A cluster group spans the pool's registry and each member host's.
    const batches = new Map<string, { target: Record<string, string | undefined>; updates: Record<string, unknown>[] }>();
    next.forEach((project, index) => {
      // Only what moved: an unchanged store (an offline member's, say) gets no request it would have to answer.
      if ((pinsActive ? project.pinOrder : project.sortOrder) === index) return;
      const store = project.poolId ? `pool:${project.poolId}` : hostOf(project);
      const batch = batches.get(store) ?? { target: project.poolId ? { poolId: project.poolId } : { hostId: remoteHostId(project.hostId) }, updates: [] };
      batch.updates.push({
        ...(project.poolId ? { projectId: project.projectId } : { cwd: project.path }),
        ...(pinsActive ? { pinOrder: index } : { sortOrder: index }),
      });
      batches.set(store, batch);
    });
    // A move that must change an offline member's positions is refused before anything is written.
    const offline = [...batches.keys()].map((store) => (store.startsWith("pool:") ? null : hostUnavailableReason(store))).find((reason) => reason !== null);
    if (offline) {
      toast.error(offline);
      orderWriteBusyRef.current = false;
      return;
    }
    let failed = false;
    try {
      // shortcut: one request per store, not atomic across stores; a store that fails unexpectedly keeps its old indices until a later move reaches it.
      for (const { target, updates } of batches.values()) {
        // Within a store the server applies every entry in a single atomic
        // registry save, so per-project writes can't interleave and lose
        // updates. Discovered projects included here are registered server-side.
        // Every store is tried: one that cannot answer must not hold back the others.
        const response = await fetch("/api/projects", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...target, updates }),
        }).catch(() => null);
        if (!response?.ok) failed = true;
      }
      if (failed) toast.error(t("projects.reorderFailed"));
      await loadProjects();
    } finally {
      orderWriteBusyRef.current = false;
    }
  }, [hostUnavailableReason, loadProjects, pinsActive, t]);

  const handleToggleAdvisor = useCallback(async (project: ManagedProject) => {
    const nextAdvisor = !project.launchConfig?.advisor;
    const existing = project.launchConfig;
    const nextConfig: ProjectLaunchConfig | null = (existing?.profile || nextAdvisor || (existing?.extraArgs?.length ?? 0) > 0)
      ? {
        ...(existing?.profile ? { profile: existing.profile } : {}),
        ...(nextAdvisor ? { advisor: true } : {}),
        ...(existing?.extraArgs?.length ? { extraArgs: existing.extraArgs } : {}),
      }
      : null;
    try {
      await handleUpdateProjectPresentation(project, { launchConfig: nextConfig });
      const label = project.alias ?? project.name ?? projectLabel(project.path);
      toast.info(t(nextAdvisor ? "projects.advisorEnabledToast" : "projects.advisorDisabledToast", { name: label }));
    } catch {
      // handleUpdateProjectPresentation already reported the failure via toast.
    }
  }, [handleUpdateProjectPresentation, t]);

  const handleRenameProjectDirectory = useCallback(async (project: ManagedProject, newName: string) => {
    const response = await fetch("/api/projects/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: project.path, newName, hostId: remoteHostId(project.hostId) }),
    });
    const body = await response.json().catch(() => ({})) as { project?: ManagedProject; oldPath?: string; newPath?: string; error?: string; code?: string };
    if (!response.ok || body.error || !body.newPath || !body.project) {
      throw new Error(body.error || body.code ? formatApiError({ ...body, error: body.error ?? `HTTP ${response.status}` }) : t("projects.updateFailed"));
    }
    const oldPath = body.oldPath ?? project.path;
    const newPath = body.newPath;
    const oldExpandedKey = foldedHostProjectKey(project.hostId, oldPath);
    const newExpandedKey = foldedHostProjectKey(project.hostId, newPath);
    setExpandedProjects((prev) => {
      if (!prev || !prev.has(oldExpandedKey)) return prev;
      const next = new Set(prev);
      next.delete(oldExpandedKey);
      next.add(newExpandedKey);
      return next;
    });
    if (selectedCwd && comparableProjectPath(selectedCwd) === comparableProjectPath(oldPath)) {
      setSelectedCwd(newPath);
    }
    onProjectRenamed?.(oldPath, newPath, body.project);
    await Promise.all([loadProjects(), loadSessions(false)]);
    toast.info(t("projects.renameSuccess", { name: projectLabel(newPath) }));
  }, [loadProjects, loadSessions, onProjectRenamed, selectedCwd, t]);

  const handlePointerDragStart = useCallback((project: ManagedProject, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(".sidebar-project-actions, .sidebar-project-toggle, input, textarea, [role='menu']")) return;
    dragCleanupRef.current?.();

    const sourceKey = projectIdentity(project);
    const groupKey = projectTargetId(project, pools);
    const startX = event.clientX;
    const startY = event.clientY;
    let activated = false;
    let latestTarget: { targetKey: string | null; position: "before" | "after" | null } = { targetKey: null, position: null };

    const activateDrag = () => {
      if (activated) return;
      activated = true;
      document.body.style.cursor = "grabbing";
      document.body.style.userSelect = "none";
      setDragState({ sourceKey, groupKey, targetKey: null, position: null });
    };

    const holdTimer = setTimeout(activateDrag, 180);

    const updateDropTarget = (clientY: number) => {
      const elements = [...(columnRef.current?.querySelectorAll<HTMLElement>("[data-project-drag-key][data-project-reorderable='true']") ?? [])]
        .filter((el) => el.getAttribute("data-project-group") === groupKey);
      const rows = elements
        .map((el) => ({ key: el.getAttribute("data-project-drag-key") ?? "", rect: el.getBoundingClientRect() }))
        .filter((item) => item.key.length > 0);

      let nextTarget: { targetKey: string | null; position: "before" | "after" | null } = { targetKey: null, position: null };
      if (rows.length > 0) {
        let chosen = rows[0]!;
        let pos: "before" | "after" = "before";
        if (clientY < rows[0]!.rect.top) {
          chosen = rows[0]!;
          pos = "before";
        } else if (clientY > rows[rows.length - 1]!.rect.bottom) {
          chosen = rows[rows.length - 1]!;
          pos = "after";
        } else {
          const hit = rows.find((item) => clientY >= item.rect.top && clientY <= item.rect.bottom);
          if (hit) {
            chosen = hit;
          } else {
            let bestDist = Number.POSITIVE_INFINITY;
            for (const item of rows) {
              const dist = Math.abs(clientY - (item.rect.top + item.rect.height / 2));
              if (dist < bestDist) {
                bestDist = dist;
                chosen = item;
              }
            }
          }
          pos = clientY < chosen.rect.top + chosen.rect.height / 2 ? "before" : "after";
        }
        const keys = rows.map((item) => item.key);
        const fromIdx = keys.indexOf(sourceKey);
        const toIdx = keys.indexOf(chosen.key);
        const adjusted = fromIdx >= 0 && toIdx > fromIdx ? toIdx - 1 : toIdx;
        const insertAt = pos === "after" ? adjusted + 1 : adjusted;
        if (chosen.key !== sourceKey && (fromIdx < 0 || insertAt !== fromIdx)) {
          nextTarget = { targetKey: chosen.key, position: pos };
        }
      }

      if (nextTarget.targetKey !== latestTarget.targetKey || nextTarget.position !== latestTarget.position) {
        latestTarget = nextTarget;
        setDragState({ sourceKey, groupKey, targetKey: nextTarget.targetKey, position: nextTarget.position });
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!activated) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 6) {
          clearTimeout(holdTimer);
          activateDrag();
        } else {
          return;
        }
      }
      updateDropTarget(ev.clientY);
    };

    const cleanup = () => {
      clearTimeout(holdTimer);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      dragCleanupRef.current = null;
      setDragState(null);
    };

    const onPointerCancel = () => {
      cleanup();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        cleanup();
      }
    };

    const onPointerUp = () => {
      const wasActivated = activated;
      const dropTarget = latestTarget;
      cleanup();
      if (!wasActivated) return;

      suppressDragClickRef.current = true;
      if (suppressDragClickTimerRef.current) clearTimeout(suppressDragClickTimerRef.current);
      suppressDragClickTimerRef.current = setTimeout(() => {
        suppressDragClickRef.current = false;
      }, 0);

      if (!dropTarget.targetKey || !dropTarget.position) return;
      const next = [...reorderableProjects(groupKey)];
      const from = next.findIndex((candidate) => projectIdentity(candidate) === sourceKey);
      const toRaw = next.findIndex((candidate) => projectIdentity(candidate) === dropTarget.targetKey);
      if (from < 0 || toRaw < 0) return;
      const [moved] = next.splice(from, 1);
      if (!moved) return;
      const adjustedTarget = toRaw > from ? toRaw - 1 : toRaw;
      const insertAt = dropTarget.position === "after" ? adjustedTarget + 1 : adjustedTarget;
      if (insertAt === from) return;
      next.splice(insertAt, 0, moved);
      const orderedKeys = next.map(projectIdentity);
      setOptimisticGroupOrder((prev) => ({ ...prev, [groupKey]: orderedKeys }));
      void persistProjectOrder(next).finally(() => {
        setOptimisticGroupOrder((prev) => {
          const copy = { ...prev };
          delete copy[groupKey];
          return copy;
        });
      });
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown, true);
    dragCleanupRef.current = cleanup;
  }, [pools, reorderableProjects, persistProjectOrder]);

  /** Keyboard-accessible reorder: move one project up/down the list. */
  const handleMoveProject = useCallback(async (project: ManagedProject, delta: -1 | 1) => {
    const next = [...reorderableProjects(projectTargetId(project, pools))];
    const index = next.findIndex((candidate) => projectIdentity(candidate) === projectIdentity(project));
    const target = index + delta;
    if (index < 0 || target < 0 || target >= next.length) return;
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    await persistProjectOrder(next);
  }, [pools, reorderableProjects, persistProjectOrder]);

  /** Pin to the end of the pinned group, or unpin. */
  const handleTogglePin = useCallback(async (project: ManagedProject) => {
    if (orderWriteBusyRef.current) return;
    orderWriteBusyRef.current = true;
    const pinOrder = project.pinOrder !== undefined ? null : nextPinOrder(sortedProjects.filter((other) => projectTargetId(other, pools) === projectTargetId(project, pools)));
    try {
      await handleUpdateProjectPresentation(project, { pinOrder });
    } catch {
      // handleUpdateProjectPresentation already toasted the failure.
    } finally {
      orderWriteBusyRef.current = false;
    }
  }, [pools, sortedProjects, handleUpdateProjectPresentation]);

  /** Write one pin change: the list shows `next` at once and reverts if the
   *  server refuses. */
  const writeSessionPin = useCallback(async (sessionId: string, next: readonly string[], body: { pinned: boolean; pinBefore?: string | null }) => {
    const before = pinnedSessionIdsRef.current;
    commitPinnedSessionIds(next);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch {
      // Undo this change at once (keeping any other change made meanwhile, and
      // putting a failed unpin or move back in its old place), then let the
      // server decide: another device may have changed the same pin, and a
      // refresh committed since then would answer 304 to a conditional
      // request, so this one goes without the ETag.
      commitPinnedSessionIds(restoreSessionPin(withSessionPinned(pinnedSessionIdsRef.current, sessionId, false), before, sessionId));
      toast.error(t("sessionSidebar.pinFailed"));
      sessionsEtagRef.current = null;
      void loadSessions();
      return;
    }
    void loadSessions();
  }, [commitPinnedSessionIds, loadSessions, t]);

  /** Pin a session to the end of the Pinned group, or unpin it. */
  const handleToggleSessionPin = useCallback((session: SessionInfo, pinned: boolean) => {
    void writeSessionPin(session.id, withSessionPinned(pinnedSessionIdsRef.current, session.id, pinned), { pinned });
  }, [writeSessionPin]);

  /** A session dropped on the Pinned group (or moved with Move up/down): on a
   *  pinned row it goes above or below that row, where the drop line showed;
   *  on the header or the empty drop zone (null) it goes last. */
  const handleDropSession = useCallback((draggedId: string, target: { id: string; side: "before" | "after" } | null) => {
    const pins = pinnedSessionIdsRef.current;
    if (target?.id === draggedId) return;
    const pinBefore = target === null ? null : pinBeforeForDrop(pins, draggedId, target.id, target.side);
    const next = withSessionPinPlaced(pins, draggedId, pinBefore);
    if (next === pins) return;
    void writeSessionPin(draggedId, next, { pinned: true, pinBefore });
  }, [writeSessionPin]);

  const togglePinnedCollapsed = useCallback(() => {
    setPinnedCollapsed((collapsed) => {
      savePinnedSessionsCollapsed(!collapsed);
      return !collapsed;
    });
  }, []);

  // The menu closes itself on a menu item click and returns focus to the trigger.
  const chooseProjectSortMode = useCallback((mode: ProjectSortMode) => {
    setProjectSortMode(mode);
    saveProjectSortMode(mode);
  }, []);

  const handleRemoveProject = useCallback(async (project: ManagedProject) => {
    if (removeProjectKey) return;
    const removedKey = projectIdentity(project);
    setRemoveProjectKey(removedKey);
    try {
      const res = await fetch("/api/projects", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(projectRequestTarget(project)),
      });
      const data = await res.json().catch(() => ({})) as { success?: boolean; error?: string; code?: string };
      if (!res.ok || !data.success) {
        toast.error(formatApiError({ ...data, error: data.error ?? `HTTP ${res.status}` }));
        return;
      }
      // Hiding the active project leaves nothing selected; activate the next
      // most-relevant project so New Session and Explorer stay usable.
      // Compare case-folded — the selected cwd can spell the project path
      // with different casing than this row (Windows/NTFS).
      if (selectedProject !== null && (project.poolId ? selectedProject === removedKey : !selectedPoolKey && selectedHostId === hostOf(project) && comparableProjectPath(selectedProject) === comparableProjectPath(project.path))) {
        const next = sortedProjects.find((p) => projectIdentity(p) !== removedKey && (p.poolId || !hostUnavailableReason(hostOf(p))));
        if (next) activateProject(next);
        else { setSelectedCwd(null); setSelectedPoolKey(null); }
      }
      collapseProject(workspaceKeyOf(project), projectTargetId(project));
      await loadProjects();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setRemoveProjectKey(null);
    }
  }, [removeProjectKey, selectedProject, selectedHostId, selectedPoolKey, sortedProjects, hostUnavailableReason, activateProject, collapseProject, loadProjects]);

  // Create/remove operate against the active repo's own cached Git state —
  // never a globally stored path, so the branch lands in the correct repo.
  // Failures reject with a user-facing message for the Worktrees tab to show.
  const handleCreateWorktree = useCallback(async (branch: string) => {
    const activeState = selectedProject ? worktreeStateByProject[hostProjectKey(selectedHostId, normalizeProjectKey(selectedProject))] : undefined;
    if (!activeState) return;
    const root = activeState.projectRoot;
    const hostId = activeState.hostId;
    const sourceKey = hostProjectKey(selectedHostId, selectedCwd ?? "");
    if (selectedWorkspaceRef.current !== sourceKey) throw new Error(t("errors.workspace_changed"));
    const res = await fetch("/api/worktrees", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: root, branch, hostId }),
    });
    const data = await res.json().catch(() => ({})) as { path?: string; error?: string; code?: string };
    if (!res.ok || data.error || !data.path) {
      throw new Error(formatApiError({ ...data, error: data.error ?? `HTTP ${res.status}` }));
    }
    const newWorktreePath: string = data.path;
    // Optimistically register the new worktree against THIS repo's cached
    // entry so projectRootFor() resolves it to the main repo before the
    // refetch lands (keeps AppShell from treating the new cwd as a different
    // project). Other repos' cached state is untouched.
    setWorktreeStateByProject((prev) => {
      const key = hostProjectKey(hostId, normalizeProjectKey(root));
      const existing = prev[key];
      if (!existing) return prev;
      const newWt: WorktreeEntry = { path: newWorktreePath, branch, isMain: false };
      return { ...prev, [key]: { ...existing, forCwd: newWorktreePath, worktrees: [...existing.worktrees, newWt] } };
    });
    if (selectedWorkspaceRef.current === sourceKey) {
      provisionalSelectionRef.current = false;
      setSelectedCwd(newWorktreePath);
    }
    setWtRefreshKey((k) => k + 1);
    loadSessions(false);
    void loadProjects();
  }, [selectedProject, selectedCwd, selectedHostId, worktreeStateByProject, loadProjects, loadSessions, t]);

  const handleRemoveWorktree = useCallback(async (path: string, force: boolean): Promise<"removed" | "dirty"> => {
    const activeState = selectedProject ? worktreeStateByProject[hostProjectKey(selectedHostId, normalizeProjectKey(selectedProject))] : undefined;
    if (!activeState) return "removed";
    const root = activeState.projectRoot;
    const hostId = activeState.hostId;
    const sourceKey = hostProjectKey(selectedHostId, selectedCwd ?? "");
    if (selectedWorkspaceRef.current !== sourceKey) throw new Error(t("errors.workspace_changed"));
    const res = await fetch("/api/worktrees", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: root, path, force, hostId }),
    });
    const data = await res.json().catch(() => ({})) as { error?: string; dirty?: boolean; code?: string };
    if (!res.ok) {
      // Dirty worktree — the caller asks the user to confirm a force removal.
      if (data.dirty && !force) return "dirty";
      throw new Error(formatApiError({ ...data, error: data.error ?? `HTTP ${res.status}` }));
    }
    // Optimistically remove the deleted worktree from the active project's state
    setWorktreeStateByProject((prev) => {
      const key = hostProjectKey(hostId, normalizeProjectKey(root));
      const existing = prev[key];
      if (!existing) return prev;
      const nextWorktrees = existing.worktrees.filter((w) => comparableProjectPath(w.path) !== comparableProjectPath(path));
      return {
        ...prev,
        [key]: {
          ...existing,
          forCwd: selectedCwd !== null && comparableProjectPath(selectedCwd) === comparableProjectPath(path) ? root : existing.forCwd,
          worktrees: nextWorktrees,
        },
      };
    });
    if (selectedWorkspaceRef.current === sourceKey && selectedCwd !== null && comparableProjectPath(selectedCwd) === comparableProjectPath(path)) {
      setSelectedCwd(root);
    }
    setWtRefreshKey((k) => k + 1);
    loadSessions(false);
    void loadProjects();
    return "removed";
  }, [selectedProject, selectedHostId, worktreeStateByProject, selectedCwd, loadProjects, loadSessions, t]);

  const handleCleanWorktrees = useCallback(async (paths: string[] | null): Promise<WorktreeCleanup> => {
    const activeState = selectedProject ? worktreeStateByProject[hostProjectKey(selectedHostId, normalizeProjectKey(selectedProject))] : undefined;
    if (!activeState) return { removed: [], kept: [] };
    const root = activeState.projectRoot;
    const hostId = activeState.hostId;
    if (selectedWorkspaceRef.current !== hostProjectKey(selectedHostId, selectedCwd ?? "")) throw new Error(t("errors.workspace_changed"));
    const res = await fetch("/api/worktrees/cleanup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: root, hostId, keep: selectedCwd ? [selectedCwd] : [], ...(paths ? { paths } : {}) }),
    });
    const data = await res.json().catch(() => ({})) as Partial<WorktreeCleanup> & { error?: string; code?: string };
    if (!res.ok || !data.removed || !data.kept) throw new Error(formatApiError({ ...data, error: data.error ?? `HTTP ${res.status}` }));
    if (paths && data.removed.length) {
      const gone = new Set(data.removed.map((tree) => comparableProjectPath(tree.path)));
      setWorktreeStateByProject((prev) => {
        const key = hostProjectKey(hostId, normalizeProjectKey(root));
        const existing = prev[key];
        return existing ? { ...prev, [key]: { ...existing, forCwd: gone.has(comparableProjectPath(existing.forCwd)) ? root : existing.forCwd,
          worktrees: existing.worktrees.filter((w) => !gone.has(comparableProjectPath(w.path))) } } : prev;
      });
      if (data.removed.some((tree) => foldedHostProjectKey(hostId, tree.path) === selectedFoldedRef.current)) setSelectedCwd(root);
      setWtRefreshKey((k) => k + 1);
      loadSessions(false);
      void loadProjects();
    }
    return { removed: data.removed, kept: data.kept };
  }, [selectedProject, selectedHostId, worktreeStateByProject, selectedCwd, loadProjects, loadSessions, t]);

  // Clicking a session moves the effective cwd to that session's worktree.
  // Done on the click path (not via the selectedCwd prop sync) so it also
  // works when the prop value won't change — e.g. re-clicking the already
  // open session after manually switching worktrees. Selecting a session also
  // activates and expands its containing project.
  const handleSelectSessionFromList = useCallback((s: SessionInfo) => {
    // An unreachable host's sessions stay listed, but cannot be opened.
    const unavailable = hostUnavailableReason(hostOf(s));
    if (unavailable) {
      toast.info(unavailable);
      return;
    }
    provisionalSelectionRef.current = false;
    if (s.cwd) setSelectedCwd(s.cwd);
    setSelectedPoolKey(s.poolId ? workspaceKeyOf(s) : null);
    setSelectedHostId(hostOf(s));
    expandProject(workspaceKeyOf(s), hostOf(s));
    onSelectSession(s);
  }, [onSelectSession, expandProject, hostUnavailableReason]);

  const handleNewSessionForProject = useCallback((project: ManagedProject) => {
    if (!project.poolId && hostUnavailableReason(hostOf(project))) return;
    activateProject(project);
    const tempId = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    onNewSession?.(tempId, project.poolId ? null : project.path, project.poolId ? undefined : projectTargetId(project), project.poolId ? project : undefined);
  }, [activateProject, hostUnavailableReason, onNewSession]);

  const [importing, setImporting] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  const handleImportSession = useCallback(async (file: File | null) => {
    if (!file || importing) return;
    setImporting(true);
    try {
      const content = await file.text();
      const res = await fetch("/api/sessions/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: file.name, content }),
      });
      const data = await res.json().catch(() => ({})) as { success?: boolean; error?: string; code?: string };
      if (!res.ok || !data.success) {
        toast.error(data.error ?? `HTTP ${res.status}`);
        return;
      }
      toast.success(t("sessionSidebar.imported"));
      loadSessions(false);
      void loadProjects();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  }, [importing, loadSessions, loadProjects, t]);

  // Sessions of every worktree in the selected project are shown together.
  // Keys are comparableProjectPath forms (see expandProject) — comparable to
  // the folded registry paths rows are checked against.
  const expandedProjectKeys = expandedProjects ?? EMPTY_PROJECT_SET;

  // The active repo's own cached Git state, selected by repository root — never
  // a single sidebar-wide variable, so it is always the state belonging to the
  // repo the user currently has active.
  const activeGitState = selectedProject && !selectedPoolKey
    ? worktreeStateByProject[hostProjectKey(selectedHostId, normalizeProjectKey(selectedProject))]
    : undefined;

  const showWorktreeSwitcher = Boolean(
    activeGitState?.isGit
    && activeGitState.isTopLevel
    && selectedCwd
    && selectedProject !== null
    // Case-folded: the active project may be spelled differently than the
    // server-resolved git root (Windows/NTFS), yet still be the same repo.
    && comparableProjectPath(selectedProject) === comparableProjectPath(activeGitState.projectRoot),
  );
  // The file panel's Worktrees tab renders the ACTIVE repo's own worktrees
  // only; non-Git / subdirectory workspaces get null (no Git affordance).
  const worktreeContext = useMemo<WorktreeContext | null>(() => {
    if (!activeGitState || (!showWorktreeSwitcher && !activeGitState.error)) return null;
    const foldedCwd = comparableProjectPath(selectedCwd ?? "");
    const current = activeGitState.worktrees.find((w) => comparableProjectPath(w.path) === foldedCwd)
      ?? activeGitState.worktrees.find((w) => w.isMain);
    return {
      hostId: selectedHostId,
      projectRoot: activeGitState.projectRoot,
      worktrees: activeGitState.worktrees,
      error: activeGitState.error,
      currentPath: current?.path ?? activeGitState.projectRoot,
      select: (path) => {
        if (selectedWorkspaceRef.current !== hostProjectKey(selectedHostId, selectedCwd ?? "")) return;
        provisionalSelectionRef.current = false;
        setSelectedCwd(path);
      },
      create: handleCreateWorktree,
      remove: handleRemoveWorktree,
      clean: handleCleanWorktrees,
    };
  }, [showWorktreeSwitcher, activeGitState, selectedCwd, selectedHostId, handleCreateWorktree, handleRemoveWorktree, handleCleanWorktrees]);
  useEffect(() => {
    onWorktreeContextChange?.(worktreeContext);
  }, [onWorktreeContextChange, worktreeContext]);

  // Stable callbacks for the session list so memoized children don't re-render
  // on every parent state change.
  const handleSessionDeleted = useCallback((id: string) => {
    onSessionDeleted?.(id);
    loadSessions();
  }, [onSessionDeleted, loadSessions]);

  const handleRestoreArchiveEntry = useCallback(async (key: string, hostId?: string) => {
    if (restoringArchiveKey) return;
    setRestoringArchiveKey(key);
    try {
      const res = await fetch("/api/sessions/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, ...(hostId ? { hostId } : {}) }),
      });
      if (!res.ok) throw new Error("Restore failed");
      setArchivedEntries((prev) => prev.filter((item) => item.key !== key));
      await loadSessions(false);
      if (archiveFilter !== "hide") void loadArchivedSessions();
      toast.success(t("sessionSidebar.archiveRestored"));
    } catch {
      toast.error(t("sessionSidebar.archiveRestoreFailed"));
    } finally {
      setRestoringArchiveKey(null);
    }
  }, [restoringArchiveKey, loadSessions, archiveFilter, loadArchivedSessions, t]);

  const handleUndoArchive = useCallback(async (archived: SessionInfo) => {
    try {
      const listRes = await fetch("/api/sessions/archive", { cache: "no-store" });
      if (!listRes.ok) throw new Error("Archive list failed");
      const listData = await listRes.json() as { archives?: Array<ArchivedSessionInfo & { hostId?: string }> };
      const entries = Array.isArray(listData.archives) ? listData.archives : [];
      const match = entries.find((item) => item.id === archived.id && (!archived.hostId || item.hostId === archived.hostId))
        ?? entries.find((item) => item.id === archived.id);
      if (!match) throw new Error("Archive entry not found");
      await handleRestoreArchiveEntry(match.key, match.hostId ?? remoteHostId(archived.hostId));
    } catch {
      toast.error(t("sessionSidebar.archiveRestoreFailed"));
    }
  }, [handleRestoreArchiveEntry, t]);

  const viewArchivedAction = onViewArchived ?? onOpenArchive;
  const handleSessionArchived = useCallback((archived: SessionInfo, { wasActive }: { wasActive: boolean }) => {
    onSessionDeleted?.(archived.id);
    loadSessions();
    if (archiveFilter !== "hide") void loadArchivedSessions();
    const title = archived.name || archived.firstMessage?.slice(0, 40) || archived.id.slice(0, 12);
    toast.info(
      t(wasActive ? "sessionSidebar.archivedStoppedToast" : "sessionSidebar.archivedToast", { title }),
      (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
          <button
            type="button"
            className="toast-inline-action"
            onClick={() => void handleUndoArchive(archived)}
          >
            {t("sessionSidebar.undoArchive")}
          </button>
          {viewArchivedAction && (
            <button
              type="button"
              className="toast-inline-action secondary"
              onClick={() => viewArchivedAction()}
            >
              {t("sessionSidebar.viewArchived")}
            </button>
          )}
        </div>
      ),
      { timeout: 6000 },
    );
  }, [onSessionDeleted, loadSessions, archiveFilter, loadArchivedSessions, handleUndoArchive, viewArchivedAction, t]);

  return (
    <div
      ref={columnRef}
      className={`sidebar-shell${!wide ? " sidebar-shell-rail" : ""}${collapsed && wide ? " sidebar-fading" : ""}${!collapsed && everWideRef.current ? " sidebar-wide-in" : ""}${!pointerInside ? " sidebar-quiet-bars" : ""}`}
      onPointerEnter={() => {
        cancelScrollbarLinger();
        setPointerInside(true);
      }}
      onPointerLeave={() => {
        armScrollbarLinger();
      }}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        overflow: "hidden",
        paddingBottom: "env(safe-area-inset-bottom)",
        ...(wide && collapsed ? { width: lastWideWidthRef.current, minWidth: lastWideWidthRef.current } : {}),
      }}
    >
      {addProjectOpen && (
        <DirectoryPicker
          key={addProjectHostId}
          host={{ id: addProjectHostId, name: hostName(t, hostList.find((host) => host.id === addProjectHostId) ?? { id: addProjectHostId, label: addProjectHostId }) }}
          pool={pools.find((pool) => `pool:${pool.id}` === addProjectHostId)}
          busy={addProjectBusy}
          error={addProjectError}
          onCancel={() => {
            setAddProjectOpen(false);
            setAddProjectError(null);
          }}
          onSelect={(path, launchConfig) => void commitAddProject(path, launchConfig)}
        />
      )}
      {renameProject && (
        <WorkspaceRenameDialog
          project={renameProject}
          onClose={() => setRenameProject(null)}
          onRenameAlias={async (alias) => {
            await handleUpdateProjectPresentation(renameProject, { alias });
          }}
          onRenameDirectory={async (newName) => {
            await handleRenameProjectDirectory(renameProject, newName);
          }}
        />
      )}
      {!wide ? (
        <SessionSidebarRail
          railIn={everWideRef.current}
          onExpandSidebar={() => onToggleSidebar?.()}
          onAddWorkspace={() => {
            setAddProjectOpen(true, selectedPoolProject ? projectTargetId(selectedPoolProject) : selectedHostId);
            setAddProjectError(null);
          }}
          onOpenSettings={onOpenSettings}
          settingsOpen={settingsOpen}
          updateAvailable={updateAvailable}
          foxRail={foxRail}
          hideTopToggle={unifiedTopBar}
        />
      ) : (
      <>
      <input
        ref={importInputRef}
        type="file"
        accept=".jsonl,.json,application/json,application/jsonl"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0] ?? null;
          e.target.value = "";
          void handleImportSession(file);
        }}
      />
      {/* Header: branding + quiet utilities (omitted when unified desktop topbar hosts them) */}
      {!unifiedTopBar && (
        <div
          className="sidebar-wide-header"
          style={{
            padding: "8px 8px 6px",
            flexShrink: 0,
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  title={t("appShell.hideSidebar")}
                  aria-label={t("appShell.hideSidebar")}
                  className="shell-toolbar-btn ui-focus-ring"
                >
                  <X size={16} strokeWidth={1.8} aria-hidden="true" />
                </button>
              )}
              <OmpWebTitle />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
              {navigation && (
                <span className="sidebar-nav-buttons">
                  <Tooltip content={`${t("sessionSidebar.navigateBack")} (${navigation.backShortcut})`} side="bottom">
                    <SidebarIconButton
                      label={t("sessionSidebar.navigateBack")}
                      onClick={navigation.onBack}
                      disabled={!navigation.canBack}
                    >
                      <ArrowLeft size={15} strokeWidth={1.9} aria-hidden="true" />
                    </SidebarIconButton>
                  </Tooltip>
                  <Tooltip content={`${t("sessionSidebar.navigateForward")} (${navigation.forwardShortcut})`} side="bottom">
                    <SidebarIconButton
                      label={t("sessionSidebar.navigateForward")}
                      onClick={navigation.onForward}
                      disabled={!navigation.canForward}
                    >
                      <ArrowRight size={15} strokeWidth={1.9} aria-hidden="true" />
                    </SidebarIconButton>
                  </Tooltip>
                </span>
              )}
              {onOpenArchive && (
                <Tooltip content={t("sessionSidebar.archiveBrowserTitle")} side="bottom">
                  <SidebarIconButton
                    label={t("sessionSidebar.archiveBrowser")}
                    onClick={onOpenArchive}
                  >
                    <Archive size={14} strokeWidth={1.9} aria-hidden="true" />
                  </SidebarIconButton>
                </Tooltip>
              )}
              {!isEmbeddedCore() && <Tooltip content={t("sessionSidebar.importTitle")} side="bottom">
                <SidebarIconButton
                  label={t("sessionSidebar.import")}
                  onClick={() => importInputRef.current?.click()}
                  disabled={importing}
                >
                  <FileUp size={14} strokeWidth={1.9} aria-hidden="true" />
                </SidebarIconButton>
              </Tooltip>}
              <Tooltip content={t("sessionSidebar.refresh")} side="bottom">
                <SidebarIconButton
                  label={t("sessionSidebar.refresh")}
                  active={sessionRefreshDone}
                  onClick={() => {
                    loadSessions(false);
                    void loadProjects();
                  }}
                >
                  {sessionRefreshDone ? (
                    <Check size={14} strokeWidth={2.2} aria-hidden="true" />
                  ) : (
                    <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
                  )}
                </SidebarIconButton>
              </Tooltip>
              {!onClose && onToggleSidebar && (
                <Tooltip content={t("sessionSidebar.collapseSidebar")} side="bottom">
                  <SidebarIconButton
                    label={t("sessionSidebar.collapseSidebar")}
                    onClick={onToggleSidebar}
                  >
                    <PanelLeftClose size={15} strokeWidth={1.9} aria-hidden="true" />
                  </SidebarIconButton>
                </Tooltip>
              )}
            </div>
          </div>
        </div>
      )}

      {foxModeActive && foxSidebar && (
        <div className="fox-sidebar-mode-bar" role="tablist" data-testid="sidebar-fox-mode-switch">
          <button
            type="button"
            role="tab"
            aria-selected={sidebarSurfaceMode === "fox"}
            className={`fox-sidebar-mode-btn ui-focus-ring${sidebarSurfaceMode === "fox" ? " active" : ""}`}
            data-testid="sidebar-mode-fox-btn"
            onClick={() => setSidebarSurfaceMode("fox")}
          >
            {t("fox.sidebar.modeFox")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sidebarSurfaceMode === "workspaces"}
            className={`fox-sidebar-mode-btn ui-focus-ring${sidebarSurfaceMode === "workspaces" ? " active" : ""}`}
            data-testid="sidebar-mode-workspaces-btn"
            onClick={() => setSidebarSurfaceMode("workspaces")}
          >
            {t("fox.sidebar.modeWorkspaces")}
          </button>
        </div>
      )}

      {showFoxSidebarSurface ? (
        <div
          className="sidebar-scroll-list"
          style={{
            flex: "1 1 auto",
            overflowY: "auto",
            padding: "2px 0 10px",
            minHeight: 80,
          }}
        >
          {foxSidebar}
        </div>
      ) : (
      <>
      {/* Reserved slot for future FOX entry card */}
      <div className="sidebar-extension-slot" data-slot="sidebar.top-extension">
        {foxPresence}
      </div>

      {/* Section header: label + running filter + View Options + Add workspace */}
      <div className="sidebar-section-header" style={unifiedTopBar ? { marginTop: 4 } : undefined}>
        <span className="sidebar-section-label">
          {groupMode === "flat" ? t("sessionSidebar.flatSessionsTitle") : t("projects.heading")}
        </span>
        <div className="sidebar-section-actions">
          <SidebarIconButton
            ref={viewMenuButtonRef}
            label={t("sessionSidebar.viewOptions")}
            title={t("sessionSidebar.viewOptions")}
            active={viewMenuOpen || runningOnly || groupMode !== "workspace" || archiveFilter !== "hide" || sessionOrder !== "updated" || projectSortMode !== "updated"}
            menuExpanded={viewMenuOpen}
            onClick={() => setViewMenuOpen((open) => !open)}
          >
            <ListFilter size={14} strokeWidth={1.9} aria-hidden="true" />
          </SidebarIconButton>
          <SidebarPortalMenu anchor={viewMenuButtonRef} open={viewMenuOpen} onClose={closeViewMenu} placement="below" minWidth={184}>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={runningOnly}
              className="sidebar-menu-item"
              onClick={() => { setRunningOnly((v) => !v); closeViewMenu(); }}
              style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", padding: "5px 9px", border: "none", borderRadius: 6, background: "transparent", color: "var(--text)", cursor: "pointer", textAlign: "left", fontSize: 11.5 }}
            >
              <Check size={12} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0, visibility: runningOnly ? "visible" : "hidden" }} />
              {t("sessionSidebar.filterRunning")}
            </button>
            <div style={{ height: 1, margin: "4px 6px", background: "var(--border)" }} role="separator" />
            <div style={{ padding: "4px 9px 2px", fontSize: 10, fontWeight: 700, letterSpacing: "0.05em", textTransform: "uppercase", color: "var(--text-dim)" }}>
              {t("sessionSidebar.groupByLabel")}
            </div>
            {([
              ["workspace", t("sessionSidebar.groupByWorkspace")],
              ["tree", t("sessionSidebar.groupByTree")],
              ["flat", t("sessionSidebar.groupByFlat")],
            ] as const).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                role="menuitemradio"
                aria-checked={groupMode === mode}
                className="sidebar-menu-item"
                onClick={() => { chooseGroupMode(mode); closeViewMenu(); }}
                style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", padding: "5px 9px", border: "none", borderRadius: 6, background: "transparent", color: "var(--text)", cursor: "pointer", textAlign: "left", fontSize: 11.5 }}
              >
                <Check size={12} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0, visibility: groupMode === mode ? "visible" : "hidden" }} />
                {label}
              </button>
            ))}
            <div style={{ height: 1, margin: "4px 6px", background: "var(--border)" }} role="separator" />
            <div style={{ padding: "2px 9px", fontSize: 10, fontWeight: 700, letterSpacing: "0.05em", textTransform: "uppercase", color: "var(--text-dim)" }}>
              {t("sessionSidebar.orderByLabel")}
            </div>
            {([
              ["updated", t("sessionSidebar.orderByUpdated")],
              ["manual", t("sessionSidebar.orderByManual")],
            ] as const).map(([order, label]) => (
              <button
                key={order}
                type="button"
                role="menuitemradio"
                aria-checked={sessionOrder === order}
                className="sidebar-menu-item"
                onClick={() => { chooseSessionOrder(order); closeViewMenu(); }}
                style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", padding: "5px 9px", border: "none", borderRadius: 6, background: "transparent", color: "var(--text)", cursor: "pointer", textAlign: "left", fontSize: 11.5 }}
              >
                <Check size={12} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0, visibility: sessionOrder === order ? "visible" : "hidden" }} />
                {label}
              </button>
            ))}
            <div style={{ height: 1, margin: "4px 6px", background: "var(--border)" }} role="separator" />
            <div style={{ padding: "2px 9px", fontSize: 10, fontWeight: 700, letterSpacing: "0.05em", textTransform: "uppercase", color: "var(--text-dim)" }}>
              {t("projects.sort")}
            </div>
            {([
              ["updated", t("projects.sortUpdated")],
              ["alphabetical", t("projects.sortAlphabetical")],
              ["none", t("projects.sortNone")],
            ] as const).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                role="menuitemradio"
                aria-checked={projectSortMode === mode}
                className="sidebar-menu-item"
                onClick={() => { chooseProjectSortMode(mode); closeViewMenu(); }}
                style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", padding: "5px 9px", border: "none", borderRadius: 6, background: "transparent", color: "var(--text)", cursor: "pointer", textAlign: "left", fontSize: 11.5 }}
              >
                <Check size={12} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0, visibility: projectSortMode === mode ? "visible" : "hidden" }} />
                {label}
              </button>
            ))}
            <div style={{ height: 1, margin: "4px 6px", background: "var(--border)" }} role="separator" />
            <div style={{ padding: "2px 9px", fontSize: 10, fontWeight: 700, letterSpacing: "0.05em", textTransform: "uppercase", color: "var(--text-dim)" }}>
              {t("sessionSidebar.archiveFilterLabel")}
            </div>
            {([
              ["hide", t("sessionSidebar.archiveFilterHide")],
              ["all", t("sessionSidebar.archiveFilterAll")],
              ["only", t("sessionSidebar.archiveFilterOnly")],
            ] as const).map(([filter, label]) => (
              <button
                key={filter}
                type="button"
                role="menuitemradio"
                aria-checked={archiveFilter === filter}
                className="sidebar-menu-item"
                onClick={() => { chooseArchiveFilter(filter); closeViewMenu(); }}
                style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", padding: "5px 9px", border: "none", borderRadius: 6, background: "transparent", color: "var(--text)", cursor: "pointer", textAlign: "left", fontSize: 11.5 }}
              >
                <Check size={12} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0, visibility: archiveFilter === filter ? "visible" : "hidden" }} />
                {label}
              </button>
            ))}
          </SidebarPortalMenu>
          <SidebarIconButton
            label={t("projects.add")}
            title={t("projects.addTitle")}
            onClick={() => {
              setAddProjectOpen(true, selectedPoolProject ? projectTargetId(selectedPoolProject) : LOCAL_HOST_ID);
              setAddProjectError(null);
            }}
          >
            <FolderPlus size={15} strokeWidth={1.85} aria-hidden="true" />
          </SidebarIconButton>
        </div>
      </div>

      {/* Workspaces / Sessions scrolling list */}
        <div
          className="sidebar-scroll-list"
          onDragStart={(event) => {
            if (!isSessionDrag(event)) return;
            sessionDragRef.current = true;
            window.setTimeout(() => { if (sessionDragRef.current) setSessionDragActive(true); }, 0);
          }}
          onDragEnd={() => {
            sessionDragRef.current = false;
            setSessionDragActive(false);
          }}
          style={{
            flex: "1 1 auto",
            overflowY: "auto",
            padding: "2px 10px 10px",
            minHeight: 80,
          }}
        >
          {archiveFilter === "only" && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "6px 8px", marginBottom: 8, borderRadius: 8, background: "var(--bg-subtle)", border: "1px solid var(--border)", fontSize: 11.5 }}>
              <span style={{ color: "var(--text-muted)", fontWeight: 500 }}>{t("sessionSidebar.archiveFilterOnly")}</span>
              <button
                type="button"
                onClick={() => chooseArchiveFilter("hide")}
                style={{ border: "none", background: "none", color: "var(--accent)", cursor: "pointer", fontSize: 11.5, fontWeight: 600, padding: "2px 4px" }}
              >
                {t("sessionSidebar.backToActiveSessions")}
              </button>
            </div>
          )}
          {loading && (
            <div role="status" aria-live="polite" aria-label={t("sessionSidebar.loading")} style={{ display: "grid", gap: 10, padding: "10px 4px" }}>
              <div aria-hidden="true" className="skeleton" style={{ width: "78%", height: 18 }} />
              <div aria-hidden="true" className="skeleton" style={{ width: "92%", height: 30 }} />
              <div aria-hidden="true" className="skeleton" style={{ width: "86%", height: 30 }} />
              <div aria-hidden="true" className="skeleton" style={{ width: "68%", height: 30 }} />
            </div>
          )}
          {poolsFailed && (
            <div role="alert" style={{ padding: "10px 4px", color: "var(--status-error)", fontSize: 12 }}>
              {t("projects.poolConfigUnavailable")}
            </div>
          )}
          {projectsError && (
            <div role="alert" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "10px 4px", color: "var(--status-error)", fontSize: 12 }}>
              <span>{projectsError}</span>
              <button className="load-retry-button" type="button" onClick={() => { loadSessions(false); void loadProjects(); }} style={{ minHeight: 32, padding: "4px 8px", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: 11, fontWeight: 600 }}>{t("sessionSidebar.refresh")}</button>
            </div>
          )}
          {error && (
            <div role="alert" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "10px 4px", color: "var(--status-error)", fontSize: 12 }}>
              <span>{error}</span>
              <button className="load-retry-button" type="button" onClick={() => { loadSessions(false); void loadProjects(); }} style={{ minHeight: 32, padding: "4px 8px", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: 11, fontWeight: 600 }}>{t("sessionSidebar.refresh")}</button>
            </div>
          )}
          {!loading && !projectsError && !error && sortedProjects.length === 0 && archiveFilter !== "only" && (
            <div style={{ padding: "10px 4px", color: "var(--text-muted)", fontSize: 12, lineHeight: 1.5 }}>
              {t("projects.noProjects")}
            </div>
          )}
          {!loading && !projectsError && !error && sortedProjects.length > 0 && visibleProjectEntries.length === 0 && archiveFilter !== "only" && (
            <div style={{ padding: "14px 4px", color: "var(--text-dim)", fontSize: 11.5, lineHeight: 1.5 }}>
              {t("sessionSidebar.noMatches")}
            </div>
          )}

          <SubagentRowsContext.Provider value={subagentRows}>
          {!loading && (pinnedSessions.length > 0 || (sessionDragActive && !filtersActive)) && (
            <PinnedSessionsGroup
              sessions={pinnedSessions}
              collapsed={pinnedCollapsed}
              onToggleCollapsed={togglePinnedCollapsed}
              selectedSessionId={selectedSessionId}
              runningSessionIds={runningSessionIds}
              awaitingInputIds={awaitingInputIds}
              unreadSessionIds={unreadSessionIds}
              exitedSessions={exitedSessions}
              relativeTimeNow={relativeTimeNow}
              onSelectSession={handleSelectSessionFromList}
              onRenamed={loadSessions}
              onSessionDeleted={handleSessionDeleted}
              onSessionArchived={handleSessionArchived}
              pinnedSessionIds={pinnedSessionSet}
              onToggleSessionPin={handleToggleSessionPin}
              parentSessionIds={parentSessionIds}
              onDropSession={handleDropSession}
              hostNodes={pinnedHostNodes}
            />
          )}

          {groupMode === "flat" ? (
            <>
              {archiveFilter !== "only" && flatOrderedSessions.map((session) => {
                const sessId = session.id;
                const manualReorderProps = sessionOrder === "manual" && !filtersActive ? {
                  draggable: true,
                  dragActive: flatDragState !== null,
                  marker: flatDragState?.overId === sessId ? flatDragState.half : null,
                  onDragStart: () => setFlatDragState({ sourceId: sessId, overId: null, half: null }),
                  onDragEnd: () => setFlatDragState(null),
                  onDragOver: (half: "before" | "after") => {
                    setFlatDragState((prev) => prev ? { ...prev, overId: sessId, half } : prev);
                  },
                  onDrop: (half: "before" | "after") => {
                    if (flatDragState) handleFlatSessionDrop(flatDragState.sourceId, sessId, half);
                    setFlatDragState(null);
                  },
                } : undefined;
                return (
                  <SessionItem
                    key={sessId}
                    session={session}
                    isSelected={sessId === selectedSessionId}
                    isRunning={runningSessionIds.has(sessId)}
                    isAwaitingInput={awaitingInputIds.has(sessId)}
                    isUnread={unreadSessionIds.has(sessId)}
                    exited={exitedSessions.get(sessId)}
                    relativeTimeNow={relativeTimeNow}
                    flat
                    manualReorder={manualReorderProps}
                    archiveBlocked={parentSessionIds.has(sessId)}
                    pinned={pinnedSessionSet.has(sessId)}
                    onTogglePin={(pinned) => handleToggleSessionPin(session, pinned)}
                    dragEnabled={!filtersActive}
                    onClick={() => handleSelectSessionFromList(session)}
                    onRenamed={loadSessions}
                    onDeleted={handleSessionDeleted}
                    onArchived={handleSessionArchived}
                  />
                );
              })}
              {archiveFilter !== "hide" && archivedEntries.map((entry) => {
                const entryTitle = entry.name || entry.firstMessage?.slice(0, 50) || entry.id.slice(0, 12);
                const restoring = restoringArchiveKey === entry.key;
                return (
                  <div
                    key={entry.key}
                    className="sidebar-archived-row"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      minHeight: 32,
                      padding: "0 8px 0 12px",
                      borderRadius: 8,
                      color: "var(--text-dim)",
                    }}
                  >
                    <Archive size={13} strokeWidth={1.8} style={{ flexShrink: 0, opacity: 0.7 }} aria-hidden="true" />
                    <span title={entryTitle} style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12 }}>
                      {entryTitle}
                    </span>
                    <span style={{ fontSize: 10, opacity: 0.8, flexShrink: 0 }}>
                      {formatRelativeTime(entry.archivedAt, locale, relativeTimeNow)}
                    </span>
                    <button
                      type="button"
                      className="session-item-icon-button"
                      disabled={restoring}
                      onClick={() => void handleRestoreArchiveEntry(entry.key, entry.hostId)}
                      title={t("sessionSidebar.restoreSession")}
                      aria-label={t("sessionSidebar.restoreSession")}
                      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 24, height: 24, border: "none", borderRadius: 6, background: "transparent", color: "var(--accent)", cursor: restoring ? "default" : "pointer", opacity: restoring ? 0.5 : 1 }}
                    >
                      <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
              {archiveFilter === "only" && !archivedLoading && archivedEntries.length === 0 && (
                <div style={{ padding: "14px 4px", color: "var(--text-dim)", fontSize: 11.5, lineHeight: 1.5 }}>
                  {t("sessionSidebar.archivedOnlyEmpty")}
                </div>
              )}
            </>
          ) : (
            <>
              {groupProjectsByHost(visibleProjectEntries, hostList, pools).map(({ host, projects: rawEntries }) => {
                // A search or running filter hides hosts that have no match.
                if (showHostGroups && filtersActive && rawEntries.length === 0) return null;
                const optimisticOrder = optimisticGroupOrder[host.id];
                const entries = optimisticOrder && optimisticOrder.length > 0
                  ? [...rawEntries].sort((a, b) => {
                      const aIdx = optimisticOrder.indexOf(projectIdentity(a.project));
                      const bIdx = optimisticOrder.indexOf(projectIdentity(b.project));
                      return (aIdx < 0 ? Number.MAX_SAFE_INTEGER : aIdx) - (bIdx < 0 ? Number.MAX_SAFE_INTEGER : bIdx);
                    })
                  : rawEntries;

                const renderArchivedForProject = (archivedList: ArchivedSessionInfo[]) => (
                  archivedList.length > 0 ? (
                    <div className="sidebar-archived-group" style={{ margin: "2px 0 6px" }}>
                      {archivedList.map((entry) => {
                        const entryTitle = entry.name || entry.firstMessage?.slice(0, 50) || entry.id.slice(0, 12);
                        const restoring = restoringArchiveKey === entry.key;
                        return (
                          <div
                            key={entry.key}
                            className="sidebar-archived-row"
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                              minHeight: 30,
                              padding: "0 8px 0 30px",
                              borderRadius: 8,
                              color: "var(--text-dim)",
                            }}
                          >
                            <Archive size={12} strokeWidth={1.8} style={{ flexShrink: 0, opacity: 0.7 }} aria-hidden="true" />
                            <span title={entryTitle} style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 11.5 }}>
                              {entryTitle}
                            </span>
                            <button
                              type="button"
                              className="session-item-icon-button"
                              disabled={restoring}
                              onClick={() => void handleRestoreArchiveEntry(entry.key, entry.hostId)}
                              title={t("sessionSidebar.restoreSession")}
                              aria-label={t("sessionSidebar.restoreSession")}
                              style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, border: "none", borderRadius: 6, background: "transparent", color: "var(--accent)", cursor: restoring ? "default" : "pointer", opacity: restoring ? 0.5 : 1 }}
                            >
                              <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : null
                );

                const renderEntryRow = (entry: (typeof entries)[number], depth: number, nestedProjects?: React.ReactNode) => {
                  const { project, sessions } = entry;
                  const projectKey = projectIdentity(project);
                  const foldedKey = foldedHostProjectKey(project.hostId, workspaceKeyOf(project));
                  const archivedForProject = archiveFilter === "hide" ? [] : (archivedByProjectKey.get(foldedKey) ?? []);
                  if (archiveFilter === "only" && archivedForProject.length === 0 && !nestedProjects) return null;

                  const node = project.poolId || host.id === hostOf(project) ? undefined : hosts?.find((candidate) => candidate.id === hostOf(project));
                  const unavailable = node ? hostUnavailableReason(node.id) : null;
                  const fullTree = archiveFilter === "only" ? [] : (treesByProject.get(projectKey) ?? buildSessionTree(sessions));
                  const watermark = effectiveWatermarks.get(foldedKey) ?? SIDEBAR_DEFAULT_VISIBLE_SESSIONS;
                  const slicedTree = filtersActive ? fullTree : fullTree.slice(0, watermark);
                  const remainingCount = filtersActive ? 0 : Math.max(0, fullTree.length - slicedTree.length);
                  const canCollapse = !filtersActive && watermark > SIDEBAR_DEFAULT_VISIBLE_SESSIONS && slicedTree.length > SIDEBAR_DEFAULT_VISIBLE_SESSIONS;
                  const isActive = selectedProject !== null && (project.poolId ? selectedProject === projectKey : !selectedPoolKey && selectedHostId === hostOf(project) && comparableProjectPath(selectedProject) === comparableProjectPath(project.path));
                  const showBlankSessionRow = Boolean(activeBlankProjectKey && (foldedKey === activeBlankProjectKey || projectKey === activeBlankProjectKey));
                  const dragGroup = projectTargetId(project, pools);
                  const isDraggingRow = dragState?.sourceKey === projectKey;
                  const dropPos = dragState?.targetKey === projectKey ? dragState.position : null;
                  const isRowExpanded = archiveFilter === "only"
                    || expandedProjectKeys.has(foldedKey);

                  return (
                    <div key={projectKey}>
                      <ProjectRow
                        project={project}
                        depth={depth}
                        nestedProjects={nestedProjects}
                        node={node ? { label: hostName(t, node), statusText: unavailable ? hostStatusText(t, node) : null, unavailableReason: unavailable } : undefined}
                        isActive={isActive}
                        activity={projectActivity.get(foldedKey)}
                        tree={slicedTree}
                        isExpanded={isRowExpanded}
                        hiddenCount={remainingCount}
                        onExpandMore={() => expandProjectMore(foldedKey, slicedTree.length)}
                        canCollapseSessions={canCollapse}
                        onCollapseSessions={() => resetProjectWatermark(foldedKey)}
                        onNewSessionForProject={handleNewSessionForProject}
                        onSessionArchived={handleSessionArchived}
                        selectedSessionId={selectedSessionId}
                        runningSessionIds={runningSessionIds}
                        awaitingInputIds={awaitingInputIds}
                        unreadSessionIds={unreadSessionIds}
                        exitedSessions={exitedSessions}
                        relativeTimeNow={relativeTimeNow}
                        onActivate={activateProject}
                        onToggleExpand={toggleProjectExpanded}
                        onRemoveProject={handleRemoveProject}
                        onOpenRename={setRenameProject}
                        onToggleAdvisor={handleToggleAdvisor}
                        onMoveProject={(target, delta) => void handleMoveProject(target, delta)}
                        pinnable={pinsActive}
                        onTogglePin={handleTogglePin}
                        dragKey={projectKey}
                        dragGroup={dragGroup}
                        isDragging={isDraggingRow}
                        dropPosition={dropPos}
                        onPointerDragStart={handlePointerDragStart}
                        suppressClickRef={suppressDragClickRef}
                        removeBusy={removeProjectKey === projectKey}
                        onSelectSession={handleSelectSessionFromList}
                        showBlankSessionRow={showBlankSessionRow}
                        onFocusBlankSession={onFocusBlankSession}
                        onRenamed={loadSessions}
                        onSessionDeleted={handleSessionDeleted}
                        pinnedSessionIds={pinnedSessionSet}
                        onToggleSessionPin={handleToggleSessionPin}
                        parentSessionIds={parentSessionIds}
                        sessionDragEnabled={!filtersActive}
                      />
                      {isRowExpanded && renderArchivedForProject(archivedForProject)}
                    </div>
                  );
                };

                let renderedRows: React.ReactNode;
                if (groupMode === "tree") {
                  const wrapped = entries.map((entry) => ({
                    path: entry.project.path,
                    hostId: entry.project.hostId,
                    poolId: entry.project.poolId,
                    entry,
                  }));
                  const treeNodes = buildProjectHierarchy(wrapped);
                  const renderHierarchy = (nodes: ProjectHierarchyNode<(typeof wrapped)[number]>[]): React.ReactNode[] => nodes.map((hNode) => {
                    const childrenList = hNode.children.length > 0 ? renderHierarchy(hNode.children).filter(Boolean) : [];
                    const nested = childrenList.length > 0 ? <>{childrenList}</> : undefined;
                    return renderEntryRow(hNode.project.entry, hNode.depth, nested);
                  });
                  renderedRows = renderHierarchy(treeNodes);
                } else {
                  renderedRows = entries.map((entry) => renderEntryRow(entry, 0));
                }

                if (!showHostGroups) return renderedRows;
                const row = hosts?.find((candidate) => candidate.id === host.id);
                const member = pools.some((pool) => pool.members.some((member) => member.hostId === host.id));
                if (member && entries.length === 0) return null;
                const canAdd = host.id.startsWith("pool:") || (!member && (host.id === LOCAL_HOST_ID || poolsLoaded));
                return (
                  <HostGroup
                    key={host.id}
                    name={row ? hostName(t, row) : host.label}
                    color={row ? HOST_STATUS_COLOR[row.status] : undefined}
                    statusText={row && row.status !== "online" ? hostStatusText(t, row) : null}
                    unavailableReason={hostUnavailableReason(host.id)}
                    collapsed={collapsedHosts.has(host.id)}
                    onToggle={() => toggleHostCollapsed(host.id)}
                    onAdd={canAdd ? () => {
                      setAddProjectOpen(true, host.id);
                      setAddProjectError(null);
                    } : undefined}
                    empty={entries.length === 0 ? t("projects.noProjects") : null}
                  >
                    {renderedRows}
                  </HostGroup>
                );
              })}
              {archiveFilter === "only" && !archivedLoading && archivedEntries.length === 0 && (
                <div style={{ padding: "14px 4px", color: "var(--text-dim)", fontSize: 11.5, lineHeight: 1.5 }}>
                  {t("sessionSidebar.archivedOnlyEmpty")}
                </div>
              )}
            </>
          )}
          </SubagentRowsContext.Provider>
        </div>
      </>
      )}

      {!isEmbeddedCore() && <HostResourcesBar />}

      {/* Pinned footer: Settings + quiet sidebar utilities when unified desktop topbar is active */}
      <div style={{ padding: "4px 8px 6px", flexShrink: 0, display: unifiedTopBar ? "flex" : undefined, alignItems: unifiedTopBar ? "center" : undefined, gap: unifiedTopBar ? 4 : undefined }}>
        <button
          className="sidebar-settings-row"
          data-active={settingsOpen}
          onClick={onOpenSettings}
          title={t("chatInput.settings")}
          aria-label={t("chatInput.settings")}
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          style={{
            width: unifiedTopBar ? undefined : "100%",
            flex: unifiedTopBar ? "1 1 0%" : undefined,
            minWidth: 0,
            height: 32,
            boxSizing: "border-box",
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "0 8px",
            borderRadius: 7,
            background: settingsOpen ? "var(--bg-selected)" : "none",
            border: "none",
            color: settingsOpen ? "var(--text)" : "var(--text-muted)",
            cursor: "pointer",
            textAlign: "left",
            transition: SIDEBAR_BUTTON_TRANSITION,
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = settingsOpen ? "var(--bg-selected)" : "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = settingsOpen ? "var(--bg-selected)" : "none"; e.currentTarget.style.color = settingsOpen ? "var(--text)" : "var(--text-muted)"; }}
        >
          <span style={{ position: "relative", display: "inline-flex", flexShrink: 0, color: settingsOpen ? "var(--accent)" : "currentColor" }}>
            <Settings2 size={15} strokeWidth={1.9} aria-hidden="true" />
            {updateAvailable && (
              <span
                aria-label={t("skillsConfig.updateAvailable")}
                role="status"
                style={{ position: "absolute", top: -3, right: -4, width: 6, height: 6, borderRadius: "50%", background: "var(--accent)", border: "1px solid var(--bg-panel)" }}
              />
            )}
          </span>
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12.5, fontWeight: 500 }}>
            {t("chatInput.settings")}
          </span>
          {!unifiedTopBar && process.env.OMP_WEB_PUBLIC_APP_VERSION ? (
            <span style={{ fontSize: 10.5, fontFamily: "var(--font-mono)", color: "var(--text-dim)", flexShrink: 0 }}>
              v{process.env.OMP_WEB_PUBLIC_APP_VERSION}
            </span>
          ) : null}
          {!unifiedTopBar && <ChevronRight size={13} strokeWidth={2} style={{ flexShrink: 0, color: "var(--text-dim)" }} aria-hidden="true" />}
        </button>
        {unifiedTopBar && (
          <div style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
            {!isEmbeddedCore() && <Tooltip content={t("sessionSidebar.importTitle")} side="top">
              <SidebarIconButton
                label={t("sessionSidebar.import")}
                onClick={() => importInputRef.current?.click()}
                disabled={importing}
              >
                <FileUp size={14} strokeWidth={1.9} aria-hidden="true" />
              </SidebarIconButton>
            </Tooltip>}
            <Tooltip content={t("sessionSidebar.refresh")} side="top">
              <SidebarIconButton
                label={t("sessionSidebar.refresh")}
                active={sessionRefreshDone}
                onClick={() => {
                  loadSessions(false);
                  void loadProjects();
                }}
              >
                {sessionRefreshDone ? (
                  <Check size={14} strokeWidth={2.2} aria-hidden="true" />
                ) : (
                  <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
                )}
              </SidebarIconButton>
            </Tooltip>
          </div>
        )}
      </div>
      </>
      )}
    </div>
  );
});







