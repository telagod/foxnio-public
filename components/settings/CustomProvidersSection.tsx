"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Check as CheckIcon,
  ChevronDown,
  ChevronRight,
  Download,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Check as FormCheck, ConfirmDialog, SecretInput } from "@/components/ui/field";
import { Dialog, DialogContent, DialogTitle, ThemedSelect } from "@/components/ui/primitives";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useI18n } from "@/lib/i18n";
import { formatApiError } from "@/lib/i18n/api-error";
import {
  cleanModelForSave,
  CUSTOM_PROVIDER_ID_PATTERN,
  formatCapacity,
  MASKED_API_KEY,
  parseCapacity,
  validateApiKeyDraft,
  validateBaseUrl,
  validateCustomModels,
} from "@/lib/custom-provider-helpers";
import {
  API_OPTIONS,
  COST_LABEL_KEYS,
  ENDPOINT_PRESETS,
  LEVEL_COLORS,
  THINKING_LEVELS,
  type EndpointPreset,
  type ModelEntry,
  type ModelsFileData,
  type ModelTestState,
  type ProviderEntry,
  type RuntimeModelEntry,
  type ThinkingConfig,
  type ThinkingLevel,
} from "../ModelsConfig-types";
import { CodeText, ProviderIcon } from "../ModelsConfig-panels";
import { ModelCatalogPicker } from "../ModelCatalogPicker";
import { SettingsStatusStrip } from "./SettingsPrimitives";

export interface CustomProvidersPersistResult {
  ok: boolean;
  error?: string;
}

export interface CustomProvidersSectionProps {
  config: ModelsFileData;
  runtimeModelsByProvider: Record<string, RuntimeModelEntry[]>;
  runtimeModelsLoading: boolean;
  createSignal?: number;
  readOnly?: boolean;
  onPersistConfig: (nextConfig: ModelsFileData) => Promise<CustomProvidersPersistResult>;
}

interface DiscoveredCandidate {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
}

type CreatePreset = {
  route: string;
  baseUrl: string;
  api: string;
  auth?: "none";
};

function apiOptions(): readonly string[] {
  return isEmbeddedCore() ? ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"] : API_OPTIONS;
}

function EndpointPresets({ baseUrl, disabled, onSelect }: {
  baseUrl: string;
  disabled: boolean;
  onSelect: (preset: EndpointPreset) => void;
}) {
  const url = baseUrl.trim().replace(/\/+$/, "");
  return (
    <div className="dsh-presets-row">
      {ENDPOINT_PRESETS.map((preset) => {
        if (isEmbeddedCore() && preset.api && !apiOptions().includes(preset.api)) return null;
        return (
          <button
            key={preset.baseUrl}
            type="button"
            className="dsh-preset-chip ui-focus-ring"
            disabled={disabled}
            aria-pressed={url === preset.baseUrl}
            onClick={() => onSelect(preset)}
          >
            {preset.label}
          </button>
        );
      })}
    </div>
  );
}

function presetRouteSuggestion(preset: EndpointPreset): string {
  if (preset.baseUrl.includes("11434")) return "ollama";
  if (preset.baseUrl.includes("1234")) return "local-llm";
  if (preset.baseUrl.includes("openrouter.ai")) return "openrouter";
  if (preset.baseUrl.includes("typesafe.ai")) return "typesafe";
  return "local-proxy";
}

function ThinkingEditor({
  value,
  onChange,
  disabled,
}: {
  value: ThinkingConfig | undefined;
  onChange: (v: ThinkingConfig | undefined) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const efforts = value?.efforts;
  const effortMap = value?.effortMap ?? {};

  const setLevel = (level: ThinkingLevel, entry: string | null | "omit") => {
    const included = new Set<string>(efforts ?? [...THINKING_LEVELS]);
    const map: Record<string, string> = { ...effortMap };
    if (entry === null) {
      included.delete(level);
      delete map[level];
    } else {
      included.add(level);
      if (entry === "omit") delete map[level];
      else map[level] = entry;
    }
    const ordered = THINKING_LEVELS.filter((l) => included.has(l));
    if (ordered.length === 0 || (ordered.length === THINKING_LEVELS.length && Object.keys(map).length === 0)) {
      onChange(undefined);
      return;
    }
    onChange({
      ...(value ?? {}),
      mode: value?.mode ?? "effort",
      efforts: ordered,
      effortMap: Object.keys(map).length ? map : undefined,
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
      {THINKING_LEVELS.map((level) => {
        const isLevelDisabled = efforts !== undefined && !efforts.includes(level);
        const raw = isLevelDisabled ? null : effortMap[level];
        const state: "omit" | "null" | "string" =
          isLevelDisabled ? "null" : typeof raw === "string" ? "string" : "omit";
        const strVal = typeof raw === "string" ? raw : "";
        const color = LEVEL_COLORS[level];

        const btnBase: React.CSSProperties = {
          padding: "4px 8px",
          fontSize: 10.5,
          border: "none",
          cursor: disabled ? "default" : "pointer",
          fontWeight: 400,
          whiteSpace: "nowrap",
          background: "var(--bg-panel)",
          color: "var(--text-dim)",
        };
        const btnActive: React.CSSProperties = {
          background: "var(--accent-strong)",
          color: "var(--on-accent)",
          fontWeight: 600,
        };
        const btnActiveDisabled: React.CSSProperties = {
          background: "var(--status-error)",
          color: "var(--on-accent)",
          fontWeight: 600,
        };

        return (
          <div
            key={level}
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
              padding: "3px 2px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 5, width: 68, flexShrink: 0 }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: color, flexShrink: 0, opacity: state === "null" ? 0.3 : 1 }} />
              <span
                style={{
                  fontSize: 11,
                  fontFamily: "var(--font-mono)",
                  color: state === "null" ? "var(--text-dim)" : "var(--text-muted)",
                  textDecoration: state === "null" ? "line-through" : "none",
                }}
              >
                {level}
              </span>
            </div>

            <div style={{ display: "flex", borderRadius: 5, border: "1px solid var(--border)", overflow: "hidden", flexShrink: 0 }}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => setLevel(level, "omit")}
                style={{ ...btnBase, ...(state === "omit" ? btnActive : {}) }}
              >
                {t("modelsConfig.default")}
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => setLevel(level, null)}
                style={{ ...btnBase, borderLeft: "1px solid var(--border)", ...(state === "null" ? btnActiveDisabled : {}) }}
              >
                {t("modelsConfig.disabled")}
              </button>
            </div>

            <div style={{ display: "flex", borderRadius: 5, border: `1px solid ${state === "string" ? "var(--accent)" : "var(--border)"}`, overflow: "hidden" }}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => setLevel(level, strVal || level)}
                style={{ ...btnBase, ...(state === "string" ? btnActive : {}), borderRight: "1px solid var(--border)", flexShrink: 0 }}
              >
                {t("modelsConfig.custom")}
              </button>
              <input
                value={strVal}
                disabled={disabled}
                onChange={(e) => setLevel(level, e.target.value)}
                onFocus={() => { if (state !== "string") setLevel(level, strVal || level); }}
                placeholder={level}
                maxLength={10}
                style={{
                  width: "11ch",
                  background: state === "string" ? "var(--bg)" : "var(--bg-panel)",
                  border: "none",
                  outline: "none",
                  color: state === "string" ? "var(--text)" : "var(--text-dim)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 11,
                  padding: "4px 7px",
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

type CapacityField = "contextWindow" | "maxTokens";

function reindexBufferMap<V>(current: Map<string, V>, removedIndex: number): Map<string, V> {
  const next = new Map<string, V>();
  for (const [key, value] of current) {
    const colon = key.indexOf(":");
    if (colon === -1) continue;
    const at = Number(key.slice(0, colon));
    const field = key.slice(colon + 1);
    if (at === removedIndex) continue;
    next.set(`${at > removedIndex ? at - 1 : at}:${field}`, value);
  }
  return next;
}

function CustomModelListEditor({
  providerName,
  storedProviderName,
  providerDraft,
  models,
  disabled,
  onChange,
  onApplyBaseUrl,
}: {
  providerName: string;
  storedProviderName?: string;
  providerDraft: ProviderEntry;
  models: readonly ModelEntry[];
  disabled: boolean;
  onChange: (models: ModelEntry[]) => void;
  onApplyBaseUrl?: (baseUrl: string) => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [capacityBuffers, setCapacityBuffers] = useState<Map<string, string>>(() => new Map());
  const [testStates, setTestStates] = useState<Map<number, ModelTestState>>(() => new Map());
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const mobile = useIsMobile();
  const listRef = useRef<HTMLUListElement>(null);
  const [candidates, setCandidates] = useState<DiscoveredCandidate[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [candidateFilter, setCandidateFilter] = useState("");
  const [catalogOpen, setCatalogOpen] = useState(false);

  const rawKey = providerDraft.apiKey ?? "";
  const keyBlocked = rawKey !== MASKED_API_KEY && validateApiKeyDraft(rawKey) !== undefined;
  const baseUrlOk = validateBaseUrl(providerDraft.baseUrl ?? "");

  const toggleExpanded = (index: number) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  };

  const patchModel = (index: number, patch: Partial<ModelEntry>) => {
    onChange(models.map((item, at) => (at === index ? { ...item, ...patch } : item)));
  };

  const setCapacity = (index: number, field: CapacityField, text: string) => {
    setCapacityBuffers((current) => new Map(current).set(`${index}:${field}`, text));
    patchModel(index, { [field]: parseCapacity(text) });
  };

  const settleCapacity = (index: number, field: CapacityField) => {
    const key = `${index}:${field}`;
    const typed = capacityBuffers.get(key);
    if (typed === undefined) return;
    const parsed = parseCapacity(typed);
    if (parsed !== undefined && Number.isNaN(parsed)) return;
    setCapacityBuffers((current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  };

  const getCapacityDisplay = (model: ModelEntry, index: number, field: CapacityField): string => {
    const buffered = capacityBuffers.get(`${index}:${field}`);
    if (buffered !== undefined) return buffered;
    const stored = model[field];
    return typeof stored === "number" ? formatCapacity(stored) : "";
  };

  const setCostField = (
    index: number,
    key: keyof NonNullable<ModelEntry["cost"]>,
    raw: string,
  ) => {
    const currentModel = models[index];
    if (!currentModel) return;
    const trimmed = raw.trim();
    const parsed = trimmed === "" ? undefined : Number(trimmed);
    const nextCost: NonNullable<ModelEntry["cost"]> = {
      ...(currentModel.cost ?? {}),
      [key]: parsed !== undefined && Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined,
    };
    const anyDefined = Object.values(nextCost).some((val) => val !== undefined);
    patchModel(index, { cost: anyDefined ? nextCost : undefined });
  };

  const handleRemoveModel = (index: number) => {
    onChange(models.filter((_m, at) => at !== index));
    setExpanded((current) => {
      const next = new Set<number>();
      for (const at of current) {
        if (at < index) next.add(at);
        else if (at > index) next.add(at - 1);
      }
      return next;
    });
    setCapacityBuffers((current) => reindexBufferMap(current, index));
    setTestStates((current) => {
      const next = new Map<number, ModelTestState>();
      for (const [at, st] of current) {
        if (at < index) next.set(at, st);
        else if (at > index) next.set(at - 1, st);
      }
      return next;
    });
  };

  const handleTestModel = async (index: number) => {
    const rawModel = models[index];
    if (!rawModel || !rawModel.id.trim()) return;
    const targetName = storedProviderName || providerName.trim() || "custom";
    const cleaned = cleanModelForSave(rawModel);
    const candidateProvider: ProviderEntry = {
      ...providerDraft,
      models: [cleaned],
    };
    setTestStates((current) => new Map(current).set(index, { phase: "testing" }));
    try {
      const res = await fetch("/api/models-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerName: targetName, provider: candidateProvider, model: cleaned }),
      });
      const d = (await res.json()) as {
        ok?: boolean;
        error?: string;
        code?: string;
        latencyMs?: number;
        status?: number;
        responseText?: string;
      };
      if (!res.ok || !d.ok) {
        setTestStates((current) =>
          new Map(current).set(index, {
            phase: "error",
            message: d.error || d.code ? formatApiError(d) : `HTTP ${res.status}`,
            latencyMs: d.latencyMs,
            status: d.status,
          }),
        );
        return;
      }
      setTestStates((current) =>
        new Map(current).set(index, {
          phase: "success",
          latencyMs: d.latencyMs,
          status: d.status,
          responseText: d.responseText,
        }),
      );
    } catch (err) {
      setTestStates((current) =>
        new Map(current).set(index, {
          phase: "error",
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  };

  const handleFetchModels = async () => {
    setFetching(true);
    setFetchError(null);
    try {
      const res = await fetch("/api/models-config/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerName: storedProviderName || providerName.trim() || undefined,
          baseUrl: providerDraft.baseUrl?.trim(),
          api: providerDraft.api || "openai-completions",
          apiKey: providerDraft.apiKey === MASKED_API_KEY ? undefined : providerDraft.apiKey,
          auth: providerDraft.auth,
        }),
      });
      const data = await res.json().catch(() => null) as { models?: DiscoveredCandidate[]; code?: string; error?: string } | null;
      if (!res.ok || !Array.isArray(data?.models)) {
        setFetchError(formatApiError(data, "errors.discovery_invalid_response"));
        return;
      }
      if (data.models.length === 0) {
        setFetchError(t("modelsConfig.fetchEmpty"));
        return;
      }
      const existingIds = new Set(models.map((m) => m.id.trim()).filter(Boolean));
      setCandidates(data.models);
      setCandidateFilter("");
      setPicked(new Set(data.models.filter((c) => !existingIds.has(c.id)).map((c) => c.id)));
    } catch {
      setFetchError(t("errors.discovery_unavailable"));
    } finally {
      setFetching(false);
    }
  };

  const existingIds = useMemo(
    () => new Set(models.map((m) => m.id.trim()).filter(Boolean)),
    [models],
  );

  const visibleCandidates = useMemo(() => {
    if (!candidates) return [];
    const q = candidateFilter.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      (c) => c.id.toLowerCase().includes(q) || (c.name ?? "").toLowerCase().includes(q),
    );
  }, [candidates, candidateFilter]);

  const selectableVisible = useMemo(
    () => visibleCandidates.filter((c) => !existingIds.has(c.id)),
    [visibleCandidates, existingIds],
  );

  const allVisiblePicked =
    selectableVisible.length > 0 && selectableVisible.every((c) => picked.has(c.id));

  const toggleAllVisible = () => {
    setPicked((current) => {
      const next = new Set(current);
      if (allVisiblePicked) {
        for (const c of selectableVisible) next.delete(c.id);
      } else {
        for (const c of selectableVisible) next.add(c.id);
      }
      return next;
    });
  };

  const adoptPicked = () => {
    if (!candidates) return;
    const byId = new Map<string, ModelEntry>();
    for (const item of models) {
      const id = item.id.trim();
      if (id) byId.set(id, item);
    }
    const unnamedRows = models.filter((item) => !item.id.trim());
    for (const candidate of candidates) {
      if (!picked.has(candidate.id)) continue;
      if (byId.has(candidate.id)) continue;
      byId.set(candidate.id, {
        id: candidate.id,
        ...(candidate.name && candidate.name !== candidate.id ? { name: candidate.name } : {}),
        ...(candidate.contextWindow !== undefined ? { contextWindow: candidate.contextWindow } : {}),
        ...(candidate.maxTokens !== undefined ? { maxTokens: candidate.maxTokens } : {}),
      });
    }
    onChange([...byId.values(), ...unnamedRows]);
    setCandidates(null);
    setPicked(new Set());
  };

  return (
    <section className="dsh-model-catalog" aria-label={t("modelsConfig.modelsCatalogTitle")}>
      <div className="dsh-model-list-head">
        <span className="dsh-field-label" style={{ color: "var(--text)" }}>
          <span>{t("modelsConfig.modelsCatalogTitle")}</span>
          <span className="providers-count-badge">{models.length}</span>
        </span>
        <div className="dsh-model-head-actions">
          <button
            type="button"
            className="dsh-link-btn ui-focus-ring"
            disabled={disabled || fetching || !baseUrlOk || keyBlocked}
            title={!baseUrlOk ? t("modelsConfig.fetchNeedsBaseUrl") : undefined}
            onClick={() => void handleFetchModels()}
          >
            <Download size={12} aria-hidden="true" />
            <span>{fetching ? t("modelsConfig.fetchingModels") : t("modelsConfig.fetchModels")}</span>
          </button>
          <button
            type="button"
            className="dsh-link-btn ui-focus-ring"
            disabled={disabled}
            onClick={() => setCatalogOpen(true)}
          >
            <BookOpen size={12} aria-hidden="true" />
            <span>{t("modelsConfig.catalog")}</span>
          </button>
        </div>
      </div>

      {fetchError && <p className="dsh-error" role="alert">{fetchError}</p>}

      {models.length === 0 ? (
        <p className="dsh-model-empty">{t("modelsConfig.modelsListEmpty")}</p>
      ) : (
        <div className="dsh-model-list">
          {models.map((model, index) => {
            const isExpanded = expanded.has(index);
            const testState = testStates.get(index) ?? { phase: "idle" as const };
            const testSummary = (() => {
              if (testState.phase === "idle") return null;
              if (testState.phase === "testing") return t("modelsConfig.validatingConfig");
              const meta = [
                testState.latencyMs !== undefined ? `${testState.latencyMs}ms` : null,
                testState.status !== undefined ? `HTTP ${testState.status}` : null,
              ].filter(Boolean);
              if (testState.phase === "success") {
                return [t("modelsConfig.ok"), ...meta, testState.responseText || null].filter(Boolean).join(" · ");
              }
              return [t("modelsConfig.failed"), ...meta, testState.message].filter(Boolean).join(" · ");
            })();

            return (
              <div key={index} className="dsh-model-entry">
                <div className="dsh-model-row">
                  <input
                    className="dsh-input dsh-input--mono"
                    type="text"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={model.id}
                    placeholder={t("modelsConfig.modelIdPlaceholder")}
                    aria-label={`${t("modelsConfig.modelIdPlaceholder")} ${index + 1}`}
                    disabled={disabled}
                    onChange={(e) => patchModel(index, { id: e.target.value })}
                    onBlur={(e) => {
                      const trimmed = e.target.value.trim();
                      if (trimmed !== e.target.value) patchModel(index, { id: trimmed });
                    }}
                  />
                  <input
                    className="dsh-input"
                    type="text"
                    value={model.name ?? ""}
                    placeholder={t("modelsConfig.displayNamePlaceholder")}
                    aria-label={`${t("modelsConfig.name")} ${index + 1}`}
                    disabled={disabled}
                    onChange={(e) => patchModel(index, { name: e.target.value || undefined })}
                  />
                  <button
                    type="button"
                    className="dsh-icon-btn ui-focus-ring"
                    aria-label={`${t("modelsConfig.modelAdvancedToggle")} ${index + 1}`}
                    aria-expanded={isExpanded}
                    title={t("modelsConfig.modelAdvancedToggle")}
                    onClick={() => toggleExpanded(index)}
                  >
                    {isExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    className="dsh-icon-btn dsh-icon-btn--danger ui-focus-ring"
                    aria-label={t("modelsConfig.removeModelAria", { index: index + 1 })}
                    title={t("modelsConfig.remove")}
                    disabled={disabled}
                    onClick={() => handleRemoveModel(index)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>

                {isExpanded && (
                  <div className="dsh-model-advanced">
                    <div className="dsh-model-advanced-grid-2">
                      <label className="dsh-field">
                        <span className="dsh-field-label">{t("modelsConfig.contextWindowShort")}</span>
                        <input
                          className="dsh-input dsh-input--mono"
                          type="text"
                          inputMode="numeric"
                          value={getCapacityDisplay(model, index, "contextWindow")}
                          placeholder="256K"
                          aria-label={`${t("modelsConfig.contextWindowShort")} ${index + 1}`}
                          disabled={disabled}
                          onChange={(e) => setCapacity(index, "contextWindow", e.target.value)}
                          onBlur={() => settleCapacity(index, "contextWindow")}
                        />
                      </label>
                      <label className="dsh-field">
                        <span className="dsh-field-label">{t("modelsConfig.maxOutputTokens")}</span>
                        <input
                          className="dsh-input dsh-input--mono"
                          type="text"
                          inputMode="numeric"
                          value={getCapacityDisplay(model, index, "maxTokens")}
                          placeholder="32K"
                          aria-label={`${t("modelsConfig.maxOutputTokens")} ${index + 1}`}
                          disabled={disabled}
                          onChange={(e) => setCapacity(index, "maxTokens", e.target.value)}
                          onBlur={() => settleCapacity(index, "maxTokens")}
                        />
                      </label>
                    </div>

                    <label className="dsh-field">
                      <span className="dsh-field-label">{t("modelsConfig.apiOverride")}</span>
                      <ThemedSelect
                        className="dsh-themed-select"
                        value={model.api ?? ""}
                        aria-label={`${t("modelsConfig.apiOverride")} ${index + 1}`}
                        disabled={disabled}
                        onChange={(next) => patchModel(index, { api: next || undefined })}
                        options={[
                          { value: "", label: t("modelsConfig.inheritNone") },
                          ...apiOptions().map((opt) => ({ value: opt, label: opt })),
                        ]}
                      />
                    </label>

                    <div className="dsh-model-checks">
                      <FormCheck
                        label={t("modelsConfig.reasoningThinking")}
                        checked={model.reasoning ?? false}
                        disabled={disabled}
                        onChange={(v) => patchModel(index, { reasoning: v || undefined })}
                      />
                      <FormCheck
                        label={t("modelsConfig.imageInput")}
                        checked={model.input?.includes("image") ?? false}
                        disabled={disabled}
                        onChange={(v) => patchModel(index, { input: v ? ["text", "image"] : undefined })}
                      />
                    </div>

                    {model.reasoning && (
                      <div className="dsh-field" style={{ paddingTop: 4 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <span className="dsh-field-label">
                            <Sparkles size={11} aria-hidden="true" />
                            <span>{t("modelsConfig.thinkingLevels")}</span>
                          </span>
                          {model.thinking && (
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() => patchModel(index, { thinking: undefined })}
                              className="dsh-link-btn ui-focus-ring"
                              style={{ height: 24, fontSize: 10.5 }}
                            >
                              <RefreshCw size={10} aria-hidden="true" />
                              <span>{t("modelsConfig.resetToAuto")}</span>
                            </button>
                          )}
                        </div>
                        <ThinkingEditor
                          value={model.thinking}
                          disabled={disabled}
                          onChange={(v) => patchModel(index, { thinking: v })}
                        />
                      </div>
                    )}

                    <div className="dsh-field">
                      <span className="dsh-field-label">{t("modelsConfig.costPerMillion")}</span>
                      <div className="dsh-model-advanced-grid-4">
                        {(["input", "output", "cacheRead", "cacheWrite"] as const).map((k) => (
                          <label key={k} className="dsh-field">
                            <span className="dsh-hint">{t(COST_LABEL_KEYS[k])}</span>
                            <input
                              className="dsh-input dsh-input--mono"
                              type="number"
                              step="any"
                              min="0"
                              placeholder="0"
                              disabled={disabled}
                              value={model.cost?.[k] !== undefined ? String(model.cost[k]) : ""}
                              onChange={(e) => setCostField(index, k, e.target.value)}
                            />
                          </label>
                        ))}
                      </div>
                    </div>

                    <div className="dsh-model-test-bar">
                      <button
                        type="button"
                        onClick={() => void handleTestModel(index)}
                        disabled={disabled || !model.id.trim() || testState.phase === "testing"}
                        title={t("modelsConfig.testTitle")}
                        className="dsh-btn-secondary dsh-btn--sm ui-focus-ring"
                      >
                        {testState.phase === "success" && <CheckIcon size={12} aria-hidden="true" />}
                        <span>
                          {testState.phase === "testing"
                            ? t("modelsConfig.testing")
                            : testState.phase === "success"
                              ? t("modelsConfig.ok")
                              : t("modelsConfig.test")}
                        </span>
                      </button>
                      {testSummary && (
                        <span
                          className={testState.phase === "error" ? "dsh-error" : "dsh-hint"}
                          style={{ overflowWrap: "anywhere", flex: "1 1 180px", textAlign: "right" }}
                        >
                          {testSummary}
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <button
        type="button"
        className="dsh-add-model-btn ui-focus-ring"
        disabled={disabled}
        onClick={() => onChange([...models, { id: "" }])}
      >
        <Plus size={12} aria-hidden="true" />
        <span>{t("modelsConfig.addModelButton")}</span>
      </button>

      <Dialog open={candidates !== null} onOpenChange={(open) => { if (!open) setCandidates(null); }}>
        <DialogContent
          ariaLabel={t("modelsConfig.fetchTitle")}
          initialFocus={mobile ? listRef : undefined}
          style={{
            width: 520,
            maxWidth: "calc(100vw - 24px)",
            maxHeight: "calc((82dvh / var(--ui-scale, 1)) - 24px)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
        >
          <DialogTitle style={{ margin: "0 0 4px", fontSize: 15 }}>{t("modelsConfig.fetchTitle")}</DialogTitle>
          <p className="dsh-hint" style={{ marginBottom: 12 }}>{t("modelsConfig.fetchDescription")}</p>
          <div className="dsh-candidate-toolbar">
            <div className="providers-search-box" style={{ maxWidth: "none", flex: "1 1 200px" }}>
              <Search size={13} aria-hidden="true" className="providers-search-icon" />
              <input
                type="text"
                value={candidateFilter}
                onChange={(e) => setCandidateFilter(e.target.value)}
                placeholder={t("modelsConfig.fetchFilterPlaceholder")}
                className="providers-search-input ui-focus-ring"
              />
            </div>
            <button
              type="button"
              className="dsh-link-btn ui-focus-ring"
              onClick={toggleAllVisible}
              disabled={selectableVisible.length === 0}
            >
              {t(allVisiblePicked ? "modelsConfig.fetchDeselectAll" : "modelsConfig.fetchSelectAll")}
            </button>
          </div>
          <ul className="dsh-candidate-list" ref={listRef} tabIndex={-1}>
            {visibleCandidates.map((candidate) => {
              const alreadyAdded = existingIds.has(candidate.id);
              return (
                <li key={candidate.id}>
                  <label className="dsh-candidate-row">
                    <input
                      type="checkbox"
                      checked={alreadyAdded || picked.has(candidate.id)}
                      disabled={alreadyAdded}
                      onChange={() => {
                        if (alreadyAdded) return;
                        setPicked((current) => {
                          const next = new Set(current);
                          if (!next.delete(candidate.id)) next.add(candidate.id);
                          return next;
                        });
                      }}
                    />
                    <span className="dsh-candidate-id">{candidate.id}</span>
                    {alreadyAdded && <span className="dsh-provider-tag">{t("modelsConfig.alreadyAdded")}</span>}
                    {candidate.contextWindow !== undefined && (
                      <span className="dsh-candidate-meta">{formatCapacity(candidate.contextWindow)}</span>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
          <div className="dsh-editor-actions" style={{ marginTop: 14 }}>
            <button type="button" className="dsh-btn-secondary ui-focus-ring" onClick={() => setCandidates(null)}>
              {t("modelsConfig.cancel")}
            </button>
            <button
              type="button"
              className="dsh-btn-primary ui-focus-ring"
              disabled={picked.size === 0}
              onClick={adoptPicked}
            >
              {t("modelsConfig.fetchAdopt", { count: picked.size })}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {catalogOpen && (
        <ModelCatalogPicker
          open
          providerName={providerName}
          providerBaseUrl={providerDraft.baseUrl ?? ""}
          existingIds={existingIds}
          onAdd={(model, baseUrl) => {
            onChange([...models, model]);
            if (baseUrl && !(providerDraft.baseUrl ?? "").trim()) {
              onApplyBaseUrl?.(baseUrl);
            }
            setCatalogOpen(false);
          }}
          onClose={() => setCatalogOpen(false)}
        />
      )}
    </section>
  );
}

function CustomProviderEditorCard({
  initialName,
  initialProvider,
  takenNames,
  disabled,
  onPersist,
  onCancel,
  onSaved,
}: {
  initialName: string;
  initialProvider: ProviderEntry;
  takenNames: readonly string[];
  disabled: boolean;
  onPersist: (nextName: string, nextProvider: ProviderEntry) => Promise<CustomProvidersPersistResult>;
  onCancel: () => void;
  onSaved: (finalName: string) => void;
}) {
  const { t } = useI18n();
  const keyInputId = useId();
  const routeInputId = useId();
  const [route, setRoute] = useState(initialName);
  const [baseUrl, setBaseUrl] = useState(initialProvider.baseUrl ?? "");
  const [api, setApi] = useState(initialProvider.api ?? "openai-completions");
  const [noAuth, setNoAuth] = useState(initialProvider.auth === "none");
  const [keyDraft, setKeyDraft] = useState("");
  const [models, setModels] = useState<ModelEntry[]>(() =>
    (initialProvider.models ?? []).map((m) => ({ ...m })),
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const hadStoredKey = Boolean(initialProvider.apiKey) && initialProvider.auth !== "none";
  const trimmedRoute = route.trim();
  const routeInvalid = trimmedRoute.length > 0 && !CUSTOM_PROVIDER_ID_PATTERN.test(trimmedRoute);
  const routeTaken = trimmedRoute !== initialName && takenNames.includes(trimmedRoute);
  const baseUrlOk = validateBaseUrl(baseUrl);
  const keyFailure = noAuth ? undefined : validateApiKeyDraft(keyDraft);
  const modelFailure = validateCustomModels(models);
  const needsKey = models.length > 0 && !noAuth && !hadStoredKey && keyDraft.trim().length === 0;

  const ready =
    trimmedRoute.length > 0 &&
    !routeInvalid &&
    !routeTaken &&
    baseUrlOk &&
    keyFailure === undefined &&
    modelFailure === undefined &&
    !needsKey;

  const blockedHint = (() => {
    if (failure || ready || keyFailure || routeInvalid || routeTaken || trimmedRoute.length === 0) return null;
    if (!baseUrlOk) return baseUrl.trim() ? t("modelsConfig.errorUrlInvalid") : t("modelsConfig.customNeedsBaseUrl");
    if (needsKey) return t("modelsConfig.errorApiKeyRequired");
    if (modelFailure) {
      return t("modelsConfig.modelRowError", {
        index: modelFailure.index + 1,
        error: t(`modelsConfig.${modelFailure.key}`),
      });
    }
    return null;
  })();

  const applyPreset = (preset: EndpointPreset) => {
    setBaseUrl(preset.baseUrl);
    setApi(preset.api ?? "openai-completions");
    if (preset.auth === "none") setNoAuth(true);
    else if (preset.auth === "apiKey") setNoAuth(false);
  };

  const draftForChild: ProviderEntry = {
    ...initialProvider,
    baseUrl: baseUrl.trim(),
    api,
    auth: noAuth ? "none" : initialProvider.auth === "oauth" ? "oauth" : undefined,
    apiKey: noAuth ? undefined : (keyDraft.trim() || (hadStoredKey ? MASKED_API_KEY : undefined)),
  };

  const handleSave = async () => {
    if (!ready || busy || disabled) return;
    setBusy(true);
    setFailure(null);
    try {
      const nextProvider: ProviderEntry = { ...initialProvider };
      nextProvider.baseUrl = baseUrl.trim();
      nextProvider.api = api;
      if (noAuth) {
        nextProvider.auth = "none";
        delete nextProvider.apiKey;
      } else {
        if (nextProvider.auth === "none") delete nextProvider.auth;
        if (keyDraft.trim()) nextProvider.apiKey = keyDraft.trim();
        else if (hadStoredKey) nextProvider.apiKey = initialProvider.apiKey ?? MASKED_API_KEY;
        else delete nextProvider.apiKey;
      }
      const cleaned = models.map(cleanModelForSave);
      if (cleaned.length > 0) nextProvider.models = cleaned;
      else delete nextProvider.models;

      const res = await onPersist(trimmedRoute, nextProvider);
      if (!res.ok) {
        setFailure(res.error ?? t("modelsConfig.saveErrorTitle"));
        return;
      }
      onSaved(trimmedRoute);
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dsh-editor">
      <div className="dsh-editor-header">
        <div className="dsh-editor-title-row">
          <span className="dsh-editor-title">{trimmedRoute || initialName}</span>
          {trimmedRoute !== initialName && (
            <span className="dsh-editor-route">{initialName}</span>
          )}
        </div>
      </div>

      {!noAuth && (
        <div className="dsh-field">
          <label className="dsh-field-label" htmlFor={keyInputId}>{t("modelsConfig.apiKey")}</label>
          <SecretInput
            id={keyInputId}
            value={keyDraft}
            onChange={setKeyDraft}
            placeholder={
              hadStoredKey
                ? t("modelsConfig.keyStoredPlaceholder")
                : t(isEmbeddedCore() ? "modelsConfig.apiKey" : "modelsConfig.apiKeyPlaceholder")
            }
            invalid={keyFailure !== undefined}
            disabled={disabled || busy}
            showLabel={t("modelsConfig.showApiKey")}
            hideLabel={t("modelsConfig.hideApiKey")}
            selectAllOnFocus
          />
          {keyFailure ? (
            <p className="dsh-error">{t(`modelsConfig.${keyFailure}`)}</p>
          ) : (
            <p className="dsh-hint"><CodeText text={t(isEmbeddedCore() ? "modelsConfig.deviceKeyHint" : "modelsConfig.apiKeyHint")} /></p>
          )}
        </div>
      )}

      <FormCheck
        label={t("modelsConfig.noApiKeyRequired")}
        checked={noAuth}
        disabled={disabled || busy}
        onChange={(checked) => setNoAuth(checked)}
      />

      <details className="dsh-customized" open>
        <summary className="dsh-customized-summary">{t("modelsConfig.customizedSettings")}</summary>
        <div className="dsh-customized-body">
          <EndpointPresets baseUrl={baseUrl} disabled={disabled || busy} onSelect={applyPreset} />

          <div className="dsh-field">
            <label className="dsh-field-label" htmlFor={routeInputId}>{t("modelsConfig.providerId")}</label>
            <input
              id={routeInputId}
              type="text"
              className="dsh-input dsh-input--mono"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={route}
              placeholder="acme-gateway"
              disabled={disabled || busy}
              onChange={(e) => setRoute(e.target.value)}
            />
            {routeInvalid || routeTaken ? (
              <p className="dsh-error">
                {t(routeInvalid ? "modelsConfig.providerIdInvalid" : "modelsConfig.providerIdTaken")}
              </p>
            ) : (
              <p className="dsh-hint">{t("modelsConfig.providerIdHint")}</p>
            )}
          </div>

          <label className="dsh-field">
            <span className="dsh-field-label">{t("modelsConfig.baseUrl")}</span>
            <input
              type="text"
              className="dsh-input dsh-input--mono"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={baseUrl}
              placeholder="https://gateway.example/v1"
              disabled={disabled || busy}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </label>

          <label className="dsh-field">
            <span className="dsh-field-label">{t("modelsConfig.apiProtocol")}</span>
            <ThemedSelect
              className="dsh-themed-select"
              aria-label={t("modelsConfig.apiProtocol")}
              value={api}
              disabled={disabled || busy}
              onChange={(next) => setApi(next)}
              options={apiOptions().map((opt) => ({ value: opt, label: opt }))}
            />
          </label>

          <CustomModelListEditor
            providerName={trimmedRoute}
            storedProviderName={initialName}
            providerDraft={draftForChild}
            models={models}
            disabled={disabled || busy}
            onChange={setModels}
            onApplyBaseUrl={(url) => { if (!baseUrl.trim()) setBaseUrl(url); }}
          />
        </div>
      </details>

      {failure && <p className="dsh-error">{failure}</p>}
      {blockedHint && <p className="dsh-hint">{blockedHint}</p>}

      <div className="dsh-editor-actions">
        <button
          type="button"
          className="dsh-btn-secondary ui-focus-ring"
          disabled={busy}
          onClick={onCancel}
        >
          {t("modelsConfig.cancel")}
        </button>
        <button
          type="button"
          className="dsh-btn-primary ui-focus-ring"
          disabled={disabled || busy || !ready}
          onClick={() => void handleSave()}
        >
          {busy ? t("modelsConfig.saving") : t("modelsConfig.save")}
        </button>
      </div>
    </div>
  );
}

function CustomProviderCreateCard({
  takenNames,
  initialPreset,
  disabled,
  onCreate,
  onCancel,
}: {
  takenNames: readonly string[];
  initialPreset?: CreatePreset | null;
  disabled: boolean;
  onCreate: (name: string, provider: ProviderEntry) => Promise<CustomProvidersPersistResult>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const keyInputId = useId();
  const routeInputId = useId();
  const [route, setRoute] = useState(initialPreset?.route ?? "");
  const [baseUrl, setBaseUrl] = useState(initialPreset?.baseUrl ?? "");
  const [api, setApi] = useState(initialPreset?.api ?? "openai-completions");
  const [noAuth, setNoAuth] = useState(initialPreset?.auth === "none");
  const [keyDraft, setKeyDraft] = useState("");
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const trimmedRoute = route.trim();
  const routeInvalid = trimmedRoute.length > 0 && !CUSTOM_PROVIDER_ID_PATTERN.test(trimmedRoute);
  const routeTaken = trimmedRoute.length > 0 && takenNames.includes(trimmedRoute);
  const baseUrlOk = validateBaseUrl(baseUrl);
  const keyFailure = noAuth ? undefined : validateApiKeyDraft(keyDraft);
  const modelFailure = validateCustomModels(models);
  const needsKey = !noAuth && keyDraft.trim().length === 0;

  const ready =
    trimmedRoute.length > 0 &&
    !routeInvalid &&
    !routeTaken &&
    baseUrlOk &&
    keyFailure === undefined &&
    models.length > 0 &&
    modelFailure === undefined &&
    !needsKey;

  const blockedHint = (() => {
    if (failure || ready || keyFailure || routeInvalid || routeTaken || trimmedRoute.length === 0) return null;
    if (!baseUrlOk) return baseUrl.trim() ? t("modelsConfig.errorUrlInvalid") : t("modelsConfig.customNeedsBaseUrl");
    if (needsKey) return t("modelsConfig.errorApiKeyRequired");
    if (models.length === 0) return t("modelsConfig.customNeedsModels");
    if (modelFailure) {
      return t("modelsConfig.modelRowError", {
        index: modelFailure.index + 1,
        error: t(`modelsConfig.${modelFailure.key}`),
      });
    }
    return null;
  })();

  const applyPreset = (preset: EndpointPreset) => {
    setBaseUrl(preset.baseUrl);
    setApi(preset.api ?? "openai-completions");
    if (preset.auth === "none") setNoAuth(true);
    else if (preset.auth === "apiKey") setNoAuth(false);
    if (!route.trim()) {
      const base = presetRouteSuggestion(preset);
      let candidate = base;
      let idx = 1;
      while (takenNames.includes(candidate)) candidate = `${base}-${++idx}`;
      setRoute(candidate);
    }
  };

  const draftForChild: ProviderEntry = {
    baseUrl: baseUrl.trim(),
    api,
    auth: noAuth ? "none" : undefined,
    apiKey: noAuth ? undefined : (keyDraft.trim() || undefined),
  };

  const handleCreate = async () => {
    if (!ready || busy || disabled) return;
    setBusy(true);
    setFailure(null);
    try {
      const nextProvider: ProviderEntry = {
        baseUrl: baseUrl.trim(),
        api,
        ...(noAuth ? { auth: "none" } : { apiKey: keyDraft.trim() }),
        models: models.map(cleanModelForSave),
      };
      const res = await onCreate(trimmedRoute, nextProvider);
      if (!res.ok) {
        setFailure(res.error ?? t("modelsConfig.saveErrorTitle"));
      }
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dsh-add-card">
      <div className="dsh-editor-header">
        <span className="dsh-editor-title">{t("modelsConfig.customProviderTitle")}</span>
        <EndpointPresets baseUrl={baseUrl} disabled={disabled || busy} onSelect={applyPreset} />
      </div>

      <div className="dsh-field">
        <label className="dsh-field-label" htmlFor={routeInputId}>{t("modelsConfig.providerId")}</label>
        <input
          id={routeInputId}
          type="text"
          className="dsh-input dsh-input--mono"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={route}
          placeholder="acme-gateway"
          disabled={disabled || busy}
          onChange={(e) => setRoute(e.target.value)}
        />
        {routeInvalid || routeTaken ? (
          <p className="dsh-error">
            {t(routeInvalid ? "modelsConfig.providerIdInvalid" : "modelsConfig.providerIdTaken")}
          </p>
        ) : (
          <p className="dsh-hint">{t("modelsConfig.providerIdHint")}</p>
        )}
      </div>

      <label className="dsh-field">
        <span className="dsh-field-label">{t("modelsConfig.baseUrl")}</span>
        <input
          type="text"
          className="dsh-input dsh-input--mono"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={baseUrl}
          placeholder="https://gateway.example/v1"
          disabled={disabled || busy}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
      </label>

      <label className="dsh-field">
        <span className="dsh-field-label">{t("modelsConfig.apiProtocol")}</span>
        <ThemedSelect
          className="dsh-themed-select"
          aria-label={t("modelsConfig.apiProtocol")}
          value={api}
          disabled={disabled || busy}
          onChange={(next) => setApi(next)}
          options={apiOptions().map((opt) => ({ value: opt, label: opt }))}
        />
      </label>

      {!noAuth && (
        <div className="dsh-field">
          <label className="dsh-field-label" htmlFor={keyInputId}>{t("modelsConfig.apiKey")}</label>
          <SecretInput
            id={keyInputId}
            value={keyDraft}
            onChange={setKeyDraft}
            placeholder={t(isEmbeddedCore() ? "modelsConfig.apiKey" : "modelsConfig.apiKeyPlaceholder")}
            invalid={keyFailure !== undefined}
            disabled={disabled || busy}
            showLabel={t("modelsConfig.showApiKey")}
            hideLabel={t("modelsConfig.hideApiKey")}
            selectAllOnFocus
          />
          {keyFailure ? (
            <p className="dsh-error">{t(`modelsConfig.${keyFailure}`)}</p>
          ) : (
            <p className="dsh-hint"><CodeText text={t(isEmbeddedCore() ? "modelsConfig.deviceKeyHint" : "modelsConfig.apiKeyHint")} /></p>
          )}
        </div>
      )}

      <FormCheck
        label={t("modelsConfig.noApiKeyRequired")}
        checked={noAuth}
        disabled={disabled || busy}
        onChange={(checked) => setNoAuth(checked)}
      />

      <CustomModelListEditor
        providerName={trimmedRoute}
        providerDraft={draftForChild}
        models={models}
        disabled={disabled || busy}
        onChange={setModels}
        onApplyBaseUrl={(url) => { if (!baseUrl.trim()) setBaseUrl(url); }}
      />

      {failure && <p className="dsh-error">{failure}</p>}
      {blockedHint && <p className="dsh-hint">{blockedHint}</p>}

      <div className="dsh-editor-actions">
        <button
          type="button"
          className="dsh-btn-secondary ui-focus-ring"
          disabled={busy}
          onClick={onCancel}
        >
          {t("modelsConfig.cancel")}
        </button>
        <button
          type="button"
          className="dsh-btn-primary ui-focus-ring"
          disabled={disabled || busy || !ready}
          onClick={() => void handleCreate()}
        >
          {busy ? t("modelsConfig.creatingProvider") : t("modelsConfig.createProvider")}
        </button>
      </div>
    </div>
  );
}

/** DSH-styled Custom Providers section with outlined cards, inline editor, creation flow, and atomic per-action save. */
export function CustomProvidersSection({
  config,
  runtimeModelsByProvider,
  createSignal = 0,
  readOnly = false,
  onPersistConfig,
}: CustomProvidersSectionProps) {
  const { t, tn } = useI18n();
  const [editingName, setEditingName] = useState<string | null>(null);
  const [creatingPreset, setCreatingPreset] = useState<CreatePreset | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const providers = useMemo(() => Object.entries(config.providers ?? {}), [config.providers]);
  const takenNames = useMemo(() => providers.map(([name]) => name), [providers]);

  useEffect(() => {
    if (createSignal <= 0) return;
    setEditingName(null);
    setCreatingPreset(null);
    setCreating(true);
    setSavedNotice(null);
  }, [createSignal]);

  const handlePersistEdit = useCallback(
    async (originalName: string, nextName: string, nextProvider: ProviderEntry) => {
      const entries = Object.entries(config.providers ?? {});
      const idx = entries.findIndex(([key]) => key === originalName);
      if (idx === -1) {
        return onPersistConfig({
          ...config,
          providers: { ...(config.providers ?? {}), [nextName]: nextProvider },
        });
      }
      entries[idx] = [nextName, nextProvider];
      return onPersistConfig({
        ...config,
        providers: Object.fromEntries(entries),
      });
    },
    [config, onPersistConfig],
  );

  const handlePersistCreate = useCallback(
    async (name: string, nextProvider: ProviderEntry) => {
      const result = await onPersistConfig({
        ...config,
        providers: { ...(config.providers ?? {}), [name]: nextProvider },
      });
      if (result.ok) {
        setCreating(false);
        setCreatingPreset(null);
        setSavedNotice(t("modelsConfig.savedProviderNotice", { provider: name }));
      }
      return result;
    },
    [config, onPersistConfig, t],
  );

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const nextProviders = { ...(config.providers ?? {}) };
      delete nextProviders[deleteTarget];
      const result = await onPersistConfig({ ...config, providers: nextProviders });
      if (!result.ok) {
        setDeleteError(result.error ?? t("modelsConfig.saveErrorTitle"));
        return;
      }
      if (editingName === deleteTarget) setEditingName(null);
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="providers-section-stack providers-section-stack--spacious">
      <div className="providers-custom-header">
        <div className="providers-custom-header-copy">
          <div className="providers-custom-title">{t(isEmbeddedCore() ? "modelsConfig.deviceProviders" : "modelsConfig.customProviders")}</div>
          <div className="providers-custom-desc">
            <CodeText text={t(isEmbeddedCore() ? "modelsConfig.deviceProvidersDesc" : "modelsConfig.customProvidersDesc")} />
          </div>
        </div>
      </div>

      {savedNotice && (
        <SettingsStatusStrip tone="success">
          <span role="status" aria-live="polite">{savedNotice}</span>
        </SettingsStatusStrip>
      )}

      {providers.length > 0 && (
        <ul className="dsh-provider-rows">
          {providers.map(([pName, pData]) => {
            const isOpen = !creating && editingName === pName;
            const configured = pData.models ?? [];
            const configuredIds = new Set(configured.map((m) => m.id));
            const discovered = (runtimeModelsByProvider[pName] ?? []).filter((m) => !configuredIds.has(m.id));
            const previewIds = [
              ...configured.map((m) => m.id),
              ...discovered.map((m) => m.id),
            ];
            const isNoAuth = pData.auth === "none";
            const hasKey = !isNoAuth && Boolean(pData.apiKey);
            const dotClass = isNoAuth
              ? "dsh-cred-dot--none"
              : hasKey
                ? "dsh-cred-dot--ok"
                : "dsh-cred-dot--missing";
            const dotLabel = isNoAuth
              ? t("modelsConfig.credentialNoAuthDot")
              : hasKey
                ? t("modelsConfig.credentialConfiguredDot")
                : t("modelsConfig.credentialMissingDot");
            const metaParts = [
              pData.baseUrl || t("modelsConfig.defaultEndpoint"),
              pData.api || "openai-completions",
              configured.length > 0 ? tn("modelsConfig.modelCount", configured.length, { count: configured.length }) : null,
            ].filter(Boolean);

            return (
              <li key={pName} className="dsh-provider-row-card">
                <div className="dsh-provider-row-head">
                  <div className="dsh-provider-identity">
                    <ProviderIcon id={pName} size={22} />
                    <div className="dsh-provider-identity-text">
                      <div className="dsh-provider-title-line">
                        <span className="dsh-provider-name">{pName}</span>
                        <span className="dsh-provider-tag">{t("modelsConfig.customTag")}</span>
                        <span
                          className={`dsh-cred-dot ${dotClass}`}
                          role="img"
                          aria-label={dotLabel}
                          title={dotLabel}
                        />
                      </div>
                      <div className="dsh-provider-meta">{metaParts.join(" · ")}</div>
                    </div>
                  </div>
                  <div className="dsh-provider-row-actions">
                    <button
                      type="button"
                      className="dsh-btn-secondary dsh-btn--sm ui-focus-ring"
                      aria-label={t("modelsConfig.editProviderAria", { provider: pName })}
                      onClick={() => {
                        setSavedNotice(null);
                        setCreating(false);
                        setCreatingPreset(null);
                        setEditingName(isOpen ? null : pName);
                      }}
                    >
                      {t("modelsConfig.edit")}
                    </button>
                    <button
                      type="button"
                      className="dsh-btn-danger dsh-btn--sm ui-focus-ring"
                      aria-label={t("modelsConfig.deleteProviderAria", { provider: pName })}
                      disabled={readOnly}
                      onClick={() => {
                        setSavedNotice(null);
                        setDeleteError(null);
                        setDeleteTarget(pName);
                      }}
                    >
                      {t("modelsConfig.delete")}
                    </button>
                  </div>
                </div>

                {!isOpen && previewIds.length > 0 && (
                  <div className="dsh-provider-preview-chips">
                    {previewIds.slice(0, 6).map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setSavedNotice(null);
                          setCreating(false);
                          setCreatingPreset(null);
                          setEditingName(pName);
                        }}
                        className="providers-custom-chip-btn ui-focus-ring"
                      >
                        <span>{id}</span>
                      </button>
                    ))}
                    {previewIds.length > 6 && (
                      <span className="providers-more-count">
                        {t("modelsConfig.moreModels", { count: previewIds.length - 6 })}
                      </span>
                    )}
                  </div>
                )}

                {isOpen && (
                  <CustomProviderEditorCard
                    key={pName}
                    initialName={pName}
                    initialProvider={pData}
                    takenNames={takenNames}
                    disabled={readOnly}
                    onPersist={(nextName, nextProvider) => handlePersistEdit(pName, nextName, nextProvider)}
                    onCancel={() => setEditingName(null)}
                    onSaved={(finalName) => {
                      setEditingName(null);
                      setSavedNotice(t("modelsConfig.savedProviderNotice", { provider: finalName }));
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="dsh-add-block">
        {creating ? (
          <CustomProviderCreateCard
            key={`${creatingPreset?.route ?? "blank"}-${createSignal}`}
            takenNames={takenNames}
            initialPreset={creatingPreset}
            disabled={readOnly}
            onCreate={handlePersistCreate}
            onCancel={() => {
              setCreating(false);
              setCreatingPreset(null);
            }}
          />
        ) : (
          <div className="dsh-add-actions">
            <button
              type="button"
              className="dsh-add-dashed-btn ui-focus-ring"
              disabled={readOnly}
              onClick={() => {
                setSavedNotice(null);
                setEditingName(null);
                setCreatingPreset(null);
                setCreating(true);
              }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>{t("modelsConfig.addCustomProvider")}</span>
            </button>
            {!config.providers?.ollama && (
              <button
                type="button"
                className="dsh-add-dashed-btn ui-focus-ring"
                disabled={readOnly}
                onClick={() => {
                  setSavedNotice(null);
                  setEditingName(null);
                  setCreatingPreset({
                    route: "ollama",
                    baseUrl: "http://localhost:11434/v1",
                    api: "openai-completions",
                    auth: "none",
                  });
                  setCreating(true);
                }}
              >
                <Plus size={14} aria-hidden="true" />
                <span>{t("modelsConfig.addOllamaPreset")}</span>
              </button>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
        title={deleteTarget ? t("modelsConfig.deleteProviderTitle", { name: deleteTarget }) : ""}
        description={(
          <>
            {deleteTarget ? t("modelsConfig.deleteProviderBody", { name: deleteTarget }) : ""}
            {deleteError && <p className="dsh-error" style={{ marginTop: 8 }}>{deleteError}</p>}
          </>
        )}
        confirmLabel={t("modelsConfig.delete")}
        cancelLabel={t("modelsConfig.cancel")}
        danger
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
