"use client";

import { Command } from "cmdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import type { SessionSearchHit, SessionSearchPage } from "@/lib/session-message-search";
import type { SessionInfo } from "@/lib/types";
import { toast } from "./ui/toast";

// Mounted per query. A page with no hits can still have a continuation when
// a byte/time budget was reached. Keep those pages distinct from "no results".
export function MessageSearchResults({ query, sessions, onPick }: {
  query: string;
  sessions: SessionInfo[];
  onPick: (session: SessionInfo, entryId: string) => void;
}) {
  const { t } = useI18n();
  const [hits, setHits] = useState<SessionSearchHit[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async (next: string | null) => {
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ q: query });
    if (next) params.set("cursor", next);
    try {
      const res = await fetch(`/api/sessions/messages/search?${params}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!res.ok) {
        if (res.status === 409) {
          setCursor(null);
          setError("commandPalette.searchExpired");
        } else {
          setError(res.status === 429 ? "commandPalette.searchBusy" : "fileExplorer.searchFailed");
        }
        return;
      }
      const page = await res.json() as SessionSearchPage;
      if (controller.signal.aborted) return;
      setHits((prev) => next ? [...prev, ...page.results] : page.results);
      setSkipped((prev) => (next ? prev : 0) + page.skippedFiles);
      setCursor(page.cursor);
    } catch {
      if (!controller.signal.aborted) setError("fileExplorer.searchFailed");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    if (!query || query.length > 200) return;
    const timer = window.setTimeout(() => void load(null), 220);
    return () => {
      window.clearTimeout(timer);
      request.current?.abort();
    };
  }, [load, query]);

  const local = new Map(sessions.filter((s) => !s.hostId || s.hostId === "local").map((s) => [s.id, s]));
  const status = !query ? "" : query.length > 200 ? "commandPalette.messageLimit"
    : error || (loading ? "commandPalette.searchingMessages" : !hits.length && !cursor ? "commandPalette.empty" : "");
  return (
    <>
      <div className="cmdp-scope">
        {t(isEmbeddedCore() ? "commandPalette.deviceScope" : "commandPalette.localScope")}
        {skipped > 0 && <span>{t("commandPalette.skipped", { count: skipped })}</span>}
      </div>
      {hits.map((hit) => {
        const session = local.get(hit.sessionId);
        const id = hit.sessionId + ":" + hit.entryId;
        return (
          <Command.Item
            key={id}
            value={id}
            className="cmdp-item cmdp-message"
            onSelect={() => {
              if (session) onPick(session, hit.entryId);
              else toast.error(t("commandPalette.sessionGone"));
            }}
          >
            <div className="cmdp-item-main">
              <span className="cmdp-item-title">{session?.name || hit.title || session?.firstMessage || hit.cwd || hit.sessionId}</span>
              <span className="cmdp-snippet">
                {hit.snippet.slice(0, hit.matchStart)}<mark>{hit.snippet.slice(hit.matchStart, hit.matchEnd)}</mark>{hit.snippet.slice(hit.matchEnd)}
              </span>
            </div>
            <small>{t(hit.role === "user" ? "appShell.statUser" : "appShell.statAssistant")}</small>
          </Command.Item>
        );
      })}
      {status && <div className="cmdp-empty" role="status">{t(status)}</div>}
      {!loading && (cursor || error) && (
        <Command.Item className="cmdp-item cmdp-message-more" value="more-messages" onSelect={() => void load(cursor)}>
          {t(error ? "chatWindow.retry" : "sessionSidebar.loadMoreMatches")}
        </Command.Item>
      )}
    </>
  );
}
