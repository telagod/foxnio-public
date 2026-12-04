"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sendAgentCommand } from "@/lib/agent-client";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useI18n } from "@/lib/i18n";
import { formatApiError } from "@/lib/i18n/api-error";
import { Dialog, DialogContent } from "@/components/ui/primitives";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { ConfirmDialog } from "@/components/ui/field";
import { toast } from "@/components/ui/toast";
import { Plus } from "lucide-react";
import { SettingsSegmented, SettingsStatusStrip } from "./settings/SettingsPrimitives";
import { SettingsTabs, type SettingsTab } from "./SettingsTabs";
import type { PluginPackageInfo, PluginsResponse } from "@/lib/api-types";

function PluginsConfigSurface({
  embedded,
  isMobile,
  onClose,
  children,
}: {
  embedded: boolean;
  isMobile: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  if (embedded) return <>{children}</>;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        ariaLabel={t("pluginsConfig.title")}
        style={{
          width: isMobile ? "calc(100vw - 16px)" : 860,
          maxWidth: "calc(100vw - 16px)",
          height: isMobile ? "calc((100dvh / var(--ui-scale)) - 16px)" : "calc(78vh / var(--ui-scale))",
          maxHeight: "calc((100dvh / var(--ui-scale)) - 16px)",
          padding: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

type PluginScope = PluginPackageInfo["scope"];
type PluginAction = "install" | "remove" | "update" | "disable" | "enable";

function shortenPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

function packageKey(pkg: Pick<PluginPackageInfo, "source" | "scope">): string {
  return `${pkg.scope}\0${pkg.source}`;
}

function resourceSummary(
  pkg: PluginPackageInfo,
  t: (key: string, vars?: Record<string, string | number>) => string,
  tn: (key: string, count: number, vars?: Record<string, string | number>) => string,
): string {
  if (pkg.disabled) return t("pluginsConfig.disabled");
  const parts = [
    pkg.counts.extensions ? tn("pluginsConfig.extCount", pkg.counts.extensions) : "",
    pkg.counts.skills ? tn("pluginsConfig.skillCount", pkg.counts.skills) : "",
    pkg.counts.prompts ? tn("pluginsConfig.promptCount", pkg.counts.prompts) : "",
    pkg.counts.themes ? tn("pluginsConfig.themeCount", pkg.counts.themes) : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : t("pluginsConfig.noResources");
}

function versionSummary(pkg: PluginPackageInfo, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const parts = [];
  if (pkg.version) parts.push(t("pluginsConfig.installedVersion", { version: pkg.version }));
  if (pkg.configuredVersion) {
    parts.push(t("pluginsConfig.configuredVersion", { version: pkg.configuredVersion }));
  }
  return parts.length ? parts.join(" · ") : t("pluginsConfig.unknown");
}

function installLocation(scope: PluginScope, cwd: string | null): string {
  return scope === "project" && cwd
    ? `${shortenPath(cwd)}/.omp`
    : "~/.omp/plugins";
}

function findInstalledPackage(
  packages: PluginPackageInfo[],
  source: string,
  scope: PluginScope,
): PluginPackageInfo | undefined {
  const trimmed = source.trim();
  const withoutNpmPrefix = trimmed.startsWith("npm:") ? trimmed.slice(4) : trimmed;
  return packages.find((pkg) => pkg.scope === scope && pkg.source === trimmed)
    ?? packages.find((pkg) => pkg.scope === scope && pkg.source === `npm:${withoutNpmPrefix}`)
    ?? packages.find((pkg) => pkg.scope === scope && pkg.source.endsWith(trimmed));
}

function statusColor(status: PluginPackageInfo["status"]): string {
  if (status === "loaded") return "var(--accent)";
  if (status === "installed") return "var(--status-warning)";
  if (status === "disabled") return "var(--text-dim)";
  return "var(--status-error)";
}

function scopeKey(scope: PluginScope): string {
  return scope === "project" ? "pluginsConfig.scopeProject" : "pluginsConfig.scopeGlobal";
}

const STATUS_KEYS: Record<PluginPackageInfo["status"], string> = {
  loaded: "pluginsConfig.statusLoaded",
  installed: "pluginsConfig.statusInstalled",
  missing: "pluginsConfig.statusMissing",
  disabled: "pluginsConfig.statusDisabled",
};

function ResourceList({ pkg }: { pkg: PluginPackageInfo }) {
  const { t } = useI18n();
  const groups = ([
    ["extension", "pluginsConfig.extensions"],
    ["skill", "pluginsConfig.skills"],
    ["prompt", "pluginsConfig.prompts"],
    ["theme", "pluginsConfig.themes"],
  ] as const)
    .map(([kind, labelKey]) => ({
      kind,
      label: t(labelKey),
      resources: pkg.resources.filter((resource) => resource.kind === kind),
    }))
    .filter((group) => group.resources.length > 0);

  if (groups.length === 0) {
    return (
      <div style={{ fontSize: 12, color: "var(--text-dim)" }}>
        {pkg.disabled ? t("pluginsConfig.packageDisabled") : t("pluginsConfig.noResolvedResources")}
      </div>
    );
  }

  return (
    <div className="ext-resource-card">
      {groups.map((group) => (
        <div key={group.kind} className="ext-resource-group">
          <div className="ext-resource-group-label">{group.label}</div>
          <div>
            {group.resources.map((resource) => (
              <div key={`${resource.kind}:${resource.path}`} className="ext-resource-item">
                <div className="ext-resource-name" title={resource.path}>
                  {resource.name}
                </div>
                <div className="ext-resource-path" title={resource.path}>
                  {resource.relativePath}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ScopeTag({ scope }: { scope: PluginScope }) {
  const { t } = useI18n();
  return (
    <span className={`ext-scope-pill${scope === "project" ? " ext-scope-pill--project" : ""}`}>
      {t(scopeKey(scope))}
    </span>
  );
}

function AddPluginPanel({
  cwd,
  source,
  scope,
  busy,
  actionError,
  onSourceChange,
  onScopeChange,
  onInstall,
}: {
  /** null: the user level only (no project scope). */
  cwd: string | null;
  source: string;
  scope: PluginScope;
  busy: boolean;
  actionError: string | null;
  onSourceChange: (value: string) => void;
  onScopeChange: (scope: PluginScope) => void;
  onInstall: () => void;
}) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const examples = ["npm:@scope/pi-plugin", "git:https://github.com/user/repo", "/absolute/path/to/plugin"];

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div className="ext-detail-stack" style={{ maxWidth: 660 }}>
      <div className="ext-detail-head" style={{ paddingBottom: 12 }}>
        <div className="ext-detail-head-copy">
          <h3 className="ext-detail-title" style={{ fontFamily: "inherit" }}>
            {t("pluginsConfig.addPluginTitle")}
          </h3>
          <div className="ext-detail-path">{installLocation(scope, cwd)}</div>
        </div>
      </div>

      <label htmlFor="plugin-source" className="ext-field">
        <span className="ext-field-label">{t("pluginsConfig.source")}</span>
        <input
          id="plugin-source"
          ref={inputRef}
          aria-label={t("pluginsConfig.source")}
          value={source}
          onChange={(e) => onSourceChange(e.target.value)}
          placeholder="npm:@scope/package"
          className="ext-input"
          onKeyDown={(e) => {
            if (e.key === "Enter" && source.trim() && !busy) onInstall();
          }}
        />
      </label>

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        {cwd && (
          <SettingsSegmented<PluginScope>
            size="sm"
            aria-label={t("pluginsConfig.title")}
            value={scope}
            onChange={onScopeChange}
            options={[
              { value: "global", label: t("pluginsConfig.scopeGlobal") },
              { value: "project", label: t("pluginsConfig.scopeProject") },
            ]}
          />
        )}
        <button
          type="button"
          onClick={onInstall}
          disabled={busy || !source.trim()}
          className="ext-btn ext-btn--primary ui-focus-ring"
        >
          {busy ? t("pluginsConfig.installing") : t("pluginsConfig.install")}
        </button>
      </div>

      <div className="ext-field">
        <span className="ext-field-label">{t("pluginsConfig.examples")}</span>
        <div className="ext-example-list">
          {examples.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => onSourceChange(example)}
              className="ext-example-btn ui-focus-ring"
            >
              {example}
            </button>
          ))}
        </div>
      </div>

      {actionError && <SettingsStatusStrip tone="danger">{actionError}</SettingsStatusStrip>}
    </div>
  );
}

function PackageDetail({
  pkg,
  cwd,
  busyKey,
  actionError,
  actionMessage,
  sessionId,
  onAction,
  onReloadSession,
}: {
  pkg: PluginPackageInfo;
  cwd: string | null;
  busyKey: string | null;
  actionError: string | null;
  actionMessage: string | null;
  sessionId: string | null;
  onAction: (action: PluginAction, pkg: PluginPackageInfo) => void;
  onReloadSession: () => void;
}) {
  const { t, tn } = useI18n();
  const key = packageKey(pkg);
  const busy = busyKey?.endsWith(key) ?? false;
  const reloadBusy = busyKey === "reload";
  const enabled = !pkg.disabled;
  const toggleLabel = pkg.disabled ? t("pluginsConfig.enablePackage") : t("pluginsConfig.disablePackage");
  const [confirmRemove, setConfirmRemove] = useState(false);

  return (
    <div className="ext-detail-stack">
      <div className="ext-detail-head">
        <div className="ext-detail-head-copy">
          <div className="ext-detail-title-row">
            <h3 className="ext-detail-title">{pkg.source}</h3>
            <ScopeTag scope={pkg.scope} />
            {pkg.disabled ? (
              <span className="ext-status-pill">{t("pluginsConfig.badgeDisabled")}</span>
            ) : (
              pkg.filtered && (
                <span className="ext-status-pill ext-status-pill--warning">
                  {t("pluginsConfig.badgeFiltered")}
                </span>
              )
            )}
          </div>
        </div>

        <div className="ext-detail-actions">
          <span title={toggleLabel}>
            <ToggleSwitch
              checked={enabled}
              disabled={busy || reloadBusy}
              aria-label={toggleLabel}
              onChange={() => onAction(pkg.disabled ? "enable" : "disable", pkg)}
            />
          </span>
          <button
            type="button"
            onClick={() => onAction("update", pkg)}
            disabled={busy || reloadBusy}
            className="ext-btn ext-btn--sm ui-focus-ring"
          >
            {busyKey === `update:${key}` ? t("pluginsConfig.updating") : t("pluginsConfig.update")}
          </button>
          <button
            type="button"
            onClick={onReloadSession}
            disabled={!sessionId || reloadBusy || busy}
            className="ext-btn ext-btn--sm ui-focus-ring"
            title={sessionId ? t("pluginsConfig.reloadCurrentSession") : t("pluginsConfig.openSessionToReload")}
          >
            {reloadBusy ? t("pluginsConfig.reloading") : t("pluginsConfig.reloadSession")}
          </button>
          <button
            type="button"
            onClick={() => setConfirmRemove(true)}
            disabled={busy || reloadBusy}
            className="ext-btn ext-btn--sm ext-btn--danger ui-focus-ring"
          >
            {busyKey === `remove:${key}` ? t("pluginsConfig.removing") : t("pluginsConfig.remove")}
          </button>
        </div>
      </div>

      <div className="ext-meta-list">
        <div className="ext-meta-row">
          <div className="ext-meta-key">{t("pluginsConfig.status")}</div>
          <div className="ext-meta-val" style={{ color: statusColor(pkg.status) }}>
            {t(STATUS_KEYS[pkg.status])}
          </div>
        </div>
        <div className="ext-meta-row">
          <div className="ext-meta-key">{t("pluginsConfig.version")}</div>
          <div className="ext-meta-val ext-meta-val--mono">{versionSummary(pkg, t)}</div>
        </div>
        <div className="ext-meta-row">
          <div className="ext-meta-key">{t("pluginsConfig.package")}</div>
          <div className="ext-meta-val ext-meta-val--mono">
            {pkg.packageName ?? t("pluginsConfig.unknown")}
          </div>
        </div>
        <div className="ext-meta-row">
          <div className="ext-meta-key">{t("pluginsConfig.resources")}</div>
          <div className="ext-meta-val ext-meta-val--muted">{resourceSummary(pkg, t, tn)}</div>
        </div>
        <div className="ext-meta-row">
          <div className="ext-meta-key">{t("pluginsConfig.installedPath")}</div>
          <div className={`ext-meta-val ${pkg.installedPath ? "ext-meta-val--mono" : "ext-meta-val--error"}`}>
            {pkg.installedPath ? shortenPath(pkg.installedPath) : t("pluginsConfig.notFound")}
          </div>
        </div>
        {cwd && (
          <div className="ext-meta-row">
            <div className="ext-meta-key">{t("pluginsConfig.cwd")}</div>
            <div className="ext-meta-val ext-meta-val--mono">{shortenPath(cwd)}</div>
          </div>
        )}
      </div>

      <div className="ext-field">
        <span className="ext-field-label" style={{ color: "var(--text)", fontWeight: 600 }}>
          {t("pluginsConfig.resolvedResources")}
        </span>
        <ResourceList pkg={pkg} />
      </div>

      {actionMessage && <SettingsStatusStrip tone="success">{actionMessage}</SettingsStatusStrip>}
      {actionError && <SettingsStatusStrip tone="danger">{actionError}</SettingsStatusStrip>}

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("pluginsConfig.removePluginTitle")}
        description={t("pluginsConfig.removePluginBody", { source: pkg.source })}
        confirmLabel={t("pluginsConfig.remove")}
        cancelLabel={t("pluginsConfig.cancel")}
        danger
        onConfirm={() => {
          setConfirmRemove(false);
          onAction("remove", pkg);
        }}
      />
    </div>
  );
}

export function PluginsConfig({
  cwd,
  sessionId,
  onClose,
  onReloaded,
  onSelectTab,
  embedded = false,
}: {
  /** null: the user level only, as a request without a cwd lists and changes it. */
  cwd: string | null;
  sessionId: string | null;
  onClose: () => void;
  onReloaded?: () => void;
  onSelectTab?: (tab: SettingsTab) => void;
  embedded?: boolean;
}) {
  const isMobile = useIsMobile();
  const { t, tn } = useI18n();
  const [data, setData] = useState<PluginsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [addMode, setAddMode] = useState(false);
  const [installSource, setInstallSource] = useState("");
  const [installScope, setInstallScope] = useState<PluginScope>("global");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const packages = useMemo(() => data?.packages ?? [], [data?.packages]);
  const selectedPackage = packages.find((pkg) => packageKey(pkg) === selected) ?? null;

  const groupedPackages = useMemo(() => {
    return (["project", "global"] as PluginScope[])
      .map((scope) => ({ scope, packages: packages.filter((pkg) => pkg.scope === scope) }))
      .filter((group) => group.packages.length > 0);
  }, [packages]);

  const loadPlugins = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(cwd ? `/api/plugins?cwd=${encodeURIComponent(cwd)}` : "/api/plugins");
      const next = (await res.json()) as PluginsResponse & { error?: string; code?: string };
      if (!res.ok || next.error) throw new Error(formatApiError(next.error ? next : `HTTP ${res.status}`));
      setData(next);
      setAddMode((current) => next.packages.length === 0 || current);
      setSelected((current) => {
        if (current && next.packages.some((pkg) => packageKey(pkg) === current)) return current;
        return next.packages[0] ? packageKey(next.packages[0]) : null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  const runAction = useCallback(async (action: PluginAction, pkg: PluginPackageInfo) => {
    const key = packageKey(pkg);
    setBusyKey(`${action}:${key}`);
    setActionError(null);
    setActionMessage(null);
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, source: pkg.source, scope: pkg.scope, cwd }),
      });
      const next = (await res.json()) as PluginsResponse & { error?: string; code?: string };
      if (!res.ok || next.error) throw new Error(formatApiError(next.error ? next : `HTTP ${res.status}`));
      setData(next);
      if (action === "remove") {
        setSelected(next.packages[0] ? packageKey(next.packages[0]) : null);
        if (next.packages.length === 0) setAddMode(true);
        setActionMessage(t("pluginsConfig.packageRemoved"));
        toast.success(t("pluginsConfig.packageRemoved"));
      } else {
        const messageKeys: Record<Exclude<PluginAction, "remove">, string> = {
          install: "pluginsConfig.packageInstalled",
          update: "pluginsConfig.packageUpdated",
          disable: "pluginsConfig.packageDisabledMsg",
          enable: "pluginsConfig.packageEnabledMsg",
        };
        setActionMessage(t(messageKeys[action]));
        toast.success(t(messageKeys[action]));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setActionError(msg);
      toast.error(t("pluginsConfig.actionErrorTitle", { action: t(`pluginsConfig.action_${action}`) }), msg);
    } finally {
      setBusyKey(null);
    }
  }, [cwd, t]);

  const installPlugin = useCallback(async () => {
    const source = installSource.trim();
    if (!source) return;
    const key = `${installScope}\0${source}`;
    setBusyKey(`install:${key}`);
    setActionError(null);
    setActionMessage(null);
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "install", source, scope: installScope, cwd }),
      });
      const next = (await res.json()) as PluginsResponse & { error?: string; code?: string };
      if (!res.ok || next.error) throw new Error(formatApiError(next.error ? next : `HTTP ${res.status}`));
      setData(next);
      const installed = findInstalledPackage(next.packages, source, installScope);
      setSelected(installed ? packageKey(installed) : key);
      setAddMode(false);
      setInstallSource("");
      setActionMessage(t("pluginsConfig.packageInstalled"));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }, [cwd, installScope, installSource, t]);

  const reloadSession = useCallback(async () => {
    if (!sessionId) return;
    setBusyKey("reload");
    setActionError(null);
    setActionMessage(null);
    try {
      await sendAgentCommand(sessionId, { type: "reload" });
      onReloaded?.();
      await loadPlugins();
      setActionMessage(t("pluginsConfig.sessionReloaded"));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }, [loadPlugins, onReloaded, sessionId, t]);

  const addBusy = busyKey?.startsWith("install:") ?? false;
  const hasDiagnosticError = Boolean(data?.diagnostics.some((d) => d.type === "error"));

  const toolbarNode = (
    <div className="ext-toolbar" style={!embedded ? { padding: "10px 18px", borderBottom: "1px solid var(--border)", flexShrink: 0 } : undefined}>
      <div className="ext-toolbar-meta">
        {data?.diagnostics.length ? (
          <span
            title={data.diagnostics.map((d) => `${d.type}: ${d.source ? `${d.source}: ` : ""}${d.message}`).join("\n")}
            className={`ext-summary-pill ${hasDiagnosticError ? "ext-summary-pill--danger" : "ext-summary-pill--warning"}`}
          >
            {tn("pluginsConfig.diagnosticCount", data.diagnostics.length)}
          </span>
        ) : data ? (
          <span className="ext-summary-pill">
            {t("pluginsConfig.totalsSummary", {
              extensions: data.totals.extensions,
              skills: data.totals.skills,
              prompts: data.totals.prompts,
              themes: data.totals.themes,
            })}
          </span>
        ) : null}
      </div>
      <div className="ext-toolbar-actions">
        <button
          type="button"
          onClick={() => void loadPlugins()}
          disabled={loading || busyKey !== null}
          className="ext-btn ui-focus-ring"
        >
          {t("pluginsConfig.refresh")}
        </button>
        <button
          type="button"
          onClick={() => {
            setAddMode(true);
            setActionError(null);
            setActionMessage(null);
          }}
          className="ext-btn ext-btn--primary ui-focus-ring"
        >
          <Plus size={13} aria-hidden="true" />
          <span>{t("pluginsConfig.addPlugin")}</span>
        </button>
      </div>
    </div>
  );

  const workbenchNode = (
    <div className={`ext-workbench${embedded ? "" : " ext-workbench--dialog"}`}>
      <div className="ext-workbench-grid">
        <div className="ext-workbench-rail">
          <div className="ext-workbench-rail-scroll">
            {loading ? (
              <div style={{ padding: "10px 8px", fontSize: 12, color: "var(--text-muted)" }}>
                {t("pluginsConfig.loading")}
              </div>
            ) : error ? (
              <div style={{ padding: "10px 8px", fontSize: 11.5, color: "var(--status-error)" }}>
                {error}
              </div>
            ) : packages.length === 0 ? (
              <div style={{ padding: "10px 8px", fontSize: 11.5, color: "var(--text-dim)" }}>
                {t("pluginsConfig.noPlugins")}
              </div>
            ) : (
              groupedPackages.map((group) => (
                <div key={group.scope} className="ext-workbench-group">
                  <div className="ext-workbench-group-label">{t(scopeKey(group.scope))}</div>
                  {group.packages.map((pkg) => {
                    const key = packageKey(pkg);
                    const isSelected = !addMode && selected === key;
                    return (
                      <button
                        type="button"
                        key={key}
                        onClick={() => {
                          setSelected(key);
                          setAddMode(false);
                          setActionError(null);
                          setActionMessage(null);
                        }}
                        className={`ext-list-item ui-focus-ring${isSelected ? " is-selected" : ""}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`ext-list-dot ext-list-dot--${pkg.status}`}
                        />
                        <div className="ext-list-copy">
                          <div className={`ext-list-title${pkg.disabled ? " is-dormant" : ""}`}>
                            {pkg.source}
                          </div>
                          <div className="ext-list-sub">{resourceSummary(pkg, t, tn)}</div>
                          {(pkg.version || pkg.configuredVersion) && (
                            <div className="ext-list-sub">{versionSummary(pkg, t)}</div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="ext-workbench-detail">
          {addMode ? (
            <AddPluginPanel
              cwd={cwd}
              source={installSource}
              scope={installScope}
              busy={addBusy}
              actionError={actionError}
              onSourceChange={setInstallSource}
              onScopeChange={setInstallScope}
              onInstall={installPlugin}
            />
          ) : loading ? (
            <div className="ext-skeleton-stack">
              <div className="skeleton" style={{ height: 18, width: "40%" }} />
              <div className="skeleton" style={{ height: 12, width: "70%" }} />
              <div className="skeleton" style={{ height: 12, width: "55%" }} />
              <div className="skeleton" style={{ height: 90, width: "100%" }} />
            </div>
          ) : selectedPackage ? (
            <PackageDetail
              key={packageKey(selectedPackage)}
              pkg={selectedPackage}
              cwd={cwd}
              busyKey={busyKey}
              actionError={actionError}
              actionMessage={actionMessage}
              sessionId={sessionId}
              onAction={runAction}
              onReloadSession={reloadSession}
            />
          ) : (
            <div className="ext-empty-state">{t("pluginsConfig.selectPackage")}</div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <PluginsConfigSurface embedded={embedded} isMobile={isMobile} onClose={onClose}>
      {!embedded && (
        <div className="ext-dialog-header">
          <div className="ext-dialog-header-main">
            <span className="ext-dialog-title">{t("pluginsConfig.title")}</span>
            {cwd && <code className="ext-dialog-path">{shortenPath(cwd)}</code>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("pluginsConfig.close")}
            className="ext-dialog-close"
          >
            ×
          </button>
        </div>
      )}
      {!embedded && onSelectTab && <SettingsTabs active="plugins" onSelect={onSelectTab} />}

      {embedded ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {toolbarNode}
          {workbenchNode}
        </div>
      ) : (
        <>
          {toolbarNode}
          {workbenchNode}
        </>
      )}

      {!embedded && (
        <div className="ext-dialog-footer">
          <div className="ext-dialog-footer-meta">
            {data?.diagnostics.length ? (
              <span
                title={data.diagnostics.map((d) => `${d.type}: ${d.source ? `${d.source}: ` : ""}${d.message}`).join("\n")}
                style={{ color: hasDiagnosticError ? "var(--status-error)" : "var(--status-warning)" }}
              >
                {tn("pluginsConfig.diagnosticCount", data.diagnostics.length)}
              </span>
            ) : (
              <span>
                {data
                  ? t("pluginsConfig.totalsSummary", {
                      extensions: data.totals.extensions,
                      skills: data.totals.skills,
                      prompts: data.totals.prompts,
                      themes: data.totals.themes,
                    })
                  : ""}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadPlugins()}
            disabled={loading || busyKey !== null}
            className="ext-btn ui-focus-ring"
          >
            {t("pluginsConfig.refresh")}
          </button>
          <button type="button" onClick={onClose} className="ext-btn ui-focus-ring">
            {t("pluginsConfig.close")}
          </button>
        </div>
      )}
    </PluginsConfigSurface>
  );
}
