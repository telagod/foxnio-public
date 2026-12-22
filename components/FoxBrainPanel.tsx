"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, Brain, Check, RefreshCw, Save, Trash2, X } from "lucide-react";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { useI18n } from "@/lib/i18n";
import type { FoxBriefingItem, FoxBriefingSnapshot } from "@/lib/fox/types";
import { StateDot } from "./SessionSidebar-hovercard";

export interface FoxBrainPanelProps {
  briefing: FoxBriefingSnapshot | null;
  briefingLoading?: boolean;
  onRefreshBriefing?: () => void;
  onJumpToSession?: (sessionId: string, hostId: string, item: FoxBriefingItem) => void;
  onMarkBriefingRead?: (itemId: string) => void;
  onMarkAllBriefingRead?: () => void;
  onOpenSettings: () => void;
}

/**
 * Right-panel Brain Deck for Primary FOX: replaces generic repo Explorer/Git tabs
 * with cross-workspace pulse, inline core MEMORY.md editor, and Mnemopi/Skills jump.
 */
export function FoxBrainPanel({
  briefing,
  briefingLoading = false,
  onRefreshBriefing,
  onJumpToSession,
  onMarkBriefingRead,
  onMarkAllBriefingRead,
  onOpenSettings,
}: FoxBrainPanelProps) {
  const { t } = useI18n();
  const items = briefing?.items ?? [];

  return (
    <div className="fox-wb-panel" data-testid="fox-brain-panel">
      <div className="fox-wb-section">
        <div className="fox-wb-header">
          <div className="fox-wb-title">{t(isEmbeddedCore() ? "fox.primary.local" : "fox.brain.briefingTitle")}</div>
          <div className="fox-wb-controls">
            {onRefreshBriefing && (
              <button
                type="button"
                className="fox-briefing-icon-btn ui-focus-ring"
                data-testid="fox-brain-refresh-btn"
                disabled={briefingLoading}
                onClick={onRefreshBriefing}
                aria-label={t("fox.briefingRefresh")}
                title={t("fox.briefingRefresh")}
              >
                <RefreshCw size={12} className={briefingLoading ? "animate-spin" : undefined} aria-hidden="true" />
              </button>
            )}
            {onMarkAllBriefingRead && items.length > 0 && (
              <button
                type="button"
                className="fox-briefing-icon-btn ui-focus-ring"
                data-testid="fox-brain-clear-all-btn"
                onClick={onMarkAllBriefingRead}
                aria-label={t("fox.briefingMarkAllRead")}
                title={t("fox.briefingMarkAllRead")}
              >
                <Trash2 size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {isEmbeddedCore() && briefing ? (
          <div className="fox-wb-muted">
            {t("commandPalette.sessions")} {briefing.counts.totalSessions} · {t("fox.metric.running")} {briefing.counts.running}
          </div>
        ) : items.length === 0 ? (
          <div className="fox-wb-muted" data-testid="fox-brain-briefing-empty">
            {t("fox.brain.briefingEmpty")}
          </div>
        ) : (
          <ul className="fox-inbox-list">
            {items.slice(0, 12).map((item) => {
              const dotState = item.kind === "error"
                ? "error"
                : item.kind === "attention"
                  ? "warning"
                  : "done";
              return (
                <li
                  key={item.id}
                  className="fox-inbox-item"
                  data-testid={`fox-brain-item-${item.id}`}
                >
                  <StateDot state={dotState} size={10} />
                  <div className="fox-inbox-item-main">
                    <div className="fox-inbox-item-top">
                      <span className="fox-inbox-item-title">{item.sessionName || item.sessionId}</span>
                      <span className="fox-briefing-item-host">{item.hostLabel}</span>
                    </div>
                    <div className="fox-inbox-item-summary">{item.summary}</div>
                  </div>
                  <div className="fox-inbox-item-actions">
                    {onJumpToSession && (
                      <button
                        type="button"
                        className="fox-briefing-icon-btn ui-focus-ring"
                        data-testid={`fox-brain-jump-${item.id}`}
                        onClick={() => onJumpToSession(item.sessionId, item.hostId, item)}
                        aria-label={t("fox.workbench.inspect")}
                        title={t("fox.workbench.inspect")}
                      >
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </button>
                    )}
                    {onMarkBriefingRead && (
                      <button
                        type="button"
                        className="fox-briefing-icon-btn ui-focus-ring"
                        data-testid={`fox-brain-dismiss-${item.id}`}
                        onClick={() => onMarkBriefingRead(item.id)}
                        aria-label={t("fox.briefingMarkRead")}
                        title={t("fox.briefingMarkRead")}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <FoxMemoryEditor showScope={isEmbeddedCore()} onOpenSettings={isEmbeddedCore() ? undefined : onOpenSettings} />
    </div>
  );
}

export function FoxMemoryEditor({ onOpenSettings, showScope }: { onOpenSettings?: () => void; showScope?: boolean }) {
  const { t } = useI18n();
  const [memoryContent, setMemoryContent] = useState("");
  const [memoryLoaded, setMemoryLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [memoryError, setMemoryError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/fox/memory", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json() as { content?: string; error?: string };
        if (!res.ok || typeof data.content !== "string") throw new Error(data.error ?? t("fox.brain.memoryLoadFailed"));
        if (!cancelled) {
          setMemoryContent(data.content);
          setMemoryLoaded(true);
        }
      })
      .catch((error) => {
        if (!cancelled) setMemoryError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  const handleSaveMemory = async () => {
    if (saving) return;
    setSaving(true);
    setMemoryError(null);
    setSavedNotice(false);
    try {
      const res = await fetch("/api/fox/memory", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: memoryContent }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? `HTTP ${res.status}`);
      }
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      setMemoryError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fox-wb-section" data-search-id="fox-memory">
      <div className="fox-wb-header">
        <div className="fox-wb-title">{t("fox.brain.memoryTitle")}</div>
      </div>
      <div className="fox-brain-memory-box">
        {showScope && <p className="fox-wb-muted">{t("fox.brain.localMemoryDesc")}</p>}
        <textarea
          className="fox-team-textarea fox-team-textarea-mono ui-focus-ring"
          data-testid="fox-brain-memory-input"
          aria-label={t("fox.brain.memoryTitle")}
          disabled={!memoryLoaded || saving}
          value={memoryContent}
          onChange={(e) => { setMemoryContent(e.target.value); setSavedNotice(false); }}
        />
        {memoryError && (
          <div className="fox-team-feedback is-error">{memoryError}</div>
        )}
        <div className="fox-brain-actions">
          <button
            type="button"
            className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
            data-testid="fox-brain-save-memory"
            disabled={!memoryLoaded || saving}
            onClick={() => { void handleSaveMemory(); }}
          >
            {savedNotice ? <Check size={12} aria-hidden="true" /> : <Save size={12} aria-hidden="true" />}
            <span>{savedNotice ? t("fox.brain.memorySaved") : saving ? t("fox.team.saving") : t("fox.team.save")}</span>
          </button>
          {onOpenSettings && <button
            type="button"
            className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
            data-testid="fox-brain-open-settings"
            onClick={onOpenSettings}
          >
            <Brain size={12} aria-hidden="true" />
            <span>{t("fox.brain.openMnemopi")}</span>
          </button>}
        </div>
      </div>
    </div>
  );
}
