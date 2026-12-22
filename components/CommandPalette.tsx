"use client";

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Command } from "cmdk";
import {
  Archive,
  Check,
  Loader2,
  MessageSquare,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sun,
  X,
} from "lucide-react";
import type { ArchivedSessionInfo, SessionInfo } from "@/lib/types";
import { useI18n } from "@/lib/i18n";
import { formatApiError } from "@/lib/i18n/api-error";
import { COLOR_SCHEMES, useTheme } from "@/hooks/useTheme";
import { useModalDialog } from "@/hooks/useModalDialog";
import { compileSearchQuery, scoreSearchFields, searchField, TITLE_WEIGHT } from "@/lib/session-search";
import { toast } from "./ui/toast";
import type { CommandPaletteProps, CommandPaletteTab } from "./CommandPaletteMount";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { MessageSearchResults } from "./MessageSearchResults";

type Props = CommandPaletteProps & {
  initialOpen?: boolean;
  openRequest?: number;
  requestedTab?: CommandPaletteTab;
};

function relativeTime(value: string, locale: string): string {
  const diff = Date.now() - new Date(value).getTime();
  const mins = Math.max(0, Math.floor(diff / 60000));
  if (mins < 1) return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(0, "minute");
  if (mins < 60) return new Intl.RelativeTimeFormat(locale, { numeric: "always" }).format(-mins, "minute");
  const hours = Math.floor(mins / 60);
  if (hours < 24) return new Intl.RelativeTimeFormat(locale, { numeric: "always" }).format(-hours, "hour");
  return new Intl.RelativeTimeFormat(locale, { numeric: "always" }).format(-Math.floor(hours / 24), "day");
}

function formatArchiveBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function archiveIdentity(archive: ArchivedSessionInfo): string {
  return `${archive.hostId ?? "local"}:${archive.key}`;
}

export const CommandPalette = memo(function CommandPalette({
  onSelectSession,
  onNewSession,
  onArchiveRestored,
  onSearchHighlight,
  registerBack,
  currentModel,
  initialOpen = false,
  openRequest = 0,
  requestedTab = "all",
}: Props) {
  const { t, locale } = useI18n();
  const { isDark, mode, scheme, setMode, setScheme, toggleMode } = useTheme();
  const [open, setOpen] = useState(initialOpen);
  const [selectedTab, setActiveTab] = useState<CommandPaletteTab>(requestedTab);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const trimmedQuery = deferredQuery.trim();

  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [messageSearch, setMessageSearch] = useState(isEmbeddedCore);
  const activeTab = selectedTab === "messages" && !messageSearch ? "all" : selectedTab;
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [archives, setArchives] = useState<ArchivedSessionInfo[]>([]);
  const [archivesLoading, setArchivesLoading] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [transcriptSearch, setTranscriptSearch] = useState<{
    query: string;
    scores: Record<string, number>;
    status: "running" | "done";
  } | null>(null);

  const sessionsSeqRef = useRef(0);
  const archivesSeqRef = useRef(0);
  const lastFocusedElementRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (openRequest > 0) {
      setActiveTab(requestedTab);
      setOpen(true);
    }
  }, [openRequest, requestedTab]);

  useEffect(() => {
    if (!open || !registerBack) return;
    registerBack(() => setOpen(false));
    return () => registerBack(null);
  }, [open, registerBack]);

  useEffect(() => {
    if (!open || messageSearch) return;
    // Paired OMP servers before 0.9 still support the normal session search.
    const controller = new AbortController();
    void fetch("/api/app-info", { signal: controller.signal })
      .then((res) => res.ok ? res.json() : null)
      .then((info) => {
        if (!controller.signal.aborted && info?.capabilities?.messageSearch === true) setMessageSearch(true);
      })
      .catch(() => { /* Capability discovery is optional for older servers. */ });
    return () => controller.abort();
  }, [open, messageSearch]);

  const loadSessions = useCallback(() => {
    const seq = ++sessionsSeqRef.current;
    setSessionsLoading(true);
    void fetch("/api/sessions")
      .then((response) => (response.ok ? response.json() as Promise<{ sessions?: SessionInfo[] }> : Promise.reject(new Error("request failed"))))
      .then((data) => {
        if (seq !== sessionsSeqRef.current) return;
        setSessions(Array.isArray(data.sessions) ? data.sessions : []);
      })
      .catch(() => {
        if (seq !== sessionsSeqRef.current) return;
        setSessions([]);
      })
      .finally(() => {
        if (seq !== sessionsSeqRef.current) return;
        setSessionsLoading(false);
      });
  }, []);

  const loadArchives = useCallback(() => {
    const seq = ++archivesSeqRef.current;
    setArchivesLoading(true);
    void fetch("/api/sessions/archive", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() as Promise<{ archives?: ArchivedSessionInfo[] }> : Promise.reject(new Error("request failed"))))
      .then((data) => {
        if (seq !== archivesSeqRef.current) return;
        setArchives(Array.isArray(data.archives) ? data.archives : []);
      })
      .catch(() => {
        if (seq !== archivesSeqRef.current) return;
        setArchives([]);
      })
      .finally(() => {
        if (seq !== archivesSeqRef.current) return;
        setArchivesLoading(false);
      });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => {
          const next = !value;
          if (next) setActiveTab("all");
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const dialogRef = useModalDialog<HTMLDivElement>({ onClose: () => setOpen(false), active: open });

  useEffect(() => {
    if (open) {
      lastFocusedElementRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      loadSessions();
      loadArchives();
    } else {
      setQuery("");
      setTranscriptSearch(null);
      lastFocusedElementRef.current?.focus();
      lastFocusedElementRef.current = null;
    }
  }, [open, loadSessions, loadArchives]);

  // Debounced live transcript search via /api/sessions/search?q=
  useEffect(() => {
    if (!open || !trimmedQuery || activeTab === "archived" || activeTab === "messages") return;
    const activeQuery = trimmedQuery;
    const controller = new AbortController();
    let superseded = false;

    const timer = window.setTimeout(async () => {
      setTranscriptSearch({ query: activeQuery, scores: {}, status: "running" });
      let pending: Record<string, number> = {};
      let lastFlush = 0;
      const flush = () => {
        if (Object.keys(pending).length === 0) return;
        const batch = pending;
        pending = {};
        lastFlush = Date.now();
        setTranscriptSearch((prev) => (
          prev?.query === activeQuery ? { ...prev, scores: { ...prev.scores, ...batch } } : prev
        ));
      };
      try {
        const res = await fetch(`/api/sessions/search?q=${encodeURIComponent(activeQuery)}`, {
          signal: controller.signal,
        });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffered = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffered += decoder.decode(value, { stream: true });
          const lines = buffered.split("\n");
          buffered = lines.pop() ?? "";
          for (const line of lines) {
            const parsed: unknown = line ? JSON.parse(line) : null;
            if (!parsed || typeof parsed !== "object" || !("scores" in parsed) || !parsed.scores || typeof parsed.scores !== "object") continue;
            for (const [id, score] of Object.entries(parsed.scores)) {
              if (typeof score === "number") pending[id] = score;
            }
          }
          if (Date.now() - lastFlush >= 200) flush();
        }
      } catch {
        // Ignore aborts/errors cleanly; title and already streamed hits remain visible.
      }
      if (superseded) return;
      flush();
      setTranscriptSearch((prev) => (prev?.query === activeQuery ? { ...prev, status: "done" } : prev));
    }, 250);

    return () => {
      superseded = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, trimmedQuery, activeTab]);

  const currentTranscriptSearch = transcriptSearch?.query === trimmedQuery ? transcriptSearch : null;

  const matchedSessions = useMemo(() => {
    const compiled = compileSearchQuery(trimmedQuery);
    if (!compiled) {
      return sessions.map((session) => ({ session, transcriptOnly: false, score: 0 }));
    }
    const serverScores = currentTranscriptSearch?.scores;
    const out: Array<{ session: SessionInfo; transcriptOnly: boolean; score: number }> = [];
    for (const session of sessions) {
      const localScore = scoreSearchFields(
        [searchField(session.name ?? "", TITLE_WEIGHT), searchField(session.cwd ?? "", 1), searchField(session.id, 1)],
        compiled,
      );
      const serverScore = serverScores?.[session.id];
      const hasServer = typeof serverScore === "number" && serverScore > 0;
      if (localScore !== null || hasServer) {
        out.push({
          session,
          transcriptOnly: localScore === null && hasServer,
          score: Math.max(localScore ?? 0, hasServer ? serverScore : 0),
        });
      }
    }
    out.sort((a, b) => b.score - a.score);
    return out;
  }, [sessions, trimmedQuery, currentTranscriptSearch]);

  const matchedArchives = useMemo(() => {
    const lower = trimmedQuery.toLowerCase();
    if (!lower) return archives;
    return archives.filter((archive) => (
      (archive.name ?? "").toLowerCase().includes(lower)
      || archive.id.toLowerCase().includes(lower)
      || (archive.cwd ?? "").toLowerCase().includes(lower)
      || (archive.firstMessage ?? "").toLowerCase().includes(lower)
      || (archive.status ?? "").toLowerCase().includes(lower)
    ));
  }, [archives, trimmedQuery]);

  const filteredThemes = useMemo(() => {
    const lower = trimmedQuery.toLowerCase();
    const modes = [
      { key: "mode-light", label: t("commandPalette.modeLight") || t("settingsConfig.appearanceLight"), modeValue: "light" as const },
      { key: "mode-dark", label: t("commandPalette.modeDark") || t("settingsConfig.appearanceDark"), modeValue: "dark" as const },
      { key: "mode-system", label: t("commandPalette.modeSystem") || t("appShell.themeSystem"), modeValue: "system" as const },
    ];
    const themeHeading = (t("commandPalette.themes") || "theme").toLowerCase();
    const matchedModes = !lower || themeHeading.includes(lower)
      ? modes
      : modes.filter((m) => m.label.toLowerCase().includes(lower) || m.modeValue.includes(lower));
    const matchedSchemes = COLOR_SCHEMES.filter((item) => {
      if (!lower || themeHeading.includes(lower)) return true;
      const label = (t(item.nameKey) || item.fallbackName).toLowerCase();
      return label.includes(lower) || item.fallbackName.toLowerCase().includes(lower);
    });
    return { matchedModes, matchedSchemes };
  }, [trimmedQuery, t]);

  const actionItems = useMemo(() => {
    const lower = trimmedQuery.toLowerCase();
    const all = [
      { id: "new-session", label: t("commandPalette.newSession") },
      { id: "open-archived", label: t("commandPalette.openArchived") },
      { id: "toggle-theme", label: t("commandPalette.toggleTheme") },
    ];
    if (!lower) return all;
    return all.filter((item) => item.label.toLowerCase().includes(lower));
  }, [trimmedQuery, t]);

  const showModelSection = useMemo(() => {
    if (!trimmedQuery) return true;
    const lower = trimmedQuery.toLowerCase();
    const hay = `${t("commandPalette.models")} ${t("commandPalette.currentModel")} ${currentModel ?? ""}`.toLowerCase();
    return hay.includes(lower);
  }, [trimmedQuery, currentModel, t]);

  const handleRestoreArchive = useCallback(async (archive: ArchivedSessionInfo) => {
    const aid = archiveIdentity(archive);
    if (restoringId || archive.restorePending) return;
    setRestoringId(aid);
    try {
      const res = await fetch("/api/sessions/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: archive.key, hostId: archive.hostId ?? "local" }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({})) as { error?: string; code?: string; host?: string };
        throw new Error(
          payload.code === "host_offline" && payload.host
            ? t("archiveBrowser.restoreHostOffline", { host: payload.host })
            : formatApiError(payload, `errors.http${res.status}`),
        );
      }
      const data = (await res.json()) as { ok?: boolean; sessionId?: string };
      const restoredSessionId = data.sessionId || archive.id;
      toast.success(t("archiveBrowser.restoreSuccess", {
        name: archive.name || archive.firstMessage.slice(0, 30) || archive.id.slice(0, 10),
      }));
      setArchives((prev) => prev.filter((item) => archiveIdentity(item) !== aid));
      onArchiveRestored?.(restoredSessionId);
      setOpen(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toast.error(t("archiveBrowser.restoreFailed", { detail: message }));
    } finally {
      setRestoringId(null);
    }
  }, [restoringId, t, onArchiveRestored]);

  if (!open || typeof document === "undefined") return null;

  const choose = (action: () => void) => {
    action();
    setOpen(false);
  };

  const showSessions = activeTab === "all" || activeTab === "sessions";
  const showArchived = activeTab === "archived" || (activeTab === "all" && trimmedQuery.length > 0 && matchedArchives.length > 0);
  const showCommands = activeTab === "all";
  const hasVisibleSessions = showSessions && matchedSessions.length > 0;
  const hasVisibleArchives = showArchived && matchedArchives.length > 0;
  const hasVisibleCommands = showCommands && (
    actionItems.length > 0
    || filteredThemes.matchedModes.length > 0
    || filteredThemes.matchedSchemes.length > 0
    || showModelSection
  );
  const nothingFound = activeTab !== "messages" && !hasVisibleSessions && !hasVisibleArchives && !hasVisibleCommands;

  const tabLabels = {
    all: "commandPalette.tabAll",
    sessions: "commandPalette.tabSessions",
    messages: "commandPalette.tabMessages",
    archived: "commandPalette.tabArchived",
  };

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={t("commandPalette.unifiedLabel")}
      className="cmdp-backdrop"
      data-testid="command-palette-dialog"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) setOpen(false);
      }}
    >
      <Command label={t("commandPalette.unifiedLabel")} role="presentation" shouldFilter={false} className="cmdp-dialog">
        <div className="cmdp-input-row">
          <Search size={16} strokeWidth={1.9} className="cmdp-input-icon" aria-hidden="true" />
          <Command.Input
            ref={inputRef}
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder={t(activeTab === "messages" ? "commandPalette.messagePlaceholder" : "commandPalette.unifiedPlaceholder")}
            data-testid="command-palette-input"
            className="cmdp-input"
          />
          {query.length > 0 && (
            <button
              type="button"
              className="cmdp-clear-btn ui-focus-ring"
              aria-label={t("commandPalette.clear")}
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              <X size={14} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="cmdp-cancel ui-focus-ring" onClick={() => setOpen(false)}>
            {t("chatInput.cancel")}
          </button>
        </div>

        <div className="cmdp-tabs-bar">
          <div className="cmdp-tabs" role="tablist">
            {(Object.keys(tabLabels) as CommandPaletteTab[]).map((tabKey) => {
              if (tabKey === "messages" && !messageSearch) return null;
              const labelKey = tabLabels[tabKey];
              return (
                <button
                  key={tabKey}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tabKey}
                  data-testid={`command-palette-tab-${tabKey}`}
                  className={`cmdp-tab ui-focus-ring${activeTab === tabKey ? " active" : ""}`}
                  onClick={() => {
                    setActiveTab(tabKey);
                    inputRef.current?.focus();
                  }}
                >
                  <span>{t(labelKey)}</span>
                  {tabKey === "archived" && (
                    <span className="cmdp-tab-count">{archives.length}</span>
                  )}
                </button>
              );
            })}
          </div>
          {activeTab === "archived" && (
            <button
              type="button"
              className="cmdp-clear-btn ui-focus-ring"
              aria-label={t("archiveBrowser.refresh")}
              title={t("archiveBrowser.refresh")}
              disabled={archivesLoading}
              onClick={loadArchives}
            >
              <RefreshCw size={13} className={archivesLoading ? "animate-spin" : undefined} aria-hidden="true" />
            </button>
          )}
        </div>

        {trimmedQuery.length > 0 && currentTranscriptSearch?.status === "running" && showSessions && (
          <div className="cmdp-status-bar" role="status" aria-live="polite">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            <span>{t("commandPalette.searchingMessages")}</span>
          </div>
        )}

        <Command.List className="cmdp-list">
          {nothingFound && (
            <div className="cmdp-empty" data-testid="command-palette-empty">
              {sessionsLoading || archivesLoading
                ? t("appShell.loading")
                : activeTab === "archived" && archives.length === 0
                  ? t("commandPalette.archivedEmpty")
                  : t("commandPalette.empty")}
            </div>
          )}

          {activeTab === "messages" && (
            <MessageSearchResults
              key={trimmedQuery}
              query={trimmedQuery}
              sessions={sessions}
              onPick={(session, entryId) => choose(() => {
                onSearchHighlight?.(`"${trimmedQuery}"`, { sessionId: session.id, entryId, ordinal: 0 });
                onSelectSession(session);
              })}
            />
          )}

          {hasVisibleSessions && (
            <Command.Group heading={t("commandPalette.sessions")}>
              {matchedSessions.slice(0, trimmedQuery ? 30 : 25).map(({ session, transcriptOnly }) => (
                <Command.Item
                  key={session.id}
                  value={`${session.name ?? session.id} ${session.cwd}`}
                  className="cmdp-item"
                  data-testid={`command-palette-session-${session.id}`}
                  onSelect={() => choose(() => {
                    onSearchHighlight?.(trimmedQuery);
                    onSelectSession(session);
                  })}
                >
                  <MessageSquare size={15} color="var(--accent)" style={{ flexShrink: 0 }} aria-hidden="true" />
                  <div className="cmdp-item-main">
                    <span className="cmdp-item-title">{session.name || session.id}</span>
                    {session.cwd && <span className="cmdp-item-sub">{session.cwd}</span>}
                  </div>
                  {transcriptOnly && (
                    <span className="cmdp-match-badge">{t("commandPalette.transcriptMatch")}</span>
                  )}
                  <span style={{ color: "var(--text-dim)", fontSize: 11, flexShrink: 0 }}>
                    {relativeTime(session.modified, locale)}
                  </span>
                </Command.Item>
              ))}
            </Command.Group>
          )}

          {hasVisibleArchives && (
            <Command.Group heading={t("commandPalette.archivedGroup")}>
              {matchedArchives.slice(0, activeTab === "archived" ? 50 : 15).map((archive) => {
                const aid = archiveIdentity(archive);
                const restoring = restoringId === aid;
                const displayName = archive.name || archive.firstMessage?.slice(0, 50) || archive.id.slice(0, 12);
                return (
                  <div key={aid} className="cmdp-archive-row" data-testid={`command-palette-archive-${archive.key}`}>
                    <Archive size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} aria-hidden="true" />
                    <div className="cmdp-item-main">
                      <span className="cmdp-item-title">{displayName}</span>
                      <span className="cmdp-item-sub">
                        {archive.cwd || archive.id} · {archive.messageCount} msgs · {formatArchiveBytes(archive.size)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="cmdp-restore-btn ui-focus-ring"
                      data-testid={`command-palette-restore-${archive.key}`}
                      disabled={restoring || Boolean(archive.restorePending)}
                      onClick={() => { void handleRestoreArchive(archive); }}
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                      <span>{restoring ? t("commandPalette.restoring") : t("commandPalette.restore")}</span>
                    </button>
                  </div>
                );
              })}
            </Command.Group>
          )}

          {showCommands && actionItems.length > 0 && (
            <Command.Group heading={t("commandPalette.actions")}>
              {actionItems.map((act) => (
                <Command.Item
                  key={act.id}
                  value={act.label}
                  className="cmdp-item"
                  onSelect={() => {
                    if (act.id === "new-session") choose(onNewSession);
                    else if (act.id === "open-archived") {
                      setActiveTab("archived");
                      inputRef.current?.focus();
                    } else if (act.id === "toggle-theme") choose(toggleMode);
                  }}
                >
                  {act.id === "new-session" && <Plus size={15} color="var(--accent)" aria-hidden="true" />}
                  {act.id === "open-archived" && <Archive size={15} color="var(--accent)" aria-hidden="true" />}
                  {act.id === "toggle-theme" && (isDark ? <Sun size={15} color="var(--accent)" aria-hidden="true" /> : <Moon size={15} color="var(--accent)" aria-hidden="true" />)}
                  <span>{act.label}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}

          {showCommands && (filteredThemes.matchedModes.length > 0 || filteredThemes.matchedSchemes.length > 0) && (
            <Command.Group heading={t("commandPalette.themes") || "Color palette / Theme"}>
              {filteredThemes.matchedModes.map((m) => (
                <Command.Item
                  key={m.key}
                  value={m.label}
                  className="cmdp-item"
                  onSelect={() => choose(() => setMode(m.modeValue))}
                >
                  {m.modeValue === "light" && <Sun size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} aria-hidden="true" />}
                  {m.modeValue === "dark" && <Moon size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} aria-hidden="true" />}
                  {m.modeValue === "system" && <Monitor size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} aria-hidden="true" />}
                  <span style={{ flex: 1 }}>{m.label}</span>
                  {mode === m.modeValue && <Check size={14} color="var(--accent)" aria-hidden="true" />}
                </Command.Item>
              ))}
              {filteredThemes.matchedSchemes.map((item) => {
                const label = t(item.nameKey) || item.fallbackName;
                const activeVariant = isDark ? item.dark : item.light;
                return (
                  <Command.Item
                    key={item.id}
                    value={`${label} ${item.fallbackName}`}
                    className="cmdp-item"
                    onSelect={() => choose(() => setScheme(item.id))}
                  >
                    <span
                      style={{
                        width: 14,
                        height: 14,
                        borderRadius: "50%",
                        background: `linear-gradient(135deg, ${item.light.bg} 50%, ${item.dark.bg} 50%)`,
                        border: `1.5px solid ${activeVariant.accent}`,
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {label}
                    </span>
                    {scheme === item.id && <Check size={14} color="var(--accent)" aria-hidden="true" />}
                  </Command.Item>
                );
              })}
            </Command.Group>
          )}

          {showCommands && showModelSection && (
            <Command.Group heading={t("commandPalette.models")}>
              <Command.Item
                value={currentModel ?? t("commandPalette.currentModel")}
                disabled
                className="cmdp-item"
                style={{ color: "var(--text-muted)", fontSize: 13 }}
              >
                {t("commandPalette.currentModel")}: {currentModel ?? t("commandPalette.notAvailable")}
              </Command.Item>
            </Command.Group>
          )}
        </Command.List>

        <div className="cmdp-footer">{t("commandPalette.hints")}</div>
      </Command>
    </div>,
    document.body,
  );
});
