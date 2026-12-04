"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, Download, Monitor, Play, RefreshCw, RotateCcw, Square, Trash2 } from "lucide-react";
import { Alert } from "@/components/ui/field";
import { ThemedSelect } from "@/components/ui/primitives";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { toast } from "@/components/ui/toast";
import { copyText } from "@/lib/clipboard";
import { useI18n } from "@/lib/i18n";
import { formatAgentEnvText, parseAgentEnvText, type AgentEnvErrorLabels } from "@/lib/omp/agent-env-policy";
import { isRecord } from "@/lib/type-guards";
import { AppDevicesSetting } from "../AppDevicesSetting";
import type { AppUpdateInfo } from "../AppUpdateDialog";
import { OmpAgentDirsSetting } from "./OmpAgentDirsSetting";
import {
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  nativeSelectStyle,
} from "./SettingsPrimitives";

export type WindowsServiceStatus = {
  isWindows: boolean;
  isInstalled: boolean;
  autostart: boolean;
  isRunning: boolean;
  port: number;
  hostname: string;
  mode: "start" | "dev";
  desktopShortcutExists: boolean;
  startMenuShortcutExists: boolean;
  startupShortcutExists: boolean;
  logFile: string;
  configFile: string;
  serviceUrl: string;
  version: string;
};

/** Server-side omp-web setting (lib/web-settings.ts): applies to restarts, not sessions already stopped. */
function AutoResumeSessionsSetting() {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  // While a save is in flight the toggle is disabled: two overlapping PUTs can resolve out of order.
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch("/api/web-settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { autoResumeSessions?: boolean } | null) => {
        if (alive) setEnabled(data?.autoResumeSessions === true);
      })
      .catch(() => { if (alive) setEnabled(false); });
    return () => { alive = false; };
  }, []);
  const change = async (next: boolean) => {
    if (saving) return;
    const previous = enabled;
    setEnabled(next);
    setSaving(true);
    try {
      const res = await fetch("/api/web-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoResumeSessions: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      setEnabled(previous);
      toast.error(t("settingsConfig.autoResumeSessionsSaveFailed"), error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsRow
      searchId="auto-resume-sessions"
      label={t("settingsConfig.autoResumeSessions")}
      description={t("settingsConfig.autoResumeSessionsDesc")}
    >
      <ToggleSwitch checked={enabled === true} disabled={enabled === null || saving} onChange={(next) => void change(next)} />
    </SettingsRow>
  );
}

const UPLOAD_RETENTION_CHOICES: readonly (number | null)[] = [null, 7, 30, 90];

/** Server-side omp-web setting (lib/web-settings.ts): every host's daemon applies it to its own sessions' uploads. */
function UploadRetentionSetting() {
  const { t, tn } = useI18n();
  // undefined until loaded; null is "Never".
  const [days, setDays] = useState<number | null | undefined>(undefined);
  // Blocks a second change until the save lands: two PUTs in flight could finish out of order.
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch("/api/web-settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { uploadRetentionDays?: number | null } | null) => {
        if (alive && data && data.uploadRetentionDays !== undefined) setDays(data.uploadRetentionDays);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  const change = async (next: number | null) => {
    const previous = days;
    setDays(next);
    setSaving(true);
    try {
      const res = await fetch("/api/web-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadRetentionDays: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      setDays(previous);
      toast.error(t("settingsConfig.uploadRetentionSaveFailed"), error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  // A value set through the API (e.g. 14 days) stays visible as its own choice.
  const choices = days === undefined || UPLOAD_RETENTION_CHOICES.includes(days) ? UPLOAD_RETENTION_CHOICES : [...UPLOAD_RETENTION_CHOICES, days];
  return (
    <SettingsRow searchId="upload-retention" label={t("settingsConfig.uploadRetention")} description={t("settingsConfig.uploadRetentionDesc")}>
      <ThemedSelect
        style={nativeSelectStyle}
        value={days === undefined ? "30" : String(days)}
        disabled={days === undefined || saving}
        onChange={(nextValue) => void change(nextValue === "null" ? null : Number(nextValue))}
        options={choices.map((choice) => ({
          value: String(choice),
          label: choice === null ? t("settingsConfig.uploadRetentionNever") : tn("settingsConfig.uploadRetentionDays", choice, { count: choice }),
        }))}
      />
    </SettingsRow>
  );
}

/** Server-side omp-web setting (issue #104): KEY=VALUE text injected into the
 * `omp` child process. Parsing/validation lives in lib/omp/agent-env.ts. */
function AgentEnvSetting({ cluster }: { cluster: boolean }) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  const errorLabels = useMemo<AgentEnvErrorLabels>(
    () => ({
      missingSeparator: (line) => t("settingsConfig.agentEnvErrMissingSeparator", { line }),
      emptyName: (line) => t("settingsConfig.agentEnvErrEmptyName", { line }),
      invalidName: (line, name) => t("settingsConfig.agentEnvErrInvalidName", { line, name }),
      deniedName: (line, name) => t("settingsConfig.agentEnvErrDenied", { line, name }),
    }),
    [t],
  );

  useEffect(() => {
    let alive = true;
    fetch("/api/web-settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { agentEnv?: Record<string, string> } | null) => {
        if (!alive) return;
        setText(formatAgentEnvText(isRecord(data?.agentEnv) ? data.agentEnv : {}));
        setLoaded(true);
      })
      .catch(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, []);

  const { errors } = useMemo(() => parseAgentEnvText(text, errorLabels), [text, errorLabels]);

  const save = async () => {
    if (errors.length > 0) return;
    setSaving(true);
    try {
      const res = await fetch("/api/web-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentEnv: text }),
      });
      const data = (await res.json().catch(() => null)) as { agentEnv?: Record<string, string>; errors?: string[] } | null;
      if (!res.ok) {
        throw new Error(
          data?.errors?.length
            ? data.errors.join("\n")
            : data && typeof data === "object" && "error" in data && typeof data.error === "string"
              ? data.error
              : `HTTP ${res.status}`,
        );
      }
      // Re-render from the server's canonical form so the textarea matches what is stored.
      setText(formatAgentEnvText(isRecord(data?.agentEnv) ? data.agentEnv : {}));
      toast.success(t("settingsConfig.agentEnvSaved"));
    } catch (error) {
      toast.error(t("settingsConfig.agentEnvSaveFailed"), error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      searchId="agent-env"
      layout="stack"
      scope="UI"
      label={t("settingsConfig.agentEnv")}
      description={t("settingsConfig.agentEnvDesc")}
    >
      <div className="settings-card-block system-env-block">
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          spellCheck={false}
          rows={5}
          disabled={!loaded}
          placeholder={t("settingsConfig.agentEnvPlaceholder")}
          aria-label={t("settingsConfig.agentEnv")}
          aria-invalid={errors.length > 0 || undefined}
          aria-describedby="agent-env-note"
          className={`system-env-textarea ui-focus-ring${errors.length > 0 ? " has-error" : ""}`}
        />
        {errors.length > 0 && (
          <ul role="alert" aria-label={t("settingsConfig.agentEnvErrors")} className="system-env-errors">
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        )}
        <p id="agent-env-note" className="system-env-note">{t("settingsConfig.agentEnvNote")}</p>
        {cluster && <p className="system-env-cluster-note">{t("settings.clusterConfigNotice")}</p>}
        <div>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !loaded || errors.length > 0}
            className="system-action-btn system-action-btn--primary ui-focus-ring"
          >
            {saving ? t("settingsConfig.agentEnvSaving") : t("settingsConfig.agentEnvSave")}
          </button>
        </div>
      </div>
    </SettingsRow>
  );
}

export function SystemSettingsPage({
  cluster,
  isMobile,
  appUpdate,
  onRefreshAppUpdate,
  onRequestAppUpdate,
  onSessionsMerged,
  embedded = false,
}: {
  cluster: boolean;
  isMobile: boolean;
  appUpdate: AppUpdateInfo | null;
  onRefreshAppUpdate: (force?: boolean) => Promise<AppUpdateInfo | null>;
  onRequestAppUpdate: () => void;
  onSessionsMerged?: () => void;
  embedded?: boolean;
}) {
  const { t } = useI18n();
  const [checkingAppUpdate, setCheckingAppUpdate] = useState(false);
  const [appUpdateMessage, setAppUpdateMessage] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [windowsService, setWindowsService] = useState<WindowsServiceStatus | null>(null);
  const [loadingWindowsService, setLoadingWindowsService] = useState(false);
  const [windowsServiceActionPending, setWindowsServiceActionPending] = useState(false);

  const appUpdateIsAvailable = Boolean(appUpdate?.updateAvailable);
  const appUpdatesDisabled = Boolean(appUpdate?.updatesDisabled);

  const fetchWindowsServiceStatus = useCallback(async () => {
    try {
      setLoadingWindowsService(true);
      const res = await fetch("/api/windows-service");
      if (res.ok) {
        const data = (await res.json()) as WindowsServiceStatus;
        setWindowsService(data);
      }
    } catch {
      // ignore
    } finally {
      setLoadingWindowsService(false);
    }
  }, []);

  useEffect(() => {
    void fetchWindowsServiceStatus();
  }, [fetchWindowsServiceStatus]);

  const performWindowsServiceAction = useCallback(
    async (
      action: "install" | "uninstall" | "toggle-autostart" | "start" | "stop" | "restart",
      payload: object = {},
    ) => {
      try {
        setWindowsServiceActionPending(true);
        setMessage(null);
        const res = await fetch("/api/windows-service", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ...payload }),
        });
        const data = (await res.json()) as {
          success?: boolean;
          error?: string;
          status?: WindowsServiceStatus;
          message?: string;
        };
        if (!res.ok || data.error) {
          setMessage(data.error || t("settingsConfig.windowsServiceActionFailed"));
        } else {
          if (data.status) setWindowsService(data.status);
          setMessage(data.message || t("settingsConfig.windowsServiceActionSuccess"));
        }
      } catch (e) {
        setMessage(e instanceof Error ? e.message : t("settingsConfig.windowsServiceActionFailed"));
      } finally {
        setWindowsServiceActionPending(false);
      }
    },
    [t],
  );

  const checkForAppUpdate = useCallback(async (force = false) => {
    if (appUpdatesDisabled) return;
    setCheckingAppUpdate(true);
    setAppUpdateMessage(null);
    try {
      await onRefreshAppUpdate(force);
    } catch (error) {
      setAppUpdateMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setCheckingAppUpdate(false);
    }
  }, [appUpdatesDisabled, onRefreshAppUpdate]);

  return (
    <>
      {!embedded && (
        <SettingsPageHeader
          title={t("settingsConfig.systemUpdates")}
          subtitle={t("settingsConfig.systemUpdatesDescription")}
        />
      )}

      <OmpAgentDirsSetting onSessionsMerged={onSessionsMerged} />

      <SettingsGroup title={t("settingsConfig.systemGroupRuntime")}>
        <AutoResumeSessionsSetting />
        <UploadRetentionSetting />
      </SettingsGroup>

      <SettingsGroup>
        <AgentEnvSetting cluster={cluster} />
      </SettingsGroup>

      <AppDevicesSetting />

      <SettingsGroup
        title={t("settingsConfig.systemGroupUpdates")}
        action={(
          <button
            type="button"
            onClick={() => void checkForAppUpdate(true)}
            disabled={checkingAppUpdate || appUpdatesDisabled}
            aria-label={t("settingsConfig.checkAppUpdates")}
            className="settings-header-btn ui-focus-ring"
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>{t("settingsConfig.refresh")}</span>
          </button>
        )}
      >
        <div className="system-update-summary">
          <div className="system-update-title-line">
            <span className="settings-row-title">{t("settingsConfig.appLabel")}</span>
            {appUpdateIsAvailable && (
              <span
                role="status"
                aria-label={t("settingsTabs.updateAvailable")}
                title={t("settingsTabs.updateAvailable")}
                className="system-update-dot"
              />
            )}
          </div>
          <div className={`system-update-version${appUpdateIsAvailable ? " is-available" : ""}`}>
            {appUpdatesDisabled
              ? t("settingsConfig.updatesDisabled")
              : checkingAppUpdate
                ? t("settingsConfig.checkingUpdates")
                : appUpdate?.updateAvailable
                  ? t("appShell.updateVersion", {
                      current: appUpdate.currentVersion ?? "?",
                      available: appUpdate.availableVersion ?? "?",
                    })
                  : appUpdate?.currentVersion
                    ? t("settingsConfig.upToDate", { version: appUpdate.currentVersion })
                    : t("settingsConfig.versionUnavailable")}
          </div>

          {appUpdate?.updateAvailable && (
            <div className="system-update-box">
              {appUpdate.selfUpdateSupported ? (
                <button
                  type="button"
                  onClick={onRequestAppUpdate}
                  className="system-action-btn system-action-btn--primary ui-focus-ring"
                >
                  <Download size={13} aria-hidden="true" />
                  <span>{t("settingsConfig.appUpdateAction")}</span>
                </button>
              ) : (
                <>
                  <div className="system-update-hint">
                    {t(appUpdate.installMethod === "binary" ? "settingsConfig.downloadAppUpdate" : "settingsConfig.runAppUpdateCommand")}
                  </div>
                  {appUpdate.installMethod === "binary" ? (
                    <a
                      href={appUpdate.updateCommand}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="system-update-link"
                    >
                      {appUpdate.updateCommand}
                    </a>
                  ) : (
                    <div className="system-update-command-row">
                      <code className="system-update-code">
                        {appUpdate.updateCommand || "npm install -g foxnio"}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          void copyText(appUpdate.updateCommand || "npm install -g foxnio")
                            .then(() => toast.success(t("appShell.commandCopied")))
                            .catch(() => toast.error(t("appShell.commandCopyFailed")));
                        }}
                        className="system-action-btn ui-focus-ring"
                      >
                        <Copy size={12} aria-hidden="true" />
                        <span>{t("appShell.copyCommand")}</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {appUpdateMessage && (
            <Alert
              variant={
                appUpdateMessage.toLowerCase().includes("fail") || appUpdateMessage.toLowerCase().includes("error")
                  ? "error"
                  : "info"
              }
              description={appUpdateMessage}
              onDismiss={() => setAppUpdateMessage(null)}
            />
          )}
        </div>
      </SettingsGroup>

      {windowsService?.isWindows && (
        <SettingsGroup
          title={t("settingsConfig.windowsServiceTitle")}
          description={t("settingsConfig.windowsServiceDesc")}
          action={(
            <button
              type="button"
              onClick={() => void fetchWindowsServiceStatus()}
              disabled={loadingWindowsService}
              aria-label={t("settingsConfig.refresh")}
              className="settings-header-btn ui-focus-ring"
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>{t("settingsConfig.refresh")}</span>
            </button>
          )}
        >
          <div className="system-metrics-wrap">
            <div className="system-metrics-grid" data-mobile={isMobile || undefined}>
              <div className="system-metric-tile">
                <div className="system-metric-label">{t("settingsConfig.windowsServiceStatus")}</div>
                <div className={`system-metric-value${windowsService.isRunning ? " is-running" : ""}`}>
                  <span className={`system-metric-dot${windowsService.isRunning ? " is-running" : ""}`} />
                  {windowsService.isRunning
                    ? t("settingsConfig.windowsServiceRunning", { port: windowsService.port })
                    : t("settingsConfig.windowsServiceStopped")}
                </div>
              </div>
              <div className="system-metric-tile">
                <div className="system-metric-label">
                  {t("settingsConfig.windowsServiceDesktopShortcut", { status: "" }).replace(/:\s*$/, "")}
                </div>
                <div className="system-metric-sub">
                  {windowsService.desktopShortcutExists
                    ? t("settingsConfig.windowsServicePresent")
                    : t("settingsConfig.windowsServiceMissing")}
                </div>
              </div>
            </div>
          </div>

          <SettingsRow
            searchId="windows-service-autostart"
            label={t("settingsConfig.windowsServiceAutostart")}
            description={t("settingsConfig.windowsServiceAutostartDesc")}
          >
            <ToggleSwitch
              id="windows-service-autostart-toggle"
              checked={windowsService.autostart}
              disabled={windowsServiceActionPending}
              onChange={(checked) => void performWindowsServiceAction("toggle-autostart", { autostart: checked })}
            />
          </SettingsRow>

          <div className="system-actions-toolbar">
            <button
              type="button"
              onClick={() => void performWindowsServiceAction("install", { startImmediately: false })}
              disabled={windowsServiceActionPending}
              className="system-action-btn ui-focus-ring"
            >
              <Monitor size={13} aria-hidden="true" />
              <span>
                {windowsService.isInstalled
                  ? t("settingsConfig.windowsServiceReinstallBtn")
                  : t("settingsConfig.windowsServiceInstallBtn")}
              </span>
            </button>

            {windowsService.isRunning ? (
              <>
                <button
                  type="button"
                  onClick={() => void performWindowsServiceAction("restart")}
                  disabled={windowsServiceActionPending}
                  className="system-action-btn ui-focus-ring"
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>{t("settingsConfig.windowsServiceRestartBtn")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void performWindowsServiceAction("stop")}
                  disabled={windowsServiceActionPending}
                  className="system-action-btn ui-focus-ring"
                >
                  <Square size={13} aria-hidden="true" />
                  <span>{t("settingsConfig.windowsServiceStopBtn")}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void performWindowsServiceAction("start")}
                disabled={windowsServiceActionPending}
                className="system-action-btn ui-focus-ring"
              >
                <Play size={13} aria-hidden="true" />
                <span>{t("settingsConfig.windowsServiceStartBtn")}</span>
              </button>
            )}

            {windowsService.isInstalled && (
              <button
                type="button"
                onClick={() => void performWindowsServiceAction("uninstall", { cleanConfig: false })}
                disabled={windowsServiceActionPending}
                className="system-action-btn system-action-btn--ghost ui-focus-ring"
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>{t("settingsConfig.windowsServiceUninstallBtn")}</span>
              </button>
            )}
          </div>

          {message && (
            <div className="system-service-alert">
              <Alert
                variant={
                  message.toLowerCase().includes("fail") || message.toLowerCase().includes("error")
                    ? "error"
                    : "info"
                }
                description={message}
                onDismiss={() => setMessage(null)}
              />
            </div>
          )}
        </SettingsGroup>
      )}
    </>
  );
}
