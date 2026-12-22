import { randomUUID } from "node:crypto";
import type { HostToolDefinition } from "./pi-types";
import { formatSessionOriginHeader, type MessageOrigin, type SessionOriginRef } from "./message-origin";
import { listOmpMemoryBanks, queryOmpMemories, type OmpMemorySourceTable } from "./omp/memory-store";
import {
  collectMemoryDistillationDigest,
  curateOmpMemories,
  writeOmpKnowledge,
  type DistillFocus,
  type MemoryCurationOp,
  type WriteOmpKnowledgeInput,
} from "./omp/memory-distill";
import type { AgentConfirmPayload } from "./types";
import { isRecord } from "./type-guards";
import { DEFAULT_AGENT_TOOL_CHAIN_DEPTH, MAX_AGENT_TOOL_CHAIN_DEPTH, UNLIMITED_AGENT_TOOL_CHAIN_DEPTH } from "./agent-tool-limits";
import { startsUnasked, type AgentToolHost } from "./agent-tool-hosts";
import { GITHUB_TOOL_DEFINITIONS, GITHUB_TOOL_NAMES, executeGithubTool, type GithubToolOps } from "./github/tools";

/**
 * Server-side agent tools for issue #275: tools an agent running inside
 * omp-web can call to reach *other* top-level omp-web sessions. omp's own
 * `task` tool and `write agent://<id>` only work inside one omp process,
 * so cross-session work has to be answered by the omp-web server itself —
 * never by an attached browser tab (the issue's key requirement: these
 * tools keep working with no tab open).
 *
 * This module is deliberately pure: it knows nothing about RpcProcess,
 * the session registry, or the session files. The caller (lib/rpc-manager)
 * supplies those through AgentToolSessionOps, which keeps the validation,
 * gating, attribution and loop-guard logic unit-testable without a live
 * omp child. The only omp-web surface this module touches is the
 * HostToolDefinition shape omp already understands for set_host_tools.
 */

/** Tools the server answers itself. Browser-routed tools are unaffected. */
export const AGENT_TOOL_NAMES = new Set(["list_sessions", "new_session", "send_to_session", ...GITHUB_TOOL_NAMES]);

export const AGENT_TOOL_DEFINITIONS: HostToolDefinition[] = [
  {
    name: "list_sessions",
    description:
      "List omp-web sessions on every host (ID, name, working directory, host, running or idle) so send_to_session can address one without the user copying IDs.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "new_session",
    description:
      "Start an independent omp-web session. Registered pooled projects receive an isolated worktree on an eligible worker. Set shareWorkspace to keep unpublished parent workspace dependencies on the calling session's owner. Returns its session ID.",
    parameters: {
      type: "object",
      properties: {
        cwd: { type: "string", description: "Project directory. Defaults to the calling session's directory." },
        prompt: { type: "string", description: "First message for the new session. If omitted, the session is created idle." },
        model: { type: "string", description: "Model as \"provider/modelId\", e.g. \"anthropic/claude-sonnet-4-5\"." },
        provider: { type: "string", description: "Model provider, used with modelId instead of model." },
        modelId: { type: "string", description: "Model ID, used with provider instead of model." },
        name: { type: "string", description: "Display name for the new session." },
        host: { type: "string", description: "Explicit host id or label from list_sessions. Omit to place independent pooled work automatically; standalone projects stay on the calling session's host." },
        shareWorkspace: { type: "boolean", description: "Keep the new session on the calling session's host and exact directory when it depends on unpublished parent work. Defaults to false." },
        worktree: { type: "boolean", description: "Create an isolated git worktree on a new branch for this standalone local session so parallel tasks never collide in the main checkout. Pooled projects provision worktrees automatically." },
        branch: { type: "string", description: "Optional git branch name when worktree is true (defaults to an auto-generated fox/<slug> branch)." },
      },
    },
  },
  {
    name: "send_to_session",
    description:
      "Send a message to another omp-web session by ID. If the target is not running it is resumed first, as when a user opens it. An idle target starts a new turn with it; a running target gets it as a steer of its current turn. Delivered messages carry trusted source metadata and explicitly tell the receiving agent they were not typed by the user.",
    parameters: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "Target session ID (see list_sessions)." },
        message: { type: "string", description: "Message to deliver to the target session." },
        wait: {
          type: "boolean",
          description:
            "When true, wait for the target turn to finish (up to waitTimeoutMs) and return its final assistant text. When false, return as soon as the target accepts the message.",
        },
        waitTimeoutMs: { type: "number", description: "Maximum wait for a waited delivery, in milliseconds. Defaults to 120000, capped at 300000." },
      },
      required: ["sessionId", "message"],
    },
  },
  ...GITHUB_TOOL_DEFINITIONS,
];

/** A message that would also be rejected by the HTTP body limit is too big to relay. */
export const MAX_AGENT_TOOL_MESSAGE_CHARS = 100_000;
/** Per-source rate cap: a runaway agent cannot spam sessions faster than this. */
export const MAX_AGENT_TOOL_CALLS_PER_MINUTE = 20;
/** Chain-depth cap: see lib/agent-tool-limits.ts. */
export { DEFAULT_AGENT_TOOL_CHAIN_DEPTH, MAX_AGENT_TOOL_CHAIN_DEPTH, MIN_AGENT_TOOL_CHAIN_DEPTH, UNLIMITED_AGENT_TOOL_CHAIN_DEPTH } from "./agent-tool-limits";
export const DEFAULT_WAIT_TIMEOUT_MS = 120_000;
export const MAX_WAIT_TIMEOUT_MS = 300_000;

export interface AgentToolSessionSummary {
  id: string;
  name?: string;
  cwd?: string;
  running: boolean;
  /** The host's label. */
  host: string;
}

/** A session as the ops layer lists it; executeAgentTool names its host. */
export type AgentToolSessionRow = Omit<AgentToolSessionSummary, "host"> & { hostId: string };

export interface AgentToolCreateSessionInput {
  cwd: string;
  hostId: string;
  explicitHost: boolean;
  shareWorkspace: boolean;
  /** Already sender-attributed by executeAgentTool, or null for an idle session. */
  prompt: string | null;
  clientMessageId?: string;
  origin?: MessageOrigin;
  provider?: string;
  modelId?: string;
  name?: string;
  worktree?: boolean;
  branch?: string;
}

export interface AgentToolDeliverInput {
  sessionId: string;
  clientMessageId: string;
  /** The sender-attributed message and its origin for the delivery deliver picks. */
  attribute(delivery: AgentToolDeliverResult["delivery"]): { message: string; origin: MessageOrigin };
  wait: boolean;
  waitTimeoutMs: number;
  /**
   * Called once the target accepted the message, before any wait for its turn: the hop is recorded
   * then, so a person writing to the target during the wait ends the chain instead of being overwritten.
   */
  onAccepted?: () => void;
}

export interface AgentToolDeliverResult {
  accepted: boolean;
  targetSessionId: string;
  delivery: "prompt" | "steer" | "followUp";
  targetSessionName?: string | null;
  targetSession?: SessionOriginRef | null;
  /** True only when wait was requested and the turn actually finished. */
  waited: boolean;
  /** Final assistant text of the waited turn, or null when wait was false. */
  responseText: string | null;
}

export interface AgentToolCreateSessionResult {
  sessionId: string;
  sessionName: string | null;
  worktreeBranch?: string;
  session: SessionOriginRef;
}

/** Session operations supplied by lib/rpc-manager; fakes replace them in tests. */
export interface AgentToolSessionOps {
  listSessions(): Promise<AgentToolSessionRow[]>;
  listHosts(): AgentToolHost[];
  /** Authorize the actual physical owner before any preparation or spawn. */
  createSession(input: AgentToolCreateSessionInput, authorize: (host: AgentToolHost) => Promise<boolean>): Promise<AgentToolCreateSessionResult>;
  deliver(input: AgentToolDeliverInput): Promise<AgentToolDeliverResult>;
  /** The host a session lives on; null when no host has it. */
  sessionHostId(sessionId: string): Promise<string | null>;
  /** The `agentMessagesUnasked` setting. */
  messagesUnasked(): boolean;
  /** The GitHub tools' `gh` runner, host list and write setting. */
  github: GithubToolOps;
}

export interface AgentToolContext {
  sourceSessionId: string;
  sourceSessionName: string | null;
  /** Native host_tool_call identity, retained unchanged across replay. */
  sourceRequestId: string;
  sourceCwd: string;
  /** The host the calling session runs on; "local" is this machine. */
  sourceHostId: string;
  sourceHostLabel: string;
  /** The off-by-default Settings gate (lib/web-settings agentToolsEnabled). */
  enabled: boolean;
  /** The chain-depth cap (lib/web-settings agentToolChainDepth); 0 is no cap, DEFAULT_AGENT_TOOL_CHAIN_DEPTH when absent. */
  maxChainDepth?: number;
  guard: AgentToolGuard;
  /** Ask the calling session's user; resolves false when declined or the dialog is dropped. */
  confirm(title: string, payload?: AgentConfirmPayload): Promise<boolean>;
  /** Aborted by omp's host_tool_cancel for this call; a GitHub write checks it last, before posting. */
  signal?: AbortSignal;
}

interface ChainState {
  depth: number;
  /** Sessions the chain passed through, newest last, each with its epoch when the hop was made. */
  hops: ReadonlyArray<{ sessionId: string; epoch: number }>;
}

const EMPTY_CHAIN: ChainState = { depth: 0, hops: [] };

/**
 * Loop + spam guard. Two independent mechanisms, because neither alone
 * stops every loop: the rate cap stops a fast ping-pong, and the chain
 * depth stops a slow one that would otherwise run for hours.
 */
export class AgentToolGuard {
  private callsBySource = new Map<string, number[]>();
  /** Each session's current chain: its depth and the sessions it came through, newest last. */
  private chains = new Map<string, ChainState>();
  /** Bumped by every message from a person (resetDepth); a hop recorded under an older epoch is stale. */
  private epochs = new Map<string, number>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Throws when the source already used its per-minute budget. */
  checkRate(sourceSessionId: string): void {
    const now = this.now();
    const recent = (this.callsBySource.get(sourceSessionId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= MAX_AGENT_TOOL_CALLS_PER_MINUTE) {
      throw new Error(
        `Agent tool rate limit exceeded for this session (${MAX_AGENT_TOOL_CALLS_PER_MINUTE} calls per minute).`,
      );
    }
    recent.push(now);
    this.callsBySource.set(sourceSessionId, recent);
  }

  /**
   * Hops of the chain that reached `sessionId`, counted since the last time a
   * person wrote to any session on it (#591). A hop through a session whose
   * epoch moved on since (resetDepth) is stale: the chain restarts after it.
   */
  private current(sessionId: string): ChainState {
    const state = this.chains.get(sessionId);
    if (!state) return EMPTY_CHAIN;
    for (let i = state.hops.length - 1; i >= 0; i--) {
      const hop = state.hops[i]!;
      if ((this.epochs.get(hop.sessionId) ?? 0) !== hop.epoch) {
        const hops = state.hops.slice(i + 1);
        return { depth: hops.length, hops };
      }
    }
    return state;
  }

  depthFor(sessionId: string): number {
    return this.current(sessionId).depth;
  }

  /**
   * Depth a delivery from `source` would give its target.
   * Throws when that depth would exceed the cap (`limit` 0: no cap, the depth is still tracked). The depth is only
   * recorded (recordDelivery) once the target accepts the message, so a rejected or
   * failed call never advances the chain.
   */
  checkChainDepth(sourceSessionId: string, limit = DEFAULT_AGENT_TOOL_CHAIN_DEPTH): number {
    const depth = this.depthFor(sourceSessionId) + 1;
    if (limit !== UNLIMITED_AGENT_TOOL_CHAIN_DEPTH && depth > limit) {
      throw new Error(
        `Agent tool chain depth limit exceeded (${limit}): sessions messaging each other in a loop are stopped here. `
          + "A message from the user to any session in the chain resets it; the limit is set in Settings → System.",
      );
    }
    return depth;
  }

  /** `source` delivered to `target`: the target continues the source's chain one hop further. Returns the target's depth. */
  recordDelivery(sourceSessionId: string, targetSessionId: string): number {
    const from = this.current(sourceSessionId);
    const hop = { sessionId: sourceSessionId, epoch: this.epochs.get(sourceSessionId) ?? 0 };
    // Only the newest hops can still be found stale; beyond the largest cap the exact path no longer matters.
    const hops = [...from.hops, hop].slice(-MAX_AGENT_TOOL_CHAIN_DEPTH);
    const depth = from.depth + 1;
    this.chains.set(targetSessionId, { depth, hops });
    return depth;
  }

  /** Seeds a depth with no recorded path (tests). */
  setDepth(sessionId: string, depth: number): void {
    this.chains.set(sessionId, { depth, hops: [] });
  }

  /**
   * A person wrote to the session: the agent-to-agent chain ends there, for
   * the session itself and for every session whose chain passed through it.
   */
  resetDepth(sessionId: string): void {
    this.chains.delete(sessionId);
    this.epochs.set(sessionId, (this.epochs.get(sessionId) ?? 0) + 1);
  }

  reset(): void {
    this.callsBySource.clear();
    this.chains.clear();
    this.epochs.clear();
  }
}

function sourceRef(ctx: AgentToolContext): SessionOriginRef {
  return {
    id: ctx.sourceSessionId,
    name: ctx.sourceSessionName,
    hostId: ctx.sourceHostId,
    hostLabel: ctx.sourceHostLabel,
    ...(ctx.sourceCwd ? { cwd: ctx.sourceCwd } : {}),
  };
}

function sessionOrigin(
  from: SessionOriginRef,
  tool: "send_to_session" | "new_session",
  delivery: "prompt" | "steer" | "followUp",
): MessageOrigin {
  return {
    v: 1,
    kind: "session",
    sentAt: new Date().toISOString(),
    session: { ...from, tool, delivery },
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Agent tool arguments must be an object.");
  return value;
}

function requiredString(args: Record<string, unknown>, field: string): string {
  const value = args[field];
  if (typeof value !== "string" || !value.trim()) throw new Error(`Agent tool argument "${field}" is required and must be a non-empty string.`);
  return value.trim();
}

function optionalString(args: Record<string, unknown>, field: string): string | undefined {
  const value = args[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error(`Agent tool argument "${field}" must be a non-empty string when provided.`);
  return value.trim();
}

function parseSessionId(value: string): string {
  if (value.length > 200 || /[\s/\\]/.test(value)) {
    throw new Error("Agent tool argument \"sessionId\" is not a valid session ID.");
  }
  return value;
}

function parseModel(args: Record<string, unknown>): { provider?: string; modelId?: string } {
  const model = optionalString(args, "model");
  const provider = optionalString(args, "provider");
  const modelId = optionalString(args, "modelId");
  if (model) {
    const slash = model.indexOf("/");
    if (slash <= 0 || slash === model.length - 1) {
      throw new Error("Agent tool argument \"model\" must be \"provider/modelId\".");
    }
    if (provider && provider !== model.slice(0, slash)) {
      throw new Error("Agent tool arguments \"model\" and \"provider\" disagree.");
    }
    if (modelId && modelId !== model.slice(slash + 1)) {
      throw new Error("Agent tool arguments \"model\" and \"modelId\" disagree.");
    }
    return { provider: model.slice(0, slash), modelId: model.slice(slash + 1) };
  }
  if ((provider && !modelId) || (!provider && modelId)) {
    throw new Error("Agent tool arguments \"provider\" and \"modelId\" must be provided together.");
  }
  return { provider, modelId };
}

function parseWait(args: Record<string, unknown>): { wait: boolean; waitTimeoutMs: number } {
  const wait = args.wait;
  if (wait !== undefined && typeof wait !== "boolean") {
    throw new Error("Agent tool argument \"wait\" must be a boolean.");
  }
  const timeout = args.waitTimeoutMs;
  if (timeout !== undefined && (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0)) {
    throw new Error("Agent tool argument \"waitTimeoutMs\" must be a positive number.");
  }
  return {
    wait: wait === true,
    waitTimeoutMs: Math.min(MAX_WAIT_TIMEOUT_MS, Math.floor(timeout ?? DEFAULT_WAIT_TIMEOUT_MS)),
  };
}

function checkMessageLength(message: string, field: string): void {
  if (message.length > MAX_AGENT_TOOL_MESSAGE_CHARS) {
    throw new Error(`Agent tool argument "${field}" exceeds ${MAX_AGENT_TOOL_MESSAGE_CHARS} characters.`);
  }
}

/** `host` matched case-insensitively against ids, then labels; a label several hosts share is refused, not guessed. */
function resolveHost(hosts: AgentToolHost[], host: string): AgentToolHost {
  const wanted = host.toLowerCase();
  // "This machine" keeps working after the user renames it.
  const byId = hosts.find((h) => h.id.toLowerCase() === (wanted === "this machine" ? "local" : wanted));
  const labelled = byId ? [] : hosts.filter((h) => h.label.toLowerCase() === wanted);
  if (labelled.length > 1) {
    throw new Error(`"${host}" matches more than one host (ids: ${labelled.map((h) => h.id).join(", ")}). Pass one of those ids as host.`);
  }
  const match = byId ?? labelled[0];
  if (!match) throw new Error(`Unknown host "${host}". Known hosts: ${hosts.map((h) => h.label).join(", ")}.`);
  if (!match.online) throw new Error(`${match.label} is offline.`);
  return match;
}

/**
 * Execute one server-side agent tool. Returns a plain JSON-able result the
 * caller renders as the host_tool_result text payload. Throws on every
 * rejection (disabled gate, validation, rate/chain limits, unknown tool,
 * or an ops failure) so the agent gets an explicit error, never a hang.
 */
export async function executeAgentTool(
  toolName: string,
  args: unknown,
  ops: AgentToolSessionOps,
  ctx: AgentToolContext,
): Promise<unknown> {
  if (!ctx.enabled) {
    throw new Error("Agent tools are disabled. Enable \"Agent tools\" in omp-web Settings (System) first.");
  }
  if (!AGENT_TOOL_NAMES.has(toolName)) throw new Error(`Unknown agent tool: ${toolName}.`);
  const record = asRecord(args);

  if (GITHUB_TOOL_NAMES.has(toolName)) {
    ctx.guard.checkRate(ctx.sourceSessionId);
    return executeGithubTool(toolName, record, ops.github, ctx);
  }

  if (toolName === "list_sessions") {
    ctx.guard.checkRate(ctx.sourceSessionId);
    const labels = new Map(ops.listHosts().map((h) => [h.id, h.label]));
    const sessions = await ops.listSessions();
    return {
      sessions: sessions.map(({ hostId, ...session }) => ({ ...session, host: labels.get(hostId) ?? hostId })),
    };
  }

  if (toolName === "new_session") {
    ctx.guard.checkRate(ctx.sourceSessionId);
    ctx.guard.checkChainDepth(ctx.sourceSessionId, ctx.maxChainDepth);
    if (record.shareWorkspace !== undefined && typeof record.shareWorkspace !== "boolean") {
      throw new Error('Agent tool argument "shareWorkspace" must be a boolean.');
    }
    if (record.worktree !== undefined && typeof record.worktree !== "boolean") {
      throw new Error('Agent tool argument "worktree" must be a boolean.');
    }
    const shareWorkspace = record.shareWorkspace === true;
    const worktree = record.worktree === true;
    const branch = optionalString(record, "branch");
    if (branch && !worktree) {
      throw new Error('Agent tool argument "branch" requires "worktree: true".');
    }
    if (shareWorkspace && worktree) {
      throw new Error("shareWorkspace cannot be combined with worktree.");
    }
    const cwd = optionalString(record, "cwd") ?? ctx.sourceCwd;
    if (shareWorkspace && cwd !== ctx.sourceCwd) throw new Error("shareWorkspace requires the calling session's directory.");
    if (!cwd) throw new Error("Agent tool argument \"cwd\" is required when the calling session has no directory.");
    const prompt = optionalString(record, "prompt");
    if (prompt) checkMessageLength(prompt, "prompt");
    const { provider, modelId } = parseModel(record);
    const name = optionalString(record, "name");
    if (name && name.length > 200) throw new Error("Agent tool argument \"name\" exceeds 200 characters.");
    const requestedHost = optionalString(record, "host");
    const host = resolveHost(ops.listHosts(), requestedHost ?? ctx.sourceHostId);
    if (shareWorkspace && host.id !== ctx.sourceHostId) throw new Error("shareWorkspace requires the calling session's host.");
    const from = sourceRef(ctx);
    const origin = prompt ? sessionOrigin(from, "new_session", "prompt") : undefined;
    let declined = false;
    let declinedHost: AgentToolHost | undefined;
    let created: AgentToolCreateSessionResult;
    try {
      created = await ops.createSession({
        cwd,
        hostId: host.id,
        explicitHost: requestedHost !== undefined,
        shareWorkspace,
        ...(worktree ? { worktree: true } : {}),
        ...(branch ? { branch } : {}),
        prompt: prompt && origin ? `${formatSessionOriginHeader(origin)}\n\n${prompt}` : null,
        ...(prompt && origin ? { clientMessageId: randomUUID(), origin } : {}),
        provider,
        modelId,
        name,
      }, async (target) => {
        if (startsUnasked(target, ctx.sourceHostId)) return true;
        const allowed = await ctx.confirm(`Start a session on ${target.label} in ${cwd}?`, {
          kind: "new_session",
          from,
          host: { id: target.id, label: target.label },
          cwd,
          name: name ?? null,
          message: prompt ?? null,
        });
        if (!allowed) {
          declined = true;
          declinedHost = target;
        }
        return allowed;
      });
    } catch (error) {
      if (!declined) throw error;
      const target = declinedHost ?? host;
      return {
        accepted: false, declined: true, sessionId: null, sessionName: null,
        hostId: target.id, hostLabel: target.label, cwd,
      };
    }
    ctx.guard.recordDelivery(ctx.sourceSessionId, created.sessionId);
    return created;
  }

  // send_to_session
  const from = sourceRef(ctx);
  ctx.guard.checkRate(from.id);
  const sessionId = parseSessionId(requiredString(record, "sessionId"));
  if (sessionId === from.id) {
    throw new Error("Agent tool \"send_to_session\" cannot target the calling session itself.");
  }
  const message = requiredString(record, "message");
  checkMessageLength(message, "message");
  const { wait, waitTimeoutMs } = parseWait(record);
  ctx.guard.checkChainDepth(from.id, ctx.maxChainDepth);
  const sessions = await ops.listSessions();
  const targetSession = sessions.find((session) => session.id === sessionId);
  const hosts = ops.listHosts();
  const targetHostId = ctx.sourceHostId === "local" ? targetSession?.hostId : await ops.sessionHostId(sessionId);
  if (ctx.sourceHostId !== "local" && !targetHostId) throw new Error(`Session not found: ${sessionId}`);
  const targetHost = targetHostId ? hosts.find((host) => host.id === targetHostId) : undefined;
  const targetRef = targetSession && targetHostId ? {
    id: targetSession.id,
    name: targetSession.name ?? null,
    hostId: targetHostId,
    hostLabel: targetHost?.label ?? targetHostId,
    ...(targetSession.cwd ? { cwd: targetSession.cwd } : {}),
  } : null;
  // A remote agent reaching a session on another machine asks first, as new_session does.
  if (ctx.sourceHostId !== "local" && targetHostId !== ctx.sourceHostId
    && !(targetHost && startsUnasked(targetHost, ctx.sourceHostId)) && !ops.messagesUnasked()) {
    const sourceLabel = hosts.find((host) => host.id === ctx.sourceHostId)?.label ?? ctx.sourceHostLabel;
    const allowed = await ctx.confirm(
      `Send a message from a session on ${sourceLabel} to session ${sessionId} on ${targetHost?.label ?? targetHostId}?`,
      {
        kind: "send_to_session",
        from,
        to: targetRef,
        message,
      },
    );
    if (!allowed) {
      return {
        accepted: false, declined: true, targetSessionId: sessionId,
        targetSessionName: targetSession?.name ?? null, targetSession: targetRef,
        waited: false, responseText: null,
      };
    }
  }
  let recorded = false;
  const recordHop = () => {
    if (recorded) return;
    recorded = true;
    ctx.guard.recordDelivery(from.id, sessionId);
  };
  const result = await ops.deliver({
    sessionId,
    clientMessageId: randomUUID(),
    attribute: (delivery) => {
      const origin = sessionOrigin(from, "send_to_session", delivery);
      return { message: `${formatSessionOriginHeader(origin)}\n\n${message}`, origin };
    },
    wait,
    waitTimeoutMs,
    onAccepted: recordHop,
  });
  // An implementation that never calls onAccepted still records the hop once the delivery returns.
  recordHop();
  return { ...result, targetSessionName: targetSession?.name ?? null, targetSession: targetRef };
}

export const FOX_MEMORY_TOOL_NAMES = new Set(["list_memory_banks", "search_all_memories"]);

export const FOX_MEMORY_TOOL_DEFINITIONS: HostToolDefinition[] = [
  {
    name: "list_memory_banks",
    description:
      "List all OMP Mnemopi memory banks across global ('default') and per-project repositories, with counts of working_memory, episodic_memory, facts, and triples.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "search_all_memories",
    description:
      "Search across all OMP Mnemopi memory banks (or a single named bank) covering working_memory, episodic_memory, and facts. Read-only; use OMP's native retain/memory_edit tools to persist or update global memories.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords to search for (omit to browse recent entries)." },
        bank: { type: "string", description: "Memory bank name ('all', 'default', or a specific repository bank name). Defaults to 'all'." },
        sourceTable: {
          type: "string",
          enum: ["all", "working_memory", "episodic_memory", "facts"],
          description: "Filter by Mnemopi table. Defaults to 'all'.",
        },
        limit: { type: "number", description: "Maximum number of entries to return (1-200). Defaults to 30." },
      },
    },
  },
];

const VALID_MEMORY_TABLES = new Set(["all", "working_memory", "episodic_memory", "facts"]);

export function executeFoxMemoryTool(toolName: string, args: unknown): unknown {
  if (!FOX_MEMORY_TOOL_NAMES.has(toolName)) {
    throw new Error(`Unknown FOX memory tool: ${toolName}.`);
  }
  const record = args == null ? {} : asRecord(args);

  if (toolName === "list_memory_banks") {
    const banks = listOmpMemoryBanks().map((entry) => ({
      bank: entry.bank,
      isDefault: entry.isDefault,
      workingCount: entry.workingCount,
      episodicCount: entry.episodicCount,
      factsCount: entry.factsCount,
      triplesCount: entry.triplesCount,
      totalCount: entry.totalCount,
      updatedAt: entry.updatedAt,
    }));
    return { banks };
  }

  const query = optionalString(record, "query");
  const bank = optionalString(record, "bank") ?? "all";
  const rawTable = optionalString(record, "sourceTable") ?? "all";
  if (!VALID_MEMORY_TABLES.has(rawTable)) {
    throw new Error(`Invalid sourceTable: ${rawTable}`);
  }
  const sourceTable = rawTable as "all" | OmpMemorySourceTable;
  const rawLimit = record.limit;
  if (rawLimit !== undefined && (typeof rawLimit !== "number" || !Number.isFinite(rawLimit))) {
    throw new Error('Agent tool argument "limit" must be a finite number.');
  }
  const limit = typeof rawLimit === "number" ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 30;
  const entries = queryOmpMemories({ query, bank, sourceTable, limit });
  return { entries, totalReturned: entries.length };
}

export const FOX_DISTILL_READ_TOOL_NAMES = new Set(["extract_memory_signals"]);
export const FOX_DISTILL_WRITE_TOOL_NAMES = new Set(["write_omp_knowledge", "curate_omp_memories"]);
export const FOX_DISTILL_TOOL_NAMES = new Set([
  ...FOX_DISTILL_READ_TOOL_NAMES,
  ...FOX_DISTILL_WRITE_TOOL_NAMES,
]);

export const FOX_DISTILL_READ_TOOL_DEFINITIONS: HostToolDefinition[] = [
  {
    name: "extract_memory_signals",
    description:
      "Read-only cross-bank Mnemopi miner returning 4 structured buckets: reusable skillSignals, cross-project preferenceSignals, promptBaseline (global RULES.md, global AGENTS.md, project AGENTS.md, installed skills including managed-skills), and memoryHealth (duplicates, oversized transcripts, interrupted-session noise, tmp/fragment bank entries, stale zero-recall items, recent reversible batches).",
    parameters: {
      type: "object",
      properties: {
        banks: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of specific memory bank names to scan (omit to scan all banks).",
        },
        since: {
          type: "string",
          description: "Optional ISO timestamp filter, or 'all' to ignore the last distillation checkpoint.",
        },
        focus: {
          type: "string",
          enum: ["all", "skills", "preferences", "prompt_audit", "memory_health"],
          description: "Which signal buckets to extract. Defaults to 'all'.",
        },
        limit: {
          type: "number",
          description: "Max entries per signal bucket (1-100). Defaults to 40.",
        },
        includeBaseline: {
          type: "boolean",
          description: "Whether to include RULES.md, AGENTS.md, and discovered skills baseline. Defaults to true.",
        },
      },
    },
  },
];

export const FOX_DISTILL_WRITE_TOOL_DEFINITIONS: HostToolDefinition[] = [
  {
    name: "write_omp_knowledge",
    description:
      "Guarded writer for OMP native skills (~/.omp/agent/skills/<slug>/SKILL.md or <repo>/.omp/skills/<slug>/SKILL.md) and system prompt context files (~/.omp/agent/RULES.md, ~/.omp/agent/AGENTS.md, <repo>/AGENTS.md). Validates YAML frontmatter, creates automatic .bak backups, blocks SYSTEM.md/managed-skills/configs, and prompts user confirmation before writing.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["skill", "prompt"], description: "Knowledge artifact type." },
        scope: { type: "string", enum: ["global", "project"], description: "Required for kind='skill'." },
        slug: { type: "string", description: "Skill folder slug (a-z0-9-), required for kind='skill'." },
        target: {
          type: "string",
          enum: ["global_rules", "global_agents", "project_agents"],
          description: "Target file for kind='prompt'.",
        },
        projectPath: {
          type: "string",
          description: "Registered workspace root directory, required for project-scoped skills or project_agents.",
        },
        content: { type: "string", description: "Full markdown content to write atomically." },
        overwrite: { type: "boolean", description: "Allow overwriting an existing skill SKILL.md (defaults to true)." },
      },
      required: ["kind", "content"],
    },
  },
  {
    name: "curate_omp_memories",
    description:
      "Reversible cross-bank Mnemopi memory curator supporting merge_supersede, promote (e.g. from tmp-* or repo banks into global 'default'), supersede (soft-remove conflicts/noise), reclassify, record_checkpoint, and rollback_batch. Defaults to non-destructive superseded_by soft-replacement; supports dryRun.",
    parameters: {
      type: "object",
      properties: {
        dryRun: { type: "boolean", description: "Validate and count projected changes without mutating any bank." },
        allowHardDelete: { type: "boolean", description: "Must be true to allow hard_delete (discouraged; prefer supersede)." },
        operations: {
          type: "array",
          description: "1 to 100 memory curation operations.",
          items: {
            type: "object",
            properties: {
              op: {
                type: "string",
                enum: ["merge_supersede", "promote", "supersede", "reclassify", "hard_delete", "record_checkpoint", "rollback_batch"],
              },
              targetBank: { type: "string" },
              fromBank: { type: "string" },
              toBank: { type: "string" },
              bank: { type: "string" },
              sourceTable: { type: "string", enum: ["working_memory", "episodic_memory", "facts"] },
              id: { type: "string" },
              content: { type: "string" },
              contentOverride: { type: "string" },
              memoryType: { type: "string" },
              scope: { type: "string" },
              importance: { type: "number" },
              validUntil: { type: ["string", "null"] },
              reason: { type: "string" },
              batchId: { type: "string" },
              dismissedFingerprints: { type: "array", items: { type: "string" } },
              sourceEntries: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    bank: { type: "string" },
                    sourceTable: { type: "string", enum: ["working_memory", "episodic_memory"] },
                    id: { type: "string" },
                  },
                  required: ["bank", "sourceTable", "id"],
                },
              },
            },
            required: ["op"],
          },
        },
      },
      required: ["operations"],
    },
  },
];

const VALID_DISTILL_FOCUS = new Set<DistillFocus>(["all", "skills", "preferences", "prompt_audit", "memory_health"]);

export interface FoxDistillToolContext {
  confirm?: (title: string) => Promise<boolean>;
  agentDir?: string;
  allowedProjectRoots?: Set<string> | string[];
  ompBin?: string | null;
}

function parseWriteOmpKnowledgeArgs(record: Record<string, unknown>): WriteOmpKnowledgeInput {
  const kind = requiredString(record, "kind");
  const content = requiredString(record, "content");
  if (kind === "skill") {
    const scope = requiredString(record, "scope");
    if (scope !== "global" && scope !== "project") {
      throw new Error('Argument "scope" must be "global" or "project".');
    }
    const slug = requiredString(record, "slug");
    const projectPath = optionalString(record, "projectPath");
    const overwrite = record.overwrite === undefined ? true : Boolean(record.overwrite);
    return { kind: "skill", scope, slug, projectPath, content, overwrite };
  }
  if (kind === "prompt") {
    const target = requiredString(record, "target");
    if (target !== "global_rules" && target !== "global_agents" && target !== "project_agents") {
      throw new Error('Argument "target" must be "global_rules", "global_agents", or "project_agents".');
    }
    const projectPath = optionalString(record, "projectPath");
    return { kind: "prompt", target, projectPath, content };
  }
  throw new Error(`Unsupported write_omp_knowledge kind: ${kind}`);
}

function formatWriteConfirmTitle(input: WriteOmpKnowledgeInput): string {
  if (input.kind === "skill") {
    const where = input.scope === "global"
      ? `~/.omp/agent/skills/${input.slug}/SKILL.md`
      : `${input.projectPath ?? "<project>"}/.omp/skills/${input.slug}/SKILL.md`;
    return `Write OMP skill "${input.slug}" to ${where}?`;
  }
  const targetLabel = input.target === "global_rules"
    ? "~/.omp/agent/RULES.md"
    : input.target === "global_agents"
      ? "~/.omp/agent/AGENTS.md"
      : `${input.projectPath ?? "<project>"}/AGENTS.md`;
  return `Update ${targetLabel} (an automatic .bak backup will be created if it exists)?`;
}

export async function executeFoxDistillTool(
  toolName: string,
  args: unknown,
  ctx?: FoxDistillToolContext,
): Promise<unknown> {
  if (!FOX_DISTILL_TOOL_NAMES.has(toolName)) {
    throw new Error(`Unknown FOX distill tool: ${toolName}.`);
  }
  const record = args == null ? {} : asRecord(args);

  if (toolName === "extract_memory_signals") {
    const rawFocus = optionalString(record, "focus") ?? "all";
    if (!VALID_DISTILL_FOCUS.has(rawFocus as DistillFocus)) {
      throw new Error(`Invalid focus: ${rawFocus}`);
    }
    const rawBanks = record.banks;
    if (rawBanks !== undefined && (!Array.isArray(rawBanks) || !rawBanks.every((b) => typeof b === "string" && b.trim()))) {
      throw new Error('Argument "banks" must be an array of non-empty bank strings.');
    }
    const rawLimit = record.limit;
    if (rawLimit !== undefined && (typeof rawLimit !== "number" || !Number.isFinite(rawLimit))) {
      throw new Error('Argument "limit" must be a finite number.');
    }
    if (record.includeBaseline !== undefined && typeof record.includeBaseline !== "boolean") {
      throw new Error('Argument "includeBaseline" must be a boolean.');
    }
    return collectMemoryDistillationDigest({
      agentDir: ctx?.agentDir,
      banks: rawBanks as string[] | undefined,
      since: optionalString(record, "since"),
      focus: rawFocus as DistillFocus,
      limit: rawLimit as number | undefined,
      includeBaseline: record.includeBaseline as boolean | undefined,
      ompBin: ctx?.ompBin,
    });
  }

  if (toolName === "write_omp_knowledge") {
    const parsed = parseWriteOmpKnowledgeArgs(record);
    if (ctx?.confirm) {
      const allowed = await ctx.confirm(formatWriteConfirmTitle(parsed));
      if (!allowed) {
        return { written: false, declined: true, kind: parsed.kind };
      }
    }
    return writeOmpKnowledge(parsed, {
      agentDir: ctx?.agentDir,
      allowedProjectRoots: ctx?.allowedProjectRoots,
    });
  }

  // curate_omp_memories
  if (!Array.isArray(record.operations) || record.operations.length === 0) {
    throw new Error('Argument "operations" must be a non-empty array.');
  }
  const dryRun = record.dryRun === true;
  const allowHardDelete = record.allowHardDelete === true;
  const operations = record.operations as MemoryCurationOp[];
  const needsConfirm = !dryRun && operations.some((op) => op?.op !== "record_checkpoint");
  if (needsConfirm && ctx?.confirm) {
    const counts = new Map<string, number>();
    for (const op of operations) {
      const key = typeof op?.op === "string" ? op.op : "unknown";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const parts = [...counts.entries()].map(([k, v]) => `${v} ${k}`);
    const allowed = await ctx.confirm(
      `Curate Mnemopi memories (${parts.join(", ")})? Non-destructive changes are grouped in a reversible batch.`,
    );
    if (!allowed) {
      return { applied: false, dryRun: false, declined: true };
    }
  }
  return curateOmpMemories(
    { dryRun, allowHardDelete, operations },
    ctx?.agentDir,
  );
}
