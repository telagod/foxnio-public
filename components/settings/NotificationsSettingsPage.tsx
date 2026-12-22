"use client";

import { useEffect, useState } from "react";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { AlertTriangle, Bell, BellRing } from "lucide-react";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { toast } from "@/components/ui/toast";
import { useNotificationPrefs } from "@/hooks/useNotifications";
import { useI18n } from "@/lib/i18n";
import {
  ensurePushSubscription,
  getNotificationDeviceId,
  getNotificationPrefs,
  getNotificationSupport,
  showSystemNotification,
  updateNotificationPrefs,
  type NotificationSupport,
} from "@/lib/notification-client";
import { NOTIFICATION_TYPES, renderNotification, type NotificationType } from "@/lib/notification-events";
import { isRecord } from "@/lib/type-guards";
import {
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSegmented,
  SettingsStatusStrip,
} from "./SettingsPrimitives";

// Use the same local capabilities and wording in the page and settings search.
export const localNotificationDescriptions: Record<string, string> = {
  "notifications-enable": "notifications.localDesc",
  "notifications-completed": "notifications.localCompleted",
  "notifications-input": "notifications.localApproval",
  "notifications-error": "notifications.localError",
};

const NOTIFICATION_TYPE_LABELS: Record<NotificationType, { label: string; desc: string }> = {
  completed: { label: "notifications.typeCompleted", desc: "notifications.typeCompletedDesc" },
  input: { label: "notifications.typeInput", desc: "notifications.typeInputDesc" },
  error: { label: "notifications.typeError", desc: "notifications.typeErrorDesc" },
  modelSwitch: { label: "notifications.typeModelSwitch", desc: "notifications.typeModelSwitchDesc" },
};

const NOTIFICATION_STATUS_KEYS: Record<Exclude<NotificationSupport, "push" | "no-push">, string> = {
  insecure: "notifications.statusInsecure",
  "ios-install": "notifications.statusIosInstall",
  unsupported: "notifications.statusUnsupported",
  denied: "notifications.statusDenied",
};

/** Per-device notification prefs (lib/notification-client.ts), mirrored to the server. */
export function NotificationsSettingsPage() {
  const { t, locale } = useI18n();
  const prefs = useNotificationPrefs();
  const local = isEmbeddedCore();
  const [support, setSupport] = useState<NotificationSupport | null>(null);
  const [pushActive, setPushActive] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (local) return;
    let alive = true;
    setSupport(getNotificationSupport());
    // Enabled: join (or redo) the app's startup repair, which is single-flight,
    // so the status reflects the subscription after any repair, not before it.
    const pushState: Promise<boolean> = getNotificationPrefs().enabled
      ? ensurePushSubscription()
      : fetch(`/api/notifications/devices?deviceId=${encodeURIComponent(getNotificationDeviceId())}`)
          .then((res) => (res.ok ? res.json() : null))
          .then((data: { subscribed?: boolean } | null) => data?.subscribed === true);
    pushState.then((active) => { if (alive) setPushActive(active); }).catch(() => {});
    return () => { alive = false; };
  }, [local]);

  const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

  const save = (patch: Parameters<typeof updateNotificationPrefs>[0]) => {
    void updateNotificationPrefs(patch).catch((error: unknown) => toast.error(t("notifications.saveFailed"), errorText(error)));
  };

  const setEnabled = async (enabled: boolean) => {
    if (local) return save({ enabled, locale });
    setBusy(true);
    try {
      // First await inside the click: Safari only prompts during the user gesture.
      if (enabled && "Notification" in window && Notification.permission === "default") await Notification.requestPermission();
      await updateNotificationPrefs({ enabled, locale });
      if (enabled) setPushActive(await ensurePushSubscription());
    } catch (error) {
      toast.error(t("notifications.enableFailed", { error: errorText(error) }));
    } finally {
      setSupport(getNotificationSupport());
      setBusy(false);
    }
  };

  // With push, the server sends a real push; otherwise this tab shows one itself.
  const sendTest = async () => {
    const testNotification = renderNotification({ type: "test", sessionId: "", sessionName: "FOXNIO" }, t);
    try {
      if (pushActive) {
        const res = await fetch("/api/notifications/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deviceId: getNotificationDeviceId() }),
        });
        if (!res.ok) {
          const body: unknown = await res.json().catch(() => null);
          // The server drops a subscription the push service reports gone;
          // resubscribe so the next test (and real pushes) can reach this device.
          setPushActive(await ensurePushSubscription().catch(() => false));
          throw new Error(isRecord(body) && typeof body.error === "string" ? body.error : `HTTP ${res.status}`);
        }
      } else if (!(await showSystemNotification(testNotification))) {
        // No system notifications here (plain HTTP, permission missing): in-app toasts are what this browser gets.
        toast.info(testNotification.title, testNotification.body);
        return;
      }
      toast.success(t("notifications.testSent"));
    } catch (error) {
      toast.error(t("notifications.testFailed"), errorText(error));
    }
  };

  let status: string | null = null;
  if (support && support !== "push" && support !== "no-push") status = t(NOTIFICATION_STATUS_KEYS[support]);
  else if (support && prefs.enabled) {
    if (Notification.permission !== "granted") status = t("notifications.statusPermission");
    else status = t(pushActive ? "notifications.statusPush" : "notifications.statusInPage");
  }

  const isHealthyChannel = support === "push" || support === "no-push";

  return (
    <>
      <SettingsPageHeader
        title={t("notifications.title")}
        subtitle={t(local ? "notifications.localSubtitle" : "notifications.subtitle")}
        action={!local && (
          <button
            type="button"
            onClick={() => void sendTest()}
            disabled={!prefs.enabled}
            aria-label={t("notifications.test")}
            title={t("notifications.test")}
            className="settings-header-btn ui-focus-ring"
          >
            <BellRing size={13} strokeWidth={1.85} aria-hidden="true" />
            <span>{t("settingsConfig.notificationsTestShort")}</span>
          </button>
        )}
      />

      <SettingsGroup>
        <SettingsRow
          searchId="notifications-enable"
          scope="UI"
          label={t("notifications.enable")}
          description={t(local ? "notifications.localDesc" : "notifications.enableDesc")}
        >
          <ToggleSwitch checked={prefs.enabled} disabled={busy} onChange={(next) => void setEnabled(next)} />
        </SettingsRow>
        {status && (
          <SettingsStatusStrip
            tone={isHealthyChannel ? "info" : "warning"}
            icon={isHealthyChannel ? <Bell size={14} strokeWidth={1.85} /> : <AlertTriangle size={14} strokeWidth={1.85} />}
          >
            {status}
          </SettingsStatusStrip>
        )}
      </SettingsGroup>

      <SettingsGroup title={t("settingsConfig.notificationsEventsGroup")} disabled={!prefs.enabled}>
        {NOTIFICATION_TYPES.filter((type) => !local || `notifications-${type}` in localNotificationDescriptions).map((type) => (
          <SettingsRow
            key={type}
            searchId={`notifications-${type}`}
            scope="UI"
            disabled={!prefs.enabled}
            label={t(NOTIFICATION_TYPE_LABELS[type].label)}
            description={t(local ? localNotificationDescriptions[`notifications-${type}`] : NOTIFICATION_TYPE_LABELS[type].desc)}
          >
            <ToggleSwitch
              checked={prefs.types[type]}
              disabled={!prefs.enabled}
              onChange={(next) => save({ types: { ...prefs.types, [type]: next } })}
            />
          </SettingsRow>
        ))}
      </SettingsGroup>

      {!local && <SettingsGroup title={t("settingsConfig.notificationsDeliveryGroup")} disabled={!prefs.enabled}>
        <SettingsRow
          searchId="notifications-when-active"
          layout="stack"
          scope="UI"
          disabled={!prefs.enabled}
          label={t("notifications.whenActive")}
          description={t("notifications.whenActiveDesc")}
        >
          <SettingsSegmented<"toast" | "system">
            size="sm"
            value={prefs.whenActive}
            disabled={!prefs.enabled}
            onChange={(nextValue) => save({ whenActive: nextValue })}
            options={[
              { value: "toast", label: t("notifications.whenActiveToast") },
              { value: "system", label: t("notifications.whenActiveSystem") },
            ]}
          />
        </SettingsRow>
      </SettingsGroup>}
    </>
  );
}
