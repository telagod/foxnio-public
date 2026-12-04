"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { copyText as writeClipboardText } from "@/lib/clipboard";
import type { ResolvedSessionStatus } from "@/lib/sidebar-model";

const DEFAULT_OPEN_DELAY_MS = 800;
const POINTER_GRACE_MS = 150;
const WARM_SWITCH_WINDOW_MS = 300;

// Shared sibling-switch warmth tracker: moving across adjacent rows opens immediately
// while a card is already open or within 300ms of closing a sibling card.
let openHoverCardCount = 0;
let lastHoverCardClosedAt = 0;

function readUiScale(): number {
  if (typeof window === "undefined") return 1;
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--ui-scale");
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

const MATRIX_CELLS: readonly (readonly [number, number])[] = [
  [0, 0], [4, 0], [8, 0], [8, 4], [8, 8], [4, 8], [0, 8], [0, 4],
];

export function StateDot({
  state,
  size = 10,
  title,
  doneCheckLabel,
}: {
  state: Exclude<ResolvedSessionStatus, null>;
  size?: number;
  title?: string;
  doneCheckLabel?: string;
}) {
  if (state === "ongoing") {
    return (
      <span
        className="state-dot-ongoing"
        title={title}
        aria-label={title}
        style={{ width: size, height: size, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}
      >
        <svg
          width={size}
          height={size}
          viewBox="0 0 10 10"
          shapeRendering="crispEdges"
          aria-hidden="true"
        >
          {MATRIX_CELLS.map(([x, y], index) => (
            <rect
              key={`${x}-${y}`}
              className="state-dot-cell"
              x={x}
              y={y}
              width="2"
              height="2"
              style={{ animationDelay: `${(index - MATRIX_CELLS.length) * 125}ms` }}
            />
          ))}
        </svg>
      </span>
    );
  }

  if (state === "done" && doneCheckLabel) {
    return (
      <span
        role="img"
        aria-label={doneCheckLabel}
        title={title ?? doneCheckLabel}
        className="state-dot-done-badge"
        style={{
          width: Math.max(14, size),
          height: Math.max(14, size),
          borderRadius: "50%",
          background: "color-mix(in srgb, var(--status-success) 16%, transparent)",
          color: "var(--status-success)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <Check size={Math.max(9, size - 2)} strokeWidth={2.7} aria-hidden="true" />
      </span>
    );
  }

  return (
    <span
      className={`state-dot-halo state-dot-${state}`}
      title={title}
      aria-label={title}
      style={{ width: size, height: size }}
    >
      <span className="state-dot-core" />
    </span>
  );
}

export function SessionHoverCard({
  anchor,
  content,
  placement = "right",
  openDelayMs = DEFAULT_OPEN_DELAY_MS,
  disabled = false,
  copyText,
  copyLabel = "Copy",
  copiedLabel = "Copied",
}: {
  anchor: ReactNode;
  content: ReactNode;
  placement?: "right" | "bottom";
  openDelayMs?: number;
  disabled?: boolean;
  copyText?: string;
  copyLabel?: string;
  copiedLabel?: string;
}) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyHeightRef = useRef<number | null>(null);
  const countedOpenRef = useRef(false);
  const copyingRef = useRef(false);
  const mountedRef = useRef(true);

  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [copied, setCopied] = useState(false);

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const clearCopied = useCallback(() => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    copyHeightRef.current = null;
    setCopied(false);
  }, []);

  const closeNow = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    clearCopied();
    if (countedOpenRef.current) {
      countedOpenRef.current = false;
      openHoverCardCount = Math.max(0, openHoverCardCount - 1);
      lastHoverCardClosedAt = Date.now();
    }
    setOpen(false);
  }, [clearOpenTimer, clearCloseTimer, clearCopied]);

  const armClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      closeNow();
    }, POINTER_GRACE_MS);
  }, [clearCloseTimer, closeNow]);

  useEffect(() => {
    if (disabled) closeNow();
  }, [disabled, closeNow]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearOpenTimer();
      clearCloseTimer();
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      if (countedOpenRef.current) {
        countedOpenRef.current = false;
        openHoverCardCount = Math.max(0, openHoverCardCount - 1);
        lastHoverCardClosedAt = Date.now();
      }
    };
  }, [clearOpenTimer, clearCloseTimer]);

  const markOpened = useCallback(() => {
    if (!mountedRef.current) return;
    if (!countedOpenRef.current) {
      countedOpenRef.current = true;
      openHoverCardCount += 1;
    }
    setOpen(true);
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const wrapper = rootRef.current;
      if (!wrapper) return;
      const scale = readUiScale();
      const r = wrapper.getBoundingClientRect();
      const cardHeight = cardRef.current?.offsetHeight ?? 0;
      const cardWidth = cardRef.current?.offsetWidth ?? 244;
      const vw = window.innerWidth / scale;
      const vh = window.innerHeight / scale;
      if (placement === "bottom") {
        let left = r.left / scale;
        if (left + cardWidth > vw - 8) {
          left = Math.max(8, vw - cardWidth - 8);
        }
        let top = r.bottom / scale + 8;
        if (top + cardHeight > vh - 8) {
          top = Math.max(8, r.top / scale - cardHeight - 8);
        }
        setPos({ left, top });
        return;
      }
      let left = r.right / scale + 8;
      if (left + cardWidth > vw - 8) {
        left = Math.max(8, r.left / scale - cardWidth - 8);
      }
      let top = r.top / scale;
      if (top + cardHeight > vh - 8) {
        top = Math.max(8, vh - cardHeight - 8);
      }
      setPos({ left, top });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, placement]);

  useLayoutEffect(() => {
    if (!open || pos === null || !cardRef.current) return;
    const scale = readUiScale();
    const vw = window.innerWidth / scale;
    const vh = window.innerHeight / scale;
    const w = cardRef.current.offsetWidth;
    const h = cardRef.current.offsetHeight;
    const nextLeft = pos.left + w > vw - 8 ? Math.max(8, vw - w - 8) : pos.left;
    const nextTop = pos.top + h > vh - 8 ? Math.max(8, vh - h - 8) : pos.top;
    if (nextLeft !== pos.left || nextTop !== pos.top) {
      setPos((prev) => (prev ? { ...prev, left: nextLeft, top: nextTop } : prev));
    }
  }, [open, pos]);

  const handleCopy = async (text: string) => {
    if (copied || copyingRef.current) return;
    copyingRef.current = true;
    try {
      await writeClipboardText(text);
      if (!mountedRef.current) return;
      const h = cardRef.current?.offsetHeight ?? 0;
      copyHeightRef.current = h > 0 ? h : null;
      setCopied(true);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        copyHeightRef.current = null;
        if (mountedRef.current) setCopied(false);
      }, 1000);
    } catch {
      // ignore clipboard denial
    } finally {
      copyingRef.current = false;
    }
  };

  const copyable = typeof copyText === "string" && copyText.length > 0;
  const portalCard = open && pos !== null && typeof document !== "undefined" ? (
    <div
      ref={cardRef}
      className={`sidebar-hovercard${copyable ? " copyable" : ""}${copied ? " copied" : ""}`}
      style={{
        left: pos.left,
        top: pos.top,
        minHeight: copied && copyHeightRef.current ? copyHeightRef.current : undefined,
      }}
      role={copyable ? "button" : undefined}
      tabIndex={copyable ? 0 : undefined}
      aria-label={copyable ? `${copyLabel}: ${copyText}` : undefined}
      onPointerEnter={clearCloseTimer}
      onPointerLeave={armClose}
      onClick={copyable ? (event) => {
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) {
          for (let i = 0; i < selection.rangeCount; i += 1) {
            if (selection.getRangeAt(i).intersectsNode(event.currentTarget)) return;
          }
        }
        void handleCopy(copyText);
      } : undefined}
      onKeyDown={copyable ? (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        void handleCopy(copyText);
      } : undefined}
    >
      {copied ? <span className="sidebar-hovercard-copied" aria-hidden="true">{copiedLabel}</span> : content}
    </div>
  ) : null;

  return (
    <span
      ref={rootRef}
      style={{ position: "relative", display: "block" }}
      onPointerEnter={(event) => {
        if (disabled || event.pointerType === "touch") return;
        clearCloseTimer();
        if (open) return;
        clearOpenTimer();
        const isWarm = openHoverCardCount > 0 || (Date.now() - lastHoverCardClosedAt) < WARM_SWITCH_WINDOW_MS;
        const delay = isWarm ? 0 : openDelayMs;
        if (delay <= 0) markOpened();
        else openTimerRef.current = setTimeout(markOpened, delay);
      }}
      onPointerLeave={() => {
        clearOpenTimer();
        if (open) armClose();
      }}
      onPointerDownCapture={(event) => {
        if (cardRef.current?.contains(event.target as Node)) return;
        closeNow();
      }}
    >
      {anchor}
      {open && copyable && (
        <span className="sr-only" role="status">
          {copied ? copiedLabel : ""}
        </span>
      )}
      {portalCard && createPortal(portalCard, document.body)}
    </span>
  );
}

export function WorkspaceHoverContent({
  title,
  path,
  hostLabel,
}: {
  title: string;
  path: string;
  hostLabel?: string;
}) {
  return (
    <div className="sidebar-hovercard-body">
      <div className="sidebar-hovercard-title">{title}</div>
      <div className="sidebar-hovercard-path">{path}</div>
      {hostLabel && <div className="sidebar-hovercard-meta">{hostLabel}</div>}
    </div>
  );
}

export interface HoverCardStatusItem {
  state: Exclude<ResolvedSessionStatus, null>;
  label: string;
}

export function SessionHoverContent({
  title,
  path,
  relativeTime,
  statuses,
}: {
  title: string;
  path?: string;
  relativeTime?: string;
  statuses: readonly HoverCardStatusItem[];
}) {
  return (
    <div className="sidebar-hovercard-body">
      <div className="sidebar-hovercard-title">{title}</div>
      {path && <div className="sidebar-hovercard-path">{path}</div>}
      {relativeTime && <div className="sidebar-hovercard-meta">{relativeTime}</div>}
      {statuses.map((item) => (
        <div key={`${item.state}:${item.label}`} className="sidebar-hovercard-status">
          <StateDot state={item.state} size={10} />
          <span>{item.label}</span>
        </div>
      ))}
    </div>
  );
}
