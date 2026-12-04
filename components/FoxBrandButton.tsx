"use client";

import type { FoxDotVisualState } from "@/lib/fox/types";
import { useI18n } from "@/lib/i18n";
import FoxnioLogo from "./FoxnioLogo";
import { SessionHoverCard, StateDot } from "./SessionSidebar-hovercard";

export interface FoxBrandButtonProps {
  state: FoxDotVisualState;
  hasError?: boolean;
  runningCount: number;
  attentionCount: number;
  deliverableCount: number;
  offlineHostCount: number;
  statusLine: string;
  active?: boolean;
  appVersion?: string;
  disableHoverCard?: boolean;
  hoverDelayMs?: number;
  onClick: () => void;
}

/**
 * Merged top-bar FOXNIO brand mark and live FOX entry trigger.
 * Keeps chrome minimal while surfacing live state rings, badges, and a bottom hover snapshot.
 */
export function FoxBrandButton({
  state,
  hasError = false,
  runningCount,
  attentionCount,
  deliverableCount,
  offlineHostCount,
  statusLine,
  active = false,
  appVersion,
  disableHoverCard = false,
  hoverDelayMs = 450,
  onClick,
}: FoxBrandButtonProps) {
  const { t } = useI18n();
  const titleText = `${t("fox.primaryTitle")} · ${statusLine}${appVersion ? ` · FOXNIO v${appVersion}` : ""}`;
  const badgeText = attentionCount > 0 ? (attentionCount > 9 ? "9+" : String(attentionCount)) : null;

  return (
    <SessionHoverCard
      placement="bottom"
      openDelayMs={hoverDelayMs}
      disabled={disableHoverCard}
      anchor={
        <button
          type="button"
          className={`shell-topbar-brand shell-topbar-fox-btn ui-focus-ring${active ? " active" : ""}`}
          data-testid="topbar-fox-brand"
          data-fox-state={state}
          data-fox-error={hasError ? "true" : undefined}
          aria-pressed={Boolean(active)}
          aria-label={`${t("fox.primaryTitle")}: ${statusLine}`}
          title={titleText}
          onClick={onClick}
        >
          <span className="shell-topbar-fox-icon" aria-hidden="true">
            <FoxnioLogo size={22} />
          </span>
          {state === "working" && (
            <svg className="shell-topbar-fox-orbit" viewBox="0 0 28 28" aria-hidden="true">
              <rect x="1.5" y="1.5" width="25" height="25" rx="7.5" pathLength={100} />
            </svg>
          )}
          {state === "attention" && (
            <span
              className={`shell-topbar-fox-badge${hasError ? " is-error" : ""}${attentionCount > 0 ? " has-count" : ""}`}
              data-testid="topbar-fox-badge"
              aria-hidden="true"
            >
              {badgeText}
            </span>
          )}
          {state === "done" && (
            <span
              className="shell-topbar-fox-done-dot"
              data-testid="topbar-fox-done-dot"
              aria-hidden="true"
            />
          )}
        </button>
      }
      content={
        <div className="sidebar-hovercard-body fox-rail-hovercard" data-testid="topbar-fox-hovercard">
          <div className="fox-rail-hovercard-header">
            <span aria-hidden="true">
              <FoxnioLogo size={16} />
            </span>
            <span className="sidebar-hovercard-title">{t("fox.primaryTitle")}</span>
            {appVersion && <span className="fox-brand-version-pill">v{appVersion}</span>}
          </div>
          <div className="sidebar-hovercard-path">{statusLine}</div>
          <div className="fox-rail-hovercard-metrics">
            <span>{`${t("fox.metric.running")}: ${runningCount}`}</span>
            <span>{`${t("fox.metric.waiting")}: ${attentionCount}`}</span>
            <span>{`${t("fox.metric.deliverables")}: ${deliverableCount}`}</span>
          </div>
          {offlineHostCount > 0 && (
            <div className="sidebar-hovercard-status fox-rail-hovercard-warning">
              <StateDot state="warning" size={10} />
              <span>{t("fox.status.partial", { offline: offlineHostCount })}</span>
            </div>
          )}
          <div className="sidebar-hovercard-meta">{t("fox.brandHoverHint")}</div>
        </div>
      }
    />
  );
}
