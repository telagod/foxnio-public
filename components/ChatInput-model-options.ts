import { formatCompactNumber } from "@/lib/format";

export interface ModelOption {
  provider: string;
  modelId: string;
  name: string;
}

export const COMPOSER_MODELS_STORAGE_KEY = "omp-composer-models";
export const COMPOSER_MODELS_CHANGE_EVENT = "omp-composer-models-change";

let fallbackVisibleModelKeys: Set<string> | null = null;
let mutationGeneration = 0;
let inFlightLoad: Promise<Set<string> | null> | null = null;
let pendingSave: { value: Set<string> | null } | null = null;
let saveDraining = false;
let pendingSaveResolvers: Array<(result: { ok: boolean; error?: string }) => void> = [];

function visibleModelKeysEqual(a: Set<string> | null, b: Set<string> | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function writeVisibleModelKeysLocal(next: Set<string> | null): void {
  fallbackVisibleModelKeys = next === null ? null : new Set(next);
  try {
    if (typeof localStorage !== "undefined") {
      if (next === null) localStorage.removeItem(COMPOSER_MODELS_STORAGE_KEY);
      else localStorage.setItem(COMPOSER_MODELS_STORAGE_KEY, JSON.stringify([...next]));
    }
  } catch {
    // Storage is optional UI state; a disabled or full store must not break settings.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(COMPOSER_MODELS_CHANGE_EVENT));
  }
}

export function readVisibleModelKeys(): Set<string> | null {
  try {
    const value = JSON.parse(localStorage.getItem(COMPOSER_MODELS_STORAGE_KEY) ?? "null");
    return Array.isArray(value)
      ? new Set(value.filter((item): item is string => typeof item === "string" && item.trim().length > 0))
      : null;
  } catch {
    return fallbackVisibleModelKeys === null ? null : new Set(fallbackVisibleModelKeys);
  }
}

/** Hydrates composer visible models from server web-settings without clobbering newer mutations or unmocked stub responses. */
export function loadVisibleModelKeysFromServer(): Promise<Set<string> | null> {
  if (inFlightLoad) return inFlightLoad;
  const startGen = mutationGeneration;
  const load = (async (): Promise<Set<string> | null> => {
    if (typeof fetch !== "function") return readVisibleModelKeys();
    try {
      const res = await fetch("/api/web-settings", { cache: "no-store" });
      if (!res.ok) return readVisibleModelKeys();
      const data: unknown = await res.json().catch(() => null);
      if (!data || typeof data !== "object" || !Object.prototype.hasOwnProperty.call(data, "composerVisibleModels")) {
        return readVisibleModelKeys();
      }
      if (mutationGeneration !== startGen) {
        return readVisibleModelKeys();
      }
      const raw = (data as { composerVisibleModels?: unknown }).composerVisibleModels;
      let next: Set<string> | null;
      if (raw === null) {
        next = null;
      } else if (Array.isArray(raw)) {
        next = new Set(raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0));
      } else {
        return readVisibleModelKeys();
      }
      if (!visibleModelKeysEqual(next, readVisibleModelKeys())) {
        writeVisibleModelKeysLocal(next);
      }
      return next;
    } catch {
      return readVisibleModelKeys();
    }
  })().finally(() => {
    if (inFlightLoad === load) inFlightLoad = null;
  });
  inFlightLoad = load;
  return load;
}

async function drainPendingSaves(): Promise<void> {
  if (saveDraining) return;
  saveDraining = true;
  try {
    while (pendingSave !== null) {
      const snapshot = pendingSave.value;
      const resolvers = pendingSaveResolvers;
      pendingSave = null;
      pendingSaveResolvers = [];
      let result: { ok: boolean; error?: string };
      try {
        if (typeof fetch !== "function") {
          result = { ok: true };
        } else {
          const payload = snapshot === null ? null : [...snapshot];
          const res = await fetch("/api/web-settings", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ composerVisibleModels: payload }),
          });
          if (!res.ok) {
            let error = `HTTP ${res.status}`;
            const data = await res.json().catch(() => null);
            if (data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string") {
              error = (data as { error: string }).error;
            }
            result = { ok: false, error };
          } else {
            result = { ok: true };
          }
        }
      } catch (error) {
        result = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      for (const resolve of resolvers) resolve(result);
    }
  } finally {
    saveDraining = false;
    if (pendingSave !== null) void drainPendingSaves();
  }
}

/** Updates composer visible models immediately locally and serializes persistence to `/api/web-settings`. */
export function saveVisibleModelKeys(next: Set<string> | null): Promise<{ ok: boolean; error?: string }> {
  mutationGeneration += 1;
  const snapshot = next === null ? null : new Set(next);
  writeVisibleModelKeysLocal(snapshot);
  pendingSave = { value: snapshot };
  return new Promise((resolve) => {
    pendingSaveResolvers.push(resolve);
    void drainPendingSaves();
  });
}

export function resetVisibleModelKeysSyncForTests(): void {
  fallbackVisibleModelKeys = null;
  mutationGeneration = 0;
  inFlightLoad = null;
  pendingSave = null;
  saveDraining = false;
  pendingSaveResolvers = [];
}

export function compareModelOptions(collator: Intl.Collator, a: ModelOption, b: ModelOption): number {
  return collator.compare(a.name || a.modelId, b.name || b.modelId)
    || collator.compare(a.provider, b.provider)
    || collator.compare(a.modelId, b.modelId);
}

export function filterModelOptions(options: ModelOption[], query: string, locale: string): ModelOption[] {
  const normalizedQuery = query.trim().toLocaleLowerCase(locale);
  if (!normalizedQuery) return options;
  return options.filter((option) => (
    option.name.toLocaleLowerCase(locale).includes(normalizedQuery)
    || option.modelId.toLocaleLowerCase(locale).includes(normalizedQuery)
    || option.provider.toLocaleLowerCase(locale).includes(normalizedQuery)
  ));
}

export function formatTokenCount(tokens: number, locale: string): string {
  return formatCompactNumber(tokens, locale);
}
