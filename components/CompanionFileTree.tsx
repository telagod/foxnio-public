"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { ChevronRight, Eye, EyeOff, Folder, FolderOpen, Search, X } from "lucide-react";
import { getFileIcon } from "./FileIcons";
import { createTouchTapGuard } from "@/lib/touch-tap-guard";
import { useI18n } from "@/lib/i18n";
import {
  COMPANION_TREE_DEFAULT_WIDTH,
  ancestorDirectories,
  clampCompanionTreeWidth,
  isHiddenEntryName,
  type CompanionTreeTier,
} from "@/lib/companion-tree";
import { getFileApiUrl, getFileName, getRelativeFilePath, joinFilePath, normalizeFilePathSlashes } from "@/lib/file-paths";

export interface CompanionFileTreeProps {
  cwd: string;
  hostId: string;
  sourceSessionId?: string | null;
  activeFilePath: string;
  tier: CompanionTreeTier;
  width?: number;
  panelWidth: number;
  onWidthChange?: (width: number) => void;
  onSelectFile: (filePath: string, fileName: string) => void;
  onClose: (restoreFocus?: boolean) => void;
  focusSearchNonce?: number;
  refreshKey?: number;
}

interface CompanionEntry {
  name: string;
  fullPath: string;
  isDir: boolean;
  size: number;
}

interface CompanionTreeMemory {
  expanded: Set<string>;
  scrollTop: number;
  revealedFiles: Set<string>;
}

const treeMemoryCache = new Map<string, CompanionTreeMemory>();

function getTreeMemory(key: string): CompanionTreeMemory {
  let entry = treeMemoryCache.get(key);
  if (!entry) {
    entry = { expanded: new Set<string>(), scrollTop: 0, revealedFiles: new Set<string>() };
    treeMemoryCache.set(key, entry);
  }
  return entry;
}

interface FileIndexMatch {
  path: string;
  name?: string;
}

function isHiddenPathSegment(relPath: string): boolean {
  return relPath
    .replace(/\\/g, "/")
    .split("/")
    .some((segment) => isHiddenEntryName(segment));
}

export function CompanionFileTree({
  cwd,
  hostId,
  sourceSessionId,
  activeFilePath,
  tier,
  width = COMPANION_TREE_DEFAULT_WIDTH,
  panelWidth,
  onWidthChange,
  onSelectFile,
  onClose,
  focusSearchNonce = 0,
  refreshKey = 0,
}: CompanionFileTreeProps) {
  const { t } = useI18n();
  const memoryKey = `${hostId}:${sourceSessionId ?? ""}:${cwd}`;
  const memory = useMemo(() => getTreeMemory(memoryKey), [memoryKey]);

  const [entriesByDir, setEntriesByDir] = useState<Map<string, CompanionEntry[]>>(() => new Map());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(memory.expanded));
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set());
  const [showHidden, setShowHidden] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [indexMatches, setIndexMatches] = useState<FileIndexMatch[] | null>(null);
  const [rootError, setRootError] = useState<string | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const tapGuardRef = useRef(createTouchTapGuard());
  const resizeHandlersRef = useRef<{ onMove: (ev: MouseEvent) => void; onUp: () => void } | null>(null);
  const pendingWidthRef = useRef<number>(width);

  const clampedWidth = clampCompanionTreeWidth(width, panelWidth);

  const loadDirectory = useCallback(
    async (dirPath: string, signal?: AbortSignal): Promise<CompanionEntry[]> => {
      setLoadingDirs((prev) => {
        if (prev.has(dirPath)) return prev;
        const next = new Set(prev);
        next.add(dirPath);
        return next;
      });
      try {
        const res = await fetch(getFileApiUrl(dirPath, "list", hostId, sourceSessionId, { root: cwd }), { signal });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          entries?: Array<{ name: string; isDir: boolean; size?: number }>;
          error?: string;
        };
        if (data.error) throw new Error(data.error);
        const mapped: CompanionEntry[] = (data.entries ?? []).map((entry) => ({
          name: entry.name,
          fullPath: joinFilePath(dirPath, entry.name),
          isDir: Boolean(entry.isDir),
          size: typeof entry.size === "number" ? entry.size : 0,
        }));
        mapped.sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
        });
        setEntriesByDir((prev) => {
          const next = new Map(prev);
          next.set(dirPath, mapped);
          return next;
        });
        if (dirPath === cwd) setRootError(null);
        return mapped;
      } catch (err) {
        if (signal?.aborted) return [];
        if (dirPath === cwd) {
          setRootError(err instanceof Error ? err.message : String(err));
        }
        return [];
      } finally {
        setLoadingDirs((prev) => {
          if (!prev.has(dirPath)) return prev;
          const next = new Set(prev);
          next.delete(dirPath);
          return next;
        });
      }
    },
    [cwd, hostId, sourceSessionId],
  );

  // Restore remembered expansion + auto-expand ancestor directories on first reveal of a file.
  useEffect(() => {
    const controller = new AbortController();
    const shouldAutoReveal = Boolean(activeFilePath) && !memory.revealedFiles.has(activeFilePath);
    const ancestors = shouldAutoReveal ? ancestorDirectories(activeFilePath, cwd) : [];
    if (shouldAutoReveal && activeFilePath) {
      memory.revealedFiles.add(activeFilePath);
      if (ancestors.length > 0) {
        for (const dir of ancestors) {
          memory.expanded.add(dir);
        }
        setExpanded(new Set(memory.expanded));
      }
    }

    const dirsToFetch = [cwd, ...Array.from(memory.expanded)];
    void Promise.all(dirsToFetch.map((dir) => loadDirectory(dir, controller.signal))).then(() => {
      if (controller.signal.aborted) return;
      requestAnimationFrame(() => {
        const container = listRef.current;
        if (!container) return;
        if (shouldAutoReveal) {
          const activeEl = Array.from(container.querySelectorAll<HTMLElement>("[data-companion-path]")).find(
            (el) => el.dataset.companionPath === activeFilePath,
          );
          activeEl?.scrollIntoView?.({ block: "nearest" });
          memory.scrollTop = container.scrollTop;
        } else if (memory.scrollTop > 0) {
          container.scrollTop = memory.scrollTop;
        }
      });
    });

    return () => controller.abort();
  }, [cwd, activeFilePath, memory, loadDirectory, refreshKey]);

  // Mod+P focuses the filename filter input cleanly.
  useEffect(() => {
    if (focusSearchNonce <= 0) return;
    requestAnimationFrame(() => {
      filterInputRef.current?.focus();
      filterInputRef.current?.select();
    });
  }, [focusSearchNonce]);

  // Workspace-wide file index query when filtering by filename.
  useEffect(() => {
    const q = filterQuery.trim();
    if (!q) {
      setIndexMatches(null);
      return;
    }
    const controller = new AbortController();
    const params = new URLSearchParams({
      cwd,
      hostId,
      q,
      kind: "file",
      limit: "80",
    });
    if (sourceSessionId) params.set("sessionId", sourceSessionId);

    fetch(`/api/file-index?${params.toString()}`, { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<{ matches?: FileIndexMatch[] }>) : null))
      .then((data) => {
        if (controller.signal.aborted) return;
        if (data && Array.isArray(data.matches)) {
          setIndexMatches(data.matches);
        } else {
          setIndexMatches(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setIndexMatches(null);
      });

    return () => controller.abort();
  }, [cwd, hostId, sourceSessionId, filterQuery]);

  // Clean up mid-drag listeners on unmount.
  useEffect(() => () => {
    const handlers = resizeHandlersRef.current;
    if (!handlers) return;
    window.removeEventListener("mousemove", handlers.onMove);
    window.removeEventListener("mouseup", handlers.onUp);
    resizeHandlersRef.current = null;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }, []);

  const handleToggleDir = useCallback(
    (dirPath: string) => {
      const currentlyOpen = expanded.has(dirPath);
      const next = new Set(expanded);
      if (currentlyOpen) {
        next.delete(dirPath);
        memory.expanded.delete(dirPath);
      } else {
        next.add(dirPath);
        memory.expanded.add(dirPath);
        if (!entriesByDir.has(dirPath)) {
          void loadDirectory(dirPath);
        }
      }
      setExpanded(next);
    },
    [entriesByDir, expanded, loadDirectory, memory],
  );

  const handleSelectEntry = useCallback(
    (filePath: string, name: string) => {
      onSelectFile(filePath, name);
      if (tier === "full") {
        onClose(false);
      }
    },
    [onClose, onSelectFile, tier],
  );

  const handleResizeStart = useCallback(
    (event: ReactMouseEvent) => {
      if (tier !== "split" || !onWidthChange) return;
      event.preventDefault();
      const startX = event.clientX;
      let uiScale = 1;
      try {
        const raw = getComputedStyle(document.documentElement).getPropertyValue("--ui-scale");
        const parsed = parseFloat(raw);
        if (Number.isFinite(parsed) && parsed > 0) uiScale = parsed;
      } catch {
        // default 1
      }
      const startWidth = clampedWidth;
      pendingWidthRef.current = startWidth;
      const onMove = (ev: MouseEvent) => {
        // Tree sits on the right edge: dragging left widens the tree.
        const next = clampCompanionTreeWidth(startWidth - (ev.clientX - startX) / uiScale, panelWidth);
        pendingWidthRef.current = next;
        onWidthChange(next);
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        resizeHandlersRef.current = null;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      resizeHandlersRef.current = { onMove, onUp };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [clampedWidth, onWidthChange, panelWidth, tier],
  );

  const handleResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (tier !== "split" || !onWidthChange) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        onWidthChange(clampCompanionTreeWidth(clampedWidth + 16, panelWidth));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        onWidthChange(clampCompanionTreeWidth(clampedWidth - 16, panelWidth));
      }
    },
    [clampedWidth, onWidthChange, panelWidth, tier],
  );

  // Fallback loaded-tree filename matches when searching (also merged cleanly if needed).
  const loadedFilterRows = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return [];
    const results: Array<{ fullPath: string; relativePath: string; name: string }> = [];
    for (const entries of entriesByDir.values()) {
      for (const entry of entries) {
        if (entry.isDir) continue;
        if (!showHidden && isHiddenEntryName(entry.name)) continue;
        const rel = getRelativeFilePath(entry.fullPath, cwd);
        if (!showHidden && isHiddenPathSegment(rel)) continue;
        if (normalizeFilePathSlashes(rel).toLowerCase().includes(q)) {
          results.push({ fullPath: entry.fullPath, relativePath: rel, name: entry.name });
        }
      }
    }
    return results;
  }, [cwd, entriesByDir, filterQuery, showHidden]);

  const searchRows = useMemo(() => {
    const q = filterQuery.trim();
    if (!q) return null;
    if (indexMatches && indexMatches.length > 0) {
      return indexMatches
        .map((item) => {
          const fullPath =
            item.path.startsWith("/") || item.path.startsWith("~/") || /^[a-zA-Z]:[\\/]/.test(item.path)
              ? item.path
              : joinFilePath(cwd, item.path);
          const relativePath = getRelativeFilePath(fullPath, cwd);
          const name = item.name || getFileName(fullPath);
          return { fullPath, relativePath, name };
        })
        .filter((row) => showHidden || !isHiddenPathSegment(row.relativePath));
    }
    return loadedFilterRows;
  }, [cwd, filterQuery, indexMatches, loadedFilterRows, showHidden]);

  const renderTreeNodes = (dirPath: string, depth: number) => {
    const entries = entriesByDir.get(dirPath);
    if (!entries) {
      if (loadingDirs.has(dirPath)) {
        return (
          <div style={{ paddingLeft: 10 + depth * 12, paddingBlock: 4, fontSize: 11, color: "var(--text-dim)" }}>
            {t("fileExplorer.loadingFiles")}
          </div>
        );
      }
      return null;
    }

    const visibleEntries = showHidden ? entries : entries.filter((entry) => !isHiddenEntryName(entry.name));
    return visibleEntries.map((entry) => {
      const isDirOpen = entry.isDir && expanded.has(entry.fullPath);
      const isActive = !entry.isDir && entry.fullPath === activeFilePath;
      return (
        <div key={entry.fullPath}>
          <button
            type="button"
            data-companion-path={entry.fullPath}
            data-active-file={isActive ? "true" : undefined}
            aria-expanded={entry.isDir ? isDirOpen : undefined}
            aria-current={isActive ? "page" : undefined}
            onTouchStart={(e) => {
              const touch = e.touches[0];
              if (touch) tapGuardRef.current.onTouchStart(touch.clientX, touch.clientY);
            }}
            onTouchMove={(e) => {
              const touch = e.touches[0];
              if (touch) tapGuardRef.current.onTouchMove(touch.clientX, touch.clientY);
            }}
            onTouchCancel={() => tapGuardRef.current.onTouchCancel()}
            onClick={() => {
              if (tapGuardRef.current.consumeSuppressedClick()) return;
              if (entry.isDir) handleToggleDir(entry.fullPath);
              else handleSelectEntry(entry.fullPath, entry.name);
            }}
            className={`companion-tree-row ui-focus-ring${isActive ? " is-active" : ""}`}
            style={{ paddingLeft: 8 + depth * 12 }}
            title={entry.fullPath}
          >
            {entry.isDir ? (
              <>
                <ChevronRight
                  size={12}
                  strokeWidth={2}
                  aria-hidden="true"
                  style={{
                    flexShrink: 0,
                    color: "var(--text-dim)",
                    transform: isDirOpen ? "rotate(90deg)" : "none",
                    transition: "transform var(--dur-fast) var(--ease-out-warm)",
                  }}
                />
                {isDirOpen ? (
                  <FolderOpen size={13} strokeWidth={1.8} aria-hidden="true" style={{ flexShrink: 0, color: "var(--accent)" }} />
                ) : (
                  <Folder size={13} strokeWidth={1.8} aria-hidden="true" style={{ flexShrink: 0, color: "var(--text-muted)" }} />
                )}
              </>
            ) : (
              <>
                <span style={{ width: 12, flexShrink: 0 }} aria-hidden="true" />
                <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
                  {getFileIcon(entry.name, 13)}
                </span>
              </>
            )}
            <span className="companion-tree-row-label">{entry.name}</span>
          </button>
          {isDirOpen && renderTreeNodes(entry.fullPath, depth + 1)}
        </div>
      );
    });
  };

  return (
    <aside
      aria-label={t("fileViewer.companionTreeLabel")}
      data-companion-tier={tier}
      className={`companion-tree-shell companion-tree-${tier}`}
      style={tier === "split" ? { width: clampedWidth } : undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        }
      }}
    >
      {tier === "split" && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("fileViewer.companionTreeLabel")}
          tabIndex={0}
          className="companion-tree-resize-handle ui-focus-ring"
          onMouseDown={handleResizeStart}
          onKeyDown={handleResizeKeyDown}
        />
      )}
      <div className="companion-tree-inner">
        <div className="companion-tree-header">
          <div className="companion-tree-filter-wrap">
            <Search size={12} strokeWidth={2} aria-hidden="true" style={{ color: "var(--text-dim)", flexShrink: 0 }} />
            <input
              ref={filterInputRef}
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder={t("fileViewer.filterFiles")}
              aria-label={t("fileViewer.filterFiles")}
              className="companion-tree-filter-input"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (filterQuery) {
                    setFilterQuery("");
                  } else {
                    onClose(true);
                  }
                }
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => setShowHidden((prev) => !prev)}
            aria-pressed={showHidden}
            aria-label={showHidden ? t("fileViewer.hideHiddenFiles") : t("fileViewer.showHiddenFiles")}
            title={showHidden ? t("fileViewer.hideHiddenFiles") : t("fileViewer.showHiddenFiles")}
            className={`companion-tree-icon-btn ui-focus-ring${showHidden ? " is-active" : ""}`}
          >
            {showHidden ? <Eye size={13} strokeWidth={2} aria-hidden="true" /> : <EyeOff size={13} strokeWidth={2} aria-hidden="true" />}
          </button>
          <button
            type="button"
            onClick={() => onClose(true)}
            aria-label={t("tabBar.close")}
            title={t("tabBar.close")}
            className="companion-tree-icon-btn ui-focus-ring"
          >
            <X size={13} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        <div
          ref={listRef}
          className="companion-tree-list"
          onScroll={(e) => {
            memory.scrollTop = e.currentTarget.scrollTop;
          }}
        >
          {rootError ? (
            <div role="alert" style={{ padding: "8px 10px", fontSize: 11, color: "var(--status-error)" }}>
              {rootError}
            </div>
          ) : searchRows !== null ? (
            searchRows.length === 0 ? (
              <div style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-dim)" }}>
                {t("fileExplorer.noMatchingFiles")}
              </div>
            ) : (
              searchRows.map((row) => {
                const isActive = row.fullPath === activeFilePath;
                return (
                  <button
                    key={row.fullPath}
                    type="button"
                    data-companion-path={row.fullPath}
                    data-active-file={isActive ? "true" : undefined}
                    aria-current={isActive ? "page" : undefined}
                    onTouchStart={(e) => {
                      const touch = e.touches[0];
                      if (touch) tapGuardRef.current.onTouchStart(touch.clientX, touch.clientY);
                    }}
                    onTouchMove={(e) => {
                      const touch = e.touches[0];
                      if (touch) tapGuardRef.current.onTouchMove(touch.clientX, touch.clientY);
                    }}
                    onTouchCancel={() => tapGuardRef.current.onTouchCancel()}
                    onClick={() => {
                      if (tapGuardRef.current.consumeSuppressedClick()) return;
                      handleSelectEntry(row.fullPath, row.name);
                    }}
                    className={`companion-tree-row ui-focus-ring${isActive ? " is-active" : ""}`}
                    title={row.relativePath}
                  >
                    <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
                      {getFileIcon(row.name, 13)}
                    </span>
                    <span className="companion-tree-row-label">{row.relativePath}</span>
                  </button>
                );
              })
            )
          ) : (
            renderTreeNodes(cwd, 0)
          )}
        </div>
      </div>
    </aside>
  );
}
