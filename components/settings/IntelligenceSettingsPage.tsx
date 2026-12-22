"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { ThemedSelect } from "@/components/ui/primitives";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { COMPACTION_METHODS, DEFAULT_COMPACTION_METHOD_ORDER, type CompactionMethod } from "@/lib/compaction-methods";
import { useI18n } from "@/lib/i18n";
import { NATIVE_MODEL_ROLES, type RuntimeModelEntry } from "../ModelsConfig-types";
import {
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSegmented,
  type EnhancedChildProps,
  type NativeSettings,
} from "./SettingsPrimitives";

type MemoryBackend = NonNullable<NonNullable<NativeSettings["memory"]>["backend"]>;
type MemoryScope = NonNullable<NonNullable<NativeSettings["mnemopi"]>["scoping"]>;
type RetryAttempts = "0" | "1" | "2" | "3" | "4" | "5";
type FallbackRevertPolicy = "cooldown-expiry" | "never";

const RETRY_ATTEMPTS: readonly RetryAttempts[] = ["0", "1", "2", "3", "4", "5"];

/** Mirrors omp's ordered multi-select (`compaction.methodOrder`): checked methods run in
 * their numbered order, unchecked ones are skipped; none checked disables automatic compaction. */
function CompactionMethodOrder({
  value,
  onChange,
  ...aria
}: {
  value: readonly CompactionMethod[];
  onChange: (next: CompactionMethod[]) => void;
} & EnhancedChildProps) {
  const { t } = useI18n();
  const groupRef = useRef<HTMLDivElement>(null);
  // The moved row is re-inserted in the DOM once the save lands, which drops focus.
  const refocusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!refocusRef.current) return;
    groupRef.current?.querySelector<HTMLButtonElement>(`[data-move="${refocusRef.current}"]`)?.focus();
    refocusRef.current = null;
  }, [value]);

  const rows = [...value, ...COMPACTION_METHODS.filter((method) => !value.includes(method))];
  const move = (method: CompactionMethod, delta: -1 | 1) => {
    const index = value.indexOf(method);
    if (index === -1 || !value[index + delta]) return;
    const next = [...value];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    refocusRef.current = `${method}:${delta}`;
    onChange(next);
  };

  return (
    <div ref={groupRef} role="group" className="compaction-method-order" {...aria}>
      {rows.map((method) => {
        const position = value.indexOf(method);
        const label = t(`settingsConfig.compactionMethod.${method}`);
        const description = t(`settingsConfig.compactionMethod.${method}Desc`);
        const descId = `compaction-method-desc-${method}`;
        const moveButton = (delta: -1 | 1) => {
          const name = t(
            delta < 0 ? "settingsConfig.moveCompactionMethodUp" : "settingsConfig.moveCompactionMethodDown",
            { method: label },
          );
          const unavailable = position === -1 || !value[position + delta];
          return (
            <button
              type="button"
              data-move={`${method}:${delta}`}
              aria-disabled={unavailable}
              onClick={() => move(method, delta)}
              title={name}
              aria-label={name}
              className="ui-focus-ring"
            >
              {delta < 0 ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
            </button>
          );
        };
        return (
          <div key={method} title={description} className="compaction-method-row" data-selected={position !== -1}>
            <label>
              <input
                type="checkbox"
                checked={position !== -1}
                aria-label={
                  position === -1
                    ? label
                    : t("settingsConfig.compactionMethodPosition", { method: label, position: position + 1 })
                }
                aria-describedby={descId}
                onChange={(event) =>
                  onChange(event.target.checked ? [...value, method] : value.filter((item) => item !== method))
                }
              />
              <span aria-hidden="true" className="compaction-method-position">
                {position === -1 ? "" : `${position + 1}.`}
              </span>
              <span>{label}</span>
              <span id={descId} hidden>
                {description}
              </span>
            </label>
            {moveButton(-1)}
            {moveButton(1)}
          </div>
        );
      })}
      <span role="status" className="settings-card-desc">
        {value.length === 0 ? t("settingsConfig.compactionMethodsNone") : ""}
      </span>
    </div>
  );
}

export function IntelligenceSettingsPage({
  nativeSettings,
  patchSection,
  embedded = false,
  models: providedModels,
}: {
  nativeSettings: NativeSettings | null;
  patchSection: <K extends keyof NativeSettings>(key: K, patch: Partial<NonNullable<NativeSettings[K]>>) => void;
  embedded?: boolean;
  models?: RuntimeModelEntry[];
}) {
  const { t } = useI18n();
  const compactionEnabled = nativeSettings?.compaction?.enabled ?? true;
  const memoryBackend: MemoryBackend = nativeSettings?.memory?.backend ?? "mnemopi";
  const autoLearnEnabled = nativeSettings?.autolearn?.enabled ?? true;
  const memoryScope: MemoryScope = nativeSettings?.mnemopi?.scoping ?? "per-project";
  const retryEnabled = nativeSettings?.retry?.enabled ?? true;
  const modelFallbackEnabled = nativeSettings?.retry?.modelFallback ?? false;
  const fallbackRevertPolicy: FallbackRevertPolicy = nativeSettings?.retry?.fallbackRevertPolicy ?? "cooldown-expiry";
  const fallbackChains = useMemo(() => nativeSettings?.retry?.fallbackChains ?? {}, [nativeSettings?.retry?.fallbackChains]);
  const totalChainEntries = useMemo(
    () => Object.values(fallbackChains).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0),
    [fallbackChains],
  );
  const maxRetriesRaw = String(nativeSettings?.retry?.maxRetries ?? 2);
  const maxRetries: RetryAttempts = RETRY_ATTEMPTS.includes(maxRetriesRaw as RetryAttempts)
    ? (maxRetriesRaw as RetryAttempts)
    : "2";
  const isMnemopi = memoryBackend === "mnemopi";

  const [fallbackRole, setFallbackRole] = useState("default");
  const [candidate, setCandidate] = useState("");
  const [candidateEffort, setCandidateEffort] = useState("");
  const [loadedModels, setLoadedModels] = useState<RuntimeModelEntry[] | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);

  const models = useMemo(() => providedModels ?? loadedModels ?? [], [providedModels, loadedModels]);
  const activeChain = fallbackChains[fallbackRole] ?? [];
  const modelOptions = useMemo(() => models.map((model) => `${model.provider}/${model.id}`), [models]);
  const candidateModel = useMemo(
    () => models.find((model) => `${model.provider}/${model.id}` === candidate),
    [candidate, models],
  );
  const candidateSelector = candidate ? `${candidate}${candidateEffort ? `:${candidateEffort}` : ""}` : "";

  const ensureModelsLoaded = () => {
    if (providedModels || loadedModels !== null || loadingModels) return;
    setLoadingModels(true);
    fetch("/api/models", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data: { modelList?: RuntimeModelEntry[] }) => {
        setLoadedModels(Array.isArray(data?.modelList) ? data.modelList : []);
      })
      .catch(() => {
        setLoadedModels([]);
      })
      .finally(() => {
        setLoadingModels(false);
      });
  };

  const updateFallbackChain = (next: string[]) => {
    patchSection("retry", {
      fallbackChains: {
        ...fallbackChains,
        [fallbackRole]: next,
      },
    });
  };

  return (
    <>
      {!embedded && (
        <SettingsPageHeader
          title={t("settingsTabs.intelligence.label")}
          subtitle={t("settingsTabs.intelligence.description")}
        />
      )}

      <SettingsGroup
        title={t("settingsConfig.contextCompaction")}
        description={t("settingsConfig.contextCompactionDesc")}
      >
        <SettingsRow
          searchId="automatic-compaction"
          label={t("settingsConfig.automaticCompaction")}
          description={t("settingsConfig.automaticCompactionDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={compactionEnabled}
            onChange={(checked) => patchSection("compaction", { enabled: checked })}
          />
        </SettingsRow>

        <SettingsRow
          searchId="continue-after-compaction"
          disabled={!compactionEnabled}
          label={t("settingsConfig.continueAfterCompaction")}
          description={t("settingsConfig.continueAfterCompactionDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={nativeSettings?.compaction?.autoContinue ?? true}
            onChange={(checked) => patchSection("compaction", { autoContinue: checked })}
          />
        </SettingsRow>

        <SettingsRow
          searchId="compact-mid-turn"
          disabled={!compactionEnabled}
          label={t("settingsConfig.compactMidTurn")}
          description={t("settingsConfig.compactMidTurnDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={nativeSettings?.compaction?.midTurnEnabled ?? true}
            onChange={(checked) => patchSection("compaction", { midTurnEnabled: checked })}
          />
        </SettingsRow>

        <SettingsRow
          searchId="compaction-method-order"
          layout="stack"
          disabled={!compactionEnabled}
          label={t("settingsConfig.compactionMethodOrder")}
          description={t("settingsConfig.compactionMethodOrderDesc")}
          scope="Native OMP"
        >
          <CompactionMethodOrder
            value={nativeSettings?.compaction?.methodOrder ?? DEFAULT_COMPACTION_METHOD_ORDER}
            onChange={(methodOrder) => patchSection("compaction", { methodOrder })}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title={t("settingsConfig.memoryAutoLearn")}
        description={t("settingsConfig.memoryAutoLearnDesc")}
      >
        <SettingsRow
          searchId="memory-backend"
          layout="stack"
          label={t("settingsConfig.memoryBackend")}
          description={t("settingsConfig.memoryBackendDesc")}
          scope="Native OMP"
        >
          <SettingsSegmented<MemoryBackend>
            size="sm"
            value={memoryBackend}
            onChange={(nextValue) => patchSection("memory", { backend: nextValue })}
            options={[
              { value: "off", label: t("settingsConfig.memoryBackendOff") },
              { value: "local", label: t("settingsConfig.memoryBackendLocal") },
              { value: "mnemopi", label: t("settingsConfig.memoryBackendMnemopi") },
              { value: "hindsight", label: t("settingsConfig.memoryBackendHindsight") },
            ]}
          />
        </SettingsRow>

        <SettingsRow
          searchId="enable-auto-learn"
          label={t("settingsConfig.enableAutoLearn")}
          description={t("settingsConfig.enableAutoLearnDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={autoLearnEnabled}
            onChange={(checked) => patchSection("autolearn", { enabled: checked })}
          />
        </SettingsRow>

        <SettingsRow
          searchId="private-capture-turn"
          disabled={!autoLearnEnabled}
          label={t("settingsConfig.privateCaptureTurn")}
          description={t("settingsConfig.privateCaptureTurnDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={nativeSettings?.autolearn?.autoContinue ?? true}
            onChange={(checked) => patchSection("autolearn", { autoContinue: checked })}
          />
        </SettingsRow>

        <SettingsRow
          searchId="memory-scope"
          layout="stack"
          disabled={!isMnemopi}
          label={t("settingsConfig.memoryScope")}
          description={t("settingsConfig.memoryScopeDesc")}
          scope="Native OMP"
        >
          <SettingsSegmented<MemoryScope>
            size="sm"
            value={memoryScope}
            onChange={(nextValue) => patchSection("mnemopi", { scoping: nextValue })}
            options={[
              { value: "per-project", label: t("settingsConfig.memoryScopePerProject") },
              { value: "per-project-tagged", label: t("settingsConfig.memoryScopePerProjectTagged") },
              { value: "global", label: t("settingsConfig.memoryScopeGlobal") },
            ]}
          />
        </SettingsRow>

        <SettingsRow
          searchId="recall-on-session-start"
          disabled={!isMnemopi}
          label={t("settingsConfig.recallOnSessionStart")}
          description={t("settingsConfig.recallOnSessionStartDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={nativeSettings?.mnemopi?.autoRecall ?? true}
            onChange={(checked) => patchSection("mnemopi", { autoRecall: checked })}
          />
        </SettingsRow>

        <SettingsRow
          searchId="retain-completed-turns"
          disabled={!isMnemopi}
          label={t("settingsConfig.retainCompletedTurns")}
          description={t("settingsConfig.retainCompletedTurnsDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={nativeSettings?.mnemopi?.autoRetain ?? true}
            onChange={(checked) => patchSection("mnemopi", { autoRetain: checked })}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title={t("settingsConfig.automaticRetry")}
        description={t("settingsConfig.automaticRetryDesc")}
      >
        <SettingsRow
          searchId="automatic-retry"
          label={t("settingsConfig.retryToggle")}
          description={t("settingsConfig.retryToggleDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={retryEnabled}
            onChange={(checked) => patchSection("retry", { enabled: checked })}
          />
        </SettingsRow>

        <SettingsRow
          searchId="continue-after-usage-reset"
          label={t("settingsConfig.continueAfterUsageReset")}
          description={t("settingsConfig.continueAfterUsageResetDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={nativeSettings?.retry?.continueAfterUsageReset ?? true}
            onChange={(checked) => patchSection("retry", { continueAfterUsageReset: checked })}
          />
        </SettingsRow>

        <SettingsRow
          searchId="max-attempts"
          disabled={!retryEnabled}
          label={t("settingsConfig.maxAttempts")}
          description={t("settingsConfig.maxAttemptsDesc")}
          scope="Native OMP"
        >
          <SettingsSegmented<RetryAttempts>
            size="sm"
            value={maxRetries}
            onChange={(nextValue) => patchSection("retry", { maxRetries: Number(nextValue) })}
            options={RETRY_ATTEMPTS.map((n) => ({ value: n, label: n }))}
          />
        </SettingsRow>

        <SettingsRow
          searchId="model-fallback"
          disabled={!retryEnabled}
          label={t("settingsConfig.modelFallback")}
          description={t("settingsConfig.modelFallbackDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={modelFallbackEnabled}
            onChange={(checked) => patchSection("retry", { modelFallback: checked })}
          />
        </SettingsRow>

        {retryEnabled && modelFallbackEnabled && (
          <>
            <SettingsRow
              searchId="fallback-revert-policy"
              label={t("modelsConfig.returnToPrimary")}
              description={t("settingsConfig.fallbackRevertPolicyDesc")}
              scope="Native OMP"
            >
              <SettingsSegmented<FallbackRevertPolicy>
                size="sm"
                value={fallbackRevertPolicy}
                onChange={(nextValue) => patchSection("retry", { fallbackRevertPolicy: nextValue })}
                options={[
                  { value: "cooldown-expiry", label: t("modelsConfig.afterCooldown") },
                  { value: "never", label: t("modelsConfig.never") },
                ]}
              />
            </SettingsRow>

            <SettingsRow
              searchId="fallback-chains"
              layout="stack"
              label={t("settingsConfig.fallbackChainsTitle")}
              description={t("settingsConfig.fallbackChainsDesc")}
              scope="Native OMP"
            >
              <details
                className="roles-advanced-details intelligence-fallback-details"
                onToggle={(event) => {
                  if (event.currentTarget.open) ensureModelsLoaded();
                }}
              >
                <summary className="roles-advanced-summary">
                  <span>{t("modelsConfig.fallbackChainFor")}</span>
                  {totalChainEntries > 0 && (
                    <span className="roles-count-tag">{totalChainEntries}</span>
                  )}
                </summary>
                <div className="providers-detail-card" style={{ marginTop: 6 }}>
                  <div className="providers-detail-card-head">
                    <span className="providers-detail-card-title">{t("modelsConfig.fallbackChainFor")}</span>
                    <ThemedSelect
                      aria-label={t("modelsConfig.fallbackChainFor")}
                      value={fallbackRole}
                      onChange={(nextValue) => setFallbackRole(nextValue)}
                      style={{
                        padding: "4px 8px",
                        border: "1px solid var(--border)",
                        borderRadius: "var(--radius-control)",
                        background: "var(--bg)",
                        color: "var(--text)",
                      }}
                      options={NATIVE_MODEL_ROLES.map((value) => ({ value, label: value }))}
                    />
                  </div>
                  <div className="providers-detail-toolbar">
                    <ThemedSelect
                      aria-label={t("modelsConfig.selectFallbackModel")}
                      value={candidate}
                      disabled={loadingModels}
                      onChange={(nextValue) => {
                        setCandidate(nextValue);
                        setCandidateEffort("");
                      }}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        padding: "6px 8px",
                        border: "1px solid var(--border)",
                        borderRadius: "var(--radius-control)",
                        background: "var(--bg)",
                        color: "var(--text)",
                      }}
                      options={[
                        { value: "", label: loadingModels ? t("modelsConfig.retryLoading") : t("modelsConfig.selectFallbackModel") },
                        ...modelOptions.map((value) => ({ value, label: value })),
                      ]}
                    />
                    <ThemedSelect
                      aria-label={t("modelsConfig.thinkingLevels")}
                      value={candidateEffort}
                      disabled={!candidateModel}
                      onChange={setCandidateEffort}
                      style={{
                        minWidth: 110,
                        padding: "6px 8px",
                        border: "1px solid var(--border)",
                        borderRadius: "var(--radius-control)",
                        background: "var(--bg)",
                        color: "var(--text)",
                        opacity: candidateModel ? 1 : 0.55,
                      }}
                      options={[
                        { value: "", label: t("modelsConfig.modelDefault") },
                        ...(candidateModel?.thinkingLevels ?? []).map((level) => ({ value: level, label: level })),
                      ]}
                    />
                    <button
                      type="button"
                      disabled={!candidate || activeChain.includes(candidateSelector)}
                      onClick={() => {
                        updateFallbackChain([...activeChain, candidateSelector]);
                        setCandidate("");
                        setCandidateEffort("");
                      }}
                      className="providers-btn providers-btn--primary ui-focus-ring"
                    >
                      {t("modelsConfig.add")}
                    </button>
                  </div>
                  {activeChain.length === 0 ? (
                    <div className="providers-detail-empty">{t("modelsConfig.noExplicitChain")}</div>
                  ) : (
                    <div className="providers-chain-list">
                      {activeChain.map((selector, index) => (
                        <div key={selector} className="providers-chain-row">
                          <span className="providers-chain-index">{index + 1}</span>
                          <code style={{ flex: 1 }}>{selector}</code>
                          <button
                            type="button"
                            aria-label={`Move ${selector} up`}
                            title={`Move ${selector} up`}
                            disabled={index === 0}
                            onClick={() => {
                              const next = [...activeChain];
                              [next[index - 1], next[index]] = [next[index], next[index - 1]];
                              updateFallbackChain(next);
                            }}
                            className="providers-detail-icon-btn ui-focus-ring"
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            type="button"
                            aria-label={`Move ${selector} down`}
                            title={`Move ${selector} down`}
                            disabled={index === activeChain.length - 1}
                            onClick={() => {
                              const next = [...activeChain];
                              [next[index + 1], next[index]] = [next[index], next[index + 1]];
                              updateFallbackChain(next);
                            }}
                            className="providers-detail-icon-btn ui-focus-ring"
                          >
                            <ArrowDown size={14} />
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove ${selector} from chain`}
                            title={`Remove ${selector}`}
                            onClick={() => updateFallbackChain(activeChain.filter((value) => value !== selector))}
                            className="providers-detail-icon-btn ui-focus-ring"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </details>
            </SettingsRow>
          </>
        )}
      </SettingsGroup>
    </>
  );
}
