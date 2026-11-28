export type SidebarGroupMode = "workspace" | "tree" | "flat";
export type SidebarArchiveFilter = "hide" | "all" | "only";
export type SidebarSessionOrder = "updated" | "manual";
export type ResolvedSessionStatus = "warning" | "ongoing" | "error" | "done" | null;

export const SIDEBAR_GROUP_MODE_STORAGE_KEY = "omp-web:sidebar-group-mode";
export const SIDEBAR_ARCHIVE_FILTER_STORAGE_KEY = "omp-web:sidebar-archive-filter";
export const SIDEBAR_SESSION_ORDER_STORAGE_KEY = "omp-web:sidebar-session-order";
export const SIDEBAR_MANUAL_ORDER_STORAGE_KEY = "omp-web:sidebar-manual-order";

export const SIDEBAR_DEFAULT_VISIBLE_SESSIONS = 5;
export const SIDEBAR_WATERMARK_SCAN_WINDOW = 50;

export function loadSidebarGroupMode(): SidebarGroupMode {
  if (typeof window === "undefined") return "workspace";
  try {
    const raw = window.localStorage.getItem(SIDEBAR_GROUP_MODE_STORAGE_KEY);
    return raw === "tree" || raw === "flat" ? raw : "workspace";
  } catch {
    return "workspace";
  }
}

export function saveSidebarGroupMode(mode: SidebarGroupMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SIDEBAR_GROUP_MODE_STORAGE_KEY, mode);
  } catch {
    // storage fallback
  }
}

export function loadSidebarArchiveFilter(): SidebarArchiveFilter {
  if (typeof window === "undefined") return "hide";
  try {
    const raw = window.localStorage.getItem(SIDEBAR_ARCHIVE_FILTER_STORAGE_KEY);
    return raw === "all" || raw === "only" ? raw : "hide";
  } catch {
    return "hide";
  }
}

export function saveSidebarArchiveFilter(filter: SidebarArchiveFilter): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SIDEBAR_ARCHIVE_FILTER_STORAGE_KEY, filter);
  } catch {
    // storage fallback
  }
}

export function loadSidebarSessionOrder(): SidebarSessionOrder {
  if (typeof window === "undefined") return "updated";
  try {
    const raw = window.localStorage.getItem(SIDEBAR_SESSION_ORDER_STORAGE_KEY);
    return raw === "manual" ? "manual" : "updated";
  } catch {
    return "updated";
  }
}

export function saveSidebarSessionOrder(order: SidebarSessionOrder): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SIDEBAR_SESSION_ORDER_STORAGE_KEY, order);
  } catch {
    // storage fallback
  }
}

export function loadSidebarManualOrder(): Record<string, string[]> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SIDEBAR_MANUAL_ORDER_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const clean: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        clean[key] = value.filter((item): item is string => typeof item === "string");
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveSidebarManualOrder(orderByAccount: Readonly<Record<string, readonly string[]>>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SIDEBAR_MANUAL_ORDER_STORAGE_KEY, JSON.stringify(orderByAccount));
  } catch {
    // storage fallback
  }
}

function normalizeHierarchyPath(path: string): { normalized: string; windows: boolean } {
  const isWindows = /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("\\\\");
  let normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  if (normalized === "" && path.startsWith("/")) normalized = "/";
  if (/^[a-zA-Z]:$/.test(normalized)) normalized = `${normalized}/`;
  if (isWindows) normalized = normalized.toLowerCase();
  return { normalized, windows: isWindows };
}

function isStrictPathAncestor(parentPath: string, childPath: string): boolean {
  const parent = normalizeHierarchyPath(parentPath);
  const child = normalizeHierarchyPath(childPath);
  if (parent.normalized === child.normalized) return false;
  if (parent.normalized === "/") return child.normalized.startsWith("/") && child.normalized.length > 1;
  if (/^[a-z]:\/$/.test(parent.normalized)) return child.normalized.startsWith(parent.normalized);
  return child.normalized.startsWith(`${parent.normalized}/`);
}

export interface ProjectHierarchyNode<T> {
  project: T;
  depth: number;
  children: ProjectHierarchyNode<T>[];
}

/**
 * Group projects on the same host into a parent/child directory tree using strict
 * normalized path ancestry. Pooled projects remain root entries. Removing a parent
 * project naturally promotes its children to the nearest surviving ancestor or root.
 */
export function buildProjectHierarchy<T extends { path: string; hostId?: string; poolId?: string }>(
  projects: readonly T[],
): ProjectHierarchyNode<T>[] {
  const nodes: ProjectHierarchyNode<T>[] = projects.map((project) => ({
    project,
    depth: 0,
    children: [],
  }));

  const parentIndices = new Array<number>(projects.length).fill(-1);
  for (let i = 0; i < projects.length; i += 1) {
    const child = projects[i]!;
    if (child.poolId || !child.path) continue;
    const childHost = child.hostId ?? "local";
    let bestParentIdx = -1;
    let bestLength = -1;
    for (let j = 0; j < projects.length; j += 1) {
      if (i === j) continue;
      const candidate = projects[j]!;
      if (candidate.poolId || !candidate.path) continue;
      if ((candidate.hostId ?? "local") !== childHost) continue;
      if (!isStrictPathAncestor(candidate.path, child.path)) continue;
      const len = normalizeHierarchyPath(candidate.path).normalized.length;
      if (len > bestLength) {
        bestLength = len;
        bestParentIdx = j;
      }
    }
    parentIndices[i] = bestParentIdx;
  }

  const roots: ProjectHierarchyNode<T>[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const pIdx = parentIndices[i]!;
    if (pIdx >= 0 && nodes[pIdx]) {
      nodes[pIdx]!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const assignDepth = (list: ProjectHierarchyNode<T>[], depth: number): void => {
    for (const node of list) {
      node.depth = depth;
      assignDepth(node.children, depth + 1);
    }
  };
  assignDepth(roots, 0);
  return roots;
}

/**
 * Monotonic dynamic watermark:
 * - Always shows at least `defaultLimit` (5) rows.
 * - Scans up to `scanWindow` (50) rows for activeIds (running/awaiting/unread) or selectedSessionId,
 *   plus scans the full list for `selectedSessionId` (e.g. search-jumped sessions).
 * - Never shrinks below `previousWatermark` while open (only resetting on explicit user collapse).
 */
export function computeMonotonicWatermark({
  sessions,
  previousWatermark,
  defaultLimit = SIDEBAR_DEFAULT_VISIBLE_SESSIONS,
  scanWindow = SIDEBAR_WATERMARK_SCAN_WINDOW,
  activeIds,
  selectedSessionId,
}: {
  sessions: readonly { id: string }[];
  previousWatermark: number;
  defaultLimit?: number;
  scanWindow?: number;
  activeIds: ReadonlySet<string>;
  selectedSessionId: string | null;
}): number {
  let required = defaultLimit;
  const upper = Math.min(sessions.length, scanWindow);
  for (let i = 0; i < upper; i += 1) {
    const id = sessions[i]!.id;
    if (activeIds.has(id) || (selectedSessionId !== null && id === selectedSessionId)) {
      required = Math.max(required, i + 1);
    }
  }
  if (selectedSessionId !== null) {
    for (let i = upper; i < sessions.length; i += 1) {
      if (sessions[i]!.id === selectedSessionId) {
        required = Math.max(required, i + 1);
        break;
      }
    }
  }
  return Math.max(previousWatermark, defaultLimit, required);
}

/** Strict mutually exclusive leading status priority for a sidebar session row. */
export function resolveSessionStatus(flags: {
  awaitingInput?: boolean;
  isRunning?: boolean;
  exited?: boolean;
  isUnread?: boolean;
}): ResolvedSessionStatus {
  if (flags.awaitingInput) return "warning";
  if (flags.isRunning) return "ongoing";
  if (flags.exited) return "error";
  if (flags.isUnread) return "done";
  return null;
}

/** Replace a leading user home prefix with `~` while leaving unrelated paths intact. */
export function abbreviateHomePath(fullPath: string, home?: string): string {
  if (!home) return fullPath;
  const trimmedHome = home.replace(/[\\/]+$/, "");
  if (!trimmedHome || trimmedHome === "/") return fullPath;
  if (fullPath === trimmedHome) return "~";
  if (fullPath.startsWith(`${trimmedHome}/`) || fullPath.startsWith(`${trimmedHome}\\`)) {
    return `~${fullPath.slice(trimmedHome.length)}`;
  }
  return fullPath;
}

/** Reconcile a persisted manual session order with the live list of session ids. */
export function reconcileManualOrder(
  sessionIds: readonly string[],
  storedOrder: readonly string[] | undefined,
): string[] {
  if (!storedOrder || storedOrder.length === 0) return [...sessionIds];
  const valid = new Set(sessionIds);
  const included = new Set<string>();
  const result: string[] = [];
  for (const id of storedOrder) {
    if (!valid.has(id) || included.has(id)) continue;
    included.add(id);
    result.push(id);
  }
  for (const id of sessionIds) {
    if (included.has(id)) continue;
    included.add(id);
    result.push(id);
  }
  return result;
}
