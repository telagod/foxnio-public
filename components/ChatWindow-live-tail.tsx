"use client";

import type { AgentMessage, BashExecutionMessage, ToolResultMessage } from "@/lib/types";
import { useI18n } from "@/lib/i18n";
import { MessageView } from "./MessageView";

/** What `ChatLiveTail` needs from `ChatWindow`: the not-yet-committed end of the running turn. */
export interface ChatLiveTailProps {
  /** The reply omp is streaming, also while held until its committed row replaces it. */
  streamingMessage: Partial<AgentMessage> | null;
  /** True while omp is still generating `streamingMessage`; false for a finished reply held until its saved row appears. */
  isStreaming: boolean;
  liveTokensPerSecond?: number | null;
  /** Running tools no message renders yet, shown as status rows while tool calls are collapsed. */
  pendingToolHeaders: { id: string; name: string }[];
  /** `!command` results omp holds back until a later prompt records them. */
  deferredBash: BashExecutionMessage[];
  /** A `!command` the user started that has no result yet. */
  pendingBash: { command: string; excludeFromContext: boolean } | null;
  toolResults: Map<string, ToolResultMessage>;
  modelNames: Record<string, string>;
  cwd: string | undefined;
  onOpenFile?: (filePath: string) => void;
  sessionId: string | undefined;
  toolCallsDefaultCollapsed: boolean;
  expandThinkingByDefault: boolean;
  hideThinking: boolean;
  /** True while the agent session is actively processing (used for the waiting-first-token stage). */
  agentRunning?: boolean;
  /** Optional status hint for the active waiting stage (fallback: localized "Thinking…"). */
  liveStatusText?: string | null;
}

/** The running turn's live end after the committed transcript: streaming reply, pending tool rows, `!command` output. */
export function ChatLiveTail({
  streamingMessage, isStreaming, liveTokensPerSecond, pendingToolHeaders, deferredBash, pendingBash, toolResults, modelNames, cwd, onOpenFile, sessionId,
  toolCallsDefaultCollapsed, expandThinkingByDefault, hideThinking, agentRunning = false, liveStatusText,
}: ChatLiveTailProps) {
  const { t } = useI18n();
  const showWaitingStage = agentRunning && !streamingMessage && pendingToolHeaders.length === 0 && !pendingBash;
  return (
    <>
      {/* Also while held: a finished reply stays until its saved row
          replaces it in the same render (useAgentSession-stream). */}
      {streamingMessage && (
        <MessageView
          key={streamingMessage.timestamp ?? "stream"}
          message={streamingMessage as AgentMessage}
          isStreaming={isStreaming}
          isLatest={!isStreaming}
          modelNames={modelNames}
          cwd={cwd}
          onOpenFile={onOpenFile}
          toolResults={toolResults}
          toolCallsDefaultCollapsed={toolCallsDefaultCollapsed}
          expandThinkingByDefault={expandThinkingByDefault}
          hideThinking={hideThinking}
          liveTokensPerSecond={liveTokensPerSecond}
        />
      )}

      {showWaitingStage && (
        <div role="status" aria-live="polite" className="live-waiting-stage">
          <span className="live-waiting-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="live-waiting-label">{liveStatusText || t("chatWindow.thinkingWaiting")}</span>
        </div>
      )}

      {toolCallsDefaultCollapsed && pendingToolHeaders.map((tool) => (
        <div
          key={tool.id}
          role="status"
          aria-label={t("chatWindow.runningNamed", { names: tool.name })}
          className="live-pending-tool-row"
        >
          <span aria-hidden="true" className="live-status-dot live-pulse inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
          <span className="live-pending-tool-name">{tool.name}</span>
        </div>
      ))}

      {deferredBash.map((message, index) => (
        <MessageView
          key={index}
          message={message}
          sessionId={sessionId}
        />
      ))}

      {pendingBash && (
        <MessageView
          message={{
            role: "bashExecution",
            command: pendingBash.command,
            output: "",
            excludeFromContext: pendingBash.excludeFromContext,
          } as BashExecutionMessage}
          sessionId={sessionId}
        />
      )}
    </>
  );
}
