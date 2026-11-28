"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ExternalLink, FileDiff } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { getFileDirectory } from "@/lib/file-paths";
import type { TurnChangedFile } from "@/lib/turn-changed-files";
import { getFileIcon } from "./FileIcons";
import { DiffView } from "./FileViewer";

export interface TurnChangedFilesCardProps {
  files: TurnChangedFile[];
  cwd?: string;
  hostId: string;
  sourceSessionId?: string | null;
  onOpenDiff: (file: TurnChangedFile) => void;
  onOpenFile?: (filePath: string) => void;
  hoverDelayMs?: number;
}

const DEFAULT_VISIBLE_ROWS = 4;

export function TurnChangedFilesCard({
  files,
  cwd,
  hostId,
  sourceSessionId,
  onOpenDiff,
  onOpenFile,
  hoverDelayMs = 500,
}: TurnChangedFilesCardProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [previewFile, setPreviewFile] = useState<TurnChangedFile | null>(null);
  const [fetchedPatches, setFetchedPatches] = useState<Record<string, string | null>>({});
  const [previewLoading, setPreviewLoading] = useState(false);

  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    clearTimers();
    fetchAbortRef.current?.abort();
  }, [clearTimers]);

  useEffect(() => {
    if (!previewFile) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      clearTimers();
      setPreviewFile(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [clearTimers, previewFile]);

  const loadPreviewPatch = useCallback(
    async (file: TurnChangedFile) => {
      if (file.patch !== null || file.isBinary || !cwd) return;
      if (Object.prototype.hasOwnProperty.call(fetchedPatches, file.filePath)) return;

      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      setPreviewLoading(true);
      try {
        const params = new URLSearchParams({ cwd, path: file.filePath, hostId });
        if (sourceSessionId) params.set("sessionId", sourceSessionId);
        const res = await fetch(`/api/git/diff?${params.toString()}`, { signal: controller.signal });
        const data = (await res.json().catch(() => ({}))) as { supported?: boolean; patch?: string };
        if (controller.signal.aborted) return;
        const resolved = res.ok && data.supported && typeof data.patch === "string" ? data.patch : null;
        setFetchedPatches((prev) => ({ ...prev, [file.filePath]: resolved }));
      } catch {
        if (!controller.signal.aborted) {
          setFetchedPatches((prev) => ({ ...prev, [file.filePath]: null }));
        }
      } finally {
        if (!controller.signal.aborted) setPreviewLoading(false);
      }
    },
    [cwd, fetchedPatches, hostId, sourceSessionId],
  );

  const scheduleOpenPreview = useCallback(
    (file: TurnChangedFile) => {
      clearTimers();
      openTimerRef.current = setTimeout(() => {
        openTimerRef.current = null;
        setPreviewFile(file);
        void loadPreviewPatch(file);
      }, hoverDelayMs);
    },
    [clearTimers, hoverDelayMs, loadPreviewPatch],
  );

  const scheduleClosePreview = useCallback(() => {
    clearTimers();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setPreviewFile(null);
    }, 160);
  }, [clearTimers]);

  const cancelClosePreview = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const totalDelta = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of files) {
      additions += file.additions;
      deletions += file.deletions;
    }
    return { additions, deletions };
  }, [files]);

  if (files.length === 0) return null;

  const activePreviewPatch = previewFile
    ? previewFile.patch ?? fetchedPatches[previewFile.filePath] ?? null
    : null;

  const renderDeltaBadges = (file: TurnChangedFile) => {
    if (file.isBinary) {
      return <span className="turn-changed-badge-binary">{t("turnChangedFiles.binary")}</span>;
    }
    return (
      <span className="turn-changed-stats">
        {file.additions > 0 && <span className="diff-stat-add">+{file.additions}</span>}
        {file.deletions > 0 && <span className="diff-stat-del">-{file.deletions}</span>}
      </span>
    );
  };

  const singleFile = files.length === 1 ? files[0] : null;
  const visibleFiles = expanded ? files : files.slice(0, DEFAULT_VISIBLE_ROWS);

  const singleVerbKey =
    singleFile?.isBinary
      ? "turnChangedFiles.singleBinary"
      : singleFile?.action === "added"
        ? "turnChangedFiles.singleAdded"
        : singleFile?.action === "deleted"
          ? "turnChangedFiles.singleDeleted"
          : "turnChangedFiles.singleEdited";

  return (
    <div className="turn-changed-files-wrap" data-turn-changed-card="true">
      {previewFile && (
        <div
          role="dialog"
          aria-label={previewFile.relativePath}
          data-turn-diff-preview="true"
          className="turn-diff-hover-preview"
          onMouseEnter={cancelClosePreview}
          onMouseLeave={scheduleClosePreview}
        >
          <div className="turn-diff-hover-header">
            <span className="turn-diff-hover-path" title={previewFile.filePath}>
              {previewFile.relativePath}
            </span>
            {renderDeltaBadges(previewFile)}
            <button
              type="button"
              onClick={() => {
                clearTimers();
                setPreviewFile(null);
                onOpenDiff(previewFile);
              }}
              className="turn-diff-hover-open ui-focus-ring"
            >
              <FileDiff size={11} strokeWidth={2} aria-hidden="true" />
              <span>{t("turnChangedFiles.openDiff")}</span>
            </button>
          </div>
          <div className="turn-diff-hover-body">
            {previewFile.isBinary ? (
              <div style={{ padding: "12px 14px", fontSize: 12, color: "var(--text-dim)" }}>
                {t("diffReview.binaryFile")}
              </div>
            ) : previewLoading && !activePreviewPatch ? (
              <div role="status" style={{ padding: "12px 14px", fontSize: 12, color: "var(--text-dim)" }}>
                {t("turnChangedFiles.previewLoading")}
              </div>
            ) : activePreviewPatch ? (
              <DiffView patch={activePreviewPatch} />
            ) : (
              <div style={{ padding: "12px 14px", fontSize: 12, color: "var(--text-dim)" }}>
                {t("turnChangedFiles.previewUnavailable")}
              </div>
            )}
          </div>
        </div>
      )}

      {singleFile ? (
        <div
          className="turn-changed-files-single"
          onMouseEnter={() => scheduleOpenPreview(singleFile)}
          onMouseLeave={scheduleClosePreview}
        >
          <button
            type="button"
            className="turn-changed-files-single-btn ui-focus-ring"
            onClick={() => onOpenDiff(singleFile)}
            title={singleFile.filePath}
          >
            <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
              {getFileIcon(singleFile.fileName, 13)}
            </span>
            <span className="turn-changed-single-text">
              {t(singleVerbKey, { name: singleFile.relativePath })}
            </span>
            {renderDeltaBadges(singleFile)}
          </button>
          {onOpenFile && (
            <button
              type="button"
              onClick={() => onOpenFile(singleFile.filePath)}
              className="turn-changed-file-open-btn ui-focus-ring"
              aria-label={t("turnChangedFiles.openFile")}
              title={t("turnChangedFiles.openFile")}
            >
              <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <div className="turn-changed-files-card">
          <div className="turn-changed-files-header">
            <FileDiff size={13} strokeWidth={2} aria-hidden="true" style={{ color: "var(--accent)", flexShrink: 0 }} />
            <span className="turn-changed-files-title">
              {t("turnChangedFiles.summary", { count: files.length })}
            </span>
            <span className="turn-changed-stats">
              {totalDelta.additions > 0 && <span className="diff-stat-add">+{totalDelta.additions}</span>}
              {totalDelta.deletions > 0 && <span className="diff-stat-del">-{totalDelta.deletions}</span>}
            </span>
          </div>
          <div className="turn-changed-files-list">
            {visibleFiles.map((file) => {
              const dir = getFileDirectory(file.relativePath);
              return (
                <div
                  key={file.filePath}
                  className="turn-changed-files-row"
                  onMouseEnter={() => scheduleOpenPreview(file)}
                  onMouseLeave={scheduleClosePreview}
                >
                  <button
                    type="button"
                    className="turn-changed-files-row-btn ui-focus-ring"
                    onClick={() => onOpenDiff(file)}
                    title={file.filePath}
                  >
                    <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
                      {getFileIcon(file.fileName, 13)}
                    </span>
                    <span className="turn-changed-row-name">{file.fileName}</span>
                    {dir && <span className="turn-changed-row-dir">{dir}</span>}
                    {renderDeltaBadges(file)}
                  </button>
                  {onOpenFile && (
                    <button
                      type="button"
                      onClick={() => onOpenFile(file.filePath)}
                      className="turn-changed-file-open-btn ui-focus-ring"
                      aria-label={t("turnChangedFiles.openFile")}
                      title={t("turnChangedFiles.openFile")}
                    >
                      <ExternalLink size={11} strokeWidth={2} aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {files.length > DEFAULT_VISIBLE_ROWS && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              aria-expanded={expanded}
              className="turn-changed-files-more ui-focus-ring"
            >
              <ChevronDown
                size={12}
                strokeWidth={2}
                aria-hidden="true"
                style={{
                  transform: expanded ? "rotate(180deg)" : "none",
                  transition: "transform var(--dur-fast) var(--ease-out-warm)",
                }}
              />
              <span>
                {expanded ? t("turnChangedFiles.showFewer") : t("turnChangedFiles.showAll", { count: files.length })}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
