"use client";

import { useI18n } from "@/lib/i18n";
import type { FoxPrimaryStatusKind } from "@/lib/fox/presence";
import type { FoxDotVisualState } from "@/lib/fox/types";
import { LivingFoxDot } from "./LivingFoxDot";

export interface FoxPresenceSectionProps {
  visualState: FoxDotVisualState;
  statusKind: FoxPrimaryStatusKind;
  hasError: boolean;
  runningCount: number;
  attentionCount: number;
  deliverableCount: number;
  offlineHostCount: number;
  active?: boolean;
  onOpenBriefing: () => void;
}

export function formatFoxStatusLine(
  t: (key: string, vars?: Record<string, string | number>) => string,
  props: {
    statusKind: FoxPrimaryStatusKind;
    runningCount: number;
    attentionCount: number;
    deliverableCount: number;
    offlineHostCount: number;
  },
): string {
  switch (props.statusKind) {
    case "attention":
      return t("fox.status.attention", { count: props.attentionCount });
    case "error":
      return t("fox.status.error", { count: props.attentionCount });
    case "working":
      return t("fox.status.working", { running: props.runningCount });
    case "reading":
      return t("fox.status.reading");
    case "done":
      return t("fox.status.done", { count: props.deliverableCount });
    case "partial":
      return t("fox.status.partial", { offline: props.offlineHostCount });
    default:
      return t("fox.status.idle");
  }
}

/**
 * Compact DSH-density Primary FOX entry mounted in `data-slot="sidebar.top-extension"`.
 */
export function FoxPresenceSection({
  visualState,
  statusKind,
  hasError,
  runningCount,
  attentionCount,
  deliverableCount,
  offlineHostCount,
  active = false,
  onOpenBriefing,
}: FoxPresenceSectionProps) {
  const { t } = useI18n();
  const statusText = formatFoxStatusLine(t, {
    statusKind,
    runningCount,
    attentionCount,
    deliverableCount,
    offlineHostCount,
  });

  const badgeCount = attentionCount > 0 ? attentionCount : runningCount > 0 ? runningCount : deliverableCount > 0 ? deliverableCount : 0;
  const badgeTone = attentionCount > 0 ? (hasError ? "error" : "attention") : runningCount > 0 ? "working" : deliverableCount > 0 ? "done" : "idle";

  return (
    <div className="fox-presence-container">
      <button
        type="button"
        className={`fox-presence-row ui-focus-ring${active ? " active" : ""}`}
        data-testid="fox-presence-primary"
        data-fox-state={visualState}
        aria-pressed={active}
        aria-label={`${t("fox.primaryTitle")}: ${statusText}`}
        title={`${t("fox.primaryTitle")} · ${statusText}`}
        onClick={onOpenBriefing}
      >
        <LivingFoxDot state={visualState} size={20} hasError={hasError} />
        <span className="fox-presence-text">
          <span className="fox-presence-title-row">
            <span className="fox-presence-title">{t("fox.primaryTitle")}</span>
            {offlineHostCount > 0 && (
              <span className="fox-presence-partial-dot" title={t("fox.status.partial", { offline: offlineHostCount })} aria-hidden="true" />
            )}
          </span>
          <span className="fox-presence-subtitle">{statusText}</span>
        </span>
        {badgeCount > 0 && (
          <span className={`fox-presence-badge fox-presence-badge-${badgeTone}`} aria-hidden="true">
            {badgeCount > 99 ? "99+" : badgeCount}
          </span>
        )}
      </button>
    </div>
  );
}
