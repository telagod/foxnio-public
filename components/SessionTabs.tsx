"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { ChevronDown, Plus, Search, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { hasLiveSessionsOwner, useLiveSessionsSnapshot } from "@/lib/live-sessions-store";
import {
  computeDisambiguatedTabs,
  computeVisibleSessionTabs,
  filterOverviewTabs,
  isImeComposingEvent,
  moveSessionTabByDelta,
  reorderSessionTabs,
  sessionTabKey,
  type ResolvedSessionTab,
  type SessionTab,
} from "@/lib/session-tabs-model";
import { LOCAL_HOST_ID } from "@/lib/project-ordering";
import type { SessionInfo } from "@/lib/types";
import { projectLabel } from "./SessionSidebar-helpers";

export type { SessionTab };

const EMPTY_SESSIONS: SessionInfo[] = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

export interface SessionTabsProps {
  tabs: SessionTab[];
  selectedId: string | null;
  selectedHostId?: string;
  onSelect: (session: SessionInfo) => void;
  /** Close a tab; `next` is the neighbour to show when the selected tab closes, or null when none remains. */
  onClose: (tab: SessionTab, next: SessionInfo | null) => void;
  onReorder?: (nextTabs: SessionTab[]) => void;
  onNewSession?: () => void;
  newSessionTargetLabel?: string | null;
  newSessionDisabled?: boolean;
  variant?: "inline" | "standalone";
}

function sessionTitle(session: SessionInfo, untitled: string): string {
  const name = session.name?.trim();
  if (name) return name;
  const first = session.firstMessage?.trim();
  if (first && first !== "(no messages)") return first;
  return untitled;
}

function lookupSession(
  tab: SessionTab,
  byHostAndId: Map<string, SessionInfo>,
  byId: Map<string, SessionInfo>,
): SessionInfo | null {
  if (tab.hostId) {
    return byHostAndId.get(`${tab.hostId}:${tab.id}`) ?? null;
  }
  return byHostAndId.get(`${LOCAL_HOST_ID}:${tab.id}`) ?? byId.get(tab.id) ?? null;
}

/**
 * Adaptive session tab strip: consumes the shared live-session store owned by
 * `SessionSidebar` (zero independent polling), folds overflow tabs cleanly into
 * a searchable CJK-IME-safe overview menu without mutating canonical tab order,
 * and supports keyboard + drag reordering and middle-click close.
 */
export function SessionTabs({
  tabs,
  selectedId,
  selectedHostId,
  onSelect,
  onClose,
  onReorder,
  onNewSession,
  newSessionTargetLabel,
  newSessionDisabled = false,
  variant = "inline",
}: SessionTabsProps) {
  const { t } = useI18n();
  const liveSnapshot = useLiveSessionsSnapshot();

  // Standalone fallback: when mounted in isolation without SessionSidebar (e.g.
  // isolated component tests), fetch `/api/sessions` once — never poll.
  const [fallbackData, setFallbackData] = useState<{
    sessions: SessionInfo[];
    runningIds: Set<string>;
    awaitingIds: Set<string>;
    unreadIds: Set<string>;
  } | null>(null);

  useEffect(() => {
    if (liveSnapshot.loaded || hasLiveSessionsOwner()) return;
    let cancelled = false;
    const loadOnce = async () => {
      try {
        const res = await fetch("/api/sessions");
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          sessions?: SessionInfo[];
          runningSessionIds?: string[];
          runningSessions?: Array<{ id: string; awaitingInput?: boolean }>;
        };
        if (cancelled) return;
        setFallbackData({
          sessions: Array.isArray(data.sessions) ? data.sessions : [],
          runningIds: new Set(data.runningSessionIds ?? []),
          awaitingIds: new Set(
            (data.runningSessions ?? []).filter((entry) => entry.awaitingInput).map((entry) => entry.id),
          ),
          unreadIds: new Set(),
        });
      } catch {
        // Ignore fallback load failure
      }
    };
    void loadOnce();
    return () => {
      cancelled = true;
    };
  }, [liveSnapshot.loaded]);

  const effectiveSessions = useMemo(
    () =>
      liveSnapshot.loaded
        ? liveSnapshot.sessions
        : liveSnapshot.sessions.length > 0
          ? liveSnapshot.sessions
          : fallbackData?.sessions ?? EMPTY_SESSIONS,
    [fallbackData?.sessions, liveSnapshot.loaded, liveSnapshot.sessions],
  );
  const runningIds = useMemo(
    () =>
      liveSnapshot.loaded
        ? liveSnapshot.runningSessionIds
        : liveSnapshot.runningSessionIds.size > 0
          ? liveSnapshot.runningSessionIds
          : fallbackData?.runningIds ?? EMPTY_STRING_SET,
    [fallbackData?.runningIds, liveSnapshot.loaded, liveSnapshot.runningSessionIds],
  );
  const awaitingIds = useMemo(
    () =>
      liveSnapshot.loaded
        ? liveSnapshot.awaitingInputIds
        : liveSnapshot.awaitingInputIds.size > 0
          ? liveSnapshot.awaitingInputIds
          : fallbackData?.awaitingIds ?? EMPTY_STRING_SET,
    [fallbackData?.awaitingIds, liveSnapshot.loaded, liveSnapshot.awaitingInputIds],
  );
  const unreadIds = useMemo(
    () =>
      liveSnapshot.loaded
        ? liveSnapshot.unreadSessionIds
        : fallbackData?.unreadIds ?? EMPTY_STRING_SET,
    [fallbackData?.unreadIds, liveSnapshot.loaded, liveSnapshot.unreadSessionIds],
  );

  const stripRef = useRef<HTMLDivElement>(null);
  const overviewTriggerRef = useRef<HTMLButtonElement>(null);
  const overviewPanelRef = useRef<HTMLDivElement>(null);
  const overviewSearchRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const focusedTabKeyRef = useRef<string | null>(null);
  const imeComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);

  const [stripWidth, setStripWidth] = useState(0);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [overviewQuery, setOverviewQuery] = useState("");
  const [overviewActiveIndex, setOverviewActiveIndex] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ key: string; side: "before" | "after" } | null>(null);

  useLayoutEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const measure = () => {
      const nextWidth = Math.round(el.clientWidth || el.getBoundingClientRect().width || 0);
      setStripWidth(nextWidth);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width ?? el.clientWidth ?? 0);
      setStripWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [tabs.length]);

  const { byHostAndId, byId } = useMemo(() => {
    const hostMap = new Map<string, SessionInfo>();
    const idMap = new Map<string, SessionInfo>();
    for (const session of effectiveSessions) {
      hostMap.set(`${session.hostId ?? LOCAL_HOST_ID}:${session.id}`, session);
      idMap.set(session.id, session);
    }
    return { byHostAndId: hostMap, byId: idMap };
  }, [effectiveSessions]);

  const selectedKey = useMemo(() => {
    if (!selectedId) return null;
    if (selectedHostId) return `${selectedHostId}:${selectedId}`;
    const matching = tabs.find((tab) => tab.id === selectedId);
    return matching ? sessionTabKey(matching) : `${LOCAL_HOST_ID}:${selectedId}`;
  }, [selectedHostId, selectedId, tabs]);

  const resolvedTabs = useMemo<ResolvedSessionTab[]>(() => {
    if (tabs.length === 0) return [];
    const untitled = t("sessionTabs.untitledSession");
    const knownExist = effectiveSessions.length > 0;
    const kept = tabs.filter((tab) => {
      if (!knownExist) return true;
      return Boolean(lookupSession(tab, byHostAndId, byId)) || tab.id === selectedId;
    });
    const base = kept.map((tab) => {
      const key = sessionTabKey(tab);
      const session = lookupSession(tab, byHostAndId, byId);
      const cwd = session?.cwd ?? "";
      const projectBase = session?.projectRoot ?? cwd;
      const projectName = projectBase ? projectLabel(projectBase) : "";
      const title = session ? sessionTitle(session, untitled) : tab.id;
      const hostId = session?.hostId ?? tab.hostId ?? LOCAL_HOST_ID;
      const selected = tab.id === selectedId && (!selectedHostId || (tab.hostId ?? LOCAL_HOST_ID) === selectedHostId);
      return {
        tab,
        key,
        session,
        title,
        projectName,
        cwd,
        hostId,
        selected,
        running: runningIds.has(tab.id),
        awaitingInput: awaitingIds.has(tab.id),
        unread: unreadIds.has(tab.id),
        needsProjectBadge: false,
      };
    });
    return computeDisambiguatedTabs(base);
  }, [awaitingIds, byHostAndId, byId, effectiveSessions.length, runningIds, selectedHostId, selectedId, t, tabs, unreadIds]);

  const { visibleTabs, overflowTabs, showOverview } = useMemo(
    () =>
      computeVisibleSessionTabs(
        resolvedTabs,
        selectedKey,
        stripWidth > 0 ? stripWidth : Infinity,
        { showNewButton: Boolean(onNewSession) },
      ),
    [onNewSession, resolvedTabs, selectedKey, stripWidth],
  );

  // If the user's keyboard focus was inside a visible tab that got folded into
  // overview during a resize, fall back cleanly to the "More N" button.
  useEffect(() => {
    if (!showOverview) return;
    const focusedKey = focusedTabKeyRef.current;
    if (!focusedKey) return;
    if (!visibleTabs.some((item) => item.key === focusedKey)) {
      focusedTabKeyRef.current = null;
      overviewTriggerRef.current?.focus();
    }
  }, [showOverview, visibleTabs]);

  // Reset overview query/selection on close and focus search input on open.
  useEffect(() => {
    if (!overviewOpen) {
      setOverviewQuery("");
      setOverviewActiveIndex(0);
      return;
    }
    const frame = requestAnimationFrame(() => {
      overviewSearchRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [overviewOpen]);

  // Dismiss overview on outside pointerdown (ignoring the trigger button itself).
  useEffect(() => {
    if (!overviewOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (overviewPanelRef.current?.contains(target)) return;
      if (overviewTriggerRef.current?.contains(target)) return;
      setOverviewOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [overviewOpen]);

  const closeTab = useCallback(
    (tab: SessionTab) => {
      let next: SessionInfo | null = null;
      if (tab.id === selectedId) {
        const key = sessionTabKey(tab);
        const idx = resolvedTabs.findIndex((entry) => entry.key === key);
        const neighbour = resolvedTabs[idx - 1] ?? resolvedTabs[idx + 1] ?? null;
        next = neighbour?.session ?? null;
      }
      onClose(tab, next);
    },
    [onClose, resolvedTabs, selectedId],
  );

  const filteredOverview = useMemo(
    () => filterOverviewTabs(resolvedTabs, overviewQuery),
    [overviewQuery, resolvedTabs],
  );

  useEffect(() => {
    setOverviewActiveIndex((prev) => {
      if (filteredOverview.length === 0) return 0;
      return Math.min(prev, filteredOverview.length - 1);
    });
  }, [filteredOverview.length]);

  const handleTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, index: number, item: ResolvedSessionTab) => {
      // Ctrl/Cmd + Shift + ArrowLeft/Right reorders the canonical tab sequence
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        if (!onReorder || tabs.length < 2) return;
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -1 : 1;
        const nextTabs = moveSessionTabByDelta(tabs, item.key, delta);
        const nextPos = nextTabs.findIndex((entry) => sessionTabKey(entry) === item.key);
        if (nextPos >= 0) {
          onReorder(nextTabs);
          setAnnouncement(
            t("sessionTabs.reordered", {
              title: item.title,
              position: nextPos + 1,
              total: nextTabs.length,
            }),
          );
          requestAnimationFrame(() => tabRefs.current.get(item.key)?.focus());
        }
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") {
        if (visibleTabs.length === 0) return;
        event.preventDefault();
        let nextIndex = index;
        if (event.key === "ArrowLeft") nextIndex = (index - 1 + visibleTabs.length) % visibleTabs.length;
        else if (event.key === "ArrowRight") nextIndex = (index + 1) % visibleTabs.length;
        else if (event.key === "Home") nextIndex = 0;
        else nextIndex = visibleTabs.length - 1;
        const targetItem = visibleTabs[nextIndex];
        if (targetItem) {
          focusedTabKeyRef.current = targetItem.key;
          tabRefs.current.get(targetItem.key)?.focus();
        }
        return;
      }

      if (event.key === "Delete") {
        event.preventDefault();
        closeTab(item.tab);
      }
    },
    [closeTab, onReorder, t, tabs, visibleTabs],
  );

  const handleOverviewKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (isImeComposingEvent(event, imeComposingRef.current, lastCompositionEndAtRef.current)) {
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOverviewOpen(false);
        requestAnimationFrame(() => overviewTriggerRef.current?.focus());
        return;
      }

      if (event.key === "ArrowDown") {
        if (filteredOverview.length === 0) return;
        event.preventDefault();
        setOverviewActiveIndex((prev) => (prev + 1) % filteredOverview.length);
        return;
      }

      if (event.key === "ArrowUp") {
        if (filteredOverview.length === 0) return;
        event.preventDefault();
        setOverviewActiveIndex((prev) => (prev - 1 + filteredOverview.length) % filteredOverview.length);
        return;
      }

      if (event.key === "Enter") {
        const chosen = filteredOverview[overviewActiveIndex];
        if (chosen?.session) {
          event.preventDefault();
          onSelect(chosen.session);
          setOverviewOpen(false);
        }
      }
    },
    [filteredOverview, onSelect, overviewActiveIndex],
  );

  const handleDragStart = useCallback(
    (event: DragEvent<HTMLDivElement>, key: string) => {
      if (!onReorder) return;
      setDragKey(key);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", key);
    },
    [onReorder],
  );

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>, key: string) => {
      if (!onReorder || !dragKey || dragKey === key) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const rect = event.currentTarget.getBoundingClientRect();
      const side = event.clientX < rect.left + rect.width / 2 ? "before" : "after";
      setDropIndicator((prev) => (prev?.key === key && prev.side === side ? prev : { key, side }));
    },
    [dragKey, onReorder],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>, targetKey: string) => {
      if (!onReorder || !dragKey) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      const dropAfter = event.clientX >= rect.left + rect.width / 2;
      const fromIndex = tabs.findIndex((tab) => sessionTabKey(tab) === dragKey);
      let toIndex = tabs.findIndex((tab) => sessionTabKey(tab) === targetKey);
      if (fromIndex >= 0 && toIndex >= 0 && fromIndex !== toIndex) {
        if (dropAfter && fromIndex > toIndex) toIndex += 1;
        if (!dropAfter && fromIndex < toIndex) toIndex -= 1;
        onReorder(reorderSessionTabs(tabs, fromIndex, toIndex));
      }
      setDragKey(null);
      setDropIndicator(null);
    },
    [dragKey, onReorder, tabs],
  );

  const handleDragEnd = useCallback(() => {
    setDragKey(null);
    setDropIndicator(null);
  }, []);

  if (tabs.length === 0 || resolvedTabs.length === 0) return null;

  const newButtonLabel = newSessionDisabled || !newSessionTargetLabel
    ? t("sessionTabs.newSessionNoWorkspace")
    : t("sessionTabs.newSessionIn", { project: newSessionTargetLabel });

  return (
    <div
      ref={stripRef}
      className={`session-tabs-strip session-tabs-${variant}`}
      data-session-tabs="true"
    >
      <div
        role="tablist"
        aria-label={t("sessionTabs.tabsLabel")}
        className="session-tabs-list"
      >
        {visibleTabs.map((item, idx) => {
          const tooltipText = item.awaitingInput
            ? t("sessionTabs.awaitingInput")
            : item.running
              ? t("sessionTabs.running")
              : item.projectName && item.cwd
                ? `${item.title} — ${item.projectName} (${item.cwd})`
                : item.title;

          const statusDot = item.awaitingInput ? (
            <span
              aria-hidden="true"
              className="session-tab-dot is-awaiting"
              style={{ flexShrink: 0, width: 7, height: 7, borderRadius: "50%", background: "var(--status-warning)" }}
            />
          ) : item.running ? (
            <span
              aria-hidden="true"
              className="live-status-dot live-pulse session-tab-dot is-running"
              style={{ flexShrink: 0, width: 7, height: 7, borderRadius: "50%", background: "var(--accent)" }}
            />
          ) : item.unread ? (
            <span
              aria-hidden="true"
              className="session-tab-dot is-unread"
              style={{ flexShrink: 0, width: 7, height: 7, borderRadius: "50%", background: "var(--status-success)" }}
            />
          ) : null;

          const dropClass =
            dropIndicator?.key === item.key
              ? dropIndicator.side === "before"
                ? " is-drop-before"
                : " is-drop-after"
              : "";

          return (
            <div
              key={item.key}
              draggable={Boolean(onReorder)}
              onDragStart={(event) => handleDragStart(event, item.key)}
              onDragOver={(event) => handleDragOver(event, item.key)}
              onDrop={(event) => handleDrop(event, item.key)}
              onDragEnd={handleDragEnd}
              className={`session-tab-item${item.selected ? " is-selected" : ""}${dragKey === item.key ? " is-dragging" : ""}${dropClass}`}
            >
              <button
                ref={(el) => {
                  if (el) tabRefs.current.set(item.key, el);
                  else tabRefs.current.delete(item.key);
                }}
                type="button"
                role="tab"
                aria-selected={item.selected}
                tabIndex={item.selected ? 0 : -1}
                disabled={!item.session}
                onFocus={() => { focusedTabKeyRef.current = item.key; }}
                onClick={() => { if (item.session) onSelect(item.session); }}
                onMouseDown={(event: MouseEvent<HTMLButtonElement>) => {
                  if (event.button === 1) event.preventDefault();
                }}
                onAuxClick={(event: MouseEvent<HTMLButtonElement>) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    closeTab(item.tab);
                  }
                }}
                onKeyDown={(event) => handleTabKeyDown(event, idx, item)}
                title={tooltipText}
                className="session-tab-button ui-focus-ring"
              >
                {statusDot}
                <span className="session-tab-title">{item.title}</span>
                {item.needsProjectBadge && item.projectName && (
                  <span className="session-tab-project-badge">{item.projectName}</span>
                )}
              </button>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  closeTab(item.tab);
                }}
                title={t("sessionTabs.closeTab", { title: item.title })}
                aria-label={t("sessionTabs.closeTab", { title: item.title })}
                className="session-tab-close ui-focus-ring"
              >
                <X size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>

      {showOverview && (
        <div className="session-tabs-more-wrap">
          <button
            ref={overviewTriggerRef}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={overviewOpen}
            onClick={() => setOverviewOpen((open) => !open)}
            className="session-tabs-more-btn ui-focus-ring"
            title={t("sessionTabs.overviewLabel", { count: resolvedTabs.length })}
          >
            <span className="session-tabs-more-label">
              {t("sessionTabs.moreCount", { count: overflowTabs.length })}
            </span>
            <ChevronDown size={12} strokeWidth={2} aria-hidden="true" />
          </button>

          {overviewOpen && (
            <div
              ref={overviewPanelRef}
              role="dialog"
              data-top-panel=""
              data-session-tabs-overview=""
              aria-label={t("sessionTabs.overviewLabel", { count: resolvedTabs.length })}
              onKeyDown={handleOverviewKeyDown}
              className="dropdown-surface session-tabs-overview-popover"
            >
              <div className="session-tabs-overview-search-row">
                <Search size={13} strokeWidth={2} aria-hidden="true" className="session-tabs-overview-search-icon" />
                <input
                  ref={overviewSearchRef}
                  type="search"
                  value={overviewQuery}
                  onChange={(event) => {
                    setOverviewQuery(event.target.value);
                    setOverviewActiveIndex(0);
                  }}
                  onCompositionStart={() => { imeComposingRef.current = true; }}
                  onCompositionEnd={() => {
                    imeComposingRef.current = false;
                    lastCompositionEndAtRef.current = Date.now();
                  }}
                  placeholder={t("sessionTabs.searchPlaceholder")}
                  aria-label={t("sessionTabs.searchPlaceholder")}
                  className="session-tabs-overview-search"
                />
              </div>
              <div role="listbox" className="session-tabs-overview-list">
                {filteredOverview.length === 0 ? (
                  <div className="session-tabs-overview-empty">{t("sessionTabs.noMatches")}</div>
                ) : (
                  filteredOverview.map((item, idx) => (
                    <div
                      key={item.key}
                      role="option"
                      aria-selected={item.selected}
                      data-active={idx === overviewActiveIndex ? "true" : undefined}
                      onMouseEnter={() => setOverviewActiveIndex(idx)}
                      className={`session-tabs-overview-row${item.selected ? " is-selected" : ""}${idx === overviewActiveIndex ? " is-highlighted" : ""}`}
                    >
                      <button
                        type="button"
                        disabled={!item.session}
                        onClick={() => {
                          if (item.session) {
                            onSelect(item.session);
                            setOverviewOpen(false);
                          }
                        }}
                        title={item.cwd || item.title}
                        className="session-tabs-overview-pick ui-focus-ring"
                      >
                        <span className="session-tabs-overview-status">
                          {item.awaitingInput ? (
                            <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--status-warning)" }} />
                          ) : item.running ? (
                            <span aria-hidden="true" className="live-status-dot live-pulse" style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--accent)" }} />
                          ) : item.unread ? (
                            <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--status-success)" }} />
                          ) : null}
                        </span>
                        <span className="session-tabs-overview-title">{item.title}</span>
                        {item.projectName && (
                          <span className="session-tabs-overview-project">{item.projectName}</span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          closeTab(item.tab);
                        }}
                        title={t("sessionTabs.closeTab", { title: item.title })}
                        aria-label={t("sessionTabs.closeTab", { title: item.title })}
                        className="session-tab-close ui-focus-ring"
                      >
                        <X size={12} strokeWidth={2} aria-hidden="true" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {onNewSession && (
        <button
          type="button"
          onClick={onNewSession}
          disabled={newSessionDisabled || !newSessionTargetLabel}
          title={newButtonLabel}
          aria-label={newButtonLabel}
          className="shell-toolbar-btn session-tabs-new-btn ui-focus-ring"
        >
          <Plus size={14} strokeWidth={2} aria-hidden="true" />
        </button>
      )}

      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
