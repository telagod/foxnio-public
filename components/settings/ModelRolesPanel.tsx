"use client";

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { useI18n } from "@/lib/i18n";
import { ThemedSelect } from "@/components/ui/primitives";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { toast } from "@/components/ui/toast";
import {
  ADVANCED_MODEL_ROLES,
  applyAdvisorSlotChange,
  countActiveAdvancedOverrides,
  filterComposerSelectedModels,
  findRuntimeModelBySelector,
  formatRoleSelector,
  isJudgeModel,
  isVisionModel,
  modelSelector,
  parseRoleSelector,
  resolveAdvisorSlowLink,
  sanitizeEffortForModel,
  shouldShowVisionSlot,
} from "@/lib/model-roles-helpers";
import type { RuntimeModelEntry } from "../ModelsConfig-types";
import { SettingsGroup, SettingsHighlightContext } from "./SettingsPrimitives";

export interface ModelRolesPanelProps {
  models: RuntimeModelEntry[];
  /** Native non-chat judgment models (e.g. commandcode/typesafe/jev) served by auth-gateway. */
  judgeModels?: RuntimeModelEntry[];
  visibleModelKeys?: Set<string> | null;
  advisorEnabled?: boolean;
  onAdvisorEnabledChange?: (enabled: boolean) => void;
  onOpenComposerPicker?: () => void;
  onRolesLoaded?: (roles: Record<string, string>) => void;
  onRolesSaved?: (roles: Record<string, string>) => void;
}

function normalizeRolesSnapshot(raw: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(raw)
      .map(([key, value]) => [key.trim(), typeof value === "string" ? value.trim() : ""] as const)
      .filter(([key, value]) => key.length > 0 && value.length > 0),
  );
}

function snapshotEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => a[key] === b[key]);
}

/**
 * Native SettingsGroup-styled 3+1 OMP model roles configuration:
 * Main (`default`), Advisor (`advisor`+`slow`), Fast/Small (`smol`),
 * smart/manual Vision (`vision`), and collapsible advanced overrides.
 */
export function ModelRolesPanel({
  models,
  judgeModels = [],
  visibleModelKeys,
  advisorEnabled,
  onAdvisorEnabledChange,
  onOpenComposerPicker,
  onRolesLoaded,
  onRolesSaved,
}: ModelRolesPanelProps) {
  const { t } = useI18n();
  const onDevice = isEmbeddedCore();
  const highlightId = useContext(SettingsHighlightContext);
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [savedSnapshot, setSavedSnapshot] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAllModels, setShowAllModels] = useState(false);
  const [manualVisionOpen, setManualVisionOpen] = useState(false);

  const onRolesLoadedRef = useRef(onRolesLoaded);
  useEffect(() => {
    onRolesLoadedRef.current = onRolesLoaded;
  }, [onRolesLoaded]);

  const onRolesSavedRef = useRef(onRolesSaved);
  useEffect(() => {
    onRolesSavedRef.current = onRolesSaved;
  }, [onRolesSaved]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/model-roles")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .then((data: { roles?: Record<string, string> }) => {
        if (cancelled) return;
        const next = normalizeRolesSnapshot(data.roles ?? {});
        setRoles(next);
        setSavedSnapshot(next);
        onRolesLoadedRef.current?.(next);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const currentNormalized = useMemo(() => normalizeRolesSnapshot(roles), [roles]);
  const dirty = useMemo(
    () => !snapshotEqual(currentNormalized, savedSnapshot),
    [currentNormalized, savedSnapshot],
  );

  const effectiveVisibleKeys = visibleModelKeys ?? null;
  const composerSelected = useMemo(
    () => filterComposerSelectedModels(models, effectiveVisibleKeys),
    [models, effectiveVisibleKeys],
  );
  const composerSelectionEmpty = effectiveVisibleKeys !== null && composerSelected.length === 0;
  const usingAllModels = showAllModels || effectiveVisibleKeys === null || composerSelectionEmpty;

  const generalCandidates = usingAllModels ? models : composerSelected;

  const allLookupModels = useMemo(() => {
    const seen = new Set<string>();
    const combined: RuntimeModelEntry[] = [];
    for (const item of [...models, ...judgeModels]) {
      const sel = modelSelector(item);
      if (seen.has(sel)) continue;
      seen.add(sel);
      combined.push(item);
    }
    return combined;
  }, [models, judgeModels]);

  // Judge candidates prioritize native System-1 judgment models (e.g.
  // commandcode/typesafe/jev) across the full runtime catalog so non-chat
  // judges remain directly selectable even when composer filters are active.
  const judgeCandidates = useMemo(() => {
    const nativeJudges = allLookupModels.filter((m) => isJudgeModel(m));
    const nativeSet = new Set(nativeJudges.map((m) => modelSelector(m)));
    const fallbackChat = generalCandidates.filter((m) => !nativeSet.has(modelSelector(m)));
    return [...nativeJudges, ...fallbackChat];
  }, [allLookupModels, generalCandidates]);

  // For Vision, sort multimodal candidates first, while still keeping remaining
  // general candidates reachable in case user uses a custom gateway with omitted tags.
  const visionCandidates = useMemo(() => {
    const multimodal = generalCandidates.filter((m) => isVisionModel(m));
    if (multimodal.length === generalCandidates.length) return multimodal;
    const textOnly = generalCandidates.filter((m) => !isVisionModel(m));
    if (multimodal.length > 0) return [...multimodal, ...textOnly];
    const allMultimodal = models.filter((m) => isVisionModel(m));
    return [...allMultimodal, ...textOnly];
  }, [generalCandidates, models]);

  const advisorLink = useMemo(() => resolveAdvisorSlowLink(roles), [roles]);
  const visionState = useMemo(() => shouldShowVisionSlot(roles, allLookupModels), [roles, allLookupModels]);
  const mainIsTextOnly = Boolean(visionState.mainModel && !isVisionModel(visionState.mainModel));
  const visionRowExpanded = visionState.visible || manualVisionOpen;
  const advancedOverrideCount = useMemo(
    () => countActiveAdvancedOverrides(roles, visionRowExpanded),
    [roles, visionRowExpanded],
  );

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const payloadRoles = normalizeRolesSnapshot(roles);
      const response = await fetch("/api/model-roles", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roles: payloadRoles }),
      });
      const data = (await response.json()) as { error?: string; roles?: Record<string, string> };
      if (!response.ok || data.error) throw new Error(data.error || `HTTP ${response.status}`);
      const confirmed = normalizeRolesSnapshot(data.roles ?? payloadRoles);
      setRoles(confirmed);
      setSavedSnapshot(confirmed);
      if (!confirmed.vision) setManualVisionOpen(false);
      onRolesLoadedRef.current?.(confirmed);
      onRolesSavedRef.current?.(confirmed);
      toast.success(t("modelsConfig.rolesSaved"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  const updateSingleRole = (role: string, nextRaw: string) => {
    setRoles((current) => {
      const next = { ...current };
      if (!nextRaw.trim()) delete next[role];
      else next[role] = nextRaw.trim();
      return next;
    });
  };

  const updateSingleRoleModel = (role: string, nextModelId: string) => {
    const { effort } = parseRoleSelector(roles[role]);
    const nextModel = nextModelId ? findRuntimeModelBySelector(allLookupModels, nextModelId) : undefined;
    const sanitizedEffort = sanitizeEffortForModel(effort, nextModel);
    updateSingleRole(role, formatRoleSelector(nextModelId, sanitizedEffort));
  };

  const updateSingleRoleThinking = (role: string, nextEffort: string) => {
    const { modelId } = parseRoleSelector(roles[role]);
    updateSingleRole(role, formatRoleSelector(modelId, nextEffort));
  };

  const updateAdvisorModel = (nextModelId: string) => {
    const { effort } = parseRoleSelector(advisorLink.effectiveValue);
    const nextModel = nextModelId ? findRuntimeModelBySelector(allLookupModels, nextModelId) : undefined;
    const sanitizedEffort = sanitizeEffortForModel(effort, nextModel);
    const combined = formatRoleSelector(nextModelId, sanitizedEffort);
    setRoles((current) => applyAdvisorSlotChange(current, combined));
  };

  const updateAdvisorThinking = (nextEffort: string) => {
    const { modelId } = parseRoleSelector(advisorLink.effectiveValue);
    const combined = formatRoleSelector(modelId, nextEffort);
    setRoles((current) => applyAdvisorSlotChange(current, combined));
  };

  const followMainVision = () => {
    updateSingleRole("vision", "");
    setManualVisionOpen(false);
  };

  const buildSelectorsForValue = (
    rawValue: string | undefined,
    candidates: readonly RuntimeModelEntry[],
    annotateJudge = false,
  ) => {
    const { modelId, effort } = parseRoleSelector(rawValue);
    const matchedModel = modelId ? findRuntimeModelBySelector(allLookupModels, modelId) : undefined;
    const candidateSelectors = new Set(candidates.map((item) => modelSelector(item)));
    const canonicalSelected = matchedModel ? modelSelector(matchedModel) : modelId;

    const modelOptions: Array<{ value: string; label: string }> = [
      { value: "", label: t("modelsConfig.noOverride") },
    ];

    if (canonicalSelected && !candidateSelectors.has(canonicalSelected)) {
      if (matchedModel) {
        const suffix = annotateJudge && isJudgeModel(matchedModel) ? " · System-1" : "";
        modelOptions.push({
          value: canonicalSelected,
          label: `${matchedModel.name || matchedModel.id} · ${matchedModel.provider}/${matchedModel.id}${suffix} (${t("modelsConfig.hiddenFromComposerTag")})`,
        });
      } else {
        modelOptions.push({
          value: canonicalSelected,
          label: `${canonicalSelected} (${t("modelsConfig.notCurrentlyAvailableTag")})`,
        });
      }
    }

    for (const item of candidates) {
      const suffix = annotateJudge && isJudgeModel(item) ? " (System-1)" : "";
      modelOptions.push({
        value: modelSelector(item),
        label: `${item.name || item.id} · ${item.provider}/${item.id}${suffix}`,
      });
    }

    const supportedLevels = (matchedModel?.thinkingLevels ?? []).filter((lvl) => lvl !== "off");
    const thinkingOptions = [
      { value: "", label: t("modelsConfig.modelDefault") },
      ...supportedLevels.map((lvl) => ({ value: lvl, label: lvl })),
    ];

    return {
      selectedModel: canonicalSelected,
      selectedThinking: effort,
      matchedModel,
      thinkingDisabled: !matchedModel || supportedLevels.length === 0,
      modelOptions,
      thinkingOptions,
    };
  };

  const mainSelectors = buildSelectorsForValue(roles.default, generalCandidates);
  const advisorSelectors = buildSelectorsForValue(advisorLink.effectiveValue, generalCandidates);
  const fastSelectors = buildSelectorsForValue(roles.smol, generalCandidates);
  const judgeSelectors = buildSelectorsForValue(roles.judge, judgeCandidates, true);
  const judgeIsSystemOne = isJudgeModel(judgeSelectors.matchedModel);
  const visionSelectors = buildSelectorsForValue(roles.vision, visionCandidates);

  const sourceChipText = (() => {
    if (effectiveVisibleKeys === null) return t("modelsConfig.rolesSourceAll", { count: models.length });
    if (composerSelectionEmpty) return t("modelsConfig.rolesSourceComposerEmpty", { count: models.length });
    if (showAllModels) return t("modelsConfig.rolesSourceOverrideAll", { count: models.length });
    return t("modelsConfig.rolesSourceComposer", { count: composerSelected.length });
  })();

  const groupAction = (
    <div className="cmp-head-actions">
      <span className="cmp-head-count">{sourceChipText}</span>
      {onOpenComposerPicker && (
        <button
          type="button"
          onClick={onOpenComposerPicker}
          className="cmp-ghost-btn ui-focus-ring"
        >
          {t("modelsConfig.manageCandidates")}
        </button>
      )}
      {effectiveVisibleKeys !== null && (
        <label className="roles-source-toggle">
          <input
            type="checkbox"
            checked={showAllModels}
            onChange={(e) => setShowAllModels(e.target.checked)}
          />
          <span>{t("modelsConfig.showAllAvailableModels")}</span>
        </label>
      )}
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <SettingsGroup
        title={t("modelsConfig.modelRolesTitle")}
        description={onDevice ? undefined : t("modelsConfig.modelRolesSummaryDesc")}
        action={groupAction}
      >
        {loading ? (
          <div style={{ padding: "14px 16px", color: "var(--text-muted)", fontSize: 12 }}>
            {t("modelsConfig.loadingRoles")}
          </div>
        ) : (
          <>
            {/* Row 1: Main (default) */}
            <div className="roles-row">
              <div className="roles-row-info">
                <div className="roles-row-title-line">
                  <span className="roles-row-title">{t("modelsConfig.roleMainTitle")}</span>
                  <code className="roles-key-code">default</code>
                </div>
                <p className="roles-row-desc">
                  {mainIsTextOnly
                    ? t("modelsConfig.roleMainTextOnlyDesc")
                    : !visionRowExpanded && mainSelectors.matchedModel
                      ? t("modelsConfig.roleMainMultimodalDesc")
                      : t("modelsConfig.roleMainDesc")}
                </p>
              </div>
              <div className="roles-row-controls">
                <ThemedSelect
                  aria-label="Model override for default"
                  value={mainSelectors.selectedModel}
                  onChange={(nextValue) => updateSingleRoleModel("default", nextValue)}
                  className="roles-select-model"
                  options={mainSelectors.modelOptions}
                />
                <ThemedSelect
                  aria-label="Thinking level for default"
                  value={mainSelectors.selectedThinking}
                  disabled={mainSelectors.thinkingDisabled}
                  onChange={(nextValue) => updateSingleRoleThinking("default", nextValue)}
                  className="roles-select-thinking"
                  options={mainSelectors.thinkingOptions}
                />
              </div>
            </div>

            {!onDevice && <>
            {/* Row 2: Advisor (advisor + slow linked unless split) */}
            <div className="roles-row">
              <div className="roles-row-info">
                <div className="roles-row-title-line">
                  <span className="roles-row-title">{t("modelsConfig.roleAdvisorTitle")}</span>
                  <code className="roles-key-code">
                    {advisorLink.linked ? "advisor · slow" : "advisor ≠ slow"}
                  </code>
                </div>
                <p className="roles-row-desc">
                  {advisorLink.linked
                    ? t("modelsConfig.roleAdvisorDesc")
                    : t("modelsConfig.roleAdvisorSplitDesc")}
                </p>
                {onAdvisorEnabledChange && (
                  <div
                    className={`roles-advisor-default-bar${highlightId === "advisor-enabled" ? " is-highlighted" : ""}`}
                    data-search-id="advisor-enabled"
                  >
                    <div className="roles-advisor-default-copy">
                      <span className="roles-advisor-default-label">{t("settingsConfig.advisorEnabled")}</span>
                      <span className="roles-advisor-default-hint">{t("settingsConfig.advisorEnabledDesc")}</span>
                    </div>
                    <ToggleSwitch
                      aria-label={t("settingsConfig.advisorEnabled")}
                      checked={advisorEnabled ?? false}
                      onChange={onAdvisorEnabledChange}
                    />
                  </div>
                )}
              </div>
              <div className="roles-row-controls">
                <ThemedSelect
                  aria-label="Model override for advisor"
                  value={advisorSelectors.selectedModel}
                  onChange={updateAdvisorModel}
                  className="roles-select-model"
                  options={advisorSelectors.modelOptions}
                />
                <ThemedSelect
                  aria-label="Thinking level for advisor"
                  value={advisorSelectors.selectedThinking}
                  disabled={advisorSelectors.thinkingDisabled}
                  onChange={updateAdvisorThinking}
                  className="roles-select-thinking"
                  options={advisorSelectors.thinkingOptions}
                />
              </div>
            </div>

            {/* Row 3: Fast / Small (smol) */}
            <div className="roles-row">
              <div className="roles-row-info">
                <div className="roles-row-title-line">
                  <span className="roles-row-title">{t("modelsConfig.roleFastTitle")}</span>
                  <code className="roles-key-code">smol</code>
                </div>
                <p className="roles-row-desc">{t("modelsConfig.roleFastDesc")}</p>
              </div>
              <div className="roles-row-controls">
                <ThemedSelect
                  aria-label="Model override for smol"
                  value={fastSelectors.selectedModel}
                  onChange={(nextValue) => updateSingleRoleModel("smol", nextValue)}
                  className="roles-select-model"
                  options={fastSelectors.modelOptions}
                />
                <ThemedSelect
                  aria-label="Thinking level for smol"
                  value={fastSelectors.selectedThinking}
                  disabled={fastSelectors.thinkingDisabled}
                  onChange={(nextValue) => updateSingleRoleThinking("smol", nextValue)}
                  className="roles-select-thinking"
                  options={fastSelectors.thinkingOptions}
                />
              </div>
            </div>

            {/* Row 4: Judge / Classifier (judge) */}
            <div className="roles-row" data-role="judge">
              <div className="roles-row-info">
                <div className="roles-row-title-line">
                  <span className="roles-row-title">{t("modelsConfig.roleJudgeTitle")}</span>
                  <code className="roles-key-code">judge</code>
                  {judgeIsSystemOne && (
                    <span className="roles-systemone-badge">{t("modelsConfig.roleJudgeSystemOneTag")}</span>
                  )}
                </div>
                <p className="roles-row-desc">{t("modelsConfig.roleJudgeDesc")}</p>
              </div>
              <div className="roles-row-controls">
                <ThemedSelect
                  aria-label="Model override for judge"
                  value={judgeSelectors.selectedModel}
                  onChange={(nextValue) => updateSingleRoleModel("judge", nextValue)}
                  className="roles-select-model"
                  options={judgeSelectors.modelOptions}
                />
                <ThemedSelect
                  aria-label="Thinking level for judge"
                  value={judgeSelectors.selectedThinking}
                  disabled={judgeSelectors.thinkingDisabled || judgeIsSystemOne}
                  onChange={(nextValue) => updateSingleRoleThinking("judge", nextValue)}
                  className="roles-select-thinking"
                  options={judgeSelectors.thinkingOptions}
                />
              </div>
            </div>

            {/* Row 5: Vision (auto-expanded when Main is text-only/vision configured, toggleable otherwise) */}
            {visionRowExpanded ? (
              <div className="roles-row" data-role="vision">
                <div className="roles-row-info">
                  <div className="roles-row-title-line">
                    <span className="roles-row-title">{t("modelsConfig.roleVisionTitle")}</span>
                    <code className="roles-key-code">vision</code>
                    {!mainIsTextOnly && (
                      <button
                        type="button"
                        onClick={followMainVision}
                        className="dsh-link-btn ui-focus-ring"
                        style={{ marginLeft: 4 }}
                      >
                        {t("modelsConfig.roleVisionFollowMain")}
                      </button>
                    )}
                  </div>
                  <p className="roles-row-desc">{t("modelsConfig.roleVisionDesc")}</p>
                </div>
                <div className="roles-row-controls">
                  <ThemedSelect
                    aria-label="Model override for vision"
                    value={visionSelectors.selectedModel}
                    onChange={(nextValue) => updateSingleRoleModel("vision", nextValue)}
                    className="roles-select-model"
                    options={visionSelectors.modelOptions}
                  />
                  <ThemedSelect
                    aria-label="Thinking level for vision"
                    value={visionSelectors.selectedThinking}
                    disabled={visionSelectors.thinkingDisabled}
                    onChange={(nextValue) => updateSingleRoleThinking("vision", nextValue)}
                    className="roles-select-thinking"
                    options={visionSelectors.thinkingOptions}
                  />
                </div>
              </div>
            ) : (
              <div className="roles-row roles-row--compact">
                <div className="roles-row-info">
                  <div className="roles-row-title-line">
                    <span className="roles-row-title">{t("modelsConfig.roleVisionTitle")}</span>
                    <code className="roles-key-code">vision</code>
                  </div>
                  <p className="roles-row-desc">{t("modelsConfig.roleVisionManualHint")}</p>
                </div>
                <div className="roles-row-toggle">
                  <ToggleSwitch
                    aria-label={t("modelsConfig.roleVisionManualToggle")}
                    checked={false}
                    onChange={(checked) => setManualVisionOpen(checked)}
                  />
                </div>
              </div>
            )}
            </>}
          </>
        )}
      </SettingsGroup>

      {!loading && !onDevice && (
        <details className="roles-advanced-details">
          <summary className="roles-advanced-summary">
            <span>{t("modelsConfig.advancedRolesTitle")}</span>
            {advancedOverrideCount > 0 && (
              <span className="roles-count-tag">{advancedOverrideCount}</span>
            )}
          </summary>
          <p className="settings-group-desc" style={{ margin: "4px 4px 8px" }}>
            {t("modelsConfig.advancedRolesHint")}
          </p>
          <div className="settings-group-card">
            {ADVANCED_MODEL_ROLES.map((role) => {
              const sel = buildSelectorsForValue(roles[role], generalCandidates);
              return (
                <div key={role} className="roles-advanced-row">
                  <code style={{ color: "var(--text-muted)", fontSize: 12 }}>{role}</code>
                  <ThemedSelect
                    aria-label={`Model override for ${role}`}
                    value={sel.selectedModel}
                    onChange={(nextValue) => updateSingleRoleModel(role, nextValue)}
                    className="roles-select-model"
                    options={sel.modelOptions}
                  />
                  <ThemedSelect
                    aria-label={`Thinking level for ${role}`}
                    value={sel.selectedThinking}
                    disabled={sel.thinkingDisabled}
                    onChange={(nextValue) => updateSingleRoleThinking(role, nextValue)}
                    className="roles-select-thinking"
                    options={sel.thinkingOptions}
                  />
                </div>
              );
            })}
          </div>
        </details>
      )}

      {error && <div role="alert" style={{ color: "var(--status-error)", fontSize: 12 }}>{error}</div>}

      <div className="roles-actions-bar">
        <button
          type="button"
          onClick={() => void save()}
          disabled={loading || saving}
          className="providers-btn providers-btn--primary ui-focus-ring"
        >
          {saving ? t("modelsConfig.saving") : t("modelsConfig.saveRoles")}
        </button>
        {dirty && !loading && (
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              setRoles(savedSnapshot);
              setManualVisionOpen(false);
            }}
            className="cmp-ghost-btn ui-focus-ring"
          >
            {t("modelsConfig.resetRoles")}
          </button>
        )}
        {dirty && !loading && (
          <span style={{ fontSize: 11.5, color: "var(--text-dim)" }}>
            {t("modelsConfig.unsavedChanges")}
          </span>
        )}
      </div>
    </div>
  );
}
