"use client";

import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Brain, ChevronDown, Clock, Database, Layers, Wrench } from "lucide-react";
import type { AgentMessage, AssistantContentBlock, AssistantMessage, ToolResultMessage } from "@/lib/types";
import { useI18n } from "@/lib/i18n";
import { turnHasError, type ActivityPiece, type TranscriptRow } from "@/lib/chat-transcript-plan";
import { extractTurnChangedFiles, type TurnChangedFile } from "@/lib/turn-changed-files";
import { formatTokens } from "@/lib/subagent-format";
import { formatTurnDuration, summarizeTurnStats, type TurnStats } from "@/lib/turn-stats";
import type { FileOpenOptions } from "./FileViewer";
import { TurnChangedFilesCard } from "./TurnChangedFilesCard";

/** Renders one committed message, optionally as a partial/overridden view under its own key prefix. */
export type RenderMessage = (idx: number, options?: { attachRef?: boolean; keyPrefix?: string; messageOverride?: AgentMessage; showTimestamp?: boolean; sourceBlockIndices?: number[] }) => ReactNode;

/** A planned user turn: the user message plus its text and activity segments. */
export type TranscriptGroupRow = Extract<TranscriptRow, { kind: "group" }>;

/** What `renderTranscriptGroupRow` needs from `CommittedTranscript`. */
export interface TranscriptGroupRowContext {
  messages: AgentMessage[];
  renderMessage: RenderMessage;
  /** Render every message of the turn as its own row, nothing folded (the running turn with tool activity shown). */
  flat: boolean;
  /** True while this tail turn is still actively executing. */
  activeTurn?: boolean;
  messageRefs: React.RefObject<(HTMLDivElement | null)[]>;
  visibleRefIndexByMessage: Map<number, number>;
  toolResultsMap?: Map<string, ToolResultMessage>;
  cwd?: string;
  hostId?: string;
  sessionId?: string | null;
  onOpenDiff?: (file: TurnChangedFile) => void;
  onOpenFile?: (filePath: string, options?: FileOpenOptions) => void;
  /** Optional FOX v2 turn-end card extension seam (Phase 5). */
  renderTurnEndExtension?: (row: TranscriptGroupRow) => ReactNode;
}

function withAssistantBlocks(
  message: AssistantMessage,
  content: AssistantContentBlock[],
  options: { omitUsage?: boolean } = {},
): AssistantMessage {
  const next = { ...message, content };
  if (options.omitUsage) next.usage = undefined;
  return next;
}

function ProcessDetailsGroup({
  messageCount,
  toolCallCount,
  thinkingBlockCount = 0,
  defaultExpanded = false,
  turnStats,
  children,
}: {
  messageCount: number;
  toolCallCount: number;
  thinkingBlockCount?: number;
  defaultExpanded?: boolean;
  turnStats?: TurnStats | null;
  children: () => ReactNode;
}) {
  const { t, tn } = useI18n();
  const [expanded, setExpanded] = useState(Boolean(defaultExpanded));
  // Keep the full localized summary on aria-label/title for screen readers
  // and desktop hover tooltips, while rendering crisp icon+value badges so
  // mobile and narrow viewports never truncate mid-label.
  const stepsLabel = tn("chatWindow.completedSteps", messageCount);
  const toolsLabel = toolCallCount > 0 ? tn("chatWindow.toolCallCount", toolCallCount) : null;
  const thinkingLabel = thinkingBlockCount > 0 ? tn("chatWindow.thinkingBlockCount", thinkingBlockCount) : null;
  const duration = formatTurnDuration(turnStats?.durationMs ?? null);
  const hasTokens = Boolean(turnStats && turnStats.inputTokens !== null);
  const inputText = hasTokens ? (formatTokens(turnStats?.inputTokens ?? 0) ?? "0") : null;
  const outputText = hasTokens ? (formatTokens(turnStats?.outputTokens ?? 0) ?? "0") : null;
  const cacheCount = turnStats?.cacheReadTokens ?? 0;
  const cachedText = hasTokens ? (formatTokens(cacheCount) ?? "0") : null;
  const tokensLabel = hasTokens
    ? t("chatWindow.turnTokens", {
        input: inputText ?? "0",
        output: outputText ?? "0",
        cached: cachedText ?? "0",
      })
    : null;

  const parts = [stepsLabel];
  if (toolsLabel) parts.push(toolsLabel);
  if (thinkingLabel) parts.push(thinkingLabel);
  if (duration) parts.push(duration);
  if (tokensLabel) parts.push(tokensLabel);
  const summaryText = parts.join(" · ");
  const toggleActionLabel = expanded ? t("chatWindow.collapseProcessDetails") : t("chatWindow.expandProcessDetails");

  return (
    <div className="process-details-group" data-expanded={expanded ? "true" : undefined}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={summaryText}
        onClick={() => setExpanded((v) => !v)}
        className="process-details-toggle"
        title={`${toggleActionLabel} · ${summaryText}`}
      >
        <ChevronDown
          size={12}
          strokeWidth={1.8}
          aria-hidden="true"
          style={{
            flexShrink: 0,
            color: "var(--text-dim)",
            transform: expanded ? "rotate(0deg)" : "rotate(-90deg)",
            transition: "transform var(--dur-fast) var(--ease-out-warm)",
          }}
        />
        <span className="process-details-metrics">
          <span className="process-details-metric" data-metric="steps" title={stepsLabel}>
            <Layers size={12} strokeWidth={1.8} aria-hidden="true" />
            <span>{messageCount}</span>
          </span>
          {toolCallCount > 0 && toolsLabel && (
            <span className="process-details-metric" data-metric="tools" title={toolsLabel}>
              <Wrench size={11} strokeWidth={1.8} aria-hidden="true" />
              <span>{toolCallCount}</span>
            </span>
          )}
          {thinkingBlockCount > 0 && thinkingLabel && (
            <span className="process-details-metric" data-metric="thinking" title={thinkingLabel}>
              <Brain size={11} strokeWidth={1.8} aria-hidden="true" />
              <span>{thinkingBlockCount}</span>
            </span>
          )}
          {duration && (
            <span className="process-details-metric" data-metric="duration" title={duration}>
              <Clock size={11} strokeWidth={1.8} aria-hidden="true" />
              <span>{duration}</span>
            </span>
          )}
          {hasTokens && inputText && outputText && tokensLabel && (
            <>
              <span className="process-details-metric" data-metric="input" title={tokensLabel}>
                <ArrowUp size={11} strokeWidth={1.9} aria-hidden="true" />
                <span>{inputText}</span>
              </span>
              <span className="process-details-metric" data-metric="output" title={tokensLabel}>
                <ArrowDown size={11} strokeWidth={1.9} aria-hidden="true" />
                <span>{outputText}</span>
              </span>
              {cacheCount > 0 && cachedText && (
                <span className="process-details-metric" data-metric="cache" title={tokensLabel}>
                  <Database size={11} strokeWidth={1.8} aria-hidden="true" />
                  <span>{cachedText}</span>
                </span>
              )}
            </>
          )}
        </span>
      </button>
      {expanded && (
        <div className="activity-spine">
          {children()}
        </div>
      )}
    </div>
  );
}

/** Render a folded activity run exactly as it streamed: one entry per piece, never merged across messages. */
export function renderActivityPieces(messages: AgentMessage[], pieces: ActivityPiece[], renderMessage: RenderMessage): ReactNode[] {
  return pieces.map((piece, pieceIdx) => {
    if (!piece.blocks) return renderMessage(piece.index, { attachRef: false, keyPrefix: "activity" });
    const msg = messages[piece.index] as AssistantMessage;
    return renderMessage(piece.index, {
      attachRef: false,
      keyPrefix: `activity-${pieceIdx}`,
      messageOverride: { ...withAssistantBlocks(msg, piece.blocks, { omitUsage: true }), errorMessage: undefined },
      showTimestamp: false,
      sourceBlockIndices: piece.blocks.map((block) => msg.content.indexOf(block)),
    });
  });
}

/** Render one user turn as keyed transcript entries for `CommittedTranscript`'s row list. */
export function renderTranscriptGroupRow(
  row: TranscriptGroupRow,
  {
    messages,
    renderMessage,
    flat,
    activeTurn = false,
    messageRefs,
    visibleRefIndexByMessage,
    toolResultsMap,
    cwd,
    hostId = "local",
    sessionId,
    onOpenDiff,
    onOpenFile,
    renderTurnEndExtension,
  }: TranscriptGroupRowContext,
): ReactNode[] {
  const { userIndex: userIdx, endIndex: endIdx, segments } = row;
  const rendered: ReactNode[] = [];

  if (flat) {
    // Live tail: stays flat so streaming updates and tool progress stay in
    // view, and folds once the run ends.
    for (let renderIdx = userIdx; renderIdx < endIdx; renderIdx++) {
      rendered.push(renderMessage(renderIdx));
    }
    return rendered;
  }

  rendered.push(renderMessage(userIdx));
  // Per-turn duration/token totals for the Process details summary (#392,
  // first slice): one aggregate for the whole turn, shown on each of its
  // folded rows.
  const turnStats = summarizeTurnStats(messages, userIdx, endIdx);
  const turnErrored = turnHasError(messages, userIdx, endIdx);
  // A message split across segments keeps its navigation ref on the first one.
  const attached = new Set<number>();
  segments.forEach((segment, segmentIdx) => {
    if (segment.kind === "text") {
      const msg = messages[segment.index] as AssistantMessage;
      const override = withAssistantBlocks(msg, segment.blocks, { omitUsage: !segment.last });
      if (!segment.last) override.errorMessage = undefined;
      rendered.push(renderMessage(segment.index, {
        attachRef: !attached.has(segment.index),
        keyPrefix: `text-${segmentIdx}`,
        messageOverride: override,
        ...(segment.last ? {} : { showTimestamp: false }),
        // Thinking can ride in a text segment; deferred text loads by source index.
        sourceBlockIndices: segment.blocks.map((block) => msg.content.indexOf(block)),
      }));
      attached.add(segment.index);
      return;
    }
    const refIdx = segment.pieces
      .filter((piece) => !attached.has(piece.index))
      .map((piece) => visibleRefIndexByMessage.get(piece.index))
      .find((value): value is number => typeof value === "number");
    for (const piece of segment.pieces) attached.add(piece.index);
    rendered.push(
      <div
        key={`activity-${userIdx}-${segmentIdx}`}
        ref={refIdx === undefined ? undefined : (el) => { messageRefs.current[refIdx] = el; }}
      >
        <ProcessDetailsGroup
          messageCount={segment.stepCount}
          toolCallCount={segment.toolCallCount}
          thinkingBlockCount={segment.thinkingBlockCount}
          defaultExpanded={turnErrored}
          turnStats={turnStats}
        >
          {() => renderActivityPieces(messages, segment.pieces, renderMessage)}
        </ProcessDetailsGroup>
      </div>,
    );
  });

  if (!activeTurn) {
    if (onOpenDiff) {
      const changedFiles = extractTurnChangedFiles(messages, userIdx, endIdx, toolResultsMap, cwd);
      if (changedFiles.length > 0) {
        rendered.push(
          <TurnChangedFilesCard
            key={`turn-changed-${userIdx}-${endIdx}`}
            files={changedFiles}
            cwd={cwd}
            hostId={hostId}
            sourceSessionId={sessionId}
            onOpenDiff={onOpenDiff}
            onOpenFile={onOpenFile ? (filePath) => onOpenFile(filePath) : undefined}
          />,
        );
      }
    }
    const extensionNode = renderTurnEndExtension?.(row);
    if (extensionNode) rendered.push(extensionNode);
  }

  return rendered;
}
