"use client";

import {
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import type { CompactionMethod } from "@/lib/compaction-methods";
import { useI18n } from "@/lib/i18n";

export type NativeSettings = {
  defaultThinkingLevel?: "auto" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  providers?: { autoThinkingSource?: "classifier" | "vendor" };
  hideThinkingBlock?: boolean;
  externalThinking?: boolean;
  textVerbosity?: "low" | "medium" | "high";
  personality?: "default" | "friendly" | "pragmatic" | "none";
  advisor?: { enabled?: boolean; subagents?: boolean; syncBacklog?: "off" | "1" | "3" | "5"; immuneTurns?: number };
  tools?: {
    approvalMode?: "always-ask" | "write" | "yolo";
    approval?: { bash?: "allow" | "prompt" | "deny"; extension?: "allow" | "prompt" };
  };
  compaction?: {
    enabled?: boolean;
    midTurnEnabled?: boolean;
    methodOrder?: CompactionMethod[];
    autoContinue?: boolean;
    keepRecentTokens?: number;
  };
  memory?: { backend?: "off" | "local" | "mnemopi" | "hindsight" };
  autolearn?: { enabled?: boolean; autoContinue?: boolean; minToolCalls?: number };
  mnemopi?: {
    scoping?: "global" | "per-project" | "per-project-tagged";
    autoRecall?: boolean;
    autoRetain?: boolean;
    noEmbeddings?: boolean;
  };
  mcp?: {
    enableProjectConfig?: boolean;
    renderMarkdownResults?: boolean;
    notifications?: boolean;
    notificationDebounceMs?: number;
  };
  retry?: {
    enabled?: boolean;
    maxRetries?: number;
    modelFallback?: boolean;
    continueAfterUsageReset?: boolean;
    fallbackRevertPolicy?: "cooldown-expiry" | "never";
    fallbackChains?: Record<string, string[]>;
  };
};

export const nativeSelectStyle = {
  minHeight: "var(--control-height)",
  padding: "4px var(--control-padding-inline)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-control)",
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: "var(--text-sm)",
  maxWidth: "100%",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  fontFamily: "inherit",
  cursor: "pointer",
} as const;

export function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export const SettingsHighlightContext = createContext<string | null>(null);

export type EnhancedChildProps = {
  id?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-label"?: string;
};

/** Page title block with optional right-aligned header action (e.g. Send test). */
export function SettingsPageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="settings-page-header">
      <div className="settings-page-header-copy">
        <h2 className="display-serif">{title}</h2>
        {subtitle && <p className="settings-page-subtitle">{subtitle}</p>}
      </div>
      {action && <div className="settings-page-header-action">{action}</div>}
    </header>
  );
}

/** Logical group container with uppercase Cursor/Linear section label and unified surface. */
export function SettingsGroup({
  title,
  description,
  badge,
  action,
  searchId,
  testId,
  disabled,
  children,
}: {
  title?: string;
  description?: string;
  badge?: ReactNode;
  action?: ReactNode;
  searchId?: string;
  testId?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const highlightId = useContext(SettingsHighlightContext);
  const highlighted = Boolean(searchId && highlightId !== null && highlightId === searchId);

  useEffect(() => {
    if (highlighted && ref.current) {
      ref.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlighted]);

  return (
    <section
      ref={ref}
      data-search-id={searchId}
      data-testid={testId}
      className={`settings-group-block${disabled ? " is-disabled" : ""}`}
    >
      {(title || badge || action) && (
        <div className="settings-group-head">
          <div className="settings-group-head-main">
            {title && <h3 className="settings-group-label">{title}</h3>}
            {badge}
          </div>
          {action && <div className="settings-group-head-action">{action}</div>}
        </div>
      )}
      {description && <p className="settings-group-desc">{description}</p>}
      <div className={`settings-group-card${highlighted ? " is-highlighted" : ""}`}>{children}</div>
    </section>
  );
}

/** Single setting row supporting search-result highlight, accessible child labelling, and inline/stacked layouts. */
export function SettingsRow({
  label,
  description,
  badge,
  scope,
  searchId,
  disabled,
  layout = "inline",
  children,
}: {
  label: string;
  description?: string;
  badge?: ReactNode;
  scope?: "UI" | "Native OMP" | "Workspace";
  searchId?: string;
  disabled?: boolean;
  layout?: "inline" | "stack";
  children: ReactNode;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const highlightId = useContext(SettingsHighlightContext);
  const settingSlug = searchId || slugify(label);
  const highlighted = highlightId !== null && (highlightId === settingSlug || highlightId === slugify(label));
  const settingId = `setting-${settingSlug}`;
  const labelId = `setting-label-${settingSlug}`;
  const descId = description ? `setting-desc-${settingSlug}` : undefined;

  const formatScope = (s?: string) => {
    if (s === "UI") return t("settingsConfig.chipUI");
    if (s === "Native OMP") return t("settingsConfig.chipNativeOMP");
    if (s === "Workspace") return t("settingsConfig.chipWorkspace");
    return s;
  };

  useEffect(() => {
    if (highlighted && ref.current) {
      ref.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlighted]);

  let enhancedChild = children;
  if (isValidElement(children)) {
    const childProps = children.props as EnhancedChildProps;
    enhancedChild = cloneElement(children as ReactElement<EnhancedChildProps>, {
      id: childProps.id || settingId,
      "aria-labelledby": childProps["aria-labelledby"] || labelId,
      "aria-describedby": childProps["aria-describedby"] || descId,
      "aria-label": childProps["aria-label"] || label,
    });
  }

  return (
    <div
      ref={ref}
      data-search-id={settingSlug}
      className={`settings-row settings-row--${layout}${disabled ? " is-disabled" : ""}${highlighted ? " is-highlighted" : ""}`}
    >
      <div className="settings-row-text">
        <div className="settings-row-title-line">
          <label id={labelId} htmlFor={settingId} className="settings-row-title">
            {label}
          </label>
          {badge}
          {scope && scope !== "UI" && <span className="settings-scope-chip">{formatScope(scope)}</span>}
        </div>
        {description && (
          <span id={descId} className="settings-row-desc">
            {description}
          </span>
        )}
      </div>
      <div className="settings-row-control">{enhancedChild}</div>
    </div>
  );
}

/** Compact pill segmented control for low-cardinality enum options (2-7 choices). */
export function SettingsSegmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
  size = "md",
  ...aria
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string; description?: string }>;
  onChange: (value: T) => void;
  disabled?: boolean;
  size?: "sm" | "md";
} & EnhancedChildProps) {
  return (
    <div role="group" className={`settings-segmented settings-segmented--${size}`} {...aria}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            title={option.description}
            onClick={() => onChange(option.value)}
            className={`settings-segmented-btn ui-focus-ring${selected ? " is-selected" : ""}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Decision-grade horizontal choice cards (e.g. approval policy presets). */
export function SettingsChoiceCards<T extends string>({
  value,
  options,
  onChange,
  disabled,
  ...aria
}: {
  value: T;
  options: ReadonlyArray<{
    value: T;
    title: string;
    description: string;
    badge?: string;
    tone?: "default" | "caution" | "danger";
    icon?: ReactNode;
  }>;
  onChange: (value: T) => void;
  disabled?: boolean;
} & EnhancedChildProps) {
  return (
    <div role="radiogroup" className="settings-choice-grid" {...aria}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={`settings-choice-card ui-focus-ring${selected ? " is-selected" : ""}${option.tone ? ` tone-${option.tone}` : ""}`}
          >
            <div className="settings-choice-card-head">
              {option.icon && <span className="settings-choice-card-icon" aria-hidden="true">{option.icon}</span>}
              <span className="settings-choice-card-title">{option.title}</span>
              {option.badge && <span className="settings-choice-card-badge">{option.badge}</span>}
            </div>
            <span className="settings-choice-card-desc">{option.description}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Compact inline status strip with optional action button, replacing heavy banner Alerts inside groups. */
export function SettingsStatusStrip({
  tone,
  icon,
  testId,
  children,
  action,
}: {
  tone: "info" | "success" | "warning" | "danger";
  icon?: ReactNode;
  testId?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  const role = tone === "warning" || tone === "danger" ? "alert" : "status";
  return (
    <div role={role} data-testid={testId} className={`settings-status-strip tone-${tone}`}>
      {icon && <span className="settings-status-strip-icon" aria-hidden="true">{icon}</span>}
      <div className="settings-status-strip-body">{children}</div>
      {action && <div className="settings-status-strip-action">{action}</div>}
    </div>
  );
}
