"use client";

import { useState, useEffect, useCallback, useContext, useMemo, useRef } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useI18n } from "@/lib/i18n";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { SecretInput } from "@/components/ui/field";
import { isSafeExternalUrl } from "@/lib/safe-url";
import { omitUntouchedModelDrafts } from "@/lib/models-config-drafts";
import { formatApiError } from "@/lib/i18n/api-error";
import { extractActiveRoleModelKeys } from "@/lib/model-roles-helpers";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/primitives";
import { Plus, Cpu, Check as CheckIcon, ChevronDown, ChevronRight, Layers, SlidersHorizontal, KeyRound } from "lucide-react";
import { toast } from "@/components/ui/toast";
import { SettingsTabs, type SettingsTab } from "./SettingsTabs";
import { ProviderAccounts } from "./ProviderAccounts";
import { ProviderUsageBar } from "./ProviderUsageBar";
import { CustomProvidersSection, type CustomProvidersPersistResult } from "./settings/CustomProvidersSection";
import { ComposerModelPickerPanel } from "./settings/ComposerModelPickerPanel";
import { ModelRolesPanel } from "./settings/ModelRolesPanel";
import { ModelDefaultsPage } from "./settings/ModelDefaultsPage";
import { SettingsGroup, SettingsHighlightContext, type NativeSettings } from "./settings/SettingsPrimitives";
import {
  COMPOSER_MODELS_CHANGE_EVENT,
  COMPOSER_MODELS_STORAGE_KEY,
  loadVisibleModelKeysFromServer,
  readVisibleModelKeys,
  saveVisibleModelKeys,
} from "./ChatInput-model-options";
import {
  type ModelsFileData,
  type OAuthLoginState,
  type OAuthProvider,
  type ApiKeyProvider,
  type ConnectedProvider,
  type RuntimeModelEntry,
} from "./ModelsConfig-types";
import {
  AddProviderPicker,
  CodeText,
  ModelsConfigSurface,
  NativeRegistryDetail,
  ProviderIcon,
  SectionTitle,
} from "./ModelsConfig-panels";
export { providerInitials } from "./ModelsConfig-types";

export type ModelsSection = "providers" | "roles" | "defaults";

// ── OAuth detail ──────────────────────────────────────────────────────────────

function OAuthDetail({ provider, onRefresh }: { provider: OAuthProvider; onRefresh: () => void }) {
  const { t, tn } = useI18n();
  const [loginState, setLoginState] = useState<OAuthLoginState>({ phase: "idle" });
  const [inputValue, setInputValue] = useState("");
  // Bumped on login so the account list remounts and shows the new account.
  const [accountsVersion, setAccountsVersion] = useState(0);
  const eventSourceRef = useRef<EventSource | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (loginState.phase === "auth" || loginState.phase === "prompt") {
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [loginState.phase]);

  // Reset state when provider changes
  useEffect(() => {
    setLoginState({ phase: "idle" });
    setInputValue("");
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
  }, [provider.id]);

  useEffect(() => {
    return () => { eventSourceRef.current?.close(); };
  }, []);

  const handleLogin = useCallback(() => {
    eventSourceRef.current?.close();
    setLoginState({ phase: "connecting" });
    setInputValue("");

    const es = new EventSource(`/api/auth/login/${encodeURIComponent(provider.id)}`);
    eventSourceRef.current = es;

    es.onmessage = (e) => {
      let data: {
        type: string; url?: string; instructions?: string | null;
        token?: string; message?: string; placeholder?: string | null;
        userCode?: string; verificationUri?: string; intervalSeconds?: number | null; expiresInSeconds?: number | null;
        options?: { id: string; label: string }[];
      };
      try {
        data = JSON.parse(e.data) as typeof data;
      } catch {
        // Malformed frame: ignore rather than killing the handler.
        return;
      }
      if (data.type === "auth") {
        setLoginState({ phase: "auth", url: data.url!, instructions: data.instructions ?? null, token: data.token! });
        if (isSafeExternalUrl(data.url)) window.open(data.url, "_blank", "noopener,noreferrer");
      } else if (data.type === "device_code") {
        setLoginState({
          phase: "device_code",
          userCode: data.userCode!,
          verificationUri: data.verificationUri!,
          intervalSeconds: data.intervalSeconds ?? null,
          expiresInSeconds: data.expiresInSeconds ?? null,
        });
        if (isSafeExternalUrl(data.verificationUri)) window.open(data.verificationUri, "_blank", "noopener,noreferrer");
      } else if (data.type === "prompt_request") {
        setLoginState({ phase: "prompt", message: data.message!, placeholder: data.placeholder ?? null, token: data.token! });
      } else if (data.type === "select_request") {
        setLoginState({ phase: "select", message: data.message!, options: data.options ?? [], token: data.token! });
      } else if (data.type === "progress") {
        setLoginState({ phase: "progress", message: data.message! });
      } else if (data.type === "success") {
        es.close();
        setLoginState({ phase: "success" });
        setAccountsVersion((v) => v + 1);
        onRefresh();
      } else if (data.type === "error") {
        es.close();
        setLoginState({ phase: "error", message: data.message! });
      } else if (data.type === "cancelled") {
        es.close();
        setLoginState({ phase: "idle" });
      }
    };
    es.onerror = () => {
      es.close();
      setLoginState((prev) => prev.phase === "success" ? prev : { phase: "error", message: t("modelsConfig.connectionLost") });
    };
  }, [provider.id, onRefresh, t]);

  const submitCode = useCallback(async (token: string, code: string) => {
    if (!code.trim()) return;
    setLoginState({ phase: "progress", message: t("modelsConfig.verifying") });
    try {
      const res = await fetch(`/api/auth/login/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, code: code.trim() }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string; code?: string };
        setLoginState({ phase: "error", message: d.error || d.code ? formatApiError(d) : t("modelsConfig.serverError", { status: res.status }) });
        return;
      }
      setInputValue("");
      // Success path: SSE stream will emit "success" and update state
    } catch (e) {
      setLoginState({ phase: "error", message: e instanceof Error ? e.message : t("modelsConfig.networkError") });
    }
  }, [provider.id, t]);

  const submitSelection = useCallback(async (token: string, value: string) => {
    setLoginState({ phase: "progress", message: t("modelsConfig.continuing") });
    try {
      const res = await fetch(`/api/auth/login/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, code: value }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string; code?: string };
        setLoginState({ phase: "error", message: d.error || d.code ? formatApiError(d) : t("modelsConfig.serverError", { status: res.status }) });
      }
    } catch (e) {
      setLoginState({ phase: "error", message: e instanceof Error ? e.message : t("modelsConfig.networkError") });
    }
  }, [provider.id, t]);

  const isWorking = loginState.phase === "connecting" || loginState.phase === "progress" ||
    loginState.phase === "auth" || loginState.phase === "device_code" ||
    loginState.phase === "prompt" || loginState.phase === "select";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <SectionTitle>{t("modelsConfig.subscription")}</SectionTitle>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 7, height: 7, borderRadius: "50%", background: provider.loggedIn ? "var(--status-success)" : "var(--border)", display: "inline-block" }} />
          <span style={{ fontSize: 11, color: provider.loggedIn ? "var(--status-success)" : "var(--text-dim)" }}>
            {provider.loggedIn ? t("modelsConfig.connected") : t("modelsConfig.notConnected")}
          </span>
        </div>
      </div>

      {/* Status */}
      <div style={{ minHeight: 48 }}>
        {loginState.phase === "idle" && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
            {provider.loggedIn ? t("modelsConfig.alreadyConnected") : t("modelsConfig.connectAccount", { name: provider.name })}
          </p>
        )}
        {loginState.phase === "connecting" && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>{t("modelsConfig.openingBrowser")}</p>
        )}
        {loginState.phase === "select" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              {loginState.message}
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {loginState.options.map((option) => (
                <button
                  key={option.id}
                  onClick={() => submitSelection(loginState.token, option.id)}
                  style={{ padding: "6px 9px", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text)", cursor: "pointer", fontSize: 12, textAlign: "left" }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {(loginState.phase === "auth" || loginState.phase === "prompt") && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              {loginState.phase === "auth"
                ? t("modelsConfig.completeSignIn")
                : loginState.message}
            </p>
            {loginState.phase === "auth" && (
              <p style={{ margin: 0, fontSize: 11, color: "var(--text-dim)", lineHeight: 1.5 }}>
                <a href={loginState.url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)", wordBreak: "break-all" }}>
                  {t("modelsConfig.browserNotOpened")}
                </a>
              </p>
            )}
            <div style={{ display: "flex", gap: 6 }}>
              <input
                ref={inputRef}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") submitCode(loginState.token, inputValue); }}
                placeholder={loginState.phase === "auth" ? "http://localhost:1455/auth/callback?code=…" : (loginState.placeholder ?? t("modelsConfig.enterValue"))}
                style={{ flex: 1, padding: "6px 9px", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text)", fontSize: 12, outline: "none", fontFamily: "var(--font-mono)", boxSizing: "border-box" }}
              />
              <button
                onClick={() => submitCode(loginState.token, inputValue)}
                disabled={!inputValue.trim()}
                style={{ padding: "6px 12px", background: inputValue.trim() ? "var(--accent-strong)" : "var(--bg-panel)", border: "none", borderRadius: 5, color: inputValue.trim() ? "var(--on-accent)" : "var(--text-dim)", cursor: inputValue.trim() ? "pointer" : "not-allowed", fontSize: 12, fontWeight: 600, flexShrink: 0 }}
              >
                {t("modelsConfig.submit")}
              </button>
            </div>
          </div>
        )}
        {loginState.phase === "device_code" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              {t("modelsConfig.deviceCodeInstructions")}
            </p>
            <div style={{ padding: "8px 10px", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text)", fontSize: 16, fontWeight: 700, fontFamily: "var(--font-mono)", letterSpacing: 0 }}>
              {loginState.userCode}
            </div>
            <p style={{ margin: 0, fontSize: 11, color: "var(--text-dim)", lineHeight: 1.5 }}>
              <a href={loginState.verificationUri} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)", wordBreak: "break-all" }}>
                {loginState.verificationUri}
              </a>
              {loginState.expiresInSeconds ? " " + tn("modelsConfig.expiresInMinutes", Math.ceil(loginState.expiresInSeconds / 60)) : ""}
            </p>
          </div>
        )}
        {loginState.phase === "progress" && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>{loginState.message}</p>
        )}
        {loginState.phase === "success" && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--status-success)" }}>{t("modelsConfig.connectedSuccessfully")}</p>
        )}
        {loginState.phase === "error" && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--status-error)" }}>{loginState.message}</p>
        )}
      </div>

      <ProviderAccounts key={`${provider.id}:${accountsVersion}`} providerId={provider.id} enabled={provider.loggedIn} onChanged={onRefresh} />

      {/* Actions */}
      <div style={{ display: "flex", gap: 8 }}>
        {isWorking ? (
          <button
            onClick={() => { eventSourceRef.current?.close(); setLoginState({ phase: "idle" }); }}
            style={{ padding: "5px 12px", background: "none", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}
          >
            {t("modelsConfig.cancel")}
          </button>
        ) : (
          <button
            onClick={handleLogin}
            style={{ padding: "5px 14px", background: "var(--accent-strong)", border: "none", borderRadius: 5, color: "var(--on-accent)", cursor: "pointer", fontSize: 12, fontWeight: 600 }}
          >
            {provider.loggedIn ? t("modelsConfig.addAccount") : t("modelsConfig.login")}
          </button>
        )}
      </div>
    </div>
  );
}





// ── Main component ────────────────────────────────────────────────────────────

function DeviceProviderKey({ provider, onClose, onSaved }: {
  provider: ApiKeyProvider;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, tn } = useI18n();
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (saving || !key.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/auth/api-key/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: key.trim() }),
      });
      const result = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok || !result.ok) throw new Error(result.error ?? `HTTP ${res.status}`);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent ariaLabel={provider.displayName} style={{ width: "min(92vw, 420px)" }}>
        <DialogTitle>{provider.displayName}</DialogTitle>
        <form className="providers-section-stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label className="dsh-field-label" htmlFor="device-provider-key">
            {t("modelsConfig.apiKey")} · {tn("modelsConfig.modelCount", provider.modelCount)}
          </label>
          <SecretInput
            id="device-provider-key"
            value={key}
            onChange={setKey}
            disabled={saving}
            placeholder={t("modelsConfig.apiKey")}
            showLabel={t("modelsConfig.showApiKey")}
            hideLabel={t("modelsConfig.hideApiKey")}
          />
          <p className="dsh-hint">{t("modelsConfig.deviceKeyHint")}</p>
          {error && <p role="alert" className="dsh-error">{error}</p>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="providers-btn ui-focus-ring" disabled={saving} onClick={onClose}>{t("modelsConfig.cancel")}</button>
            <button type="submit" className="providers-btn providers-btn--primary ui-focus-ring" disabled={saving || !key.trim()}>{t("modelsConfig.save")}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ModelsConfig({
  onClose,
  onSelectTab,
  onSaved,
  embedded = false,
  activeSection,
  onSectionChange,
  nativeSettings: externalNativeSettings,
  patchSettings: externalPatchSettings,
  patchSection: externalPatchSection,
  onHideThinkingBlockChange,
  onOpenEnvVars,
}: {
  onClose: () => void;
  onSelectTab?: (tab: SettingsTab) => void;
  onSaved?: () => void;
  embedded?: boolean;
  activeSection?: ModelsSection;
  onSectionChange?: (section: ModelsSection) => void;
  nativeSettings?: NativeSettings | null;
  patchSettings?: (patch: Partial<NativeSettings>) => void;
  patchSection?: <K extends keyof NativeSettings>(key: K, patch: Partial<NonNullable<NativeSettings[K]>>) => void;
  onHideThinkingBlockChange?: (hide: boolean) => void;
  onOpenEnvVars?: () => void;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const highlightId = useContext(SettingsHighlightContext);
  const onDevice = isEmbeddedCore();
  const [keyProvider, setKeyProvider] = useState<ApiKeyProvider | null>(null);

  const [config, setConfig] = useState<ModelsFileData>({ providers: {} });
  const [loading, setLoading] = useState(true);
  const [internalSection, setInternalSection] = useState<ModelsSection>("providers");
  const currentSection = activeSection ?? internalSection;
  const selectSection = useCallback((next: ModelsSection) => {
    setInternalSection(next);
    onSectionChange?.(next);
  }, [onSectionChange]);

  const [expandedOAuthId, setExpandedOAuthId] = useState<string | null>(null);
  const [oauthProviders, setOauthProviders] = useState<OAuthProvider[]>([]);
  const [apiKeyProviders, setApiKeyProviders] = useState<ApiKeyProvider[]>([]);
  const [runtimeModels, setRuntimeModels] = useState<RuntimeModelEntry[]>([]);
  const [judgeModels, setJudgeModels] = useState<RuntimeModelEntry[]>([]);
  const [connectedProviders, setConnectedProviders] = useState<ConnectedProvider[]>([]);
  const [runtimeModelsLoading, setRuntimeModelsLoading] = useState(true);
  const [visibleModelKeys, setVisibleModelKeys] = useState<Set<string> | null>(null);
  const visibleModelKeysRef = useRef<Set<string> | null>(null);
  const [modelRoles, setModelRoles] = useState<Record<string, string>>({});
  const [pickerOpen, setPickerOpen] = useState(false);
  const [customCreateSignal, setCustomCreateSignal] = useState(0);
  const [registryOpen, setRegistryOpen] = useState(false);
  const [registryOverrideCount, setRegistryOverrideCount] = useState(0);
  const customSectionRef = useRef<HTMLDivElement>(null);
  const composerSectionRef = useRef<HTMLDivElement>(null);

  // Fallback nativeSettings store only when ModelsConfig is mounted standalone without SettingsConfig handlers.
  const [localNativeSettings, setLocalNativeSettings] = useState<NativeSettings | null>(null);
  const latestLocalSettingsRef = useRef<NativeSettings | null>(null);
  const usesExternalNativeSettings = Boolean(externalPatchSettings && externalPatchSection);

  useEffect(() => {
    if (usesExternalNativeSettings) return;
    let cancelled = false;
    fetch("/api/omp-settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { settings?: NativeSettings } | null) => {
        if (cancelled) return;
        const next = data?.settings ?? {};
        latestLocalSettingsRef.current = next;
        setLocalNativeSettings(next);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [usesExternalNativeSettings]);

  const persistLocalSettings = useCallback((next: NativeSettings) => {
    latestLocalSettingsRef.current = next;
    setLocalNativeSettings(next);
    void fetch("/api/omp-settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: next }),
    }).catch(() => {});
  }, []);

  const effectiveNativeSettings = usesExternalNativeSettings ? (externalNativeSettings ?? null) : localNativeSettings;
  const effectivePatchSettings = useCallback((patch: Partial<NativeSettings>) => {
    if (externalPatchSettings) {
      externalPatchSettings(patch);
      return;
    }
    const base = latestLocalSettingsRef.current ?? localNativeSettings ?? {};
    persistLocalSettings({ ...base, ...patch });
  }, [externalPatchSettings, localNativeSettings, persistLocalSettings]);

  const effectivePatchSection = useCallback(<K extends keyof NativeSettings,>(key: K, patch: Partial<NonNullable<NativeSettings[K]>>) => {
    if (externalPatchSection) {
      externalPatchSection(key, patch);
      return;
    }
    const base = latestLocalSettingsRef.current ?? localNativeSettings ?? {};
    const section = (base[key] ?? {}) as object;
    persistLocalSettings({ ...base, [key]: { ...section, ...patch } });
  }, [externalPatchSection, localNativeSettings, persistLocalSettings]);

  // Set when models.yml is on disk but unparseable: the editor shows the error
  // instead of an empty form, and saving stays blocked so the hand-written file
  // is never overwritten with nothing.
  const [parseError, setParseError] = useState<{ message: string; path?: string } | null>(null);

  useEffect(() => {
    if (highlightId === "native-registry") {
      setRegistryOpen(true);
    }
  }, [highlightId]);

  const loadOAuthProviders = useCallback(() => {
    if (isEmbeddedCore()) return;
    fetch("/api/auth/providers")
      .then((r) => r.json())
      .then((d: { providers?: OAuthProvider[] }) => {
        if (Array.isArray(d.providers)) setOauthProviders(d.providers);
      })
      .catch(() => {});
  }, []);

  const loadApiKeyProviders = useCallback(() => {
    fetch("/api/auth/all-providers")
      .then((r) => r.json())
      .then((d: { providers?: ApiKeyProvider[] }) => {
        if (Array.isArray(d.providers)) setApiKeyProviders(d.providers);
      })
      .catch(() => {});
  }, []);

  const loadRuntimeModels = useCallback(async () => {
    setRuntimeModelsLoading(true);
    try {
      const response = await fetch("/api/models", { cache: "no-store" });
      const data = response.ok ? await response.json() as { modelList?: RuntimeModelEntry[]; judgeModels?: RuntimeModelEntry[]; connectedProviders?: ConnectedProvider[] } : null;
      setRuntimeModels(data?.modelList ?? []);
      setJudgeModels(data?.judgeModels ?? []);
      setConnectedProviders(data?.connectedProviders ?? []);
    } catch {
      setRuntimeModels([]);
      setJudgeModels([]);
      setConnectedProviders([]);
    } finally {
      setRuntimeModelsLoading(false);
    }
  }, []);

  const loadConfig = useCallback(() => {
    setLoading(true);
    fetch("/api/models-config")
      .then(async (r) => {
        const d = await r.json() as ModelsFileData & { parseError?: string; code?: string; path?: string; error?: string };
        if (!r.ok && !d.parseError) throw new Error(d.error || `HTTP ${r.status}`);
        return d;
      })
      .then((d) => {
        if (d.parseError) {
          setParseError({ message: d.parseError, path: d.path });
          setConfig({ providers: {} });
          return;
        }
        setParseError(null);
        const normalized = d.providers ? d : { ...d, providers: {} };
        setConfig(normalized);
      })
      .catch((error) => setParseError({ message: error instanceof Error ? error.message : String(error) }))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadConfig();
    loadOAuthProviders();
    loadApiKeyProviders();
    loadRuntimeModels();
    fetch("/api/model-roles")
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { roles?: Record<string, string> } | null) => {
        if (data?.roles && typeof data.roles === "object") setModelRoles(data.roles);
      })
      .catch(() => {});
  }, [loadConfig, loadOAuthProviders, loadApiKeyProviders, loadRuntimeModels]);

  useEffect(() => {
    let cancelled = false;
    const applyLocal = () => {
      const local = readVisibleModelKeys();
      visibleModelKeysRef.current = local;
      setVisibleModelKeys(local);
    };
    const refreshFromStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === COMPOSER_MODELS_STORAGE_KEY) applyLocal();
    };
    applyLocal();
    void loadVisibleModelKeysFromServer().then((keys) => {
      if (cancelled) return;
      visibleModelKeysRef.current = keys;
      setVisibleModelKeys(keys);
    });
    window.addEventListener(COMPOSER_MODELS_CHANGE_EVENT, applyLocal);
    window.addEventListener("storage", refreshFromStorage);
    return () => {
      cancelled = true;
      window.removeEventListener(COMPOSER_MODELS_CHANGE_EVENT, applyLocal);
      window.removeEventListener("storage", refreshFromStorage);
    };
  }, []);

  const commitVisibleModelKeys = useCallback((next: Set<string> | null) => {
    visibleModelKeysRef.current = next;
    setVisibleModelKeys(next);
    void saveVisibleModelKeys(next);
  }, []);

  const setComposerModelVisible = useCallback((model: RuntimeModelEntry, visible: boolean) => {
    const current = visibleModelKeysRef.current;
    const next = new Set(current ?? runtimeModels.map((entry) => `${entry.provider}:${entry.id}`));
    const key = `${model.provider}:${model.id}`;
    if (visible) next.add(key); else next.delete(key);
    commitVisibleModelKeys(next);
  }, [commitVisibleModelKeys, runtimeModels]);

  const replaceVisibleModelKeys = useCallback((next: Set<string> | null) => {
    commitVisibleModelKeys(next === null ? null : new Set(next));
  }, [commitVisibleModelKeys]);

  const setComposerProviderVisible = useCallback((provider: string, visible: boolean) => {
    const current = visibleModelKeysRef.current;
    const next = new Set(current ?? runtimeModels.map((entry) => `${entry.provider}:${entry.id}`));
    for (const model of runtimeModels) {
      if (model.provider !== provider) continue;
      const key = `${model.provider}:${model.id}`;
      if (visible) next.add(key); else next.delete(key);
    }
    commitVisibleModelKeys(next);
  }, [commitVisibleModelKeys, runtimeModels]);

  const enableConnectedProvider = useCallback(async (provider: string) => {
    const response = await fetch("/api/providers/enable", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider }) });
    const data = await response.json() as { error?: string };
    if (!response.ok || data.error) throw new Error(data.error || `HTTP ${response.status}`);
    await loadRuntimeModels();
  }, [loadRuntimeModels]);

  const refreshSavedProviders = useCallback(async () => {
    loadConfig();
    await loadRuntimeModels();
    loadApiKeyProviders();
    onSaved?.();
  }, [loadApiKeyProviders, loadConfig, loadRuntimeModels, onSaved]);

  const persistCustomConfig = useCallback(async (nextConfig: ModelsFileData): Promise<CustomProvidersPersistResult> => {
    if (parseError) return { ok: false, error: parseError.message };
    try {
      const saveableConfig = omitUntouchedModelDrafts(nextConfig);
      const res = await fetch("/api/models-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(saveableConfig),
      });
      const d = (await res.json()) as { success?: boolean; error?: string; code?: string };
      if (!res.ok || d.error) {
        const msg = d.error || d.code ? formatApiError(d) : `HTTP ${res.status}`;
        toast.error(t("modelsConfig.saveErrorTitle"), msg);
        if (d.code === "models_config_unparseable") setParseError({ message: d.error ?? formatApiError(d) });
        return { ok: false, error: msg };
      }
      await refreshSavedProviders();
      return { ok: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast.error(t("modelsConfig.saveErrorTitle"), msg);
      return { ok: false, error: msg };
    }
  }, [parseError, refreshSavedProviders, t]);

  const providers = Object.entries(config.providers ?? {});
  const activeOAuth = oauthProviders.filter((p) => p.loggedIn);
  const activeApiKey = apiKeyProviders.filter((p) => p.configured);
  const displayedOAuth = useMemo(
    () => oauthProviders.filter((p) => p.loggedIn || p.id === expandedOAuthId),
    [oauthProviders, expandedOAuthId],
  );
  const totalProviderCount = onDevice ? providers.length : activeOAuth.length + activeApiKey.length + providers.length;

  const runtimeModelsByProvider = runtimeModels.reduce<Record<string, RuntimeModelEntry[]>>((groups, model) => {
    (groups[model.provider] ??= []).push(model);
    return groups;
  }, {});

  const activeRoleModelKeys = useMemo(
    () => extractActiveRoleModelKeys(modelRoles, runtimeModels),
    [modelRoles, runtimeModels],
  );

  return (
    <>
      <ModelsConfigSurface embedded={embedded} isMobile={isMobile} onClose={onClose}>

        {/* Header */}
        {!embedded && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 18px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
              <DialogTitle style={{ fontSize: 16, margin: 0 }}>{t("modelsConfig.title")}</DialogTitle>
              <code style={{ fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>~/.omp/agent/models.yml</code>
            </div>
            <button onClick={onClose} aria-label={t("modelsConfig.close")} title={t("modelsConfig.close")} className="ui-focus-ring" style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 20, lineHeight: 1, padding: "4px 8px", minWidth: "var(--control-height-sm)", minHeight: "var(--control-height-sm)", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: "var(--radius-control)" }}>×</button>
          </div>
        )}
        {!embedded && onSelectTab && <SettingsTabs active="providers" onSelect={onSelectTab} />}

        {/* Body */}
        {parseError ? (
          <div style={{ flex: 1, overflowY: "auto", padding: 24, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--status-error)" }}>{t("modelsConfig.parseErrorTitle")}</div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.6 }}>{t("modelsConfig.parseErrorBody")}</div>
            {parseError.path && (
              <code style={{ fontSize: 11, color: "var(--text-dim)", fontFamily: "var(--font-mono)", wordBreak: "break-all" }}>{parseError.path}</code>
            )}
            <pre style={{
              margin: 0, padding: "10px 12px", background: "var(--bg-panel)", border: "1px solid var(--border)",
              borderRadius: 6, color: "var(--text-muted)", fontSize: 11, fontFamily: "var(--font-mono)",
              whiteSpace: "pre-wrap", wordBreak: "break-word", overflowX: "auto",
            }}>{parseError.message}</pre>
            <button onClick={loadConfig} disabled={loading}
              style={{ alignSelf: "flex-start", padding: "5px 12px", background: "none", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text-muted)", cursor: loading ? "default" : "pointer", fontSize: 12 }}>
              {loading ? t("modelsConfig.loading") : t("modelsConfig.reload")}
            </button>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", minHeight: 0, width: "100%" }}>
            {/* Single-level 3-segment top bar */}
            <div className="providers-topbar">
              <div className="providers-segmented" role="group" aria-label={t("settingsTabs.providers.label")}>
                <button
                  type="button"
                  aria-pressed={currentSection === "providers"}
                  className={`providers-segmented-btn ui-focus-ring${currentSection === "providers" ? " active" : ""}`}
                  onClick={() => selectSection("providers")}
                >
                  <KeyRound size={14} aria-hidden="true" />
                  <span>{t("modelsConfig.tabProvidersKeys")}</span>
                  {totalProviderCount > 0 && (
                    <span className="providers-count-badge">{totalProviderCount}</span>
                  )}
                </button>
                <button
                  type="button"
                  aria-pressed={currentSection === "roles"}
                  className={`providers-segmented-btn ui-focus-ring${currentSection === "roles" ? " active" : ""}`}
                  onClick={() => selectSection("roles")}
                >
                  <SlidersHorizontal size={14} aria-hidden="true" />
                  <span>{t("modelsConfig.tabModelsRoles")}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={currentSection === "defaults"}
                  className={`providers-segmented-btn ui-focus-ring${currentSection === "defaults" ? " active" : ""}`}
                  onClick={() => selectSection("defaults")}
                >
                  <Cpu size={14} aria-hidden="true" />
                  <span>{t("modelsConfig.tabDefaultsAdvanced")}</span>
                </button>
              </div>

              {currentSection === "providers" && (
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  disabled={onDevice && Boolean(parseError)}
                  className="providers-btn providers-btn--primary ui-focus-ring"
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>{t("modelsConfig.addProvider")}</span>
                </button>
              )}
            </div>

            {/* Section 1: Providers & Keys (OAuth + Read-only Env Keys + Custom Providers) */}
            {currentSection === "providers" && (
              <div className="providers-section-stack providers-section-stack--spacious">
                {!onDevice && <SettingsGroup
                  title={t("modelsConfig.officialAccountsTitle")}
                  description={t("modelsConfig.officialAccountsDesc")}
                >
                  {displayedOAuth.length === 0 && activeApiKey.length === 0 ? (
                    <div className="provider-empty-row">
                      <span className="provider-empty-row-text">{t("modelsConfig.noOfficialAccounts")}</span>
                      <button
                        type="button"
                        onClick={() => setPickerOpen(true)}
                        className="providers-btn providers-btn--sm ui-focus-ring"
                      >
                        <Plus size={13} aria-hidden="true" />
                        <span>{t("modelsConfig.connectAccountAction")}</span>
                      </button>
                    </div>
                  ) : (
                    <>
                      {displayedOAuth.map((p) => {
                        const models = runtimeModelsByProvider[p.id] ?? [];
                        const isOpen = expandedOAuthId === p.id;
                        return (
                          <div key={p.id} className="provider-row">
                            <div className="provider-row-main">
                              <div className="provider-row-identity">
                                <ProviderIcon id={p.id} size={22} />
                                <div className="provider-row-info">
                                  <div className="provider-row-title-line">
                                    <span className="provider-row-title">{p.name}</span>
                                    <code className="provider-row-slug">{p.id}</code>
                                    <span className={`settings-badge ${p.loggedIn ? "ok" : ""} provider-status-pill`}>
                                      {p.loggedIn && <CheckIcon size={11} aria-hidden="true" />}
                                      <span>{p.loggedIn ? t("modelsConfig.connectedBadge") : t("modelsConfig.notConnected")}</span>
                                    </span>
                                  </div>
                                  <div className="provider-row-meta">
                                    <span>
                                      {models.length > 0
                                        ? t("modelsConfig.activeModelsCount", { count: models.length })
                                        : p.loggedIn
                                          ? t("modelsConfig.readyToUse")
                                          : t("modelsConfig.connectAccount", { name: p.name })}
                                    </span>
                                    {models.length > 0 && (
                                      <div className="provider-row-chips">
                                        {models.slice(0, 3).map((m) => (
                                          <span key={m.id} className="providers-model-chip">
                                            {m.name || m.id}
                                          </span>
                                        ))}
                                        {models.length > 3 && (
                                          <span className="providers-more-count">
                                            {t("modelsConfig.moreModels", { count: models.length - 3 })}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </div>
                              <div className="provider-row-actions">
                                <button
                                  type="button"
                                  aria-expanded={isOpen}
                                  onClick={() => setExpandedOAuthId(isOpen ? null : p.id)}
                                  className="dsh-btn-secondary dsh-btn--sm ui-focus-ring"
                                >
                                  {isOpen ? (
                                    <ChevronDown size={13} aria-hidden="true" />
                                  ) : (
                                    <ChevronRight size={13} aria-hidden="true" />
                                  )}
                                  <span>
                                    {isOpen
                                      ? t("modelsConfig.closeManage")
                                      : p.loggedIn
                                        ? t("modelsConfig.configure")
                                        : t("modelsConfig.signIn")}
                                  </span>
                                </button>
                              </div>
                            </div>
                            {isOpen && (
                              <div className="provider-row-drawer">
                                <OAuthDetail
                                  key={p.id}
                                  provider={p}
                                  onRefresh={() => {
                                    loadOAuthProviders();
                                    loadApiKeyProviders();
                                    void loadRuntimeModels();
                                  }}
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {activeApiKey.map((p) => {
                        const models = runtimeModelsByProvider[p.id] ?? [];
                        const modelCount = models.length > 0 ? models.length : p.modelCount;
                        return (
                          <div key={p.id} className="provider-row provider-row--readonly">
                            <div className="provider-row-main">
                              <div className="provider-row-identity">
                                <ProviderIcon id={p.id} size={22} />
                                <div className="provider-row-info">
                                  <div className="provider-row-title-line">
                                    <span className="provider-row-title">{p.displayName}</span>
                                    <code className="provider-row-slug">{p.id}</code>
                                  </div>
                                  {models.length > 0 && (
                                    <div className="provider-row-meta">
                                      <div className="provider-row-chips">
                                        {models.slice(0, 3).map((m) => (
                                          <span key={m.id} className="providers-model-chip">
                                            {m.name || m.id}
                                          </span>
                                        ))}
                                        {models.length > 3 && (
                                          <span className="providers-more-count">
                                            {t("modelsConfig.moreModels", { count: models.length - 3 })}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </div>
                              <div className="provider-row-actions">
                                <span className="settings-badge ok provider-status-pill">
                                  <CheckIcon size={11} aria-hidden="true" />
                                  <span>{t("modelsConfig.envKeyBadge", { count: modelCount })}</span>
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </>
                  )}
                  <div className="provider-group-footnote">
                    <span className="provider-group-footnote-text">
                      <CodeText text={t("modelsConfig.apiKeyManageHintShort")} />
                    </span>
                    {onOpenEnvVars && (
                      <button
                        type="button"
                        onClick={onOpenEnvVars}
                        className="provider-inline-link ui-focus-ring"
                      >
                        {t("modelsConfig.configureEnvVarsLink")}
                      </button>
                    )}
                  </div>
                </SettingsGroup>}

                {!onDevice && <div data-search-id="provider-usage">
                  <SettingsGroup
                    title={t("settingsConfig.providerUsage")}
                    description={t("settingsConfig.providerUsageDesc")}
                  >
                    <ProviderUsageBar variant="settings" />
                  </SettingsGroup>
                </div>}

                <div ref={customSectionRef}>
                  <CustomProvidersSection
                    config={config}
                    runtimeModelsByProvider={runtimeModelsByProvider}
                    runtimeModelsLoading={runtimeModelsLoading}
                    createSignal={customCreateSignal}
                    readOnly={Boolean(parseError)}
                    onPersistConfig={persistCustomConfig}
                  />
                </div>
              </div>
            )}

            {/* Section 2: Models & Roles (ModelRolesPanel + ComposerModelPickerPanel) */}
            {currentSection === "roles" && (
              <div className="providers-section-stack providers-section-stack--spacious">
                <ModelRolesPanel
                  models={runtimeModels}
                  judgeModels={judgeModels}
                  visibleModelKeys={visibleModelKeys}
                  advisorEnabled={effectiveNativeSettings?.advisor?.enabled ?? false}
                  onAdvisorEnabledChange={(enabled) => effectivePatchSection("advisor", { enabled })}
                  onOpenComposerPicker={() => composerSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                  onRolesLoaded={setModelRoles}
                  onRolesSaved={() => {
                    void loadRuntimeModels();
                    onSaved?.();
                  }}
                />
                <div ref={composerSectionRef} id="composer-model-picker-section" data-search-id="composer-model-picker">
                  <ComposerModelPickerPanel
                    models={runtimeModels}
                    connectedProviders={connectedProviders}
                    runtimeModelsLoading={runtimeModelsLoading}
                    visibleModelKeys={visibleModelKeys}
                    activeRoleModelKeys={activeRoleModelKeys}
                    onToggleModel={setComposerModelVisible}
                    onToggleProvider={setComposerProviderVisible}
                    onReplaceVisibleKeys={replaceVisibleModelKeys}
                    onRefresh={loadRuntimeModels}
                    onEnableConnectedProvider={enableConnectedProvider}
                  />
                </div>
              </div>
            )}

            {/* Section 3: Defaults & Advanced (ModelDefaultsPage + collapsible Native OMP Registry) */}
            {currentSection === "defaults" && (
              <div className="providers-section-stack providers-section-stack--spacious">
                <ModelDefaultsPage
                  embedded
                  onOpenRoles={() => selectSection("roles")}
                  nativeSettings={effectiveNativeSettings}
                  patchSettings={effectivePatchSettings}
                  patchSection={effectivePatchSection}
                  onHideThinkingBlockChange={onHideThinkingBlockChange}
                />
                {!onDevice && <details
                  className="roles-advanced-details"
                  data-search-id="native-registry"
                  open={registryOpen}
                  onToggle={(event) => setRegistryOpen(event.currentTarget.open)}
                >
                  <summary className="roles-advanced-summary">
                    <Layers size={13} aria-hidden="true" />
                    <span>{t("modelsConfig.nativeRegistryAdvancedTitle")}</span>
                    {registryOverrideCount > 0 && (
                      <span className="roles-count-tag">{registryOverrideCount}</span>
                    )}
                  </summary>
                  <div style={{ marginTop: 8 }}>
                    <NativeRegistryDetail
                      embedded
                      models={runtimeModels}
                      connectedProviders={connectedProviders}
                      onChanged={async () => {
                        await loadRuntimeModels();
                        onSaved?.();
                      }}
                      onSummaryChange={setRegistryOverrideCount}
                    />
                  </div>
                </details>}
              </div>
            )}
          </div>
        )}
      </ModelsConfigSurface>
      {pickerOpen && (
        <AddProviderPicker
          oauthProviders={oauthProviders}
          apiKeyProviders={onDevice ? apiKeyProviders.filter((p) => !config.providers?.[p.id]) : apiKeyProviders}
          onSelectOAuth={(id) => {
            selectSection("providers");
            setExpandedOAuthId(id);
          }}
          onSelectApiKey={(id) => {
            selectSection("providers");
            if (onDevice) setKeyProvider(apiKeyProviders.find((p) => p.id === id) ?? null);
            else onOpenEnvVars?.();
          }}
          onAddCustom={() => {
            selectSection("providers");
            setCustomCreateSignal((n) => n + 1);
            setTimeout(() => {
              customSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }, 0);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
      {keyProvider && (
        <DeviceProviderKey
          provider={keyProvider}
          onClose={() => setKeyProvider(null)}
          onSaved={() => {
            setKeyProvider(null);
            void refreshSavedProviders();
            toast.success(t("modelsConfig.saveSuccessTitle"));
          }}
        />
      )}
    </>
  );
}
