import { isRecord } from "@/lib/type-guards";
import { MASKED_API_KEY, readModelsConfigFile } from "@/lib/omp/models-config";

const DISCOVERY_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;

export interface DiscoveredEndpointModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
}

export class ModelsDiscoverError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ModelsDiscoverError";
    this.status = status;
  }
}

export interface DiscoverEndpointModelsOptions {
  providerName?: string;
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  auth?: "apiKey" | "none" | "oauth";
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function positiveInt(...candidates: readonly unknown[]): number | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isInteger(candidate) && candidate > 0) {
      return candidate;
    }
  }
  return undefined;
}

function nonEmptyString(...candidates: readonly unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
}

function resolveDiscoveryKey(options: DiscoverEndpointModelsOptions): string | undefined {
  if (options.auth === "none") return undefined;

  let candidate = typeof options.apiKey === "string" ? options.apiKey.trim() : "";
  if (!candidate || candidate === MASKED_API_KEY) {
    const name = typeof options.providerName === "string" ? options.providerName.trim() : "";
    if (name) {
      const stored = readModelsConfigFile().config.providers?.[name];
      if (stored?.auth === "none") return undefined;
      candidate = typeof stored?.apiKey === "string" ? stored.apiKey.trim() : "";
    } else {
      candidate = "";
    }
  }

  if (!candidate) return undefined;
  if (candidate.includes(MASKED_API_KEY)) {
    throw new ModelsDiscoverError(
      "API key contains the masked placeholder — clear the field and enter the full key",
      400,
    );
  }
  if (hasControlChars(candidate)) {
    throw new ModelsDiscoverError(
      "API key contains invalid control characters",
      400,
    );
  }
  if (candidate.startsWith("!")) {
    throw new ModelsDiscoverError(
      "Shell-command API keys (!command) are not executed during model discovery; paste a key temporarily or add models manually",
      400,
    );
  }
  if (ENV_NAME_PATTERN.test(candidate)) {
    const fromEnv = process.env[candidate]?.trim();
    return fromEnv ? fromEnv : undefined;
  }
  return candidate;
}

async function readBoundedText(response: Response, url: string): Promise<string> {
  const oversized = () =>
    new ModelsDiscoverError(`${url} answered with more than ${MAX_RESPONSE_BYTES} bytes`, 502);
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw oversized();
  }
  if (response.body === null) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw oversized();
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

function extractModels(payload: unknown): DiscoveredEndpointModel[] {
  let rows: unknown[] | undefined;
  if (isRecord(payload)) {
    if (Array.isArray(payload.data)) rows = payload.data;
    else if (Array.isArray(payload.models)) rows = payload.models;
  }
  if (!rows) {
    throw new ModelsDiscoverError(
      'The endpoint model listing has no "data" or "models" array; add models manually',
      502,
    );
  }

  const seen = new Set<string>();
  const models: DiscoveredEndpointModel[] = [];
  for (const raw of rows) {
    if (!isRecord(raw)) continue;
    const id = nonEmptyString(raw.id, raw.name);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = nonEmptyString(raw.display_name, raw.name);
    const contextWindow = positiveInt(raw.context_window, raw.context_length);
    const maxTokens = positiveInt(raw.max_output_tokens, raw.max_tokens);
    models.push({
      id,
      ...(name && name !== id ? { name } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
    });
  }
  return models;
}

/** Query a custom provider's `/models` endpoint without exposing credentials or writing disk config. */
export async function discoverEndpointModels(
  options: DiscoverEndpointModelsOptions,
): Promise<DiscoveredEndpointModel[]> {
  const baseUrlRaw = typeof options.baseUrl === "string" ? options.baseUrl.trim() : "";
  if (!baseUrlRaw) {
    throw new ModelsDiscoverError("Base URL is required before fetching models", 400);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrlRaw);
  } catch {
    throw new ModelsDiscoverError("Base URL must be a valid http:// or https:// URL", 400);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new ModelsDiscoverError("Base URL must be a valid http:// or https:// URL", 400);
  }

  const api = typeof options.api === "string" && options.api.trim()
    ? options.api.trim()
    : "openai-completions";

  if (
    api !== "openai-completions" &&
    api !== "openai-responses" &&
    api !== "anthropic-messages" &&
    api !== "typesafe"
  ) {
    throw new ModelsDiscoverError(
      `Protocol "${api}" does not support automatic model listing; add models manually`,
      400,
    );
  }

  const resolvedKey = resolveDiscoveryKey(options);
  const trimmedBase = baseUrlRaw.replace(/\/+$/, "");
  const targetUrl = api === "typesafe"
    ? (trimmedBase.endsWith("/v1") ? `${trimmedBase}/models` : `${trimmedBase}/v1/models`)
    : `${trimmedBase}/models`;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (api === "anthropic-messages") {
    headers["anthropic-version"] = "2023-06-01";
    if (resolvedKey) headers["x-api-key"] = resolvedKey;
  } else if (resolvedKey) {
    headers.Authorization = `Bearer ${resolvedKey}`;
  }

  const timeoutSignal = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;
  const doFetch = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await doFetch(targetUrl, { method: "GET", headers, signal });
  } catch (error) {
    if (options.signal?.aborted) {
      throw new ModelsDiscoverError("Model discovery aborted", 499);
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new ModelsDiscoverError(`Could not reach ${parsedUrl.origin}: ${detail}`, 502);
  }

  if (!response.ok) {
    const authHint = response.status === 401 || response.status === 403 ? "; check the API key" : "";
    throw new ModelsDiscoverError(
      `${targetUrl} answered HTTP ${response.status}${authHint}`,
      502,
    );
  }

  const bodyText = await readBoundedText(response, targetUrl);
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(bodyText);
  } catch {
    throw new ModelsDiscoverError(`${targetUrl} did not respond with valid JSON`, 502);
  }

  return extractModels(parsedBody);
}
