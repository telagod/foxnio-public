"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Columns2, ExternalLink, FileDiff, Rows3 } from "lucide-react";
import { useTheme } from "@/hooks/useTheme";
import { useI18n } from "@/lib/i18n";
import { getRelativeFilePath } from "@/lib/file-paths";
import { getFileLanguage } from "@/lib/file-types";
import { parseUnifiedPatch, type SplitDiffFile } from "@/lib/patch";
import type { DiffFileChangeStatus } from "@/lib/right-panel-state";
import { HIGHLIGHT_LANGUAGES, SyntaxHighlighter, vs, vscDarkPlus } from "@/lib/syntax-highlight";
import { isPureAddOrDeletePatch } from "@/lib/turn-changed-files";
import { DiffView } from "./FileViewer";

export interface DiffReviewTabProps {
  filePath: string;
  hostId: string;
  cwd?: string | null;
  sourceSessionId?: string | null;
  patch?: string | null;
  status?: DiffFileChangeStatus;
  layout?: "unified" | "split";
  active?: boolean;
  onLayoutChange?: (layout: "unified" | "split") => void;
  onOpenFullFile: () => void;
}

const SPLIT_AUTO_MIN_WIDTH = 520;

function countDelta(files: SplitDiffFile[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    for (const row of file.rows) {
      if (row.type !== "line") continue;
      if (row.left.type === "removed") deletions += 1;
      if (row.right.type === "added") additions += 1;
    }
  }
  return { additions, deletions };
}

function HighlightedDiffText({
  text,
  language,
  isDark,
}: {
  text: string;
  language: string;
  isDark: boolean;
}) {
  if (!text) return <>{"\u00a0"}</>;
  if (!HIGHLIGHT_LANGUAGES.includes(language)) return <>{text}</>;
  return (
    <SyntaxHighlighter
      language={language}
      style={isDark ? vscDarkPlus : vs}
      PreTag="span"
      CodeTag="span"
      useInlineStyles
      customStyle={{
        background: "transparent",
        margin: 0,
        padding: 0,
        fontFamily: "inherit",
        fontSize: "inherit",
        lineHeight: "inherit",
        display: "inline",
      }}
    >
      {text}
    </SyntaxHighlighter>
  );
}

export function DiffReviewTab({
  filePath,
  hostId,
  cwd,
  sourceSessionId,
  patch: initialPatch,
  status,
  layout,
  active = true,
  onLayoutChange,
  onOpenFullFile,
}: DiffReviewTabProps) {
  const { t } = useI18n();
  const { isDark } = useTheme();
  const rootRef = useRef<HTMLDivElement>(null);
  const leftPaneRef = useRef<HTMLDivElement>(null);
  const rightPaneRef = useRef<HTMLDivElement>(null);
  const syncingScrollRef = useRef<"left" | "right" | null>(null);

  const [containerWidth, setContainerWidth] = useState(640);
  const [fetchedPatch, setFetchedPatch] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width || el.clientWidth || 0);
      if (w > 0) setContainerWidth(w);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width ?? 0);
      if (w > 0) setContainerWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!active) return;
    if (typeof initialPatch === "string" || status === "binary" || !cwd) return;

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ cwd, path: filePath, hostId });
    if (sourceSessionId) params.set("sessionId", sourceSessionId);

    fetch(`/api/git/diff?${params.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { supported?: boolean; patch?: string; error?: string };
        if (controller.signal.aborted) return;
        if (!res.ok) {
          throw new Error(body.error ?? `HTTP ${res.status}`);
        }
        setFetchedPatch(body.supported && typeof body.patch === "string" ? body.patch : null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [active, cwd, filePath, hostId, initialPatch, sourceSessionId, status]);

  const effectivePatch = typeof initialPatch === "string" ? initialPatch : fetchedPatch;
  const isBinary =
    status === "binary" ||
    Boolean(effectivePatch && /^(?:Binary files |GIT binary patch)/m.test(effectivePatch));
  const parsedFiles = useMemo(() => (effectivePatch ? parseUnifiedPatch(effectivePatch) : null), [effectivePatch]);
  const pureSingleSide = useMemo(() => isPureAddOrDeletePatch(effectivePatch, status), [effectivePatch, status]);

  const effectiveLayout: "unified" | "split" = layout
    ? layout
    : pureSingleSide
      ? "unified"
      : containerWidth >= SPLIT_AUTO_MIN_WIDTH
        ? "split"
        : "unified";

  const language = useMemo(() => {
    const detected = getFileLanguage(filePath);
    return detected === "text" ? "plaintext" : detected;
  }, [filePath]);

  const relativePath = getRelativeFilePath(filePath, cwd ?? undefined);
  const delta = useMemo(() => (parsedFiles ? countDelta(parsedFiles) : null), [parsedFiles]);
  const useInlineSyntax = useMemo(() => {
    if (!parsedFiles || language === "plaintext") return false;
    const totalRows = parsedFiles.reduce((sum, file) => sum + file.rows.length, 0);
    return totalRows <= 260;
  }, [language, parsedFiles]);

  const syncPaneScroll = useCallback((source: "left" | "right") => {
    if (syncingScrollRef.current && syncingScrollRef.current !== source) return;
    const src = source === "left" ? leftPaneRef.current : rightPaneRef.current;
    const dst = source === "left" ? rightPaneRef.current : leftPaneRef.current;
    if (!src || !dst) return;
    syncingScrollRef.current = source;
    dst.scrollTop = src.scrollTop;
    dst.scrollLeft = src.scrollLeft;
    requestAnimationFrame(() => {
      if (syncingScrollRef.current === source) syncingScrollRef.current = null;
    });
  }, []);

  return (
    <div ref={rootRef} className="diff-review-shell" data-diff-layout={effectiveLayout}>
      <div className="diff-review-toolbar">
        <span className="diff-review-icon" aria-hidden="true">
          <FileDiff size={14} strokeWidth={2} />
        </span>
        <span className="diff-review-path" title={relativePath}>
          {relativePath}
        </span>
        {delta && !isBinary && (
          <span className="diff-review-stats">
            <span className="diff-stat-add">+{delta.additions}</span>
            <span className="diff-stat-del">-{delta.deletions}</span>
          </span>
        )}
        <div className="diff-review-controls">
          <div className="diff-review-layout-switch" role="group" aria-label={t("fileViewer.viewMode")}>
            <button
              type="button"
              onClick={() => onLayoutChange?.("unified")}
              aria-pressed={effectiveLayout === "unified"}
              className={`diff-review-toggle-btn ui-focus-ring${effectiveLayout === "unified" ? " is-active" : ""}`}
            >
              <Rows3 size={12} strokeWidth={2} aria-hidden="true" />
              <span>{t("diffReview.unified")}</span>
            </button>
            <button
              type="button"
              onClick={() => onLayoutChange?.("split")}
              aria-pressed={effectiveLayout === "split"}
              className={`diff-review-toggle-btn ui-focus-ring${effectiveLayout === "split" ? " is-active" : ""}`}
            >
              <Columns2 size={12} strokeWidth={2} aria-hidden="true" />
              <span>{t("diffReview.split")}</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onOpenFullFile}
            className="diff-review-open-file ui-focus-ring"
          >
            <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
            <span>{t("diffReview.openFullFile")}</span>
          </button>
        </div>
      </div>

      <div className="diff-review-body">
        {loading ? (
          <div role="status" style={{ padding: 16, fontSize: 12, color: "var(--text-dim)" }}>
            {t("diffReview.loading")}
          </div>
        ) : error ? (
          <div role="alert" style={{ padding: 16, fontSize: 12, color: "var(--status-error)" }}>
            {error}
          </div>
        ) : isBinary ? (
          <div style={{ padding: 20, fontSize: 12.5, color: "var(--text-muted)" }}>
            {t("diffReview.binaryFile")}
          </div>
        ) : !effectivePatch ? (
          <div style={{ padding: 20, fontSize: 12.5, color: "var(--text-dim)" }}>
            {t("gitChanges.diffUnavailable")}
          </div>
        ) : effectiveLayout === "unified" || !parsedFiles ? (
          <div className="diff-review-unified-pane" data-diff-pane="unified">
            <DiffView patch={effectivePatch} />
          </div>
        ) : (
          <div className="diff-review-split-grid" data-diff-pane="split">
            <div
              ref={leftPaneRef}
              onScroll={() => syncPaneScroll("left")}
              className="diff-review-split-pane diff-review-split-left"
              aria-label={t("diffReview.before")}
            >
              <div className="diff-review-pane-header">{t("diffReview.before")}</div>
              {parsedFiles.map((file, fileIdx) =>
                file.rows.map((row, rowIdx) => {
                  if (row.type === "hunk") {
                    return (
                      <div key={`l-${fileIdx}-${rowIdx}`} className="diff-review-hunk-row">
                        {row.text}
                      </div>
                    );
                  }
                  const cell = row.left;
                  return (
                    <div
                      key={`l-${fileIdx}-${rowIdx}`}
                      className={`diff-review-line diff-line-${cell.type}`}
                    >
                      <span className="diff-review-lineno">{cell.lineNo ?? ""}</span>
                      <span className="diff-review-marker">
                        {cell.type === "removed" ? "-" : " "}
                      </span>
                      <span className="diff-review-code">
                        {useInlineSyntax && cell.type !== "empty" ? (
                          <HighlightedDiffText text={cell.text} language={language} isDark={isDark} />
                        ) : (
                          cell.text || "\u00a0"
                        )}
                      </span>
                    </div>
                  );
                }),
              )}
            </div>
            <div
              ref={rightPaneRef}
              onScroll={() => syncPaneScroll("right")}
              className="diff-review-split-pane diff-review-split-right"
              aria-label={t("diffReview.after")}
            >
              <div className="diff-review-pane-header">{t("diffReview.after")}</div>
              {parsedFiles.map((file, fileIdx) =>
                file.rows.map((row, rowIdx) => {
                  if (row.type === "hunk") {
                    return (
                      <div key={`r-${fileIdx}-${rowIdx}`} className="diff-review-hunk-row">
                        {row.text}
                      </div>
                    );
                  }
                  const cell = row.right;
                  return (
                    <div
                      key={`r-${fileIdx}-${rowIdx}`}
                      className={`diff-review-line diff-line-${cell.type}`}
                    >
                      <span className="diff-review-lineno">{cell.lineNo ?? ""}</span>
                      <span className="diff-review-marker">
                        {cell.type === "added" ? "+" : " "}
                      </span>
                      <span className="diff-review-code">
                        {useInlineSyntax && cell.type !== "empty" ? (
                          <HighlightedDiffText text={cell.text} language={language} isDark={isDark} />
                        ) : (
                          cell.text || "\u00a0"
                        )}
                      </span>
                    </div>
                  );
                }),
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
