"use client";

import { PanelRightOpen } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { SubagentStatusIcon } from "./SubagentStatusIcon";
import { formatCost, formatDuration, formatTokens, shortModel } from "@/lib/subagent-format";
import { isRecord } from "@/lib/type-guards";

type TaskResultRowLike = Record<string, unknown>;

export interface TaskSubagentPanelTarget {
  id: string;
  agent?: string;
  task?: string;
}

function taskRowStatus(row: TaskResultRowLike): "started" | "completed" | "failed" | "aborted" {
  if (row.aborted === true) return "aborted";
  if (typeof row.error === "string" && row.error) return "failed";
  if (typeof row.exitCode === "number") return row.exitCode === 0 ? "completed" : "failed";
  const status = row.status;
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  if (status === "aborted") return "aborted";
  return "started";
}

function TaskResultStatusIcon({ status }: { status: "started" | "completed" | "failed" | "aborted" }) {
  return <SubagentStatusIcon status={status} />;
}

/**
 * Compact per-subagent summary rendered inside an expanded `task` tool call.
 */
export function TaskResultPanel({
  details,
  onOpenSubagentInPanel,
}: {
  details: unknown;
  onOpenSubagentInPanel?: (target: TaskSubagentPanelTarget) => void;
}) {
  const { t, tn } = useI18n();
  if (!isRecord(details)) return null;
  const results = (Array.isArray(details.results) ? details.results : []).filter(isRecord);
  const progress = (Array.isArray(details.progress) ? details.progress : []).filter(isRecord);
  const asyncInfo = isRecord(details.async) ? details.async : null;
  if (results.length === 0 && progress.length === 0 && !asyncInfo) return null;

  const rows = results.length > 0
    ? results
    : progress.length > 0
      ? progress
      : asyncInfo && typeof asyncInfo.jobId === "string"
        ? [{ id: asyncInfo.jobId, agent: "task", status: "started" } as TaskResultRowLike]
        : [];
  const totalTokens = rows.reduce((sum, row) => sum + (typeof row.tokens === "number" ? row.tokens : 0), 0);
  const totalCost = rows.reduce((sum, row) => sum + (typeof row.cost === "number" ? row.cost : 0), 0);
  const totalDurationMs = typeof details.totalDurationMs === "number" ? details.totalDurationMs : undefined;
  const totalTokensLabel = formatTokens(totalTokens);
  const totalParts = [
    tn("chatWindow.subagentCount", rows.length),
    totalTokensLabel ? t("chatWindow.tokensUnit", { count: totalTokensLabel }) : null,
    formatCost(totalCost),
    formatDuration(totalDurationMs),
  ].filter(Boolean);

  return (
    <div
      style={{
        borderTop: "1px solid var(--border)",
        background: "var(--bg-subtle)",
        padding: "8px 10px",
        display: "grid",
        gap: 4,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "var(--text-muted)" }}>
        <span style={{ fontWeight: 600, color: "var(--text)" }}>{t("messageView.taskSubagents")}</span>
        <span style={{ marginLeft: "auto", fontFamily: "var(--font-mono)", color: "var(--text-dim)", fontSize: 10.5 }}>
          {totalParts.join(" · ")}
        </span>
        {asyncInfo && (
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-dim)" }}>⤴</span>
        )}
      </div>
      {rows.map((row, index) => {
        const rawId = typeof row.id === "string" && row.id ? row.id : null;
        const id = rawId ?? `row-${index}`;
        const status = taskRowStatus(row);
        const task = typeof row.task === "string" && row.task ? row.task : (typeof row.assignment === "string" ? row.assignment : null);
        const agent = typeof row.agent === "string" ? row.agent : "subagent";
        const rowTokens = formatTokens(typeof row.tokens === "number" ? row.tokens : undefined);
        const rowParts = [
          rowTokens ? t("chatWindow.tokensUnit", { count: rowTokens }) : null,
          formatCost(typeof row.cost === "number" ? row.cost : undefined),
          status !== "started" ? formatDuration(typeof row.durationMs === "number" ? row.durationMs : undefined) : null,
          shortModel(typeof row.resolvedModel === "string" ? row.resolvedModel : undefined),
        ].filter(Boolean);
        return (
          <div
            key={id}
            aria-label={`${rawId ? `${rawId} ` : ""}(${agent}): ${t(`chatWindow.subagentState.${status}`)}${task ? ` — ${task}` : ""}`}
            style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, fontSize: 11.5 }}
          >
            <TaskResultStatusIcon status={status} />
            {rawId && (
              <span title={rawId} style={{ fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 10.5, color: "var(--accent)", minWidth: 0, maxWidth: "min(200px, 40%)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {rawId}
              </span>
            )}
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-dim)", flexShrink: 0 }}>
              {agent}
            </span>
            <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, color: "var(--text)" }}>
              {task ?? ""}
            </span>
            {rowParts.length > 0 && (
              <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-dim)" }}>
                {rowParts.join(" · ")}
              </span>
            )}
            {rawId && onOpenSubagentInPanel && (
              <button
                type="button"
                className="ui-focus-ring"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSubagentInPanel({ id: rawId, agent, task: task ?? undefined });
                }}
                aria-label={t("subagentTranscript.openInRightPanel")}
                title={t("subagentTranscript.openInRightPanel")}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 22,
                  height: 22,
                  padding: 0,
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-control)",
                  background: "var(--bg)",
                  color: "var(--text-dim)",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <PanelRightOpen size={11} strokeWidth={1.9} aria-hidden="true" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
