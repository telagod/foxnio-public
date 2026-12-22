"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import { sendAgentCommand } from "@/lib/agent-client";
import { useI18n } from "@/lib/i18n";
import { formatCost, formatDuration, formatTokens } from "@/lib/subagent-format";
import { parseSubagentProgress, type SubagentActivityEvent, type SubagentSnapshotLike } from "@/lib/subagent-types";
import type { SubagentInfo } from "@/hooks/useAgentSession";
import type { AgentMessage, ToolResultMessage } from "@/lib/types";
import {
  CompletionBlock,
  SubagentDetails,
  TaskBlock,
} from "./SubagentTranscript";

/** Compact, defensive row for one raw transcript message (content may be a
 * string, a block array, or absent — legacy pi / omp RPC shapes). */
function SubagentTranscriptRow({ message }: { message: AgentMessage }) {
  const label = message.role === "user" ? "U" : message.role === "assistant" ? "A" : "R";
  const labelColor = message.role === "user" ? "var(--accent)" : message.role === "assistant" ? "var(--text-muted)" : "var(--text-dim)";
  const rawContent = (message as ToolResultMessage).content;
  const blocks: Array<{ type: string; text?: unknown }> = typeof rawContent === "string"
    ? [{ type: "text", text: rawContent }]
    : Array.isArray(rawContent)
      ? rawContent as Array<{ type: string; text?: unknown }>
      : [];
  const text = blocks
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n")
    .slice(0, 400);
  const isError = (message as ToolResultMessage).isError === true;
  return (
    <div style={{ display: "flex", gap: 8, minWidth: 0 }}>
      <span style={{ flexShrink: 0, fontSize: 10, fontFamily: "var(--font-mono)", color: labelColor, paddingTop: 2 }}>{label}</span>
      <div
        style={{
          fontSize: message.role === "toolResult" || message.role === "assistant" ? 11.5 : 12.5,
          lineHeight: 1.55,
          minWidth: 0,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          color: message.role === "toolResult" ? "var(--text-muted)" : "var(--text)",
          fontFamily: message.role === "toolResult" ? "var(--font-mono)" : "inherit",
        }}
      >
        {message.role === "assistant" && typeof rawContent !== "string" && Array.isArray(rawContent)
          ? rawContent.map((block, i) => (
              <div key={i}>
                {block && typeof block === "object" && (block as { type?: unknown }).type === "toolCall"
                  // Cap the input JSON at the same 400-char budget as plain
                  // text rows: a big file write/edit must not freeze the
                  // panel with one unbounded row.
                  ? `→ ${(block as { toolName?: unknown }).toolName ?? "tool"} ${JSON.stringify((block as { input?: unknown }).input ?? {}).slice(0, 400)}`
                  : block && typeof block === "object" && (block as { type?: unknown }).type === "text"
                    ? ((block as { text?: unknown }).text as string) ?? ""
                    : ""}
              </div>
            ))
          : text || (message.role === "user" || message.role === "assistant" ? "" : isError ? "(error)" : "(no output)")}
      </div>
    </div>
  );
}

interface SubagentMessagesPage {
  sessionFile: string;
  fromByte: number;
  nextByte: number;
  reset?: boolean;
  messages: AgentMessage[];
  totalBytes?: number;
  error?: string;
}

export interface SubagentSidePanelProps {
  subagentId: string;
  sessionId: string | null;
  hostId: string;
  cwd?: string | null;
  agent?: string;
  description?: string;
  task?: string;
  liveSubagent?: SubagentInfo | null;
  transcriptVersion?: number;
  events?: SubagentActivityEvent[];
  active?: boolean;
  onOpenFile?: (filePath: string) => void;
}

export function SubagentSidePanel({
  subagentId,
  sessionId,
  agent: initialAgent,
  description: initialDescription,
  task: initialTask,
  liveSubagent,
  transcriptVersion = 0,
  events,
  active = true,
  onOpenFile,
}: SubagentSidePanelProps) {
  const { t } = useI18n();
  const [detail, setDetail] = useState<SubagentSnapshotLike | null>(null);
  const [completion, setCompletion] = useState<string | null>(null);
  const [completionTruncated, setCompletionTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [transcriptMessages, setTranscriptMessages] = useState<AgentMessage[]>([]);
  const [transcriptNextByte, setTranscriptNextByte] = useState(0);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const [transcriptExhausted, setTranscriptExhausted] = useState(false);

  const requestSeqRef = useRef(0);
  const transcriptRequestSeqRef = useRef(0);
  const refetchedVersionRef = useRef(0);
  const refetchedTranscriptVersionRef = useRef(0);
  const latestVersionRef = useRef(0);
  const versionDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedKeyRef = useRef<string | null>(null);

  const live = liveSubagent?.source !== "history";

  const fetchCompletion = useCallback(async () => {
    if (!sessionId || !subagentId) throw new Error("No session");
    const res = await fetch(
      `/api/sessions/${encodeURIComponent(sessionId)}/subagents/${encodeURIComponent(subagentId)}?mode=completion`,
    );
    if (res.status === 404) return { completion: null, truncated: false };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as { completion: string | null; truncated: boolean };
  }, [sessionId, subagentId]);

  const fetchTranscriptPage = useCallback(
    async (startByte: number): Promise<SubagentMessagesPage> => {
      if (!sessionId || !subagentId) throw new Error("No session");
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(sessionId)}/subagents/${encodeURIComponent(subagentId)}?fromByte=${startByte}`,
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        throw new Error(typeof body?.error === "string" && body.error ? body.error : `HTTP ${res.status}`);
      }
      const page = (await res.json()) as SubagentMessagesPage;
      if (typeof page.error === "string") throw new Error(page.error);
      return page;
    },
    [sessionId, subagentId],
  );

  const loadTranscriptPage = useCallback(
    async (startByte: number) => {
      if (!sessionId || !subagentId) return;
      const seq = ++transcriptRequestSeqRef.current;
      setTranscriptLoading(true);
      setTranscriptError(null);
      try {
        const page = await fetchTranscriptPage(startByte);
        if (seq !== transcriptRequestSeqRef.current) return;
        if (page.reset) setTranscriptMessages(page.messages);
        else setTranscriptMessages((prev) => [...prev, ...page.messages]);
        setTranscriptNextByte(page.nextByte);
        const complete =
          typeof page.totalBytes === "number" ? page.nextByte >= page.totalBytes : page.messages.length === 0;
        setTranscriptExhausted(complete || page.nextByte <= page.fromByte);
      } catch (e) {
        if (seq !== transcriptRequestSeqRef.current) return;
        setTranscriptError(e instanceof Error ? e.message : String(e));
      } finally {
        if (seq === transcriptRequestSeqRef.current) setTranscriptLoading(false);
      }
    },
    [sessionId, subagentId, fetchTranscriptPage],
  );

  const load = useCallback(async () => {
    if (!sessionId || !subagentId) return;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const found = await fetchCompletion();
      if (found.completion === null && live) {
        const result = await sendAgentCommand<{ subagents?: SubagentSnapshotLike[] }>(sessionId, {
          type: "get_subagents",
        });
        const snap = (result.subagents ?? []).find((s) => s.id === subagentId);
        if (seq !== requestSeqRef.current) return;
        if (snap) setDetail(snap);
      }
      if (seq !== requestSeqRef.current) return;
      setCompletion(found.completion);
      setCompletionTruncated(found.truncated);
    } catch (e) {
      if (seq !== requestSeqRef.current) return;
      refetchedVersionRef.current = 0;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [fetchCompletion, live, sessionId, subagentId]);

  useEffect(() => {
    if (!active || !sessionId || !subagentId) return;
    const key = `${sessionId}|${subagentId}`;
    if (loadedKeyRef.current === key) return;
    loadedKeyRef.current = key;
    requestSeqRef.current += 1;
    transcriptRequestSeqRef.current += 1;
    setCompletion(null);
    setCompletionTruncated(false);
    setError(null);
    setDetail(null);
    setTranscriptOpen(false);
    setTranscriptMessages([]);
    setTranscriptNextByte(0);
    setTranscriptExhausted(false);
    setTranscriptError(null);
    setTranscriptLoading(false);
    refetchedVersionRef.current = 0;
    refetchedTranscriptVersionRef.current = 0;
    latestVersionRef.current = 0;
    void load();
  }, [active, load, sessionId, subagentId]);

  useEffect(() => {
    if (!active || !sessionId || transcriptVersion === 0) return;
    const completionDone =
      loading || (transcriptVersion === refetchedVersionRef.current && transcriptVersion === latestVersionRef.current);
    const transcriptDone = transcriptVersion === refetchedTranscriptVersionRef.current;
    if (completionDone && transcriptDone) return;
    latestVersionRef.current = transcriptVersion;
    if (versionDebounceTimerRef.current) clearTimeout(versionDebounceTimerRef.current);
    versionDebounceTimerRef.current = setTimeout(() => {
      versionDebounceTimerRef.current = null;
      if (!loading && refetchedVersionRef.current !== latestVersionRef.current) {
        refetchedVersionRef.current = latestVersionRef.current;
        void load();
      }
      if (transcriptOpen && !transcriptLoading && refetchedTranscriptVersionRef.current !== latestVersionRef.current) {
        refetchedTranscriptVersionRef.current = latestVersionRef.current;
        void loadTranscriptPage(transcriptNextByte);
      }
    }, 600);
    return () => {
      if (versionDebounceTimerRef.current) clearTimeout(versionDebounceTimerRef.current);
    };
  }, [active, load, loadTranscriptPage, loading, sessionId, transcriptLoading, transcriptNextByte, transcriptOpen, transcriptVersion]);

  const agent = detail?.agent ?? liveSubagent?.agent ?? initialAgent ?? "";
  const description = detail?.description ?? liveSubagent?.description ?? initialDescription ?? "";
  const task = detail?.task ?? liveSubagent?.task ?? liveSubagent?.assignment ?? initialTask ?? "";
  const sessionFile = detail?.sessionFile ?? liveSubagent?.sessionFile;
  const progress = liveSubagent?.progress;
  const historyTokens = formatTokens(progress?.tokens);
  const historyMeta =
    liveSubagent?.source === "history"
      ? [
          historyTokens ? t("chatWindow.tokensUnit", { count: historyTokens }) : null,
          formatCost(progress?.cost),
          formatDuration(progress?.durationMs),
        ]
          .filter(Boolean)
          .join(" · ")
      : null;
  const recentEvents = live && !completion && events && events.length > 0 ? events.slice(-4) : null;

  return (
    <div className="subagent-side-panel">
      <div className="subagent-side-panel-header">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontFamily: "var(--font-mono)", color: "var(--accent)", fontSize: 13.5, fontWeight: 600, overflowWrap: "anywhere" }}>
              {subagentId}
            </span>
            {agent && (
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-dim)" }}>
                {agent}
              </span>
            )}
          </div>
          {description && (
            <div style={{ fontSize: 12, color: "var(--text-muted)", overflowWrap: "anywhere", marginTop: 2 }}>
              {description}
            </div>
          )}
          <SubagentDetails
            agent={agent}
            resolvedModel={progress?.resolvedModel ?? parseSubagentProgress(detail?.progress)?.resolvedModel}
            file={sessionFile}
          />
          {historyMeta && (
            <div style={{ fontSize: 10.5, color: "var(--text-dim)", fontFamily: "var(--font-mono)", marginTop: 2 }}>
              {historyMeta}
            </div>
          )}
        </div>
        {sessionFile && onOpenFile && (
          <button
            type="button"
            onClick={() => onOpenFile(sessionFile)}
            className="diff-review-open-file ui-focus-ring"
          >
            <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
            <span>{t("subagentTranscript.openSessionFile")}</span>
          </button>
        )}
      </div>

      {recentEvents && (
        <div
          aria-live="polite"
          style={{
            display: "grid",
            gap: 2,
            padding: "6px 10px",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-control)",
            background: "var(--bg-panel)",
          }}
        >
          {recentEvents.map((event, i) => (
            <div
              key={i}
              style={{
                display: "flex",
                gap: 6,
                fontSize: 11,
                fontFamily: "var(--font-mono)",
                color: event.kind === "tool" ? "var(--accent)" : "var(--text-muted)",
                minWidth: 0,
              }}
            >
              <span style={{ color: "var(--text-dim)", flexShrink: 0 }}>
                {event.kind === "tool" ? "·" : event.kind === "notice" ? "!" : "»"}
              </span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{event.label}</span>
            </div>
          ))}
        </div>
      )}

      {error ? (
        <div style={{ fontSize: 12, color: "var(--status-error)" }}>{error}</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <TaskBlock task={task} sourceSessionId={sessionId} />
          <CompletionBlock completion={completion} truncated={completionTruncated} sourceSessionId={sessionId} />
          {loading && <div style={{ fontSize: 11, color: "var(--text-dim)" }}>{t("subagentTranscript.loading")}</div>}
          <button
            type="button"
            aria-expanded={transcriptOpen}
            onClick={() => {
              const next = !transcriptOpen;
              setTranscriptOpen(next);
              if (next && transcriptMessages.length === 0 && !transcriptLoading) {
                void loadTranscriptPage(0);
              }
            }}
            style={{
              alignSelf: "flex-start",
              background: "none",
              border: "none",
              color: "var(--accent)",
              cursor: "pointer",
              fontSize: 12,
              fontFamily: "inherit",
              padding: 0,
            }}
          >
            {transcriptOpen ? t("subagentTranscript.hideTranscript") : t("subagentTranscript.showTranscript")}
          </button>
          {transcriptOpen && (
            <div
              style={{
                display: "grid",
                gap: 8,
                padding: "10px 12px",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-card)",
                background: "var(--bg-panel)",
              }}
            >
              {transcriptError && transcriptMessages.length > 0 && (
                <div style={{ padding: "6px 8px", border: "1px solid color-mix(in srgb, var(--status-error) 40%, var(--border))", borderRadius: "var(--radius-control)", fontSize: 12, color: "var(--status-error)" }}>
                  {transcriptError}
                </div>
              )}
              {transcriptMessages.length === 0 && !transcriptLoading ? (
                <div style={{ fontSize: 12, color: transcriptError ? "var(--status-error)" : "var(--text-dim)", fontStyle: transcriptError ? "normal" : "italic" }}>
                  {transcriptError ?? t("subagentTranscript.noMessages")}
                </div>
              ) : (
                transcriptMessages.map((message, i) => <SubagentTranscriptRow key={i} message={message} />)
              )}
              {transcriptLoading && <div style={{ fontSize: 11, color: "var(--text-dim)" }}>{t("subagentTranscript.loading")}</div>}
              {!transcriptExhausted && !transcriptLoading && (
                <button
                  type="button"
                  onClick={() => void loadTranscriptPage(transcriptNextByte)}
                  style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: 12, fontFamily: "inherit", padding: 0 }}
                >
                  {t("subagentTranscript.loadMore")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
