"use client";

import { useEffect, useState } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import { ThemedSelect } from "@/components/ui/primitives";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { toast } from "@/components/ui/toast";
import { useFontSize, type FontSizePreference } from "@/hooks/useFontSize";
import { useRecentRunsLimit, type RecentRunsLimitPreset } from "@/hooks/useRecentRunsLimit";
import { useSpeechSynthesis } from "@/hooks/useSpeechSynthesis";
import { COLOR_SCHEMES, useTheme } from "@/hooks/useTheme";
import { useTouchTargets, type TouchTargetsPreference } from "@/hooks/useTouchTargets";
import { useUiScale, type UiScalePreference } from "@/hooks/useUiScale";
import {
  getSubmitDuringRunBehavior,
  getWordCompletionMode,
  setSubmitDuringRunBehavior,
  setWordCompletionMode,
  type SubmitDuringRunBehavior,
  type WordCompletionMode,
} from "@/lib/composer-prefs";
import { setConnectionDiagnosticsEnabled, useConnectionDiagnosticsEnabled } from "@/lib/connection-diagnostics-prefs";
import { BROWSER_TRANSPORTS, type BrowserTransport } from "@/lib/event-stream-protocol";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { LOCALES, useI18n } from "@/lib/i18n";
import {
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  nativeSelectStyle,
} from "./SettingsPrimitives";

const BROWSER_TRANSPORT_LABELS: Record<BrowserTransport, string> = {
  sse: "settingsConfig.browserTransportSse",
  ws: "settingsConfig.browserTransportWs",
};

/** Server-side omp-web setting (lib/web-settings.ts): every open browser follows a save within a few seconds. */
function BrowserTransportSetting() {
  const { t } = useI18n();
  const [transport, setTransport] = useState<BrowserTransport | null>(null);
  // Blocks a second change until the save lands: two PUTs in flight could finish out of order and leave the older one saved.
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch("/api/web-settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { browserTransport?: BrowserTransport } | null) => {
        if (alive) setTransport(data?.browserTransport ?? "ws");
      })
      .catch(() => { if (alive) setTransport("ws"); });
    return () => { alive = false; };
  }, []);
  const change = async (next: BrowserTransport) => {
    if (!transport) return;
    const previous = transport;
    setTransport(next);
    setSaving(true);
    try {
      const res = await fetch("/api/web-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ browserTransport: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      setTransport(previous);
      toast.error(t("settingsConfig.browserTransportSaveFailed"), error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsRow
      searchId="browser-transport"
      label={t("settingsConfig.browserTransport")}
      description={t("settingsConfig.browserTransportDesc")}
      scope="UI"
    >
      <ThemedSelect
        style={nativeSelectStyle}
        value={transport ?? "ws"}
        disabled={transport === null || saving}
        onChange={(nextValue) => {
          const next = BROWSER_TRANSPORTS.find((mode) => mode === nextValue);
          if (next) void change(next);
        }}
        options={BROWSER_TRANSPORTS.map((mode) => ({ value: mode, label: t(BROWSER_TRANSPORT_LABELS[mode]) }))}
      />
    </SettingsRow>
  );
}

export function GeneralSettingsPage({
  toolCallsDefaultCollapsed,
  onToolCallsDefaultCollapsedChange,
  hideToolActivity,
  onHideToolActivityChange,
  neverFoldActivity,
  onNeverFoldActivityChange,
  showToolCallsUnfolded,
  onShowToolCallsUnfoldedChange,
  expandThinkingByDefault,
  onExpandThinkingByDefaultChange,
  scopeNativeSelectAll,
  onScopeNativeSelectAllChange,
  openUrlAutomatically,
  onOpenUrlAutomaticallyChange,
  highlightId,
}: {
  toolCallsDefaultCollapsed: boolean;
  onToolCallsDefaultCollapsedChange: (collapsed: boolean) => void;
  hideToolActivity: boolean;
  onHideToolActivityChange: (hide: boolean) => void;
  neverFoldActivity: boolean;
  onNeverFoldActivityChange: (never: boolean) => void;
  showToolCallsUnfolded: boolean;
  onShowToolCallsUnfoldedChange: (show: boolean) => void;
  expandThinkingByDefault: boolean;
  onExpandThinkingByDefaultChange: (expand: boolean) => void;
  scopeNativeSelectAll: boolean;
  onScopeNativeSelectAllChange: (enabled: boolean) => void;
  openUrlAutomatically: boolean;
  onOpenUrlAutomaticallyChange: (enabled: boolean) => void;
  highlightId: string | null;
}) {
  const { t, locale, setLocale } = useI18n();
  const { fontSize, setFontSize } = useFontSize();
  const { uiScale, setUiScale } = useUiScale();
  const { mode, scheme, isDark, setMode, setScheme } = useTheme();

  const { touchTargets, setTouchTargets } = useTouchTargets();
  const {
    preset: recentRunsPreset,
    customValue: recentRunsCustomValue,
    setPreset: setRecentRunsPreset,
    setCustomValue: setRecentRunsCustomValue,
  } = useRecentRunsLimit();
  const {
    isSupported: ttsSupported,
    autoPlayEnabled: ttsAutoPlay,
    setAutoPlay: setTtsAutoPlay,
    voices: ttsVoices,
    selectedVoiceURI: ttsVoiceURI,
    setSelectedVoiceURI: setTtsVoiceURI,
  } = useSpeechSynthesis();
  const [submitBehavior, setSubmitBehavior] = useState<SubmitDuringRunBehavior>(() => getSubmitDuringRunBehavior());
  const [wordCompletion, setWordCompletion] = useState<WordCompletionMode>(() => getWordCompletionMode());
  const connectionDiagnostics = useConnectionDiagnosticsEnabled();
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    try {
      const value = window.localStorage.getItem("omp-sound-enabled");
      return value === null ? true : value === "true";
    } catch {
      return true;
    }
  });

  return (
    <>
      <SettingsPageHeader
        title={t("settingsConfig.interfaceBehavior")}
        subtitle={t("settingsConfig.interfaceBehaviorDesc")}
      />

      <div
        className={`settings-appearance-group${highlightId === "appearance" ? " is-highlighted" : ""}`}
        data-search-id="appearance"
      >
        <div className="settings-appearance-title">{t("settingsConfig.appearance")}</div>
        <div className="settings-appearance-cubes" role="group" aria-label={t("settingsConfig.appearance")}>
          <button
            type="button"
            className={`settings-theme-cube ui-focus-ring${mode === "light" ? " selected" : ""}`}
            aria-pressed={mode === "light"}
            onClick={(e) => setMode("light", { x: e.clientX, y: e.clientY })}
          >
            <Sun size={18} strokeWidth={1.85} aria-hidden="true" />
            <span>{t("settingsConfig.appearanceLight")}</span>
          </button>
          <button
            type="button"
            className={`settings-theme-cube ui-focus-ring${mode === "dark" ? " selected" : ""}`}
            aria-pressed={mode === "dark"}
            onClick={(e) => setMode("dark", { x: e.clientX, y: e.clientY })}
          >
            <Moon size={18} strokeWidth={1.85} aria-hidden="true" />
            <span>{t("settingsConfig.appearanceDark")}</span>
          </button>
          <button
            type="button"
            className={`settings-theme-cube ui-focus-ring${mode === "system" ? " selected" : ""}`}
            aria-pressed={mode === "system"}
            onClick={(e) => setMode("system", { x: e.clientX, y: e.clientY })}
          >
            <Monitor size={18} strokeWidth={1.85} aria-hidden="true" />
            <span>{t("settingsConfig.appearanceSystem")}</span>
          </button>
        </div>
        <div className="settings-palette-caption">{t("settingsConfig.themePalette")}</div>
        <div className="settings-scheme-grid" role="group" aria-label={t("settingsConfig.themePalette")}>
          {COLOR_SCHEMES.map((item) => {
            const selected = scheme === item.id;
            const preview = isDark ? item.dark : item.light;
            const label = t(item.nameKey) || item.fallbackName;
            const desc = t(item.descKey) || item.fallbackDesc;
            return (
              <button
                key={item.id}
                type="button"
                className={`settings-scheme-card ui-focus-ring${selected ? " selected" : ""}`}
                aria-pressed={selected}
                onClick={(e) => setScheme(item.id, { x: e.clientX, y: e.clientY })}
              >
                <div
                  aria-hidden="true"
                  className="settings-scheme-preview"
                  style={{
                    backgroundColor: preview.bg,
                    borderColor: preview.border,
                  }}
                >
                  <div
                    className="settings-scheme-preview-sidebar"
                    style={{
                      backgroundColor: preview.panel,
                      borderRightColor: preview.border,
                    }}
                  >
                    <span className="settings-scheme-preview-dot" style={{ backgroundColor: preview.accent }} />
                    <span className="settings-scheme-preview-line" style={{ width: "85%", backgroundColor: preview.text }} />
                    <span className="settings-scheme-preview-line" style={{ width: "65%", backgroundColor: preview.text }} />
                  </div>
                  <div className="settings-scheme-preview-main">
                    <div className="settings-scheme-preview-bubbles">
                      <span
                        className="settings-scheme-preview-bubble-user"
                        style={{ backgroundColor: preview.userBg, border: `1px solid ${preview.border}` }}
                      />
                      <span
                        className="settings-scheme-preview-bubble-bot"
                        style={{ backgroundColor: preview.text }}
                      />
                    </div>
                    <div
                      className="settings-scheme-preview-composer"
                      style={{ backgroundColor: preview.composer, borderColor: preview.border }}
                    >
                      <span className="settings-scheme-preview-send" style={{ backgroundColor: preview.accent }} />
                    </div>
                  </div>
                </div>
                <div className="settings-scheme-meta">
                  <div className="settings-scheme-header">
                    <span className="settings-scheme-name">{label}</span>
                    {selected ? (
                      <span className="settings-scheme-check" aria-hidden="true">
                        <Check size={13} strokeWidth={2.3} />
                      </span>
                    ) : (
                      <span className="settings-scheme-swatches" aria-hidden="true">
                        <span className="settings-scheme-swatch" style={{ backgroundColor: item.light.bg }} />
                        <span className="settings-scheme-swatch" style={{ backgroundColor: item.dark.bg }} />
                        <span className="settings-scheme-swatch" style={{ backgroundColor: preview.accent }} />
                      </span>
                    )}
                  </div>
                  <div className="settings-scheme-desc">{desc}</div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <SettingsGroup title={t("settingsConfig.groupLanguageDisplay")}>
        <SettingsRow searchId="language" label={t("settingsConfig.language")} description={t("settingsConfig.languageDesc")} scope="UI">
          <ThemedSelect
            style={nativeSelectStyle}
            value={locale}
            onChange={(nextValue) => setLocale(nextValue as typeof locale)}
            options={LOCALES}
          />
        </SettingsRow>
        <SettingsRow searchId="ui-scale" label={t("settingsConfig.uiScale")} description={t("settingsConfig.uiScaleDesc")} scope="UI">
          <ThemedSelect
            style={nativeSelectStyle}
            value={uiScale}
            onChange={(nextValue) => setUiScale(nextValue as UiScalePreference)}
            options={[
              { value: "compact", label: t("settingsConfig.uiScaleCompact") },
              { value: "standard", label: t("settingsConfig.uiScaleStandard") },
              { value: "comfortable", label: t("settingsConfig.uiScaleComfortable") },
              { value: "large", label: t("settingsConfig.uiScaleLarge") },
            ]}
          />
        </SettingsRow>
        <SettingsRow searchId="chat-font-size" label={t("settingsConfig.chatFontSize")} description={t("settingsConfig.chatFontSizeDesc")} scope="UI">
          <ThemedSelect
            style={nativeSelectStyle}
            value={fontSize}
            onChange={(nextValue) => setFontSize(nextValue as FontSizePreference)}
            options={[
              { value: "sm", label: t("settingsConfig.fontSizeSmall") },
              { value: "md", label: t("settingsConfig.fontSizeMedium") },
              { value: "lg", label: t("settingsConfig.fontSizeLarge") },
              { value: "xl", label: t("settingsConfig.fontSizeXLarge") },
            ]}
          />
        </SettingsRow>
        <SettingsRow searchId="touch-targets" label={t("settingsConfig.touchTargets")} description={t("settingsConfig.touchTargetsDesc")} scope="UI">
          <ThemedSelect
            style={nativeSelectStyle}
            value={touchTargets}
            onChange={(nextValue) => setTouchTargets(nextValue as TouchTargetsPreference)}
            options={[
              { value: "auto", label: t("settingsConfig.touchTargetsAuto") },
              { value: "compact", label: t("settingsConfig.touchTargetsCompact") },
              { value: "accessible", label: t("settingsConfig.touchTargetsAccessible") },
            ]}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t("settingsConfig.groupChatBehavior")}>
        <SettingsRow searchId="keep-tool-calls-collapsed" label={t("settingsConfig.keepToolCallsCollapsed")} description={t("settingsConfig.keepToolCallsCollapsedDesc")} scope="UI">
          <ToggleSwitch checked={toolCallsDefaultCollapsed} onChange={onToolCallsDefaultCollapsedChange} />
        </SettingsRow>
        <SettingsRow searchId="expand-thinking-by-default" label={t("settingsConfig.expandThinkingByDefault")} description={t("settingsConfig.expandThinkingByDefaultDesc")} scope="UI">
          <ToggleSwitch checked={expandThinkingByDefault} onChange={onExpandThinkingByDefaultChange} />
        </SettingsRow>
        <SettingsRow searchId="hide-tool-activity" label={t("settingsConfig.hideToolActivity")} description={t("settingsConfig.hideToolActivityDesc")} scope="UI">
          <ToggleSwitch checked={hideToolActivity} onChange={onHideToolActivityChange} />
        </SettingsRow>
        <SettingsRow searchId="show-tool-calls-unfolded" label={t("settingsConfig.showToolCallsUnfolded")} description={t("settingsConfig.showToolCallsUnfoldedDesc")} scope="UI">
          <ToggleSwitch checked={showToolCallsUnfolded} onChange={onShowToolCallsUnfoldedChange} />
        </SettingsRow>
        <SettingsRow searchId="never-fold-activity" label={t("settingsConfig.neverFoldActivity")} description={t("settingsConfig.neverFoldActivityDesc")} scope="UI">
          <ToggleSwitch checked={neverFoldActivity} onChange={onNeverFoldActivityChange} />
        </SettingsRow>
        <SettingsRow searchId="recent-runs-limit" label={t("settingsConfig.recentRunsLimit")} description={t("settingsConfig.recentRunsLimitDesc")} scope="UI">
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <ThemedSelect
              style={nativeSelectStyle}
              value={recentRunsPreset}
              onChange={(nextValue) => setRecentRunsPreset(nextValue as RecentRunsLimitPreset)}
              options={[
                { value: "10", label: t("settingsConfig.recentRunsOption10") },
                { value: "15", label: t("settingsConfig.recentRunsOption15") },
                { value: "20", label: t("settingsConfig.recentRunsOption20") },
                { value: "custom", label: t("settingsConfig.recentRunsOptionCustom") },
              ]}
            />
            {recentRunsPreset === "custom" && (
              <input
                type="number"
                min={1}
                max={100}
                value={recentRunsCustomValue}
                onChange={(e) => setRecentRunsCustomValue(Number(e.target.value))}
                style={{
                  width: 80,
                  height: "var(--control-height)",
                  padding: "0 10px",
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-control)",
                  background: "var(--bg)",
                  color: "var(--text)",
                  fontSize: "var(--text-sm)",
                }}
                placeholder={t("settingsConfig.recentRunsCustomPlaceholder")}
              />
            )}
          </div>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t("settingsConfig.groupInputVoice")}>
        <SettingsRow searchId="message-during-active-run" label={t("settingsConfig.messageDuringActiveRun")} description={t("settingsConfig.messageDuringActiveRunDesc")} scope="UI">
          <ThemedSelect
            style={nativeSelectStyle}
            value={submitBehavior}
            onChange={(nextValue) => {
              const next = nextValue as SubmitDuringRunBehavior;
              setSubmitDuringRunBehavior(next);
              setSubmitBehavior(next);
            }}
            options={[
              { value: "steer", label: t("settingsConfig.steerCurrentRun") },
              { value: "queue", label: t("settingsConfig.queueFollowUp") },
            ]}
          />
        </SettingsRow>
        {!isEmbeddedCore() && <SettingsRow searchId="word-completion" label={t("settingsConfig.wordCompletion")} description={t("settingsConfig.wordCompletionDesc")} scope="UI">
          <ThemedSelect
            style={nativeSelectStyle}
            value={wordCompletion}
            onChange={(nextValue) => {
              const next = nextValue as WordCompletionMode;
              setWordCompletionMode(next);
              setWordCompletion(next);
            }}
            options={[
              { value: "auto", label: t("settingsConfig.wordCompletionAuto") },
              { value: "on", label: t("settingsConfig.wordCompletionOn") },
              { value: "off", label: t("settingsConfig.wordCompletionOff") },
            ]}
          />
        </SettingsRow>}
        <SettingsRow searchId="completion-sound" label={t("settingsConfig.completionSound")} description={t("settingsConfig.completionSoundDesc")} scope="UI">
          <ToggleSwitch
            checked={soundEnabled}
            onChange={(next) => {
              setSoundEnabled(next);
              try { localStorage.setItem("omp-sound-enabled", String(next)); } catch { /* storage fallback */ }
              window.dispatchEvent(new CustomEvent("omp-sound-pref-change", { detail: next }));
            }}
          />
        </SettingsRow>
        <SettingsRow
          searchId="tts-autoplay"
          label={t("settingsConfig.ttsAutoplay") || "Auto-read assistant responses"}
          description={ttsSupported ? (t("settingsConfig.ttsAutoplayDesc") || "Automatically read aloud new assistant replies when completed.") : `${t("settingsConfig.ttsAutoplayDesc") || "Automatically read aloud new assistant replies when completed."} (${t("settingsConfig.ttsNotSupported") || "Not supported in this browser"})`}
          scope="UI"
        >
          <ToggleSwitch
            checked={ttsSupported ? ttsAutoPlay : false}
            disabled={!ttsSupported}
            onChange={setTtsAutoPlay}
          />
        </SettingsRow>
        <SettingsRow
          searchId="tts-voice"
          label={t("settingsConfig.ttsVoice") || "Speech Voice"}
          description={ttsSupported ? (t("settingsConfig.ttsVoiceDesc") || "Select the browser voice for text-to-speech reading.") : `${t("settingsConfig.ttsVoiceDesc") || "Select the browser voice for text-to-speech reading."} (${t("settingsConfig.ttsNotSupported") || "Not supported in this browser"})`}
          scope="UI"
        >
          <ThemedSelect
            style={nativeSelectStyle}
            value={ttsVoiceURI || ""}
            disabled={!ttsSupported || ttsVoices.length === 0}
            onChange={(nextValue) => setTtsVoiceURI(nextValue || null)}
            options={[
              { value: "", label: t("settingsConfig.defaultVoice") || "Default system voice" },
              ...ttsVoices.map((v) => ({ value: v.voiceURI, label: <> {v.name} ({v.lang}) </> })),
            ]}
          />
        </SettingsRow>
        <SettingsRow searchId="open-url-automatically" label={t("settingsConfig.openUrlAutomatically")} description={t("settingsConfig.openUrlAutomaticallyDesc")} scope="UI">
          <ToggleSwitch checked={openUrlAutomatically} onChange={onOpenUrlAutomaticallyChange} />
        </SettingsRow>
        <SettingsRow searchId="scope-native-select-all" label={t("settingsConfig.scopeNativeSelectAll")} description={t("settingsConfig.scopeNativeSelectAllDesc")} scope="UI">
          <ToggleSwitch checked={scopeNativeSelectAll} onChange={onScopeNativeSelectAllChange} />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t("settingsConfig.groupConnection")}>
        <BrowserTransportSetting />
        <SettingsRow searchId="connection-diagnostics" label={t("settingsConfig.connectionDiagnostics")} description={t("settingsConfig.connectionDiagnosticsDesc")} scope="UI">
          <ToggleSwitch checked={connectionDiagnostics} onChange={setConnectionDiagnosticsEnabled} />
        </SettingsRow>
      </SettingsGroup>
    </>
  );
}
