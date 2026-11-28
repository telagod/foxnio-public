"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from "react";
import type { SyntaxHighlighterProps } from "react-syntax-highlighter";
import {
  createSyntaxElement as renderSyntaxNode,
  ensureLanguageRegistered,
  HIGHLIGHT_LANGUAGES,
  isLanguageRegistered,
  SyntaxHighlighter,
  vs,
  vscDarkPlus,
} from "@/lib/syntax-highlight";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import { AtSign, Download, FolderTree, Maximize, Minus, Plus, WrapText } from "lucide-react";
import { useTheme } from "@/hooks/useTheme";
import { parseDelimitedTable } from "@/lib/csv-preview";
import {
  COMPANION_TREE_DEFAULT_WIDTH,
  resolveCompanionTreeTier,
} from "@/lib/companion-tree";
import { CompanionFileTree } from "./CompanionFileTree";
import {
  DOCX_PREVIEW_MAX_BYTES,
  getFileExt,
  isAudioPath,
  isDocumentPreviewPath,
  isImagePath,
} from "@/lib/file-types";
import { getFileApiUrl, getFileDirectory, getFileName, getRelativeFilePath } from "@/lib/file-paths";
import { openEventStream } from "@/lib/event-stream";
import { translate, useI18n } from "@/lib/i18n";
import { resolveLocalFileTarget } from "@/lib/file-links";
import { normalizeDisplayMath, useMarkdownPlugins } from "@/lib/markdown";
import { markdownCodeRenderer } from "./MarkdownCode";
import { ThemedSelect, Tooltip } from "./ui/primitives";
import { parseUnifiedPatch } from "@/lib/patch";
import type { GitFileDiffResponse } from "@/lib/git-types";
import type { FileRendererMode, LineRangeTarget } from "@/lib/right-panel-state";
import { parseFrontmatter } from "@/lib/frontmatter";
import { FrontmatterCard } from "./FrontmatterCard";

export interface FileOpenOptions {
  startLine?: number;
  endLine?: number;
}

export interface FileViewerProps {
  filePath: string;
  hostId: string;
  cwd?: string;
  sourceSessionId?: string | null;
  onOpenFile?: (filePath: string, options?: FileOpenOptions) => void;
  onMentionLines?: (relativePath: string, startLine: number, endLine: number) => void;
  gitRefreshKey?: number;
  active?: boolean;
  lineTarget?: LineRangeTarget | null;
  initialRendererMode?: FileRendererMode;
  initialWrapLines?: boolean;
  initialScrollTop?: number;
  onViewerPrefsChange?: (patch: { rendererMode?: FileRendererMode; wrapLines?: boolean; scrollTop?: number }) => void;
  companionTreeOpen?: boolean;
  companionTreeWidth?: number;
  onCompanionTreeOpenChange?: (open: boolean) => void;
  onCompanionTreeWidthChange?: (width: number) => void;
  isMobile?: boolean;
}

interface FileData {
  content: string;
  language: string;
  size: number;
}

type DisplayMode = FileRendererMode;

/** A web or other scheme URL (`https:`, `mailto:`, protocol-relative `//host`), as opposed to a local path. */
const EXTERNAL_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

const RENDERER_MODE_LABEL_KEYS: Record<DisplayMode, string> = {
  source: "fileViewer.modeSource",
  preview: "fileViewer.modePreview",
  "preview-safe": "fileViewer.modeSafePreview",
  "preview-sandbox": "fileViewer.modeSandboxPreview",
  table: "fileViewer.modeTable",
  diff: "fileViewer.modeDiff",
};

const FILE_CODE_STYLE: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: 13,
  lineHeight: 1.6,
};

const FILE_LINE_NUMBER_STYLE: CSSProperties = {
  width: 48,
  minWidth: 48,
  padding: "0 10px",
  textAlign: "right",
  color: "var(--text-dim)",
  background: "var(--bg-panel)",
  borderRight: "1px solid var(--border)",
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  fontStyle: "normal",
  fontVariantNumeric: "tabular-nums",
  lineHeight: "20.8px",
  userSelect: "none",
  flexShrink: 0,
  verticalAlign: "top",
};

interface HighlightedLinesState {
  startLine: number;
  endLine: number;
  phase: "hold" | "fade";
}

type SourceCodeRendererProps = Parameters<NonNullable<SyntaxHighlighterProps["renderer"]>>[0] & {
  wrapLines: boolean;
  highlightedLines?: HighlightedLinesState | null;
};

interface SelectedLineRange {
  startLine: number;
  endLine: number;
}

function closestSourceLine(node: Node): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement;
  return element?.closest<HTMLElement>(".file-source-line[data-line-number]") ?? null;
}

function getSelectedSourceLineRange(root: HTMLElement, selection: Selection | null): SelectedLineRange | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;

  let startElement = closestSourceLine(range.startContainer);
  let endElement = closestSourceLine(range.endContainer);
  if (!startElement || !endElement || !root.contains(startElement) || !root.contains(endElement)) return null;

  let startLine = Number(startElement.dataset.lineNumber);
  let endLine = Number(endElement.dataset.lineNumber);
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) return null;

  if (startLine < endLine) {
    const startContent = startElement.querySelector<HTMLElement>(".file-source-line-content");
    if (startContent?.contains(range.startContainer)) {
      const selectedSuffix = document.createRange();
      selectedSuffix.selectNodeContents(startContent);
      selectedSuffix.setStart(range.startContainer, range.startOffset);
      if (selectedSuffix.toString().length === 0) {
        const nextLine = startElement.nextElementSibling;
        if (nextLine instanceof HTMLElement && nextLine.matches(".file-source-line[data-line-number]")) {
          startElement = nextLine;
          startLine = Number(startElement.dataset.lineNumber);
        }
      }
    }

    const endContent = endElement.querySelector<HTMLElement>(".file-source-line-content");
    if (endContent?.contains(range.endContainer)) {
      const selectedPrefix = document.createRange();
      selectedPrefix.selectNodeContents(endContent);
      selectedPrefix.setEnd(range.endContainer, range.endOffset);
      if (selectedPrefix.toString().length === 0) {
        const previousLine = endElement.previousElementSibling;
        if (previousLine instanceof HTMLElement && previousLine.matches(".file-source-line[data-line-number]")) {
          endElement = previousLine;
          endLine = Number(endElement.dataset.lineNumber);
        }
      }
    }
  }

  if (startLine > endLine) return null;
  return { startLine, endLine };
}

function SourceCodeRenderer({ rows, stylesheet, useInlineStyles, wrapLines, highlightedLines }: SourceCodeRendererProps) {
  return rows.map((row, lineIndex) => {
    const lineNumber = lineIndex + 1;
    const children = row.children ?? [];
    const firstChildClasses = children[0]?.properties?.className;
    const hasLineNumber = Array.isArray(firstChildClasses)
      && firstChildClasses.includes("react-syntax-highlighter-line-number");
    const lineNumberNode = hasLineNumber ? children[0] : null;
    const contentNodes = hasLineNumber ? children.slice(1) : children;
    const isHighlighted =
      highlightedLines !== null &&
      highlightedLines !== undefined &&
      lineNumber >= highlightedLines.startLine &&
      lineNumber <= highlightedLines.endLine;
    const highlightClass = isHighlighted
      ? highlightedLines.phase === "hold"
        ? " is-line-jump-hold"
        : " is-line-jump-fade"
      : "";

    return (
      <span
        className={`file-source-line${highlightClass}`}
        data-line-number={lineNumber}
        data-line-highlighted={isHighlighted ? highlightedLines.phase : undefined}
        key={`source-line-${lineIndex}`}
        style={{ display: "flex", minWidth: "100%" }}
      >
        {lineNumberNode && renderSyntaxNode({
          node: lineNumberNode,
          stylesheet,
          useInlineStyles,
          key: `source-line-number-${lineIndex}`,
        })}
        <span
          className="file-source-line-content"
          style={{
            flex: "1 1 auto",
            minWidth: 0,
            overflowWrap: wrapLines ? "anywhere" : "normal",
            whiteSpace: wrapLines ? "pre-wrap" : "pre",
          }}
        >
          {contentNodes.map((node, tokenIndex) => renderSyntaxNode({
            node,
            stylesheet,
            useInlineStyles,
            key: `source-token-${lineIndex}-${tokenIndex}`,
          }))}
        </span>
      </span>
    );
  });
}

interface FileWatchHandlers {
  onConnected(): void;
  onChange(change: { size?: number }): void;
  onDisconnected(): void;
}

/** Watch one file on the shared live-event stream; returns the teardown. */
function watchFile(filePath: string, hostId: string, sourceSessionId: string | null | undefined, handlers: FileWatchHandlers): () => void {
  const stream = openEventStream({ kind: "file", path: filePath, hostId, sessionId: sourceSessionId ?? null });
  stream.onmessage = (e) => {
    let frame: { type?: string; size?: number };
    try {
      frame = JSON.parse(e.data) as { type?: string; size?: number };
    } catch {
      return;
    }
    if (frame.type === "connected") handlers.onConnected();
    else if (frame.type === "change") handlers.onChange(frame);
    else if (frame.type === "error") handlers.onDisconnected();
  };
  stream.onerror = handlers.onDisconnected;
  return () => stream.close();
}

function DownloadLink({ filePath, hostId, sourceSessionId }: { filePath: string; hostId: string; sourceSessionId?: string | null }) {
  const { t } = useI18n();
  const label = t("fileViewer.downloadFile");
  return (
    <Tooltip content={label}>
      <a
        href={getFileApiUrl(filePath, "download", hostId, sourceSessionId)}
        download={getFileName(filePath)}
        aria-label={label}
        className="file-viewer-icon-button"
        style={{
          borderRadius: "var(--radius-control)",
          transition: `background var(--dur-fast) var(--ease-out-warm), color var(--dur-fast) var(--ease-out-warm)`,
        }}
      >
        <Download size={14} strokeWidth={2.2} aria-hidden="true" />
      </a>
    </Tooltip>
  );
}

type DiffLine = {
  type: "unchanged" | "removed" | "added";
  text: string;
  oldLineNo: number | null;
  newLineNo: number | null;
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function diffLines(patch: string): DiffLine[] {
  const files = parseUnifiedPatch(patch);
  if (!files) return [];

  return files.flatMap((file) => file.rows.flatMap((row): DiffLine[] => {
    if (row.type === "hunk") return [];
    if (row.left.type === "context" && row.right.type === "context") {
      return [{
        type: "unchanged",
        text: row.right.text,
        oldLineNo: row.left.lineNo,
        newLineNo: row.right.lineNo,
      }];
    }

    const lines: DiffLine[] = [];
    if (row.left.type === "removed") {
      lines.push({
        type: "removed",
        text: row.left.text,
        oldLineNo: row.left.lineNo,
        newLineNo: null,
      });
    }
    if (row.right.type === "added") {
      lines.push({
        type: "added",
        text: row.right.text,
        oldLineNo: null,
        newLineNo: row.right.lineNo,
      });
    }
    return lines;
  }));
}

export function DiffView({ patch }: { patch: string }) {
  const { t, tn } = useI18n();
  const diff = diffLines(patch);

  const hasChanges = diff.some((l) => l.type !== "unchanged");
  if (!hasChanges) {
    return (
      <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        {t("fileViewer.noChanges")}
      </div>
    );
  }

  const CONTEXT = 3;
  const changed = new Set(diff.flatMap((l, i) => (l.type !== "unchanged" ? [i] : [])));
  const visible = new Set<number>();
  for (const ci of changed) {
    for (let j = Math.max(0, ci - CONTEXT); j <= Math.min(diff.length - 1, ci + CONTEXT); j++) {
      visible.add(j);
    }
  }

  const segments: Array<{ hidden: true; count: number } | { hidden: false; lines: DiffLine[] }> = [];
  let i = 0;
  while (i < diff.length) {
    if (visible.has(i)) {
      const block: DiffLine[] = [];
      while (i < diff.length && visible.has(i)) {
        block.push(diff[i]);
        i++;
      }
      segments.push({ hidden: false, lines: block });
    } else {
      let count = 0;
      while (i < diff.length && !visible.has(i)) {
        count++;
        i++;
      }
      segments.push({ hidden: true, count });
    }
  }

  return (
    <div
      className="file-diff-view"
      style={{
        width: "max-content",
        minWidth: "100%",
        ...FILE_CODE_STYLE,
      }}
    >
      {segments.map((seg, si) => {
        if (seg.hidden) {
          return (
            <div
              key={si}
              style={{
                padding: "2px 16px",
                color: "var(--text-dim)",
                background: "var(--bg-panel)",
                fontSize: 11,
                borderTop: "1px solid var(--border)",
                borderBottom: "1px solid var(--border)",
              }}
            >
              {tn("fileViewer.unchangedLines", seg.count)}
            </div>
          );
        }
        const lines = seg.lines.map((line, li) => {
          const bg =
            line.type === "added"
              ? "color-mix(in srgb, var(--status-success) 12%, transparent)"
              : line.type === "removed"
              ? "color-mix(in srgb, var(--status-error) 14%, transparent)"
              : "transparent";
          const prefix =
            line.type === "added" ? "+" : line.type === "removed" ? "-" : " ";
          const prefixColor =
            line.type === "added" ? "var(--status-success)" : line.type === "removed" ? "var(--status-error)" : "var(--text-dim)";

          return (
            <div
              key={li}
              className="file-diff-line"
              style={{
                display: "flex",
                minWidth: "100%",
                background: bg,
                borderLeft: line.type === "added"
                  ? "3px solid var(--status-success)"
                  : line.type === "removed"
                  ? "3px solid var(--status-error)"
                  : "3px solid transparent",
              }}
            >
              <span style={FILE_LINE_NUMBER_STYLE}>
                {line.type === "removed" ? line.oldLineNo : line.newLineNo}
              </span>
              <span
                style={{
                  minWidth: 16,
                  padding: "0 6px",
                  color: prefixColor,
                  userSelect: "none",
                  flexShrink: 0,
                  fontWeight: 600,
                }}
              >
                {prefix}
              </span>
              <span
                className="file-diff-line-content"
                style={{
                  flexShrink: 0,
                  padding: "0 8px 0 0",
                  whiteSpace: "pre",
                  color: "var(--text)",
                }}
              >
                {line.text || "\u00a0"}
              </span>
            </div>
          );
        });
        return <div key={si}>{lines}</div>;
      })}
    </div>
  );
}

/** Shared shell measuring container width for the 3-tier companion file tree + Mod+P shortcut. */
function useCompanionTreeShell({
  cwd,
  active,
  companionTreeOpen,
  onCompanionTreeOpenChange,
  onOpenFile,
  isMobile,
}: {
  cwd?: string;
  active: boolean;
  companionTreeOpen?: boolean;
  onCompanionTreeOpenChange?: (open: boolean) => void;
  onOpenFile?: (filePath: string, options?: FileOpenOptions) => void;
  isMobile?: boolean;
}) {
  const [shellEl, setShellEl] = useState<HTMLDivElement | null>(null);
  const treeToggleRef = useRef<HTMLButtonElement>(null);
  const [shellWidth, setShellWidth] = useState(640);
  const [focusSearchNonce, setFocusSearchNonce] = useState(0);
  const prevWidthRef = useRef(640);

  const canUseCompanionTree = Boolean(cwd && onOpenFile && onCompanionTreeOpenChange);
  const tier = resolveCompanionTreeTier(shellWidth, Boolean(isMobile));

  useLayoutEffect(() => {
    if (!shellEl) return;
    const measure = () => {
      const rectWidth = Math.round(shellEl.getBoundingClientRect().width || shellEl.clientWidth || 0);
      if (rectWidth > 0) {
        prevWidthRef.current = rectWidth;
        setShellWidth(rectWidth);
      }
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect?.width ?? 0);
      if (width > 0) {
        prevWidthRef.current = width;
        setShellWidth(width);
      }
    });
    observer.observe(shellEl);
    return () => observer.disconnect();
  }, [shellEl]);

  useEffect(() => {
    if (!active || !canUseCompanionTree) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        event.stopPropagation();
        onCompanionTreeOpenChange?.(true);
        setFocusSearchNonce((n) => n + 1);
      } else if (event.key === "Escape" && companionTreeOpen) {
        event.preventDefault();
        event.stopPropagation();
        onCompanionTreeOpenChange?.(false);
        requestAnimationFrame(() => treeToggleRef.current?.focus());
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, canUseCompanionTree, companionTreeOpen, onCompanionTreeOpenChange]);

  const closeCompanionTree = useCallback(
    (restoreFocus = false) => {
      onCompanionTreeOpenChange?.(false);
      if (restoreFocus) {
        requestAnimationFrame(() => treeToggleRef.current?.focus());
      }
    },
    [onCompanionTreeOpenChange],
  );

  return {
    shellRef: setShellEl,
    treeToggleRef,
    shellWidth,
    tier,
    canUseCompanionTree,
    focusSearchNonce,
    closeCompanionTree,
  };
}

function CompanionTreeToggleButton({
  buttonRef,
  open,
  onToggle,
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const label = t("fileViewer.toggleCompanionTree");
  return (
    <Tooltip content={label}>
      <button
        ref={buttonRef}
        type="button"
        onClick={onToggle}
        aria-pressed={open}
        aria-label={label}
        className="file-viewer-icon-button ui-focus-ring"
        style={{
          background: open ? "var(--bg-selected)" : "transparent",
          color: open ? "var(--text)" : "var(--text-muted)",
          borderRadius: "var(--radius-control)",
          transition: `background var(--dur-fast) var(--ease-out-warm), color var(--dur-fast) var(--ease-out-warm)`,
        }}
      >
        <FolderTree size={14} strokeWidth={2} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

function CompanionBodyRow({
  children,
  canShowTree,
  treeOpen,
  cwd,
  hostId,
  sourceSessionId,
  filePath,
  tier,
  treeWidth,
  panelWidth,
  onWidthChange,
  onSelectFile,
  onCloseTree,
  focusSearchNonce,
  refreshKey,
}: {
  children: ReactNode;
  canShowTree: boolean;
  treeOpen: boolean;
  cwd?: string;
  hostId: string;
  sourceSessionId?: string | null;
  filePath: string;
  tier: "split" | "overlay" | "full";
  treeWidth?: number;
  panelWidth: number;
  onWidthChange?: (width: number) => void;
  onSelectFile?: (filePath: string) => void;
  onCloseTree: (restoreFocus?: boolean) => void;
  focusSearchNonce: number;
  refreshKey?: number;
}) {
  const hideMainForFullTree = canShowTree && treeOpen && tier === "full";
  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", position: "relative", overflow: "hidden" }}>
      <div
        aria-hidden={hideMainForFullTree || undefined}
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: hideMainForFullTree ? "none" : "flex",
          flexDirection: "column",
        }}
      >
        {children}
      </div>
      {canShowTree && treeOpen && cwd && onSelectFile && (
        <CompanionFileTree
          cwd={cwd}
          hostId={hostId}
          sourceSessionId={sourceSessionId}
          activeFilePath={filePath}
          tier={tier}
          width={treeWidth ?? COMPANION_TREE_DEFAULT_WIDTH}
          panelWidth={panelWidth}
          onWidthChange={onWidthChange}
          onSelectFile={(selectedPath) => onSelectFile(selectedPath)}
          onClose={onCloseTree}
          focusSearchNonce={focusSearchNonce}
          refreshKey={refreshKey}
        />
      )}
    </div>
  );
}

function clampZoom(next: number): number {
  return Math.min(4, Math.max(0.25, Math.round(next * 100) / 100));
}

function ImageViewer({
  filePath,
  hostId,
  cwd,
  sourceSessionId,
  onOpenFile,
  active = true,
  companionTreeOpen = false,
  companionTreeWidth,
  onCompanionTreeOpenChange,
  onCompanionTreeWidthChange,
  gitRefreshKey,
  isMobile,
}: FileViewerProps) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoomMode, setZoomMode] = useState<"fit" | "manual">("fit");
  const [zoom, setZoom] = useState(1);
  const [panDragging, setPanDragging] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const dragOriginRef = useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number } | null>(null);

  const treeShell = useCompanionTreeShell({
    cwd,
    active,
    companionTreeOpen,
    onCompanionTreeOpenChange,
    onOpenFile,
    isMobile,
  });

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";
  const retry = useCallback(() => {
    setError(null);
    setBust((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!active) {
      setWatching(false);
      return;
    }
    setBust(0);
    setSize(null);
    setNaturalSize(null);
    setError(null);
    setWatching(false);
    setZoomMode("fit");
    setZoom(1);

    return watchFile(filePath, hostId, sourceSessionId, {
      onConnected: () => setWatching(true),
      onChange: (change) => {
        if (typeof change.size === "number") setSize(change.size);
        setBust((b) => b + 1);
      },
      onDisconnected: () => setWatching(false),
    });
  }, [active, filePath, hostId, sourceSessionId]);

  const stepZoom = useCallback((delta: number) => {
    setZoomMode("manual");
    setZoom((prev) => clampZoom(prev + delta));
  }, []);

  const resetZoom100 = useCallback(() => {
    setZoomMode("manual");
    setZoom(1);
  }, []);

  const setFitZoom = useCallback(() => {
    setZoomMode("fit");
    setZoom(1);
  }, []);

  const handleWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    setZoomMode("manual");
    setZoom((prev) => clampZoom(event.deltaY < 0 ? prev * 1.15 : prev / 1.15));
  }, []);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (zoomMode !== "manual" || event.button !== 0) return;
    if ((event.target as Element)?.closest(".file-viewer-image-controls")) return;
    const vp = viewportRef.current;
    if (!vp) return;
    dragOriginRef.current = {
      x: event.clientX,
      y: event.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
    };
    setPanDragging(true);
  }, [zoomMode]);

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    const vp = viewportRef.current;
    if (!origin || !vp) return;
    vp.scrollLeft = origin.scrollLeft - (event.clientX - origin.x);
    vp.scrollTop = origin.scrollTop - (event.clientY - origin.y);
  }, []);

  const stopPanDrag = useCallback(() => {
    dragOriginRef.current = null;
    setPanDragging(false);
  }, []);

  const src = getFileApiUrl(filePath, "read", hostId, sourceSessionId, bust ? { v: bust } : undefined);
  const formatSizeStr = size != null ? formatSize(size) : null;
  const zoomPercent = Math.round(zoom * 100);

  const imageStyle: CSSProperties =
    zoomMode === "fit"
      ? {
          maxWidth: "100%",
          maxHeight: "100%",
          objectFit: "contain",
          boxShadow: "var(--shadow-pop)",
          userSelect: "none",
        }
      : naturalSize && naturalSize.w > 0 && naturalSize.h > 0
        ? {
            width: Math.round(naturalSize.w * zoom),
            height: Math.round(naturalSize.h * zoom),
            maxWidth: "none",
            maxHeight: "none",
            objectFit: "contain",
            boxShadow: "var(--shadow-pop)",
            userSelect: "none",
          }
        : {
            maxWidth: "none",
            maxHeight: "none",
            transform: `scale(${zoom})`,
            transformOrigin: "center center",
            boxShadow: "var(--shadow-pop)",
            userSelect: "none",
          };

  return (
    <div ref={treeShell.shellRef} className="file-viewer-shell" style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || t("fileViewer.imageType")}</span>
        {naturalSize && <span>{naturalSize.w} × {naturalSize.h}</span>}
        {formatSizeStr && <span>{formatSizeStr}</span>}
        <span
          title={watching ? t("fileViewer.liveSyncActive") : t("fileViewer.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "var(--status-success)" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "var(--status-success)" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px var(--status-success)" : "none",
            }}
          />
          {watching ? t("fileViewer.live") : t("fileViewer.static")}
        </span>
        <DownloadLink hostId={hostId} filePath={filePath} sourceSessionId={sourceSessionId} />
        {treeShell.canUseCompanionTree && (
          <CompanionTreeToggleButton
            buttonRef={treeShell.treeToggleRef}
            open={Boolean(companionTreeOpen)}
            onToggle={() => onCompanionTreeOpenChange?.(!companionTreeOpen)}
          />
        )}
      </div>
      <CompanionBodyRow
        canShowTree={treeShell.canUseCompanionTree}
        treeOpen={Boolean(companionTreeOpen)}
        cwd={cwd}
        hostId={hostId}
        sourceSessionId={sourceSessionId}
        filePath={filePath}
        tier={treeShell.tier}
        treeWidth={companionTreeWidth}
        panelWidth={treeShell.shellWidth}
        onWidthChange={onCompanionTreeWidthChange}
        onSelectFile={onOpenFile ? (nextPath) => onOpenFile(nextPath) : undefined}
        onCloseTree={treeShell.closeCompanionTree}
        focusSearchNonce={treeShell.focusSearchNonce}
        refreshKey={gitRefreshKey}
      >
        <div className="file-viewer-image-stage" style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <div
            ref={viewportRef}
            onWheel={handleWheel}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={stopPanDrag}
            onPointerCancel={stopPanDrag}
            onPointerLeave={stopPanDrag}
            style={{
              flex: 1,
              overflow: "auto",
              background: "var(--bg-panel)",
              display: "flex",
              alignItems: zoomMode === "manual" ? "flex-start" : "center",
              justifyContent: zoomMode === "manual" ? "flex-start" : "center",
              padding: 16,
              cursor: zoomMode === "manual" ? (panDragging ? "grabbing" : "grab") : "default",
              backgroundImage:
                "linear-gradient(45deg, var(--bg) 25%, transparent 25%), linear-gradient(-45deg, var(--bg) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg) 75%), linear-gradient(-45deg, transparent 75%, var(--bg) 75%)",
              backgroundSize: "16px 16px",
              backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
            }}
          >
            {error ? (
              <div role="alert" style={{ margin: "auto", display: "flex", flexDirection: "column", alignItems: "center", gap: 10, color: "var(--status-error)", fontSize: 13, textAlign: "center" }}>
                <div>{error}</div>
                <button type="button" className="load-retry-button" onClick={retry} style={{ minHeight: 32, padding: "5px 10px", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--bg)", color: "var(--text)", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>{t("chatWindow.retry")}</button>
              </div>
            ) : (
              <img
                src={src}
                alt={filePath}
                draggable={false}
                data-zoom-mode={zoomMode}
                data-zoom-level={String(zoom)}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                }}
                onError={() => setError(t("fileViewer.imageLoadFailed"))}
                style={imageStyle}
              />
            )}
          </div>
          {!error && (
            <div
              role="group"
              aria-label={t("fileViewer.imageZoomControls")}
              className="file-viewer-image-controls"
            >
              <button
                type="button"
                onClick={() => stepZoom(-0.25)}
                disabled={zoomMode === "manual" && zoom <= 0.25}
                aria-label={t("fileViewer.zoomOut")}
                title={t("fileViewer.zoomOut")}
                className="file-viewer-image-ctrl-btn ui-focus-ring"
              >
                <Minus size={12} strokeWidth={2.2} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={resetZoom100}
                aria-label={t("fileViewer.zoomReset")}
                title={t("fileViewer.zoomReset")}
                className="file-viewer-image-ctrl-readout ui-focus-ring"
              >
                {zoomMode === "fit" ? t("fileViewer.zoomFit") : `${zoomPercent}%`}
              </button>
              <button
                type="button"
                onClick={() => stepZoom(0.25)}
                disabled={zoomMode === "manual" && zoom >= 4}
                aria-label={t("fileViewer.zoomIn")}
                title={t("fileViewer.zoomIn")}
                className="file-viewer-image-ctrl-btn ui-focus-ring"
              >
                <Plus size={12} strokeWidth={2.2} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={setFitZoom}
                aria-pressed={zoomMode === "fit"}
                aria-label={t("fileViewer.zoomFit")}
                title={t("fileViewer.zoomFit")}
                className="file-viewer-image-ctrl-btn ui-focus-ring"
              >
                <Maximize size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </CompanionBodyRow>
    </div>
  );
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  const totalSeconds = Math.round(seconds);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function AudioViewer({
  filePath,
  hostId,
  cwd,
  sourceSessionId,
  onOpenFile,
  active = true,
  companionTreeOpen = false,
  companionTreeWidth,
  onCompanionTreeOpenChange,
  onCompanionTreeWidthChange,
  gitRefreshKey,
  isMobile,
}: FileViewerProps) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const treeShell = useCompanionTreeShell({
    cwd,
    active,
    companionTreeOpen,
    onCompanionTreeOpenChange,
    onOpenFile,
    isMobile,
  });

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";
  const retry = useCallback(() => {
    setError(null);
    setBust((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!active) {
      setWatching(false);
      return;
    }
    setBust(0);
    setSize(null);
    setDuration(null);
    setError(null);
    setWatching(false);

    return watchFile(filePath, hostId, sourceSessionId, {
      onConnected: () => setWatching(true),
      onChange: (change) => {
        if (typeof change.size === "number") setSize(change.size);
        setDuration(null);
        setError(null);
        setBust((b) => b + 1);
      },
      onDisconnected: () => setWatching(false),
    });
  }, [active, filePath, hostId, sourceSessionId]);

  const src = getFileApiUrl(filePath, "read", hostId, sourceSessionId, bust ? { v: bust } : undefined);

  return (
    <div ref={treeShell.shellRef} className="file-viewer-shell" style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || t("fileViewer.audioType")}</span>
        {duration != null && <span>{formatDuration(duration)}</span>}
        {size != null && <span>{formatSize(size)}</span>}
        <span
          title={watching ? t("fileViewer.liveSyncActive") : t("fileViewer.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "var(--status-success)" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "var(--status-success)" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px var(--status-success)" : "none",
            }}
          />
          {watching ? t("fileViewer.live") : t("fileViewer.static")}
        </span>
        <DownloadLink hostId={hostId} filePath={filePath} sourceSessionId={sourceSessionId} />
        {treeShell.canUseCompanionTree && (
          <CompanionTreeToggleButton
            buttonRef={treeShell.treeToggleRef}
            open={Boolean(companionTreeOpen)}
            onToggle={() => onCompanionTreeOpenChange?.(!companionTreeOpen)}
          />
        )}
      </div>
      <CompanionBodyRow
        canShowTree={treeShell.canUseCompanionTree}
        treeOpen={Boolean(companionTreeOpen)}
        cwd={cwd}
        hostId={hostId}
        sourceSessionId={sourceSessionId}
        filePath={filePath}
        tier={treeShell.tier}
        treeWidth={companionTreeWidth}
        panelWidth={treeShell.shellWidth}
        onWidthChange={onCompanionTreeWidthChange}
        onSelectFile={onOpenFile ? (nextPath) => onOpenFile(nextPath) : undefined}
        onCloseTree={treeShell.closeCompanionTree}
        focusSearchNonce={treeShell.focusSearchNonce}
        refreshKey={gitRefreshKey}
      >
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
            background: "var(--bg-panel)",
          }}
        >
          <div style={{ width: "min(680px, 100%)" }}>
            {error && (
              <div role="alert" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, color: "var(--status-error)", fontSize: 13, marginBottom: 12, textAlign: "center" }}>
                <span>{error}</span>
                <button type="button" className="load-retry-button" onClick={retry} style={{ minHeight: 32, padding: "4px 8px", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: 11, fontWeight: 600 }}>{t("chatWindow.retry")}</button>
              </div>
            )}
            <audio
              key={src}
              controls
              preload="metadata"
              src={src}
              onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
              onError={() => setError(t("fileViewer.audioLoadFailed"))}
              style={{ width: "100%" }}
            />
          </div>
        </div>
      </CompanionBodyRow>
    </div>
  );
}

function DocumentViewer({
  filePath,
  hostId,
  cwd,
  sourceSessionId,
  onOpenFile,
  active = true,
  companionTreeOpen = false,
  companionTreeWidth,
  onCompanionTreeOpenChange,
  onCompanionTreeWidthChange,
  gitRefreshKey,
  isMobile,
}: FileViewerProps) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const treeShell = useCompanionTreeShell({
    cwd,
    active,
    companionTreeOpen,
    onCompanionTreeOpenChange,
    onOpenFile,
    isMobile,
  });

  const ext = getFileExt(filePath);
  const retry = useCallback(() => {
    setError(null);
    setBust((value) => value + 1);
  }, []);
  const isPdf = ext === "pdf";
  const previewUrl = isPdf
    ? getFileApiUrl(filePath, "read", hostId, sourceSessionId, bust ? { v: bust } : undefined)
    : getFileApiUrl(filePath, "preview", hostId, sourceSessionId, bust ? { v: bust } : undefined);

  useEffect(() => {
    if (!active) {
      setWatching(false);
      return;
    }
    setBust(0);
    setSize(null);
    setError(null);
    setWatching(false);

    let cancelled = false;
    fetch(getFileApiUrl(filePath, "meta", hostId, sourceSessionId))
      .then((r) => r.json())
      .then((d: { size?: number; error?: string }) => {
        if (cancelled) return;
        if (d.error) setError(d.error);
        if (typeof d.size === "number") {
          setSize(d.size);
          if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
            setError(translate("fileViewer.docxTooLarge"));
          }
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });

    const stopWatching = watchFile(filePath, hostId, sourceSessionId, {
      onConnected: () => setWatching(true),
      onChange: (change) => {
        if (typeof change.size === "number") {
          setSize(change.size);
          if (!isPdf && change.size > DOCX_PREVIEW_MAX_BYTES) {
            setError(translate("fileViewer.docxTooLarge"));
            return;
          }
        }
        setError(null);
        setBust((b) => b + 1);
      },
      onDisconnected: () => setWatching(false),
    });

    return () => {
      cancelled = true;
      stopWatching();
    };
  }, [active, filePath, hostId, isPdf, sourceSessionId]);

  return (
    <div ref={treeShell.shellRef} className="file-viewer-shell" style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext === "docx" ? t("fileViewer.docxPreview") : t("fileViewer.pdfType")}</span>
        {size != null && <span>{formatSize(size)}</span>}
        <DownloadLink hostId={hostId} filePath={filePath} sourceSessionId={sourceSessionId} />
        <span
          title={watching ? t("fileViewer.liveSyncActive") : t("fileViewer.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "var(--status-success)" : "var(--text-dim)", flexShrink: 0 }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "var(--status-success)" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px var(--status-success)" : "none",
            }}
          />
          {watching ? t("fileViewer.live") : t("fileViewer.static")}
        </span>
        {treeShell.canUseCompanionTree && (
          <CompanionTreeToggleButton
            buttonRef={treeShell.treeToggleRef}
            open={Boolean(companionTreeOpen)}
            onToggle={() => onCompanionTreeOpenChange?.(!companionTreeOpen)}
          />
        )}
      </div>
      <CompanionBodyRow
        canShowTree={treeShell.canUseCompanionTree}
        treeOpen={Boolean(companionTreeOpen)}
        cwd={cwd}
        hostId={hostId}
        sourceSessionId={sourceSessionId}
        filePath={filePath}
        tier={treeShell.tier}
        treeWidth={companionTreeWidth}
        panelWidth={treeShell.shellWidth}
        onWidthChange={onCompanionTreeWidthChange}
        onSelectFile={onOpenFile ? (nextPath) => onOpenFile(nextPath) : undefined}
        onCloseTree={treeShell.closeCompanionTree}
        focusSearchNonce={treeShell.focusSearchNonce}
        refreshKey={gitRefreshKey}
      >
        <div style={{ flex: 1, minHeight: 0, background: "var(--bg-panel)" }}>
          {error ? (
            <div role="alert" style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, padding: 24, color: "var(--status-error)", fontSize: 13, textAlign: "center" }}>
              <div>{error}</div>
              <button type="button" className="load-retry-button" onClick={retry} style={{ minHeight: 32, padding: "5px 10px", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>{t("chatWindow.retry")}</button>
            </div>
          ) : (
            <iframe
              key={previewUrl}
              src={previewUrl}
              sandbox={isPdf ? undefined : "allow-same-origin"}
              title={t("fileViewer.previewTitle", { name: getFileName(filePath) })}
              style={{ width: "100%", height: "100%", border: "none", background: isPdf ? "var(--bg)" : "var(--bg-subtle)" }}
            />
          )}
        </div>
      </CompanionBodyRow>
    </div>
  );
}

export function FileViewer(props: FileViewerProps) {
  if (isImagePath(props.filePath)) {
    return <ImageViewer {...props} />;
  }
  if (isAudioPath(props.filePath)) {
    return <AudioViewer {...props} />;
  }
  if (isDocumentPreviewPath(props.filePath)) {
    return <DocumentViewer {...props} />;
  }
  return <TextFileViewer {...props} />;
}

function TextFileViewer({
  filePath,
  hostId,
  cwd,
  sourceSessionId,
  onOpenFile,
  onMentionLines,
  gitRefreshKey,
  active = true,
  lineTarget,
  initialRendererMode,
  initialWrapLines,
  initialScrollTop = 0,
  onViewerPrefsChange,
  companionTreeOpen = false,
  companionTreeWidth,
  onCompanionTreeOpenChange,
  onCompanionTreeWidthChange,
  isMobile,
}: FileViewerProps) {
  const { t } = useI18n();
  const { isDark } = useTheme();
  const [data, setData] = useState<FileData | null>(null);
  const [gitDiff, setGitDiff] = useState<GitFileDiffResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [highlightReady, setHighlightReady] = useState(true);
  const [displayMode, setDisplayMode] = useState<DisplayMode>(() => initialRendererMode ?? "source");
  const [lastNonDiffMode, setLastNonDiffMode] = useState<DisplayMode>(() =>
    initialRendererMode && initialRendererMode !== "diff" ? initialRendererMode : "source",
  );
  const [wrapLines, setWrapLines] = useState(() => initialWrapLines ?? false);
  const [languageOverride, setLanguageOverride] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const [selectedLineRange, setSelectedLineRange] = useState<SelectedLineRange | null>(null);
  const [highlightedLines, setHighlightedLines] = useState<HighlightedLinesState | null>(null);

  const gitDiffRequestRef = useRef(0);
  const contentRequestRef = useRef(0);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const loadedIdentityRef = useRef<string | null>(null);
  const desiredScrollTopRef = useRef<number>(Math.max(0, initialScrollTop));
  const lastScrollHeightRef = useRef<number>(0);
  const lastHandledLineNonceRef = useRef<number>(0);
  const highlightTimersRef = useRef<{ hold?: ReturnType<typeof setTimeout>; clear?: ReturnType<typeof setTimeout> }>({});
  const prevWidthForHighlightRef = useRef<number | null>(null);
  const initialPrefsRef = useRef({
    rendererMode: initialRendererMode,
    wrapLines: initialWrapLines ?? false,
    scrollTop: Math.max(0, initialScrollTop),
  });
  initialPrefsRef.current = {
    rendererMode: initialRendererMode,
    wrapLines: initialWrapLines ?? false,
    scrollTop: Math.max(0, initialScrollTop),
  };
  const lineTargetRef = useRef(lineTarget);
  lineTargetRef.current = lineTarget;
  const onViewerPrefsChangeRef = useRef(onViewerPrefsChange);
  onViewerPrefsChangeRef.current = onViewerPrefsChange;

  const treeShell = useCompanionTreeShell({
    cwd,
    active,
    companionTreeOpen,
    onCompanionTreeOpenChange,
    onOpenFile,
    isMobile,
  });

  const clearLineHighlight = useCallback(() => {
    if (highlightTimersRef.current.hold) clearTimeout(highlightTimersRef.current.hold);
    if (highlightTimersRef.current.clear) clearTimeout(highlightTimersRef.current.clear);
    highlightTimersRef.current = {};
    setHighlightedLines(null);
  }, []);

  useEffect(() => clearLineHighlight, [clearLineHighlight]);

  // Clear temporary line-jump highlight whenever width resizes.
  useEffect(() => {
    if (prevWidthForHighlightRef.current !== null && prevWidthForHighlightRef.current !== treeShell.shellWidth) {
      clearLineHighlight();
    }
    prevWidthForHighlightRef.current = treeShell.shellWidth;
  }, [clearLineHighlight, treeShell.shellWidth]);

  // Load the PrismLight grammar for this file's language on demand.
  useEffect(() => {
    if (!data) return;
    let cancelled = false;
    setHighlightReady(isLanguageRegistered(data.language));
    const promise = ensureLanguageRegistered(data.language);
    if (promise) {
      promise.then(() => { if (!cancelled) setHighlightReady(true); });
    }
    return () => { cancelled = true; };
  }, [data]);

  const fetchContent = useCallback((targetPath: string) => {
    const requestId = ++contentRequestRef.current;
    return fetch(getFileApiUrl(targetPath, "read", hostId, sourceSessionId))
      .then((r) => r.json())
      .then((d: FileData & { error?: string }) => {
        if (requestId !== contentRequestRef.current) return null;
        if (d.error) {
          setError(d.error);
          return null;
        }
        setError(null);
        setData(d);
        return d;
      })
      .catch((e) => {
        if (requestId !== contentRequestRef.current) return null;
        setError(String(e));
        return null;
      });
  }, [hostId, sourceSessionId]);

  const retryContent = useCallback(() => {
    setLoading(true);
    setError(null);
    void fetchContent(filePath).finally(() => setLoading(false));
  }, [fetchContent, filePath]);

  const fetchGitDiff = useCallback(async (targetPath: string) => {
    const requestId = ++gitDiffRequestRef.current;
    if (!cwd) {
      setGitDiff(null);
      return;
    }

    try {
      const params = new URLSearchParams({ cwd, path: targetPath, hostId });
      if (sourceSessionId) params.set("sessionId", sourceSessionId);
      const response = await fetch(`/api/git/diff?${params.toString()}`);
      const next = (await response.json()) as GitFileDiffResponse & { error?: string };
      if (requestId !== gitDiffRequestRef.current) return;
      setGitDiff(response.ok && next.supported && typeof next.patch === "string" ? next : null);
    } catch {
      if (requestId === gitDiffRequestRef.current) setGitDiff(null);
    }
  }, [cwd, hostId, sourceSessionId]);

  const ext = getFileExt(filePath);
  const delimitedTable = useMemo(() => {
    if (!data || (ext !== "csv" && ext !== "tsv")) return null;
    return parseDelimitedTable(data.content, ext === "tsv" ? "\t" : ",");
  }, [data, ext]);

  const formattedJson = useMemo(() => {
    if (!data || (ext !== "json" && data.language !== "json")) return null;
    try {
      return JSON.stringify(JSON.parse(data.content), null, 2);
    } catch {
      return null;
    }
  }, [data, ext]);

  const nonDiffModes = useMemo<DisplayMode[]>(() => {
    if (!data) return ["source"];
    if (data.language === "markdown") return ["preview", "source"];
    if (data.language === "html") return ["preview-safe", "preview-sandbox", "source"];
    if (delimitedTable) return ["table", "source"];
    if (formattedJson !== null) return ["preview", "source"];
    return ["source"];
  }, [data, delimitedTable, formattedJson]);

  const defaultRendererForData = useCallback(
    (d: FileData | null): DisplayMode => {
      if (!d) return "source";
      if (d.language === "markdown") return "preview";
      if ((ext === "csv" || ext === "tsv") && parseDelimitedTable(d.content, ext === "tsv" ? "\t" : ",")) {
        return "table";
      }
      return "source";
    },
    [ext],
  );

  const identity = `${hostId}|${sourceSessionId ?? ""}|${filePath}`;

  // Fetch on identity change (resetting state) and quietly refresh on re-activation without wiping scroll/renderer prefs.
  useEffect(() => {
    const isNewIdentity = loadedIdentityRef.current !== identity;

    if (!active) {
      setWatching(false);
      if (loadedIdentityRef.current === identity && desiredScrollTopRef.current > 0) {
        onViewerPrefsChangeRef.current?.({ scrollTop: Math.round(desiredScrollTopRef.current) });
      }
      return;
    }

    let cancelled = false;
    if (isNewIdentity) {
      loadedIdentityRef.current = identity;
      setLanguageOverride(null);
      setLoading(true);
      setError(null);
      setData(null);
      setGitDiff(null);
      clearLineHighlight();
      lastHandledLineNonceRef.current = 0;
      const seeded = initialPrefsRef.current;
      desiredScrollTopRef.current = seeded.scrollTop;
      lastScrollHeightRef.current = 0;
      const seededMode = seeded.rendererMode ?? "source";
      setDisplayMode(seededMode);
      setLastNonDiffMode(seededMode === "diff" ? "source" : seededMode);
      setWrapLines(seeded.wrapLines);
      setWatching(false);

      void fetchContent(filePath)
        .then((d) => {
          if (cancelled || !d) return;
          if (!initialPrefsRef.current.rendererMode && !lineTargetRef.current) {
            const fallbackMode = defaultRendererForData(d);
            setDisplayMode(fallbackMode);
            setLastNonDiffMode(fallbackMode);
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      // Same identity reactivated: background refresh preserves scroll/renderer/language override.
      void fetchContent(filePath);
    }

    const stopWatching = watchFile(filePath, hostId, sourceSessionId, {
      onConnected: () => setWatching(true),
      onChange: () => {
        void fetchContent(filePath);
        void fetchGitDiff(filePath);
      },
      onDisconnected: () => setWatching(false),
    });

    return () => {
      cancelled = true;
      contentRequestRef.current += 1;
      gitDiffRequestRef.current += 1;
      stopWatching();
    };
  }, [
    active,
    clearLineHighlight,
    defaultRendererForData,
    fetchContent,
    fetchGitDiff,
    filePath,
    hostId,
    identity,
    sourceSessionId,
  ]);

  useEffect(() => {
    if (!active) return;
    void fetchGitDiff(filePath);
  }, [active, fetchGitDiff, filePath, gitRefreshKey]);

  const hasGitDiff = gitDiff?.supported === true && typeof gitDiff.patch === "string";

  useEffect(() => {
    if (!hasGitDiff && displayMode === "diff") {
      setDisplayMode(lastNonDiffMode);
    }
  }, [displayMode, hasGitDiff, lastNonDiffMode]);

  // Restore pixel scroll offset after activation or content reload unless a fresh lineTarget is pending.
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!active || !data || !el) return;
    if (lineTarget && lineTarget.nonce !== lastHandledLineNonceRef.current) return;
    const target = desiredScrollTopRef.current;
    if (target > 0) {
      el.scrollTop = target;
    }
    lastScrollHeightRef.current = el.scrollHeight;
  }, [active, data, displayMode, lineTarget, wrapLines]);

  // One-shot line-range jump + 0.6s hold -> 1.4s smooth fade highlight.
  useEffect(() => {
    if (!active || !data || !lineTarget || lineTarget.nonce === lastHandledLineNonceRef.current) return;

    if (displayMode !== "source") {
      setDisplayMode("source");
      setLastNonDiffMode("source");
      return;
    }

    lastHandledLineNonceRef.current = lineTarget.nonce;

    const frame = requestAnimationFrame(() => {
      const container = contentRef.current;
      const startEl = container?.querySelector<HTMLElement>(
        `.file-source-line[data-line-number="${lineTarget.startLine}"]`,
      );
      if (startEl) {
        if (typeof startEl.scrollIntoView === "function") {
          startEl.scrollIntoView({ block: "center" });
        } else if (container) {
          const estimatedTop = Math.max(0, (lineTarget.startLine - 4) * 21);
          container.scrollTop = estimatedTop;
        }
        if (container) {
          desiredScrollTopRef.current = container.scrollTop;
          onViewerPrefsChangeRef.current?.({ scrollTop: Math.round(container.scrollTop) });
        }
      }

      clearLineHighlight();
      setHighlightedLines({
        startLine: lineTarget.startLine,
        endLine: lineTarget.endLine ?? lineTarget.startLine,
        phase: "hold",
      });

      const holdTimer = setTimeout(() => {
        setHighlightedLines((current) => (current ? { ...current, phase: "fade" } : null));
        const clearTimer = setTimeout(() => {
          setHighlightedLines(null);
          highlightTimersRef.current = {};
        }, 1400);
        highlightTimersRef.current.clear = clearTimer;
      }, 600);
      highlightTimersRef.current.hold = holdTimer;
    });

    return () => cancelAnimationFrame(frame);
  }, [active, clearLineHighlight, data, displayMode, lineTarget]);

  const parsedFrontmatter = useMemo(
    () => (data?.language === "markdown" ? parseFrontmatter(data.content) : null),
    [data],
  );
  const frontmatter = parsedFrontmatter?.data ?? null;
  const markdownPreview = useMemo(
    () => (data?.language === "markdown" ? normalizeDisplayMath(parsedFrontmatter?.rest ?? data.content) : ""),
    [data, parsedFrontmatter],
  );
  const markdownPlugins = useMarkdownPlugins(markdownPreview);

  useEffect(() => {
    const updateSelectedLineRange = () => {
      const root = contentRef.current;
      setSelectedLineRange(
        onMentionLines && displayMode === "source" && root
          ? getSelectedSourceLineRange(root, window.getSelection())
          : null,
      );
    };

    updateSelectedLineRange();
    if (!onMentionLines || displayMode !== "source") return;

    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        updateSelectedLineRange();
      });
    };
    document.addEventListener("selectionchange", schedule);
    return () => {
      document.removeEventListener("selectionchange", schedule);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [data?.content, displayMode, onMentionLines]);

  const mentionLineRange = useCallback((lineRange: SelectedLineRange | null) => {
    if (!onMentionLines || !lineRange) return;
    onMentionLines(
      getRelativeFilePath(filePath, cwd),
      lineRange.startLine,
      lineRange.endLine,
    );
  }, [cwd, filePath, onMentionLines]);

  const handleMentionSelectedLines = useCallback(() => {
    mentionLineRange(selectedLineRange);
  }, [mentionLineRange, selectedLineRange]);

  useEffect(() => {
    if (!onMentionLines || displayMode !== "source") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.key.toLowerCase() !== "i" || (!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey) return;

      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return;

      const root = contentRef.current;
      const lineRange = root ? getSelectedSourceLineRange(root, window.getSelection()) : null;
      if (!lineRange) return;

      event.preventDefault();
      mentionLineRange(lineRange);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [displayMode, mentionLineRange, onMentionLines]);

  const selectRendererMode = useCallback(
    (nextMode: DisplayMode) => {
      setDisplayMode(nextMode);
      if (nextMode !== "diff") {
        setLastNonDiffMode(nextMode);
      }
      onViewerPrefsChange?.({ rendererMode: nextMode });
    },
    [onViewerPrefsChange],
  );

  const toggleWrapLines = useCallback(() => {
    clearLineHighlight();
    setWrapLines((prev) => {
      const next = !prev;
      onViewerPrefsChange?.({ wrapLines: next });
      return next;
    });
  }, [clearLineHighlight, onViewerPrefsChange]);

  const handleContentScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const prevHeight = lastScrollHeightRef.current;
    const currentHeight = el.scrollHeight;
    lastScrollHeightRef.current = currentHeight;

    // Protect deep scroll memory if a hot-reload temporarily shortened content and clamped scrollTop.
    const clampedAtTemporaryBottom =
      prevHeight > currentHeight &&
      currentHeight > 0 &&
      el.scrollTop + el.clientHeight >= currentHeight - 2 &&
      desiredScrollTopRef.current > el.scrollTop;

    if (clampedAtTemporaryBottom) return;
    desiredScrollTopRef.current = el.scrollTop;
    onViewerPrefsChange?.({ scrollTop: Math.round(el.scrollTop) });
  }, [onViewerPrefsChange]);

  if (loading) {
    return (
      <div role="status" aria-busy="true" aria-label={t("fileViewer.loading")} style={{ height: "100%", display: "flex", flexDirection: "column", gap: 12, padding: 24, boxSizing: "border-box", overflow: "hidden" }}>
        <div aria-hidden="true" className="skeleton" style={{ width: "44%", height: 14 }} />
        <div aria-hidden="true" className="skeleton" style={{ width: "92%", height: 12 }} />
        <div aria-hidden="true" className="skeleton" style={{ width: "84%", height: 12 }} />
        <div aria-hidden="true" className="skeleton" style={{ width: "88%", height: 12 }} />
        <div aria-hidden="true" className="skeleton" style={{ width: "76%", height: 12 }} />
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, padding: 24, color: "var(--status-error)", fontSize: 13, textAlign: "center" }}>
        <div>{error}</div>
        <button
          type="button"
          onClick={retryContent}
          style={{ minHeight: 36, padding: "6px 12px", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: 12, fontWeight: 600 }}
        >
          {t("chatWindow.retry")}
        </button>
      </div>
    );
  }

  if (!data) return null;

  const isHtml = data.language === "html";
  const isMarkdown = data.language === "markdown";
  const markdownDirectory = getFileDirectory(filePath);
  const lines = data.content.split("\n");
  const metadata = t("fileViewer.metadata", { language: data.language, lines: lines.length, size: formatSize(data.size) });
  const fullRelativePath = getRelativeFilePath(filePath, cwd);
  const pathSepIndex = fullRelativePath.lastIndexOf("/");
  const breadcrumbDir = pathSepIndex >= 0 ? fullRelativePath.slice(0, pathSepIndex + 1) : "";
  const breadcrumbFile = pathSepIndex >= 0 ? fullRelativePath.slice(pathSepIndex + 1) : fullRelativePath;

  const rendererLabelForMode = (mode: DisplayMode): string => {
    if (mode === "preview" && formattedJson !== null) return t("fileViewer.modeFormatted");
    return t(RENDERER_MODE_LABEL_KEYS[mode]);
  };

  return (
    <div ref={treeShell.shellRef} className="file-viewer-shell" style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        className="file-viewer-toolbar"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "5px 12px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span className="file-viewer-path" style={{ fontFamily: "var(--font-mono)" }} title={fullRelativePath}>
          {breadcrumbDir && (
            <span style={{ color: "var(--text-muted)" }}>{breadcrumbDir}</span>
          )}
          <span className="display-serif" style={{ color: "var(--text)", fontWeight: 600, letterSpacing: "0.005em" }}>{breadcrumbFile}</span>
        </span>

        <span className="file-viewer-meta" title={metadata}>{metadata}</span>
        <span
          title={watching ? t("fileViewer.liveSyncActive") : t("fileViewer.notWatching")}
          aria-label={watching ? t("fileViewer.liveSyncActive") : t("fileViewer.notWatching")}
          className="file-viewer-live-indicator"
          style={{
            background: watching ? "var(--status-success)" : "var(--border)",
            boxShadow: watching ? "0 0 4px var(--status-success)" : "none",
          }}
        />

        <div className="file-viewer-controls">
          {nonDiffModes.length > 1 && (
            <Tooltip content={t("fileViewer.viewMode")}>
              <ThemedSelect
                value={displayMode === "diff" ? lastNonDiffMode : (nonDiffModes.includes(displayMode) ? displayMode : nonDiffModes[0])}
                onChange={(nextValue) => selectRendererMode(nextValue as DisplayMode)}
                aria-label={t("fileViewer.viewMode")}
                className="file-viewer-language-select file-viewer-renderer-select"
                options={nonDiffModes.map((mode) => ({
                  value: mode,
                  label: rendererLabelForMode(mode),
                }))}
              />
            </Tooltip>
          )}

          {hasGitDiff && (
            <button
              type="button"
              onClick={() => selectRendererMode(displayMode === "diff" ? lastNonDiffMode : "diff")}
              aria-label={t("fileViewer.compareWithHead")}
              title={t("fileViewer.compareWithHead")}
              aria-pressed={displayMode === "diff"}
              className="file-viewer-mode-button"
              style={{
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-control)",
                background: displayMode === "diff" ? "var(--bg-selected)" : "transparent",
                color: displayMode === "diff" ? "var(--text)" : "var(--text-muted)",
                transition: `background var(--dur-fast) var(--ease-out-warm), color var(--dur-fast) var(--ease-out-warm)`,
              }}
            >
              {t("fileViewer.modeDiff")}
            </button>
          )}

          <div className="file-viewer-actions">
            {displayMode === "source" && (
              <>
                <Tooltip content={t("fileViewer.highlightLanguage")}>
                  <ThemedSelect
                    value={languageOverride ?? ""}
                    onChange={(nextValue) => setLanguageOverride(nextValue || null)}
                    aria-label={t("fileViewer.highlightLanguage")}
                    className="file-viewer-language-select"
                    options={[
                      { value: "", label: t("fileViewer.languageAuto", { language: data.language }) },
                      { value: "plaintext", label: t("fileViewer.plainText") },
                      ...HIGHLIGHT_LANGUAGES.map((language) => ({ value: language, label: language })),
                    ]}
                  />
                </Tooltip>
                <Tooltip content={t("fileViewer.mentionSelectedLines")}>
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={handleMentionSelectedLines}
                    aria-label={t("fileViewer.mentionSelectedLines")}
                    disabled={!selectedLineRange}
                    className="file-viewer-icon-button"
                    style={{
                      borderRadius: "var(--radius-control)",
                      transition: `background var(--dur-fast) var(--ease-out-warm), color var(--dur-fast) var(--ease-out-warm)`,
                    }}
                  >
                    <AtSign size={14} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                </Tooltip>
                <Tooltip content={wrapLines ? t("fileViewer.disableWordWrap") : t("fileViewer.enableWordWrap")}>
                  <button
                    type="button"
                    onClick={toggleWrapLines}
                    aria-label={wrapLines ? t("fileViewer.disableWordWrap") : t("fileViewer.enableWordWrap")}
                    aria-pressed={wrapLines}
                    className="file-viewer-icon-button"
                    style={{
                      background: wrapLines ? "var(--bg-selected)" : "transparent",
                      color: wrapLines ? "var(--text)" : "var(--text-muted)",
                      borderRadius: "var(--radius-control)",
                      transition: `background var(--dur-fast) var(--ease-out-warm), color var(--dur-fast) var(--ease-out-warm)`,
                    }}
                  >
                    <WrapText size={14} strokeWidth={2} aria-hidden="true" />
                  </button>
                </Tooltip>
              </>
            )}
          </div>

          <DownloadLink hostId={hostId} filePath={filePath} sourceSessionId={sourceSessionId} />
          {treeShell.canUseCompanionTree && (
            <CompanionTreeToggleButton
              buttonRef={treeShell.treeToggleRef}
              open={Boolean(companionTreeOpen)}
              onToggle={() => onCompanionTreeOpenChange?.(!companionTreeOpen)}
            />
          )}
        </div>
      </div>

      {/* Content area + companion 3-tier tree */}
      <CompanionBodyRow
        canShowTree={treeShell.canUseCompanionTree}
        treeOpen={Boolean(companionTreeOpen)}
        cwd={cwd}
        hostId={hostId}
        sourceSessionId={sourceSessionId}
        filePath={filePath}
        tier={treeShell.tier}
        treeWidth={companionTreeWidth}
        panelWidth={treeShell.shellWidth}
        onWidthChange={onCompanionTreeWidthChange}
        onSelectFile={onOpenFile ? (nextPath) => onOpenFile(nextPath) : undefined}
        onCloseTree={treeShell.closeCompanionTree}
        focusSearchNonce={treeShell.focusSearchNonce}
        refreshKey={gitRefreshKey}
      >
        <div
          ref={contentRef}
          data-selection-scope="document"
          tabIndex={-1}
          onScroll={handleContentScroll}
          className="file-viewer-content"
          style={{ flex: 1, minHeight: 0, overflow: "auto", background: "var(--bg)" }}
        >
          {displayMode === "diff" && hasGitDiff ? (
            <DiffView patch={gitDiff.patch!} />
          ) : isHtml && (displayMode === "preview-safe" || displayMode === "preview") ? (
            <iframe
              srcDoc={data.content}
              sandbox=""
              style={{ width: "100%", height: "100%", border: "none", background: "var(--bg)" }}
              title={t("fileViewer.htmlSafePreview")}
            />
          ) : isHtml && displayMode === "preview-sandbox" ? (
            <iframe
              srcDoc={data.content}
              sandbox="allow-scripts"
              style={{ width: "100%", height: "100%", border: "none", background: "var(--bg)" }}
              title={t("fileViewer.htmlSandboxPreview")}
            />
          ) : displayMode === "table" && delimitedTable ? (
            <div className="file-viewer-table-wrap">
              {delimitedTable.truncated && (
                <div className="file-viewer-table-note">
                  {t("fileViewer.csvTruncated", {
                    shown: delimitedTable.rows.length,
                    total: delimitedTable.totalRows,
                  })}
                </div>
              )}
              <table className="file-viewer-csv-table">
                <thead>
                  <tr>
                    {delimitedTable.headers.map((header, idx) => (
                      <th key={idx}>{header || `#${idx + 1}`}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {delimitedTable.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : isMarkdown && displayMode === "preview" ? (
            <div
              className="markdown-body markdown-file-preview"
              style={{ padding: "24px 32px" }}
            >
              {frontmatter && <FrontmatterCard data={frontmatter} />}
              <ReactMarkdown
                remarkPlugins={markdownPlugins.remarkPlugins}
                rehypePlugins={markdownPlugins.rehypePlugins}
                urlTransform={(url) => defaultUrlTransform(url) || undefined}
                components={{
                  code: markdownCodeRenderer({ defaultPreview: true }),
                  pre({ children }) {
                    return <>{children}</>;
                  },
                  a({ href, children, ...props }) {
                    delete props.node;
                    const target = onOpenFile
                      ? resolveLocalFileTarget(href, markdownDirectory, cwd ?? markdownDirectory)
                      : null;
                    if (!target || !onOpenFile) {
                      if (href?.startsWith("#")) return <a href={href} {...props}>{children}</a>;
                      if (href && EXTERNAL_URL_RE.test(href)) {
                        return <a href={href} {...props} target="_blank" rel="noopener noreferrer">{children}</a>;
                      }
                      return <span title={href}>{children}</span>;
                    }

                    const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
                      if (event.defaultPrevented || event.button !== 0) return;
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      onOpenFile(target.filePath, target.startLine ? { startLine: target.startLine, endLine: target.endLine } : undefined);
                    };

                    return <a href={href} {...props} onClick={handleClick}>{children}</a>;
                  },
                  img({ src, alt, ...props }) {
                    delete props.node;
                    const imageTarget = typeof src === "string"
                      ? resolveLocalFileTarget(src, markdownDirectory, cwd ?? markdownDirectory)
                      : null;
                    const imagePath = imageTarget?.filePath ?? null;
                    if (!imagePath && !(typeof src === "string" && EXTERNAL_URL_RE.test(src))) {
                      return alt ? <span title={typeof src === "string" ? src : undefined}>{alt}</span> : null;
                    }
                    const imageSrc = imagePath
                      ? getFileApiUrl(imagePath, "read", hostId, sourceSessionId)
                      : src;
                    return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
                  },
                }}
              >
                {markdownPreview}
              </ReactMarkdown>
            </div>
          ) : highlightReady ? (
            <SyntaxHighlighter
              className={wrapLines ? "file-source-view is-wrapped" : "file-source-view"}
              language={
                languageOverride ??
                (displayMode === "preview" && formattedJson !== null
                  ? "json"
                  : data.language === "text"
                    ? "plaintext"
                    : data.language)
              }
              style={isDark ? vscDarkPlus : vs}
              showLineNumbers
              lineNumberStyle={{
                ...FILE_LINE_NUMBER_STYLE,
              }}
              customStyle={{
                margin: 0,
                padding: 0,
                border: 0,
                backgroundColor: "var(--bg)",
                ...FILE_CODE_STYLE,
                width: wrapLines ? "100%" : "max-content",
                minWidth: "100%",
                minHeight: "100%",
                overflow: "visible",
              }}
              codeTagProps={{
                style: {
                  fontFamily: "var(--font-mono)",
                  overflowWrap: wrapLines ? "anywhere" : "normal",
                },
              }}
              renderer={(rendererProps) => (
                <SourceCodeRenderer
                  {...rendererProps}
                  wrapLines={wrapLines}
                  highlightedLines={highlightedLines}
                />
              )}
              wrapLongLines={wrapLines}
            >
              {displayMode === "preview" && formattedJson !== null ? formattedJson : data.content}
            </SyntaxHighlighter>
          ) : (
            <pre
              style={{
                margin: 0,
                padding: "11px 13px",
                fontSize: 12.5,
                lineHeight: 1.62,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                color: "var(--text)",
                fontFamily: "var(--font-mono)",
                minWidth: "100%",
                minHeight: "100%",
                boxSizing: "border-box",
              }}
            >
              {displayMode === "preview" && formattedJson !== null ? formattedJson : data.content}
            </pre>
          )}
        </div>
      </CompanionBodyRow>
    </div>
  );
}
