"use client";

import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { useI18n } from "@/lib/i18n";
import { BarChart3, Bell, Bot, Cable, ChevronRight, Compass, Cpu, RefreshCw, Settings2, ShieldCheck } from "lucide-react";
import { useEffect, useRef, type ComponentType, type CSSProperties } from "react";

export type SettingsTab =
  | "general"
  | "safety"
  | "models"
  | "providers"
  | "usage"
  | "intelligence"
  | "agents"
  | "fox"
  | "extensions"
  | "mcp"
  | "hosts"
  | "skills"
  | "plugins"
  | "notifications"
  | "system";

export interface TabItem {
  id: SettingsTab;
  label: string;
  description: string;
  Icon: ComponentType<{ size?: number; className?: string; "aria-hidden"?: boolean | "true" | "false"; style?: CSSProperties }>;
  needsWorkspace?: boolean;
}

export const SETTINGS_CATEGORIES: TabItem[] = [
  { id: "general", label: "Interface & Behavior", description: "UI preferences, completion sound, submission mode", Icon: Settings2 },
  { id: "safety", label: "Safety & Permissions", description: "Tool approvals, YOLO mode, terminal and GitHub permissions", Icon: ShieldCheck },
  { id: "providers", label: "Models & Providers", description: "Connected accounts, custom providers, model roles, and defaults", Icon: Cpu },
  { id: "usage", label: "Usage", description: "Tokens, costs, cache analytics, and model breakdown", Icon: BarChart3 },
  { id: "agents", label: "Agents", description: "Sub-agents, context compaction, memory, and retry policy", Icon: Bot },
  { id: "fox", label: "FOX", description: "Personal memory, routines, quiet hours, and rules", Icon: Compass },
  { id: "mcp", label: "Extensions & Tools", description: "MCP servers, managed skills, and OMP plugins", Icon: Cable },
  { id: "notifications", label: "Notifications", description: "Desktop and mobile notifications for your sessions", Icon: Bell },
  { id: "system", label: "System & Hosts", description: "Updates, service controls, environment, and linked hosts", Icon: RefreshCw },
];

export function isSettingsTabAvailable(tab: SettingsTab): boolean {
  return !isEmbeddedCore() || ["general", "notifications", "safety", "providers", "models", "usage", "fox", "system"].includes(tab);
}

export function settingsTabDescriptionKey(id: SettingsTab): string {
  if (isEmbeddedCore()) {
    if (id === "notifications") return "notifications.localSubtitle";
    if (id === "safety") return "settingsConfig.approvalModeDesc";
    if (id === "fox") return "fox.brain.localMemoryDesc";
    if (id === "system") return "settingsConfig.appConnectionDesc";
  }
  return "settingsTabs." + id + ".description";
}

const SETTINGS_NAV_GROUPS: ReadonlyArray<{ labelKey: string; fallback: string; ids: ReadonlyArray<SettingsTab> }> = [
  { labelKey: "settingsTabs.groupGeneral", fallback: "General", ids: ["general", "notifications"] },
  { labelKey: "settingsTabs.groupAiModels", fallback: "AI & Models", ids: ["providers", "agents", "fox", "usage"] },
  { labelKey: "settingsTabs.groupWorkspace", fallback: "Workspace & System", ids: ["safety", "mcp", "system"] },
];

export const getNormalizedActive = (tab: SettingsTab): SettingsTab => {
  if (tab === "skills" || tab === "plugins" || tab === "extensions") return "mcp";
  if (tab === "models") return "providers";
  if (tab === "intelligence") return "agents";
  if (tab === "hosts") return "system";
  return tab;
};

export function SettingsTabs({
  active,
  onSelect,
  workspaceReady = true,
  layout = "vertical",
  compact = false,
  attentionTabs,
}: {
  active: SettingsTab;
  onSelect: (tab: SettingsTab) => void;
  workspaceReady?: boolean;
  layout?: "horizontal" | "vertical" | "list";
  compact?: boolean;
  attentionTabs?: Partial<Record<SettingsTab, boolean | string>>;
}) {
  const { t } = useI18n();
  const currentActive = getNormalizedActive(active);
  const horizontalNavRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (layout !== "horizontal" || !horizontalNavRef.current) return;
    const activeEl = horizontalNavRef.current.querySelector<HTMLElement>(`#settings-tab-${currentActive}`);
    activeEl?.scrollIntoView?.({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [currentActive, layout]);

  const categories = SETTINGS_CATEGORIES.filter(({ id }) => isSettingsTabAvailable(id));
  const categoryById = new Map(categories.map((item) => [item.id, item]));
  const orderedCategories: TabItem[] = layout === "vertical"
    ? SETTINGS_NAV_GROUPS.flatMap((group) => group.ids.map((id) => categoryById.get(id)).filter((item): item is TabItem => Boolean(item)))
    : categories;

  const onKeyDown = (event: React.KeyboardEvent, index: number) => {
    const enabled = orderedCategories.filter((tab) => !(tab.needsWorkspace && !workspaceReady));
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = index + 1;
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = index - 1;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = enabled.length - 1;
    if (nextIndex !== null) {
      event.preventDefault();
      const next = enabled[nextIndex] ?? enabled[index];
      if (next) {
        onSelect(next.id);
        const targetBtn = document.getElementById("settings-tab-" + next.id);
        targetBtn?.focus();
      }
    }
  };

  if (layout !== "horizontal") {
    const list = layout === "list";
    const enabledOrdered = orderedCategories.filter((tab) => !(tab.needsWorkspace && !workspaceReady));
    return (
      <nav
        aria-label={t("settingsTabs.ariaLabel")}
        role={list ? undefined : "tablist"}
        aria-orientation={list ? undefined : "vertical"}
        className={list ? "settings-mobile-list" : `settings-nav${compact ? " settings-nav-compact" : ""}`}
      >
        {SETTINGS_NAV_GROUPS.map((group) => {
          const trGroup = t(group.labelKey);
          const groupLabel = trGroup !== group.labelKey ? trGroup : group.fallback;
          return (
            <div key={group.labelKey} className="settings-nav-group">
              <div className="settings-nav-group-label">{groupLabel}</div>
              {group.ids.map((id) => {
                const category = categoryById.get(id);
                if (!category) return null;
                const { label, description, Icon, needsWorkspace } = category;
                const labelKey = `settingsTabs.${id}.label`;
                const descKey = settingsTabDescriptionKey(id);
                const trLabel = t(labelKey);
                const trDesc = t(descKey);
                const displayLabel = trLabel !== labelKey ? trLabel : label;
                const displayDescription = trDesc !== descKey ? trDesc : description;
                const selected = id === currentActive;
                const disabled = Boolean(needsWorkspace && !workspaceReady);
                const attention = attentionTabs?.[id];
                const hasAttention = Boolean(attention);
                const attentionLabel = typeof attention === "string" ? attention : t("settingsTabs.attentionRequired");
                if (list) {
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={disabled}
                      onClick={() => onSelect(id)}
                      className="ui-focus-ring"
                    >
                      <Icon size={19} aria-hidden="true" />
                      <span>{displayLabel}</span>
                      {hasAttention && <small>{attentionLabel}</small>}
                      <ChevronRight size={17} aria-hidden="true" />
                    </button>
                  );
                }
                const navIndex = enabledOrdered.findIndex((item) => item.id === id);
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    id={`settings-tab-${id}`}
                    aria-selected={selected}
                    aria-controls={`settings-panel-${id}`}
                    aria-label={hasAttention ? `${displayLabel}: ${displayDescription} (${attentionLabel})` : undefined}
                    title={hasAttention ? `${displayDescription} (${attentionLabel})` : displayDescription}
                    tabIndex={selected ? 0 : -1}
                    disabled={disabled}
                    onClick={() => onSelect(id)}
                    onKeyDown={(event) => onKeyDown(event, Math.max(0, navIndex))}
                    className={`settings-nav-item${selected ? " active" : ""}`}
                    style={{
                      opacity: disabled ? 0.5 : 1,
                      cursor: disabled ? "not-allowed" : "pointer",
                    }}
                  >
                    <span style={{ position: "relative", display: "inline-flex", flexShrink: 0, color: selected ? "var(--accent)" : "currentColor" }}>
                      <Icon size={14} aria-hidden="true" />
                      {hasAttention && (
                        <span
                          aria-hidden="true"
                          style={{
                            position: "absolute",
                            top: -3,
                            right: -4,
                            width: 6,
                            height: 6,
                            borderRadius: "50%",
                            background: "var(--accent)",
                            border: "1px solid var(--bg-panel)",
                          }}
                        />
                      )}
                    </span>
                    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                      <div style={{ fontSize: 12.5, fontWeight: selected ? 600 : 500, lineHeight: 1.3, color: selected ? "var(--text)" : "inherit", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {displayLabel}
                      </div>
                      {!compact && (
                        <div style={{ fontSize: 11, color: "var(--text-dim)", lineHeight: 1.35, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {displayDescription}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>
    );
  }

  return (
    <nav
      ref={horizontalNavRef}
      className={`settings-nav-horizontal${compact ? " is-compact" : ""}`}
      aria-label={t("settingsTabs.ariaLabel")}
      role="tablist"
    >
      {orderedCategories.map(({ id, label, description, Icon, needsWorkspace }, index) => {
        const labelKey = `settingsTabs.${id}.label`;
        const descKey = settingsTabDescriptionKey(id);
        const trLabel = t(labelKey);
        const trDesc = t(descKey);
        const displayLabel = trLabel !== labelKey ? trLabel : label;
        const displayDescription = trDesc !== descKey ? trDesc : description;
        const selected = id === currentActive;
        const disabled = Boolean(needsWorkspace && !workspaceReady);
        const attention = attentionTabs?.[id];
        const hasAttention = Boolean(attention);
        const attentionLabel = typeof attention === "string" ? attention : t("settingsTabs.attentionRequired");
        return (
          <button
            key={id}
            type="button"
            role="tab"
            id={`settings-tab-${id}`}
            aria-selected={selected}
            aria-controls={`settings-panel-${id}`}
            aria-label={hasAttention ? `${displayLabel}: ${displayDescription} (${attentionLabel})` : `${displayLabel}: ${displayDescription}`}
            title={hasAttention ? `${displayDescription} (${attentionLabel})` : displayDescription}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            onClick={() => onSelect(id)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={`settings-nav-pill ui-focus-ring${selected ? " active" : ""}${compact ? " is-compact" : ""}`}
            style={{
              opacity: disabled ? 0.45 : 1,
              cursor: disabled ? "not-allowed" : "pointer",
            }}
          >
            <span className="settings-nav-pill-icon">
              <Icon size={compact ? 14 : 13} aria-hidden="true" />
              {hasAttention && (
                <span
                  aria-hidden="true"
                  className="settings-nav-pill-dot"
                />
              )}
            </span>
            <span className="settings-nav-pill-text">
              <span className="settings-nav-pill-label">{displayLabel}</span>
              {!compact && (
                <span className="settings-nav-pill-desc">{displayDescription}</span>
              )}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
