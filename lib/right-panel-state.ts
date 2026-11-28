import { normalizeLocalPath } from "./file-links";
import type { RightPanelMode } from "./shell-layout";

export const RIGHT_PANEL_STORAGE_KEY = "omp-web:right-panel-sessions:v1";
export const MAX_PERSISTED_SESSIONS = 48;
export const MAX_PERSISTED_PATCH_CHARS = 65_536;
export const DEFAULT_COMPANION_TREE_WIDTH = 220;

export type BuiltInRightPanelView =
  | "empty"
  | "explorer"
  | "git"
  | "notifications"
  | "worktrees"
  | "connection"
  | "file";

export type RightPanelView = BuiltInRightPanelView | `custom:${string}`;

export type TabKind = "file" | "diff" | "subagent";

export type FileRendererMode =
  | "source"
  | "preview"
  | "preview-safe"
  | "preview-sandbox"
  | "table"
  | "diff";

export type DiffFileChangeStatus = "added" | "modified" | "deleted" | "renamed" | "binary";

export interface LineRangeTarget {
  startLine: number;
  endLine?: number;
  nonce: number;
}

export interface RightPanelTab {
  id: string;
  kind?: TabKind;
  label: string;
  filePath: string;
  hostId: string;
  sourceSessionId?: string | null;
  /** Original workspace context; selecting another conversation must not rebase this tab. */
  sourceCwd: string | null;
  diffPatch?: string | null;
  diffStatus?: DiffFileChangeStatus;
  diffLayout?: "unified" | "split";
  subagentId?: string;
  subagentAgent?: string;
  subagentDescription?: string;
  subagentTask?: string;
  rendererMode?: FileRendererMode;
  wrapLines?: boolean;
  scrollTop?: number;
  lineTarget?: LineRangeTarget | null;
}

export interface SessionRightPanelState {
  tabs: RightPanelTab[];
  activeTabId: string | null;
  rightView: RightPanelView;
  open: boolean;
  mode: RightPanelMode;
  companionTreeOpen: boolean;
  companionTreeWidth: number;
}

export interface RightPanelStore {
  version: 1;
  order: string[];
  sessions: Record<string, SessionRightPanelState>;
}

export interface OpenResourceInput {
  kind?: TabKind;
  label: string;
  filePath: string;
  hostId: string;
  sourceSessionId?: string | null;
  sourceCwd: string | null;
  diffPatch?: string | null;
  diffStatus?: DiffFileChangeStatus;
  diffLayout?: "unified" | "split";
  subagentId?: string;
  subagentAgent?: string;
  subagentDescription?: string;
  subagentTask?: string;
  rendererMode?: FileRendererMode;
}

export function defaultSessionRightPanelState(): SessionRightPanelState {
  return {
    tabs: [],
    activeTabId: null,
    rightView: "empty",
    open: false,
    mode: "push",
    companionTreeOpen: false,
    companionTreeWidth: DEFAULT_COMPANION_TREE_WIDTH,
  };
}

export function emptyRightPanelStore(): RightPanelStore {
  return {
    version: 1,
    order: [],
    sessions: {},
  };
}

export function rightPanelSessionKey(input: {
  hostId?: string | null;
  sessionId?: string | null;
  blankKey?: string | null;
}): string {
  const host = input.hostId || "local";
  if (input.sessionId) {
    return `session:${host}:${input.sessionId}`;
  }
  return `blank:${input.blankKey ?? `${host}:default`}`;
}

export function normalizeTabResourcePath(filePath: string, sourceCwd?: string | null): string {
  const absolute =
    filePath.startsWith("/") ||
    filePath.startsWith("~/") ||
    filePath.startsWith("\\\\") ||
    /^[a-zA-Z]:[\\/]/.test(filePath);
  if (filePath.startsWith("~/")) return filePath;
  if (!absolute && sourceCwd) {
    const cleanBase = sourceCwd.replace(/\\/g, "/").replace(/\/+$/, "");
    const cleanRel = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
    return normalizeLocalPath(`${cleanBase}/${cleanRel}`);
  }
  return normalizeLocalPath(filePath);
}

export function buildResourceTabId(input: {
  kind?: TabKind;
  hostId: string;
  sourceSessionId?: string | null;
  sourceCwd: string | null;
  normalizedPath: string;
  subagentId?: string;
}): string {
  const kind: TabKind = input.kind ?? "file";
  const owner = input.sourceSessionId ?? input.sourceCwd ?? "";
  if (kind === "subagent") {
    return `subagent:${input.hostId}:${owner}:${input.subagentId ?? input.normalizedPath}`;
  }
  return `${kind}:${input.hostId}:${owner}:${input.normalizedPath}`;
}

export function sanitizeSessionRightPanelState(raw: unknown): SessionRightPanelState {
  const fallback = defaultSessionRightPanelState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const record = raw as Record<string, unknown>;

  const tabs: RightPanelTab[] = Array.isArray(record.tabs)
    ? record.tabs
        .filter((item): item is RightPanelTab => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return false;
          const candidate = item as Record<string, unknown>;
          return (
            typeof candidate.id === "string" &&
            typeof candidate.label === "string" &&
            typeof candidate.filePath === "string" &&
            typeof candidate.hostId === "string"
          );
        })
        .map((tab) => ({
          id: tab.id,
          kind: tab.kind === "diff" || tab.kind === "subagent" ? tab.kind : "file",
          label: tab.label,
          filePath: tab.filePath,
          hostId: tab.hostId,
          sourceSessionId: typeof tab.sourceSessionId === "string" ? tab.sourceSessionId : null,
          sourceCwd: typeof tab.sourceCwd === "string" ? tab.sourceCwd : null,
          ...(typeof tab.diffPatch === "string" ? { diffPatch: tab.diffPatch } : {}),
          ...(tab.diffStatus ? { diffStatus: tab.diffStatus } : {}),
          ...(tab.diffLayout === "unified" || tab.diffLayout === "split" ? { diffLayout: tab.diffLayout } : {}),
          ...(typeof tab.subagentId === "string" ? { subagentId: tab.subagentId } : {}),
          ...(typeof tab.subagentAgent === "string" ? { subagentAgent: tab.subagentAgent } : {}),
          ...(typeof tab.subagentDescription === "string" ? { subagentDescription: tab.subagentDescription } : {}),
          ...(typeof tab.subagentTask === "string" ? { subagentTask: tab.subagentTask } : {}),
          ...(typeof tab.rendererMode === "string" ? { rendererMode: tab.rendererMode } : {}),
          ...(typeof tab.wrapLines === "boolean" ? { wrapLines: tab.wrapLines } : {}),
          ...(typeof tab.scrollTop === "number" && Number.isFinite(tab.scrollTop) ? { scrollTop: Math.max(0, tab.scrollTop) } : {}),
        }))
    : [];

  const activeTabId =
    typeof record.activeTabId === "string" && tabs.some((tab) => tab.id === record.activeTabId)
      ? record.activeTabId
      : tabs[tabs.length - 1]?.id ?? null;

  let rightView: RightPanelView = "empty";
  if (typeof record.rightView === "string") {
    if (
      record.rightView === "empty" ||
      record.rightView === "explorer" ||
      record.rightView === "git" ||
      record.rightView === "notifications" ||
      record.rightView === "worktrees" ||
      record.rightView === "connection" ||
      record.rightView === "file" ||
      record.rightView.startsWith("custom:")
    ) {
      rightView = record.rightView as RightPanelView;
    }
  }
  if (rightView === "file" && tabs.length === 0) {
    rightView = "empty";
  }

  return {
    tabs,
    activeTabId,
    rightView,
    open: record.open === true,
    mode: record.mode === "fullscreen" ? "fullscreen" : "push",
    companionTreeOpen: record.companionTreeOpen === true,
    companionTreeWidth:
      typeof record.companionTreeWidth === "number" && Number.isFinite(record.companionTreeWidth)
        ? Math.max(180, Math.round(record.companionTreeWidth))
        : DEFAULT_COMPANION_TREE_WIDTH,
  };
}

export function openResourceInState(
  state: SessionRightPanelState,
  resource: OpenResourceInput,
  options?: { lineTarget?: { startLine: number; endLine?: number }; nonce?: number },
): { nextState: SessionRightPanelState; tabId: string; alreadyVisible: boolean } {
  const kind: TabKind = resource.kind ?? "file";
  const normalizedPath =
    kind === "subagent"
      ? resource.filePath
      : normalizeTabResourcePath(resource.filePath, resource.sourceCwd);
  const tabId = buildResourceTabId({
    kind,
    hostId: resource.hostId,
    sourceSessionId: resource.sourceSessionId ?? null,
    sourceCwd: resource.sourceCwd,
    normalizedPath,
    subagentId: resource.subagentId,
  });

  const lineTarget: LineRangeTarget | undefined = options?.lineTarget
    ? {
        startLine: Math.max(1, Math.round(options.lineTarget.startLine)),
        ...(options.lineTarget.endLine && options.lineTarget.endLine >= options.lineTarget.startLine
          ? { endLine: Math.round(options.lineTarget.endLine) }
          : {}),
        nonce: options.nonce ?? 1,
      }
    : undefined;

  const alreadyVisible =
    state.open && state.rightView === "file" && state.activeTabId === tabId;

  const existingIndex = state.tabs.findIndex((tab) => tab.id === tabId);
  let nextTabs: RightPanelTab[];
  if (existingIndex >= 0) {
    const existing = state.tabs[existingIndex];
    const updated: RightPanelTab = {
      ...existing,
      label: resource.label || existing.label,
      ...(resource.diffPatch !== undefined ? { diffPatch: resource.diffPatch } : {}),
      ...(resource.diffStatus !== undefined ? { diffStatus: resource.diffStatus } : {}),
      ...(resource.diffLayout !== undefined ? { diffLayout: resource.diffLayout } : {}),
      ...(resource.subagentAgent !== undefined ? { subagentAgent: resource.subagentAgent } : {}),
      ...(resource.subagentDescription !== undefined ? { subagentDescription: resource.subagentDescription } : {}),
      ...(resource.subagentTask !== undefined ? { subagentTask: resource.subagentTask } : {}),
      ...(resource.rendererMode !== undefined ? { rendererMode: resource.rendererMode } : {}),
      ...(lineTarget ? { lineTarget } : {}),
    };
    nextTabs = state.tabs.map((tab, idx) => (idx === existingIndex ? updated : tab));
  } else {
    const created: RightPanelTab = {
      id: tabId,
      kind,
      label: resource.label,
      filePath: normalizedPath,
      hostId: resource.hostId,
      sourceSessionId: resource.sourceSessionId ?? null,
      sourceCwd: resource.sourceCwd,
      ...(resource.diffPatch !== undefined ? { diffPatch: resource.diffPatch } : {}),
      ...(resource.diffStatus !== undefined ? { diffStatus: resource.diffStatus } : {}),
      ...(resource.diffLayout !== undefined ? { diffLayout: resource.diffLayout } : {}),
      ...(resource.subagentId !== undefined ? { subagentId: resource.subagentId } : {}),
      ...(resource.subagentAgent !== undefined ? { subagentAgent: resource.subagentAgent } : {}),
      ...(resource.subagentDescription !== undefined ? { subagentDescription: resource.subagentDescription } : {}),
      ...(resource.subagentTask !== undefined ? { subagentTask: resource.subagentTask } : {}),
      ...(resource.rendererMode !== undefined ? { rendererMode: resource.rendererMode } : {}),
      ...(lineTarget ? { lineTarget } : {}),
    };
    nextTabs = [...state.tabs, created];
  }

  return {
    nextState: {
      ...state,
      tabs: nextTabs,
      activeTabId: tabId,
      rightView: "file",
      open: true,
    },
    tabId,
    alreadyVisible,
  };
}

export function closeTabInState(state: SessionRightPanelState, tabId: string): SessionRightPanelState {
  const closedIndex = state.tabs.findIndex((tab) => tab.id === tabId);
  if (closedIndex < 0) return state;

  const nextTabs = state.tabs.filter((tab) => tab.id !== tabId);
  const closingActive = state.activeTabId === tabId;
  let nextActiveTabId = state.activeTabId;
  if (closingActive) {
    if (nextTabs.length === 0) {
      nextActiveTabId = null;
    } else {
      const candidateIndex = Math.min(closedIndex, nextTabs.length - 1);
      nextActiveTabId = nextTabs[candidateIndex].id;
    }
  }

  const nextRightView =
    nextTabs.length === 0 && state.rightView === "file" ? "empty" : state.rightView;

  return {
    ...state,
    tabs: nextTabs,
    activeTabId: nextActiveTabId,
    rightView: nextRightView,
  };
}

export function updateTabInState(
  state: SessionRightPanelState,
  tabId: string,
  patch: Partial<Pick<RightPanelTab, "rendererMode" | "wrapLines" | "scrollTop" | "diffLayout" | "diffPatch" | "diffStatus" | "lineTarget">>,
): SessionRightPanelState {
  let changed = false;
  const nextTabs = state.tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    const keys = Object.keys(patch) as Array<keyof typeof patch>;
    if (keys.every((key) => Object.is(tab[key], patch[key]))) {
      return tab;
    }
    changed = true;
    return { ...tab, ...patch };
  });
  return changed ? { ...state, tabs: nextTabs } : state;
}

export function getSessionRightPanelState(store: RightPanelStore, key: string): SessionRightPanelState {
  return store.sessions[key] ?? defaultSessionRightPanelState();
}

export function upsertSessionRightPanelState(
  store: RightPanelStore,
  key: string,
  nextState: SessionRightPanelState,
): RightPanelStore {
  const nextOrder = [...store.order.filter((item) => item !== key), key];
  const nextSessions: Record<string, SessionRightPanelState> = {
    ...store.sessions,
    [key]: nextState,
  };
  while (nextOrder.length > MAX_PERSISTED_SESSIONS) {
    const evicted = nextOrder.shift();
    if (evicted && evicted !== key) {
      delete nextSessions[evicted];
    }
  }
  return {
    version: 1,
    order: nextOrder,
    sessions: nextSessions,
  };
}

export function migrateSessionRightPanelState(
  store: RightPanelStore,
  fromKey: string,
  toKey: string,
): RightPanelStore {
  if (fromKey === toKey) return store;
  const existing = store.sessions[fromKey];
  if (!existing) return store;

  const target = store.sessions[toKey];
  const merged: SessionRightPanelState = target
    ? {
        ...existing,
        tabs: [
          ...target.tabs,
          ...existing.tabs.filter((tab) => !target.tabs.some((t) => t.id === tab.id)),
        ],
        activeTabId: target.activeTabId ?? existing.activeTabId,
        rightView: target.tabs.length > 0 ? target.rightView : existing.rightView,
        open: target.open || existing.open,
      }
    : existing;

  const withoutFrom: Record<string, SessionRightPanelState> = { ...store.sessions };
  delete withoutFrom[fromKey];
  withoutFrom[toKey] = merged;

  const nextOrder = [
    ...store.order.filter((item) => item !== fromKey && item !== toKey),
    toKey,
  ];
  return {
    version: 1,
    order: nextOrder,
    sessions: withoutFrom,
  };
}

export function deleteSessionRightPanelState(store: RightPanelStore, key: string): RightPanelStore {
  if (!(key in store.sessions) && !store.order.includes(key)) return store;
  const nextSessions = { ...store.sessions };
  delete nextSessions[key];
  return {
    version: 1,
    order: store.order.filter((item) => item !== key),
    sessions: nextSessions,
  };
}

function serializeStateForStorage(state: SessionRightPanelState): SessionRightPanelState {
  return {
    ...state,
    tabs: state.tabs.map((tab) => {
      const rest: RightPanelTab = {
        id: tab.id,
        kind: tab.kind,
        label: tab.label,
        filePath: tab.filePath,
        hostId: tab.hostId,
        sourceSessionId: tab.sourceSessionId ?? null,
        sourceCwd: tab.sourceCwd,
        ...(tab.diffStatus ? { diffStatus: tab.diffStatus } : {}),
        ...(tab.diffLayout ? { diffLayout: tab.diffLayout } : {}),
        ...(tab.subagentId ? { subagentId: tab.subagentId } : {}),
        ...(tab.subagentAgent ? { subagentAgent: tab.subagentAgent } : {}),
        ...(tab.subagentDescription ? { subagentDescription: tab.subagentDescription } : {}),
        ...(tab.subagentTask ? { subagentTask: tab.subagentTask } : {}),
        ...(tab.rendererMode ? { rendererMode: tab.rendererMode } : {}),
        ...(typeof tab.wrapLines === "boolean" ? { wrapLines: tab.wrapLines } : {}),
        ...(typeof tab.scrollTop === "number" ? { scrollTop: Math.round(tab.scrollTop) } : {}),
      };
      if (typeof tab.diffPatch === "string" && tab.diffPatch.length <= MAX_PERSISTED_PATCH_CHARS) {
        rest.diffPatch = tab.diffPatch;
      }
      return rest;
    }),
  };
}

export function loadRightPanelStore(storage: Pick<Storage, "getItem"> | null | undefined = typeof window !== "undefined" ? window.localStorage : null): RightPanelStore {
  if (!storage) return emptyRightPanelStore();
  try {
    const raw = storage.getItem(RIGHT_PANEL_STORAGE_KEY);
    if (!raw) return emptyRightPanelStore();
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return emptyRightPanelStore();
    }
    const record = parsed as Record<string, unknown>;
    const rawSessions = record.sessions;
    if (!rawSessions || typeof rawSessions !== "object" || Array.isArray(rawSessions)) {
      return emptyRightPanelStore();
    }
    const sessionsRecord = rawSessions as Record<string, unknown>;
    const rawOrder = Array.isArray(record.order)
      ? record.order.filter((key): key is string => typeof key === "string" && key in sessionsRecord)
      : Object.keys(sessionsRecord);
    const sessions: Record<string, SessionRightPanelState> = {};
    const seen = new Set<string>();
    const order: string[] = [];
    for (const key of [...rawOrder, ...Object.keys(sessionsRecord)]) {
      if (seen.has(key)) continue;
      seen.add(key);
      sessions[key] = sanitizeSessionRightPanelState(sessionsRecord[key]);
      order.push(key);
    }
    while (order.length > MAX_PERSISTED_SESSIONS) {
      const evicted = order.shift();
      if (evicted) delete sessions[evicted];
    }
    return {
      version: 1,
      order,
      sessions,
    };
  } catch {
    return emptyRightPanelStore();
  }
}

export function saveRightPanelStore(
  store: RightPanelStore,
  storage: Pick<Storage, "setItem"> | null | undefined = typeof window !== "undefined" ? window.localStorage : null,
): void {
  if (!storage) return;
  try {
    const sessions: Record<string, SessionRightPanelState> = {};
    for (const key of store.order) {
      const value = store.sessions[key];
      if (value) sessions[key] = serializeStateForStorage(value);
    }
    const payload: RightPanelStore = {
      version: 1,
      order: store.order.filter((key) => key in sessions),
      sessions,
    };
    storage.setItem(RIGHT_PANEL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota / privacy-mode errors
  }
}
