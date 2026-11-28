"use client";

import { AlertTriangle, Check, CheckCircle2, MessageSquareWarning, RefreshCw, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { LOCAL_HOST_ID } from "@/lib/project-ordering";
import type { FoxBriefingItem, FoxBriefingItemKind, FoxBriefingSnapshot, FoxDotVisualState } from "@/lib/fox/types";
import { formatRelativeTime } from "./SessionSidebar-helpers";
import { LivingFoxDot } from "./LivingFoxDot";

const DEFAULT_LOCAL_LABEL = "This machine";

export interface FoxBriefingCardProps {
  visualState: FoxDotVisualState;
  hasError: boolean;
  briefing: FoxBriefingSnapshot | null;
  loading: boolean;
  error: string | null;
  agentToolsEnabled?: boolean;
  onRefresh: () => void;
  onClose: () => void;
  onSelectSession: (sessionId: string, hostId: string, item?: FoxBriefingItem) => void;
  onAcknowledgeItem?: (item: FoxBriefingItem) => void;
  onAcknowledgeAll?: () => void;
}

function localizedHostLabel(
  t: (key: string, vars?: Record<string, string | number>) => string,
  hostId: string,
  label: string,
): string {
  if (hostId === LOCAL_HOST_ID && (!label || label === DEFAULT_LOCAL_LABEL)) {
    return t("hostsConfig.thisMachine");
  }
  return label || hostId;
}

function kindLabel(
  t: (key: string, vars?: Record<string, string | number>) => string,
  kind: FoxBriefingItemKind,
): string {
  switch (kind) {
    case "attention":
      return t("fox.kind.attention");
    case "error":
      return t("fox.kind.error");
    case "deliverable":
      return t("fox.kind.deliverable");
  }
}

function ItemKindIcon({ kind }: { kind: FoxBriefingItemKind }) {
  if (kind === "attention") return <MessageSquareWarning size={14} strokeWidth={1.9} aria-hidden="true" />;
  if (kind === "error") return <AlertTriangle size={14} strokeWidth={1.9} aria-hidden="true" />;
  return <CheckCircle2 size={14} strokeWidth={1.9} aria-hidden="true" />;
}

/**
 * Proactive read-only cross-host briefing card (`fox.briefing`).
 * Surfaces exceptions first (`attention` -> `error` -> `deliverable`), reports
 * partial offline hosts honestly, and offers zero mutation controls in Phase 5A.
 */
export function FoxBriefingCard({
  visualState,
  hasError,
  briefing,
  loading,
  error,
  agentToolsEnabled,
  onRefresh,
  onClose,
  onSelectSession,
  onAcknowledgeItem,
  onAcknowledgeAll,
}: FoxBriefingCardProps) {
  const { t, locale } = useI18n();
  const onlineHosts = briefing?.hosts.filter((h) => h.online).length ?? 0;
  const offlineHostNames = briefing?.offlineHosts
    .map((h) => localizedHostLabel(t, h.hostId, h.label))
    .join(", ") ?? "";

  return (
    <section
      className="fox-briefing-card"
      data-testid="fox-briefing-card"
      data-card-type="fox.briefing"
      aria-label={t("fox.briefingTitle")}
    >
      <header className="fox-briefing-header">
        <div className="fox-briefing-title-group">
          <LivingFoxDot state={visualState} size={20} hasError={hasError} />
          <div className="fox-briefing-title-wrap">
            <span className="fox-briefing-title">{t("fox.briefingTitle")}</span>
            <span className="fox-briefing-readonly-pill">{t("fox.readOnlyBadge")}</span>
          </div>
        </div>
        <div className="fox-briefing-actions">
          {onAcknowledgeAll && briefing && briefing.items.length > 0 && (
            <button
              type="button"
              className="fox-briefing-ack-all ui-focus-ring"
              data-testid="fox-briefing-ack-all"
              onClick={onAcknowledgeAll}
              title={t("fox.briefingMarkAllRead")}
            >
              <Check size={12} strokeWidth={2.2} aria-hidden="true" />
              <span>{t("fox.briefingMarkAllRead")}</span>
            </button>
          )}
          <button
            type="button"
            className="fox-briefing-icon-btn ui-focus-ring"
            onClick={onRefresh}
            disabled={loading}
            aria-label={t("fox.briefingRefresh")}
            title={t("fox.briefingRefresh")}
          >
            <RefreshCw size={14} strokeWidth={1.9} className={loading ? "animate-spin" : undefined} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="fox-briefing-icon-btn ui-focus-ring"
            onClick={onClose}
            aria-label={t("fox.briefingClose")}
            title={t("fox.briefingClose")}
          >
            <X size={14} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>
      </header>

      {briefing?.partial && briefing.offlineHosts.length > 0 && (
        <div className="fox-briefing-partial-banner" role="status" data-testid="fox-briefing-partial">
          <AlertTriangle size={14} strokeWidth={1.9} aria-hidden="true" />
          <span>{t("fox.briefingPartialWarning", { hosts: offlineHostNames })}</span>
        </div>
      )}

      {agentToolsEnabled === false && (
        <div className="fox-briefing-agent-tools-notice" data-testid="fox-briefing-agent-tools-off">
          <AlertTriangle size={13} strokeWidth={1.9} aria-hidden="true" />
          <span>{t("fox.briefingAgentToolsOff")}</span>
        </div>
      )}

      {!briefing && loading && (
        <div className="fox-briefing-empty">{t("fox.briefingLoading")}</div>
      )}

      {!briefing && !loading && error && (
        <div className="fox-briefing-empty fox-briefing-error">{t("fox.briefingError")}</div>
      )}

      {briefing && (
        <>
          <div className="fox-briefing-metrics" data-testid="fox-briefing-metrics">
            <span className="fox-briefing-metric">
              <strong>{onlineHosts}</strong>
              <span>{t("fox.metric.hostsOnline")}</span>
            </span>
            <span className="fox-briefing-metric">
              <strong>{briefing.counts.running}</strong>
              <span>{t("fox.metric.running")}</span>
            </span>
            <span className="fox-briefing-metric">
              <strong>{briefing.counts.awaitingInput}</strong>
              <span>{t("fox.metric.waiting")}</span>
            </span>
            <span className="fox-briefing-metric">
              <strong>{briefing.counts.errors}</strong>
              <span>{t("fox.metric.errors")}</span>
            </span>
            <span className="fox-briefing-metric">
              <strong>{briefing.counts.deliverables}</strong>
              <span>{t("fox.metric.deliverables")}</span>
            </span>
          </div>

          {briefing.items.length === 0 ? (
            <div className="fox-briefing-calm" data-testid="fox-briefing-all-clear">
              <CheckCircle2 size={15} strokeWidth={1.9} aria-hidden="true" />
              <div>
                <div className="fox-briefing-calm-title">
                  {t("fox.briefingAllClear", { hosts: onlineHosts })}
                </div>
                <div className="fox-briefing-calm-hint">{t("fox.briefingEmptyHint")}</div>
              </div>
            </div>
          ) : (
            <ul className="fox-briefing-list" data-testid="fox-briefing-list">
              {briefing.items.map((item: FoxBriefingItem) => {
                const relTime = formatRelativeTime(new Date(item.at).toISOString(), locale, briefing.generatedAt);
                const hostLabel = localizedHostLabel(t, item.hostId, item.hostLabel);
                return (
                  <li key={item.id} className="fox-briefing-row">
                    <button
                      type="button"
                      className={`fox-briefing-item fox-briefing-item-${item.kind} ui-focus-ring`}
                      data-briefing-kind={item.kind}
                      aria-label={`${kindLabel(t, item.kind)} · ${item.sessionName} · ${t("fox.briefingOpenSession")}`}
                      onClick={() => onSelectSession(item.sessionId, item.hostId, item)}
                    >
                      <span className="fox-briefing-item-icon">
                        <ItemKindIcon kind={item.kind} />
                      </span>
                      <span className="fox-briefing-item-body">
                        <span className="fox-briefing-item-top">
                          <span className="fox-briefing-item-kind">{kindLabel(t, item.kind)}</span>
                          <span className="fox-briefing-item-session">{item.sessionName}</span>
                          <span className="fox-briefing-item-host">{hostLabel}</span>
                          {relTime && <span className="fox-briefing-item-time">{relTime}</span>}
                        </span>
                        <span className="fox-briefing-item-summary">{item.summary}</span>
                        {item.detail && (
                          <span className="fox-briefing-item-detail">{item.detail}</span>
                        )}
                      </span>
                    </button>
                    {onAcknowledgeItem && (
                      <button
                        type="button"
                        className="fox-briefing-ack-btn ui-focus-ring"
                        data-testid={`fox-briefing-ack-${item.id}`}
                        aria-label={`${t("fox.briefingMarkRead")}: ${item.sessionName}`}
                        title={t("fox.briefingMarkRead")}
                        onClick={() => onAcknowledgeItem(item)}
                      >
                        <Check size={13} strokeWidth={2.2} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {briefing.counts.suppressedTransientErrors > 0 && (
            <div className="fox-briefing-footnote" data-testid="fox-briefing-suppressed">
              {t("fox.briefingSuppressedTransient", { count: briefing.counts.suppressedTransientErrors })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
