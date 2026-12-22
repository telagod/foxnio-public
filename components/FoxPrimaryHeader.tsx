"use client";

import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { Sparkles } from "lucide-react";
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
  workspaceCount?: number;
  onToggleBriefing: () => void;
  onOpenSettings: () => void;
  onOpenMemory?: () => void;
  onInsertStarter?: (prompt: string) => void;
}

/**
 * Minimalist T3-Code style canvas header for Primary FOX:
 * Returns null once a thread has messages so the chat occupies 100% of focus;
 * only shows a quiet borderless welcome + starter chips on an empty canvas.
 */
export function FoxPrimaryHeader({
  visualState,
  hasError,
  statusLine,
  isNewConversation,
  workspaceCount,
  onInsertStarter,
}: FoxPrimaryHeaderProps) {
  const { t } = useI18n();
  if (!isNewConversation) {
    return null;
  }

  const local = isEmbeddedCore();
  const starters = local ? [
    t("fox.primary.localStarter"),
    t("fox.primary.starterPrompt3"),
  ] : [
    t("fox.primary.starterPrompt1"),
    t("fox.primary.starterPrompt2"),
    t("fox.primary.starterPrompt3"),
  ];
  const fullStatusLine = !local && workspaceCount !== undefined && workspaceCount > 0
    ? `${statusLine} · ${t("fox.primary.workspaceScope", { count: workspaceCount })}`
    : statusLine;

  return (
    <div className="fox-primary-header" data-testid="fox-primary-header">
      <div className="fox-primary-identity">
        <LivingFoxDot state={visualState} size={22} hasError={hasError} />
        <div className="fox-primary-titles">
          <div className="fox-primary-title-row">
            <span className="fox-primary-title">{t("fox.primaryTitle")}</span>
            <span className="fox-companion-badge">{local ? t("fox.primary.local") : t("fox.primary.badge")}</span>
          </div>
          <div className="fox-primary-status">{fullStatusLine}</div>
        </div>
      </div>

      {onInsertStarter && (
        <div className="fox-starter-strip" data-testid="fox-starter-chips">
          <span className="fox-starter-hint">
            <Sparkles size={11} aria-hidden="true" />
            <span>{local ? t("fox.primary.localHint") : t("fox.primary.starterHint")}</span>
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
