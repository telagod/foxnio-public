"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, FolderPlus, HardDrive } from "lucide-react";
import { useModalDialog } from "@/hooks/useModalDialog";
import {
  parseBreadcrumbs,
  validateSubdirectoryName,
} from "@/lib/directory-paths";
import { appendProgress, cloneDirectoryName } from "@/lib/git-clone";
import { useI18n } from "@/lib/i18n";
import { formatApiError } from "@/lib/i18n/api-error";
import { isImeConfirmEnter } from "@/lib/ime-enter";
import { isValidOmpProfile } from "@/lib/omp-profile";
import { LOCAL_HOST_ID } from "@/lib/project-ordering";
import { randomUUID as newCloneId } from "@/lib/random-uuid";

interface DirectoryEntry {
  name: string;
  path: string;
}

interface BrowseResponse {
  path?: string;
  parentPath?: string | null;
  directories?: DirectoryEntry[];
  drives?: DirectoryEntry[];
  error?: string;
  code?: string;
}

async function loadDirectories(directory: string | undefined, hostId: string, signal: AbortSignal): Promise<BrowseResponse> {
  const query = new URLSearchParams({ hostId });
  if (directory) query.set("path", directory);
  const response = await fetch(`/api/cwd/browse?${query}`, { signal });
  const data = await response.json() as BrowseResponse;
  if (!response.ok || data.error) {
    throw new Error(formatApiError({ ...data, error: data.error ?? `HTTP ${response.status}` }));
  }
  return data;
}

function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M1.5 3h4l1.5 2h7.5v7.5h-13z" />
    </svg>
  );
}

function DriveIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M2 9h12" />
      <circle cx="11.5" cy="11" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

function isWindowsDriveRoot(directory: string): boolean {
  return /^[a-zA-Z]:[\\/]?$/.test(directory);
}

function isWindowsLikePath(directory: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(directory) || directory.startsWith("\\\\");
}

interface Props {
  onCancel: () => void;
  onSelect: (path: string, launchConfig?: { profile?: string; advisor?: boolean; extraArgs?: string[] }) => void;
  busy?: boolean;
  error?: string | null;
  host: { id: string; name: string };
  pool?: { id: string; label: string };
}

export function DirectoryPicker({ onCancel, onSelect, busy = false, error, host, pool }: Props) {
  const { t } = useI18n();
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [currentPath, setCurrentPath] = useState("");
  const [parentDirectory, setParentDirectory] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState("");
  const [directories, setDirectories] = useState<DirectoryEntry[]>([]);
  const [drives, setDrives] = useState<DirectoryEntry[] | null>(null);
  const [selectedEntry, setSelectedEntry] = useState<DirectoryEntry | null>(null);
  const [previewDirectories, setPreviewDirectories] = useState<DirectoryEntry[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nativePickerAvailable, setNativePickerAvailable] = useState(false);
  const [nativePickerBusy, setNativePickerBusy] = useState(false);
  const [profile, setProfile] = useState("");
  const [advisor, setAdvisor] = useState(false);
  const [extraArgs, setExtraArgs] = useState("");
  const [loading, setLoading] = useState(!pool);
  const [cloneUrl, setCloneUrl] = useState("");
  const [cloneId, setCloneId] = useState<string | null>(null);
  const [cloneLog, setCloneLog] = useState("");
  const [cloneStatus, setCloneStatus] = useState<string | null>(null);
  const [cloneSectionOpen, setCloneSectionOpen] = useState(false);
  const [launchSectionOpen, setLaunchSectionOpen] = useState(false);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderBusy, setNewFolderBusy] = useState(false);
  const [newFolderError, setNewFolderError] = useState<string | null>(null);

  const cloneAbortRef = useRef<AbortController | null>(null);
  const cloneRequestedRef = useRef(false);
  const cloneLogRef = useRef<HTMLPreElement>(null);
  const browseAbortRef = useRef<AbortController | null>(null);
  const browseVersionRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);
  const previewVersionRef = useRef(0);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const breadcrumbsRef = useRef<HTMLElement>(null);
  const newFolderTriggerRef = useRef<HTMLButtonElement>(null);
  const newFolderInputRef = useRef<HTMLInputElement>(null);

  const cloning = cloneId !== null;
  const locked = busy || cloning || nativePickerBusy || newFolderBusy;
  const dialogRef = useModalDialog<HTMLDivElement>({
    onClose: () => { if (!locked && !newFolderOpen) onCancel(); },
    active: portalTarget !== null && !newFolderOpen,
  });

  const closeNewFolder = useCallback((reason: "cancel" | "created") => {
    setNewFolderOpen(false);
    setNewFolderError(null);
    requestAnimationFrame(() => {
      if (reason === "created") {
        pathInputRef.current?.focus();
      } else {
        newFolderTriggerRef.current?.focus();
      }
    });
  }, []);

  const newFolderDialogRef = useModalDialog<HTMLDivElement>({
    onClose: () => { if (!newFolderBusy) closeNewFolder("cancel"); },
    active: portalTarget !== null && newFolderOpen,
  });

  const clearPreview = useCallback(() => {
    previewAbortRef.current?.abort();
    previewVersionRef.current += 1;
    setPreviewDirectories([]);
    setPreviewLoading(false);
    setPreviewError(null);
  }, []);

  const loadPreview = useCallback(async (directory: string) => {
    if (pool) return;
    previewAbortRef.current?.abort();
    const version = ++previewVersionRef.current;
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const data = await loadDirectories(directory, host.id, controller.signal);
      if (controller.signal.aborted || previewVersionRef.current !== version) return;
      setPreviewDirectories(data.directories ?? []);
    } catch (cause) {
      if (!controller.signal.aborted && previewVersionRef.current === version) {
        setPreviewDirectories([]);
        setPreviewError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (!controller.signal.aborted && previewVersionRef.current === version) {
        setPreviewLoading(false);
      }
    }
  }, [host.id, pool]);

  const navigateTo = useCallback(async (directory?: string, opts?: { selectPath?: string }) => {
    if (pool) return;
    browseAbortRef.current?.abort();
    previewAbortRef.current?.abort();
    const version = ++browseVersionRef.current;
    previewVersionRef.current += 1;
    const controller = new AbortController();
    browseAbortRef.current = controller;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await loadDirectories(directory, host.id, controller.signal);
      if (controller.signal.aborted || browseVersionRef.current !== version) return;
      const nextPath = data.path ?? directory ?? "/";
      const nextDirs = data.directories ?? [];
      setCurrentPath(nextPath);
      setParentDirectory(data.parentPath ?? null);
      setDirectories(nextDirs);
      setDrives(data.drives ?? null);

      const selected = opts?.selectPath && data.drives == null
        ? nextDirs.find((entry) => entry.path === opts.selectPath) ?? null
        : null;
      setSelectedEntry(selected);
      if (selected) {
        setPathInput(selected.path);
        void loadPreview(selected.path);
      } else {
        setPreviewDirectories([]);
        setPreviewError(null);
        setPreviewLoading(false);
        setPathInput(nextPath);
      }
    } catch (cause) {
      if (!controller.signal.aborted && browseVersionRef.current === version) {
        setLoadError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (!controller.signal.aborted && browseVersionRef.current === version) {
        setLoading(false);
      }
    }
  }, [host.id, loadPreview, pool]);

  useEffect(() => {
    setPortalTarget(document.body);
    void navigateTo();
    return () => {
      browseAbortRef.current?.abort();
      previewAbortRef.current?.abort();
    };
  }, [navigateTo]);

  // The OS folder dialog runs on the server's desktop, so it is offered only for this machine.
  useEffect(() => {
    if (pool || host.id !== LOCAL_HOST_ID) return;
    let active = true;
    void fetch("/api/cwd/picker")
      .then(async (response) => (await response.json()) as { available?: boolean })
      .then((data) => { if (active) setNativePickerAvailable(Boolean(data.available)); })
      .catch(() => {});
    return () => { active = false; };
  }, [host.id, pool]);

  useEffect(() => () => { cloneAbortRef.current?.abort(); cloneAbortRef.current = null; }, []);

  useEffect(() => {
    const log = cloneLogRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [cloneLog]);

  useEffect(() => {
    if (cloning || cloneStatus || cloneLog) setCloneSectionOpen(true);
  }, [cloning, cloneStatus, cloneLog]);

  const profileInvalid = profile.trim() !== "" && !isValidOmpProfile(profile.trim());
  useEffect(() => {
    if (profileInvalid) setLaunchSectionOpen(true);
  }, [profileInvalid]);

  const effectiveTargetPath = selectedEntry?.path ?? currentPath;
  const breadcrumbs = !pool && drives === null ? parseBreadcrumbs(effectiveTargetPath) : [];
  const showDrivesButton = !pool && drives === null && isWindowsLikePath(currentPath);

  useEffect(() => {
    const trail = breadcrumbsRef.current;
    if (trail) trail.scrollLeft = trail.scrollWidth;
  }, [effectiveTargetPath]);

  const pickNativeDirectory = async () => {
    if (locked) return;
    setNativePickerBusy(true);
    setLoadError(null);
    try {
      const response = await fetch("/api/cwd/pick", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hostId: host.id }),
      });
      const data = await response.json() as { path?: string; error?: string; code?: string };
      if (!response.ok || data.error) throw new Error(formatApiError({ ...data, error: data.error ?? `HTTP ${response.status}` }));
      if (data.path) await navigateTo(data.path);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setNativePickerBusy(false);
    }
  };

  const handlePathSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const candidate = pathInput.trim();
    if (pool) { if (candidate && !locked) void submitSelection(); return; }
    if (candidate && !locked) void navigateTo(candidate);
  };

  const handleSelectLeftEntry = (entry: DirectoryEntry) => {
    if (locked) return;
    setLoadError(null);
    if (selectedEntry?.path === entry.path) {
      setSelectedEntry(null);
      setPathInput(currentPath);
      clearPreview();
      return;
    }
    setSelectedEntry(entry);
    setPathInput(entry.path);
    void loadPreview(entry.path);
  };

  const handleCreateSubdirectory = async (event?: FormEvent) => {
    event?.preventDefault();
    if (newFolderBusy || !effectiveTargetPath || pool) return;
    const check = validateSubdirectoryName(newFolderName);
    if (!check.ok) {
      setNewFolderError(t(`errors.${check.code}`));
      return;
    }
    const parentTarget = effectiveTargetPath;
    setNewFolderBusy(true);
    setNewFolderError(null);
    try {
      const response = await fetch("/api/cwd/browse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentPath: parentTarget, name: check.name, hostId: host.id }),
      });
      const data = await response.json().catch(() => ({})) as { path?: string; name?: string; error?: string; code?: string };
      if (!response.ok || data.error || !data.path) {
        setNewFolderError(formatApiError({ ...data, error: data.error ?? `HTTP ${response.status}` }));
        return;
      }
      setNewFolderName("");
      closeNewFolder("created");
      void navigateTo(parentTarget, { selectPath: data.path });
    } catch (cause) {
      setNewFolderError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setNewFolderBusy(false);
    }
  };

  const hasUncommittedPath = !pool && pathInput.trim() !== effectiveTargetPath;
  const cloneName = cloneUrl.trim() ? cloneDirectoryName(cloneUrl) : null;
  const cloneTarget = cloneName && effectiveTargetPath
    ? `${effectiveTargetPath.replace(/[\\/]+$/, "")}${effectiveTargetPath.includes("\\") ? "\\" : "/"}${cloneName}`
    : null;
  const canSelect = Boolean(pool ? pathInput.trim() : effectiveTargetPath)
    && !loading
    && !hasUncommittedPath
    && !locked
    && (!cloneUrl.trim() || cloneName !== null)
    && !profileInvalid
    && (pool || drives === null);
  const goDisabled = locked || !pathInput.trim();
  const canNavigateUp = !locked && (Boolean(parentDirectory) || isWindowsDriveRoot(currentPath));
  const showInitialSkeleton = !pool && loading && !currentPath && directories.length === 0 && drives === null;

  const submitSelection = async () => {
    if (locked || cloneAbortRef.current) return;
    const args = extraArgs.split("\n").map((arg) => arg.trim()).filter(Boolean);
    const launchConfig = { profile: profile.trim() || undefined, advisor: advisor || undefined, extraArgs: args.length ? args : undefined };
    const selectedPath = pool ? pathInput.trim() : effectiveTargetPath;
    if (pool || !cloneUrl.trim()) {
      onSelect(selectedPath, launchConfig);
      return;
    }
    const id = newCloneId();
    const abort = new AbortController();
    cloneAbortRef.current = abort;
    cloneRequestedRef.current = false;
    setCloneId(id);
    setCloneLog("");
    setCloneStatus(t("directoryPicker.cloning"));
    let requested = false;
    try {
      const validation = await fetch("/api/cwd/validate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: selectedPath, hostId: host.id }), signal: abort.signal,
      });
      const selected = await validation.json() as { cwd?: string; error?: string; code?: string };
      if (abort.signal.aborted) return;
      if (!validation.ok || !selected.cwd) throw new Error(formatApiError(selected));
      requested = true;
      cloneRequestedRef.current = true;
      const response = await fetch("/api/projects/clone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, parent: selected.cwd, url: cloneUrl.trim(), hostId: host.id }),
        signal: abort.signal,
      });
      if (abort.signal.aborted) return;
      if (!response.ok || !response.body) {
        const data = await response.json().catch(() => ({})) as { error?: string; code?: string };
        setCloneStatus(formatApiError({ ...data, error: data.error ?? `HTTP ${response.status}` }));
        return;
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (abort.signal.aborted) return;
        buffered += value;
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          if (!line) continue;
          const frame = JSON.parse(line) as { type: string; text?: string; path?: string; error?: string; code?: string; reset?: boolean };
          if (frame.type === "output") setCloneLog((log) => appendProgress(frame.reset ? "" : log, frame.text ?? ""));
          else if (frame.type === "done" && frame.path) {
            setCloneStatus(t("directoryPicker.cloneSucceeded", { path: frame.path }));
            // If registering fails, "Select this folder" can retry on the clone.
            setCloneUrl("");
            void navigateTo(frame.path);
            onSelect(frame.path, launchConfig);
            return;
          } else if (frame.type === "cancelled") {
            setCloneStatus(t("directoryPicker.cloneCancelled", { path: frame.path ?? "" }));
            return;
          } else if (frame.type === "error") {
            setCloneStatus(frame.code === "clone_cleanup_failed" ? `${formatApiError(frame)} ${frame.error ?? ""}` : formatApiError(frame));
            return;
          }
        }
      }
      setCloneStatus(t("directoryPicker.cloneInterrupted"));
    } catch (cause) {
      if (!abort.signal.aborted) setCloneStatus(requested ? t("errors.clone_uncertain") : cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (cloneAbortRef.current === abort) { cloneAbortRef.current = null; setCloneId(null); }
    }
  };

  const cancelClone = () => {
    if (!cloneId) return;
    const operation = cloneAbortRef.current;
    if (!cloneRequestedRef.current) {
      operation?.abort();
      cloneAbortRef.current = null;
      setCloneId(null);
      setCloneStatus(t("directoryPicker.cloneCancelledBeforeStart"));
      return;
    }
    setCloneStatus(t("directoryPicker.cloneCancelling"));
    void fetch("/api/projects/clone", {
      method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: cloneId, hostId: host.id }),
    }).then(async (response) => {
      if (response.ok || cloneAbortRef.current !== operation) return;
      setCloneStatus(t("errors.clone_uncertain"));
    }, () => { if (cloneAbortRef.current === operation) setCloneStatus(t("errors.clone_uncertain")); });
  };

  if (!portalTarget) return null;

  return createPortal(
    <div
      className="directory-picker-backdrop animate-fade-in"
      onClick={(event) => {
        if (event.target === event.currentTarget && !locked && !newFolderOpen) onCancel();
      }}
      style={{ position: "fixed", inset: 0, zIndex: 1002, display: "flex", alignItems: "center", justifyContent: "center", background: "var(--overlay-backdrop)" }}
    >
      <div
        className="directory-picker-panel animate-scale-in"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t(pool ? "directoryPicker.registerPoolProject" : "directoryPicker.selectDirectory")}
        tabIndex={-1}
        style={{
          width: "min(680px, calc(100vw / var(--ui-scale, 1) - 16px))",
          maxWidth: "calc(100vw / var(--ui-scale, 1) - 16px)",
          height: "min(640px, calc(100dvh / var(--ui-scale, 1) - 16px))",
          maxHeight: "calc(100dvh / var(--ui-scale, 1) - 16px)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          background: "var(--bg)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-modal)",
          boxShadow: "var(--shadow-modal)",
          outline: "none",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0, padding: "12px 18px", borderBottom: "1px solid var(--border)" }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ color: "var(--text)", fontWeight: 700, fontSize: 15 }}>{t(pool ? "directoryPicker.registerPoolProject" : "directoryPicker.selectDirectory")}</div>
            <div style={{ color: "var(--text-dim)", fontSize: 11 }}>{host.name}</div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={locked}
            title={t("directoryPicker.close")}
            aria-label={t("directoryPicker.close")}
            style={{ padding: "2px 6px", border: 0, background: "none", color: "var(--text-muted)", fontSize: 20, lineHeight: 1, cursor: locked ? "default" : "pointer", opacity: locked ? 0.5 : 1, transition: "color var(--dur-fast) var(--ease-out-warm), opacity var(--dur-fast) var(--ease-out-warm)" }}
            onMouseEnter={(e) => { if (!locked) e.currentTarget.style.color = "var(--text)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; }}
          >
            ×
          </button>
        </div>

        <form onSubmit={handlePathSubmit} style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0, padding: "10px 14px", borderBottom: breadcrumbs.length > 0 ? "none" : "1px solid var(--border)" }}>
          <button className="directory-picker-back" type="button" onClick={() => void navigateTo(parentDirectory ?? "")} disabled={!canNavigateUp} title={t("directoryPicker.goToParent")} aria-label={t("directoryPicker.goToParent")} style={{ width: 34, height: 34, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-hover)", color: "var(--text-muted)", cursor: canNavigateUp ? "pointer" : "default", opacity: canNavigateUp ? 1 : 0.45, transition: "background-color var(--dur-fast) var(--ease-out-warm), color var(--dur-fast) var(--ease-out-warm)" }} onMouseEnter={(e) => { if (canNavigateUp) { e.currentTarget.style.background = "var(--bg-selected)"; e.currentTarget.style.color = "var(--text)"; } }} onMouseLeave={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text-muted)"; }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m18 15-6-6-6 6" />
            </svg>
          </button>
          {showDrivesButton && (
            <button
              type="button"
              className="directory-picker-action"
              onClick={() => void navigateTo("")}
              disabled={locked}
              title={t("directoryPicker.drives")}
              aria-label={t("directoryPicker.drives")}
              style={{ width: 34, height: 34, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-hover)", color: "var(--text-muted)", cursor: locked ? "default" : "pointer" }}
            >
              <HardDrive size={15} strokeWidth={1.8} aria-hidden="true" />
            </button>
          )}
          <label htmlFor="directory-path" style={{ position: "absolute", width: 1, height: 1, padding: 0, margin: -1, overflow: "hidden", clip: "rect(0, 0, 0, 0)", whiteSpace: "nowrap", border: 0 }}>
            {t(pool ? "directoryPicker.poolOrigin" : "directoryPicker.directoryPath")}
          </label>
          <input
            ref={pathInputRef}
            className="directory-picker-path"
            id="directory-path"
            type="text"
            value={pathInput}
            aria-label={t(pool ? "directoryPicker.poolOrigin" : "directoryPicker.pathPlaceholder")}
            placeholder={t(pool ? "directoryPicker.poolOrigin" : "directoryPicker.pathPlaceholder")}
            autoFocus
            disabled={locked}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setPathInput(event.target.value);
              setLoadError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && isImeConfirmEnter(event)) {
                event.preventDefault();
              }
            }}
            style={{ minWidth: 0, flex: 1, height: 34, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 6, outline: "none", background: "var(--bg-panel)", color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 12, transition: "border-color var(--dur-fast) var(--ease-out-warm)" }}
          />
          <button
            className="directory-picker-action"
            type="submit"
            disabled={goDisabled}
            title={t("directoryPicker.goToDirectory")}
            style={{ minWidth: 54, height: 34, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-hover)", color: "var(--text-muted)", cursor: goDisabled ? "default" : "pointer", opacity: goDisabled ? 0.6 : 1, transition: "background-color var(--dur-fast) var(--ease-out-warm), color var(--dur-fast) var(--ease-out-warm), opacity var(--dur-fast) var(--ease-out-warm)" }}
            onMouseEnter={(e) => { if (!goDisabled) { e.currentTarget.style.background = "var(--bg-selected)"; e.currentTarget.style.color = "var(--text)"; } }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text-muted)"; }}
          >
            {t("directoryPicker.go")}
          </button>
          {nativePickerAvailable && !pool && (
            <button
              className="directory-picker-action"
              type="button"
              onClick={() => void pickNativeDirectory()}
              disabled={locked}
              title={t("directoryPicker.browse")}
              style={{ minWidth: 64, height: 34, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-hover)", color: "var(--text-muted)", cursor: locked ? "default" : "pointer", opacity: nativePickerBusy ? 0.6 : 1, transition: "background-color var(--dur-fast) var(--ease-out-warm), color var(--dur-fast) var(--ease-out-warm), opacity var(--dur-fast) var(--ease-out-warm)" }}
              onMouseEnter={(e) => { if (!locked) { e.currentTarget.style.background = "var(--bg-selected)"; e.currentTarget.style.color = "var(--text)"; } }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text-muted)"; }}
            >
              {t("directoryPicker.browse")}
            </button>
          )}
        </form>

        {breadcrumbs.length > 0 && (
          <nav
            ref={breadcrumbsRef}
            className="directory-picker-breadcrumbs"
            aria-label={t("directoryPicker.breadcrumbsLabel")}
          >
            {breadcrumbs.map((crumb, index) => (
              <span key={crumb.path} style={{ display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
                {index > 0 && <ChevronRight size={11} strokeWidth={1.8} aria-hidden="true" style={{ color: "var(--text-dim)", flexShrink: 0 }} />}
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => void navigateTo(crumb.path)}
                  className={`directory-picker-crumb${index === breadcrumbs.length - 1 ? " is-current" : ""}`}
                  title={crumb.path}
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </nav>
        )}

        <div className="directory-picker-body" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <div className="directory-picker-list" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
            {pool ? (
              <div role="status" style={{ padding: 14, color: "var(--text-dim)", fontSize: 12, lineHeight: 1.6, overflow: "auto" }}>
                {t("directoryPicker.poolPreparationHint", { pool: pool.label })}
              </div>
            ) : showInitialSkeleton ? (
              <div style={{ display: "grid", gap: 6, padding: 14 }} aria-busy="true" aria-label={t("directoryPicker.loadingDirectories")}>
                {Array.from({ length: 7 }).map((_, i) => (
                  <div
                    key={i}
                    className="skeleton"
                    style={{ height: 22, width: `${55 + ((i * 37) % 40)}%` }}
                  />
                ))}
              </div>
            ) : drives !== null ? (
              <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "8px 10px" }}>
                {drives.length > 0 ? drives.map((entry) => (
                  <button key={entry.path} disabled={locked} className="directory-picker-entry" type="button" onClick={() => void navigateTo(entry.path)} title={entry.path} style={{ width: "100%", minHeight: 30, display: "flex", alignItems: "center", gap: 7, padding: "5px 8px", border: 0, borderRadius: 5, background: "none", color: "var(--text-muted)", cursor: "pointer", textAlign: "left", fontFamily: "var(--font-mono)", fontSize: 11 }}>
                    <DriveIcon />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.name}</span>
                  </button>
                )) : <div style={{ padding: 8, color: "var(--text-dim)", fontSize: 11 }}>{t("directoryPicker.noDrives")}</div>}
              </div>
            ) : (
              <div className="directory-picker-miller" aria-busy={loading || undefined}>
                <div className="directory-picker-miller-col">
                  {directories.length > 0 ? directories.map((entry) => {
                    const isSelected = selectedEntry?.path === entry.path;
                    return (
                      <button
                        key={entry.path}
                        className={`directory-picker-entry${isSelected ? " is-selected" : ""}`}
                        type="button"
                        disabled={locked}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectLeftEntry(entry)}
                        onDoubleClick={() => void navigateTo(entry.path)}
                        title={entry.path}
                      >
                        <FolderIcon />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>{entry.name}</span>
                        <ChevronRight size={12} strokeWidth={1.8} aria-hidden="true" style={{ flexShrink: 0, opacity: isSelected ? 0.9 : 0.4 }} />
                      </button>
                    );
                  }) : (
                    <div style={{ padding: 10, color: "var(--text-dim)", fontSize: 11 }}>{t("directoryPicker.noSubdirectories")}</div>
                  )}
                </div>
                <div className="directory-picker-miller-col directory-picker-miller-preview">
                  {!selectedEntry ? (
                    <div style={{ padding: 12, color: "var(--text-dim)", fontSize: 11, lineHeight: 1.5 }}>
                      {t("directoryPicker.millerPreviewHint")}
                    </div>
                  ) : previewLoading ? (
                    <div style={{ display: "grid", gap: 6, padding: 10 }} aria-busy="true" aria-label={t("directoryPicker.loadingDirectories")}>
                      {Array.from({ length: 5 }).map((_, i) => (
                        <div key={i} className="skeleton" style={{ height: 18, width: `${50 + ((i * 29) % 42)}%` }} />
                      ))}
                    </div>
                  ) : previewError ? (
                    <div style={{ padding: 10, color: "var(--status-error)", fontSize: 11 }}>{previewError}</div>
                  ) : previewDirectories.length > 0 ? (
                    previewDirectories.map((child) => (
                      <button
                        key={child.path}
                        className="directory-picker-entry"
                        type="button"
                        disabled={locked}
                        onClick={() => void navigateTo(selectedEntry.path, { selectPath: child.path })}
                        title={child.path}
                      >
                        <FolderIcon />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>{child.name}</span>
                      </button>
                    ))
                  ) : (
                    <div style={{ padding: 10, color: "var(--text-dim)", fontSize: 11 }}>{t("directoryPicker.noSubdirectories")}</div>
                  )}
                </div>
              </div>
            )}
            {(loadError || error) && (
              <div role="alert" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "6px 12px", borderTop: "1px solid var(--border)", color: "var(--status-error)", fontSize: 11, flexShrink: 0 }}>
                <span style={{ overflowWrap: "anywhere" }}>{loadError ?? error}</span>
                <button className="load-retry-button" type="button" disabled={locked} onClick={() => void navigateTo(currentPath || undefined)} style={{ minHeight: 28, padding: "4px 8px", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: 11, fontWeight: 600 }}>{t("directoryPicker.retry")}</button>
              </div>
            )}
          </div>

          <div className="directory-picker-aux" style={{ flexShrink: 1, minHeight: 0, overflowY: "auto", padding: "8px 16px", borderTop: "1px solid var(--border)" }}>
            {!pool && (
              <div className="directory-picker-disclosure">
                <button
                  type="button"
                  className="directory-picker-disclosure-toggle"
                  aria-expanded={cloneSectionOpen}
                  onClick={() => setCloneSectionOpen((open) => !open)}
                >
                  {cloneSectionOpen ? <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" /> : <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" />}
                  <span>{t("directoryPicker.cloneSection")}</span>
                </button>
                {cloneSectionOpen && (
                  <div style={{ marginTop: 6 }}>
                    <input className="directory-picker-clone-url" type="text" value={cloneUrl} disabled={locked} onChange={(event) => { setCloneUrl(event.target.value); setCloneStatus(null); }} placeholder={t("directoryPicker.cloneUrlPlaceholder")} aria-label={t("directoryPicker.cloneUrlLabel")} autoComplete="off" spellCheck={false} style={{ width: "100%", height: 30, boxSizing: "border-box", marginBottom: 6, padding: "0 8px", background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 11 }} />
                    {cloneUrl.trim() && !cloning && !cloneStatus && (
                      <div style={{ marginBottom: 6, color: cloneTarget ? "var(--text-muted)" : "var(--status-error)", fontSize: 11, overflowWrap: "anywhere" }}>
                        {cloneTarget ? t("directoryPicker.cloneInto", { path: cloneTarget }) : t("errors.invalid_git_url")}
                      </div>
                    )}
                    {cloneStatus && <div role="status" style={{ marginBottom: 6, color: "var(--text-muted)", fontSize: 11, overflowWrap: "anywhere" }}>{cloneStatus}</div>}
                    {cloneLog && (
                      <pre ref={cloneLogRef} aria-label={t("directoryPicker.cloneOutputLabel")} tabIndex={0} style={{ maxHeight: 120, overflow: "auto", margin: "0 0 6px", padding: "6px 8px", background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text-muted)", fontFamily: "var(--font-mono)", fontSize: 11, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                        {cloneLog.replace(/\r/g, "")}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="directory-picker-disclosure">
              <button
                type="button"
                className="directory-picker-disclosure-toggle"
                aria-expanded={launchSectionOpen}
                onClick={() => setLaunchSectionOpen((open) => !open)}
              >
                {launchSectionOpen ? <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" /> : <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" />}
                <span>{t("directoryPicker.launchConfigSection")}</span>
              </button>
              {launchSectionOpen && (
                <div style={{ marginTop: 6 }}>
                  <input className="directory-picker-profile" value={profile} onChange={(event) => setProfile(event.target.value)} placeholder={t("directoryPicker.profilePlaceholder")} aria-label={t("directoryPicker.profileLabel")} aria-invalid={profileInvalid || undefined} style={{ width: "100%", height: 30, boxSizing: "border-box", marginBottom: profileInvalid || profile.trim() ? 3 : 7, padding: "0 8px", background: "var(--bg-panel)", border: `1px solid ${profileInvalid ? "var(--status-error)" : "var(--border)"}`, borderRadius: 6, color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 11 }} />
                  {profileInvalid
                    ? <div role="alert" style={{ marginBottom: 7, color: "var(--status-error)", fontSize: 11, lineHeight: 1.4 }}>{t("projectLaunchConfig.profileInvalid")}</div>
                    : profile.trim() ? <div style={{ marginBottom: 7, color: "var(--text-dim)", fontSize: 11, lineHeight: 1.4 }}>{t("projectLaunchConfig.profileRule")}</div> : null}
                  <label className="directory-picker-launch" style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 7, color: "var(--text-muted)", fontSize: 11 }}><input type="checkbox" checked={advisor} onChange={(event) => setAdvisor(event.target.checked)} />{t("projectLaunchConfig.advisorLabel")}</label>
                  <textarea className="directory-picker-extra-args" value={extraArgs} onChange={(event) => setExtraArgs(event.target.value)} placeholder={t("directoryPicker.extraArgsPlaceholder")} aria-label={t("directoryPicker.extraArgsLabel")} rows={2} style={{ width: "100%", boxSizing: "border-box", resize: "vertical", padding: "6px 8px", background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 11 }} />
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="directory-picker-footer" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexShrink: 0, padding: "10px 18px", borderTop: "1px solid var(--border)" }}>
          <div>
            {!pool && currentPath && drives === null && (
              <button
                ref={newFolderTriggerRef}
                className="directory-picker-action"
                type="button"
                disabled={locked || loading || hasUncommittedPath}
                onClick={() => {
                  setNewFolderName("");
                  setNewFolderError(null);
                  setNewFolderOpen(true);
                }}
                style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 11px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-hover)", color: "var(--text)", cursor: locked || loading || hasUncommittedPath ? "default" : "pointer", opacity: locked || loading || hasUncommittedPath ? 0.55 : 1, fontSize: 12 }}
              >
                <FolderPlus size={14} strokeWidth={1.8} aria-hidden="true" />
                <span>{t("directoryPicker.newFolder")}</span>
              </button>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {cloning ? (
              <button className="directory-picker-action" type="button" autoFocus onClick={cancelClone} style={{ padding: "6px 14px", border: "1px solid var(--border)", borderRadius: 6, background: "none", color: "var(--status-error)", cursor: "pointer", fontSize: 13 }}>{t("directoryPicker.cancelClone")}</button>
            ) : (
              <button className="directory-picker-action" type="button" onClick={onCancel} disabled={busy} style={{ padding: "6px 14px", border: "1px solid var(--border)", borderRadius: 6, background: "none", color: "var(--text-muted)", cursor: busy ? "default" : "pointer", fontSize: 13 }}>{t("directoryPicker.cancel")}</button>
            )}
            <button className="directory-picker-action" type="button" onClick={() => void submitSelection()} disabled={!canSelect} title={pool ? t("directoryPicker.registerPoolProject") : hasUncommittedPath ? t("directoryPicker.openPathBeforeSelecting") : cloneTarget ? t("directoryPicker.cloneInto", { path: cloneTarget }) : t("directoryPicker.selectCurrentDirectory")} style={{ padding: "6px 16px", border: 0, borderRadius: 6, background: "var(--accent-strong)", color: "var(--on-accent)", fontSize: 13, fontWeight: 600, opacity: canSelect ? 1 : 0.6, cursor: canSelect ? "pointer" : "default" }}>
              {busy ? t("directoryPicker.checking") : pool ? t("directoryPicker.registerPoolProject") : cloning ? t("directoryPicker.cloning") : cloneUrl.trim() ? t("directoryPicker.cloneHere") : t("directoryPicker.selectThisFolder")}
            </button>
          </div>
        </div>
      </div>

      {newFolderOpen && (
        <div
          className="directory-picker-subdialog-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget && !newFolderBusy) closeNewFolder("cancel");
          }}
        >
          <div
            ref={newFolderDialogRef}
            className="directory-picker-subdialog"
            role="dialog"
            aria-modal="true"
            aria-label={t("directoryPicker.newFolderTitle")}
            tabIndex={-1}
          >
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>
              {t("directoryPicker.newFolderTitle")}
            </div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5, overflowWrap: "anywhere" }}>
              {(() => {
                const text = t("directoryPicker.newFolderParent", { parent: effectiveTargetPath, host: host.name });
                const idx = text.indexOf(effectiveTargetPath);
                if (idx === -1) return text;
                return (
                  <>
                    {text.slice(0, idx)}
                    <strong style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}>{effectiveTargetPath}</strong>
                    {text.slice(idx + effectiveTargetPath.length)}
                  </>
                );
              })()}
            </div>
            <form onSubmit={(event) => void handleCreateSubdirectory(event)} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <label htmlFor="directory-new-folder-name" className="sr-only">
                {t("directoryPicker.newFolderNameLabel")}
              </label>
              <input
                ref={newFolderInputRef}
                id="directory-new-folder-name"
                type="text"
                value={newFolderName}
                autoFocus
                disabled={newFolderBusy}
                autoComplete="off"
                spellCheck={false}
                placeholder={t("directoryPicker.newFolderNamePlaceholder")}
                aria-label={t("directoryPicker.newFolderNameLabel")}
                onChange={(event) => {
                  setNewFolderName(event.target.value);
                  setNewFolderError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && isImeConfirmEnter(event)) {
                    event.preventDefault();
                  }
                }}
                style={{ width: "100%", height: 34, boxSizing: "border-box", padding: "0 10px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 12 }}
              />
              {newFolderError && (
                <div role="alert" style={{ fontSize: 12, color: "var(--status-error)", overflowWrap: "anywhere" }}>
                  {newFolderError}
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button
                  type="button"
                  disabled={newFolderBusy}
                  onClick={() => closeNewFolder("cancel")}
                  style={{ padding: "6px 12px", border: "1px solid var(--border)", borderRadius: 6, background: "none", color: "var(--text-muted)", cursor: newFolderBusy ? "default" : "pointer", fontSize: 12 }}
                >
                  {t("directoryPicker.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={newFolderBusy || !newFolderName.trim()}
                  style={{ padding: "6px 14px", border: 0, borderRadius: 6, background: "var(--accent-strong)", color: "var(--on-accent)", cursor: newFolderBusy || !newFolderName.trim() ? "default" : "pointer", opacity: newFolderBusy || !newFolderName.trim() ? 0.6 : 1, fontSize: 12, fontWeight: 600 }}
                >
                  {newFolderBusy ? t("directoryPicker.newFolderCreating") : t("directoryPicker.newFolderCreate")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>,
    portalTarget,
  );
}
