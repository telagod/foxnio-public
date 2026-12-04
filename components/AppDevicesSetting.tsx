"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeftRight, Copy, Link2, RefreshCw, Trash2 } from "lucide-react";
import { Alert } from "@/components/ui/field";
import { toast } from "@/components/ui/toast";
import { copyText } from "@/lib/clipboard";
import { useI18n } from "@/lib/i18n";
import { SettingsGroup } from "./settings/SettingsPrimitives";

interface FoxnioAppBridge {
  platform: string;
  isDesktop: boolean;
  appVersion: string;
  activeServer: {
    id: string;
    name: string;
    url: string;
    isLocal: boolean;
    isEmbedded?: boolean;
  } | null;
  openServerManager: () => void;
}

interface PairedAppDevice {
  id: string;
  name: string;
  platform: string;
  createdAt: string;
  lastSeenAt: string | null;
}

interface PairingOffer {
  code: string;
  serverUrl: string;
  expiresAt: string;
  pairingUri: string;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

function formatCountdown(secondsLeft: number): string {
  const safe = Math.max(0, Math.floor(secondsLeft));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function platformLabel(platform: string): string {
  switch (platform) {
    case "ios":
      return "iOS";
    case "android":
      return "Android";
    case "macos":
      return "macOS";
    case "windows":
      return "Windows";
    case "linux":
      return "Linux";
    default:
      return "App";
  }
}

export function AppDevicesSetting() {
  const { t } = useI18n();
  const [devices, setDevices] = useState<PairedAppDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unsupportedReason, setUnsupportedReason] = useState<string | null>(null);
  const [appBridge, setAppBridge] = useState<FoxnioAppBridge | null>(null);
  const [creatingPair, setCreatingPair] = useState(false);
  const [offer, setOffer] = useState<PairingOffer | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  useEffect(() => {
    const readBridge = () => {
      const bridge = (window as { __FOXNIO_APP__?: FoxnioAppBridge }).__FOXNIO_APP__ ?? null;
      setAppBridge(bridge ? { ...bridge } : null);
    };
    readBridge();
    window.addEventListener("foxnio:runtime", readBridge);
    return () => window.removeEventListener("foxnio:runtime", readBridge);
  }, []);

  const loadDevices = useCallback(async () => {
    setLoading(true);
    setError(null);
    setUnsupportedReason(null);
    try {
      const response = await fetch("/api/app-auth/devices");
      if (response.status === 404 || response.status === 501) {
        setDevices([]);
        setUnsupportedReason("unsupported");
        setError(null);
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { devices?: PairedAppDevice[]; unsupportedReason?: string };
      setDevices(Array.isArray(data.devices) ? data.devices : []);
      if (typeof data.unsupportedReason === "string" && data.unsupportedReason) {
        setUnsupportedReason(data.unsupportedReason);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsConfig.appDevicesLoadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  useEffect(() => {
    if (!offer) {
      setSecondsLeft(0);
      return;
    }
    const update = () => {
      const remaining = Math.max(0, Math.ceil((Date.parse(offer.expiresAt) - Date.now()) / 1000));
      setSecondsLeft(remaining);
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [offer]);

  const createPairing = async () => {
    setCreatingPair(true);
    setError(null);
    try {
      const response = await fetch("/api/app-auth/pair", { method: "POST" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as PairingOffer;
      setOffer(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t("settingsConfig.appDevicesPairFailed");
      toast.error(t("settingsConfig.appDevicesPairFailed"), msg);
      setError(msg);
    } finally {
      setCreatingPair(false);
    }
  };

  const revokeDevice = async (id: string) => {
    setRevokingId(id);
    try {
      const response = await fetch(`/api/app-auth/devices?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setDevices((prev) => prev.filter((item) => item.id !== id));
      toast.success(t("settingsConfig.appDevicesRevoked"));
    } catch (err) {
      toast.error(t("settingsConfig.appDevicesRevokeFailed"), err instanceof Error ? err.message : String(err));
    } finally {
      setRevokingId(null);
    }
  };

  const copyValue = (value: string) => {
    void copyText(value)
      .then(() => toast.success(t("settingsConfig.appDevicesCopied")))
      .catch(() => toast.error(t("appShell.commandCopyFailed")));
  };

  const activeServer = appBridge?.activeServer ?? null;
  const isLocalBuiltIn = Boolean(activeServer?.isLocal && !activeServer.isEmbedded);
  const isEmbedded = Boolean(activeServer?.isEmbedded);
  const isRemote = Boolean(activeServer && !activeServer.isLocal && !activeServer.isEmbedded);

  const switchButtonLabel = isLocalBuiltIn
    ? t("settingsConfig.appConnectionSwitchRemote")
    : isRemote
      ? t("settingsConfig.appConnectionSwitchBack")
      : t("settingsConfig.appConnectionSwitch");

  return (
    <>
      {appBridge && (
        <SettingsGroup
          title={t("settingsConfig.appConnectionTitle")}
          description={t("settingsConfig.appConnectionDesc")}
          searchId="app-connection"
        >
          <div className="app-conn-row">
            <div className="app-conn-info">
              {isLocalBuiltIn ? (
                <>
                  <div className="app-conn-title-row">
                    <span className="app-conn-dot is-local" aria-hidden="true" />
                    <span className="app-conn-name">{t("settingsConfig.appConnectionLocalTitle")}</span>
                    <span className="app-conn-badge is-local">{t("settingsConfig.appConnectionLocalBadge")}</span>
                  </div>
                  <p className="app-conn-desc">{t("settingsConfig.appConnectionLocalDesc")}</p>
                </>
              ) : isEmbedded ? (
                <>
                  <div className="app-conn-title-row">
                    <span className="app-conn-dot is-local" aria-hidden="true" />
                    <span className="app-conn-name">{t("settingsConfig.appConnectionEmbeddedTitle")}</span>
                    <span className="app-conn-badge is-local">{t("settingsConfig.appConnectionLocalBadge")}</span>
                  </div>
                  <p className="app-conn-desc">{t("settingsConfig.appConnectionEmbeddedDesc")}</p>
                </>
              ) : isRemote && activeServer ? (
                <>
                  <div className="app-conn-title-row">
                    <span className="app-conn-dot is-remote" aria-hidden="true" />
                    <span className="app-conn-name">{activeServer.name}</span>
                    <span className="app-conn-badge is-remote">{t("settingsConfig.appConnectionRemoteBadge")}</span>
                  </div>
                  <code className="app-conn-url">{activeServer.url}</code>
                </>
              ) : (
                <div className="app-conn-title-row">
                  <span className="app-conn-dot" aria-hidden="true" />
                  <span className="app-conn-name">{t("settingsConfig.appConnectionTitle")}</span>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => appBridge.openServerManager()}
              className="system-action-btn ui-focus-ring"
            >
              <ArrowLeftRight size={13} aria-hidden="true" />
              <span>{switchButtonLabel}</span>
            </button>
          </div>
        </SettingsGroup>
      )}

      {!unsupportedReason && (
        <SettingsGroup
          title={t("settingsConfig.appDevicesTitle")}
          description={t("settingsConfig.appDevicesDesc")}
          searchId="app-devices"
          action={(
            <div className="app-pair-actions">
              <button
                type="button"
                onClick={() => void loadDevices()}
                disabled={loading}
                aria-label={t("settingsConfig.refresh")}
                className="settings-header-btn ui-focus-ring"
              >
                <RefreshCw size={13} aria-hidden="true" />
                <span>{t("settingsConfig.refresh")}</span>
              </button>
              <button
                type="button"
                onClick={() => void createPairing()}
                disabled={creatingPair}
                className="system-action-btn system-action-btn--primary ui-focus-ring"
              >
                <Link2 size={13} aria-hidden="true" />
                <span>{offer ? t("settingsConfig.appDevicesNewCode") : t("settingsConfig.appDevicesPairButton")}</span>
              </button>
            </div>
          )}
        >
          {offer && (
            <div className="app-pair-offer">
              <div className="app-pair-offer-head">
                <span className="app-pair-offer-label">{t("settingsConfig.appDevicesCodeLabel")}</span>
                <span className={`app-pair-countdown${secondsLeft > 0 ? "" : " is-expired"}`}>
                  {secondsLeft > 0
                    ? t("settingsConfig.appDevicesExpiresIn", { time: formatCountdown(secondsLeft) })
                    : t("settingsConfig.appDevicesCodeExpired")}
                </span>
              </div>

              <div className="app-pair-offer-row">
                <code className="app-pair-code">{offer.code}</code>
                <button
                  type="button"
                  onClick={() => copyValue(offer.code)}
                  className="system-action-btn ui-focus-ring"
                >
                  <Copy size={12} aria-hidden="true" />
                  <span>{t("settingsConfig.appDevicesCopyCode")}</span>
                </button>
              </div>

              <div className="app-pair-offer-row app-pair-offer-link-row">
                <div className="app-pair-link-wrap">
                  <div className="app-pair-link-label">{t("settingsConfig.appDevicesLinkLabel")}</div>
                  <code className="app-pair-link">{offer.pairingUri}</code>
                </div>
                <button
                  type="button"
                  onClick={() => copyValue(offer.pairingUri)}
                  className="system-action-btn ui-focus-ring"
                >
                  <Copy size={12} aria-hidden="true" />
                  <span>{t("settingsConfig.appDevicesCopyLink")}</span>
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="app-pair-alert">
              <Alert variant="error" description={error} onDismiss={() => setError(null)} />
            </div>
          )}

          {!loading && devices.length === 0 ? (
            <div className="app-pair-empty">{t("settingsConfig.appDevicesEmpty")}</div>
          ) : devices.length > 0 ? (
            <div className="app-pair-list">
              {devices.map((device) => (
                <div key={device.id} className="app-pair-row">
                  <div className="app-pair-device-info">
                    <div className="app-pair-device-head">
                      <span className="app-pair-device-name">{device.name}</span>
                      <span className="app-pair-platform">{platformLabel(device.platform)}</span>
                    </div>
                    <div className="app-pair-device-meta">
                      <span>{t("settingsConfig.appDevicesCreatedAt", { time: formatDateTime(device.createdAt) })}</span>
                      <span>
                        {device.lastSeenAt
                          ? t("settingsConfig.appDevicesLastSeen", { time: formatDateTime(device.lastSeenAt) })
                          : t("settingsConfig.appDevicesNeverActive")}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void revokeDevice(device.id)}
                    disabled={revokingId === device.id}
                    className="system-action-btn system-action-btn--ghost app-pair-revoke ui-focus-ring"
                  >
                    <Trash2 size={12} aria-hidden="true" />
                    <span>{t("settingsConfig.appDevicesRevoke")}</span>
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </SettingsGroup>
      )}
    </>
  );
}
