import { type ChildProcessWithoutNullStreams, spawn } from "child_process";
import { existsSync, readdirSync, readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { createInterface } from "readline";
import { parse } from "yaml";
import { sanitizeProjectCommandEnvironment } from "../project-command-env";
import { isRecord } from "../type-guards";
import { OMP_NOT_FOUND, resolveOmpBin, wrapWindowsScript } from "./omp-cli";
import { getAgentDir } from "./paths";

const TINY_WORKER_ARG = "__omp_worker_tiny_inference";
const TINY_WORKER_MODEL_ENV = "OMP_TINY_WORKER_MODEL";
const IDLE_KILL_MS = 300_000;
const LOAD_TIMEOUT_MS = 600_000;
const CHAT_COLD_TIMEOUT_MS = 600_000;
const CHAT_WARM_TIMEOUT_MS = 120_000;

export type BuiltinLocalModelKey =
  | "lfm2-1.2b"
  | "gemma-3-1b"
  | "qwen2.5-1.5b"
  | "llama3.2:3b"
  | "lfm2.5-230m";

export interface BuiltinLocalModelSpec {
  key: BuiltinLocalModelKey;
  repo: string;
  label: string;
  description: string;
  recommended?: boolean;
}

export interface BuiltinLocalModelInfo extends BuiltinLocalModelSpec {
  selector: `local/${BuiltinLocalModelKey}`;
  cached: boolean;
}

export const DEFAULT_BUILTIN_LOCAL_MODEL_KEY: BuiltinLocalModelKey = "lfm2-1.2b";

export const OMP_BUILTIN_LOCAL_MODELS: readonly BuiltinLocalModelSpec[] = [
  {
    key: "lfm2-1.2b",
    repo: "onnx-community/LFM2-1.2B-ONNX",
    label: "LFM2 1.2B",
    description: "Recommended local memory/distill model (~900 MB q4)",
    recommended: true,
  },
  {
    key: "gemma-3-1b",
    repo: "onnx-community/gemma-3-1b-it-ONNX",
    label: "Gemma 3 1B",
    description: "Balanced consolidation & dedup (~800 MB q4)",
  },
  {
    key: "qwen2.5-1.5b",
    repo: "onnx-community/Qwen2.5-1.5B-Instruct",
    label: "Qwen2.5 1.5B",
    description: "Fine-grained atomic fact extraction (~1.1 GB q4)",
  },
  {
    key: "llama3.2:3b",
    repo: "onnx-community/Llama-3.2-3B-Instruct-ONNX",
    label: "Llama 3.2 3B",
    description: "Higher capacity local classifier & writer (~2.0 GB q4)",
  },
  {
    key: "lfm2.5-230m",
    repo: "LiquidAI/LFM2.5-230M-ONNX",
    label: "LFM2.5 230M",
    description: "Smallest fastest triage model (~214 MB q4)",
  },
] as const;

const MODEL_SPEC_BY_KEY = new Map<string, BuiltinLocalModelSpec>(
  OMP_BUILTIN_LOCAL_MODELS.map((spec) => [spec.key, spec]),
);

export interface TinyLocalProgressEvent {
  modelKey: BuiltinLocalModelKey;
  status: string;
  name?: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

export interface TinyLocalChatMessage {
  role: "system" | "user";
  content: string;
}

interface PendingWorkerRequest {
  kind: "load" | "chat";
  resolve(value: string): void;
  reject(error: Error): void;
  onProgress?: (event: TinyLocalProgressEvent) => void;
}

interface TinyLocalWorkerEntry {
  modelKey: BuiltinLocalModelKey;
  child: ChildProcessWithoutNullStreams;
  loaded: boolean;
  inFlight: number;
  nextId: number;
  idleTimer: NodeJS.Timeout | undefined;
  pending: Map<string, PendingWorkerRequest>;
  failAll(error: Error): void;
}

interface TinyLocalWorkerProcessState {
  workers: Map<BuiltinLocalModelKey, TinyLocalWorkerEntry>;
}

declare global {
  var __ompTinyLocalWorkers: TinyLocalWorkerProcessState | undefined;
}

function getWorkerState(): TinyLocalWorkerProcessState {
  if (!globalThis.__ompTinyLocalWorkers) {
    globalThis.__ompTinyLocalWorkers = { workers: new Map() };
    const cleanup = () => disposeAllTinyLocalWorkers();
    process.once("exit", cleanup);
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
  }
  return globalThis.__ompTinyLocalWorkers;
}

/** Check whether `value` matches an ONNX-supported OMP built-in local model key. */
export function isBuiltinLocalModelKey(value: string): value is BuiltinLocalModelKey {
  return MODEL_SPEC_BY_KEY.has(value.trim());
}

/** Look up the metadata spec for a built-in local model key. */
export function getBuiltinLocalModelSpec(key: BuiltinLocalModelKey): BuiltinLocalModelSpec {
  const spec = MODEL_SPEC_BY_KEY.get(key);
  if (!spec) throw new Error(`Unknown OMP built-in local model: ${key}`);
  return spec;
}

/** Extract a supported local model key from either `<key>` or `local/<key>`. */
export function extractBuiltinLocalModelKey(selector: string): BuiltinLocalModelKey | null {
  const clean = selector.trim().replace(/:(?:off|minimal|low|medium|high|xhigh|max)$/i, "");
  if (!clean) return null;
  const candidate = clean.startsWith("local/") ? clean.slice("local/".length) : clean;
  return isBuiltinLocalModelKey(candidate) ? candidate : null;
}

function hasOnnxWeightsInDir(dir: string, depth: number): boolean {
  if (!existsSync(dir)) return false;
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && (entry.name.endsWith(".onnx") || entry.name.endsWith(".onnx_data"))) {
        return true;
      }
      if (depth > 0 && entry.isDirectory()) {
        if (hasOnnxWeightsInDir(join(dir, entry.name), depth - 1)) return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

/** Check whether a built-in tiny local model has cached ONNX weights on disk. */
export function isTinyLocalModelCached(modelKey: BuiltinLocalModelKey, agentDir?: string): boolean {
  const spec = MODEL_SPEC_BY_KEY.get(modelKey);
  if (!spec) return false;
  const root = agentDir ?? getAgentDir();
  const repoSegments = spec.repo.split("/").filter(Boolean);
  const modelDir = join(root, "cache", "tiny-models", ...repoSegments);
  return hasOnnxWeightsInDir(modelDir, 2);
}

/** List all ONNX-compatible OMP built-in local models with their disk cache status. */
export function listBuiltinLocalModels(agentDir?: string): BuiltinLocalModelInfo[] {
  return OMP_BUILTIN_LOCAL_MODELS.map((spec) => ({
    ...spec,
    selector: `local/${spec.key}`,
    cached: isTinyLocalModelCached(spec.key, agentDir),
  }));
}

function readTinyProviderEnvOverrides(agentDir?: string): { device?: string; dtype?: string } {
  const configFile = join(agentDir ?? getAgentDir(), "config.yml");
  if (!existsSync(configFile)) return {};
  try {
    const parsed = parse(readFileSync(configFile, "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed.providers)) return {};
    const providers = parsed.providers;
    const rawDevice = typeof providers.tinyModelDevice === "string" ? providers.tinyModelDevice.trim() : "";
    const rawDtype = typeof providers.tinyModelDtype === "string" ? providers.tinyModelDtype.trim() : "";
    return {
      ...(rawDevice && rawDevice !== "default" ? { device: rawDevice } : {}),
      ...(rawDtype && rawDtype !== "default" ? { dtype: rawDtype } : {}),
    };
  } catch {
    return {};
  }
}

function killWorkerProcess(entry: TinyLocalWorkerEntry, immediate: boolean): void {
  clearTimeout(entry.idleTimer);
  try {
    entry.child.stdin.end();
  } catch {
    // Ignore already-closed stdin.
  }
  if (immediate) {
    try {
      entry.child.kill("SIGKILL");
    } catch {
      // Ignore already-exited child.
    }
    return;
  }
  // `worker.ts` SIGKILLs itself when stdin ends; backstop with a delayed SIGKILL.
  setTimeout(() => {
    try {
      entry.child.kill("SIGKILL");
    } catch {
      // Ignore already-exited child.
    }
  }, 3_000).unref?.();
}

/** Dispose one resident tiny local worker process (or all if omitted). */
export function disposeTinyLocalWorker(modelKey?: BuiltinLocalModelKey, immediate = false): void {
  const state = globalThis.__ompTinyLocalWorkers;
  if (!state) return;
  if (modelKey) {
    const entry = state.workers.get(modelKey);
    if (!entry) return;
    state.workers.delete(modelKey);
    killWorkerProcess(entry, immediate);
    return;
  }
  for (const [key, entry] of state.workers.entries()) {
    state.workers.delete(key);
    killWorkerProcess(entry, immediate);
  }
}

/** Dispose all resident tiny local worker processes cleanly. */
export function disposeAllTinyLocalWorkers(): void {
  disposeTinyLocalWorker(undefined, false);
}

function startWorker(state: TinyLocalWorkerProcessState, modelKey: BuiltinLocalModelKey): TinyLocalWorkerEntry {
  const bin = resolveOmpBin();
  if (!bin) throw new Error(OMP_NOT_FOUND);
  const env = sanitizeProjectCommandEnvironment({
    ...process.env,
    [TINY_WORKER_MODEL_ENV]: modelKey,
  });
  delete env.OMP_PROFILE;
  delete env.PI_PROFILE;
  const overrides = readTinyProviderEnvOverrides();
  if (overrides.device && !env.PI_TINY_DEVICE) env.PI_TINY_DEVICE = overrides.device;
  if (overrides.dtype && !env.PI_TINY_DTYPE) env.PI_TINY_DTYPE = overrides.dtype;

  const target = wrapWindowsScript(bin, [TINY_WORKER_ARG]);
  const child = spawn(target.file, target.args, {
    cwd: homedir(),
    env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdin.on("error", () => {});
  child.stdout.on("error", () => {});

  const pending = new Map<string, PendingWorkerRequest>();
  let stderrTail = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2_000);
  });

  const entry: TinyLocalWorkerEntry = {
    modelKey,
    child,
    loaded: false,
    inFlight: 0,
    nextId: 1,
    idleTimer: undefined,
    pending,
    failAll(error: Error) {
      clearTimeout(entry.idleTimer);
      for (const req of pending.values()) req.reject(error);
      pending.clear();
      if (state.workers.get(modelKey) === entry) {
        state.workers.delete(modelKey);
      }
    },
  };

  createInterface({ input: child.stdout }).on("line", (line) => {
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (!frame || typeof frame !== "object") return;
    const msg = frame as Record<string, unknown>;
    const id = typeof msg.id === "string" ? msg.id : "";
    const req = id ? pending.get(id) : undefined;
    if (!req) return;

    const type = typeof msg.type === "string" ? msg.type : "";
    if (type === "progress") {
      if (req.onProgress && msg.event && typeof msg.event === "object") {
        const ev = msg.event as Record<string, unknown>;
        req.onProgress({
          modelKey,
          status: typeof ev.status === "string" ? ev.status : "progress",
          ...(typeof ev.name === "string" ? { name: ev.name } : {}),
          ...(typeof ev.file === "string" ? { file: ev.file } : {}),
          ...(typeof ev.progress === "number" ? { progress: ev.progress } : {}),
          ...(typeof ev.loaded === "number" ? { loaded: ev.loaded } : {}),
          ...(typeof ev.total === "number" ? { total: ev.total } : {}),
        });
      }
      return;
    }

    pending.delete(id);
    if (type === "loaded") {
      entry.loaded = true;
      req.resolve("");
      return;
    }
    if (type === "text") {
      entry.loaded = true;
      req.resolve(typeof msg.text === "string" ? msg.text : "");
      return;
    }
    if (type === "error") {
      const errMsg = typeof msg.error === "string" && msg.error.trim() ? msg.error.trim() : "Tiny worker request failed";
      req.reject(new Error(errMsg));
      return;
    }
    if (type === "pong") {
      req.resolve("pong");
    }
  });

  child.on("exit", (code, signal) => {
    entry.failAll(
      new Error(
        `omp tiny worker (${modelKey}) exited (code ${code ?? "null"}, signal ${signal ?? "none"})${stderrTail ? `: ${stderrTail.slice(-500)}` : ""}`,
      ),
    );
  });
  child.on("error", (err) => {
    entry.failAll(err instanceof Error ? err : new Error(String(err)));
  });

  state.workers.set(modelKey, entry);
  return entry;
}

async function sendWorkerCommand(
  modelKey: BuiltinLocalModelKey,
  kind: "load" | "chat",
  payloadBuilder: (id: string) => Record<string, unknown>,
  timeoutMs: number,
  signal: AbortSignal,
  onProgress?: (event: TinyLocalProgressEvent) => void,
): Promise<string> {
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error("Cancelled");
  }
  const state = getWorkerState();
  const entry = state.workers.get(modelKey) ?? startWorker(state, modelKey);
  clearTimeout(entry.idleTimer);
  entry.inFlight += 1;

  const id = String(entry.nextId++);
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  entry.pending.set(id, { kind, resolve, reject, onProgress });

  const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  const abortedPromise = new Promise<never>((_, rej) => {
    const onAbort = () => {
      const reason = combinedSignal.reason;
      const err = reason instanceof Error ? reason : new Error(signal.aborted ? "Cancelled" : `Timed out after ${timeoutMs}ms`);
      // Kill the worker immediately if aborted while executing so hung downloads/ONNX loads stop cleanly.
      if (signal.aborted) {
        disposeTinyLocalWorker(modelKey, true);
      }
      rej(err);
    };
    if (combinedSignal.aborted) {
      onAbort();
    } else {
      combinedSignal.addEventListener("abort", onAbort, { once: true });
    }
  });
  abortedPromise.catch(() => {});

  try {
    entry.child.stdin.write(`${JSON.stringify(payloadBuilder(id))}\n`);
    return await Promise.race([promise, abortedPromise]);
  } finally {
    entry.pending.delete(id);
    entry.inFlight = Math.max(0, entry.inFlight - 1);
    if (entry.inFlight === 0 && state.workers.get(modelKey) === entry) {
      entry.idleTimer = setTimeout(() => disposeTinyLocalWorker(modelKey, false), IDLE_KILL_MS);
      entry.idleTimer.unref?.();
    }
  }
}

/** Ensure the built-in ONNX model is downloaded and warm in its worker process. */
export async function tinyLocalLoad(
  modelKey: BuiltinLocalModelKey,
  signal: AbortSignal,
  onProgress?: (event: TinyLocalProgressEvent) => void,
): Promise<void> {
  getBuiltinLocalModelSpec(modelKey);
  await sendWorkerCommand(
    modelKey,
    "load",
    (id) => ({ type: "load", id }),
    LOAD_TIMEOUT_MS,
    signal,
    onProgress,
  );
}

/** Run greedy local text generation via OMP's built-in tiny worker. */
export async function tinyLocalChat(
  modelKey: BuiltinLocalModelKey,
  messages: readonly TinyLocalChatMessage[],
  options: {
    maxNewTokens?: number;
    prefill?: string;
    stop?: string;
    signal: AbortSignal;
    onProgress?: (event: TinyLocalProgressEvent) => void;
  },
): Promise<string> {
  getBuiltinLocalModelSpec(modelKey);
  const worker = globalThis.__ompTinyLocalWorkers?.workers.get(modelKey);
  const timeoutMs = worker?.loaded ? CHAT_WARM_TIMEOUT_MS : CHAT_COLD_TIMEOUT_MS;
  return sendWorkerCommand(
    modelKey,
    "chat",
    (id) => ({
      type: "chat",
      id,
      messages,
      maxNewTokens: Math.max(1, Math.min(2048, options.maxNewTokens ?? 256)),
      ...(options.prefill !== undefined ? { prefill: options.prefill } : {}),
      ...(options.stop !== undefined ? { stop: options.stop } : {}),
    }),
    timeoutMs,
    options.signal,
    options.onProgress,
  );
}
