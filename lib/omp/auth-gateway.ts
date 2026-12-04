import { type ChildProcessWithoutNullStreams, spawn } from "child_process";
import { homedir } from "os";
import { createInterface } from "readline";
import { sanitizeProjectCommandEnvironment } from "../project-command-env";
import { OMP_NOT_FOUND, resolveOmpBin, wrapWindowsScript } from "./omp-cli";

/**
 * Shared `omp auth-gateway stdio` child: omp's own credentials (OAuth
 * subscriptions included) and models behind its gateway routes, as JSON
 * lines — `{id, path, body}` in, `{id, status, body}` out, after a
 * `{ready: true}` line. Lazily started and idle-killed like the utility RPC
 * process (lib/omp/rpc-utility.ts): a cold start costs ~4s.
 */

const READY_TIMEOUT_MS = 60_000;
const IDLE_KILL_MS = 300_000;

export interface AuthGatewayResponse {
  status: number;
  body: unknown;
}

interface Pending {
  resolve(response: AuthGatewayResponse): void;
  reject(error: Error): void;
}

interface Gateway {
  child: ChildProcessWithoutNullStreams;
  ready: Promise<void>;
  pending: Map<number, Pending>;
}

interface AuthGatewayState {
  gateway: Gateway | null;
  idleTimer: NodeJS.Timeout | undefined;
  inFlight: number;
  nextId: number;
}

declare global {
  var __ompAuthGatewayState: AuthGatewayState | undefined;
}

function getState(): AuthGatewayState {
  if (!globalThis.__ompAuthGatewayState) {
    globalThis.__ompAuthGatewayState = { gateway: null, idleTimer: undefined, inFlight: 0, nextId: 1 };
    const cleanup = () => disposeAuthGateway();
    process.once("exit", cleanup);
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
  }
  return globalThis.__ompAuthGatewayState;
}

/** Stop the shared gateway now; it exits once stdin ends. Safe to call any time. */
export function disposeAuthGateway(): void {
  const state = globalThis.__ompAuthGatewayState;
  if (!state) return;
  clearTimeout(state.idleTimer);
  const gateway = state.gateway;
  state.gateway = null;
  if (!gateway) return;
  gateway.child.stdin.end();
  setTimeout(() => gateway.child.kill(), 5_000).unref?.();
}

function startGateway(state: AuthGatewayState): Gateway {
  const bin = resolveOmpBin();
  if (!bin) throw new Error(OMP_NOT_FOUND);
  // Same environment rules as RpcProcess: no named profile, no project env leaks.
  const env = sanitizeProjectCommandEnvironment({ ...process.env });
  delete env.OMP_PROFILE;
  delete env.PI_PROFILE;
  const target = wrapWindowsScript(bin, ["auth-gateway", "stdio"]);
  const child = spawn(target.file, target.args, { cwd: homedir(), env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  child.stdin.on("error", () => {});
  child.stdout.on("error", () => {});

  const pending = new Map<number, Pending>();
  let stderrTail = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2_000);
  });
  const { promise: ready, resolve: resolveReady, reject: rejectReady } = Promise.withResolvers<void>();
  ready.catch(() => {});
  // Free the slot so the next request respawns, and kill the hung child.
  const readyTimer = setTimeout(() => {
    fail(new Error("omp auth-gateway did not become ready"));
    child.kill();
  }, READY_TIMEOUT_MS);
  readyTimer.unref?.();

  createInterface({ input: child.stdout }).on("line", (line) => {
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (!frame || typeof frame !== "object") return;
    const record = frame as { ready?: unknown; id?: unknown; status?: unknown; body?: unknown };
    if (record.ready === true) {
      clearTimeout(readyTimer);
      resolveReady();
      return;
    }
    const entry = typeof record.id === "number" ? pending.get(record.id) : undefined;
    if (!entry || typeof record.status !== "number") return;
    pending.delete(record.id as number);
    entry.resolve({ status: record.status, body: record.body });
  });

  const gateway: Gateway = { child, ready, pending };
  const fail = (error: Error) => {
    clearTimeout(readyTimer);
    rejectReady(error);
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    if (state.gateway === gateway) state.gateway = null;
  };
  child.on("exit", (code, signal) => {
    fail(new Error(`omp auth-gateway exited (code ${code ?? "null"}, signal ${signal ?? "none"})${stderrTail ? `: ${stderrTail.slice(-500)}` : ""}`));
  });
  child.on("error", fail);
  return gateway;
}

/**
 * Run one request (`POST path` with a JSON `body`, or `GET path` when `body` is undefined) through omp's auth gateway.
 * Abort rejects the caller only; the gateway finishes the request and drops the reply.
 */
export async function authGatewayRequest(path: string, body: unknown, signal: AbortSignal): Promise<AuthGatewayResponse> {
  const state = getState();
  clearTimeout(state.idleTimer);
  state.inFlight++;
  try {
    const gateway = (state.gateway ??= startGateway(state));
    const aborted = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    aborted.catch(() => {});
    await Promise.race([gateway.ready, aborted]);
    const id = state.nextId++;
    const { promise, resolve, reject } = Promise.withResolvers<AuthGatewayResponse>();
    gateway.pending.set(id, { resolve, reject });
    const frame = body === undefined ? { id, method: "GET", path } : { id, path, body };
    gateway.child.stdin.write(`${JSON.stringify(frame)}\n`);
    try {
      return await Promise.race([promise, aborted]);
    } finally {
      gateway.pending.delete(id);
    }
  } finally {
    if (--state.inFlight === 0) {
      state.idleTimer = setTimeout(disposeAuthGateway, IDLE_KILL_MS);
      state.idleTimer.unref?.();
    }
  }
}

export async function authGatewayGet(path: string, signal: AbortSignal): Promise<AuthGatewayResponse> {
  return authGatewayRequest(path, undefined, signal);
}

export interface AuthGatewayJudgeModel {
  id: string;
  name: string;
  provider: string;
  api: string;
  kind: "judge";
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
}

/** Query omp's auth-gateway `/v1/models` for native non-chat `kind: "judge"` System-1 models (e.g. `commandcode/typesafe/jev`). */
export async function listAuthGatewayJudgeModels(signal?: AbortSignal): Promise<AuthGatewayJudgeModel[]> {
  try {
    const effectiveSignal = signal ?? AbortSignal.timeout(15_000);
    const res = await authGatewayGet("/v1/models", effectiveSignal);
    if (res.status !== 200 || !res.body || typeof res.body !== "object") return [];
    const data = (res.body as { data?: unknown }).data;
    if (!Array.isArray(data)) return [];
    const out: AuthGatewayJudgeModel[] = [];
    for (const row of data) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      if (r.kind !== "judge") continue;
      const rawId = typeof r.id === "string" ? r.id.trim() : "";
      const provider = typeof r.owned_by === "string" ? r.owned_by.trim() : "";
      const api = typeof r.api === "string" ? r.api.trim() : "";
      if (!rawId || !provider || !api) continue;
      const id = rawId.startsWith(`${provider}/`) ? rawId.slice(provider.length + 1) : rawId;
      const name = typeof r.display_name === "string" && r.display_name.trim() ? r.display_name.trim() : id;
      const input = Array.isArray(r.input_modalities)
        ? r.input_modalities.filter((x): x is string => typeof x === "string")
        : undefined;
      out.push({
        id,
        name,
        provider,
        api,
        kind: "judge",
        ...(input ? { input } : {}),
        ...(typeof r.context_length === "number" ? { contextWindow: r.context_length } : {}),
        ...(typeof r.max_output_tokens === "number" ? { maxTokens: r.max_output_tokens } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}
