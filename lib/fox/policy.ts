import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import { comparableProjectPath } from "../comparable-path";
import type { FoxActionKind, FoxCustomRule, FoxMissionRecord } from "./types";

export interface ActiveMutatingWriter {
  workerSessionId: string;
  hostId: string;
  canonicalDir: string;
}

export type FoxPolicyDecision =
  | {
      allowed: true;
      tier: 1 | 2;
      requiresApproval: false;
      matchedRuleId?: string;
      canonicalTargetPath: string;
      paramsDigest: string;
    }
  | {
      allowed: false;
      tier: 2;
      requiresApproval: true;
      canonicalTargetPath: string;
      paramsDigest: string;
    }
  | {
      allowed: false;
      tier: 3;
      requiresApproval: false;
      code:
        | "tier3_human_ask_forbidden"
        | "tier3_sensitive_prompt_forbidden"
        | "uncertain_dispatch_requires_inspection"
        | "agent_tools_disabled"
        | "mission_paused"
        | "mission_closed"
        | "mission_budget_exhausted"
        | "mission_concurrency_limit"
        | "workspace_read_only_locked"
        | "single_writer_conflict";
      reason: string;
      ruleId?: string;
      conflictingWorkerId?: string;
      canonicalTargetPath: string;
      paramsDigest: string;
    };

export interface EvaluateFoxPolicyInput {
  action: FoxActionKind;
  hostId: string;
  targetPath: string;
  missionId: string | null;
  mission?: FoxMissionRecord | null;
  rules: readonly FoxCustomRule[];
  agentToolsEnabled: boolean;
  readOnly?: boolean;
  mutating?: boolean;
  isNativeAskAnswer?: boolean;
  containsSensitivePrompt?: boolean;
  uncertainAfterRestart?: boolean;
  activeMissionWorkers?: number;
  activeMutatingWriters?: readonly ActiveMutatingWriter[];
  workerSessionId?: string;
  params?: Record<string, unknown>;
  pathAliases?: readonly string[];
  realpathFn?: (candidate: string) => string;
}

function defaultRealpath(candidate: string): string {
  return realpathSync.native(candidate);
}

/**
 * Reduce symlinks and alias segments to a canonical physical path.
 * Walks up to the deepest existing ancestor when the target path does not
 * exist yet, then rejoins the missing suffix cleanly.
 */
export function canonicalizePhysicalPath(
  targetPath: string,
  realpathFn: (candidate: string) => string = defaultRealpath,
): string {
  const trimmed = targetPath.trim();
  if (!trimmed) return "";

  const normalizedInput = path.resolve(trimmed);
  const trailing: string[] = [];
  let cursor = normalizedInput;

  while (true) {
    try {
      const resolved = realpathFn(cursor);
      const joined = trailing.length > 0 ? path.join(resolved, ...trailing.reverse()) : resolved;
      const comparable = comparableProjectPath(joined);
      return comparable || "/";
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        const comparable = comparableProjectPath(normalizedInput);
        return comparable || "/";
      }
      trailing.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalJsonValue(item));
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) {
        sorted[key] = canonicalJsonValue(record[key]);
      }
    }
    return sorted;
  }
  return value;
}

/** Deterministic SHA-256 hex digest binding action + host + physical path + sorted params. */
export function computeActionParamsDigest(input: {
  action: FoxActionKind;
  hostId: string;
  canonicalTargetPath: string;
  params?: Record<string, unknown>;
}): string {
  const payload = canonicalJsonValue({
    action: input.action,
    hostId: input.hostId,
    canonicalTargetPath: input.canonicalTargetPath,
    params: input.params ?? {},
  });
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function pathMatchesRoot(candidatePath: string, rootPath: string): boolean {
  const candidate = comparableProjectPath(candidatePath);
  const root = comparableProjectPath(rootPath);
  if (!candidate || !root) return false;
  if (root === "/") return candidate.startsWith("/");
  return candidate === root || candidate.startsWith(`${root}/`);
}

export function ruleMatchesTarget(
  rule: FoxCustomRule,
  input: {
    action: FoxActionKind;
    hostId: string;
    canonicalTargetPath: string;
    missionId: string | null;
    pathAliases?: readonly string[];
  },
): boolean {
  if (!rule.enabled) return false;

  if (rule.effect === "read_only_lock") {
    if (rule.actions.length > 0 && !rule.actions.includes(input.action)) return false;
  } else if (!rule.actions.includes(input.action)) {
    return false;
  }

  if (rule.scope.kind === "global") return true;
  if (rule.scope.kind === "mission") {
    return input.missionId !== null && rule.scope.missionId === input.missionId;
  }

  if (rule.scope.hostId !== input.hostId) return false;
  if (rule.effect === "read_only_lock") {
    const candidates = [input.canonicalTargetPath, ...(input.pathAliases ?? [])];
    return candidates.some((candidate) => pathMatchesRoot(candidate, rule.scope.kind === "workspace" ? rule.scope.canonicalRoot : ""));
  }
  return pathMatchesRoot(input.canonicalTargetPath, rule.scope.canonicalRoot);
}

/**
 * Evaluate Tier 1–3 governance with Tier 3 Host-Enforced Invariants checked FIRST.
 */
export function evaluateFoxActionPolicy(input: EvaluateFoxPolicyInput): FoxPolicyDecision {
  const canonicalTargetPath = canonicalizePhysicalPath(input.targetPath, input.realpathFn);
  const paramsDigest = computeActionParamsDigest({
    action: input.action,
    hostId: input.hostId,
    canonicalTargetPath,
    params: input.params,
  });

  // 1. Tier 3: Human-only native `ask` answers
  if (input.isNativeAskAnswer === true) {
    return {
      allowed: false,
      tier: 3,
      requiresApproval: false,
      code: "tier3_human_ask_forbidden",
      reason: "FOX is forbidden from answering native user ask dialogs on behalf of a human.",
      canonicalTargetPath,
      paramsDigest,
    };
  }

  // 2. Tier 3: Sensitive / credential / 2FA prompt barrier
  if (input.containsSensitivePrompt === true) {
    return {
      allowed: false,
      tier: 3,
      requiresApproval: false,
      code: "tier3_sensitive_prompt_forbidden",
      reason: "Sensitive prompts or credentials require direct human takeover.",
      canonicalTargetPath,
      paramsDigest,
    };
  }

  // 3. Tier 3: Uncertain post-restart dispatch barrier
  if (input.uncertainAfterRestart === true) {
    return {
      allowed: false,
      tier: 3,
      requiresApproval: false,
      code: "uncertain_dispatch_requires_inspection",
      reason: "Dispatch state across restart is uncertain; inspect existing session before retrying.",
      canonicalTargetPath,
      paramsDigest,
    };
  }

  // 4. Tier 3: Never auto-enable global Agent tools gate
  if (input.action === "dispatch_worker" && !input.agentToolsEnabled) {
    return {
      allowed: false,
      tier: 3,
      requiresApproval: false,
      code: "agent_tools_disabled",
      reason: "Agent tools are disabled in Settings and cannot be auto-enabled by FOX.",
      canonicalTargetPath,
      paramsDigest,
    };
  }

  // 5. Tier 3: Mission lifecycle & resource budgets
  if (input.mission) {
    if (input.mission.status === "paused") {
      return {
        allowed: false,
        tier: 3,
        requiresApproval: false,
        code: "mission_paused",
        reason: "Mission is paused; resume it explicitly before continuing writes or dispatches.",
        canonicalTargetPath,
        paramsDigest,
      };
    }
    if (input.mission.status === "archived" || input.mission.status === "completed") {
      return {
        allowed: false,
        tier: 3,
        requiresApproval: false,
        code: "mission_closed",
        reason: `Mission is ${input.mission.status} and cannot accept new mutations or dispatches.`,
        canonicalTargetPath,
        paramsDigest,
      };
    }
    if (input.action === "dispatch_worker" && input.mission.budget.dispatchesUsed >= input.mission.budget.maxDispatches) {
      return {
        allowed: false,
        tier: 3,
        requiresApproval: false,
        code: "mission_budget_exhausted",
        reason: `Mission dispatch budget exhausted (${input.mission.budget.dispatchesUsed}/${input.mission.budget.maxDispatches}).`,
        canonicalTargetPath,
        paramsDigest,
      };
    }
    if (input.action === "dispatch_worker" && (input.activeMissionWorkers ?? 0) >= input.mission.budget.maxConcurrentWorkers) {
      return {
        allowed: false,
        tier: 3,
        requiresApproval: false,
        code: "mission_concurrency_limit",
        reason: `Mission active worker limit reached (${input.mission.budget.maxConcurrentWorkers}).`,
        canonicalTargetPath,
        paramsDigest,
      };
    }
  }

  // 6. Tier 3: Read-only lock override across all path aliases (conflict takes strictest rule)
  const rawAlias = comparableProjectPath(input.targetPath.trim());
  const aliases = [
    ...(rawAlias ? [rawAlias] : []),
    ...(input.pathAliases ?? []).map((alias) => comparableProjectPath(alias)).filter(Boolean),
  ];
  const lockRule = input.rules.find(
    (rule) =>
      rule.effect === "read_only_lock"
      && ruleMatchesTarget(rule, {
        action: input.action,
        hostId: input.hostId,
        canonicalTargetPath,
        missionId: input.missionId,
        pathAliases: aliases,
      }),
  );
  if (lockRule && input.readOnly !== true) {
    return {
      allowed: false,
      tier: 3,
      requiresApproval: false,
      code: "workspace_read_only_locked",
      reason: `Workspace is locked read-only by rule "${lockRule.label}".`,
      ruleId: lockRule.id,
      canonicalTargetPath,
      paramsDigest,
    };
  }

  // 7. Tier 3: Single writer per canonical directory
  const isMutating = input.mutating ?? (input.readOnly !== true && input.action !== "create_worktree");
  if (isMutating && input.activeMutatingWriters && input.activeMutatingWriters.length > 0) {
    const conflict = input.activeMutatingWriters.find(
      (writer) =>
        writer.hostId === input.hostId
        && comparableProjectPath(writer.canonicalDir) === comparableProjectPath(canonicalTargetPath)
        && writer.workerSessionId !== input.workerSessionId,
    );
    if (conflict) {
      return {
        allowed: false,
        tier: 3,
        requiresApproval: false,
        code: "single_writer_conflict",
        reason: `Another worker (${conflict.workerSessionId}) is already mutating this directory; create an isolated Git worktree for concurrent edits.`,
        conflictingWorkerId: conflict.workerSessionId,
        canonicalTargetPath,
        paramsDigest,
      };
    }
  }

  // Tier 1: Strictly read-only execution requires zero prompts
  if (input.readOnly === true) {
    return {
      allowed: true,
      tier: 1,
      requiresApproval: false,
      canonicalTargetPath,
      paramsDigest,
    };
  }

  // Tier 2: Check Custom Rules matching exact canonical path or mission
  const allowRule = input.rules.find(
    (rule) =>
      rule.effect === "allow"
      && ruleMatchesTarget(rule, {
        action: input.action,
        hostId: input.hostId,
        canonicalTargetPath,
        missionId: input.missionId,
      }),
  );
  if (allowRule) {
    return {
      allowed: true,
      tier: 2,
      requiresApproval: false,
      matchedRuleId: allowRule.id,
      canonicalTargetPath,
      paramsDigest,
    };
  }

  return {
    allowed: false,
    tier: 2,
    requiresApproval: true,
    canonicalTargetPath,
    paramsDigest,
  };
}

export interface BoundExecutionToken {
  tokenId: string;
  approvalId: string;
  action: FoxActionKind;
  canonicalTargetPath: string;
  paramsDigest: string;
  sessionId: string;
  sessionEpoch: number;
  issuedAt: number;
  expiresAt: number;
  consumed: boolean;
}

export type ConsumeTokenResult =
  | { ok: true; token: BoundExecutionToken }
  | {
      ok: false;
      code: "token_unknown" | "token_consumed" | "token_expired" | "token_binding_mismatch";
      reason: string;
    };

/**
 * Single-use execution token ledger binding every approval token strictly to
 * (action, canonicalTargetPath, paramsDigest, sessionId, sessionEpoch) so
 * worker reports or replay cannot widen scope or reuse a consumed credential.
 */
export class FoxTokenLedger {
  private entries = new Map<string, BoundExecutionToken>();

  issueToken(input: {
    approvalId: string;
    action: FoxActionKind;
    canonicalTargetPath: string;
    paramsDigest: string;
    sessionId: string;
    sessionEpoch: number;
    ttlMs?: number;
    now?: number;
  }): BoundExecutionToken {
    const issuedAt = input.now ?? Date.now();
    const tokenId = randomBytes(32).toString("base64url");
    const entry: BoundExecutionToken = {
      tokenId,
      approvalId: input.approvalId,
      action: input.action,
      canonicalTargetPath: input.canonicalTargetPath,
      paramsDigest: input.paramsDigest,
      sessionId: input.sessionId,
      sessionEpoch: input.sessionEpoch,
      issuedAt,
      expiresAt: issuedAt + (input.ttlMs ?? 300_000),
      consumed: false,
    };
    this.entries.set(tokenId, entry);
    return entry;
  }

  consumeToken(input: {
    tokenId: string;
    action: FoxActionKind;
    canonicalTargetPath: string;
    paramsDigest: string;
    sessionId: string;
    sessionEpoch: number;
    now?: number;
  }): ConsumeTokenResult {
    const entry = this.entries.get(input.tokenId);
    if (!entry) {
      return { ok: false, code: "token_unknown", reason: "Execution token is unknown." };
    }
    if (entry.consumed) {
      return { ok: false, code: "token_consumed", reason: "Execution token has already been consumed." };
    }
    const now = input.now ?? Date.now();
    if (now > entry.expiresAt) {
      return { ok: false, code: "token_expired", reason: "Execution token has expired." };
    }
    if (
      entry.action !== input.action
      || entry.canonicalTargetPath !== input.canonicalTargetPath
      || entry.paramsDigest !== input.paramsDigest
      || entry.sessionId !== input.sessionId
      || entry.sessionEpoch !== input.sessionEpoch
    ) {
      return {
        ok: false,
        code: "token_binding_mismatch",
        reason: "Execution token binding does not match target path, action, parameters, session, or epoch.",
      };
    }
    entry.consumed = true;
    return { ok: true, token: { ...entry } };
  }

  revokeForSession(sessionId: string): void {
    for (const [key, entry] of this.entries.entries()) {
      if (entry.sessionId === sessionId) {
        this.entries.delete(key);
      }
    }
  }

  reset(): void {
    this.entries.clear();
  }
}

declare global {
  var __foxTokenLedger: FoxTokenLedger | undefined;
}

export function getFoxTokenLedger(): FoxTokenLedger {
  if (!globalThis.__foxTokenLedger) {
    globalThis.__foxTokenLedger = new FoxTokenLedger();
  }
  return globalThis.__foxTokenLedger;
}
