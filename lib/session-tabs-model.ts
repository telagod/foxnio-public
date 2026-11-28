import type { SessionInfo } from "./types";

/** One open session tab: session id plus optional host (`undefined` = local machine). */
export interface SessionTab {
  id: string;
  hostId?: string;
}

export const SESSION_TABS_ENABLED_STORAGE_KEY = "omp-web:session-tabs-enabled";

export function loadSessionTabsEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(SESSION_TABS_ENABLED_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== "false";
  } catch {
    return true;
  }
}

export function saveSessionTabsEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (enabled) {
      window.localStorage.removeItem(SESSION_TABS_ENABLED_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SESSION_TABS_ENABLED_STORAGE_KEY, "false");
    }
  } catch {
    // ignore storage errors
  }
}

export function sessionTabKey(tab: SessionTab): string {
  return `${tab.hostId ?? "local"}:${tab.id}`;
}

export function reorderSessionTabs(
  tabs: readonly SessionTab[],
  fromIndex: number,
  toIndex: number,
): SessionTab[] {
  if (
    fromIndex < 0 ||
    fromIndex >= tabs.length ||
    toIndex < 0 ||
    toIndex >= tabs.length ||
    fromIndex === toIndex
  ) {
    return [...tabs];
  }
  const next = [...tabs];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function moveSessionTabByDelta(
  tabs: readonly SessionTab[],
  key: string,
  delta: -1 | 1,
): SessionTab[] {
  const fromIndex = tabs.findIndex((tab) => sessionTabKey(tab) === key);
  if (fromIndex < 0) return [...tabs];
  return reorderSessionTabs(tabs, fromIndex, fromIndex + delta);
}

export interface ResolvedSessionTab {
  tab: SessionTab;
  key: string;
  session: SessionInfo | null;
  title: string;
  projectName: string;
  cwd: string;
  hostId: string;
  selected: boolean;
  running: boolean;
  awaitingInput: boolean;
  unread: boolean;
  needsProjectBadge: boolean;
}

export function computeDisambiguatedTabs<
  T extends { title: string; needsProjectBadge?: boolean },
>(tabs: readonly T[]): Array<T & { needsProjectBadge: boolean }> {
  const counts = new Map<string, number>();
  for (const tab of tabs) {
    const normalized = tab.title.trim().toLowerCase();
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
  }
  return tabs.map((tab) => {
    const normalized = tab.title.trim().toLowerCase();
    return {
      ...tab,
      needsProjectBadge: (counts.get(normalized) ?? 0) > 1,
    };
  });
}

export interface VisibleSessionTabsOptions {
  minTabWidth?: number;
  activeTabMinWidth?: number;
  gap?: number;
  overviewButtonWidth?: number;
  newButtonWidth?: number;
  showNewButton?: boolean;
}

export function computeVisibleSessionTabs<T extends { key: string }>(
  orderedTabs: readonly T[],
  selectedKey: string | null,
  availableWidth: number,
  options: VisibleSessionTabsOptions = {},
): {
  visibleTabs: T[];
  overflowTabs: T[];
  showOverview: boolean;
} {
  if (orderedTabs.length === 0) {
    return { visibleTabs: [], overflowTabs: [], showOverview: false };
  }

  if (availableWidth <= 0 || !Number.isFinite(availableWidth)) {
    return {
      visibleTabs: [...orderedTabs],
      overflowTabs: [],
      showOverview: false,
    };
  }

  const minTabWidth = options.minTabWidth ?? 128;
  const activeTabMinWidth = options.activeTabMinWidth ?? 156;
  const gap = options.gap ?? 2;
  const overviewButtonWidth = options.overviewButtonWidth ?? 78;
  const newButtonWidth = options.newButtonWidth ?? 30;
  const showNewButton = options.showNewButton ?? true;

  const newReserve = showNewButton ? newButtonWidth + gap : 0;
  const count = orderedTabs.length;
  const allTabsNeed = (count - 1) * minTabWidth + activeTabMinWidth + Math.max(0, count - 1) * gap;

  if (allTabsNeed <= availableWidth - newReserve) {
    return {
      visibleTabs: [...orderedTabs],
      overflowTabs: [],
      showOverview: false,
    };
  }

  const budget = availableWidth - newReserve - (overviewButtonWidth + gap);
  let maxVisible = 0;
  if (budget >= activeTabMinWidth) {
    maxVisible = Math.min(count, 1 + Math.floor((budget - activeTabMinWidth) / (minTabWidth + gap)));
  } else if (budget >= 80) {
    maxVisible = 1;
  }

  const visibleTabs = orderedTabs.slice(0, maxVisible);
  if (selectedKey && maxVisible >= 1) {
    const selectedIdx = orderedTabs.findIndex((tab) => tab.key === selectedKey);
    if (selectedIdx >= maxVisible) {
      visibleTabs[maxVisible - 1] = orderedTabs[selectedIdx];
    }
  }

  const visibleKeys = new Set(visibleTabs.map((tab) => tab.key));
  const overflowTabs = orderedTabs.filter((tab) => !visibleKeys.has(tab.key));
  return {
    visibleTabs,
    overflowTabs,
    showOverview: overflowTabs.length > 0,
  };
}

export function filterOverviewTabs(
  tabs: readonly ResolvedSessionTab[],
  query: string,
): ResolvedSessionTab[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...tabs];
  return tabs.filter(
    (tab) =>
      tab.title.toLowerCase().includes(needle) ||
      tab.projectName.toLowerCase().includes(needle) ||
      tab.cwd.toLowerCase().includes(needle) ||
      tab.hostId.toLowerCase().includes(needle),
  );
}

/**
 * Guard against CJK / Japanese IME composition confirmations triggering
 * navigation, selection, or Esc close (covers `isComposing`, legacy `keyCode === 229`,
 * tracked composition state, and the post-composition grace window).
 */
export function isImeComposingEvent(
  event: {
    isComposing?: boolean;
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean; keyCode?: number };
  },
  composingActive: boolean,
  lastCompositionEndAt: number,
  now = Date.now(),
): boolean {
  if (composingActive) return true;
  if (event.isComposing || event.nativeEvent?.isComposing) return true;
  if (event.keyCode === 229 || event.nativeEvent?.keyCode === 229) return true;
  return now - lastCompositionEndAt < 40;
}
