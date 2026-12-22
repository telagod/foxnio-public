import type { RuntimeModelEntry } from "@/components/ModelsConfig-types";

export const KNOWN_THINKING_EFFORTS = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export const ADVANCED_MODEL_ROLES = [
  "slow",
  "plan",
  "commit",
  "task",
  "tiny",
  "memory",
  "widget",
] as const;

export function modelKey(model: Pick<RuntimeModelEntry, "provider" | "id">): string {
  return `${model.provider}:${model.id}`;
}

export function modelSelector(model: Pick<RuntimeModelEntry, "provider" | "id">): string {
  return `${model.provider}/${model.id}`;
}

export function parseRoleSelector(raw: string | undefined): { modelId: string; effort: string } {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return { modelId: "", effort: "" };
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon > 0 && !trimmed.includes(",")) {
    const candidateEffort = trimmed.slice(lastColon + 1).trim().toLowerCase();
    if (KNOWN_THINKING_EFFORTS.has(candidateEffort)) {
      return {
        modelId: trimmed.slice(0, lastColon),
        effort: candidateEffort,
      };
    }
  }
  return { modelId: trimmed, effort: "" };
}

export function formatRoleSelector(modelId: string, effort: string): string {
  const trimmedModel = modelId.trim();
  if (!trimmedModel) return "";
  const trimmedEffort = effort.trim();
  return trimmedEffort ? `${trimmedModel}:${trimmedEffort}` : trimmedModel;
}

export function sanitizeEffortForModel(
  effort: string,
  model: Pick<RuntimeModelEntry, "thinkingLevels"> | undefined,
): string {
  const trimmed = effort.trim().toLowerCase();
  if (!trimmed || !model) return "";
  const supported = (model.thinkingLevels ?? []).filter((level) => level !== "off");
  return supported.includes(trimmed) ? trimmed : "";
}

export const JUDGMENT_APIS = new Set([
  "typesafe",
  "openai-decisions",
  "openrouter-decisions",
  "google-decisions",
  "workers-ai-systemone",
  "liquid-systemone",
  "nace-systemone",
]);

export function isJudgeModel(
  model: Pick<RuntimeModelEntry, "api" | "kind"> | undefined,
): boolean {
  if (!model) return false;
  if (model.kind === "judge") return true;
  return Boolean(model.api && JUDGMENT_APIS.has(model.api));
}

export function isVisionModel(
  model: Pick<RuntimeModelEntry, "input" | "supportsVision"> | undefined,
): boolean {
  if (!model) return false;
  if (typeof model.supportsVision === "boolean") return model.supportsVision;
  return Array.isArray(model.input) && model.input.includes("image");
}

export function hasThinkingSupport(
  model: Pick<RuntimeModelEntry, "thinkingLevels"> | undefined,
): boolean {
  return Boolean(model?.thinkingLevels?.some((level) => level !== "off"));
}

export function findRuntimeModelBySelector(
  models: readonly RuntimeModelEntry[],
  selector: string,
): RuntimeModelEntry | undefined {
  const { modelId } = parseRoleSelector(selector);
  if (!modelId) return undefined;
  const exact = models.find((m) => modelSelector(m) === modelId);
  if (exact) return exact;
  if (!modelId.includes("/")) {
    return models.find((m) => m.id === modelId);
  }
  return undefined;
}

/**
 * Resolves OMP's `modelRoles.default` selector (including comma fallbacks and `:effort` suffixes)
 * against the runtime model catalog.
 */
export function resolveDefaultModelFromRole(
  models: ReadonlyArray<Pick<RuntimeModelEntry, "provider" | "id">>,
  rawSelector: string | undefined,
): { provider: string; modelId: string } | null {
  const candidates = (rawSelector ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const entry of candidates) {
    const { modelId } = parseRoleSelector(entry);
    if (!modelId) continue;
    const lowerTarget = modelId.toLowerCase();
    const match =
      models.find((m) => `${m.provider}/${m.id}` === modelId)
      ?? models.find((m) => `${m.provider}/${m.id}`.toLowerCase() === lowerTarget)
      ?? models.find((m) => m.id === modelId)
      ?? models.find((m) => m.id.toLowerCase() === lowerTarget);
    if (match) {
      return { provider: match.provider, modelId: match.id };
    }
  }
  return null;
}

export function resolveAdvisorSlowLink(roles: Record<string, string>): {
  advisorRaw: string;
  slowRaw: string;
  linked: boolean;
  effectiveValue: string;
} {
  const advisorRaw = (roles.advisor ?? "").trim();
  const slowRaw = (roles.slow ?? "").trim();
  const linked = !advisorRaw || !slowRaw || advisorRaw === slowRaw;
  return {
    advisorRaw,
    slowRaw,
    linked,
    effectiveValue: advisorRaw || slowRaw,
  };
}

export function applyAdvisorSlotChange(
  roles: Record<string, string>,
  nextValue: string,
): Record<string, string> {
  const { linked } = resolveAdvisorSlowLink(roles);
  const trimmed = nextValue.trim();
  if (!linked) {
    return { ...roles, advisor: trimmed };
  }
  return { ...roles, advisor: trimmed, slow: trimmed };
}

export type VisionSlotVisibility = {
  visible: boolean;
  reason: "main_text_only" | "explicit_override" | "hidden_main_multimodal";
  mainModel?: RuntimeModelEntry;
};

export function shouldShowVisionSlot(
  roles: Record<string, string>,
  models: readonly RuntimeModelEntry[],
): VisionSlotVisibility {
  const mainModel = findRuntimeModelBySelector(models, roles.default ?? "");
  const hasExplicitVision = (roles.vision ?? "").trim().length > 0;
  if (mainModel && !isVisionModel(mainModel)) {
    return { visible: true, reason: "main_text_only", mainModel };
  }
  if (hasExplicitVision) {
    return { visible: true, reason: "explicit_override", mainModel };
  }
  return { visible: false, reason: "hidden_main_multimodal", mainModel };
}

export function filterComposerSelectedModels(
  models: readonly RuntimeModelEntry[],
  visibleModelKeys: Set<string> | null,
): RuntimeModelEntry[] {
  if (visibleModelKeys === null) return [...models];
  return models.filter((model) => visibleModelKeys.has(modelKey(model)));
}

export function extractActiveRoleModelKeys(
  roles: Record<string, string>,
  models: readonly RuntimeModelEntry[],
): Set<string> {
  const keys = new Set<string>();
  for (const value of Object.values(roles)) {
    const matched = findRuntimeModelBySelector(models, value);
    if (matched) keys.add(modelKey(matched));
  }
  return keys;
}

export function countActiveAdvancedOverrides(
  roles: Record<string, string>,
  visionVisibleInCore: boolean,
): number {
  const { linked } = resolveAdvisorSlowLink(roles);
  let count = 0;
  for (const role of ADVANCED_MODEL_ROLES) {
    if (role === "slow" && linked) continue;
    if ((roles[role] ?? "").trim().length > 0) count += 1;
  }
  if (!visionVisibleInCore && (roles.vision ?? "").trim().length > 0) {
    count += 1;
  }
  return count;
}

export interface ComposerPickerProviderStat {
  provider: string;
  totalCount: number;
  selectedCount: number;
}

export type ComposerPickerVirtualRow =
  | {
      type: "pinned-header";
      key: string;
      count: number;
    }
  | {
      type: "provider-header";
      key: string;
      provider: string;
      totalCount: number;
      selectedCount: number;
      allSelected: boolean;
      someSelected: boolean;
    }
  | {
      type: "model";
      key: string;
      model: RuntimeModelEntry;
      selected: boolean;
      section: "pinned" | "provider";
    };

export const SELECTED_RAIL_KEY = "__selected__";

export function buildComposerPickerVirtualRows(input: {
  models: readonly RuntimeModelEntry[];
  visibleModelKeys: Set<string> | null;
  query: string;
  providerFilter: string | null;
  visionOnly: boolean;
}): {
  rows: ComposerPickerVirtualRow[];
  providerStats: ComposerPickerProviderStat[];
  matchingCount: number;
  pinnedCount: number;
  totalMatching: number;
  totalSelectedMatching: number;
  effectiveProviderFilter: string | null;
} {
  const { models, visibleModelKeys, query, providerFilter, visionOnly } = input;
  const normalizedQuery = query.trim().toLowerCase();

  const isSelected = (model: RuntimeModelEntry) =>
    visibleModelKeys === null || visibleModelKeys.has(modelKey(model));

  const baseMatches = models.filter((model) => {
    if (visionOnly && !isVisionModel(model)) return false;
    if (!normalizedQuery) return true;
    return (
      model.id.toLowerCase().includes(normalizedQuery)
      || (model.name ?? "").toLowerCase().includes(normalizedQuery)
      || model.provider.toLowerCase().includes(normalizedQuery)
    );
  });

  const statsMap = new Map<string, ComposerPickerProviderStat>();
  let totalSelectedMatching = 0;
  for (const model of baseMatches) {
    let stat = statsMap.get(model.provider);
    if (!stat) {
      stat = { provider: model.provider, totalCount: 0, selectedCount: 0 };
      statsMap.set(model.provider, stat);
    }
    stat.totalCount += 1;
    if (isSelected(model)) {
      stat.selectedCount += 1;
      totalSelectedMatching += 1;
    }
  }

  const providerStats = [...statsMap.values()].sort((a, b) => {
    const aHasSelected = a.selectedCount > 0;
    const bHasSelected = b.selectedCount > 0;
    if (aHasSelected !== bHasSelected) return aHasSelected ? -1 : 1;
    return a.provider.localeCompare(b.provider);
  });

  const effectiveProviderFilter =
    providerFilter === SELECTED_RAIL_KEY
      ? SELECTED_RAIL_KEY
      : providerFilter && statsMap.has(providerFilter)
        ? providerFilter
        : null;

  if (effectiveProviderFilter === SELECTED_RAIL_KEY) {
    const selectedOnly = baseMatches.filter(isSelected);
    const rows: ComposerPickerVirtualRow[] = selectedOnly.map((model) => ({
      type: "model",
      key: `selected-only:${modelKey(model)}`,
      model,
      selected: true,
      section: "pinned",
    }));
    return {
      rows,
      providerStats,
      matchingCount: selectedOnly.length,
      pinnedCount: selectedOnly.length,
      totalMatching: baseMatches.length,
      totalSelectedMatching,
      effectiveProviderFilter,
    };
  }

  const filteredMatches = effectiveProviderFilter
    ? baseMatches.filter((model) => model.provider === effectiveProviderFilter)
    : baseMatches;

  const pinnedModels = visibleModelKeys === null
    ? []
    : filteredMatches.filter((model) => visibleModelKeys.has(modelKey(model)));
  const remainingModels = visibleModelKeys === null
    ? filteredMatches
    : filteredMatches.filter((model) => !visibleModelKeys.has(modelKey(model)));

  const rows: ComposerPickerVirtualRow[] = [];

  if (pinnedModels.length > 0) {
    rows.push({
      type: "pinned-header",
      key: "pinned:header",
      count: pinnedModels.length,
    });
    for (const model of pinnedModels) {
      rows.push({
        type: "model",
        key: `pinned:${modelKey(model)}`,
        model,
        selected: true,
        section: "pinned",
      });
    }
  }

  const groupedRemaining = new Map<string, RuntimeModelEntry[]>();
  for (const model of remainingModels) {
    let list = groupedRemaining.get(model.provider);
    if (!list) {
      list = [];
      groupedRemaining.set(model.provider, list);
    }
    list.push(model);
  }

  const orderedProviders = [...groupedRemaining.keys()].sort((a, b) => a.localeCompare(b));
  for (const provider of orderedProviders) {
    const groupModels = groupedRemaining.get(provider) ?? [];
    const stat = statsMap.get(provider);
    const totalCount = stat?.totalCount ?? groupModels.length;
    const selectedCount = stat?.selectedCount ?? groupModels.filter(isSelected).length;
    if (!effectiveProviderFilter) {
      rows.push({
        type: "provider-header",
        key: `provider:${provider}`,
        provider,
        totalCount,
        selectedCount,
        allSelected: totalCount > 0 && selectedCount === totalCount,
        someSelected: selectedCount > 0 && selectedCount < totalCount,
      });
    }
    for (const model of groupModels) {
      rows.push({
        type: "model",
        key: `provider-model:${modelKey(model)}`,
        model,
        selected: isSelected(model),
        section: "provider",
      });
    }
  }

  return {
    rows,
    providerStats,
    matchingCount: filteredMatches.length,
    pinnedCount: pinnedModels.length,
    totalMatching: baseMatches.length,
    totalSelectedMatching,
    effectiveProviderFilter,
  };
}
