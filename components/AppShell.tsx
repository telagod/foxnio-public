"use client";

import { isEmbeddedCore, pairedServerId } from "@/lib/foxnio-runtime";
import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import dynamic from "@/lib/dynamic";
import { useRouter, useSearchParams } from "@/lib/navigation";
import { useGlobalKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { MobileOverlayBackContext, useSidebarHistory } from "@/hooks/useSidebarHistory";
import { useModalDialog } from "@/hooks/useModalDialog";
import { useNavigationHistory } from "@/hooks/useNavigationHistory";
import { NAVIGATION_HISTORY_MAX_ENTRIES } from "@/lib/navigation-history";
import { useMobileSidebarGestures } from "@/hooks/useMobileSidebarGestures";
import { SessionSidebar } from "./SessionSidebar";
import type { SearchMatchTarget } from "./SessionSearchMatches";
import type { WorktreeContext } from "./SessionSidebar-helpers";
import { WorktreePicker } from "./WorktreesPanel";
import { ToastProvider } from "./ui/toast";
import { toast } from "./ui/toast";
import { notificationHistory, useUnreadNotificationCount } from "@/lib/notification-history";
import { ConfirmDialog } from "./ui/field";
import { ThemedSelect } from "./ui/primitives";
import { SessionTabs, type SessionTab } from "./SessionTabs";
import { ChatWindow } from "./ChatWindow";
import type { FileOpenOptions } from "./FileViewer";
import type { RightPanelCustomTab, RightPanelSubagentSnapshot, RightPanelView } from "./RightPanel";
import { type FileExplorerHandle } from "./FileExplorer";
import type { TurnChangedFile } from "@/lib/turn-changed-files";
import {
  closeTabInState,
  deleteSessionRightPanelState,
  emptyRightPanelStore,
  getSessionRightPanelState,
  loadRightPanelStore,
  migrateSessionRightPanelState,
  openResourceInState,
  rightPanelSessionKey,
  saveRightPanelStore,
  updateTabInState,
  upsertSessionRightPanelState,
  type OpenResourceInput,
  type RightPanelTab,
  type RightPanelStore,
  type SessionRightPanelState,
} from "@/lib/right-panel-state";
import type { GitFileStatus } from "@/lib/git-types";
import { useConnectionDiagnosticsEnabled } from "@/lib/connection-diagnostics-prefs";
import { NotificationBell } from "./NotificationBell";
import { BranchNavigator } from "./BranchNavigator";
import { CommandPaletteMount } from "./CommandPaletteMount";
import { FoxBrandButton } from "./FoxBrandButton";
import FoxnioLogo from "./FoxnioLogo";
import { ArrowLeft, Brain, Check, ChevronDown, Ellipsis, FileCheck2, Folder, FolderGit2, GitBranch, History, Inbox, ListChecks, Menu, PanelRight, Radio, Search, Server, SquarePen, Terminal, Users, Wand2 } from "lucide-react";
import { translate, useI18n } from "@/lib/i18n";
import { formatApiError } from "@/lib/i18n/api-error";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useTheme } from "@/hooks/useTheme";
import { useIsCompactOverlay } from "@/hooks/useIsCompactOverlay";
import { copyText } from "@/lib/clipboard";
import { getFileApiUrl, getFileName, getRelativeFilePath } from "@/lib/file-paths";
import type { WorkspaceFileSource } from "@/lib/workspace-types";
import { buildAtMentionText, buildFileAtMentionsText, buildFileLineMentionText } from "@/lib/file-fuzzy";
import { findSessionTarget, getInitialNavigation, initialSessionMatches, sameSessionTarget, sessionNavigationUrl } from "@/lib/initial-navigation";
import type { SubagentInfo } from "@/lib/subagent-types";
import { agentLinkTarget } from "@/lib/agent-links";
import { comparableProjectPath } from "@/lib/comparable-path";
import { LOCAL_HOST_ID, remoteHostId, projectIdentity, projectTargetId } from "@/lib/project-ordering";
import {
  blankProjectKeyForTarget,
  blankSessionTargetKey,
  clearBlankSession,
  resolveNewSessionTarget,
  reuseOrCreateBlankSession,
  transferBlankSessionDraft,
  type BlankSessionEntry,
} from "@/lib/new-session-flow";
import { isClusterTarget } from "@/lib/hosts/cluster";
import { isLinkUp } from "@/lib/hosts/host";
import { useLiveSessionsSnapshot } from "@/lib/live-sessions-store";
import { derivePrimaryFoxSummary } from "@/lib/fox/presence";
import type { FoxApprovalRequest, FoxBriefingItem, FoxEmployeeLiveSummary, FoxInboxEvent, FoxWorkerLiveSummary } from "@/lib/fox/types";
import { useFoxBriefing } from "@/hooks/useFoxBriefing";
import { useFoxState } from "@/hooks/useFoxState";
import { useFoxWorkbench } from "@/hooks/useFoxWorkbench";
import { FoxApprovalCard } from "./FoxApprovalCard";
import { formatFoxStatusLine } from "./FoxPresenceSection";
import { FoxBriefingCard } from "./FoxBriefingCard";
import { FoxFleetStrip } from "./FoxFleetStrip";
import { FoxInboxStrip } from "./FoxInboxStrip";
import { FoxPrimaryHeader } from "./FoxPrimaryHeader";
import { FoxArtifactsPanel, FoxLivePanel, FoxProjectsPanel, FoxTasksPanel } from "./FoxRightWorkbench";
import { FoxTeamPanel } from "./FoxTeamPanel";
import { FoxTopbarRoster } from "./FoxTopbarRoster";
import { FoxBrainPanel } from "./FoxBrainPanel";
import { FoxSidebarPanel, type FoxSidebarThreadSummary } from "./FoxSidebarPanel";
import { useHostRows } from "@/hooks/useHostRows";
import { LocalDaemonBanner } from "./LocalDaemonBanner";
import { OmpAgentDiscoveryBanner } from "./OmpAgentDiscoveryBanner";
import { hostName, isLocalRow } from "./host-status";
import { clearDraft } from "@/lib/draft-store";
import { useNotifications } from "@/hooks/useNotifications";
import {
  APP_UPDATE_COMPLETED_RELOAD_MS,
  APP_UPDATE_POLL_MS,
  APP_UPDATE_PREPARING_MIN_MS,
  APP_UPDATE_STOPPING_POLL_MS,
  APP_UPDATE_TIMEOUT_MS,
  APP_UPDATE_VISIBLE_STAGE_MIN_MS,
  AppUpdateTransportError,
  COMPLETED_APP_UPDATE_KEY,
  DISMISSED_APP_UPDATE_KEY,
  commitAppUpdate,
  fetchAppUpdateJson,
  isAwaitingAppUpdateApproval,
  isExactLegacyTargetCompletion,
  isStaleAppUpdatePlanError,
  prepareAppUpdate,
  readDismissedVersion,
  rememberDismissedVersion,
  sanitizeAppUpdateError,
  waitForAppUpdateDwell,
} from "./AppShell-app-update";
import {
  PanelLoadingFallback,
  RIGHT_PANEL_MIN_WIDTH,
  RIGHT_PANEL_WIDTH_STORAGE_KEY,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_WIDTH_STORAGE_KEY,
  clampRightPanelWidthForViewport,
  clampSidebarWidth,
  computeShellColumns,
  loadRightPanelWidth,
  loadSidebarWidth,
  projectLabel,
  WorkspaceState,
  type RightPanelMode,
} from "./AppShell-layout";
import type { CrossSessionHostToolCall, ManagedProject, SessionInfo, SessionTreeNode } from "@/lib/types";
import { runHostTool } from "@/hooks/useAgentSession-stream";
import { sendAgentCommand } from "@/lib/agent-client";
import { openEventStream } from "@/lib/event-stream";
import { randomUUID } from "@/lib/random-uuid";
import type { ChatInputHandle } from "./ChatInput";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { SettingsTab } from "./SettingsTabs";
import { SettingsConfig } from "./SettingsConfig";
import {
  AppUpdateDialog,
  getAppUpdateStageIndex,
  getNextAppUpdateStage,
  getMonotonicAppUpdateStage,
  type AppUpdateInfo,
  type AppUpdatePhase,
  type AppUpdatePlanStatus,
  type AppUpdateStage,
} from "./AppUpdateDialog";
import type { UpgradeApproval, UpgradePlan } from "@/lib/upgrade-types";
import { UpdateToastBody } from "./UpdateToast";
import { publishSessionsChanged } from "@/lib/session-change-bus";
// The settings shell is part of the app bundle so opening it does not fetch or compile a modal chunk. The right panel (viewer included) is a separate chunk, preloaded on the first pointerdown or keydown and mounted on first open.
// No loading placeholder: it would take the panel's place in the layout (on
// phones, squeezing out the chat) for a frame even when the code is cached.
const RightPanel = dynamic(() => import("./RightPanel").then((m) => m.RightPanel), {
  loading: () => null,
});

const TOOL_CALLS_COLLAPSED_STORAGE_KEY = "omp-web:tool-calls-collapsed";
const HIDE_TOOL_ACTIVITY_STORAGE_KEY = "omp-web:hide-tool-activity";
const NEVER_FOLD_ACTIVITY_STORAGE_KEY = "omp-web:never-fold-activity";
const SHOW_TOOL_CALLS_UNFOLDED_STORAGE_KEY = "omp-web:show-tool-calls-unfolded";
// Off by default, so the transcript keeps collapsing reasoning until asked.
const EXPAND_THINKING_STORAGE_KEY = "omp-web:expand-thinking";
const NATIVE_SELECT_ALL_STORAGE_KEY = "omp-web:scope-native-select-all";
const OPEN_URL_AUTOMATICALLY_STORAGE_KEY = "omp-web:open-url-automatically";


const SESSION_TABS_STORAGE_KEY = `omp-web:session-tabs:${pairedServerId() ?? "local"}`;

/** Tabs the user left open, restored across reloads; validated, never trusted blindly. */
function loadSessionTabs(): SessionTab[] {
  try {
    const raw = window.localStorage.getItem(SESSION_TABS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is SessionTab => typeof entry === "object" && entry !== null
      && typeof (entry as SessionTab).id === "string" && (entry as SessionTab).id.length > 0
      && ((entry as SessionTab).hostId === undefined || typeof (entry as SessionTab).hostId === "string"));
  } catch {
    return [];
  }
}


type AutoNameStatus =
  | { kind: "idle" }
  | { kind: "naming" }
  | { kind: "success" }
  | { kind: "error"; message: string };
type TimerHandle = NodeJS.Timeout;

interface FoxTakeOverReturn {
  returnKind: "primary" | "mission";
  missionId: string | null;
  returnTitle: string;
  returnSessionId: string | null;
  returnHostId: string;
  workerSessionId: string;
  workerHostId: string;
  workerName: string;
}

const EMPTY_FOX_CUSTOM_TABS: RightPanelCustomTab[] = [];

export function AppShell({ appName }: { appName: string }) {
  // Keep system colors in sync even before Settings or the command palette mounts.
  useTheme();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [initialNavigation] = useState(() => getInitialNavigation(searchParams));
  const { t, locale } = useI18n();
  const isMobile = useIsMobile();
  const isCompactOverlay = useIsCompactOverlay();
  const [selectedSession, setSelectedSession] = useState<SessionInfo | null>(null);
  const currentNavigation = useMemo(() => getInitialNavigation(searchParams), [searchParams]);
  const childId = selectedSession && initialSessionMatches(selectedSession, currentNavigation) ? currentNavigation.subagentId : undefined;
  // Sessions opened in tabs above the chat: every visited session joins, in
  // visit order; closing a tab only forgets it here, never deletes it.
  const [openSessionTabs, setOpenSessionTabs] = useState<SessionTab[]>(() => loadSessionTabs());
  useEffect(() => {
    try {
      window.localStorage.setItem(SESSION_TABS_STORAGE_KEY, JSON.stringify(openSessionTabs));
    } catch {
      // Tabs still work for this page load without persistence.
    }
  }, [openSessionTabs]);
  useEffect(() => {
    const id = selectedSession?.id;
    if (!id) return;
    const hostId = selectedSession?.hostId;
    setOpenSessionTabs((prev) => {
      if (prev.some((tab) => tab.id === id && (tab.hostId ?? "local") === (hostId ?? "local"))) return prev;
      return [...prev, { id, ...(hostId ? { hostId } : {}) }];
    });
  }, [selectedSession?.id, selectedSession?.hostId]);
  // The transient identity belongs to one intentional new chat, not one request attempt.
  const [newSessionCwd, setNewSessionCwd] = useState<string | null>(null);
  // Host of newSessionCwd; undefined is this machine. Every host-aware state
  // here uses that form (see remoteHostId).
  const [newSessionHostId, setNewSessionHostId] = useState<string | undefined>(undefined);
  const [newSessionCreation, setNewSessionCreation] = useState<{ id?: string; initialization?: string }>({});
  const newSessionCreationId = newSessionCreation.id;
  const blankSessionsRef = useRef<Map<string, BlankSessionEntry>>(new Map());
  const workspaceSwitchVersionRef = useRef(0);
  const [newSessionPoolProject, setNewSessionPoolProject] = useState<ManagedProject | null>(null);
  const [activeCwd, setActiveCwd] = useState<string | null>(null);
  const [activeHostId, setActiveHostId] = useState<string | undefined>(undefined);
  const [activePoolProject, setActivePoolProject] = useState<ManagedProject | null>(null);
  const [workspaceOptions, setWorkspaceOptions] = useState<{ projects: ManagedProject[]; selectedProject: string | null; cwd: string | null; hostId: string; ready: boolean }>({ projects: [], selectedProject: null, cwd: null, hostId: LOCAL_HOST_ID, ready: false });
  const effectivePoolProject = selectedSession ? null : newSessionPoolProject ?? activePoolProject;
  const effectiveNewSessionCwd = effectivePoolProject ? null : newSessionCwd ?? (selectedSession === null && activeCwd ? activeCwd : null);
  const newSessionHost = effectivePoolProject ? undefined : newSessionCwd !== null ? newSessionHostId : activeHostId;
  const currentHostId = selectedSession ? remoteHostId(selectedSession.hostId) : newSessionCwd !== null ? newSessionHostId : activeHostId;
  const remoteHost = currentHostId !== undefined;
  const workspaceHostId = currentHostId ?? LOCAL_HOST_ID;
  const currentBlankTargetKey = selectedSession === null
    ? blankSessionTargetKey({
        cwd: effectiveNewSessionCwd,
        hostId: newSessionHost,
        poolId: effectivePoolProject?.poolId,
        projectId: effectivePoolProject?.projectId,
      })
    : null;
  const rightPanelKey = rightPanelSessionKey({
    hostId: workspaceHostId,
    sessionId: selectedSession?.id ?? null,
    blankKey: currentBlankTargetKey,
  });
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [addProjectHostId, setAddProjectHostId] = useState<string>(LOCAL_HOST_ID);
  const pendingFoxMissionIdRef = useRef<string | null>(null);
  const updateFoxMissionSessionRef = useRef<((missionId: string, sessionId: string, cwd?: string) => void) | null>(null);
  const rebindMovedFoxMissionRef = useRef<((oldId: string, newId: string) => void) | null>(null);
  const [primaryFoxMode, setPrimaryFoxMode] = useState(false);
  const pendingPrimaryFoxRef = useRef(false);
  const bindPrimaryFoxSessionRef = useRef<((input: { sessionId: string | null; hostId?: string; cwd?: string | null; resetEpoch?: boolean }) => void) | null>(null);
  const rebindMovedPrimaryFoxRef = useRef<((oldId: string, newId: string) => void) | null>(null);
  const primaryFoxTargetRef = useRef<{ sessionId: string | null; hostId: string }>({ sessionId: null, hostId: LOCAL_HOST_ID });
  const primaryShellRef = useRef<HTMLDivElement>(null);
  const initialFoxLandedRef = useRef(false);
  const handleOpenPrimaryFoxRef = useRef<(() => Promise<void>) | null>(null);
  const isViewingPrimaryFoxRef = useRef(false);
  const foxWorkspaceDirRef = useRef<string | null>(null);
  const closeFoxOverlaysRef = useRef<(() => void) | null>(null);
  const [activeFoxMissionId, setActiveFoxMissionId] = useState<string | null>(null);
  const [settledFoxApprovals, setSettledFoxApprovals] = useState<FoxApprovalRequest[]>([]);
  const [takeOverReturn, setTakeOverReturn] = useState<FoxTakeOverReturn | null>(null);
  const openAddProject = useCallback((open: boolean, hostId: string = LOCAL_HOST_ID) => {
    setAddProjectHostId(hostId);
    setAddProjectOpen(open);
  }, []);
  const { hosts, pools, poolsLoaded } = useHostRows();
  const handleWorkspaceOptionsChange = useCallback((projects: ManagedProject[], selectedProject: string | null, cwd: string | null, hostId: string, ready = true) => {
    setWorkspaceOptions({ projects, selectedProject, cwd, hostId, ready });
  }, []);
  const [initialCwdStatus, setInitialCwdStatus] = useState<"idle" | "validating" | "ready" | "error">(
    () => initialNavigation.requestedCwd ? "validating" : "idle",
  );
  const [initialCwdError, setInitialCwdError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [sessionKey, setSessionKey] = useState(0);
  const [explorerRefreshKey, setExplorerRefreshKey] = useState(0);
  const [explorerRefreshing, setExplorerRefreshing] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const settingsSearchClearRef = useRef<(() => boolean) | null>(null);
  const settingsModalRef = useModalDialog<HTMLDivElement>({
    active: Boolean(settingsTab),
    onClose: () => {
      if (settingsSearchClearRef.current?.()) return;
      setSettingsTab(null);
    },
  });
  const [viewportWidth, setViewportWidth] = useState<number>(() => (typeof window === "undefined" ? 1440 : Math.round(window.innerWidth)));
  useEffect(() => {
    const measure = () => {
      const raw = getComputedStyle(document.documentElement).getPropertyValue("--ui-scale");
      const scale = Number.parseFloat(raw);
      const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
      setViewportWidth(Math.round(window.innerWidth / s));
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = new MutationObserver(measure);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-ui-scale", "style"] });
    return () => {
      window.removeEventListener("resize", measure);
      observer.disconnect();
    };
  }, []);
  const [modelsRefreshKey, setModelsRefreshKey] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarManualOverride, setSidebarManualOverride] = useState(false);

  // Per-(hostId, sessionId) persisted right-panel state.
  const [rightPanelStore, setRightPanelStore] = useState<RightPanelStore>(() => emptyRightPanelStore());
  const rightPanelStoreRef = useRef<RightPanelStore>(rightPanelStore);
  rightPanelStoreRef.current = rightPanelStore;
  const rightPanelKeyRef = useRef<string>(rightPanelKey);
  rightPanelKeyRef.current = rightPanelKey;
  useEffect(() => {
    const loaded = loadRightPanelStore();
    rightPanelStoreRef.current = loaded;
    setRightPanelStore(loaded);
  }, []);
  const currentRightPanel = useMemo(
    () => getSessionRightPanelState(rightPanelStore, rightPanelKey),
    [rightPanelStore, rightPanelKey],
  );
  const fileTabs = currentRightPanel.tabs;
  const activeFileTabId = currentRightPanel.activeTabId;
  const rightView = currentRightPanel.rightView;
  const rightPanelOpen = currentRightPanel.open;
  const rightPanelMode = currentRightPanel.mode;
  const companionTreeOpen = currentRightPanel.companionTreeOpen;
  const companionTreeWidth = currentRightPanel.companionTreeWidth;

  const updateCurrentRightPanel = useCallback(
    (updater: (current: SessionRightPanelState) => SessionRightPanelState) => {
      const targetKey = rightPanelKeyRef.current;
      const baseStore = rightPanelStoreRef.current;
      const current = getSessionRightPanelState(baseStore, targetKey);
      const next = updater(current);
      if (next === current) return;
      const updatedStore = upsertSessionRightPanelState(baseStore, targetKey, next);
      rightPanelStoreRef.current = updatedStore;
      saveRightPanelStore(updatedStore);
      setRightPanelStore(updatedStore);
    },
    [],
  );

  const setRightPanelOpen = useCallback(
    (value: boolean | ((prev: boolean) => boolean)) => {
      updateCurrentRightPanel((current) => {
        const nextOpen = typeof value === "function" ? value(current.open) : value;
        return nextOpen === current.open ? current : { ...current, open: nextOpen };
      });
    },
    [updateCurrentRightPanel],
  );

  const setRightView = useCallback(
    (value: RightPanelView | ((prev: RightPanelView) => RightPanelView)) => {
      updateCurrentRightPanel((current) => {
        const nextView = typeof value === "function" ? value(current.rightView) : value;
        return nextView === current.rightView ? current : { ...current, rightView: nextView };
      });
    },
    [updateCurrentRightPanel],
  );

  const setRightPanelMode = useCallback(
    (value: RightPanelMode | ((prev: RightPanelMode) => RightPanelMode)) => {
      updateCurrentRightPanel((current) => {
        const nextMode = typeof value === "function" ? value(current.mode) : value;
        return nextMode === current.mode ? current : { ...current, mode: nextMode };
      });
    },
    [updateCurrentRightPanel],
  );

  const [revealFlash, setRevealFlash] = useState<{ tabId: string; nonce: number } | null>(null);
  const resourceNonceRef = useRef(0);
  const [liveSubagentSnapshot, setLiveSubagentSnapshot] = useState<RightPanelSubagentSnapshot | null>(null);
  const openChild = useMemo(() => childId
    ? agentLinkTarget([childId], liveSubagentSnapshot && liveSubagentSnapshot.sessionId === selectedSession?.id ? liveSubagentSnapshot.subagents : [])
    : undefined, [childId, liveSubagentSnapshot, selectedSession?.id]);
  const desktopSidebarCollapsedRef = useRef(false);
  const [mobileSidebarReady, setMobileSidebarReady] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState<number>(SIDEBAR_DEFAULT_WIDTH);
  const [toolCallsDefaultCollapsed, setToolCallsDefaultCollapsed] = useState(true);
  const [hideToolActivity, setHideToolActivity] = useState(true);
  const [neverFoldActivity, setNeverFoldActivity] = useState(false);
  const [showToolCallsUnfolded, setShowToolCallsUnfolded] = useState(false);
  // "Expand thinking blocks by default" — like the tool-call preference, a
  // UI-only behavior, so it lives in localStorage rather than omp's config.
  const [expandThinkingByDefault, setExpandThinkingByDefault] = useState(false);
  const [hideThinkingBlock, setHideThinkingBlock] = useState(false);
  // Global omp `advisor.enabled`: brand-new chats start with Advisor on.
  const [advisorDefault, setAdvisorDefault] = useState(false);
  useEffect(() => {
    // omp's own setting, so the transcript hides thinking when the TUI does.
    // Re-read on focus: the TUI or another tab may have changed it.
    const load = () => {
      fetch("/api/omp-settings")
        .then((response) => (response.ok ? response.json() : null))
        .then((data: { settings?: { hideThinkingBlock?: boolean; advisor?: { enabled?: boolean } } } | null) => { if (data) { setHideThinkingBlock(data.settings?.hideThinkingBlock === true); setAdvisorDefault(data.settings?.advisor?.enabled === true); } })
        .catch(() => {});
    };
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);
  const [scopeNativeSelectAll, setScopeNativeSelectAll] = useState(false);
  const [openUrlAutomatically, setOpenUrlAutomatically] = useState(false);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  // Active drag handlers so an unmount mid-drag can detach them.
  const sidebarResizeHandlersRef = useRef<{ onMove: (ev: MouseEvent) => void; onUp: () => void } | null>(null);
  const [closeOverlay, setCloseOverlay] = useState<(() => void) | null>(null);
  const registerOverlayBack = useCallback((close: (() => void) | null) => setCloseOverlay(() => close), []);
  // DOM element + live width during a drag (see handleSidebarResizeStart).
  const sidebarContainerRef = useModalDialog<HTMLElement>({
    onClose: closeOverlay ?? (() => setSidebarOpen(false)),
    active: isMobile && mobileSidebarReady && sidebarOpen && !settingsTab,
  });
  const pendingSidebarWidthRef = useRef<number>(SIDEBAR_DEFAULT_WIDTH);
  useEffect(() => {
    setSidebarWidth(loadSidebarWidth());
    try {
      setToolCallsDefaultCollapsed(window.localStorage.getItem(TOOL_CALLS_COLLAPSED_STORAGE_KEY) !== "false");
      setHideToolActivity(window.localStorage.getItem(HIDE_TOOL_ACTIVITY_STORAGE_KEY) !== "false");
      setNeverFoldActivity(window.localStorage.getItem(NEVER_FOLD_ACTIVITY_STORAGE_KEY) === "true");
      setShowToolCallsUnfolded(window.localStorage.getItem(SHOW_TOOL_CALLS_UNFOLDED_STORAGE_KEY) === "true");
      setExpandThinkingByDefault(window.localStorage.getItem(EXPAND_THINKING_STORAGE_KEY) === "true");
      setScopeNativeSelectAll(window.localStorage.getItem(NATIVE_SELECT_ALL_STORAGE_KEY) === "true");
      setOpenUrlAutomatically(window.localStorage.getItem(OPEN_URL_AUTOMATICALLY_STORAGE_KEY) === "true");
    } catch {
      // Keep the compact default when storage is unavailable.
    }
  }, []);
  const handleToolCallsDefaultCollapsedChange = useCallback((collapsed: boolean) => {
    setToolCallsDefaultCollapsed(collapsed);
    try {
      window.localStorage.setItem(TOOL_CALLS_COLLAPSED_STORAGE_KEY, String(collapsed));
    } catch {
      // The preference still applies for this page load.
    }
  }, []);
  const handleHideToolActivityChange = useCallback((hide: boolean) => {
    setHideToolActivity(hide);
    try {
      window.localStorage.setItem(HIDE_TOOL_ACTIVITY_STORAGE_KEY, String(hide));
    } catch {
      // The preference still applies for this page load.
    }
  }, []);
  const handleNeverFoldActivityChange = useCallback((never: boolean) => {
    setNeverFoldActivity(never);
    try {
      window.localStorage.setItem(NEVER_FOLD_ACTIVITY_STORAGE_KEY, String(never));
    } catch {
      // The preference still applies for this page load.
    }
  }, []);
  const handleShowToolCallsUnfoldedChange = useCallback((show: boolean) => {
    setShowToolCallsUnfolded(show);
    try {
      window.localStorage.setItem(SHOW_TOOL_CALLS_UNFOLDED_STORAGE_KEY, String(show));
    } catch {
      // The preference still applies for this page load.
    }
  }, []);
  const handleExpandThinkingByDefaultChange = useCallback((expand: boolean) => {
    setExpandThinkingByDefault(expand);
    try {
      window.localStorage.setItem(EXPAND_THINKING_STORAGE_KEY, String(expand));
    } catch {
      // The preference still applies for this page load.
    }
  }, []);
  const handleScopeNativeSelectAllChange = useCallback((enabled: boolean) => {
    setScopeNativeSelectAll(enabled);
    try {
      window.localStorage.setItem(NATIVE_SELECT_ALL_STORAGE_KEY, String(enabled));
    } catch {
      // The preference still applies for this page load.
    }
  }, []);
  const handleOpenUrlAutomaticallyChange = useCallback((enabled: boolean) => {
    setOpenUrlAutomatically(enabled);
    try {
      window.localStorage.setItem(OPEN_URL_AUTOMATICALLY_STORAGE_KEY, String(enabled));
    } catch {
      // The preference still applies for this page load.
    }
  }, []);
  // Persist the committed width (after each change; skipped mid-drag, then
  // written once the drag ends). The first run is skipped so the mount-time
  // default cannot overwrite the stored width before it is loaded.
  const sidebarWidthMountedRef = useRef(false);
  useEffect(() => {
    if (!sidebarWidthMountedRef.current) {
      sidebarWidthMountedRef.current = true;
      return;
    }
    if (sidebarResizing) return;
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth));
    } catch {
      // ignore storage quota / privacy-mode errors
    }
  }, [sidebarWidth, sidebarResizing]);
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null);
  const [appUpdateDialogOpen, setAppUpdateDialogOpen] = useState(false);
  const [appUpdatePhase, setAppUpdatePhase] = useState<AppUpdatePhase>("idle");
  const [appUpdateError, setAppUpdateError] = useState<string | null>(null);
  const appUpdateAttemptRef = useRef<string | null>(null);
  const appUpdateStartInFlightRef = useRef(false);
  const appUpdateCompletingRef = useRef(false);
  const [appUpdateVisibleStage, setAppUpdateVisibleStage] = useState<AppUpdateStage | undefined>();
  const appUpdateVisibleStageRef = useRef<AppUpdateStage | undefined>(undefined);
  const appUpdateVisibleStageStartedAtRef = useRef<number | null>(null);
  const appUpdateCommittedAttemptRef = useRef<string | null>(null);
  const appUpdateRecoveryCommitAttemptRef = useRef<string | null>(null);
  const appUpdateStageFlowRef = useRef(0);
  const appUpdateAcknowledgementsRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const appUpdateStalledRef = useRef<{ attemptId: string; targetVersion: string } | null>(null);
  // A prepared plan is only a proposal; `appUpdateApprovalRef` is set solely by an explicit user approval.
  const [appUpdatePlan, setAppUpdatePlan] = useState<UpgradePlan | null>(null);
  const [appUpdatePlanStatus, setAppUpdatePlanStatus] = useState<AppUpdatePlanStatus>("idle");
  const appUpdatePlanRequestRef = useRef<number | null>(null);
  const appUpdatePlanSeqRef = useRef(0);
  const appUpdatePlanAttemptRef = useRef<{ attemptId: string; targetVersion: string } | null>(null);
  const appUpdateApprovalRef = useRef<{ attemptId: string; approval: UpgradeApproval } | null>(null);
  const discardAppUpdatePlan = useCallback(() => {
    appUpdatePlanRequestRef.current = null;
    appUpdatePlanAttemptRef.current = null;
    appUpdateApprovalRef.current = null;
    setAppUpdatePlan(null);
    setAppUpdatePlanStatus("idle");
  }, []);
  const advanceAppUpdateVisibleStage = useCallback((next: AppUpdateStage) => {
    const visible = getMonotonicAppUpdateStage(appUpdateVisibleStageRef.current, next);
    if (visible === appUpdateVisibleStageRef.current) return;
    appUpdateVisibleStageRef.current = visible;
    appUpdateVisibleStageStartedAtRef.current = Date.now();
    setAppUpdateVisibleStage(visible);
  }, []);
  const resetAppUpdateVisibleStage = useCallback(() => {
    appUpdateVisibleStageRef.current = undefined;
    appUpdateStageFlowRef.current += 1;
    appUpdateVisibleStageStartedAtRef.current = null;
    appUpdateCommittedAttemptRef.current = null;
    appUpdateRecoveryCommitAttemptRef.current = null;
    setAppUpdateVisibleStage(undefined);
    setAppUpdate((current) => current?.appUpdateDrain
      ? { ...current, appUpdateDrain: undefined }
      : current);
  }, []);
  const showAppUpdateStagesThrough = useCallback(async (target: AppUpdateStage) => {
    const stageFlow = appUpdateStageFlowRef.current;
    const targetIndex = getAppUpdateStageIndex(target);
    if (appUpdateVisibleStageRef.current === undefined) {
      advanceAppUpdateVisibleStage(target);
      return;
    }
    while (true) {
      const current = appUpdateVisibleStageRef.current;
      if (current === undefined || getAppUpdateStageIndex(current) >= targetIndex) return;
      await waitForAppUpdateDwell(
        appUpdateVisibleStageStartedAtRef.current,
        current === "preparing" ? APP_UPDATE_PREPARING_MIN_MS : APP_UPDATE_VISIBLE_STAGE_MIN_MS,
      );
      if (appUpdateStageFlowRef.current !== stageFlow) return;
      const latest = appUpdateVisibleStageRef.current;
      if (latest === undefined || getAppUpdateStageIndex(latest) >= targetIndex) return;
      const next = getNextAppUpdateStage(latest);
      if (next === undefined) return;
      advanceAppUpdateVisibleStage(next);
    }
  }, [advanceAppUpdateVisibleStage]);
  // On mobile the sidebar is an overlay drawer; hide it by default so the chat
  // is visible on load. Runs once the breakpoint resolves after hydration.
  useEffect(() => {
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);
  useEffect(() => {
    setMobileSidebarReady(true);
  }, []);
  // Chrome does not blur a focused descendant when a subtree becomes
  // aria-hidden + inert (e.g. tapping a session button closes the mobile
  // drawer), which leaves focus trapped where assistive tech cannot see it.
  // Blur synchronously in the same commit so the AX tree never observes a
  // focused element inside the hidden sidebar.
  useLayoutEffect(() => {
    if (sidebarOpen || !mobileSidebarReady) return;
    const container = sidebarContainerRef.current;
    const active = document.activeElement;
    if (container && active instanceof HTMLElement && container.contains(active)) {
      active.blur();
    }
  }, [sidebarOpen, mobileSidebarReady, sidebarContainerRef]);
  const refreshAppUpdate = useCallback(async (force = false, autoOpen = false): Promise<AppUpdateInfo | null> => {
    const data = await fetchAppUpdateJson<AppUpdateInfo>(
      force ? "/api/app-update?force=1" : "/api/app-update",
      { cache: "no-store" },
    );
    if (
      autoOpen
      && (appUpdateStartInFlightRef.current || appUpdateAttemptRef.current !== null || appUpdateCompletingRef.current)
    ) return null;

    setAppUpdate(data);

    // A paired server's upgrade is managed in Settings. Opening a client must not prepare it.
    if (autoOpen && !pairedServerId() && (!data.selfUpdateStatus || isAwaitingAppUpdateApproval(data)) && data.updateAvailable && data.availableVersion) {
      if (data.selfUpdateSupported === true) {
        if (readDismissedVersion(DISMISSED_APP_UPDATE_KEY) !== data.availableVersion) {
          setAppUpdatePhase("idle");
          setAppUpdateError(null);
          setAppUpdateDialogOpen(true);
        }
      } else {
        const version = data.availableVersion;
        if (readDismissedVersion(DISMISSED_APP_UPDATE_KEY) === version) return data;
        // The compiled binary updates by download: its target is the release page, and there is nothing to run here.
        const binary = data.installMethod === "binary";
        toast.info(
          translate("appShell.appUpdateAvailable"),
          <UpdateToastBody
            currentVersion={data.currentVersion}
            availableVersion={version}
            target={data.updateCommand || "npm install -g foxnio"}
            link={binary}
            action={binary ? undefined : {
              label: translate("settingsConfig.appUpdateAction"),
              onClick: () => {
                setSettingsTab("system");
                toast.close(`app-update-available:${version}`);
              },
            }}
          />,
          { id: `app-update-available:${version}`, timeout: 0, onClose: () => rememberDismissedVersion(DISMISSED_APP_UPDATE_KEY, version) }
        );
      }
    }
    return data;
  }, []);

  const acknowledgeAppUpdate = useCallback((attemptId: string): Promise<boolean> => {
    const existing = appUpdateAcknowledgementsRef.current.get(attemptId);
    if (existing) return existing;
    const request = (async () => {
      try {
        const response = await fetch("/api/app-update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "acknowledge", attemptId }),
        });
        return response.ok;
      } catch {
        return false;
      }
    })();
    appUpdateAcknowledgementsRef.current.set(attemptId, request);
    void request.then((acknowledged) => {
      if (!acknowledged && appUpdateAcknowledgementsRef.current.get(attemptId) === request) {
        appUpdateAcknowledgementsRef.current.delete(attemptId);
      }
    });
    return request;
  }, []);

  const showAppUpdateFailure = useCallback((error: unknown) => {
    appUpdateAttemptRef.current = null;
    appUpdateStartInFlightRef.current = false;
    appUpdateCommittedAttemptRef.current = null;
    setAppUpdateError(sanitizeAppUpdateError(error) || null);
    setAppUpdatePhase("failed");
    appUpdateStageFlowRef.current += 1;
    setAppUpdateDialogOpen(true);
  }, []);

  const reviewChangedAppUpdatePlan = useCallback(() => {
    appUpdateAttemptRef.current = null;
    appUpdateStartInFlightRef.current = false;
    resetAppUpdateVisibleStage();
    discardAppUpdatePlan();
    setAppUpdateError(t("appUpdateDialog.planChanged"));
    setAppUpdatePhase("idle");
  }, [discardAppUpdatePlan, resetAppUpdateVisibleStage, t]);

  const submitAppUpdateCommit = useCallback((attemptId: string, approval: UpgradeApproval) => {
    void commitAppUpdate(attemptId, approval).then(() => {
      if (appUpdateAttemptRef.current === attemptId) {
        appUpdateCommittedAttemptRef.current = attemptId;
      }
    }).catch((error) => {
      if (error instanceof AppUpdateTransportError) {
        if (appUpdateRecoveryCommitAttemptRef.current === attemptId) {
          appUpdateRecoveryCommitAttemptRef.current = null;
        }
        return;
      }
      if (appUpdateAttemptRef.current !== attemptId) return;
      // The plan or hosts changed after approval: show a fresh plan; the old approval is never reused.
      if (isStaleAppUpdatePlanError(error)) {
        reviewChangedAppUpdatePlan();
        return;
      }
      showAppUpdateFailure(error);
    });
  }, [reviewChangedAppUpdatePlan, showAppUpdateFailure]);

  const recoverPreparedAppUpdate = useCallback((data: AppUpdateInfo, attemptId: string) => {
    const status = data.selfUpdateStatus;
    if (
      status?.attemptId !== attemptId
      || status.state !== "prepared"
      || (status.stage !== "preparing" && status.stage !== "stopping")
    ) return;
    // Only a recorded approval may be redelivered; an unapproved prepared attempt stays a proposal.
    const recorded = appUpdateApprovalRef.current?.attemptId === attemptId ? appUpdateApprovalRef.current.approval : null;
    const approved = data.upgradePlan?.approved;
    const approval = recorded ?? (approved && data.upgradePlan ? { planId: data.upgradePlan.id, force: approved.force } : null);
    if (!approval) return;
    if (appUpdateRecoveryCommitAttemptRef.current === attemptId) return;
    appUpdateRecoveryCommitAttemptRef.current = attemptId;
    submitAppUpdateCommit(attemptId, approval);
  }, [submitAppUpdateCommit]);

  const completeAppUpdate = useCallback(async (targetVersion: string) => {
    if (appUpdateCompletingRef.current) return;
    appUpdateCompletingRef.current = true;
    appUpdateAttemptRef.current = null;
    appUpdateCommittedAttemptRef.current = null;
    appUpdateStartInFlightRef.current = false;
    await showAppUpdateStagesThrough("finalizing");
    await waitForAppUpdateDwell(appUpdateVisibleStageStartedAtRef.current, APP_UPDATE_VISIBLE_STAGE_MIN_MS);
    setAppUpdateError(null);
    setAppUpdatePhase("completed");
    setAppUpdateDialogOpen(true);
    try {
      window.sessionStorage.setItem(COMPLETED_APP_UPDATE_KEY, JSON.stringify({ version: targetVersion }));
    } catch {}
    await new Promise<void>((resolve) => window.setTimeout(resolve, APP_UPDATE_COMPLETED_RELOAD_MS));
    appUpdateRecoveryCommitAttemptRef.current = null;
    window.location.reload();
  }, [showAppUpdateStagesThrough]);

  const handleTerminalAppUpdate = useCallback(async (
    data: AppUpdateInfo,
    attemptId: string,
    targetVersion: string,
  ): Promise<boolean> => {
    const status = data.selfUpdateStatus;
    if (status?.attemptId !== attemptId || status.cleanupReady !== true) return false;
    if (status.state === "failed") {
      if (!await acknowledgeAppUpdate(attemptId)) return false;
      showAppUpdateFailure(status.error);
      return true;
    }
    if (status.state === "succeeded" && data.currentVersion === targetVersion) {
      if (!await acknowledgeAppUpdate(attemptId)) return false;
      await completeAppUpdate(targetVersion);
      return true;
    }
    return false;
  }, [acknowledgeAppUpdate, completeAppUpdate, showAppUpdateFailure]);

  const monitorAppUpdate = useCallback(async (attemptId: string, targetVersion: string) => {
    if (appUpdateAttemptRef.current === attemptId) return;
    appUpdateAttemptRef.current = attemptId;
    const deadline = Date.now() + APP_UPDATE_TIMEOUT_MS;
    while (appUpdateAttemptRef.current === attemptId && Date.now() < deadline) {
      await new Promise<void>((resolve) => window.setTimeout(
        resolve,
        appUpdateVisibleStageRef.current === "stopping" ? APP_UPDATE_STOPPING_POLL_MS : APP_UPDATE_POLL_MS,
      ));
      try {
        const data = await refreshAppUpdate();
        if (!data) continue;
        const status = data.selfUpdateStatus;
        if (status?.attemptId === attemptId && status.stage !== undefined) {
          if (status.stage !== "preparing") appUpdateCommittedAttemptRef.current = attemptId;
          await showAppUpdateStagesThrough(status.stage);
        }
        recoverPreparedAppUpdate(data, attemptId);
        if (await handleTerminalAppUpdate(data, attemptId, targetVersion)) return;
        if (isExactLegacyTargetCompletion(data, targetVersion)) {
          // Legacy targets do not expose the status/acknowledge contract. Exact
          // version equality is the completion proof; updater artifacts expire
          // through the backend's terminal-status TTL instead of UI cleanup.
          await completeAppUpdate(targetVersion);
          return;
        }
      } catch (error) {
        if (error instanceof AppUpdateTransportError) {
          if (appUpdateCommittedAttemptRef.current === attemptId) {
            advanceAppUpdateVisibleStage("installing");
          }
          // Connection failures are expected after commit while the server is offline.
          continue;
        }
        showAppUpdateFailure(error);
        return;
      }
    }
    // The backend keeps the update alive past this deadline: report "still running" and let the user re-read status. Never fail, resubmit or force.
    if (appUpdateAttemptRef.current === attemptId) {
      appUpdateStalledRef.current = { attemptId, targetVersion };
      setAppUpdateError(null);
      setAppUpdatePhase("stalled");
    }
  }, [advanceAppUpdateVisibleStage, completeAppUpdate, handleTerminalAppUpdate, recoverPreparedAppUpdate, refreshAppUpdate, showAppUpdateFailure, showAppUpdateStagesThrough]);

  // Reads status again for the same attempt; it submits nothing.
  const checkStalledAppUpdate = useCallback(() => {
    const stalled = appUpdateStalledRef.current;
    if (!stalled) return;
    appUpdateStalledRef.current = null;
    appUpdateAttemptRef.current = null;
    setAppUpdatePhase("restarting");
    void monitorAppUpdate(stalled.attemptId, stalled.targetVersion);
  }, [monitorAppUpdate]);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(COMPLETED_APP_UPDATE_KEY);
      if (raw) {
        const completed = JSON.parse(raw) as { version?: unknown };
        window.sessionStorage.removeItem(COMPLETED_APP_UPDATE_KEY);
        if (typeof completed.version === "string") {
          toast.success(t("appUpdateDialog.completed", { version: completed.version }));
        }
      }
    } catch {}
    void refreshAppUpdate(false, true)
      .then(async (data) => {
        const status = data?.selfUpdateStatus;
        if (!data || !status || isAwaitingAppUpdateApproval(data)) return;
        const recoveredStage = status.stage ?? "stopping";
        const initialStage = recoveredStage === "preparing" ? "preparing" : "stopping";
        if (initialStage === "stopping") appUpdateCommittedAttemptRef.current = status.attemptId;
        advanceAppUpdateVisibleStage(initialStage);
        setAppUpdatePhase(initialStage === "preparing" ? "preparing" : "restarting");
        setAppUpdateDialogOpen(true);
        await showAppUpdateStagesThrough(recoveredStage);
        if (await handleTerminalAppUpdate(data, status.attemptId, status.targetVersion)) return;
        void monitorAppUpdate(status.attemptId, status.targetVersion);
        recoverPreparedAppUpdate(data, status.attemptId);
      })
      .catch(() => {});
  }, [advanceAppUpdateVisibleStage, handleTerminalAppUpdate, monitorAppUpdate, recoverPreparedAppUpdate, refreshAppUpdate, showAppUpdateStagesThrough, t]);

  const proceedWithAppUpdate = useCallback(async (approval: UpgradeApproval) => {
    const prepared = appUpdatePlanAttemptRef.current;
    if (
      appUpdateStartInFlightRef.current
      || appUpdateAttemptRef.current !== null
      || !prepared
      || appUpdatePlan === null
      || approval.planId !== appUpdatePlan.id
      || (appUpdatePlan.requiresForce && !approval.force)
    ) return;
    appUpdateStartInFlightRef.current = true;
    appUpdateCompletingRef.current = false;
    resetAppUpdateVisibleStage();
    appUpdateApprovalRef.current = { attemptId: prepared.attemptId, approval };
    advanceAppUpdateVisibleStage("preparing");
    setAppUpdatePhase("preparing");
    setAppUpdateError(null);
    try {
      submitAppUpdateCommit(prepared.attemptId, approval);
      void monitorAppUpdate(prepared.attemptId, prepared.targetVersion);
      await showAppUpdateStagesThrough("stopping");
      if (appUpdateAttemptRef.current !== prepared.attemptId) return;
      setAppUpdatePhase("restarting");
    } catch (error) {
      showAppUpdateFailure(error);
    }
  }, [advanceAppUpdateVisibleStage, appUpdatePlan, monitorAppUpdate, resetAppUpdateVisibleStage, showAppUpdateFailure, showAppUpdateStagesThrough, submitAppUpdateCommit]);

  // Prepare a plan whenever the dialog is open and idle without one. Preparing never commits.
  useEffect(() => {
    if (!appUpdateDialogOpen || appUpdatePhase !== "idle" || appUpdateStartInFlightRef.current || appUpdateAttemptRef.current !== null || appUpdatePlanStatus !== "idle" || appUpdatePlanRequestRef.current !== null) return;
    const request = ++appUpdatePlanSeqRef.current;
    appUpdatePlanRequestRef.current = request;
    setAppUpdatePlanStatus("loading");
    void prepareAppUpdate().then((prepared) => {
      if (appUpdatePlanRequestRef.current !== request) return;
      appUpdatePlanRequestRef.current = null;
      appUpdatePlanAttemptRef.current = { attemptId: prepared.attemptId, targetVersion: prepared.targetVersion };
      setAppUpdatePlan(prepared.plan);
      setAppUpdatePlanStatus("ready");
    }, (error: unknown) => {
      if (appUpdatePlanRequestRef.current !== request) return;
      appUpdatePlanRequestRef.current = null;
      setAppUpdateError(sanitizeAppUpdateError(error) || null);
      setAppUpdatePlanStatus("failed");
    });
  }, [appUpdateDialogOpen, appUpdatePhase, appUpdatePlanStatus]);

  const dismissAppUpdate = useCallback(() => {
    if (appUpdatePhase === "idle" && appUpdate?.availableVersion) {
      rememberDismissedVersion(DISMISSED_APP_UPDATE_KEY, appUpdate.availableVersion);
      toast.info(t("appUpdateDialog.settingsLater"));
    }
    setAppUpdateDialogOpen(false);
    if (appUpdateStalledRef.current !== null) return;
    setAppUpdatePhase("idle");
    setAppUpdateError(null);
    appUpdateAttemptRef.current = null;
    appUpdateStalledRef.current = null;
    discardAppUpdatePlan();
    resetAppUpdateVisibleStage();
  }, [appUpdate?.availableVersion, appUpdatePhase, discardAppUpdatePlan, resetAppUpdateVisibleStage, t]);

  // Retry after a failure, an expired plan or a failed prepare: always a fresh plan, never a resumed approval.
  const refreshAppUpdatePlan = useCallback(() => {
    appUpdateAttemptRef.current = null;
    appUpdateStartInFlightRef.current = false;
    appUpdateCompletingRef.current = false;
    discardAppUpdatePlan();
    resetAppUpdateVisibleStage();
    setAppUpdateError(null);
    setAppUpdatePhase("idle");
  }, [discardAppUpdatePlan, resetAppUpdateVisibleStage]);

  const requestAppUpdateFromSettings = useCallback(() => {
    setSettingsTab(null);
    if (appUpdateStalledRef.current !== null) {
      checkStalledAppUpdate();
      window.requestAnimationFrame(() => setAppUpdateDialogOpen(true));
      return;
    }
    discardAppUpdatePlan();
    resetAppUpdateVisibleStage();
    setAppUpdateError(null);
    setAppUpdatePhase("idle");
    window.requestAnimationFrame(() => setAppUpdateDialogOpen(true));
  }, [checkStalledAppUpdate, discardAppUpdatePlan, resetAppUpdateVisibleStage]);
  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const topBarRef = useRef<HTMLDivElement>(null);
  const [sessionInfoContainer, setSessionInfoContainer] = useState<HTMLDivElement | null>(null);

  // Branch navigator state — populated by ChatWindow via onBranchDataChange
  const [branchTree, setBranchTree] = useState<SessionTreeNode[]>([]);
  const [branchActiveLeafId, setBranchActiveLeafId] = useState<string | null>(null);
  const branchLeafChangeFnRef = useRef<((leafId: string | null) => void) | null>(null);

  const handleBranchDataChange = useCallback((tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => {
    setBranchTree(tree);
    setBranchActiveLeafId(activeLeafId);
    branchLeafChangeFnRef.current = onLeafChange;
  }, []);

  const handleBranchLeafChange = useCallback((leafId: string | null) => {
    branchLeafChangeFnRef.current?.(leafId);
  }, []);

  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  const [systemPromptLoading, setSystemPromptLoading] = useState(false);
  const systemPromptLoaderRef = useRef<(() => Promise<void>) | null>(null);
  const systemPromptLoadIdRef = useRef(0);
  const systemBtnRef = useRef<HTMLButtonElement>(null);
  const handleSystemPromptChange = useCallback((prompt: string | null) => {
    setSystemPrompt(prompt);
    setSystemPromptLoading(false);
  }, []);

  const handleSystemPromptLoaderChange = useCallback((loader: (() => Promise<void>) | null) => {
    systemPromptLoadIdRef.current += 1;
    systemPromptLoaderRef.current = loader;
    setSystemPromptLoading(false);
  }, []);

  // Session stats (tokens + cost) — populated by ChatWindow, displayed in top bar
  const [sessionStats, setSessionStats] = useState<SessionStatsInfo | null>(null);
  const [autoNameStatus, setAutoNameStatus] = useState<AutoNameStatus>({ kind: "idle" });
  const autoNameTimerRef = useRef<TimerHandle | undefined>(undefined);
  const activeSelectedSessionId = selectedSession?.id ?? null;
  const activeSelectedSessionHostId = selectedSession?.hostId;
  const activeSessionIdRef = useRef<string | null>(activeSelectedSessionId);
  const activeSessionTargetRef = useRef<{ id: string; hostId?: string } | null>(
    activeSelectedSessionId ? { id: activeSelectedSessionId, hostId: activeSelectedSessionHostId } : null,
  );
  const activeSettingsTabRef = useRef(settingsTab);
  const childIdRef = useRef(childId);
  const archiveRetryTimerRef = useRef<TimerHandle | undefined>(undefined);
  useEffect(() => () => clearTimeout(archiveRetryTimerRef.current), []);
  useLayoutEffect(() => {
    activeSessionIdRef.current = activeSelectedSessionId;
    activeSessionTargetRef.current = activeSelectedSessionId ? { id: activeSelectedSessionId, hostId: activeSelectedSessionHostId } : null;
    activeSettingsTabRef.current = settingsTab;
    childIdRef.current = childId;
  }, [activeSelectedSessionId, activeSelectedSessionHostId, settingsTab, childId]);
  const handleSessionStatsChange = useCallback((stats: SessionStatsInfo | null) => {
    setSessionStats(stats);
  }, []);

  useEffect(() => {
    return () => {
      clearTimeout(autoNameTimerRef.current);
    };
  }, []);

  // Single active panel — only one dropdown open at a time
  const [activeTopPanel, setActiveTopPanel] = useState<"branches" | "system" | null>(null);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const sessionMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sessionMenuOpen) return;
    const onMouseDown = (event: MouseEvent) => {
      if (sessionMenuRef.current?.contains(event.target as Node)) return;
      setSessionMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setSessionMenuOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [sessionMenuOpen]);
  const toggleTopPanel = useCallback((panel: "branches" | "system") => {
    if (isMobile) setSidebarOpen(false);
    setActiveTopPanel((cur) => cur === panel ? null : panel);
  }, [isMobile]);

  const handleSystemPromptToggle = useCallback(() => {
    const opening = activeTopPanel !== "system";
    toggleTopPanel("system");
    if (!opening || systemPromptLoading || systemPrompt !== null) return;

    const load = systemPromptLoaderRef.current;
    if (!load) return;
    const loadId = ++systemPromptLoadIdRef.current;
    setSystemPromptLoading(true);
    void load().catch((error) => {
      console.error("Failed to load system prompt:", error);
    }).finally(() => {
      if (systemPromptLoadIdRef.current === loadId) setSystemPromptLoading(false);
    });
  }, [activeTopPanel, systemPrompt, systemPromptLoading, toggleTopPanel]);

  // /session opens the same information panel as the top-bar control.
  const openSessionStatsPanel = useCallback(() => {
    chatInputRef.current?.openContextPanel();
  }, []);

  const handleSidebarToggle = useCallback(() => {
    if (isMobile) {
      setActiveTopPanel(null);
      setSessionMenuOpen(false);
      setSidebarOpen((open) => !open);
      return;
    }
    const currentlyCollapsed = desktopSidebarCollapsedRef.current;
    if (viewportWidth < 1024) {
      if (currentlyCollapsed) {
        setSidebarOpen(true);
        setSidebarManualOverride(true);
      } else {
        setSidebarOpen(false);
        setSidebarManualOverride(false);
      }
    } else {
      setSidebarOpen(currentlyCollapsed);
      setSidebarManualOverride(false);
    }
  }, [isMobile, viewportWidth]);

  const resetSidebarWidth = useCallback(() => {
    setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
  }, []);

  const changeSidebarWidth = useCallback((delta: number) => {
    setSidebarWidth((prev) => clampSidebarWidth(prev + delta));
  }, []);

  const handleSidebarResizeKey = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      changeSidebarWidth(-10);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      changeSidebarWidth(10);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      resetSidebarWidth();
    }
  }, [changeSidebarWidth, resetSidebarWidth]);

  const handleSidebarResizeStart = useCallback((e: React.MouseEvent) => {
    if (isMobile) return;
    e.preventDefault();
    const startX = e.clientX;
    let uiScale = 1;
    try {
      const raw = getComputedStyle(document.documentElement).getPropertyValue("--ui-scale");
      const value = parseFloat(raw);
      if (Number.isFinite(value) && value > 0) uiScale = value;
    } catch {
      // SSR/unavailable: fall back to unscaled math.
    }
    const measuredWidth = sidebarContainerRef.current?.getBoundingClientRect().width;
    const startWidth = measuredWidth ? clampSidebarWidth(measuredWidth / uiScale) : sidebarWidth;
    setSidebarResizing(true);
    const onMove = (ev: MouseEvent) => {
      const next = clampSidebarWidth(startWidth + (ev.clientX - startX) / uiScale);
      // Write the CSS variable straight to the DOM: the flex row follows the
      // pointer without re-rendering the whole AppShell on every mousemove.
      primaryShellRef.current?.style.setProperty("--sidebar-width", `${next}px`);
      sidebarContainerRef.current?.style.setProperty("--sidebar-width", `${next}px`);
      pendingSidebarWidthRef.current = next;
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      sidebarResizeHandlersRef.current = null;
      setSidebarResizing(false);
      // Commit the final width so state and the persisted value agree with
      // what the user actually dragged to.
      setSidebarWidth(pendingSidebarWidthRef.current);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    pendingSidebarWidthRef.current = startWidth;
    sidebarResizeHandlersRef.current = { onMove, onUp };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [isMobile, sidebarWidth, sidebarContainerRef]);

  // If the app unmounts mid-drag, remove the window listeners and restore the
  // body cursor; otherwise the handlers leak and body stays cursor:col-resize.
  useEffect(() => () => {
    const handlers = sidebarResizeHandlersRef.current;
    if (!handlers) return;
    window.removeEventListener("mousemove", handlers.onMove);
    window.removeEventListener("mouseup", handlers.onUp);
    sidebarResizeHandlersRef.current = null;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }, []);

  // If the app unmounts mid-drag, remove the window listeners and restore the
  // body cursor; otherwise the handlers leak and body stays cursor:col-resize.
  useEffect(() => () => {
    const handlers = rightResizeHandlersRef.current;
    if (!handlers) return;
    window.removeEventListener("mousemove", handlers.onMove);
    window.removeEventListener("mouseup", handlers.onUp);
    handlers.cancelFrame();
    rightResizeHandlersRef.current = null;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }, []);


  // Dismiss the topbar dropdowns on outside click or Escape. The Escape
  // handler stops propagation so the global Esc (abort agent) does not fire
  // while a panel is open.
  useEffect(() => {
    // The branch panel manages its own outside-click and Escape dismissal.
    if (!activeTopPanel || activeTopPanel === "branches") return;
    const onPointerDown = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-top-panel]")) return;
      setActiveTopPanel(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setActiveTopPanel(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [activeTopPanel]);

  // Right panel tabs: Empty | Explorer | Git changes | open resource tabs (per-session isolated).
  const closeRightPanel = useCallback(() => {
    setRightPanelOpen(false);
    if (!isCompactOverlay) {
      requestAnimationFrame(() => {
        topBarRef.current?.querySelector<HTMLButtonElement>(".shell-panel-opener")?.focus();
      });
    }
  }, [isCompactOverlay, setRightPanelOpen]);
  const [rightPanelHasOpened, setRightPanelHasOpened] = useState(false);
  const connectionDiagnosticsOn = useConnectionDiagnosticsEnabled();
  // The Connection tab exists only while its setting is on; a selected one falls back to empty.
  useEffect(() => {
    if (!connectionDiagnosticsOn && rightView === "connection") {
      setRightView("empty");
    }
  }, [connectionDiagnosticsOn, rightView, setRightView]);
  const unreadNotifications = useUnreadNotificationCount();
  // Desktop shows the history in the top-bar bell's popover; mobile in the right panel's tab.
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  useEffect(() => {
    if (!isMobile && rightView === "notifications") {
      setRightView("empty");
    }
  }, [isMobile, rightView, setRightView]);
  // Settings replaces the top bar; the popover must not reopen on the way back.
  useEffect(() => {
    if (isMobile || settingsTab) setNotificationsOpen(false);
  }, [isMobile, settingsTab]);
  // Unread entries stay highlighted while the notifications are shown and
  // become read once the user leaves them (switches tab, closes the panel or popover).
  const viewingNotifications = (notificationsOpen || (rightPanelOpen && rightView === "notifications")) && !settingsTab;
  const wasViewingNotificationsRef = useRef(false);
  // Layout effect: marks read before a notification arriving after the close can join the list.
  useLayoutEffect(() => {
    if (wasViewingNotificationsRef.current && !viewingNotifications) notificationHistory.markAllRead();
    wasViewingNotificationsRef.current = viewingNotifications;
  }, [viewingNotifications]);
  const opensNotifications = isMobile && unreadNotifications > 0 && !viewingNotifications;
  const panelOpenerLabel = opensNotifications
    ? t("appShell.showNotifications", { count: unreadNotifications })
    : rightPanelOpen ? t("appShell.hideFilePanel") : t("appShell.showFilePanel");
  // User-chosen pixel width (null = fluid 42% default), persisted.
  const [rightPanelWidth, setRightPanelWidth] = useState<number | null>(null);
  const [rightPanelResizing, setRightPanelResizing] = useState(false);
  const shellColumns = computeShellColumns({
    viewportWidth,
    isMobile,
    sidebarPreferredOpen: sidebarOpen,
    sidebarManualOverride,
    sidebarPreferredWidth: sidebarWidth,
    rightPanelOpen,
    rightPanelMode,
    rightPanelPreferredWidth: rightPanelWidth,
  });
  desktopSidebarCollapsedRef.current = shellColumns.sidebarCollapsed;
  useEffect(() => {
    if (rightPanelOpen && viewportWidth < 1024) {
      setSidebarManualOverride(false);
    }
  }, [rightPanelOpen, viewportWidth]);
  useEffect(() => {
    if (viewportWidth >= 1024 && sidebarManualOverride) {
      setSidebarManualOverride(false);
    }
  }, [viewportWidth, sidebarManualOverride]);
  // The panel is code-split and mounts a render after its first open, so the
  // dialog behavior (focus, Escape, Tab wrap) waits until the element exists.
  // The rest of the page goes inert at the same moment: made inert earlier,
  // it would drop focus from the opener (e.g. a file link in the chat) before
  // the dialog records it, and closing could not return focus there.
  const [rightPanelMounted, setRightPanelMounted] = useState(false);
  const rightPanelIsModal = (isCompactOverlay || shellColumns.rightEffectiveMode === "fullscreen") && rightPanelMounted && rightPanelOpen && !shellColumns.rightDerivedCollapsed && !settingsTab;
  const rightPanelRef = useModalDialog<HTMLDivElement>({
    onClose: closeRightPanel,
    active: rightPanelIsModal,
  });
  const attachRightPanel = useCallback((element: HTMLDivElement | null) => {
    rightPanelRef.current = element;
    setRightPanelMounted(element !== null);
  }, [rightPanelRef]);

  const resetRightPanelWidth = useCallback(() => {
    rightPanelRef.current?.style.removeProperty("--right-panel-width");
    setRightPanelWidth(null);
  }, [rightPanelRef]);

  const changeRightPanelWidth = useCallback((delta: number) => {
    setRightPanelWidth((prev) => {
      // Keyboard steps from the fluid default start at the panel's live
      // width so the first press doesn't jump to the clamp minimum.
      const base = prev ?? rightPanelRef.current?.getBoundingClientRect().width ?? RIGHT_PANEL_MIN_WIDTH;
      const next = clampRightPanelWidthForViewport(base + delta, viewportWidth);
      rightPanelRef.current?.style.setProperty("--right-panel-width", `${next}px`);
      return next;
    });
  }, [rightPanelRef, viewportWidth]);

  const handleRightPanelResizeKey = useCallback((e: React.KeyboardEvent) => {
    // The handle sits on the panel's left edge: left widens, right narrows.
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      changeRightPanelWidth(10);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      changeRightPanelWidth(-10);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      resetRightPanelWidth();
    }
  }, [changeRightPanelWidth, resetRightPanelWidth]);

  const handleRightPanelResizeStart = useCallback((e: React.MouseEvent) => {
    if (isMobile) return;
    e.preventDefault();
    const startX = e.clientX;
    // Live rect, not state: it always reflects the committed width (custom or
    // fluid default), and keeps this callback above the state declarations
    // without a TDZ cycle. The handle only exists while the panel is open.
    const measuredWidth = rightPanelRef.current?.getBoundingClientRect().width;
    // Same --ui-scale ground truth as the left sidebar handle: clientX is in
    // viewport pixels while the panel width is zoomed layout pixels.
    let uiScale = 1;
    try {
      const raw = getComputedStyle(document.documentElement).getPropertyValue("--ui-scale");
      const value = parseFloat(raw);
      if (Number.isFinite(value) && value > 0) uiScale = value;
    } catch {
      // SSR/unavailable: fall back to unscaled math.
    }
    const startWidth = measuredWidth === undefined ? RIGHT_PANEL_MIN_WIDTH : measuredWidth / uiScale;
    setRightPanelResizing(true);
    let frame: number | null = null;
    const cancelFrame = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    };
    const applyWidth = () => {
      frame = null;
      rightPanelRef.current?.style.setProperty("--right-panel-width", `${pendingRightPanelWidthRef.current}px`);
    };
    const onMove = (ev: MouseEvent) => {
      // Dragging the left edge left grows the panel: inverse of the sidebar.
      pendingRightPanelWidthRef.current = clampRightPanelWidthForViewport(startWidth - (ev.clientX - startX) / uiScale, viewportWidth);
      if (frame === null) frame = requestAnimationFrame(applyWidth);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      cancelFrame();
      applyWidth();
      rightResizeHandlersRef.current = null;
      setRightPanelResizing(false);
      // Commit the final width so state and the persisted value agree with
      // what the user actually dragged to.
      setRightPanelWidth(pendingRightPanelWidthRef.current);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    pendingRightPanelWidthRef.current = startWidth;
    rightResizeHandlersRef.current = { onMove, onUp, cancelFrame };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [isMobile, rightPanelRef, viewportWidth]);

  useMobileSidebarGestures({
    enabled: isMobile && mobileSidebarReady && !settingsTab,
    leftOpen: sidebarOpen,
    rightOpen: rightPanelOpen,
    onLeftOpenChange: setSidebarOpen,
    onRightOpenChange: setRightPanelOpen,
  });
  const pendingRightPanelWidthRef = useRef<number | null>(null);
  const rightResizeHandlersRef = useRef<{ onMove: (ev: MouseEvent) => void; onUp: () => void; cancelFrame: () => void } | null>(null);
  useEffect(() => {
    setRightPanelWidth(loadRightPanelWidth());
  }, []);
  useEffect(() => {
    if (rightPanelOpen) setRightPanelHasOpened(true);
  }, [rightPanelOpen]);
  // Fetch the panel's code on the first interaction, so the first open rarely
  // waits for a download while pages nobody touches never fetch it. A failed
  // preload is retried by the first open.
  useEffect(() => {
    const preload = () => {
      window.removeEventListener("pointerdown", preload, true);
      window.removeEventListener("keydown", preload, true);
      import("./RightPanel").catch(() => {});
    };
    window.addEventListener("pointerdown", preload, true);
    window.addEventListener("keydown", preload, true);
    return () => {
      window.removeEventListener("pointerdown", preload, true);
      window.removeEventListener("keydown", preload, true);
    };
  }, []);
  // One-shot request asking the explorer tab to expand + scroll to a file.
  const [revealTarget, setRevealTarget] = useState<{ path: string; hostId: string } | null>(null);
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  const [explorerUploadBusy, setExplorerUploadBusy] = useState(false);
  const [explorerGitCount, setExplorerGitCount] = useState(0);
  const [explorerIsRepo, setExplorerIsRepo] = useState(false);
  const fileExplorerRef = useRef<FileExplorerHandle>(null);
  const handleExplorerGitStatus = useCallback((changedCount: number, isRepo: boolean) => {
    setExplorerGitCount(changedCount);
    setExplorerIsRepo(isRepo);
  }, []);
  // Same guard as the left sidebar: skip the mount run and mid-drag writes. A
  // reset (null) removes the key so the fluid default returns.
  const rightPanelWidthMountedRef = useRef(false);
  useEffect(() => {
    if (!rightPanelWidthMountedRef.current) {
      rightPanelWidthMountedRef.current = true;
      return;
    }
    if (rightPanelResizing) return;
    try {
      if (rightPanelWidth === null) window.localStorage.removeItem(RIGHT_PANEL_WIDTH_STORAGE_KEY);
      else window.localStorage.setItem(RIGHT_PANEL_WIDTH_STORAGE_KEY, String(rightPanelWidth));
    } catch {
      // ignore storage quota / privacy-mode errors
    }
  }, [rightPanelWidth, rightPanelResizing]);

  // Same @mention format as the chat input's @ autocomplete, so the agent's
  // read tool resolves it the same way (it strips the @ prefix).
  const insertMention = useCallback((text: string) => {
    if (childId && selectedSession) router.replace(sessionNavigationUrl(selectedSession));
    chatInputRef.current?.insertText(text);
  }, [childId, selectedSession, router]);

  const handleAtMention = useCallback((relativePath: string, isDir: boolean) => {
    insertMention(buildAtMentionText(relativePath, isDir));
  }, [insertMention]);

  const handleAtMentions = useCallback((relativePaths: string[]) => {
    const mentions = buildFileAtMentionsText(relativePaths);
    if (mentions) insertMention(mentions);
  }, [insertMention]);

  const handleFileLineMention = useCallback((relativePath: string, startLine: number, endLine: number) => {
    insertMention(buildFileLineMentionText(relativePath, startLine, endLine));
  }, [insertMention]);

  const initialSessionId = initialNavigation.sessionId;
  // Owned by the sidebar; rendered by the file panel's Worktrees tab.
  const [worktreeCtx, setWorktreeCtx] = useState<WorktreeContext | null>(null);
  // True once the initial ?session= URL param has been resolved (or confirmed absent)
  const [initialSessionRestored, setInitialSessionRestored] = useState<boolean>(() => !initialSessionId);
  // During the initial URL restore the sidebar adopts the restored cwd and
  // notifies us; that first onCwdChange must not bump sessionKey. We store the
  // expected cwd string and only skip when it matches, so a failure to fire
  // can't leave the suppression armed for the user's next genuine switch.
  const suppressCwdRef = useRef<string | null>(null);

  useEffect(() => {
    const requestedCwd = initialNavigation.requestedCwd;
    if (!requestedCwd) return;

    const controller = new AbortController();
    setInitialCwdStatus("validating");
    setInitialCwdError(null);

    void fetch("/api/cwd/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: requestedCwd, hostId: initialNavigation.hostId }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({})) as { cwd?: string; error?: string; code?: string };
        if (controller.signal.aborted) return;
        if (!response.ok || !data.cwd) {
          throw new Error(data.error || data.code ? formatApiError(data) : `HTTP ${response.status}`);
        }

        // The sidebar will notify us when it adopts this cwd. Avoid remounting
        // the just-created empty chat during that initial synchronization.
        suppressCwdRef.current = data.cwd;
        setNewSessionCwd(data.cwd);
        setNewSessionHostId(remoteHostId(initialNavigation.hostId));
        setActiveCwd(data.cwd);
        setActiveHostId(remoteHostId(initialNavigation.hostId));
        setInitialCwdStatus("ready");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setInitialCwdError(error instanceof Error ? error.message : String(error));
        setInitialCwdStatus("error");
      });

    return () => controller.abort();
  }, [initialNavigation]);

  const handleCwdChange = useCallback((cwd: string | null, projectRoot: string | null, hostId: string, project?: ManagedProject) => {
    if (
      cwd
      && foxWorkspaceDirRef.current
      && (hostId ?? LOCAL_HOST_ID) === LOCAL_HOST_ID
      && comparableProjectPath(cwd) === comparableProjectPath(foxWorkspaceDirRef.current)
    ) {
      if (isViewingPrimaryFoxRef.current) {
        setActivePoolProject(null);
        setActiveCwd(cwd);
        setActiveHostId(undefined);
        return;
      }
      void handleOpenPrimaryFoxRef.current?.();
      return;
    }
    setActivePoolProject(project?.poolId ? project : null);
    setActiveCwd(project?.poolId ? null : cwd);
    setActiveHostId(project?.poolId ? undefined : remoteHostId(hostId));
    if (project?.poolId) {
      if (selectedSession?.poolId === project.poolId && selectedSession.projectId === project.projectId) return;
      if (newSessionPoolProject?.poolId === project.poolId && newSessionPoolProject.projectId === project.projectId) return;
      setNewSessionPoolProject(project);
      setNewSessionCreation({ id: randomUUID() });
      setNewSessionCwd(null);
      setNewSessionHostId(undefined);
      setSelectedSession(null);
      setSessionKey((key) => key + 1);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      setSystemPrompt(null);
      setSystemPromptLoading(false);
      setActiveTopPanel(null);
      router.replace("/");
      return;
    }
    // A standalone path is never a fallback for a pending pool placement.
    if (!cwd) return;
    setNewSessionPoolProject(null);
    // Skip only when the notification matches the cwd we're suppressing for.
    if (suppressCwdRef.current !== null && suppressCwdRef.current === cwd) {
      suppressCwdRef.current = null;
      return;
    }
    // Worktrees of one repo share a project root. Moving the effective cwd
    // within the same project (e.g. switching worktree, or clicking a session
    // that lives in another worktree) must not close the open session.
    // Compare case-folded: the same folder can be spelled with different
    // casing (Windows/NTFS) between the session's projectRoot and the
    // sidebar's resolved project root.
    const newProject = projectRoot ?? cwd;
    const sessionProject = selectedSession ? (selectedSession.projectRoot ?? selectedSession.cwd) : null;
    if (sessionProject && remoteHostId(selectedSession?.hostId) === remoteHostId(hostId) && comparableProjectPath(sessionProject) === comparableProjectPath(newProject)) {
      return;
    }
    // Close any session that belongs to a different project — it no longer
    // matches the selected project directory.
    setSelectedSession(null);
    setNewSessionCwd((prev) => {
      if (prev && prev !== cwd) return null;
      return prev;
    });
    setNewSessionHostId(remoteHostId(hostId));
    setNewSessionCreation({ id: randomUUID() });
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setSystemPrompt(null);
    setSystemPromptLoading(false);
    setActiveTopPanel(null);
    router.replace("/");
  }, [router, selectedSession, newSessionPoolProject]);

  const handleProjectRenamed = useCallback((oldPath: string, newPath: string) => {
    const rewritePath = (value: string | null | undefined): string | null => {
      if (!value) return null;
      const compVal = comparableProjectPath(value);
      const compOld = comparableProjectPath(oldPath);
      if (!compOld) return null;
      if (compVal === compOld) return newPath;
      const prefix = compOld === "/" ? "/" : `${compOld}/`;
      if (compVal.startsWith(prefix)) {
        const sep = newPath.includes("\\") ? "\\" : "/";
        const normalized = value.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
        const suffix = normalized.slice(prefix.length).replace(/^\/+/, "");
        return suffix ? `${newPath}${sep}${suffix.split("/").join(sep)}` : newPath;
      }
      return null;
    };

    setActiveCwd((prev) => rewritePath(prev) ?? prev);
    setNewSessionCwd((prev) => rewritePath(prev) ?? prev);
    setSelectedSession((prev) => {
      if (!prev) return prev;
      const nextCwd = rewritePath(prev.cwd);
      const nextRoot = rewritePath(prev.projectRoot);
      if (!nextCwd && !nextRoot) return prev;
      return {
        ...prev,
        ...(nextCwd ? { cwd: nextCwd } : {}),
        ...(nextRoot ? { projectRoot: nextRoot } : {}),
      };
    });
    setExplorerRefreshKey((k) => k + 1);
    setWorktreeCtx((prev) => (prev && rewritePath(prev.projectRoot) ? null : prev));
  }, []);

  const handleSelectSession = useCallback((session: SessionInfo, isRestore = false, subagentId?: string) => {
    // Re-picking the already-open session (sidebar double-click, palette
    // re-select, notification click) must not bump sessionKey: that remounts
    // ChatWindow, reconnects SSE, and drops the mid-run streaming view.
    setSettingsTab(null);
    // Re-picking the current conversation still closes/rearms the drawer,
    // without remounting the chat or disturbing its draft.
    if (isMobile && !isRestore) setSidebarOpen(false);
    if (!isRestore && selectedSession && sameSessionTarget(session, selectedSession)) {
      if (childId !== subagentId) {
        setActiveTopPanel(null);
        router.replace(sessionNavigationUrl(session, subagentId));
      }
      return;
    }
    if (!isRestore) {
      const primaryTarget = primaryFoxTargetRef.current;
      const foxDir = foxWorkspaceDirRef.current;
      const isFoxSession = Boolean(
        (primaryTarget.sessionId && sameSessionTarget(session, { id: primaryTarget.sessionId, hostId: primaryTarget.hostId }))
        || (foxDir && (session.hostId ?? LOCAL_HOST_ID) === LOCAL_HOST_ID && comparableProjectPath(session.cwd) === comparableProjectPath(foxDir)),
      );
      if (isFoxSession) {
        setPrimaryFoxMode(true);
      } else {
        closeFoxOverlaysRef.current?.();
      }
    }
    setNewSessionCwd(null);
    setNewSessionPoolProject(null);
    setSelectedSession(session);
    setSessionKey((k) => k + 1);
    setSystemPrompt(null);
    setSystemPromptLoading(false);
    setInitialSessionRestored(true);
    if (subagentId) setActiveTopPanel(null);
    if (isRestore) {
      // Suppress the redundant sessionKey bump that would come from the
      // onCwdChange effect firing after setSelectedCwd in the sidebar. We
      // arm the expected cwd (compared in handleCwdChange) rather than a
      // sticky flag so a missed notification can't suppress the next
      // genuine project switch.
      suppressCwdRef.current = session.cwd;
    }
    // Skip router.replace when restoring from the URL: the param is already correct.
    if (!isRestore) {
      router.replace(sessionNavigationUrl(session, subagentId));
    }
  }, [router, isMobile, selectedSession, childId]);

  const selectChild = useCallback((subagent: SubagentInfo | null) => {
    if (!selectedSession) return;
    setActiveTopPanel(null);
    setSettingsTab(null);
    if (isCompactOverlay) setSidebarOpen(false);
    router.replace(sessionNavigationUrl(selectedSession, subagent?.id));
  }, [selectedSession, isCompactOverlay, router]);

  // Close one session tab: forget it here only, never delete the session.
  // Closing the selected tab shows its neighbour (picked by SessionTabs), or
  // the empty state when it was the last tab.
  const handleCloseSessionTab = useCallback((tab: SessionTab, next: SessionInfo | null) => {
    setOpenSessionTabs((prev) => prev.filter((entry) => !(entry.id === tab.id && (entry.hostId ?? "local") === (tab.hostId ?? "local"))));
    if (next) handleSelectSession(next);
    else if (selectedSession && sameSessionTarget(selectedSession, tab)) {
      setSelectedSession(null);
      router.replace("/");
    }
  }, [handleSelectSession, selectedSession, router]);

  const handleNewSession = useCallback((creationId: string, cwd: string | null, hostId?: string, project?: ManagedProject, initialization?: string) => {
    setSettingsTab(null);
    pendingPrimaryFoxRef.current = false;
    setPrimaryFoxMode(false);
    pendingFoxMissionIdRef.current = null;
    setActiveFoxMissionId(null);
    const hasExplicitTarget = cwd !== null || Boolean(project);
    const resolved = resolveNewSessionTarget({
      explicit: hasExplicitTarget ? { cwd, hostId, project: project ?? null } : null,
      selectedSession,
      activePoolProject,
      activeCwd,
      activeHostId,
      projects: workspaceOptions.projects,
    });
    const resolvedProject = resolved.project ?? (resolved.cwd === activeCwd && remoteHostId(resolved.hostId) === activeHostId ? activePoolProject : null);
    const nextCwd = resolvedProject?.poolId ? null : resolved.cwd;
    const nextHostId = resolvedProject?.poolId ? undefined : remoteHostId(resolved.hostId);
    const nextKey = blankSessionTargetKey({
      cwd: nextCwd,
      hostId: nextHostId,
      poolId: resolvedProject?.poolId,
      projectId: resolvedProject?.projectId,
    });

    const currentPoolForBlank = selectedSession ? null : newSessionPoolProject ?? activePoolProject;
    const currentCwdForBlank = currentPoolForBlank ? null : newSessionCwd ?? (selectedSession === null && activeCwd ? activeCwd : null);
    const currentHostForBlank = currentPoolForBlank ? undefined : newSessionCwd !== null ? newSessionHostId : activeHostId;
    const currentBlankKey = selectedSession === null
      ? blankSessionTargetKey({
          cwd: currentCwdForBlank,
          hostId: currentHostForBlank,
          poolId: currentPoolForBlank?.poolId,
          projectId: currentPoolForBlank?.projectId,
        })
      : null;

    if (
      selectedSession === null
      && nextKey !== null
      && currentBlankKey === nextKey
      && newSessionCreation.initialization === initialization
    ) {
      if (isMobile) setSidebarOpen(false);
      requestAnimationFrame(() => chatInputRef.current?.focus());
      return;
    }

    const blankEntry = reuseOrCreateBlankSession(blankSessionsRef.current, nextKey, {
      initialization,
      preferredId: creationId || undefined,
    });

    setSelectedSession(null);
    setNewSessionCreation(blankEntry.initialization !== undefined ? { id: blankEntry.creationId, initialization: blankEntry.initialization } : { id: blankEntry.creationId });
    setNewSessionPoolProject(resolvedProject?.poolId ? resolvedProject : null);
    setNewSessionCwd(nextCwd);
    setNewSessionHostId(nextHostId);
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setSystemPrompt(null);
    setSystemPromptLoading(false);
    setActiveTopPanel(null);
    if (isMobile) {
      setSidebarOpen(false);
      requestAnimationFrame(() => chatInputRef.current?.focus());
    }
    router.replace("/");
  }, [router, isMobile, activeCwd, activeHostId, activePoolProject, selectedSession, newSessionCwd, newSessionHostId, newSessionPoolProject, newSessionCreation.initialization, workspaceOptions.projects]);

  // ---- In-app Navigate back / forward over visited chat views ----
  // Own stack, not the browser History API (that one belongs to the mobile
  // back-gesture/exit-guard machinery — see lib/navigation-history.ts).
  const navigationHistory = useNavigationHistory();
  const {
    record: recordNavigationView,
    peekBack: peekNavigationBack,
    peekForward: peekNavigationForward,
  } = navigationHistory;
  // Bumped by the recording effect on every view change. navigateInHistory
  // captures it across its await and bails if the user moved on meanwhile,
  // so a slow session-list fetch can never yank the chat out from under a
  // view the user just switched to.
  const navViewVersionRef = useRef(0);
  const navSessionId = selectedSession?.id ?? null;
  const navSessionCwd = selectedSession?.cwd ?? null;
  const navHostId = navSessionId ? remoteHostId(selectedSession?.hostId) : newSessionHostId;
  useEffect(() => {
    navViewVersionRef.current += 1;
    recordNavigationView({
      sessionId: navSessionId,
      ...(childId ? { subagentId: childId } : {}),
      cwd: navSessionId ? navSessionCwd : newSessionCwd,
      ...(navHostId ? { hostId: navHostId } : {}),
      ...(!navSessionId && newSessionPoolProject ? { poolId: newSessionPoolProject.poolId, projectId: newSessionPoolProject.projectId } : {}),
      ...(!navSessionId ? { creationId: newSessionCreationId } : {}),
      ...(!navSessionId && newSessionPoolProject && newSessionCreation.initialization ? { initialization: newSessionCreation.initialization } : {}),
    });
  }, [navSessionId, navSessionCwd, navHostId, childId, newSessionCwd, newSessionPoolProject, newSessionCreation, newSessionCreationId, recordNavigationView]);

  // Resolves a history entry's session id against the live list. `null`
  // means the id is gone (entry should be dropped); "unavailable" means the
  // list itself could not be fetched (keep the entry, abort this navigation).
  const fetchSessionForNavigation = useCallback(async (sessionId: string, hostId?: string): Promise<SessionInfo | null | "unavailable"> => {
    try {
      const res = await fetch(`/api/sessions?id=${encodeURIComponent(sessionId)}`);
      if (!res.ok) return "unavailable";
      const data = (await res.json()) as { sessions?: SessionInfo[] };
      return data.sessions?.find((session) => sameSessionTarget(session, { id: sessionId, hostId })) ?? null;
    } catch {
      return "unavailable";
    }
  }, []);

  const navigateInHistory = useCallback(async (direction: -1 | 1): Promise<void> => {
    // Dead entries (deleted sessions) are skipped, like browser history
    // skipping a dead slot; bound the loop by the stack's own cap.
    for (let attempt = 0; attempt <= NAVIGATION_HISTORY_MAX_ENTRIES; attempt++) {
      const entry = direction === -1 ? peekNavigationBack() : peekNavigationForward();
      // Nothing that way: stay put. An exhausted stack never falls through to
      // the browser's own back/forward — the keystroke is swallowed by the
      // keyboard layer, so the app can never be backed out of by accident.
      if (!entry) return;
      if (entry.sessionId === null) {
        if (direction === -1) navigationHistory.commitBack();
        else navigationHistory.commitForward();
        const project = entry.poolId ? workspaceOptions.projects.find((candidate) => candidate.poolId === entry.poolId && candidate.projectId === entry.projectId) : undefined;
        if (entry.poolId && !project) { toast.error(translate("errors.generic")); return; }
        handleNewSession(entry.creationId ?? randomUUID(), entry.cwd, entry.hostId, project, entry.initialization);
        return;
      }
      const versionAtPress = navViewVersionRef.current;
      const session = await fetchSessionForNavigation(entry.sessionId, entry.hostId);
      if (navViewVersionRef.current !== versionAtPress) return; // user moved on: do nothing
      if (session === "unavailable") return; // list fetch failed: keep the entry, try again next press
      if (session) {
        if (direction === -1) navigationHistory.commitBack();
        else navigationHistory.commitForward();
        handleSelectSession(session, false, entry.subagentId);
        return;
      }
      if (direction === -1) navigationHistory.dropPeekedBack();
      else navigationHistory.dropPeekedForward();
    }
  }, [navigationHistory, peekNavigationBack, peekNavigationForward, fetchSessionForNavigation, handleNewSession, handleSelectSession, workspaceOptions.projects]);

  // Shared by the sidebar buttons and the global shortcuts. The keyboard
  // layer always swallows the keystroke, so both directions stop dead at the
  // ends of the stack instead of continuing into browser history.
  const handleNavigateBack = useCallback(() => {
    void navigateInHistory(-1);
  }, [navigateInHistory]);
  const handleNavigateForward = useCallback(() => {
    void navigateInHistory(1);
  }, [navigateInHistory]);


  // Global keyboard shortcuts (handles Esc, Ctrl+Alt+N etc.)
  useGlobalKeyboardShortcuts({
    onNewSession: (cwd: string) => {
      if (
        !activePoolProject
        && foxWorkspaceDirRef.current
        && (activeHostId ?? LOCAL_HOST_ID) === LOCAL_HOST_ID
        && comparableProjectPath(cwd) === comparableProjectPath(foxWorkspaceDirRef.current)
      ) {
        void handleOpenPrimaryFoxRef.current?.();
        return;
      }
      handleNewSession(randomUUID(), activePoolProject ? null : cwd, activeHostId, activePoolProject ?? undefined);
    },
    onNavigateBack: handleNavigateBack,
    onNavigateForward: handleNavigateForward,
    activeCwd: activePoolProject ? projectIdentity(activePoolProject) : activeCwd,
    scopeNativeSelectAll,
  });

  // Client-built transient SessionInfo (new session / fork) lacks the
  // server-computed projectRoot, which the same-project check in
  // handleCwdChange relies on. Hydrate it from the session list so switching
  // worktrees right after creating a session doesn't close the chat.
  const hydrateSelectedSession = useCallback((sessionId: string, hostId?: string) => {
    const target = { id: sessionId, hostId };
    void fetch("/api/sessions")
      .then((r) => (r.ok ? (r.json() as Promise<{ sessions: SessionInfo[] }>) : null))
      .then((d) => {
        const full = findSessionTarget(d?.sessions ?? [], target);
        if (!full) return;
        setSelectedSession((prev) => (prev && sameSessionTarget(prev, target) && (!prev.projectRoot || prev.path === "") ? full : prev));
      })
      .catch(() => {});
  }, []);

  // Called by ChatWindow when a new session gets its real id from pi
  const handleSessionCreated = useCallback((session: SessionInfo) => {
    clearBlankSession(blankSessionsRef.current, blankSessionTargetKey({
      cwd: session.cwd || null,
      hostId: session.hostId,
      poolId: session.poolId,
      projectId: session.projectId,
    }));
    const currentPool = newSessionPoolProject ?? activePoolProject;
    const prevBlankCwd = currentPool?.poolId ? null : newSessionCwd ?? (selectedSession === null && activeCwd ? activeCwd : null);
    const prevBlankHost = currentPool?.poolId ? undefined : newSessionCwd !== null ? newSessionHostId : activeHostId;
    const prevBlankTargetKey = blankSessionTargetKey({
      cwd: prevBlankCwd,
      hostId: prevBlankHost,
      poolId: currentPool?.poolId,
      projectId: currentPool?.projectId,
    });
    clearBlankSession(blankSessionsRef.current, prevBlankTargetKey);
    const fromRightKey = rightPanelSessionKey({
      hostId: prevBlankHost ?? LOCAL_HOST_ID,
      sessionId: null,
      blankKey: prevBlankTargetKey ?? `${workspaceHostId}:default`,
    });
    const toRightKey = rightPanelSessionKey({
      hostId: session.hostId ?? LOCAL_HOST_ID,
      sessionId: session.id,
    });
    const migratedStore = migrateSessionRightPanelState(rightPanelStoreRef.current, fromRightKey, toRightKey);
    if (migratedStore !== rightPanelStoreRef.current) {
      rightPanelStoreRef.current = migratedStore;
      saveRightPanelStore(migratedStore);
      setRightPanelStore(migratedStore);
    }
    setNewSessionCwd(null);
    setNewSessionPoolProject(null);
    setSelectedSession(session);
    if (pendingPrimaryFoxRef.current) {
      pendingPrimaryFoxRef.current = false;
      bindPrimaryFoxSessionRef.current?.({
        sessionId: session.id,
        hostId: session.hostId ?? LOCAL_HOST_ID,
        cwd: session.cwd || null,
      });
    }
    if (pendingFoxMissionIdRef.current) {
      const boundMissionId = pendingFoxMissionIdRef.current;
      pendingFoxMissionIdRef.current = null;
      updateFoxMissionSessionRef.current?.(boundMissionId, session.id, session.cwd || undefined);
    }
    setRefreshKey((k) => k + 1);
    hydrateSelectedSession(session.id, session.hostId);
    router.replace(sessionNavigationUrl(session));
  }, [router, hydrateSelectedSession, newSessionPoolProject, activePoolProject, newSessionCwd, activeCwd, newSessionHostId, activeHostId, selectedSession, workspaceHostId]);

  const handleSessionMoved = useCallback((oldId: string, newId: string) => {
    if (activeSessionIdRef.current !== oldId) return;
    const hostId = activeSelectedSessionHostId;
    const fromRightKey = rightPanelSessionKey({ hostId: hostId ?? LOCAL_HOST_ID, sessionId: oldId });
    const toRightKey = rightPanelSessionKey({ hostId: hostId ?? LOCAL_HOST_ID, sessionId: newId });
    const migratedStore = migrateSessionRightPanelState(rightPanelStoreRef.current, fromRightKey, toRightKey);
    if (migratedStore !== rightPanelStoreRef.current) {
      rightPanelStoreRef.current = migratedStore;
      saveRightPanelStore(migratedStore);
      setRightPanelStore(migratedStore);
    }
    activeSessionIdRef.current = newId;
    activeSessionTargetRef.current = { id: newId, hostId };
    rebindMovedPrimaryFoxRef.current?.(oldId, newId);
    rebindMovedFoxMissionRef.current?.(oldId, newId);
    setSelectedSession((current) => current && sameSessionTarget(current, { id: oldId, hostId }) ? { ...current, id: newId, path: "" } : current);
    setRefreshKey((key) => key + 1);
    hydrateSelectedSession(newId, hostId);
    // This is the same conversation. Preserve ChatWindow's run/edit fences
    // and its mounted composer, including unfinished attachments and audio.
    router.replace(sessionNavigationUrl({ id: newId, hostId }, childId));
  }, [router, hydrateSelectedSession, activeSelectedSessionHostId, childId]);

  const handleAgentEnd = useCallback(() => {
    setRefreshKey((k) => k + 1);
    setExplorerRefreshKey((k) => k + 1);
  }, []);

  // Session links and notification clicks name a session id; links may also
  // carry its host so copied IDs on different machines stay distinct.
  const openSessionById = useCallback((sessionId: string, hostId?: string) => {
    window.focus();
    // On narrow screens the file panel covers the chat it is about to show.
    if (isCompactOverlay) setRightPanelOpen(false);
    // A full load (not router navigation) so an expired sign-in reaches proxy.ts and the login page.
    const query = `/?session=${encodeURIComponent(sessionId)}${hostId ? `&host=${encodeURIComponent(hostId)}` : ""}`;
    const sessionUrl = new URL(query, window.location.origin).href;
    void fetch("/api/sessions")
      .then((r) => {
        if (!r.ok) {
          window.location.assign(sessionUrl);
          return;
        }
        return (r.json() as Promise<{ sessions: SessionInfo[] }>).then((d) => {
          const session = d.sessions.find((candidate) => candidate.id === sessionId
            && (!hostId || (candidate.hostId ?? "local") === hostId));
          if (session) handleSelectSession(session);
          else toast.error(translate("notifications.sessionNotFound"));
        });
      })
      .catch(() => window.location.assign(sessionUrl));
  }, [handleSelectSession, isCompactOverlay, setRightPanelOpen]);

  // Only report a session as viewed while its chat is visible.
  useNotifications({
    sessionId: settingsTab || childId || rightPanelIsModal || (isMobile && sidebarOpen) ? null : selectedSession?.id ?? null,
    inboxOpen: isMobile && viewingNotifications,
    locale, onOpenSession: openSessionById,
  });

  const handleAutoName = useCallback(async () => {
    if (!activeSelectedSessionId || autoNameStatus.kind === "naming") return;
    const sessionId = activeSelectedSessionId;
    const sessionTarget = { id: sessionId, hostId: activeSelectedSessionHostId };
    clearTimeout(autoNameTimerRef.current);
    setActiveTopPanel(null);
    setAutoNameStatus({ kind: "naming" });

    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/auto-name`, {
        method: "POST",
      });
      const body = (await response.json().catch(() => ({}))) as { title?: string; error?: string; code?: string };
      if (!response.ok || !body.title) {
        throw new Error(body.error || body.code ? formatApiError(body) : `HTTP ${response.status}`);
      }

      const title = body.title.trim();
      if (!activeSessionTargetRef.current || !sameSessionTarget(activeSessionTargetRef.current, sessionTarget)) return;
      setRefreshKey((key) => key + 1);
      setSelectedSession((current) => current && sameSessionTarget(current, sessionTarget) ? { ...current, name: title } : current);
      setSessionStats((current) => current?.sessionId === sessionId ? { ...current, sessionName: title } : current);
      setAutoNameStatus({ kind: "success" });
      autoNameTimerRef.current = setTimeout(() => setAutoNameStatus({ kind: "idle" }), 1800);
    } catch (error) {
      if (!activeSessionTargetRef.current || !sameSessionTarget(activeSessionTargetRef.current, sessionTarget)) return;
      const message = error instanceof Error ? error.message : String(error);
      setAutoNameStatus({ kind: "error", message });
      autoNameTimerRef.current = setTimeout(() => setAutoNameStatus({ kind: "idle" }), 5000);
    }
  }, [autoNameStatus.kind, activeSelectedSessionId, activeSelectedSessionHostId]);

  useEffect(() => {
    clearTimeout(autoNameTimerRef.current);
    setAutoNameStatus({ kind: "idle" });
  }, [activeSelectedSessionId, activeSelectedSessionHostId]);

  const handleExplorerRefresh = useCallback(() => {
    setExplorerRefreshing(true);
    setExplorerRefreshKey((k) => k + 1);
  }, []);

  const handleExplorerRefreshDone = useCallback(() => {
    setExplorerRefreshing(false);
  }, []);

  const handleSessionForked = useCallback((newSessionId: string) => {
    const hostId = activeSelectedSessionHostId;
    setRefreshKey((k) => k + 1);
    setSessionKey((k) => k + 1);
    setNewSessionCwd(null);
    setNewSessionPoolProject(null);
    setSelectedSession((prev) => ({
      ...(prev ?? { path: "", cwd: "", created: "", modified: "", messageCount: 0, firstMessage: "" }),
      id: newSessionId,
      // path === "" is the sidebar's optimistic-row marker; keep it so the
      // fork shows up immediately instead of waiting for a refresh.
      path: "",
    }));
    hydrateSelectedSession(newSessionId, hostId);
    router.replace(sessionNavigationUrl({ id: newSessionId, hostId }));
  }, [router, hydrateSelectedSession, activeSelectedSessionHostId]);

  const handleSessionDeleted = useCallback((sessionId: string) => {
    setOpenSessionTabs((prev) => prev.filter((tab) => tab.id !== sessionId));
    // The composer for this session can never be reopened, so its draft would
    // otherwise keep the exit guard armed for unreachable content.
    clearDraft(sessionId);
    const deletedHostId = (selectedSession?.id === sessionId ? selectedSession.hostId : undefined) ?? LOCAL_HOST_ID;
    const deletedKey = rightPanelSessionKey({ hostId: deletedHostId, sessionId });
    const prunedStore = deleteSessionRightPanelState(rightPanelStoreRef.current, deletedKey);
    if (prunedStore !== rightPanelStoreRef.current) {
      rightPanelStoreRef.current = prunedStore;
      saveRightPanelStore(prunedStore);
      setRightPanelStore(prunedStore);
    }
    setRefreshKey((k) => k + 1);
    if (selectedSession?.id === sessionId) {
      const cwd = selectedSession.cwd;
      setSelectedSession(null);
      setNewSessionCwd(selectedSession.poolId ? null : cwd ?? null);
      setNewSessionCreation({ id: randomUUID() });
      setNewSessionPoolProject(selectedSession.poolId ? workspaceOptions.projects.find((project) => project.poolId === selectedSession.poolId && project.projectId === selectedSession.projectId) ?? null : null);
      setNewSessionHostId(remoteHostId(selectedSession.hostId));
      setSessionKey((k) => k + 1);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      setSystemPrompt(null);
      setActiveTopPanel(null);
      router.replace("/");
    }
  }, [selectedSession, router, workspaceOptions.projects]);
  const handleInitialRestoreDone = useCallback(() => {
    setInitialSessionRestored(true);
  }, []);

  const handleArchiveRestored = useCallback(async (sessionId: string) => {
    publishSessionsChanged([sessionId]);
    setRefreshKey((k) => k + 1);

    // The poll must not yank the UI back to the restored session if the user
    // picks another one while we wait, and an untracked setTimeout chain would
    // keep retrying after unmount — so freeze the selection at start, bail out
    // of every attempt + the fallback when it changed, and track the timer.
    const sessionAtRestoreStart = activeSessionIdRef.current;
    const selectRestoredSession = async (attemptsLeft = 5): Promise<void> => {
      if (activeSessionIdRef.current !== sessionAtRestoreStart) return;
      try {
        const res = await fetch("/api/sessions");
        if (res.ok) {
          const data = (await res.json()) as { sessions?: SessionInfo[] };
          const found = data.sessions?.find((s) => s.id === sessionId);
          if (found) {
            if (activeSessionIdRef.current !== sessionAtRestoreStart) return;
            handleSelectSession(found, false);
            return;
          }
        }
      } catch {
        // network error / abort
      }

      if (attemptsLeft > 0) {
        archiveRetryTimerRef.current = setTimeout(() => void selectRestoredSession(attemptsLeft - 1), 300);
      } else if (activeSessionIdRef.current === sessionAtRestoreStart) {
        router.replace(`?session=${encodeURIComponent(sessionId)}`);
      }
    };

    void selectRestoredSession();
  }, [handleSelectSession, router]);

  const handleCloseFileTab = useCallback((tabId: string) => {
    updateCurrentRightPanel((current) => closeTabInState(current, tabId));
  }, [updateCurrentRightPanel]);

  const openResource = useCallback(
    (resource: OpenResourceInput, lineTarget?: { startLine: number; endLine?: number }) => {
      const targetKey = rightPanelKeyRef.current;
      const baseStore = rightPanelStoreRef.current;
      const current = getSessionRightPanelState(baseStore, targetKey);
      const nonce = ++resourceNonceRef.current;
      const { nextState, tabId, alreadyVisible } = openResourceInState(
        current,
        resource,
        lineTarget ? { lineTarget, nonce } : undefined,
      );
      const updatedStore = upsertSessionRightPanelState(baseStore, targetKey, nextState);
      rightPanelStoreRef.current = updatedStore;
      saveRightPanelStore(updatedStore);
      setRightPanelStore(updatedStore);
      setRightPanelHasOpened(true);
      if (alreadyVisible) {
        setRevealFlash({ tabId, nonce });
      }
      // On mobile the file panel is full-screen; close the drawer so it shows.
      if (isMobile) setSidebarOpen(false);
    },
    [isMobile],
  );

  const handleOpenFile = useCallback(
    (filePath: string, fileName: string, source: WorkspaceFileSource, options?: FileOpenOptions) => {
      openResource(
        {
          kind: "file",
          label: fileName || getFileName(filePath),
          filePath,
          hostId: source.hostId,
          sourceSessionId: source.sessionId ?? null,
          sourceCwd: source.cwd ?? null,
        },
        options?.startLine ? { startLine: options.startLine, endLine: options.endLine } : undefined,
      );
    },
    [openResource],
  );

  const openDiffResource = useCallback(
    (
      input: {
        filePath: string;
        label: string;
        patch?: string | null;
        status?: GitFileStatus["status"] | RightPanelTab["diffStatus"];
      },
      source: WorkspaceFileSource,
    ) => {
      const mappedStatus: RightPanelTab["diffStatus"] | undefined =
        input.status === "untracked" || input.status === "conflict" ? "modified" : input.status;
      openResource({
        kind: "diff",
        label: input.label || getFileName(input.filePath),
        filePath: input.filePath,
        hostId: source.hostId,
        sourceSessionId: source.sessionId ?? null,
        sourceCwd: source.cwd ?? null,
        diffPatch: input.patch ?? undefined,
        diffStatus: mappedStatus,
      });
    },
    [openResource],
  );

  const handleOpenDiff = useCallback(
    (file: TurnChangedFile, source: WorkspaceFileSource) => {
      openDiffResource(
        { filePath: file.filePath, label: file.fileName, patch: file.patch, status: file.action },
        source,
      );
    },
    [openDiffResource],
  );

  const handleOpenDiffTab = useCallback(
    (
      filePath: string,
      fileName: string,
      source: WorkspaceFileSource,
      options?: { patch?: string | null; status?: GitFileStatus["status"] },
    ) => {
      openDiffResource(
        { filePath, label: fileName, patch: options?.patch, status: options?.status },
        source,
      );
    },
    [openDiffResource],
  );

  const handleOpenSubagentInPanel = useCallback(
    (subagent: { id: string; agent?: string; description?: string; task?: string }, source: WorkspaceFileSource) => {
      openResource({
        kind: "subagent",
        label: subagent.agent ? `${subagent.agent} · ${subagent.id}` : subagent.id,
        filePath: subagent.id,
        hostId: source.hostId,
        sourceSessionId: source.sessionId ?? null,
        sourceCwd: source.cwd ?? null,
        subagentId: subagent.id,
        subagentAgent: subagent.agent,
        subagentDescription: subagent.description,
        subagentTask: subagent.task,
      });
    },
    [openResource],
  );

  // Agent open requests that wait for the user. URLs always ask unless the
  // user opted into opening links from the viewed session automatically; URLs
  // and files from a session this tab is not viewing always ask, so they cannot
  // take over the current view. The click is also the user gesture that lets
  // the new tab through pop-up blockers.
  const [pendingOpens, setPendingOpens] = useState<Array<{
    target: string; name: string; sessionId: string; crossSession: boolean;
  } & ({ kind: "url" } | { kind: "file"; source: WorkspaceFileSource })>>([]);
  const pendingOpen = pendingOpens[0] ?? null;
  // Keep the last request on screen while the dialog animates closed.
  const shownOpenRef = useRef(pendingOpen);
  if (pendingOpen) shownOpenRef.current = pendingOpen;
  const shownOpen = pendingOpen ?? shownOpenRef.current;
  const dismissPendingOpen = useCallback(() => setPendingOpens((queue) => queue.slice(1)), []);
  const requestOpenUrl = useCallback((url: string, sessionId: string, crossSession: boolean): string => {
    if (!crossSession && openUrlAutomatically) {
      window.open(url, "_blank", "noopener,noreferrer")?.focus?.();
      return `Opened ${url}`;
    }
    setPendingOpens((queue) => [...queue, { kind: "url", target: url, name: url, sessionId, crossSession }]);
    return crossSession
      ? `Asked the user to confirm opening ${url}; they are viewing another FOXNIO session.`
      : `Asked the user to confirm opening ${url}.`;
  }, [openUrlAutomatically]);
  const handleSessionOpenUrl = useCallback((url: string) => requestOpenUrl(url, selectedSession?.id ?? "", false), [requestOpenUrl, selectedSession?.id]);
  const pendingCrossHostToolsRef = useRef(new Map<string, AbortController>());
  const handleCrossSessionHostTool = useCallback(async (call: CrossSessionHostToolCall) => {
    const key = JSON.stringify([call.sessionId, call.id]);
    if (pendingCrossHostToolsRef.current.has(key)) return;
    const controller = new AbortController();
    pendingCrossHostToolsRef.current.set(key, controller);
    // Full-page Settings and a shown subagent hide the chat, so its session counts as not viewed.
    const viewing = () => call.sessionId === activeSessionIdRef.current && !activeSettingsTabRef.current && !childIdRef.current;

    try {
      const { text, isError } = await runHostTool(call.toolName, call.arguments, {
        openUrl: (url) => requestOpenUrl(url, call.sessionId, !viewing()),
        openFile: (path, name, owner) => {
          const source = owner ? { ...call, sessionId: owner } : call;
          if (viewing()) return handleOpenFile(path, name, source);
          setPendingOpens((queue) => [...queue, { kind: "file", target: path, name, sessionId: call.sessionId, source, crossSession: true }]);
          return `Asked the user to confirm opening ${path}; they are viewing another FOXNIO session.`;
        },
      }, call.sessionId, controller.signal);
      if (controller.signal.aborted) return;
      await sendAgentCommand(call.sessionId, {
        type: "host_tool_result",
        id: call.id,
        isError,
        result: { content: [{ type: "text", text }] },
      });
    } catch (e) {
      console.error("Failed to send host tool result:", e);
    } finally {
      pendingCrossHostToolsRef.current.delete(key);
    }
  }, [handleOpenFile, requestOpenUrl]);
  const crossSessionHostToolRef = useRef(handleCrossSessionHostTool);
  useEffect(() => { crossSessionHostToolRef.current = handleCrossSessionHostTool; }, [handleCrossSessionHostTool]);
  useEffect(() => {
    // Mounted with the shell (not the sidebar) so it keeps listening on the
    // full-page Settings view too.
    const pending = pendingCrossHostToolsRef.current;
    const source = openEventStream({ kind: "host-tools" });
    source.onmessage = (e) => {
      try {
        const call = JSON.parse(e.data);
        if (call.type === "host_tool_cancel" && typeof call.sessionId === "string" && typeof call.targetId === "string") {
          pending.get(JSON.stringify([call.sessionId, call.targetId]))?.abort();
        } else if (call.type === "host_tool_call" && call.sessionId && call.id && call.toolName
          && typeof call.hostId === "string" && typeof call.cwd === "string") {
          void crossSessionHostToolRef.current(call);
        }
      } catch {
        // ignore malformed frames
      }
    };
    // A drop loses the server-side subscription, and with it the calls routed to this tab (rejectCrossSessionHostTools).
    source.onerror = () => { for (const controller of pending.values()) controller.abort(); };
    return () => {
      for (const controller of pending.values()) controller.abort();
      source.close();
    };
  }, []);

  const activeFileTab = fileTabs.find((tab) => tab.id === activeFileTabId) ?? null;
  // Explorer, Git, and the file viewers follow the open session's folder, then
  // the sidebar's live cwd, then the new-session cwd. Relative paths (mention,
  // copy path) resolve against the same folder so they match the Explorer.
  // A session whose worktree was removed (its repo's worktree list no longer
  // contains its folder) falls back to the sidebar's cwd, the repo root.
  const sessionCwd = selectedSession?.cwd ?? null;
  const sessionWorktreeRemoved = sessionCwd !== null && worktreeCtx !== null && (selectedSession?.hostId ?? LOCAL_HOST_ID) === worktreeCtx.hostId
    && comparableProjectPath(selectedSession?.projectRoot ?? sessionCwd) === comparableProjectPath(worktreeCtx.projectRoot)
    && !worktreeCtx.worktrees.some((wt) => {
      const root = comparableProjectPath(wt.path);
      const cwd = comparableProjectPath(sessionCwd);
      return cwd === root || cwd.startsWith(`${root}/`);
    });
  const sidebarCwd = (activeHostId ?? LOCAL_HOST_ID) === workspaceHostId ? activeCwd : null;
  const explorerCwd = selectedSession
    ? (sessionWorktreeRemoved ? sidebarCwd : sessionCwd)
    : newSessionPoolProject || activePoolProject ? null : newSessionCwd ?? sidebarCwd;

  // File-panel integrations: every action works on the active tab so the right
  // panel behaves like an editor toolbar, not just a tab strip.
  const handleMentionActiveFile = useCallback(() => {
    if (!activeFileTab || activeFileTab.sourceSessionId !== (selectedSession?.id ?? null)) return;
    if (activeFileTab.hostId !== workspaceHostId) { toast.info(t("hosts.fileOtherHost")); return; }
    handleAtMention(getRelativeFilePath(activeFileTab.filePath, activeFileTab.sourceCwd ?? undefined), false);
  }, [activeFileTab, selectedSession?.id, handleAtMention, workspaceHostId, t]);

  const handleCopyActiveFilePath = useCallback(() => {
    if (!activeFileTab) return;
    const relative = getRelativeFilePath(activeFileTab.filePath, activeFileTab.sourceCwd ?? undefined);
    copyText(relative).then(
      () => toast.success(t("appShell.copied")),
      () => toast.error(t("appShell.commandCopyFailed")),
    );
  }, [activeFileTab, t]);

  const handleDownloadActiveFile = useCallback(() => {
    if (!activeFileTab) return;
    const link = document.createElement("a");
    link.href = getFileApiUrl(activeFileTab.filePath, "download", activeFileTab.hostId, activeFileTab.sourceSessionId);
    link.download = activeFileTab.label;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }, [activeFileTab]);
  const handleRevealActiveFile = useCallback(() => {
    if (!activeFileTab) return;
    if (activeFileTab.sourceSessionId !== (selectedSession?.id ?? null)) {
      toast.info(t("appShell.revealSourceSession"));
      return;
    }
    if (activeFileTab.hostId !== workspaceHostId) { toast.info(t("hosts.fileOtherHost")); return; }
    setRevealTarget({ path: activeFileTab.filePath, hostId: activeFileTab.hostId });
    setRightView("explorer");
    setRightPanelOpen(true);
  }, [activeFileTab, selectedSession?.id, setRightPanelOpen, setRightView, workspaceHostId, t]);

  const handleSelectFileTab = useCallback((tabId: string) => {
    updateCurrentRightPanel((current) => ({
      ...current,
      activeTabId: tabId,
      rightView: "file",
    }));
  }, [updateCurrentRightPanel]);
  // Stable selectors for the memoized RightPanel: inline arrows here would be
  // new identities every render and defeat the memo boundary.
  const handleSelectRightView = useCallback((view: RightPanelView) => {
    setRightView(view);
  }, [setRightView]);

  const handleRevealDone = useCallback(() => {
    setRevealTarget((current) => current === revealTarget ? null : current);
  }, [revealTarget]);

  const handleToggleFileSearch = useCallback(() => {
    setFileSearchOpen((open) => !open);
  }, []);

  const handleCloseOtherFileTabs = useCallback(() => {
    updateCurrentRightPanel((current) => {
      const active = current.tabs.find((tab) => tab.id === current.activeTabId);
      if (!active) return current;
      return { ...current, tabs: [active] };
    });
  }, [updateCurrentRightPanel]);

  const handleCloseAllFileTabs = useCallback(() => {
    updateCurrentRightPanel((current) => ({
      ...current,
      tabs: [],
      activeTabId: null,
      rightView: "empty",
    }));
  }, [updateCurrentRightPanel]);

  const handleUpdateFileTab = useCallback(
    (
      tabId: string,
      patch: Partial<Pick<RightPanelTab, "rendererMode" | "wrapLines" | "scrollTop" | "diffLayout">>,
    ) => {
      updateCurrentRightPanel((current) => updateTabInState(current, tabId, patch));
    },
    [updateCurrentRightPanel],
  );

  const handleCompanionTreeOpenChange = useCallback(
    (open: boolean) => {
      updateCurrentRightPanel((current) =>
        current.companionTreeOpen === open ? current : { ...current, companionTreeOpen: open },
      );
    },
    [updateCurrentRightPanel],
  );

  const handleCompanionTreeWidthChange = useCallback(
    (width: number) => {
      updateCurrentRightPanel((current) =>
        current.companionTreeWidth === width ? current : { ...current, companionTreeWidth: width },
      );
    },
    [updateCurrentRightPanel],
  );

  const handleViewFullHistory = useCallback(() => {
    if (!selectedSession) return;
    // Exports are always served as attachments (stored-XSS hardening: omp
    // embeds transcript HTML unescaped), so download the file instead of
    // opening it in a tab.
    const link = document.createElement("a");
    link.href = `/api/sessions/${encodeURIComponent(selectedSession.id)}/export`;
    link.download = "";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }, [selectedSession]);

  // Show chat area if a session is selected, or if we have a cwd to start a new session in
  const newSessionHostKey = effectivePoolProject ? projectTargetId(effectivePoolProject) : newSessionHost ?? LOCAL_HOST_ID;
  const newSessionProject = effectivePoolProject ? projectIdentity(effectivePoolProject) : (workspaceOptions.cwd === effectiveNewSessionCwd && workspaceOptions.hostId === newSessionHostKey ? workspaceOptions.selectedProject : null) ?? effectiveNewSessionCwd ?? "";
  // The panel's target is the group the sidebar lists the project under: the cluster for a member's pinned project. The real host (above) is where the session runs.
  const newSessionGroupKey = projectTargetId(effectivePoolProject ?? { hostId: newSessionHostKey }, pools);
  const memberIds = new Set(pools.flatMap((pool) => pool.members.map((member) => member.hostId)));
  const creationTargets = [...(hosts ?? []).filter((host) => !memberIds.has(host.id) && (poolsLoaded || host.id === LOCAL_HOST_ID)).map((host) => ({ id: host.id, label: hostName(t, host) })), ...pools.map((pool) => ({ id: `pool:${pool.id}`, label: pool.label }))];
  const hasNewSessionHostPicker = creationTargets.length > 1;
  const hasNewSessionWorktreePicker = Boolean(
    worktreeCtx && !worktreeCtx.error && worktreeCtx.hostId === newSessionHostKey && !isEmbeddedCore()
    && comparableProjectPath(worktreeCtx.projectRoot) === comparableProjectPath(newSessionProject),
  );
  const chatHost = remoteHost ? hosts?.find((host) => host.id === currentHostId) : undefined;
  const settingsHostId = activeCwd ? activeHostId : currentHostId;
  // What Settings act for, as settingsHostId picks it: the sidebar's project, else the open session, the new chat, the pool project.
  const settingsTarget = activeCwd ? { hostId: activeHostId } : selectedSession ?? (newSessionCwd !== null ? { hostId: newSessionHostId } : effectivePoolProject);
  const clusterSettings = isClusterTarget(settingsTarget, settingsHostId, pools);
  const showChat = selectedSession !== null || effectiveNewSessionCwd !== null || effectivePoolProject !== null;
  const handleNewSessionInitialization = useCallback((initialization: string) => {
    setNewSessionCreation((current) => current.id === newSessionCreationId && current.initialization === undefined ? { ...current, initialization } : current);
    if (currentBlankTargetKey && newSessionCreationId) {
      const existing = blankSessionsRef.current.get(currentBlankTargetKey);
      if (!existing || existing.creationId === newSessionCreationId) {
        blankSessionsRef.current.set(currentBlankTargetKey, { creationId: newSessionCreationId, initialization });
      }
    }
  }, [currentBlankTargetKey, newSessionCreationId]);
  const handleSwitchNewSessionWorkspace = useCallback((project: ManagedProject) => {
    const switchVersion = ++workspaceSwitchVersionRef.current;
    const toKey = blankSessionTargetKey({
      cwd: project.poolId ? null : project.path,
      hostId: project.poolId ? undefined : project.hostId,
      poolId: project.poolId,
      projectId: project.projectId,
    });
    const sameHost = !project.poolId
      && !effectivePoolProject
      && (newSessionHost ?? LOCAL_HOST_ID) === (remoteHostId(project.hostId) ?? LOCAL_HOST_ID);
    const { moved, droppedUploads } = transferBlankSessionDraft(currentBlankTargetKey, toKey, {
      sameHost,
      targetHostId: project.hostId ?? LOCAL_HOST_ID,
    });
    if (workspaceSwitchVersionRef.current !== switchVersion) return;
    if (moved && droppedUploads > 0) {
      toast.info(t("appShell.crossHostUploadsDropped", { count: droppedUploads }));
    }
    suppressCwdRef.current = project.path;
    const keepPrimaryFox = primaryFoxMode && selectedSession === null;
    setActivePoolProject(project.poolId ? project : null);
    setActiveCwd(project.poolId ? null : project.path);
    setActiveHostId(project.poolId ? undefined : remoteHostId(project.hostId));
    handleNewSession(randomUUID(), project.poolId ? null : project.path, project.hostId, project);
    if (keepPrimaryFox) {
      pendingPrimaryFoxRef.current = true;
      setPrimaryFoxMode(true);
    }
    requestAnimationFrame(() => chatInputRef.current?.focus());
  }, [currentBlankTargetKey, effectivePoolProject, newSessionHost, handleNewSession, primaryFoxMode, selectedSession, t]);
  const activeBlankProjectKey = selectedSession === null && !primaryFoxMode && (effectiveNewSessionCwd || effectivePoolProject)
    ? blankProjectKeyForTarget(effectivePoolProject, effectiveNewSessionCwd, newSessionHost, newSessionProject)
    : null;
  const rawSessionCost = sessionStats?.cost;
  const hasSessionCost = showChat
    && rawSessionCost != null
    && Number.isFinite(rawSessionCost)
    && (rawSessionCost > 0 || (selectedSession !== null && sessionStats !== null));
  const sessionCostNumber = hasSessionCost
    ? (rawSessionCost > 0 && rawSessionCost < 0.01 ? rawSessionCost.toFixed(4) : rawSessionCost.toFixed(2))
    : null;
  const sessionCostDisplay = sessionCostNumber !== null ? `$${sessionCostNumber}` : null;
  // While restoring initial session from URL, don't show the placeholder
  const showPlaceholder = initialSessionRestored && !showChat;

  const [closePalette, setClosePalette] = useState<(() => void) | null>(null);
  const registerPaletteBack = useCallback((close: (() => void) | null) => setClosePalette(() => close), []);
  const sidebarHistory = useSidebarHistory({
    active: isMobile && (showChat || Boolean(initialSessionId)),
    ready: mobileSidebarReady,
    sidebarOpen,
    setSidebarOpen,
    panelOpen: rightPanelIsModal || Boolean(closeOverlay || closePalette || settingsTab || childId),
    closePanel: () => {
      if (closeOverlay) closeOverlay();
      else if (closePalette) closePalette();
      else if (settingsTab) {
        if (!settingsSearchClearRef.current?.()) setSettingsTab(null);
      } else if (rightPanelIsModal) closeRightPanel();
      else if (sessionMenuOpen) setSessionMenuOpen(false);
      else if (activeTopPanel) setActiveTopPanel(null);
      else if (chatInputRef.current?.dismissOverlay()) return true;
      else if (childId) selectChild(null);
      else return false;
      return true;
    },
    url: searchParams.toString(),
  });
  useEffect(() => {
    if (sidebarHistory.exitNeedsNativeBack) {
      toast.info(t("appShell.exitNativeBackTitle"), t("appShell.exitNativeBackDescription"));
    }
  }, [sidebarHistory.exitNeedsNativeBack, t]);

  // The sidebar search drives the chat's find-in-page highlights.
  const [chatSearchQuery, setChatSearchQuery] = useState("");
  // One jump per click: dropped once the chat used it, so reopening that session later starts at the bottom.
  const [searchMatchTarget, setSearchMatchTarget] = useState<SearchMatchTarget | null>(null);
  const clearSearchMatchTarget = useCallback((found: boolean) => {
    setSearchMatchTarget(null);
    if (!found) toast.info(t("commandPalette.notOnBranch"));
  }, [t]);
  // The sidebar reports only changes: a pending target belongs to the query it was picked under.
  const handleSearchQueryChange = useCallback((query: string, target?: SearchMatchTarget) => {
    setChatSearchQuery(query);
    setSearchMatchTarget(target ?? null);
  }, []);
  // A target still pending when another session opens must not jump when its own session reopens.
  useEffect(() => {
    setSearchMatchTarget((target) => (target && target.sessionId !== selectedSession?.id ? null : target));
  }, [selectedSession?.id]);

  // Phase 5A–5B: Primary FOX presence + zero-timer cross-host read-only briefing + Topic Missions
  const liveSessions = useLiveSessionsSnapshot();
  const { onlineHostCount, offlineHostCount } = useMemo(() => {
    if (!hosts) return { onlineHostCount: 1, offlineHostCount: 0 };
    let online = 0;
    for (const host of hosts) {
      if (isLinkUp(host.status)) online += 1;
    }
    return { onlineHostCount: online, offlineHostCount: hosts.length - online };
  }, [hosts]);
  const [localStartupGraceDone, setLocalStartupGraceDone] = useState(false);
  const localHostRow = useMemo(
    () => hosts?.find(isLocalRow) ?? null,
    [hosts],
  );
  const localHostStarting = !localStartupGraceDone && (
    hosts === null
    || (localHostRow?.daemonManaged === true && localHostRow.status === "offline" && localHostRow.hostVersion === null)
  );
  useEffect(() => {
    if (!localHostStarting) return;
    const timer = window.setTimeout(() => setLocalStartupGraceDone(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [localHostStarting]);
  const foxBriefing = useFoxBriefing({
    live: liveSessions,
    onlineHostCount,
    offlineHostCount,
  });
  const foxState = useFoxState({ live: liveSessions });
  const {
    state: foxStateData,
    ensureWorkspace: ensureFoxWorkspaceRequest,
    bindPrimarySession: bindPrimaryFoxSessionRequest,
    updateMission: updateFoxMissionRequest,
    decideApproval: decideFoxApprovalRequest,
    markInboxRead: markFoxInboxReadRequest,
    dismissInboxEvent: dismissFoxInboxEventRequest,
    runWorkerAction: runFoxWorkerActionRequest,
    getEmployeeDetail: getFoxEmployeeDetailRequest,
    hireEmployee: hireFoxEmployeeRequest,
    updateEmployee: updateFoxEmployeeRequest,
    fireEmployee: fireFoxEmployeeRequest,
    resetEmployeeContext: resetFoxEmployeeContextRequest,
  } = foxState;
  const foxWorkspaceDir = foxStateData?.workspaceDir ?? null;
  const isFoxCwd = useCallback(
    (cwd: string | null | undefined, hostId?: string | null) => Boolean(
      cwd
      && foxWorkspaceDir
      && (hostId ?? LOCAL_HOST_ID) === LOCAL_HOST_ID
      && comparableProjectPath(cwd) === comparableProjectPath(foxWorkspaceDir),
    ),
    [foxWorkspaceDir],
  );
  useEffect(() => {
    foxWorkspaceDirRef.current = foxWorkspaceDir;
    primaryFoxTargetRef.current = {
      sessionId: foxStateData?.primary.sessionId ?? null,
      hostId: foxStateData?.primary.hostId ?? LOCAL_HOST_ID,
    };
    bindPrimaryFoxSessionRef.current = (input) => {
      void bindPrimaryFoxSessionRequest(input);
    };
    rebindMovedPrimaryFoxRef.current = (oldId, newId) => {
      if (foxStateData?.primary.sessionId === oldId) {
        void bindPrimaryFoxSessionRequest({ sessionId: newId });
      }
    };
    updateFoxMissionSessionRef.current = (missionId, sessionId, cwd) => {
      void updateFoxMissionRequest(missionId, { sessionId, ...(cwd ? { cwd } : {}) });
    };
    rebindMovedFoxMissionRef.current = (oldId, newId) => {
      const moved = foxStateData?.missions.find((mission) => mission.sessionId === oldId);
      if (moved) void updateFoxMissionRequest(moved.missionId, { sessionId: newId });
    };
  }, [bindPrimaryFoxSessionRequest, updateFoxMissionRequest, foxStateData, foxWorkspaceDir]);
  const {
    briefing: foxBriefingData,
    loading: foxBriefingLoading,
    error: foxBriefingError,
    open: foxBriefingOpen,
    dismissed: foxBriefingDismissed,
    setOpen: setFoxBriefingOpen,
    dismiss: dismissFoxBriefing,
    acknowledgeItem: acknowledgeFoxBriefingItem,
    acknowledgeAll: acknowledgeAllFoxBriefingItems,
    refresh: refreshFoxBriefing,
  } = foxBriefing;
  useEffect(() => {
    closeFoxOverlaysRef.current = () => {
      setPrimaryFoxMode(false);
      setFoxBriefingOpen(false);
    };
  }, [setFoxBriefingOpen]);
  const primaryFox = useMemo(
    () => derivePrimaryFoxSummary({
      live: liveSessions,
      briefing: foxBriefingData,
      onlineHostCount,
      offlineHostCount,
      pendingApprovals: foxStateData?.pendingApprovals.length ?? 0,
      reading: foxBriefingLoading && !foxBriefingData,
    }),
    [liveSessions, foxBriefingData, foxBriefingLoading, onlineHostCount, offlineHostCount, foxStateData?.pendingApprovals.length],
  );
  const foxStatusLine = useMemo(
    () => formatFoxStatusLine(t, {
      statusKind: primaryFox.statusKind,
      runningCount: primaryFox.runningCount,
      attentionCount: primaryFox.attentionCount,
      deliverableCount: primaryFox.deliverableCount,
      offlineHostCount: primaryFox.offlineHostCount,
    }),
    [t, primaryFox],
  );
  const resolvedActiveMissionId = useMemo(() => {
    if (selectedSession && foxStateData) {
      const matched = foxStateData.missions.find(
        (mission) => sameSessionTarget({ id: mission.sessionId, hostId: mission.hostId }, selectedSession),
      );
      if (matched) return matched.missionId;
    }
    return !selectedSession ? activeFoxMissionId : null;
  }, [selectedSession, foxStateData, activeFoxMissionId]);
  const handleOpenFoxSession = useCallback(async (sessionId: string, hostId: string): Promise<boolean> => {
    const cached = liveSessions.sessions.find((session) => sameSessionTarget(session, { id: sessionId, hostId }));
    const resolved = cached ?? await fetchSessionForNavigation(sessionId, hostId);
    if (resolved && resolved !== "unavailable") {
      handleSelectSession(resolved, false);
      setFoxBriefingOpen(false);
      return true;
    }
    return false;
  }, [liveSessions.sessions, fetchSessionForNavigation, handleSelectSession, setFoxBriefingOpen]);
  const isViewingPrimaryFox = Boolean(
    (selectedSession && foxStateData?.primary.sessionId && sameSessionTarget(selectedSession, { id: foxStateData.primary.sessionId, hostId: foxStateData.primary.hostId }))
    || (selectedSession && isFoxCwd(selectedSession.cwd, selectedSession.hostId))
    || (selectedSession === null && primaryFoxMode),
  );
  isViewingPrimaryFoxRef.current = isViewingPrimaryFox;

  const activeCwdName = activeCwd ? getFileName(activeCwd) || activeCwd : null;
  const windowTitle = isViewingPrimaryFox
    ? `${t("fox.primaryTitle")} - ${appName}`
    : activeCwdName
      ? `${activeCwdName} - ${appName}`
      : appName;

  useEffect(() => {
    const syncWindowTitle = () => {
      if (document.title !== windowTitle) document.title = windowTitle;
    };

    syncWindowTitle();
    const observer = new MutationObserver(syncWindowTitle);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [windowTitle]);

  const handleOpenPrimaryFox = useCallback(async () => {
    if (isMobile) setSidebarOpen(false);
    setSettingsTab(null);
    setActiveFoxMissionId(null);

    const workspace = await ensureFoxWorkspaceRequest();
    const foxCwd = workspace?.cwd ?? foxWorkspaceDir ?? null;
    if (foxCwd) {
      foxWorkspaceDirRef.current = foxCwd;
      setActivePoolProject(null);
      setActiveCwd(foxCwd);
      setActiveHostId(undefined);
    }

    const boundSessionId = foxStateData?.primary.sessionId ?? null;
    const boundHostId = foxStateData?.primary.hostId ?? LOCAL_HOST_ID;
    const boundMatchesFoxWorkspace = Boolean(
      foxCwd
      && (!foxStateData?.primary.cwd || comparableProjectPath(foxStateData.primary.cwd) === comparableProjectPath(foxCwd)),
    );
    let failedBoundSessionId: string | null = null;
    if (boundSessionId && boundMatchesFoxWorkspace) {
      const opened = await handleOpenFoxSession(boundSessionId, boundHostId);
      if (opened) {
        setPrimaryFoxMode(true);
        return;
      }
      failedBoundSessionId = boundSessionId;
    }

    if (foxCwd) {
      const foxCwdKey = comparableProjectPath(foxCwd);
      const existingFoxSession = [...liveSessions.sessions]
        .filter((session) =>
          (session.hostId ?? LOCAL_HOST_ID) === LOCAL_HOST_ID
          && comparableProjectPath(session.cwd) === foxCwdKey
          && session.id !== failedBoundSessionId,
        )
        .sort((a, b) => (Date.parse(b.lastMessageAt ?? b.modified) || 0) - (Date.parse(a.lastMessageAt ?? a.modified) || 0))[0];
      if (existingFoxSession) {
        const openedExisting = await handleOpenFoxSession(existingFoxSession.id, LOCAL_HOST_ID);
        if (openedExisting) {
          void bindPrimaryFoxSessionRequest({ sessionId: existingFoxSession.id, hostId: LOCAL_HOST_ID, cwd: foxCwd });
          setPrimaryFoxMode(true);
          return;
        }
      }
    }

    if (boundSessionId && foxCwd) {
      void bindPrimaryFoxSessionRequest({ sessionId: null, hostId: LOCAL_HOST_ID, cwd: foxCwd });
    }

    handleNewSession(randomUUID(), foxCwd, LOCAL_HOST_ID);
    pendingPrimaryFoxRef.current = true;
    setPrimaryFoxMode(true);
    const hasUrgentBriefing = Boolean(
      foxBriefingData
      && (foxBriefingData.partial || foxBriefingData.items.some((item) => item.kind === "attention" || item.kind === "error")),
    );
    setFoxBriefingOpen(hasUrgentBriefing);
    void refreshFoxBriefing();
    requestAnimationFrame(() => chatInputRef.current?.focus());
  }, [
    isMobile,
    setSidebarOpen,
    ensureFoxWorkspaceRequest,
    foxWorkspaceDir,
    foxStateData?.primary.sessionId,
    foxStateData?.primary.hostId,
    foxStateData?.primary.cwd,
    liveSessions.sessions,
    foxBriefingData,
    handleOpenFoxSession,
    bindPrimaryFoxSessionRequest,
    handleNewSession,
    setFoxBriefingOpen,
    refreshFoxBriefing,
  ]);
  handleOpenPrimaryFoxRef.current = handleOpenPrimaryFox;

  const pendingFoxPromptRef = useRef<string | null>(null);
  const handleRunFoxPrompt = useCallback(async (prompt: string) => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    pendingFoxPromptRef.current = trimmed;
    await handleOpenPrimaryFox();
    const deliver = () => {
      const text = pendingFoxPromptRef.current;
      if (!text) return false;
      const handle = chatInputRef.current;
      if (!handle) return false;
      pendingFoxPromptRef.current = null;
      handle.insertText(text);
      handle.focus();
      return true;
    };
    if (!deliver()) {
      requestAnimationFrame(() => {
        void deliver();
      });
    }
  }, [handleOpenPrimaryFox]);

  useEffect(() => {
    const text = pendingFoxPromptRef.current;
    if (!text || settingsTab !== null || !isViewingPrimaryFox) return;
    let rafId = 0;
    const deliver = () => {
      const queued = pendingFoxPromptRef.current;
      if (!queued) return true;
      const handle = chatInputRef.current;
      if (!handle) return false;
      pendingFoxPromptRef.current = null;
      handle.insertText(queued);
      handle.focus();
      return true;
    };
    if (!deliver()) {
      rafId = requestAnimationFrame(() => {
        void deliver();
      });
    }
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [isViewingPrimaryFox, settingsTab, selectedSession?.id, newSessionCwd]);

  useEffect(() => {
    if (initialFoxLandedRef.current || initialSessionId !== null || initialNavigation.requestedCwd !== null) {
      return;
    }
    if (selectedSession !== null || newSessionCwd !== null || newSessionPoolProject !== null) {
      initialFoxLandedRef.current = true;
      return;
    }
    if (foxStateData === null || localHostStarting) {
      return;
    }
    initialFoxLandedRef.current = true;
    void handleOpenPrimaryFox();
  }, [
    initialSessionId,
    initialNavigation.requestedCwd,
    selectedSession,
    newSessionCwd,
    newSessionPoolProject,
    foxStateData,
    localHostStarting,
    handleOpenPrimaryFox,
  ]);
  const handleOpenFoxBriefingItem = useCallback(async (sessionId: string, hostId: string, item?: FoxBriefingItem) => {
    if (item && item.kind !== "attention") {
      void acknowledgeFoxBriefingItem(item.id);
    }
    const opened = await handleOpenFoxSession(sessionId, hostId);
    if (!opened && item) {
      void acknowledgeFoxBriefingItem(item.id);
      toast.info(t("fox.briefingSessionUnavailable"));
    }
  }, [acknowledgeFoxBriefingItem, handleOpenFoxSession, t]);
  const handleDecideFoxApproval = useCallback(async (
    approvalId: string,
    input: { decision: "allow_once" | "always_allow" | "deny"; ruleScope?: "mission" | "workspace"; denyReason?: string },
  ) => {
    const outcome = await decideFoxApprovalRequest(approvalId, input);
    if (outcome.approval && outcome.approval.status !== "pending") {
      const resolvedApproval = outcome.approval;
      setSettledFoxApprovals((prev) => [resolvedApproval, ...prev.filter((item) => item.id !== resolvedApproval.id)].slice(0, 6));
    }
    return outcome;
  }, [decideFoxApprovalRequest]);

  const heroFoxBriefingAuto = selectedSession === null
    && !foxBriefingDismissed
    && !localHostStarting
    && foxBriefingData !== null
    && (
      foxBriefingData.items.length > 0
      || (foxBriefingData.partial && foxBriefingData.hosts.some((host) => host.online))
    );
  const showFoxBriefingCard = foxBriefingOpen || heroFoxBriefingAuto;

  const foxBrandButton = (
    <FoxBrandButton
      state={primaryFox.summary.visualState}
      hasError={primaryFox.hasError}
      runningCount={primaryFox.runningCount}
      attentionCount={primaryFox.attentionCount}
      deliverableCount={primaryFox.deliverableCount}
      offlineHostCount={primaryFox.offlineHostCount}
      statusLine={foxStatusLine}
      active={isViewingPrimaryFox}
      appVersion={process.env.OMP_WEB_PUBLIC_APP_VERSION}
      disableHoverCard={isMobile}
      onClick={() => { void handleOpenPrimaryFox(); }}
    />
  );

  const foxBriefingNode = showFoxBriefingCard ? (
    <FoxBriefingCard
      visualState={primaryFox.summary.visualState}
      hasError={primaryFox.hasError}
      briefing={foxBriefingData}
      loading={foxBriefingLoading}
      error={foxBriefingError}
      agentToolsEnabled={foxStateData?.agentToolsEnabled}
      onRefresh={() => { void refreshFoxBriefing(); }}
      onClose={dismissFoxBriefing}
      onSelectSession={(sessionId, hostId, item) => { void handleOpenFoxBriefingItem(sessionId, hostId, item); }}
      onAcknowledgeItem={(item) => { void acknowledgeFoxBriefingItem(item.id); }}
      onAcknowledgeAll={() => { void acknowledgeAllFoxBriefingItems(); }}
    />
  ) : null;

  const visibleFoxApprovals = useMemo(() => {
    const pending = foxStateData?.pendingApprovals ?? [];
    const pendingIds = new Set(pending.map((item) => item.id));
    const matchesCurrentScope = (approval: FoxApprovalRequest) => {
      if (showFoxBriefingCard) return true;
      if (selectedSession && (approval.sessionId === selectedSession.id || approval.workerSessionId === selectedSession.id)) return true;
      if (resolvedActiveMissionId && approval.missionId === resolvedActiveMissionId) return true;
      return false;
    };
    const merged: FoxApprovalRequest[] = [
      ...pending.filter(matchesCurrentScope),
      ...settledFoxApprovals.filter((item) => !pendingIds.has(item.id) && matchesCurrentScope(item)),
    ];
    return merged;
  }, [foxStateData?.pendingApprovals, settledFoxApprovals, showFoxBriefingCard, selectedSession, resolvedActiveMissionId]);

  useEffect(() => {
    if (!takeOverReturn) return;
    if (!selectedSession) {
      setTakeOverReturn(null);
      return;
    }
    const returnedToParent = Boolean(
      takeOverReturn.returnSessionId
      && sameSessionTarget(selectedSession, { id: takeOverReturn.returnSessionId, hostId: takeOverReturn.returnHostId }),
    );
    if (
      returnedToParent
      || (takeOverReturn.returnKind === "primary" && isViewingPrimaryFox)
      || !sameSessionTarget(selectedSession, { id: takeOverReturn.workerSessionId, hostId: takeOverReturn.workerHostId })
    ) {
      setTakeOverReturn(null);
    }
  }, [takeOverReturn, selectedSession, isViewingPrimaryFox]);

  const viewingTakenOverWorker = Boolean(
    takeOverReturn
    && selectedSession
    && sameSessionTarget(selectedSession, { id: takeOverReturn.workerSessionId, hostId: takeOverReturn.workerHostId }),
  );
  const workbenchMissionId = resolvedActiveMissionId ?? (viewingTakenOverWorker ? takeOverReturn?.missionId ?? null : null);
  const foxWorkbench = useFoxWorkbench({
    missionId: workbenchMissionId,
    live: liveSessions,
    onStateMutated: foxState.refresh,
  });
  const {
    workbench: foxWorkbenchData,
    loading: foxWorkbenchLoading,
    error: foxWorkbenchError,
    selectedWorkerId: foxSelectedWorkerId,
    setSelectedWorkerId: setFoxSelectedWorkerId,
    workerLive: foxWorkerLive,
    workerLiveLoading: foxWorkerLiveLoading,
    refreshWorkerLive: refreshFoxWorkerLive,
    runMissionAction: runFoxWorkbenchAction,
    toggleEvidenceCheckOff: toggleFoxEvidenceCheckOff,
  } = foxWorkbench;

  const primaryFoxWorkers = useMemo<FoxWorkerLiveSummary[]>(() => {
    const raw = foxStateData?.projectWorkers ?? [];
    return raw.map((w) => ({
      sessionId: w.sessionId,
      hostId: w.hostId,
      hostLabel: w.hostLabel,
      name: `${w.projectName}${w.lane && w.lane !== "default" ? ` (${w.lane})` : ""}`,
      cwd: w.cwd,
      running: w.running,
      awaitingInput: w.awaitingInput,
      errored: w.errored,
      stalled: w.stalled,
      modified: new Date(w.updatedAt || w.createdAt || Date.now()).toISOString(),
      lastOutputPreview: w.lastOutputPreview || w.taskSummary,
      changedFiles: w.changedFiles,
      workerId: w.workerId,
      projectRoot: w.projectRoot,
      projectName: w.projectName,
      lane: w.lane,
      branch: w.branch,
      isWorktree: w.isWorktree,
      ...(w.employeeId ? { employeeId: w.employeeId } : {}),
      ...(w.employeeName ? { employeeName: w.employeeName } : {}),
      ...(w.employeeSlug ? { employeeSlug: w.employeeSlug } : {}),
      ...(w.readOnly !== undefined ? { readOnly: w.readOnly } : {}),
      unreadCount: w.unreadCount,
      status: w.status,
    }));
  }, [foxStateData?.projectWorkers]);
  const primaryFoxInbox = useMemo<FoxInboxEvent[]>(() => foxStateData?.inbox ?? [], [foxStateData?.inbox]);
  const foxEmployees = useMemo<FoxEmployeeLiveSummary[]>(() => foxStateData?.employees ?? [], [foxStateData?.employees]);
  const foxTeamProjectOptions = useMemo(
    () => workspaceOptions.projects.map((p) => ({
      path: p.path,
      name: p.alias?.trim() || getFileName(p.path) || p.path,
    })),
    [workspaceOptions.projects],
  );
  const foxThreads = useMemo<FoxSidebarThreadSummary[]>(() => {
    if (!foxWorkspaceDir) return [];
    const foxCwdKey = comparableProjectPath(foxWorkspaceDir);
    return [...liveSessions.sessions]
      .filter((s) => (s.hostId ?? LOCAL_HOST_ID) === LOCAL_HOST_ID && comparableProjectPath(s.cwd) === foxCwdKey)
      .sort((a, b) => (Date.parse(b.lastMessageAt ?? b.modified) || 0) - (Date.parse(a.lastMessageAt ?? a.modified) || 0))
      .map((s) => ({
        id: s.id,
        name: s.name,
        firstMessage: s.firstMessage,
        modified: s.lastMessageAt ?? s.modified,
        running: liveSessions.runningSessionIds.has(s.id),
      }));
  }, [foxWorkspaceDir, liveSessions.sessions, liveSessions.runningSessionIds]);
  const [foxHireOpenNonce, setFoxHireOpenNonce] = useState(0);
  const handleOpenFoxTeam = useCallback((openHire = false) => {
    setRightView("custom:fox-team");
    setRightPanelOpen(true);
    if (openHire) setFoxHireOpenNonce((n) => n + 1);
  }, [setRightView, setRightPanelOpen]);
  const handleStartNewFoxThread = useCallback(async () => {
    if (isMobile) setSidebarOpen(false);
    setSettingsTab(null);
    setActiveFoxMissionId(null);
    const workspace = await ensureFoxWorkspaceRequest();
    const foxCwd = workspace?.cwd ?? foxWorkspaceDir ?? null;
    if (foxCwd) {
      foxWorkspaceDirRef.current = foxCwd;
      setActivePoolProject(null);
      setActiveCwd(foxCwd);
      setActiveHostId(undefined);
    }
    handleNewSession(randomUUID(), foxCwd, LOCAL_HOST_ID);
    pendingPrimaryFoxRef.current = true;
    setPrimaryFoxMode(true);
    requestAnimationFrame(() => chatInputRef.current?.focus());
  }, [isMobile, setSidebarOpen, ensureFoxWorkspaceRequest, foxWorkspaceDir, handleNewSession]);
  const handleSelectFoxThread = useCallback((sessionId: string) => {
    const target = liveSessions.sessions.find((s) => s.id === sessionId);
    if (!target) return;
    if (isMobile) setSidebarOpen(false);
    setSettingsTab(null);
    setActiveFoxMissionId(null);
    handleSelectSession(target, false);
    void bindPrimaryFoxSessionRequest({
      sessionId: target.id,
      hostId: target.hostId ?? LOCAL_HOST_ID,
      cwd: target.cwd || null,
    });
  }, [liveSessions.sessions, isMobile, setSidebarOpen, handleSelectSession, bindPrimaryFoxSessionRequest]);
  const handleSwitchToWorkspaceFromFox = useCallback((projectPath: string) => {
    const project = workspaceOptions.projects.find(
      (p) => comparableProjectPath(p.path) === comparableProjectPath(projectPath),
    );
    if (!project) return;
    if (isMobile) setSidebarOpen(false);
    setPrimaryFoxMode(false);
    pendingPrimaryFoxRef.current = false;
    const hostId = project.hostId ?? LOCAL_HOST_ID;
    handleCwdChange(project.path, project.path, hostId, project);
    if (!project.poolId) {
      handleNewSession(randomUUID(), project.path, hostId);
    }
  }, [workspaceOptions.projects, isMobile, setSidebarOpen, handleCwdChange, handleNewSession]);
  const unreadFoxInboxCount = foxStateData?.unreadInboxCount ?? 0;
  const hasPrimaryFoxTabs = Boolean(
    !workbenchMissionId
    && (isViewingPrimaryFox || (viewingTakenOverWorker && takeOverReturn?.returnKind === "primary")),
  );

  useEffect(() => {
    if (!hasPrimaryFoxTabs || primaryFoxWorkers.length === 0) return;
    if (!foxSelectedWorkerId || !primaryFoxWorkers.some((w) => w.sessionId === foxSelectedWorkerId)) {
      setFoxSelectedWorkerId(primaryFoxWorkers[0].sessionId);
    }
  }, [hasPrimaryFoxTabs, primaryFoxWorkers, foxSelectedWorkerId, setFoxSelectedWorkerId]);

  useEffect(() => {
    if (!workbenchMissionId && !hasPrimaryFoxTabs && rightView.startsWith("custom:fox-")) {
      setRightView("empty");
      return;
    }
    if (
      hasPrimaryFoxTabs
      && !workbenchMissionId
      && (rightView === "empty" || rightView === "explorer" || rightView === "git" || rightView === "worktrees"
        || (isEmbeddedCore() && rightView.startsWith("custom:fox-") && rightView !== "custom:fox-brain"))
    ) {
      setRightView(isEmbeddedCore() ? "custom:fox-brain" : "custom:fox-team");
    }
  }, [workbenchMissionId, hasPrimaryFoxTabs, rightView, setRightView]);

  const handleOpenFoxFile = useCallback(
    (filePath: string, hostId: string, cwd: string, sessionId?: string) => {
      handleOpenFile(filePath, getFileName(filePath), {
        hostId,
        cwd: cwd || null,
        sessionId: sessionId ?? null,
      });
    },
    [handleOpenFile],
  );
  const handleInspectFoxWorker = useCallback((workerSessionId: string) => {
    setFoxSelectedWorkerId(workerSessionId);
    setRightView("custom:fox-live");
    setRightPanelOpen(true);
    void refreshFoxWorkerLive(workerSessionId);
  }, [setFoxSelectedWorkerId, setRightView, setRightPanelOpen, refreshFoxWorkerLive]);
  const handleInspectFoxFleetWorker = useCallback((worker: FoxWorkerLiveSummary) => {
    handleInspectFoxWorker(worker.sessionId);
  }, [handleInspectFoxWorker]);
  const handleSendFoxWorkerFollowUp = useCallback(async (sessionId: string, message: string) => {
    const outcome = await runFoxWorkerActionRequest(sessionId, { action: "follow_up", message });
    if (outcome.ok) {
      await refreshFoxWorkerLive(sessionId);
    }
    return outcome;
  }, [runFoxWorkerActionRequest, refreshFoxWorkerLive]);
  const handleRunFoxWorkerAction = useCallback(async (
    sessionId: string,
    action: "diff" | "merge" | "cleanup" | "archive" | "abort",
    options?: { force?: boolean },
  ) => {
    const outcome = await runFoxWorkerActionRequest(sessionId, {
      action,
      ...(options?.force ? { force: true } : {}),
    });
    if (outcome.ok && action !== "diff") {
      await refreshFoxWorkerLive(sessionId);
    }
    return outcome;
  }, [runFoxWorkerActionRequest, refreshFoxWorkerLive]);
  const handleArchivePrimaryFoxWorker = useCallback(async (sessionId: string) => {
    await runFoxWorkerActionRequest(sessionId, { action: "archive" });
  }, [runFoxWorkerActionRequest]);
  const handleAskFoxFromInbox = useCallback((item: FoxInboxEvent) => {
    void markFoxInboxReadRequest([item.id]);
    const projectLabel = item.projectName || item.title;
    const summary = item.summary.trim().slice(0, 200);
    const prompt = t("fox.inbox.askPrompt", { project: projectLabel, summary });
    chatInputRef.current?.insertText(prompt);
    requestAnimationFrame(() => chatInputRef.current?.focus());
  }, [markFoxInboxReadRequest, t]);
  const handleMentionFoxEmployee = useCallback((employee: FoxEmployeeLiveSummary) => {
    const prompt = t("fox.team.assignPrompt", { slug: employee.persona.slug });
    const insertAndFocus = () => {
      chatInputRef.current?.insertText(prompt);
      requestAnimationFrame(() => chatInputRef.current?.focus());
    };
    if (!isViewingPrimaryFox) {
      void handleOpenPrimaryFox().then(() => {
        requestAnimationFrame(insertAndFocus);
      });
      return;
    }
    insertAndFocus();
  }, [isViewingPrimaryFox, handleOpenPrimaryFox, t]);
  const handleDispatchWorkspacePrompt = useCallback((workspace: { path: string; name: string }) => {
    const prompt = t("fox.projects.dispatchWorkspacePrompt", { name: workspace.name });
    const insertAndFocus = () => {
      chatInputRef.current?.insertText(prompt);
      requestAnimationFrame(() => chatInputRef.current?.focus());
    };
    if (!isViewingPrimaryFox) {
      void handleOpenPrimaryFox().then(() => {
        requestAnimationFrame(insertAndFocus);
      });
      return;
    }
    insertAndFocus();
  }, [isViewingPrimaryFox, handleOpenPrimaryFox, t]);
  const handleTakeOverWorker = useCallback(async (worker: { sessionId: string; hostId: string; name: string }) => {
    const currentWorkbench = foxWorkbenchData;
    const primaryTarget = primaryFoxTargetRef.current;
    const returnHostId = selectedSession?.hostId ?? primaryTarget.hostId ?? LOCAL_HOST_ID;
    const returnSessionId = foxStateData?.primary.sessionId ?? primaryTarget.sessionId ?? selectedSession?.id ?? null;
    const opening = await handleOpenFoxSession(worker.sessionId, worker.hostId);
    if (!opening) return;
    if (currentWorkbench) {
      setTakeOverReturn({
        returnKind: "mission",
        missionId: currentWorkbench.mission.missionId,
        returnTitle: currentWorkbench.mission.title,
        returnSessionId: currentWorkbench.mission.sessionId,
        returnHostId: currentWorkbench.mission.hostId,
        workerSessionId: worker.sessionId,
        workerHostId: worker.hostId,
        workerName: worker.name,
      });
    } else {
      setTakeOverReturn({
        returnKind: "primary",
        missionId: null,
        returnTitle: t("fox.primaryTitle"),
        returnSessionId,
        returnHostId,
        workerSessionId: worker.sessionId,
        workerHostId: worker.hostId,
        workerName: worker.name,
      });
    }
    if (isMobile) setRightPanelOpen(false);
  }, [foxWorkbenchData, foxStateData?.primary.sessionId, selectedSession?.id, selectedSession?.hostId, handleOpenFoxSession, isMobile, setRightPanelOpen, t]);
  const handleReturnFromTakeOver = useCallback(async () => {
    if (!takeOverReturn) return;
    const target = takeOverReturn;
    setTakeOverReturn(null);
    if (target.returnKind === "mission") {
      setActiveFoxMissionId(target.missionId);
      if (target.returnSessionId && !target.returnSessionId.startsWith("fox-mission:")) {
        await handleOpenFoxSession(target.returnSessionId, target.returnHostId);
      }
      setRightView("custom:fox-live");
      setRightPanelOpen(true);
    } else {
      await handleOpenPrimaryFox();
      setRightView("custom:fox-projects");
      setRightPanelOpen(true);
    }
  }, [takeOverReturn, handleOpenFoxSession, handleOpenPrimaryFox, setRightView, setRightPanelOpen]);
  const handleRunFoxWorkbenchAction = useCallback(
    (action: "pause" | "resume" | "stop" | "complete") => runFoxWorkbenchAction(action),
    [runFoxWorkbenchAction],
  );
  const handleCompleteFoxMission = useCallback(
    () => runFoxWorkbenchAction("complete"),
    [runFoxWorkbenchAction],
  );
  const handleToggleFoxEvidenceCheckOff = useCallback(
    (evidenceId: string, checkedOff: boolean) => toggleFoxEvidenceCheckOff(evidenceId, checkedOff),
    [toggleFoxEvidenceCheckOff],
  );

  const foxCustomTabs = useMemo<RightPanelCustomTab[]>(() => {
    if (!workbenchMissionId) {
      if (!hasPrimaryFoxTabs) return EMPTY_FOX_CUSTOM_TABS;
      const runningWorkersCount = primaryFoxWorkers.filter((w) => w.running).length;
      const needsInputWorkersCount = primaryFoxWorkers.filter((w) => w.awaitingInput || w.errored).length;
      const specializedTeamCount = foxEmployees.filter((e) => e.enabled && e.id !== "fox-coordinator").length;
      const brainCount = foxBriefingData?.items.length ?? 0;
      const tabs: RightPanelCustomTab[] = [
        {
          id: "custom:fox-team",
          panelId: "workspace-file-panel-fox-team",
          label: t("fox.team.tabLabel"),
          icon: <Users size={14} strokeWidth={1.8} />,
          badge: specializedTeamCount,
          render: () => (
            <FoxTeamPanel
              employees={foxEmployees}
              availableProjects={foxTeamProjectOptions}
              openHireNonce={foxHireOpenNonce}
              onHire={hireFoxEmployeeRequest}
              onUpdate={updateFoxEmployeeRequest}
              onFire={fireFoxEmployeeRequest}
              onResetContext={resetFoxEmployeeContextRequest}
              onLoadDetail={getFoxEmployeeDetailRequest}
              onMentionEmployee={handleMentionFoxEmployee}
              onInspectWorker={handleInspectFoxWorker}
            />
          ),
        },
        {
          id: "custom:fox-projects",
          panelId: "workspace-file-panel-fox-projects",
          label: t("fox.projects.tabLabel"),
          icon: <FolderGit2 size={14} strokeWidth={1.8} />,
          badge: runningWorkersCount + unreadFoxInboxCount,
          render: () => (
            <FoxProjectsPanel
              workers={primaryFoxWorkers}
              inbox={primaryFoxInbox}
              workspaces={foxTeamProjectOptions}
              onInspectWorker={handleInspectFoxWorker}
              onTakeOver={(worker) => { void handleTakeOverWorker(worker); }}
              onArchiveWorker={handleArchivePrimaryFoxWorker}
              onMarkInboxRead={() => { void markFoxInboxReadRequest("all"); }}
              onAskFox={handleAskFoxFromInbox}
              onDispatchWorkspace={handleDispatchWorkspacePrompt}
            />
          ),
        },
        {
          id: "custom:fox-live",
          panelId: "workspace-file-panel-fox-live",
          label: t("fox.workbench.tabLive"),
          icon: <Radio size={14} strokeWidth={1.8} />,
          badge: needsInputWorkersCount,
          badgeColor: needsInputWorkersCount > 0 ? "var(--status-warning)" : undefined,
          render: () => (
            <FoxLivePanel
              workers={primaryFoxWorkers}
              selectedWorkerId={foxSelectedWorkerId}
              onSelectWorker={setFoxSelectedWorkerId}
              workerLive={foxWorkerLive}
              loading={foxWorkerLiveLoading}
              onRefresh={() => { void refreshFoxWorkerLive(); }}
              onTakeOver={(worker) => { void handleTakeOverWorker(worker); }}
              onOpenChangedFile={handleOpenFoxFile}
              onSendFollowUp={handleSendFoxWorkerFollowUp}
              onRunWorktreeAction={handleRunFoxWorkerAction}
            />
          ),
        },
        {
          id: "custom:fox-brain",
          panelId: "workspace-file-panel-fox-brain",
          label: t("fox.brain.tabLabel"),
          icon: <Brain size={14} strokeWidth={1.8} />,
          badge: brainCount,
          render: () => (
            <FoxBrainPanel
              briefing={foxBriefingData}
              briefingLoading={foxBriefingLoading}
              onRefreshBriefing={() => { void refreshFoxBriefing(); }}
              onJumpToSession={(sessionId, hostId, item) => {
                void handleOpenFoxBriefingItem(sessionId, hostId, item);
              }}
              onMarkBriefingRead={(itemId) => { void acknowledgeFoxBriefingItem(itemId); }}
              onMarkAllBriefingRead={() => { void acknowledgeAllFoxBriefingItems(); }}
              onOpenSettings={() => setSettingsTab("fox")}
            />
          ),
        },
      ];
      return isEmbeddedCore() ? tabs.filter((tab) => tab.id === "custom:fox-brain") : tabs;
    }
    const wb = foxWorkbenchData;
    const runningWorkersCount = wb ? wb.workers.filter((w) => w.running).length : 0;
    const stalledWorkersCount = wb ? wb.workers.filter((w) => w.stalled).length : 0;
    const artifactsBadge = wb
      ? wb.completionGate.staleCount + Math.max(0, wb.completionGate.totalCriteriaCount - wb.completionGate.checkedOffCount)
      : 0;
    const hasStaleEvidence = Boolean(wb && wb.completionGate.staleCount > 0);
    return [
      {
        id: "custom:fox-tasks",
        panelId: "workspace-file-panel-fox-tasks",
        label: t("fox.workbench.tabTasks"),
        icon: <ListChecks size={14} strokeWidth={1.8} />,
        badge: runningWorkersCount,
        render: () => wb ? (
          <FoxTasksPanel
            workbench={wb}
            onInspectWorker={handleInspectFoxWorker}
            onRunAction={handleRunFoxWorkbenchAction}
          />
        ) : (
          <div className="fox-wb-panel" data-testid="fox-tasks-panel">
            <div className="fox-wb-muted">{foxWorkbenchError ?? t("fox.workbench.loading")}</div>
          </div>
        ),
      },
      {
        id: "custom:fox-live",
        panelId: "workspace-file-panel-fox-live",
        label: t("fox.workbench.tabLive"),
        icon: <Radio size={14} strokeWidth={1.8} />,
        badge: stalledWorkersCount,
        badgeColor: stalledWorkersCount > 0 ? "var(--status-warning)" : undefined,
        render: () => (
          <FoxLivePanel
            workers={wb?.workers ?? []}
            selectedWorkerId={foxSelectedWorkerId}
            onSelectWorker={setFoxSelectedWorkerId}
            workerLive={foxWorkerLive}
            loading={foxWorkbenchLoading || foxWorkerLiveLoading}
            onRefresh={() => { void refreshFoxWorkerLive(); }}
            onTakeOver={(worker) => { void handleTakeOverWorker(worker); }}
            onOpenChangedFile={handleOpenFoxFile}
            onSendFollowUp={handleSendFoxWorkerFollowUp}
            onRunWorktreeAction={handleRunFoxWorkerAction}
          />
        ),
      },
      {
        id: "custom:fox-artifacts",
        panelId: "workspace-file-panel-fox-artifacts",
        label: t("fox.workbench.tabArtifacts"),
        icon: <FileCheck2 size={14} strokeWidth={1.8} />,
        badge: artifactsBadge,
        badgeColor: hasStaleEvidence ? "var(--status-warning)" : undefined,
        render: () => wb ? (
          <FoxArtifactsPanel
            workbench={wb}
            onToggleCheckOff={handleToggleFoxEvidenceCheckOff}
            onOpenArtifact={handleOpenFoxFile}
            onCompleteMission={handleCompleteFoxMission}
          />
        ) : (
          <div className="fox-wb-panel" data-testid="fox-artifacts-panel">
            <div className="fox-wb-muted">{foxWorkbenchError ?? t("fox.workbench.loading")}</div>
          </div>
        ),
      },
    ];
  }, [
    workbenchMissionId,
    hasPrimaryFoxTabs,
    primaryFoxWorkers,
    primaryFoxInbox,
    foxEmployees,
    foxTeamProjectOptions,
    foxHireOpenNonce,
    foxBriefingData,
    foxBriefingLoading,
    refreshFoxBriefing,
    handleOpenFoxBriefingItem,
    acknowledgeFoxBriefingItem,
    acknowledgeAllFoxBriefingItems,
    setSettingsTab,
    unreadFoxInboxCount,
    foxWorkbenchData,
    foxWorkbenchError,
    foxWorkbenchLoading,
    foxSelectedWorkerId,
    setFoxSelectedWorkerId,
    foxWorkerLive,
    foxWorkerLiveLoading,
    refreshFoxWorkerLive,
    t,
    handleInspectFoxWorker,
    handleRunFoxWorkbenchAction,
    handleTakeOverWorker,
    handleOpenFoxFile,
    handleSendFoxWorkerFollowUp,
    handleRunFoxWorkerAction,
    handleArchivePrimaryFoxWorker,
    markFoxInboxReadRequest,
    handleAskFoxFromInbox,
    handleDispatchWorkspacePrompt,
    handleMentionFoxEmployee,
    hireFoxEmployeeRequest,
    updateFoxEmployeeRequest,
    fireFoxEmployeeRequest,
    resetFoxEmployeeContextRequest,
    getFoxEmployeeDetailRequest,
    handleToggleFoxEvidenceCheckOff,
    handleCompleteFoxMission,
  ]);

  const showFoxFleetStrip = Boolean(resolvedActiveMissionId && foxWorkbenchData && foxWorkbenchData.workers.length > 0);
  const showPrimaryFoxFleet = Boolean(isViewingPrimaryFox && !resolvedActiveMissionId && primaryFoxWorkers.length > 0);
  const showPrimaryFoxInbox = Boolean(isViewingPrimaryFox && unreadFoxInboxCount > 0);
  const foxTopExtensionNode = (isViewingPrimaryFox || viewingTakenOverWorker || showFoxFleetStrip || showPrimaryFoxFleet || showPrimaryFoxInbox || visibleFoxApprovals.length > 0 || foxBriefingNode) ? (
    <>
      {isViewingPrimaryFox && (
        <FoxPrimaryHeader
          visualState={primaryFox.summary.visualState}
          hasError={primaryFox.hasError}
          statusLine={foxStatusLine}
          briefingOpen={showFoxBriefingCard}
          briefingBadgeCount={(foxBriefingData?.items.length ?? 0) + unreadFoxInboxCount}
          isNewConversation={selectedSession === null}
          workspaceCount={workspaceOptions.projects.length}
          onOpenMemory={() => setSettingsTab("fox")}
          onToggleBriefing={() => {
            if (showFoxBriefingCard) {
              dismissFoxBriefing();
            } else {
              setFoxBriefingOpen(true);
              void refreshFoxBriefing();
            }
          }}
          onOpenSettings={() => setSettingsTab("fox")}
          onInsertStarter={(prompt) => {
            chatInputRef.current?.insertText(prompt);
            requestAnimationFrame(() => chatInputRef.current?.focus());
          }}
        />
      )}
      {viewingTakenOverWorker && takeOverReturn && (
        <div className="fox-takeover-return-banner" data-testid="fox-takeover-return-banner">
          <span className="fox-takeover-return-text">
            {t("fox.takeOver.banner", { worker: takeOverReturn.workerName, mission: takeOverReturn.returnTitle })}
          </span>
          <button
            type="button"
            className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
            data-testid="fox-takeover-return-btn"
            onClick={() => { void handleReturnFromTakeOver(); }}
          >
            <ArrowLeft size={12} aria-hidden="true" />
            <span>{t("fox.takeOver.return")}</span>
          </button>
        </div>
      )}
      {showFoxFleetStrip && foxWorkbenchData && (
        <FoxFleetStrip
          workers={foxWorkbenchData.workers}
          selectedWorkerId={foxSelectedWorkerId}
          onInspectWorker={handleInspectFoxFleetWorker}
        />
      )}
      {showPrimaryFoxFleet && (
        <FoxFleetStrip
          workers={primaryFoxWorkers}
          selectedWorkerId={foxSelectedWorkerId}
          title={t("fox.projects.fleetTitle")}
          onInspectWorker={handleInspectFoxFleetWorker}
        />
      )}
      {showPrimaryFoxInbox && (
        <FoxInboxStrip
          items={primaryFoxInbox}
          onInspectSession={handleInspectFoxWorker}
          onTakeOverSession={(worker) => { void handleTakeOverWorker(worker); }}
          onAskFox={handleAskFoxFromInbox}
          onDismiss={(id) => { void dismissFoxInboxEventRequest(id); }}
          onMarkAllRead={() => { void markFoxInboxReadRequest("all"); }}
        />
      )}
      {visibleFoxApprovals.map((approval) => (
        <FoxApprovalCard
          key={approval.id}
          approval={approval}
          onDecide={handleDecideFoxApproval}
        />
      ))}
      {foxBriefingNode}
    </>
  ) : null;

  const foxSidebarNode = isViewingPrimaryFox ? (
    <FoxSidebarPanel
      visualState={primaryFox.summary.visualState}
      hasError={primaryFox.hasError}
      statusLine={foxStatusLine}
      employees={foxEmployees}
      foxThreads={foxThreads}
      activeThreadId={selectedSession?.id ?? null}
      workers={primaryFoxWorkers}
      workspaces={foxTeamProjectOptions}
      onNewFoxThread={() => { void handleStartNewFoxThread(); }}
      onSelectFoxThread={handleSelectFoxThread}
      onMentionEmployee={handleMentionFoxEmployee}
      onOpenTeam={handleOpenFoxTeam}
      onInspectWorker={handleInspectFoxWorker}
      onSelectWorkspace={handleSwitchToWorkspaceFromFox}
    />
  ) : null;

  const sidebarContent = (
    <SessionSidebar
      selectedSessionId={selectedSession?.id ?? null}
      subagent={openChild}
      onSelectSubagent={selectChild}
      optimisticSession={selectedSession?.path === "" ? selectedSession : null}
      onSelectSession={handleSelectSession}
      onNewSession={handleNewSession}
      initialSessionId={initialSessionId}
      initialSessionHostId={initialNavigation.hostId}
      skipInitialProjectSelection={initialNavigation.requestedCwd !== null || initialSessionId === null}
      onInitialRestoreDone={handleInitialRestoreDone}
      refreshKey={refreshKey}
      onSessionDeleted={handleSessionDeleted}
      selectedCwd={isViewingPrimaryFox ? (activeCwd ?? foxWorkspaceDir) : (selectedSession?.cwd ?? newSessionCwd ?? null)}
      selectedHostId={isViewingPrimaryFox ? (activeHostId ?? LOCAL_HOST_ID) : (selectedSession ? selectedSession.hostId ?? LOCAL_HOST_ID : newSessionHostId ?? LOCAL_HOST_ID)}
      selectedLogicalProjectKey={selectedSession?.poolId ? selectedSession.projectKey : effectivePoolProject ? projectIdentity(effectivePoolProject) : null}
      onCwdChange={handleCwdChange}
      onWorkspaceOptionsChange={handleWorkspaceOptionsChange}
      onWorktreeContextChange={setWorktreeCtx}
      onProjectRenamed={handleProjectRenamed}
      addProjectOpen={addProjectOpen}
      addProjectHostId={addProjectHostId}
      setAddProjectOpen={openAddProject}
      settingsOpen={Boolean(settingsTab)}
      onOpenSettings={() => setSettingsTab((prev) => prev ? null : "general")}
      onViewArchived={() => window.dispatchEvent(new CustomEvent("omp:open-command-palette", { detail: { tab: "archived" } }))}
      updateAvailable={Boolean(appUpdate?.updateAvailable)}
      onClose={isMobile ? handleSidebarToggle : undefined}
      collapsed={!isMobile && shellColumns.sidebarCollapsed}
      columnWidth={shellColumns.sidebarTrackWidth}
      onToggleSidebar={handleSidebarToggle}
      activeBlankProjectKey={activeBlankProjectKey}
      onFocusBlankSession={() => chatInputRef.current?.focus()}
      foxModeActive={isViewingPrimaryFox}
      foxSidebar={foxSidebarNode}
      unifiedTopBar={!isMobile}
    />
  );

  return (
    <MobileOverlayBackContext.Provider value={isMobile ? registerOverlayBack : null}>
    <ToastProvider>
      <ConfirmDialog
        open={sidebarHistory.exitConfirmationOpen}
        onOpenChange={(open) => { if (!open) sidebarHistory.cancelExit(); }}
        title={t("appShell.exitTitle")}
        description={t("appShell.exitDescription")}
        confirmLabel={t("appShell.exitLeave")}
        cancelLabel={t("appShell.exitStay")}
        danger
        onConfirm={sidebarHistory.leave}
      />
      <ConfirmDialog
        open={pendingOpen !== null}
        onOpenChange={(open) => { if (!open) dismissPendingOpen(); }}
        title={t(shownOpen?.kind === "file" ? "appShell.openFileTitle" : shownOpen?.crossSession ? "appShell.openUrlTitle" : "appShell.openUrlSameSessionTitle")}
        description={t(shownOpen?.crossSession ? "appShell.openUrlDescription" : "appShell.openUrlSameSessionDescription", { url: shownOpen?.target ?? "" })}
        confirmLabel={t("appShell.openUrlConfirm")}
        cancelLabel={t("appShell.openUrlCancel")}
        onConfirm={() => {
          if (pendingOpen?.kind === "url") window.open(pendingOpen.target, "_blank", "noopener,noreferrer");
          else if (pendingOpen) {
            // The file panel is hidden behind full-page Settings.
            setSettingsTab(null);
            handleOpenFile(pendingOpen.target, pendingOpen.name, pendingOpen.source);
          }
          dismissPendingOpen();
        }}
      />
      <CommandPaletteMount
        registerBack={isMobile ? registerPaletteBack : undefined}
        onSelectSession={handleSelectSession}
        onArchiveRestored={handleArchiveRestored}
        onSearchHighlight={handleSearchQueryChange}
        onNewSession={() => {
          // An empty cwd is truthy, so showChat would render the shell while
          // useAgentSession refuses to start — every send a silent no-op.
          // Fall back to the server's default workspace (~/foxnio-workspace) instead.
          if (activePoolProject || (activeCwd && !isFoxCwd(activeCwd, activeHostId))) {
            handleNewSession(randomUUID(), activeCwd, activeHostId, activePoolProject ?? undefined);
            return;
          }
          const targetHost = currentHostId ?? LOCAL_HOST_ID;
          const sourceVersion = navViewVersionRef.current;
          void fetch(`/api/default-cwd?${new URLSearchParams({ hostId: targetHost, register: "1" })}`, { method: "POST" })
            .then(async (response) => {
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              const data = (await response.json()) as { cwd?: string };
              if (!data.cwd) throw new Error("Empty cwd returned");
              return data;
            })
            .then((data) => {
              if (!data.cwd) throw new Error("Empty cwd returned");
              if (navViewVersionRef.current === sourceVersion) handleNewSession(randomUUID(), data.cwd, targetHost);
            })
            .catch(() => toast.error(translate("errors.generic")));
        }}
        currentModel={null}
      />
    <style>{`
      @keyframes session-info-pop {
        0% {
          opacity: 0;
          transform: translateY(-24px);
        }
        100% {
          opacity: 1;
          transform: translateY(0);
        }
      }
      @keyframes session-info-light-wash {
        0% {
          opacity: 0;
          transform: translateX(-110%) skewX(-16deg);
        }
        24% {
          opacity: 0.42;
        }
        100% {
          opacity: 0;
          transform: translateX(115%) skewX(-16deg);
        }
      }
      .session-info-popover {
        position: relative;
        overflow: visible;
        transform-origin: top right;
        animation: session-info-pop var(--dur-slow) var(--ease-out-warm) both;
        will-change: transform, opacity;
      }
      .session-info-popover::after {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        width: 44%;
        pointer-events: none;
        background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--accent) 24%, transparent), transparent);
        animation: session-info-light-wash var(--dur-slow) var(--ease-out-warm) both;
      }
      @media (prefers-reduced-motion: reduce) {
        .session-info-popover,
        .session-info-popover::after {
          animation: none;
        }
      }
      @media (max-width: 640px) {
        .sidebar-container.sidebar-mobile-pending.sidebar-open {
          transform: translateX(-100%);
        }
      }
    `}
    </style>
    <a href="#main-content" className="skip-link">{t("appShell.skipToContent")}</a>
    <div className="app-shell-frame" style={{ display: "flex", height: "100%", flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden", background: "var(--bg-panel)" }}>
      <div
        ref={primaryShellRef}
        className="app-shell-primary"
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          minWidth: 0,
          overflow: "hidden",
          ...(!isMobile ? { "--sidebar-width": `${shellColumns.sidebarTrackWidth}px` } : {}),
        }}
      >
        {/* Unified top chrome bar (desktop: logo, single sidebar toggle, history, search, breadcrumb, right controls) */}
        {(() => {
          const effectiveProject = selectedSession?.projectRoot ?? selectedSession?.cwd ?? activeCwd ?? "";
          const firstMessage = selectedSession?.firstMessage;
          const rawSessionTitle = selectedSession?.name || (firstMessage === "(no messages)" ? "" : firstMessage ?? "");
          const hasCustomFoxTitle = Boolean(rawSessionTitle && rawSessionTitle !== t("fox.primaryTitle"));
          const sessionTitle = isViewingPrimaryFox
            ? (hasCustomFoxTitle ? rawSessionTitle : t("fox.primaryTitle"))
            : (rawSessionTitle || t("appShell.newSession"));
          const breadcrumbProjectLabel = isViewingPrimaryFox
            ? (hasCustomFoxTitle ? t("fox.primaryTitle") : "")
            : (effectiveProject ? projectLabel(effectiveProject) : "");
          const breadcrumbProjectTitle = isViewingPrimaryFox ? t("fox.primary.badge") : effectiveProject;
          const hasMessages = Boolean(
            selectedSession
            && (sessionStats?.userMessages ?? selectedSession.messageCount) > 0,
          );
          const wandDisabled = !selectedSession || !hasMessages || autoNameStatus.kind === "naming";
          const wandIsSuccess = autoNameStatus.kind === "success";
          const wandIsError = autoNameStatus.kind === "error";
          const wandLabel = autoNameStatus.kind === "naming"
            ? t("appShell.generating")
            : wandIsSuccess
              ? t("appShell.titleUpdated")
              : wandIsError
                ? t("appShell.generationFailed")
                : t("appShell.generateTitle");
          const wandTooltip = !selectedSession
            ? t("appShell.titleGenUnavailable")
            : !hasMessages
              ? t("appShell.titleGenNeedsMessage")
              : wandIsError
                ? autoNameStatus.message
                : t("appShell.generateSessionTitle");
          const showFoxActions = isViewingPrimaryFox && !isEmbeddedCore();
          const foxActionsInMenu = showFoxActions && isMobile && selectedSession !== null;
          const briefingCount = (foxBriefingData?.items.length ?? 0) + unreadFoxInboxCount;
          const briefingTooltip = briefingCount > 0
            ? t("ompMemory.topbarBriefingTooltip", { count: briefingCount })
            : t("ompMemory.topbarBriefingIdleTooltip");
          const briefingBadge = briefingCount > 0 && (
            <span className="fox-topbar-badge" aria-hidden="true">{briefingCount > 99 ? "99+" : briefingCount}</span>
          );
          const foxActionClass = foxActionsInMenu ? "session-actions-menu-item ui-focus-ring" : "shell-toolbar-btn ui-focus-ring";
          const foxActions = showFoxActions && (
            <>
              <button
                type="button"
                role={foxActionsInMenu ? "menuitem" : undefined}
                data-testid="fox-topbar-memory-btn"
                onClick={() => {
                  setSessionMenuOpen(false);
                  setSettingsTab("fox");
                }}
                title={t("ompMemory.topbarMemoryTooltip")}
                aria-label={t("ompMemory.topbarMemoryTooltip")}
                className={foxActionClass}
              >
                <Brain size={15} strokeWidth={1.8} aria-hidden="true" />
                {foxActionsInMenu && <span>{t("fox.primary.openMemory")}</span>}
              </button>
              <button
                type="button"
                role={foxActionsInMenu ? "menuitemcheckbox" : undefined}
                data-testid="fox-topbar-briefing-btn"
                aria-pressed={foxActionsInMenu ? undefined : showFoxBriefingCard}
                aria-checked={foxActionsInMenu ? showFoxBriefingCard : undefined}
                onClick={() => {
                  setSessionMenuOpen(false);
                  if (showFoxBriefingCard) {
                    dismissFoxBriefing();
                  } else {
                    setFoxBriefingOpen(true);
                    void refreshFoxBriefing();
                  }
                }}
                title={briefingTooltip}
                aria-label={briefingTooltip}
                className={foxActionClass}
                style={{
                  position: "relative",
                  ...(showFoxBriefingCard ? { background: "var(--bg-selected)", color: "var(--text)" } : undefined),
                }}
              >
                <Inbox size={15} strokeWidth={1.8} aria-hidden="true" />
                {foxActionsInMenu ? <span>{briefingTooltip}</span> : briefingBadge}
              </button>
            </>
          );
          const autoNameButton = selectedSession && !childId && !isEmbeddedCore() ? (
            <button
              type="button"
              role={isMobile ? "menuitem" : undefined}
              onClick={() => {
                setSessionMenuOpen(false);
                void handleAutoName();
              }}
              disabled={wandDisabled}
              title={wandTooltip}
              aria-label={wandLabel}
              className={isMobile ? "session-actions-menu-item ui-focus-ring" : "ui-focus-ring"}
              style={isMobile ? undefined : {
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 18,
                height: 18,
                padding: 0,
                marginLeft: 2,
                border: "none",
                borderRadius: 4,
                background: "transparent",
                color: wandIsSuccess ? "var(--accent)" : wandIsError ? "var(--status-error)" : "var(--text-dim)",
                cursor: wandDisabled ? "default" : "pointer",
                flexShrink: 0,
                opacity: autoNameStatus.kind === "naming" ? 1 : wandDisabled ? 0.35 : 0.75,
                transition: "color var(--dur-fast), opacity var(--dur-fast)",
              }}
            >
              {autoNameStatus.kind === "naming" ? (
                <svg className="animate-spin" width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.25" />
                  <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
              ) : wandIsSuccess ? (
                <Check size={12} strokeWidth={2} aria-hidden="true" />
              ) : (
                <Wand2 size={12} strokeWidth={1.8} aria-hidden="true" />
              )}
              {isMobile && <span>{wandLabel}</span>}
            </button>
          ) : null;

          return (
        <div
          ref={topBarRef}
          className={`shell-topbar${!isMobile ? " is-unified-desktop" : ""}${!isMobile && !shellColumns.sidebarCollapsed ? " is-sidebar-expanded" : ""}`}
          style={{
            position: "relative",
            alignItems: "center",
            flexShrink: 0,
            borderBottom: isMobile ? "1px solid var(--border)" : "none",
            minHeight: "var(--shell-topbar-height)",
            background: "var(--bg-panel)",
            padding: isMobile ? "env(safe-area-inset-top, 0px) max(4px, env(safe-area-inset-right, 0px)) 0 max(4px, env(safe-area-inset-left, 0px))" : "0 10px 0 14px",
            gap: "0 8px",
            minWidth: 0,
          }}
        >
          {/* Left Zone: Mobile drawer trigger OR Desktop unified logo + sidebar toggle + history + search */}
          <div className="shell-topbar-tools" style={{ display: "flex", alignItems: "center", gap: isMobile ? 4 : 3, height: isMobile ? 43 : "100%", minWidth: 0, flexShrink: 0 }}>
            {isMobile ? (
              <>
                <button
                  type="button"
                  onClick={handleSidebarToggle}
                  aria-expanded={sidebarOpen}
                  aria-controls="workspace-sidebar"
                  title={t("appShell.showSidebar")}
                  aria-label={t("appShell.showSidebar")}
                  className="shell-toolbar-btn ui-focus-ring"
                >
                  <Menu size={21} strokeWidth={1.8} aria-hidden="true" />
                </button>
                {!isViewingPrimaryFox && foxBrandButton}
              </>
            ) : (
              <>
                {foxBrandButton}
                <button
                  type="button"
                  onClick={handleSidebarToggle}
                  aria-expanded={!shellColumns.sidebarCollapsed}
                  aria-controls="workspace-sidebar"
                  title={shellColumns.sidebarCollapsed ? t("appShell.showSidebar") : t("sessionSidebar.collapseSidebar")}
                  aria-label={shellColumns.sidebarCollapsed ? t("appShell.showSidebar") : t("sessionSidebar.collapseSidebar")}
                  className="shell-toolbar-btn ui-focus-ring"
                  style={!shellColumns.sidebarCollapsed ? { color: "var(--text)" } : undefined}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect width="18" height="18" x="3" y="3" rx="2" />
                    {!shellColumns.sidebarCollapsed && (
                      <path d="M5 3h4v18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="currentColor" stroke="none" />
                    )}
                    <path d="M9 3v18" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent("omp:open-command-palette", { detail: { tab: "all" } }))}
                  title={`${t("commandPalette.unifiedLabel")} (Ctrl/⌘ K)`}
                  aria-label={t("commandPalette.unifiedLabel")}
                  aria-keyshortcuts="Control+K Meta+K"
                  className="shell-toolbar-btn ui-focus-ring"
                  data-testid="topbar-unified-search-btn"
                >
                  <Search size={15} strokeWidth={1.8} aria-hidden="true" />
                </button>
              </>
            )}
          </div>

          {/* Center Zone: FOX Multi-Role Roster in Primary FOX, or borderless breadcrumb */}
          {showChat ? (
              <div
                className="shell-topbar-center"
                style={{
                  minWidth: 0,
                  containerType: "inline-size",
                  containerName: "breadcrumb",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-start",
                }}
              >
                {isViewingPrimaryFox && !isMobile && !isEmbeddedCore() ? (
                  <FoxTopbarRoster
                    visualState={primaryFox.summary.visualState}
                    hasError={primaryFox.hasError}
                    statusLine={foxStatusLine}
                    employees={foxEmployees}
                    teamPanelActive={rightPanelOpen && rightView === "custom:fox-team"}
                    onSelectPrimary={() => { void handleOpenPrimaryFox(); }}
                    onMentionEmployee={handleMentionFoxEmployee}
                    onOpenTeam={handleOpenFoxTeam}
                  />
                ) : (
                <div
                  className="shell-topbar-breadcrumb"
                  style={isMobile ? {
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    maxWidth: "100%",
                    fontSize: 15,
                    color: "var(--text-muted)",
                    whiteSpace: "nowrap",
                    minWidth: 0,
                    width: "fit-content",
                    justifyContent: "center",
                    flexShrink: 1,
                  } : {
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 7,
                    whiteSpace: "nowrap",
                    minWidth: 0,
                    maxWidth: "100%",
                    fontSize: 13,
                    color: "var(--text-muted)",
                  }}
                >
                  {breadcrumbProjectLabel ? (
                    <span className="shell-topbar-project-context" style={{ display: "contents" }}>
                      {isMobile && !isViewingPrimaryFox && <Folder size={12} strokeWidth={1.8} style={{ opacity: 0.6, flexShrink: 0 }} aria-hidden="true" />}
                      <span
                        style={{
                          fontWeight: isMobile ? 600 : 400,
                          color: isMobile ? "var(--text)" : "var(--text-muted)",
                          flexShrink: isMobile ? 1 : 0,
                          maxWidth: isMobile ? "38%" : 160,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                        title={breadcrumbProjectTitle}
                      >
                        {breadcrumbProjectLabel}
                      </span>
                      <span style={{ color: "var(--text-dim)", flexShrink: 0, opacity: isMobile ? 0.5 : 0.6 }}>/</span>
                    </span>
                  ) : null}
                  <span
                    style={{
                      color: "var(--text)",
                      fontWeight: isMobile ? 600 : 500,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      minWidth: 0,
                    }}
                    title={sessionTitle}
                  >
                    {sessionTitle}
                  </span>
                  {!isMobile && autoNameButton}
                </div>
                )}
              </div>
          ) : null}

          {/* Right zone: session cost, mobile session information, session actions, notifications, and the file-panel opener. */}
          <div
            data-topbar-right-group
            style={{
              marginLeft: "auto",
              display: "flex",
              alignItems: "center",
              gap: isMobile ? 2 : 6,
              height: isMobile ? 43 : "calc(var(--shell-topbar-height) - 1px)",
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            {!foxActionsInMenu && foxActions}
            {hasSessionCost && sessionCostDisplay !== null && sessionCostNumber !== null && (() => {
              const costTitle = t("appShell.tooltipCost", { value: sessionCostNumber });
              return (
                <div
                  className="shell-topbar-metrics"
                  style={{
                    flex: "0 0 auto",
                    fontSize: 11,
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  <button
                    type="button"
                    onClick={openSessionStatsPanel}
                    title={costTitle}
                    aria-label={costTitle}
                    className="shell-metric-pill shell-pill-extra ui-focus-ring"
                  >
                    {sessionCostDisplay}
                  </button>
                </div>
              );
            })()}
            {isMobile && showChat && (
              <div
                ref={setSessionInfoContainer}
                className="shell-session-info"
                style={{ display: "flex", height: 44, flexShrink: 0, alignSelf: "flex-start" }}
              />
            )}
            {isMobile && (
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent("omp:open-command-palette", { detail: { tab: "all" } }))}
                title={`${t("commandPalette.unifiedLabel")} (Ctrl/⌘ K)`}
                aria-label={t("commandPalette.unifiedLabel")}
                aria-keyshortcuts="Control+K Meta+K"
                className="shell-toolbar-btn ui-focus-ring"
              >
                <Search size={20} strokeWidth={1.8} aria-hidden="true" />
              </button>
            )}
            {showChat && selectedSession !== null && (
              <div ref={sessionMenuRef} className="session-actions-anchor" style={{ position: "relative", display: "flex", alignItems: "center" }}>
                <button
                  type="button"
                  onClick={() => setSessionMenuOpen((open) => !open)}
                  title={t("chatInput.moreControls")}
                  aria-label={t("chatInput.moreControls")}
                  aria-description={foxActionsInMenu && briefingCount > 0 ? briefingTooltip : undefined}
                  aria-haspopup="menu"
                  aria-expanded={sessionMenuOpen}
                  className="shell-toolbar-btn ui-focus-ring"
                  style={sessionMenuOpen ? { background: "var(--bg-selected)", color: "var(--text)" } : undefined}
                >
                  <Ellipsis size={16} strokeWidth={1.8} aria-hidden="true" />
                  {foxActionsInMenu && briefingBadge}
                </button>
                {sessionMenuOpen && (
                  <div className="picker-panel session-actions-menu" role="menu">
                    {foxActionsInMenu && foxActions}
                    {isMobile && autoNameButton}
                    <button
                      type="button"
                      role="menuitem"
                      className="session-actions-menu-item ui-focus-ring"
                      onClick={() => {
                        setSessionMenuOpen(false);
                        handleViewFullHistory();
                      }}
                    >
                      <History size={14} strokeWidth={1.8} aria-hidden="true" />
                      <span>{t("appShell.fullHistory")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="session-actions-menu-item ui-focus-ring"
                      onClick={() => {
                        setSessionMenuOpen(false);
                        toggleTopPanel("branches");
                      }}
                    >
                      <GitBranch size={14} strokeWidth={1.8} aria-hidden="true" />
                      <span>{t("branchNavigator.branches")}</span>
                    </button>
                    <button
                      ref={systemBtnRef}
                      type="button"
                      role="menuitem"
                      className="session-actions-menu-item ui-focus-ring"
                      onClick={() => {
                        setSessionMenuOpen(false);
                        handleSystemPromptToggle();
                      }}
                    >
                      <Terminal size={14} strokeWidth={1.8} aria-hidden="true" style={{ color: systemPrompt ? "var(--accent)" : undefined }} />
                      <span>{t("appShell.system")}</span>
                    </button>
                  </div>
                )}
                <BranchNavigator
                  tree={branchTree}
                  activeLeafId={branchActiveLeafId}
                  onLeafChange={handleBranchLeafChange}
                  inline
                  hideTrigger
                  containerRef={topBarRef}
                  open={activeTopPanel === "branches"}
                  onToggle={() => toggleTopPanel("branches")}
                  hasSession
                />
              </div>
            )}
            {!isMobile && <NotificationBell open={notificationsOpen} onOpenChange={setNotificationsOpen} />}
            {isMobile && selectedSession && (
              <button
                type="button"
                className="shell-toolbar-btn ui-focus-ring"
                onClick={() => {
                  if (isViewingPrimaryFox) void handleStartNewFoxThread();
                  else handleNewSession(randomUUID(), selectedSession.cwd, selectedSession.hostId, activePoolProject ?? undefined);
                }}
                aria-label={t(isViewingPrimaryFox ? "fox.primary.newThread" : "appShell.newSession")}
              >
                <SquarePen size={20} strokeWidth={1.8} aria-hidden="true" />
              </button>
            )}
            {(isMobile || !rightPanelOpen || shellColumns.rightDerivedCollapsed) && (
              <button
                type="button"
                className="shell-toolbar-btn shell-panel-opener ui-focus-ring"
                onClick={() => {
                  // Unread notifications turn the panel toggle into their shortcut.
                  if (opensNotifications) {
                    setRightView("notifications");
                    setRightPanelOpen(true);
                  } else {
                    setRightPanelOpen((open) => !open);
                  }
                }}
                style={isMobile && rightPanelOpen ? { visibility: "hidden", pointerEvents: "none" } : undefined}
                aria-hidden={isMobile && rightPanelOpen ? true : undefined}
                tabIndex={isMobile && rightPanelOpen ? -1 : undefined}
                aria-expanded={rightPanelOpen}
                aria-controls="workspace-file-panel"
                aria-pressed={rightPanelOpen}
                title={panelOpenerLabel}
                aria-label={panelOpenerLabel}
              >
                <PanelRight size={isMobile ? 20 : 16} strokeWidth={1.8} aria-hidden="true" />
                {isMobile && unreadNotifications > 0 && (
                  <span aria-hidden="true" className="panel-opener-badge">
                    {unreadNotifications > 99 ? "99+" : unreadNotifications}
                  </span>
                )}
              </button>
            )}
          </div>
          {activeTopPanel === "system" && (
            <div data-top-panel className="dropdown-surface" style={{
              position: "absolute",
              top: "calc(100% + 6px)",
              right: isMobile ? 4 : 8,
              left: "auto",
              width: "auto",
              minWidth: isMobile ? undefined : 420,
              maxWidth: "min(680px, calc(100vw - 24px))",
              maxHeight: "min(70vh, calc(100dvh - 56px))",
              overflowY: "auto",
              overflowX: "hidden",
              zIndex: 500,
            }}>
              <div className="session-info-popover" style={{
                background: "var(--bg-panel)",
                borderBottom: "1px solid var(--border)",
                boxShadow: "var(--shadow-pop)",
                minWidth: isMobile ? undefined : 420,
              }}>
                {systemPrompt ? (
                  <div style={{
                    maxHeight: "min(600px, 75vh)",
                    overflowY: "auto",
                    padding: "12px 16px",
                    color: "var(--text-muted)",
                    fontSize: 12,
                    lineHeight: 1.6,
                    whiteSpace: "pre-wrap",
                    fontFamily: "var(--font-mono)",
                  }}>
                    {systemPrompt}
                  </div>
                ) : systemPrompt === "" ? (
                  <div style={{ padding: "10px 16px", fontSize: 12, color: "var(--text-muted)", fontStyle: "italic" }}>
                    {t("appShell.systemPromptEmpty")}
                  </div>
                ) : (
                  <div style={{ padding: "10px 16px", fontSize: 12, color: "var(--text-muted)", fontStyle: "italic" }}>
                    {systemPromptLoading ? t("appShell.systemPromptLoading") : t("appShell.systemPromptLoadHint")}
                  </div>
                )}
              </div>
            </div>
          )}

        </div>
          );
        })()}

        <div className="app-shell-body" style={{ flex: 1, display: "flex", minHeight: 0, minWidth: 0, overflow: "hidden" }}>
          {/* Left sidebar: kept mounted even while Settings modal is open */}
          <nav
            id="workspace-sidebar"
            role={isMobile ? "dialog" : undefined}
            aria-modal={isMobile ? true : undefined}
            tabIndex={-1}
            ref={sidebarContainerRef}
            className={`sidebar-container${isMobile ? (sidebarOpen ? " sidebar-open" : " sidebar-closed") : (shellColumns.sidebarCollapsed ? " sidebar-rail" : " sidebar-open")}${mobileSidebarReady ? "" : " sidebar-mobile-pending"}${sidebarResizing ? " sidebar-resizing" : ""}`}
            aria-label={t("projects.heading")}
            aria-hidden={isMobile
              ? (mobileSidebarReady && (!sidebarOpen || rightPanelIsModal || Boolean(settingsTab)) ? true : undefined)
              : (rightPanelIsModal || Boolean(settingsTab) ? true : undefined)}
            inert={isMobile
              ? (mobileSidebarReady && (!sidebarOpen || rightPanelIsModal || Boolean(settingsTab)) ? true : undefined)
              : (rightPanelIsModal || Boolean(settingsTab) ? true : undefined)}
            style={{
              background: "var(--bg-panel)",
              borderRight: "none",
              display: "flex",
              flexDirection: "column",
              flexShrink: 0,
              zIndex: 200,
              ...(!isMobile ? { "--sidebar-width": `${shellColumns.sidebarTrackWidth}px` } : {}),
            }}
          >
            {sidebarContent}
          </nav>

          {/* Resize handle — desktop only, hidden while the sidebar is collapsed to 56px rail */}
          {!isMobile && !shellColumns.sidebarCollapsed && (
            <div
              className="sidebar-resize-handle"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("appShell.resizeSidebar")}
              tabIndex={0}
              onMouseDown={handleSidebarResizeStart}
              onDoubleClick={resetSidebarWidth}
              onKeyDown={handleSidebarResizeKey}
              title={t("appShell.resizeSidebarTitle")}
              style={{
                width: 5,
                flexShrink: 0,
                marginLeft: -2,
                marginRight: -3,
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

          {/* Center: chat */}
          <main id="main-content" className="app-shell-main" tabIndex={-1} inert={rightPanelIsModal || Boolean(settingsTab) ? true : undefined} style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, minWidth: 0, overflow: "hidden" }}>

        {/* Chat content: flex column so the chat fills only the space left
            below SessionTabs (h-full pushed the composer off-screen). */}
        <div style={{ flex: 1, minHeight: 0, overflow: "hidden", position: "relative", display: "flex", flexDirection: "column" }}>
          {openSessionTabs.length > (isMobile ? 1 : 0) && !isViewingPrimaryFox && (
            <SessionTabs
              tabs={openSessionTabs}
              selectedHostId={selectedSession?.hostId}
              variant="standalone"
              onReorder={setOpenSessionTabs}
              selectedId={selectedSession?.id ?? null}
              onSelect={handleSelectSession}
              onClose={handleCloseSessionTab}
            />
          )}
          {showChat ? (
            <ChatWindow
              key={sessionKey}
              session={selectedSession}
              selectedSubagentId={childId}
              onSelectSubagent={selectChild}
              newSessionCwd={effectiveNewSessionCwd}
              newSessionHostId={newSessionHost}
              newSessionCreationId={effectivePoolProject ? newSessionCreationId : undefined}
              newSessionPoolId={effectivePoolProject?.poolId}
              newSessionProjectId={effectivePoolProject?.projectId}
              newSessionInitialization={effectivePoolProject ? newSessionCreation.initialization : undefined}
              onNewSessionInitialization={handleNewSessionInitialization}
              onOpenWorkspacePicker={!isViewingPrimaryFox && workspaceOptions.projects.length === 0 ? () => openAddProject(true, newSessionGroupKey) : undefined}
              hostStatus={chatHost?.status}
              hostLabel={chatHost ? hostName(t, chatHost) : undefined}
              newSessionWorkspace={!isViewingPrimaryFox && (effectiveNewSessionCwd || effectivePoolProject) && (hasNewSessionHostPicker || hasNewSessionWorktreePicker) ? (
                <div className="new-session-workspace">
                  {hasNewSessionHostPicker && (
                    <div
                      className="new-session-workspace-control"
                      title={creationTargets.find((target) => target.id === newSessionGroupKey)?.label}
                    >
                      <span className="new-session-workspace-icon" aria-hidden="true">
                        <Server size={13} strokeWidth={1.8} />
                      </span>
                      <ThemedSelect
                        className="workspace-select-trigger"
                        id="new-session-host"
                        aria-label={t("hosts.pickerLabel")}
                        value={newSessionGroupKey}
                        onChange={(key) => {
                          const matches = workspaceOptions.projects.filter((project) => projectTargetId(project, pools) === key);
                          const first = matches.find((project) => project.poolId) ?? matches[0];
                          if (!first || key === newSessionGroupKey) return;
                          handleSwitchNewSessionWorkspace(first);
                        }}
                        options={creationTargets.map((target) => ({
                          value: target.id,
                          label: target.label,
                          disabled: !workspaceOptions.projects.some((project) => projectTargetId(project, pools) === target.id),
                        }))}
                      />
                      <ChevronDown className="new-session-workspace-chevron" size={12} strokeWidth={1.8} aria-hidden="true" />
                    </div>
                  )}
                  {/* The workspace's worktrees: picking one sets where the new
                      session starts (same switch as the file panel's Worktrees tab). */}
                  {hasNewSessionWorktreePicker && worktreeCtx && (
                    <div
                      className="new-session-workspace-control"
                      title={worktreeCtx.currentPath}
                    >
                      <span className="new-session-workspace-icon" aria-hidden="true">
                        <GitBranch size={13} strokeWidth={1.8} />
                      </span>
                      <WorktreePicker ctx={worktreeCtx} aria-label={t("sessionSidebar.switchWorktree")} aria-describedby="new-session-workspace-path" />
                      <ChevronDown className="new-session-workspace-chevron" size={16} strokeWidth={1.8} aria-hidden="true" />
                    </div>
                  )}
                </div>
              ) : undefined}
              onAgentEnd={handleAgentEnd}
              onSessionCreated={handleSessionCreated}
              onSessionForked={handleSessionForked}
              onSessionMoved={handleSessionMoved}
              modelsRefreshKey={modelsRefreshKey}
              chatInputRef={chatInputRef}
              onOpenFile={selectedSession || !effectivePoolProject ? handleOpenFile : undefined}
              onOpenDiff={selectedSession || !effectivePoolProject ? handleOpenDiff : undefined}
              onOpenSubagentInPanel={selectedSession ? handleOpenSubagentInPanel : undefined}
              onSubagentsSnapshotChange={setLiveSubagentSnapshot}
              onOpenUrl={handleSessionOpenUrl}
              onBranchDataChange={handleBranchDataChange}
              onSystemPromptChange={handleSystemPromptChange}
              onSystemPromptLoaderChange={handleSystemPromptLoaderChange}
              onSessionStatsChange={handleSessionStatsChange}
              onSessionStatsPanelOpen={openSessionStatsPanel}
              sessionInfoContainer={sessionInfoContainer}
              onOpenProviders={() => setSettingsTab("providers")}
              toolCallsDefaultCollapsed={toolCallsDefaultCollapsed}
              hideToolActivity={hideToolActivity}
              neverFoldActivity={neverFoldActivity}
              showToolCallsUnfolded={showToolCallsUnfolded}
              expandThinkingByDefault={expandThinkingByDefault}
              hideThinkingBlock={hideThinkingBlock}
              advisorDefault={advisorDefault}
              searchQuery={chatSearchQuery}
              searchTarget={searchMatchTarget && searchMatchTarget.sessionId === selectedSession?.id ? searchMatchTarget : null}
              onSearchTargetHandled={clearSearchMatchTarget}
              topExtension={foxTopExtensionNode}
              hideDefaultHeroIntro={isViewingPrimaryFox && selectedSession === null}
            />
          ) : initialCwdStatus === "validating" ? (
            <WorkspaceState
              kind="loading"
              title={t("appShell.openingWorkspace")}
              detail={<span className="workspace-state-path">{initialNavigation.requestedCwd}</span>}
            />
          ) : initialCwdStatus === "error" ? (
            <WorkspaceState
              kind="error"
              title={t("appShell.unableToOpenWorkspace")}
              detail={(
                <>
                  <span className="workspace-state-path">{initialNavigation.requestedCwd}</span>
                  <span>{initialCwdError}</span>
                </>
              )}
            />
          ) : !showPlaceholder || (
            initialSessionId === null
            && initialNavigation.requestedCwd === null
            && !initialFoxLandedRef.current
            && !selectedSession
            && !newSessionCwd
            && !newSessionPoolProject
            && !activeCwd
          ) || ((!workspaceOptions.ready || localHostStarting) && !activeCwd && !selectedSession && !newSessionCwd && !initialNavigation.requestedCwd) ? (
            <PanelLoadingFallback />
          ) : activeCwd ? (
            foxTopExtensionNode ? (
              <div className="chat-window-layout relative flex h-full flex-col overflow-hidden">
                <div className="chat-active-extension-slot" data-slot="chat.active-extension">
                  <div style={{ maxWidth: 820, margin: "0 auto", width: "100%" }}>
                    {foxTopExtensionNode}
                  </div>
                </div>
                <WorkspaceState kind="empty" title={t("appShell.selectSessionHint")} />
              </div>
            ) : (
              <WorkspaceState kind="empty" title={t("appShell.selectSessionHint")} />
            )
          ) : (
              <div className="chat-window-layout chat-window-phase-hero relative flex h-full flex-col overflow-hidden" data-chat-phase="hero">
                <div className="chat-hero-stage" style={{ flex: "1 1 0%", minHeight: 0, display: "flex", flexDirection: "column", justifyContent: "flex-start", alignItems: "center", overflowY: "auto", overflowX: "hidden", padding: "24px 16px" }}>
                  <div className="zero-workspace-card">
                    <div className="empty-chat-brand" style={{ marginBottom: 4 }}>
                      <div className="empty-chat-brand-mark">
                        <FoxnioLogo size={34} />
                      </div>
                    </div>
                    <div className="empty-session-intro" style={{ textAlign: "center", marginBottom: 6 }}>
                      <h1>{t("appShell.newSessionTitle")}</h1>
                      <p className="empty-session-subtitle">{t("appShell.getStartedStep1")}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => openAddProject(true, newSessionGroupKey)}
                      className="zero-workspace-composer-anchor zero-workspace-cta ui-focus-ring"
                    >
                      <Folder size={15} strokeWidth={1.8} aria-hidden="true" />
                      <span>{t("appShell.pickWorkspaceToStart")}</span>
                    </button>
                    {foxTopExtensionNode && (
                      <div className="chat-hero-extension-slot w-full" data-slot="chat.hero-extension">
                        {foxTopExtensionNode}
                      </div>
                    )}
                  </div>
                </div>
              </div>
          )}
        </div>
          </main>
        </div>
      </div>
      {rightPanelIsModal && (
        <div
          className="right-panel-backdrop"
          aria-hidden="true"
          onClick={closeRightPanel}
        />
      )}
      {rightPanelHasOpened && (
        <RightPanel
        fileTabs={fileTabs}
        activeFileTabId={activeFileTabId}
        rightView={rightView}
        onSelectView={handleSelectRightView}
        rightPanelOpen={rightPanelOpen}
        onClose={closeRightPanel}
        rightPanelWidth={rightPanelWidth}
        rightPanelResizing={rightPanelResizing}
        rightPanelRef={attachRightPanel}
        fileExplorerRef={fileExplorerRef}
        revealPath={revealTarget?.hostId === workspaceHostId ? revealTarget.path : null}
        onRevealDone={handleRevealDone}
        explorerCwd={explorerCwd}
        sourceSessionId={selectedSession?.id ?? null}
        hostId={workspaceHostId}
        worktrees={worktreeCtx}
        connectionDiagnosticsOn={connectionDiagnosticsOn}
        explorerRefreshKey={explorerRefreshKey}
        fileSearchOpen={fileSearchOpen}
        onToggleFileSearch={handleToggleFileSearch}
        onFileSearchOpenChange={setFileSearchOpen}
        explorerUploadBusy={explorerUploadBusy}
        onUploadBusyChange={setExplorerUploadBusy}
        explorerGitCount={explorerGitCount}
        explorerIsRepo={explorerIsRepo}
        explorerRefreshing={explorerRefreshing}
        isMobile={isMobile}
        isCompactOverlay={isCompactOverlay}
        onOpenFile={handleOpenFile}
        onOpenDiffTab={handleOpenDiffTab}
        onSelectFileTab={handleSelectFileTab}
        onCloseFileTab={handleCloseFileTab}
        onCloseOtherFileTabs={handleCloseOtherFileTabs}
        onCloseAllFileTabs={handleCloseAllFileTabs}
        onUpdateFileTab={handleUpdateFileTab}
        onMentionActiveFile={handleMentionActiveFile}
        onCopyActiveFilePath={handleCopyActiveFilePath}
        onDownloadActiveFile={handleDownloadActiveFile}
        onRevealActiveFile={handleRevealActiveFile}
        onExplorerRefresh={handleExplorerRefresh}
        onExplorerRefreshDone={handleExplorerRefreshDone}
        onAtMention={handleAtMention}
        onAtMentions={handleAtMentions}
        onMentionLines={handleFileLineMention}
        onExplorerGitStatus={handleExplorerGitStatus}
        onResetRightPanelWidth={resetRightPanelWidth}
        onRightPanelResizeStart={handleRightPanelResizeStart}
        onRightPanelResizeKey={handleRightPanelResizeKey}
        rightPanelMode={shellColumns.rightEffectiveMode}
        rightPanelDerivedCollapsed={shellColumns.rightDerivedCollapsed}
        rightPanelTrackWidth={shellColumns.rightTrackWidth}
        settingsOpen={Boolean(settingsTab)}
        onToggleFullscreen={() => setRightPanelMode((mode) => (mode === "fullscreen" ? "push" : "fullscreen"))}
        revealFlash={revealFlash}
        companionTreeOpen={companionTreeOpen}
        companionTreeWidth={companionTreeWidth}
        onCompanionTreeOpenChange={handleCompanionTreeOpenChange}
        onCompanionTreeWidthChange={handleCompanionTreeWidthChange}
        liveSubagentSnapshot={liveSubagentSnapshot}
        customTabs={foxCustomTabs}
        hideWorkspaceTabs={Boolean(isViewingPrimaryFox && !workbenchMissionId)}
      />
      )}

    </div>
    {settingsTab && (
      <div className="settings-modal-overlay" role="presentation">
        <div
          className="settings-modal-mask"
          aria-hidden="true"
          onClick={() => setSettingsTab(null)}
        />
        <div
          ref={settingsModalRef}
          className="settings-modal-panel"
          role="dialog"
          aria-modal="true"
          aria-label={t("settingsConfig.title")}
          tabIndex={-1}
        >
          <SettingsConfig
            modal
            clearSearchRef={settingsSearchClearRef}
            activeTab={settingsTab}
            toolCallsDefaultCollapsed={toolCallsDefaultCollapsed}
            onToolCallsDefaultCollapsedChange={handleToolCallsDefaultCollapsedChange}
            hideToolActivity={hideToolActivity}
            onHideToolActivityChange={handleHideToolActivityChange}
            neverFoldActivity={neverFoldActivity}
            onNeverFoldActivityChange={handleNeverFoldActivityChange}
            showToolCallsUnfolded={showToolCallsUnfolded}
            onShowToolCallsUnfoldedChange={handleShowToolCallsUnfoldedChange}
            expandThinkingByDefault={expandThinkingByDefault}
            onExpandThinkingByDefaultChange={handleExpandThinkingByDefaultChange}
            onHideThinkingBlockChange={setHideThinkingBlock}
            scopeNativeSelectAll={scopeNativeSelectAll}
            onScopeNativeSelectAllChange={handleScopeNativeSelectAllChange}
            openUrlAutomatically={openUrlAutomatically}
            onOpenUrlAutomaticallyChange={handleOpenUrlAutomaticallyChange}
            cwd={activeCwd ?? selectedSession?.cwd ?? newSessionCwd}
            remoteHost={settingsHostId !== undefined}
            cluster={clusterSettings}
            sessionId={selectedSession?.id ?? null}
            onModelsSaved={() => setModelsRefreshKey((k) => k + 1)}
            onPluginsReloaded={() => setSessionKey((k) => k + 1)}
            onSessionsMerged={() => setRefreshKey((k) => k + 1)}
            appUpdate={appUpdate}
            onRefreshAppUpdate={refreshAppUpdate}
            onRequestAppUpdate={requestAppUpdateFromSettings}
            onSelectTab={setSettingsTab}
            onRunFoxPrompt={(prompt) => { void handleRunFoxPrompt(prompt); }}
            onClose={() => setSettingsTab(null)}
          />
        </div>
      </div>
    )}
    <LocalDaemonBanner />
    <OmpAgentDiscoveryBanner
      onMerged={() => setRefreshKey((k) => k + 1)}
      onOpenSettings={() => setSettingsTab("system")}
    />
    <AppUpdateDialog open={appUpdateDialogOpen} update={appUpdate} phase={appUpdatePhase} visibleStage={appUpdateVisibleStage} error={appUpdateError} plan={appUpdatePlan} planStatus={appUpdatePlanStatus} onRefreshPlan={refreshAppUpdatePlan} onCheckStatus={checkStalledAppUpdate} onProceed={(approval) => void proceedWithAppUpdate(approval)} onNotNow={dismissAppUpdate} />
    </ToastProvider>
    </MobileOverlayBackContext.Provider>
  );
}
