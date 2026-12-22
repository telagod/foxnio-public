import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { afterEach } from "node:test";
import { comparableProjectPath } from "../comparable-path.ts";
import {
  FoxTokenLedger,
  canonicalizePhysicalPath,
  computeActionParamsDigest,
  evaluateFoxActionPolicy,
} from "./policy.ts";

let tempRoots = [];

function createTempDir() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "fox-policy-test-")));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeMission(overrides = {}) {
  return {
    missionId: "m-1",
    title: "OAuth Refactor",
    objective: "Refactor login flow",
    sessionId: "s-m-1",
    hostId: "local",
    cwd: "/srv/real-repo",
    workspaceRoots: ["/srv/real-repo"],
    status: "active",
    epoch: 1,
    budget: { maxConcurrentWorkers: 4, maxDispatches: 64, dispatchesUsed: 0, maxReworkPerItem: 3 },
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

test("canonicalizePhysicalPath resolves symlinks and non-existent leaves consistently", () => {
  const root = createTempDir();
  const realDir = join(root, "real-repo");
  const aliasLink = join(root, "alias-repo");
  mkdirSync(realDir, { recursive: true });
  symlinkSync(realDir, aliasLink, "dir");

  const resolvedExisting = canonicalizePhysicalPath(aliasLink);
  assert.equal(resolvedExisting, comparableProjectPath(realDir));

  const resolvedMissingLeaf = canonicalizePhysicalPath(join(aliasLink, "nested", "new-file.ts"));
  assert.equal(resolvedMissingLeaf, comparableProjectPath(join(realDir, "nested", "new-file.ts")));
});

test("evaluateFoxActionPolicy enforces all Tier 3 invariants ahead of Custom Rules", () => {
  const alwaysAllowGlobal = {
    id: "r-global",
    label: "Allow all file writes",
    effect: "allow",
    actions: ["file_write", "dispatch_worker", "git_commit"],
    scope: { kind: "global" },
    enabled: true,
    createdAt: 1000,
    source: "settings",
  };

  const askResult = evaluateFoxActionPolicy({
    action: "file_write",
    hostId: "local",
    targetPath: "/srv/real-repo",
    missionId: "m-1",
    rules: [alwaysAllowGlobal],
    agentToolsEnabled: true,
    isNativeAskAnswer: true,
  });
  assert.equal(askResult.allowed, false);
  assert.equal(askResult.tier, 3);
  assert.equal(askResult.code, "tier3_human_ask_forbidden");

  const sensitiveResult = evaluateFoxActionPolicy({
    action: "run_mutating_command",
    hostId: "local",
    targetPath: "/srv/real-repo",
    missionId: "m-1",
    rules: [alwaysAllowGlobal],
    agentToolsEnabled: true,
    containsSensitivePrompt: true,
  });
  assert.equal(sensitiveResult.allowed, false);
  assert.equal(sensitiveResult.code, "tier3_sensitive_prompt_forbidden");

  const restartResult = evaluateFoxActionPolicy({
    action: "dispatch_worker",
    hostId: "local",
    targetPath: "/srv/real-repo",
    missionId: "m-1",
    rules: [alwaysAllowGlobal],
    agentToolsEnabled: true,
    uncertainAfterRestart: true,
  });
  assert.equal(restartResult.allowed, false);
  assert.equal(restartResult.code, "uncertain_dispatch_requires_inspection");

  const noAgentToolsResult = evaluateFoxActionPolicy({
    action: "dispatch_worker",
    hostId: "local",
    targetPath: "/srv/real-repo",
    missionId: "m-1",
    rules: [alwaysAllowGlobal],
    agentToolsEnabled: false,
  });
  assert.equal(noAgentToolsResult.allowed, false);
  assert.equal(noAgentToolsResult.code, "agent_tools_disabled");

  const pausedResult = evaluateFoxActionPolicy({
    action: "dispatch_worker",
    hostId: "local",
    targetPath: "/srv/real-repo",
    missionId: "m-1",
    mission: makeMission({ status: "paused" }),
    rules: [alwaysAllowGlobal],
    agentToolsEnabled: true,
  });
  assert.equal(pausedResult.allowed, false);
  assert.equal(pausedResult.code, "mission_paused");

  const budgetResult = evaluateFoxActionPolicy({
    action: "dispatch_worker",
    hostId: "local",
    targetPath: "/srv/real-repo",
    missionId: "m-1",
    mission: makeMission({ budget: { maxConcurrentWorkers: 4, maxDispatches: 64, dispatchesUsed: 64, maxReworkPerItem: 3 } }),
    rules: [alwaysAllowGlobal],
    agentToolsEnabled: true,
  });
  assert.equal(budgetResult.allowed, false);
  assert.equal(budgetResult.code, "mission_budget_exhausted");
});

test("conflict aliases obey strictest read_only_lock rule and enforce single-writer per physical dir", () => {
  const root = createTempDir();
  const realDir = join(root, "real-repo");
  const worktreeDir = join(root, "real-repo-wt");
  const symlinkPath = join(root, "alias-repo");
  mkdirSync(realDir, { recursive: true });
  mkdirSync(worktreeDir, { recursive: true });
  symlinkSync(realDir, symlinkPath, "dir");

  const allowReal = {
    id: "r-allow",
    label: "Allow real dir",
    effect: "allow",
    actions: ["file_write"],
    scope: { kind: "workspace", hostId: "local", canonicalRoot: realDir },
    enabled: true,
    createdAt: 1000,
    source: "approval_card",
  };
  const lockAlias = {
    id: "r-lock-alias",
    label: "Read-only alias",
    effect: "read_only_lock",
    actions: [],
    scope: { kind: "workspace", hostId: "local", canonicalRoot: symlinkPath },
    enabled: true,
    createdAt: 1001,
    source: "settings",
  };

  // Accessing via symlink alias still triggers read_only_lock against strict alias match
  const locked = evaluateFoxActionPolicy({
    action: "file_write",
    hostId: "local",
    targetPath: symlinkPath,
    missionId: "m-1",
    rules: [allowReal, lockAlias],
    agentToolsEnabled: true,
  });
  assert.equal(locked.allowed, false);
  assert.equal(locked.tier, 3);
  assert.equal(locked.code, "workspace_read_only_locked");
  assert.equal(locked.ruleId, "r-lock-alias");

  // Read-only operations remain allowed Tier 1 without prompts even under lock
  const readOnly = evaluateFoxActionPolicy({
    action: "file_write",
    hostId: "local",
    targetPath: symlinkPath,
    missionId: "m-1",
    rules: [lockAlias],
    agentToolsEnabled: true,
    readOnly: true,
  });
  assert.equal(readOnly.allowed, true);
  assert.equal(readOnly.tier, 1);

  // Single writer blocks second writer targeting same canonical physical dir via alias
  const conflict = evaluateFoxActionPolicy({
    action: "file_write",
    hostId: "local",
    targetPath: symlinkPath,
    missionId: "m-1",
    rules: [allowReal],
    agentToolsEnabled: true,
    workerSessionId: "w-2",
    activeMutatingWriters: [{ workerSessionId: "w-1", hostId: "local", canonicalDir: realDir }],
  });
  assert.equal(conflict.allowed, false);
  assert.equal(conflict.tier, 3);
  assert.equal(conflict.code, "single_writer_conflict");
  assert.equal(conflict.conflictingWorkerId, "w-1");

  // Isolated git worktree dir does not collide with active writer in main checkout
  const separateWorktree = evaluateFoxActionPolicy({
    action: "file_write",
    hostId: "local",
    targetPath: worktreeDir,
    missionId: "m-1",
    rules: [],
    agentToolsEnabled: true,
    workerSessionId: "w-2",
    activeMutatingWriters: [{ workerSessionId: "w-1", hostId: "local", canonicalDir: realDir }],
  });
  assert.equal(separateWorktree.allowed, false);
  assert.equal(separateWorktree.tier, 2);
  assert.equal(separateWorktree.requiresApproval, true);
});

test("workspace rule matching respects path boundaries (/repo/a vs /repo/ab)", () => {
  const rule = {
    id: "r-a",
    label: "Allow /repo/a",
    effect: "allow",
    actions: ["file_write"],
    scope: { kind: "workspace", hostId: "local", canonicalRoot: resolve("/repo/a") },
    enabled: true,
    createdAt: 1000,
    source: "approval_card",
  };

  const exactChild = evaluateFoxActionPolicy({
    action: "file_write",
    hostId: "local",
    targetPath: "/repo/a/src/index.ts",
    missionId: null,
    rules: [rule],
    agentToolsEnabled: true,
    realpathFn: (p) => p,
  });
  assert.equal(exactChild.allowed, true);
  assert.equal(exactChild.tier, 2);
  assert.equal(exactChild.matchedRuleId, "r-a");

  const prefixTrick = evaluateFoxActionPolicy({
    action: "file_write",
    hostId: "local",
    targetPath: "/repo/ab/secret.txt",
    missionId: null,
    rules: [rule],
    agentToolsEnabled: true,
    realpathFn: (p) => p,
  });
  assert.equal(prefixTrick.allowed, false);
  assert.equal(prefixTrick.tier, 2);
  assert.equal(prefixTrick.requiresApproval, true);
});

test("FoxTokenLedger binds parameters/path/session/epoch and enforces single consumption", () => {
  const ledger = new FoxTokenLedger();
  const digest = computeActionParamsDigest({
    action: "git_push",
    hostId: "local",
    canonicalTargetPath: "/srv/repo",
    params: { b: 2, a: 1 },
  });
  const digestDifferentKeyOrder = computeActionParamsDigest({
    action: "git_push",
    hostId: "local",
    canonicalTargetPath: "/srv/repo",
    params: { a: 1, b: 2 },
  });
  assert.equal(digest, digestDifferentKeyOrder);

  const token = ledger.issueToken({
    approvalId: "ap-1",
    action: "git_push",
    canonicalTargetPath: "/srv/repo",
    paramsDigest: digest,
    sessionId: "s-fox",
    sessionEpoch: 3,
    ttlMs: 60_000,
    now: 10_000,
  });

  // Path tamper rejected
  const badPath = ledger.consumeToken({
    tokenId: token.tokenId,
    action: "git_push",
    canonicalTargetPath: "/srv/other",
    paramsDigest: digest,
    sessionId: "s-fox",
    sessionEpoch: 3,
    now: 11_000,
  });
  assert.equal(badPath.ok, false);
  assert.equal(badPath.code, "token_binding_mismatch");

  // Epoch tamper rejected
  const badEpoch = ledger.consumeToken({
    tokenId: token.tokenId,
    action: "git_push",
    canonicalTargetPath: "/srv/repo",
    paramsDigest: digest,
    sessionId: "s-fox",
    sessionEpoch: 2,
    now: 11_000,
  });
  assert.equal(badEpoch.ok, false);
  assert.equal(badEpoch.code, "token_binding_mismatch");

  // Valid single consumption succeeds
  const okConsume = ledger.consumeToken({
    tokenId: token.tokenId,
    action: "git_push",
    canonicalTargetPath: "/srv/repo",
    paramsDigest: digest,
    sessionId: "s-fox",
    sessionEpoch: 3,
    now: 12_000,
  });
  assert.equal(okConsume.ok, true);

  // Replay rejected
  const replay = ledger.consumeToken({
    tokenId: token.tokenId,
    action: "git_push",
    canonicalTargetPath: "/srv/repo",
    paramsDigest: digest,
    sessionId: "s-fox",
    sessionEpoch: 3,
    now: 13_000,
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, "token_consumed");

  // Expired token rejected
  const expiring = ledger.issueToken({
    approvalId: "ap-2",
    action: "file_write",
    canonicalTargetPath: "/srv/repo",
    paramsDigest: digest,
    sessionId: "s-fox",
    sessionEpoch: 3,
    ttlMs: 5_000,
    now: 20_000,
  });
  const expired = ledger.consumeToken({
    tokenId: expiring.tokenId,
    action: "file_write",
    canonicalTargetPath: "/srv/repo",
    paramsDigest: digest,
    sessionId: "s-fox",
    sessionEpoch: 3,
    now: 25_001,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, "token_expired");
});
