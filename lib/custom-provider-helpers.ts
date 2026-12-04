import type { ModelEntry } from "@/components/ModelsConfig-types";

/** Masked sentinel returned by GET /api/models-config in place of real secrets. */
export const MASKED_API_KEY = "••••••••";

/** Valid lowercase identifier usable as a YAML key in ~/.omp/agent/models.yml. */
export const CUSTOM_PROVIDER_ID_PATTERN = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;

const CAPACITY_PATTERN = /^(\d+(?:\.\d+)?)([km])?$/i;
const CAPACITY_SCALE = { k: 1_000, m: 1_000_000 } as const;

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Parse a decimal or K/M-suffixed token count (e.g. `256K`, `1M`, `131072`).
 * Blank returns `undefined`; unreadable text returns `NaN`.
 */
export function parseCapacity(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  const match = CAPACITY_PATTERN.exec(trimmed);
  if (match === null) return Number.NaN;
  const suffix = match[2]?.toLowerCase();
  const scale = suffix === "k" || suffix === "m" ? CAPACITY_SCALE[suffix] : 1;
  const scaled = Number(match[1]) * scale;
  const rounded = Math.round(scaled);
  return Math.abs(scaled - rounded) < 1e-6 ? rounded : scaled;
}

/** Format a positive integer token count into concise K/M text when exact. */
export function formatCapacity(value: number): string {
  if (!Number.isInteger(value) || value <= 0) return String(value);
  if (value % CAPACITY_SCALE.m === 0) return `${String(value / CAPACITY_SCALE.m)}M`;
  if (value % CAPACITY_SCALE.k === 0) return `${String(value / CAPACITY_SCALE.k)}K`;
  return String(value);
}

/** Verify a Base URL parses cleanly as `http:` or `https:`. */
export function validateBaseUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Validate a newly entered write-only API key draft. */
export function validateApiKeyDraft(raw: string): "keyIllegalCharacters" | "keyMaskedCorrupted" | undefined {
  if (raw.includes(MASKED_API_KEY)) return "keyMaskedCorrupted";
  if (hasControlChars(raw)) return "keyIllegalCharacters";
  return undefined;
}

export type CustomModelsValidationKey =
  | "modelIdRequired"
  | "modelIdDuplicate"
  | "modelContextInvalid"
  | "modelMaxTokensInvalid"
  | "modelCostIncomplete";

export interface CustomModelsValidationFailure {
  index: number;
  key: CustomModelsValidationKey;
}

/** Validate custom provider model rows against OMP models.yml rules. */
export function validateCustomModels(models: readonly ModelEntry[]): CustomModelsValidationFailure | undefined {
  const seen = new Set<string>();
  for (let index = 0; index < models.length; index += 1) {
    const model = models[index];
    const trimmed = typeof model.id === "string" ? model.id.trim() : "";
    if (!trimmed) return { index, key: "modelIdRequired" };
    if (seen.has(trimmed)) return { index, key: "modelIdDuplicate" };
    seen.add(trimmed);

    if (
      model.contextWindow !== undefined &&
      (!Number.isInteger(model.contextWindow) || model.contextWindow <= 0)
    ) {
      return { index, key: "modelContextInvalid" };
    }
    if (
      model.maxTokens !== undefined &&
      (!Number.isInteger(model.maxTokens) || model.maxTokens <= 0)
    ) {
      return { index, key: "modelMaxTokensInvalid" };
    }
    if (model.cost) {
      const fields = [
        model.cost.input,
        model.cost.output,
        model.cost.cacheRead,
        model.cost.cacheWrite,
      ];
      const definedCount = fields.filter((value) => value !== undefined).length;
      if (definedCount > 0) {
        const allValid = fields.every((value) => typeof value === "number" && Number.isFinite(value));
        if (!allValid) return { index, key: "modelCostIncomplete" };
      }
    }
  }
  return undefined;
}

/** Normalize a model row before persistence while preserving unknown fields. */
export function cleanModelForSave(model: ModelEntry): ModelEntry {
  const next: ModelEntry = { ...model, id: model.id.trim() };
  if (typeof next.name === "string" && next.name.trim() === "") {
    delete next.name;
  } else if (typeof next.name === "string") {
    next.name = next.name.trim();
  }
  if (typeof next.api === "string" && next.api.trim() === "") {
    delete next.api;
  }
  if (next.cost) {
    const { input, output, cacheRead, cacheWrite } = next.cost;
    if (
      input === undefined &&
      output === undefined &&
      cacheRead === undefined &&
      cacheWrite === undefined
    ) {
      delete next.cost;
    }
  }
  return next;
}
