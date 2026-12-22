"use client";

import { useState } from "react";
import { ArrowUpRight, CheckCheck, Eye, GitBranch, MessageSquarePlus, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { LOCAL_HOST_ID } from "@/lib/project-ordering";
import type { FoxInboxEvent } from "@/lib/fox/types";

export interface FoxInboxStripProps {
  items: readonly FoxInboxEvent[];
  onInspectSession?: (sessionId: string) => void;
  onTakeOverSession?: (target: { sessionId: string; hostId: string; name: string }) => void;
  onAskFox?: (item: FoxInboxEvent) => void;
  onDismiss?: (id: string) => void;
  onMarkAllRead?: () => void;
}

const DEFAULT_VISIBLE_ITEMS = 4;

/**
 * Compact async inbox strip rendered inside Primary FOX whenever background
 * project workers complete, pause for human input, error, or raise a routine alert.
 */
export function FoxInboxStrip({
  items,
  onInspectSession,
  onTakeOverSession,
  onAskFox,
  onDismiss,
  onMarkAllRead,
}: FoxInboxStripProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  const unread = items.filter((item) => !item.read);
  if (unread.length === 0) return null;

  const visible = expanded ? unread : unread.slice(0, DEFAULT_VISIBLE_ITEMS);
  const hiddenCount = Math.max(0, unread.length - visible.length);

  return (
    <div
      className="fox-inbox-strip"
      data-testid="fox-inbox-strip"
      data-card-type="fox.inbox"
      aria-label={t("fox.inbox.ariaLabel")}
    >
      <div className="fox-inbox-header">
        <div className="fox-inbox-header-left">
          <span className="fox-inbox-title">{t("fox.inbox.title")}</span>
          <span className="fox-inbox-count-pill">{unread.length}</span>
        </div>
        <div className="fox-inbox-header-actions">
          {onMarkAllRead && (
            <button
              type="button"
              className="fox-briefing-clear-btn ui-focus-ring"
              data-testid="fox-inbox-mark-all-read"
              onClick={onMarkAllRead}
            >
              <CheckCheck size={12} aria-hidden="true" />
              <span>{t("fox.inbox.markAllRead")}</span>
            </button>
          )}
        </div>
      </div>

      <ul className="fox-inbox-list">
        {visible.map((item) => {
          const filesCount = item.changedFiles?.length ?? 0;
          const sid = item.sessionId;
          return (
            <li
              key={item.id}
              className={`fox-inbox-item fox-inbox-item-${item.kind}`}
              data-testid={`fox-inbox-item-${item.id}`}
            >
              <span className={`fox-inbox-dot fox-inbox-dot-${item.kind}`} aria-hidden="true" />
              <div className="fox-inbox-item-main">
                <div className="fox-inbox-item-top">
                  <span className="fox-inbox-item-title">{item.title}</span>
                  {item.employeeSlug && (
                    <span className="fox-emp-slug-badge">@{item.employeeSlug}</span>
                  )}
                  {item.branch && (
                    <span className="fox-fleet-chip-branch">
                      <GitBranch size={10} aria-hidden="true" />
                      <span>{item.branch}</span>
                    </span>
                  )}
                  {filesCount > 0 && (
                    <span className="fox-fleet-chip-files">
                      {t("fox.inbox.filesChanged", { count: filesCount })}
                    </span>
                  )}
                </div>
                <div className="fox-inbox-item-summary">{item.summary}</div>
              </div>
              <div className="fox-inbox-item-actions">
                {sid && onInspectSession && (
                  <button
                    type="button"
                    className="fox-briefing-icon-btn ui-focus-ring"
                    data-testid={`fox-inbox-inspect-${item.id}`}
                    onClick={() => onInspectSession(sid)}
                    title={t("fox.inbox.inspect")}
                    aria-label={t("fox.inbox.inspect")}
                  >
                    <Eye size={12} aria-hidden="true" />
                  </button>
                )}
                {sid && onTakeOverSession && (
                  <button
                    type="button"
                    className="fox-briefing-icon-btn ui-focus-ring"
                    data-testid={`fox-inbox-takeover-${item.id}`}
                    onClick={() =>
                      onTakeOverSession({
                        sessionId: sid,
                        hostId: item.hostId ?? LOCAL_HOST_ID,
                        name: item.projectName ?? item.title,
                      })
                    }
                    title={t("fox.takeOver.action")}
                    aria-label={t("fox.takeOver.action")}
                  >
                    <ArrowUpRight size={12} aria-hidden="true" />
                  </button>
                )}
                {onAskFox && (
                  <button
                    type="button"
                    className="fox-briefing-icon-btn ui-focus-ring"
                    data-testid={`fox-inbox-ask-${item.id}`}
                    onClick={() => onAskFox(item)}
                    title={t("fox.inbox.askFox")}
                    aria-label={t("fox.inbox.askFox")}
                  >
                    <MessageSquarePlus size={12} aria-hidden="true" />
                  </button>
                )}
                {onDismiss && (
                  <button
                    type="button"
                    className="fox-briefing-icon-btn ui-focus-ring"
                    data-testid={`fox-inbox-dismiss-${item.id}`}
                    onClick={() => onDismiss(item.id)}
                    title={t("fox.inbox.dismiss")}
                    aria-label={t("fox.inbox.dismiss")}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {hiddenCount > 0 && (
        <button
          type="button"
          className="fox-inbox-expand-btn ui-focus-ring"
          onClick={() => setExpanded(true)}
        >
          {t("fox.inbox.showMore", { count: hiddenCount })}
        </button>
      )}
    </div>
  );
}
