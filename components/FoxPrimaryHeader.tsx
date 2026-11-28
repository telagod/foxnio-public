"use client";

import { Newspaper, Settings2, Sparkles } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { FoxDotVisualState } from "@/lib/fox/types";
import { LivingFoxDot } from "./LivingFoxDot";

export interface FoxPrimaryHeaderProps {
  visualState: FoxDotVisualState;
  hasError: boolean;
  statusLine: string;
  briefingOpen: boolean;
  briefingBadgeCount: number;
  isNewConversation: boolean;
  onToggleBriefing: () => void;
  onOpenSettings: () => void;
  onInsertStarter?: (prompt: string) => void;
}

/**
 * Primary FOX Talk header (Claude Duet Main Thread + Channels):
 * Gives clicking Primary FOX a dedicated conversation workspace with quick briefing
 * toggle, FOX settings shortcut, and starter prompts before the first turn.
 */
export function FoxPrimaryHeader({
  visualState,
  hasError,
  statusLine,
  briefingOpen,
  briefingBadgeCount,
  isNewConversation,
  onToggleBriefing,
  onOpenSettings,
  onInsertStarter,
}: FoxPrimaryHeaderProps) {
  const { t } = useI18n();
  const starters = [
    t("fox.primary.starterPrompt1"),
    t("fox.primary.starterPrompt2"),
    t("fox.primary.starterPrompt3"),
  ];

  return (
    <div className="fox-primary-header" data-testid="fox-primary-header">
      <div className="fox-primary-header-top">
        <div className="fox-primary-identity">
          <LivingFoxDot state={visualState} size={22} hasError={hasError} />
          <div className="fox-primary-titles">
            <div className="fox-primary-title-row">
              <span className="fox-primary-title">{t("fox.primaryTitle")}</span>
              <span className="fox-briefing-readonly-pill">{t("fox.primary.badge")}</span>
            </div>
            <div className="fox-primary-status">{statusLine}</div>
          </div>
        </div>
        <div className="fox-primary-actions">
          <button
            type="button"
            className={`fox-approval-btn ${briefingOpen ? "fox-approval-btn-secondary" : "fox-approval-btn-ghost"} ui-focus-ring`}
            data-testid="fox-primary-toggle-briefing"
            aria-pressed={briefingOpen}
            onClick={onToggleBriefing}
          >
            <Newspaper size={12} aria-hidden="true" />
            <span>{t("fox.primary.toggleBriefing")}</span>
            {briefingBadgeCount > 0 && (
              <span className="fox-primary-count">{briefingBadgeCount}</span>
            )}
          </button>
          <button
            type="button"
            className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
            data-testid="fox-primary-open-settings"
            onClick={onOpenSettings}
          >
            <Settings2 size={12} aria-hidden="true" />
            <span>{t("fox.primary.openSettings")}</span>
          </button>
        </div>
      </div>

      {isNewConversation && onInsertStarter && (
        <div className="fox-starter-strip" data-testid="fox-starter-chips">
          <span className="fox-starter-hint">
            <Sparkles size={11} aria-hidden="true" />
            <span>{t("fox.primary.starterHint")}</span>
          </span>
          <div className="fox-starter-chips">
            {starters.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="fox-starter-chip ui-focus-ring"
                onClick={() => onInsertStarter(prompt)}
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
