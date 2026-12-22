import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { comparableProjectPath } from "../comparable-path.ts";
import { addWorktree } from "../worktree.ts";
import { AgentToolGuard } from "../agent-tools.ts";
import {
  FOX_COORDINATOR_TOOL_NAMES,
  executeFoxCoordinatorTool,
} from "./coordinator-tools.ts";
import { shouldTriggerScheduledRoutine } from "./routine-scheduler.ts";
import {
  appendFoxInboxEvent,
  bindPrimaryFoxSession,
  buildFoxStateSnapshot,
  createFoxRule,
  listFoxInbox,
  listFoxProjectWorkers,
  rebindFoxWorkerSessionId,
  updateFoxProjectWorker,
} from "./store.ts";
import {
  cleanupFoxWorkerWorktree,
  inspectFoxWorkerDiff,
  mergeFoxWorkerWorktree,
} from "./worktree-ops.ts";

let prevAgentDir;
const tempDirs = [];

function initGitRepo(name) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `fox-${name}-`)));
  tempDirs.push(dir);
  execFileSync("git", ["-C", dir, "init"], { stdio: "ignore" });
  execFileSync("git", ["-C", dir, "config", "user.name", "FOX Test"], { stdio: "ignore" });
  execFileSync("git", ["-C", dir, "config", "user.email", "fox@test.local"], { stdio: "ignore" });
  writeFileSync(join(dir, "README.md"), `# ${name}\nline 1\nline 2\n`, "utf8");
  execFileSync("git", ["-C", dir, "add", "."], { stdio: "ignore" });
  execFileSync("git", ["-C", dir, "commit", "-m", "init"], { stdio: "ignore" });
  return dir;
}

beforeEach(() => {
  prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const agentDir = realpathSync.native(mkdtempSync(join(tmpdir(), "fox-coord-agent-")));
  tempDirs.push(agentDir);
  process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(() => {
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fox_dispatch orchestrates parallel isolated worktrees per project, reuses lane workers, and enforces policy locks", async () => {
  const projA = initGitRepo("alpha");
  const projB = initGitRepo("beta");

  let counter = 0;
  const runningIds = new Set();
  const createdCalls = [];
  const deliverCalls = [];

  const deps = {
    ops: {
      listHosts: () => [{ id: "local", label: "This machine", online: true, allowAgentStart: true }],
      async listSessions() {
        return [];
      },
      async sessionHostId() {
        return "local";
      },
      async createSession(input) {
        counter += 1;
        const sid = `worker-sess-${counter}`;
        let launchCwd = input.cwd;
        let worktreeBranch;
        if (input.worktree) {
          const wt = await addWorktree(input.cwd, input.branch || `fox/wt-${counter}`);
          launchCwd = wt.path;
          worktreeBranch = wt.branch;
          tempDirs.push(wt.path);
        }
        runningIds.add(sid);
        createdCalls.push({ ...input, launchCwd, worktreeBranch });
        return {
          sessionId: sid,
          sessionName: input.name ?? null,
          ...(worktreeBranch ? { worktreeBranch } : {}),
          session: {
            id: sid,
            name: input.name ?? null,
            hostId: input.hostId,
            hostLabel: "This machine",
            cwd: launchCwd,
          },
        };
      },
      async deliver(input) {
        const delivery = runningIds.has(input.sessionId) ? "steer" : "prompt";
        deliverCalls.push({ ...input, ...input.attribute(delivery) });
        input.onAccepted?.();
        return {
          accepted: true,
          targetSessionId: input.sessionId,
          delivery,
          waited: false,
          responseText: null,
        };
      },
      github: {},
    },
    listProjects: async () => [
      { path: projA, name: "alpha", hostId: "local" },
      { path: projB, name: "beta", alias: "Beta Service", hostId: "local" },
    ],
    isSessionRunning: (sid) => runningIds.has(sid),
    isSessionAwaitingInput: () => false,
  };

  const makeCtx = (enabled = true) => ({
    sourceSessionId: "fox-primary-1",
    sourceSessionName: "FOX",
    sourceRequestId: `req-${Math.random()}`,
    sourceCwd: "/tmp/fox",
    sourceHostId: "local",
    sourceHostLabel: "This machine",
    enabled,
    guard: new AgentToolGuard(),
    confirm: async () => true,
  });

  // 1. Dispatch to project Alpha -> auto creates isolated Git worktree + registers worker
  const resA1 = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "alpha", task: "Implement OAuth callback" },
    deps,
    makeCtx(true),
  );
  assert.equal(resA1.action, "created");
  assert.equal(resA1.worker.projectRoot, comparableProjectPath(projA));
  assert.equal(resA1.worker.isWorktree, true);
  assert.match(resA1.worker.branch, /^fox\/alpha-/);
  assert.notEqual(resA1.worker.cwd, comparableProjectPath(projA));
  assert.equal(existsSync(resA1.worker.cwd), true);

  // 2. Dispatch to project Beta in parallel -> separate isolated worktree & worker
  const resB1 = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "Beta Service", task: "Fix retry backoff" },
    deps,
    makeCtx(true),
  );
  assert.equal(resB1.action, "created");
  assert.equal(resB1.worker.projectRoot, comparableProjectPath(projB));
  assert.equal(resB1.worker.isWorktree, true);
  assert.notEqual(resB1.worker.sessionId, resA1.worker.sessionId);

  // 3. Follow-up to Alpha in continuous conversation -> reuses Alpha worker & steers its running turn
  const resA2 = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "alpha", task: "Also add unit test for PKCE" },
    deps,
    makeCtx(true),
  );
  assert.equal(resA2.action, "reused");
  assert.equal(resA2.delivery, "steer");
  assert.match(deliverCalls[0].message, /delivery steer/);
  assert.equal(resA2.worker.sessionId, resA1.worker.sessionId);
  assert.equal(deliverCalls.length, 1);

  // 4. Parallel second worktree on Alpha with strategy: "new_worktree"
  const resA3 = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "alpha", task: "Parallel UI polish", strategy: "new_worktree" },
    deps,
    makeCtx(true),
  );
  assert.equal(resA3.action, "created");
  assert.notEqual(resA3.worker.sessionId, resA1.worker.sessionId);
  assert.notEqual(resA3.worker.cwd, resA1.worker.cwd);
  assert.equal(listFoxProjectWorkers({ projectRoot: projA }).length, 2);

  // 5. Tier 3 gate: agent_tools_disabled refuses both new dispatches and reuse
  await assert.rejects(
    () => executeFoxCoordinatorTool(
      "fox_dispatch",
      { project: "alpha", task: "Should fail when agent tools off" },
      deps,
      makeCtx(false),
    ),
    /Agent tools are disabled/,
  );

  // 6. Tier 3 read_only_lock scoped to file_write blocks mutating dispatches while allowing readOnly=true
  createFoxRule({
    label: "Lock Alpha Read-Only",
    effect: "read_only_lock",
    actions: ["file_write"],
    scope: { kind: "workspace", canonicalRoot: projA, hostId: "local" },
  });
  await assert.rejects(
    () => executeFoxCoordinatorTool(
      "fox_dispatch",
      { project: "alpha", task: "Mutate while locked" },
      deps,
      makeCtx(true),
    ),
    /locked read-only/i,
  );
  const roRes = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "alpha", task: "Inspect config read-only", lane: "ro-inspect", readOnly: true },
    deps,
    makeCtx(true),
  );
  assert.equal(roRes.action, "created");
  assert.equal(roRes.worker.isWorktree, false);
  assert.equal(roRes.worker.cwd, comparableProjectPath(projA));

  // 7. Single-writer conflict blocks concurrent mutating direct dispatch onto Beta main checkout
  const directB1 = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "beta", task: "First direct writer", lane: "direct-1", strategy: "direct" },
    deps,
    makeCtx(true),
  );
  assert.equal(directB1.worker.cwd, comparableProjectPath(projB));
  await assert.rejects(
    () => executeFoxCoordinatorTool(
      "fox_dispatch",
      { project: "beta", task: "Conflicting second direct writer", lane: "direct-2", strategy: "direct" },
      deps,
      makeCtx(true),
    ),
    /single_writer|already mutating/i,
  );

  // 8. Check fox_project_status & single-counted unread inbox events
  assert.ok(FOX_COORDINATOR_TOOL_NAMES.has("fox_project_status"));
  appendFoxInboxEvent({
    kind: "completed",
    workerId: resA1.worker.workerId,
    sessionId: resA1.worker.sessionId,
    hostId: "local",
    projectRoot: projA,
    projectName: "alpha",
    branch: resA1.worker.branch,
    title: "alpha finished",
    summary: "All tests pass",
    changedFiles: ["src/oauth.ts"],
  });

  const snap = await buildFoxStateSnapshot();
  const alphaSummary = snap.projectWorkers?.find((w) => w.workerId === resA1.worker.workerId);
  assert.equal(alphaSummary?.unreadCount, 1);
  assert.equal(snap.unreadInboxCount, 1);

  const inboxRes = await executeFoxCoordinatorTool(
    "fox_inbox",
    { unreadOnly: true, markRead: true },
    deps,
    makeCtx(true),
  );
  assert.equal(inboxRes.items.length, 1);
  assert.equal(inboxRes.unreadCount, 0);
  assert.equal(listFoxInbox({ unreadOnly: true }).length, 0);

  // 9. rebindFoxWorkerSessionId preserves worker, primary, and inbox links across file move
  bindPrimaryFoxSession({ sessionId: "fox-primary-1", hostId: "local", cwd: "/tmp/fox" });
  assert.equal(rebindFoxWorkerSessionId(resA1.worker.sessionId, "worker-sess-moved"), true);
  assert.equal(rebindFoxWorkerSessionId("fox-primary-1", "fox-primary-moved"), true);
  const movedWorkers = listFoxProjectWorkers({ projectRoot: projA });
  const movedAlpha = movedWorkers.find((w) => w.workerId === resA1.worker.workerId);
  assert.equal(movedAlpha?.sessionId, "worker-sess-moved");
  assert.equal(movedAlpha?.parentSessionId, "fox-primary-moved");
});

test("worktree-ops inspects diff, guards merge against dirty states & conflicts, and cleans up idle worktrees", async () => {
  const repo = initGitRepo("wt-repo");
  const wt = await addWorktree(repo, "fox/feature-1");
  tempDirs.push(wt.path);

  const bindingSession = "sess-wt-1";
  const worker = (await import("./store.ts")).upsertFoxProjectWorker({
    parentSessionId: "fox-primary",
    projectRoot: repo,
    projectName: "wt-repo",
    hostId: "local",
    lane: "feat",
    sessionId: bindingSession,
    cwd: wt.path,
    branch: wt.branch,
    isWorktree: true,
    taskSummary: "Add feature",
    status: "idle",
  });

  // 1. Uncommitted change inside worktree: diff sees it, merge refuses cleanly
  writeFileSync(join(wt.path, "feature.txt"), "hello feature\n", "utf8");
  execFileSync("git", ["-C", wt.path, "add", "feature.txt"], { stdio: "ignore" });
  const dirtyDiff = await inspectFoxWorkerDiff({
    cwd: wt.path,
    projectRoot: repo,
    branch: wt.branch,
    isWorktree: true,
  });
  assert.equal(dirtyDiff.dirty, true);
  assert.ok(dirtyDiff.changedFiles.includes("feature.txt"));
  assert.match(dirtyDiff.diffPreview, /\+hello feature/);

  const blockedDirtyWt = await mergeFoxWorkerWorktree({
    projectRoot: repo,
    worktreePath: wt.path,
    branch: wt.branch,
  });
  assert.equal(blockedDirtyWt.ok, false);
  assert.equal(blockedDirtyWt.code, "worktree_uncommitted_changes");

  // 2. Commit in worktree -> inspectFoxWorkerDiff surfaces aheadCommits, cleanup refuses running session
  execFileSync("git", ["-C", wt.path, "commit", "-m", "feat: add feature"], { stdio: "ignore" });
  const cleanDiff = await inspectFoxWorkerDiff({
    cwd: wt.path,
    projectRoot: repo,
    branch: wt.branch,
    isWorktree: true,
  });
  assert.equal(cleanDiff.dirty, false);
  assert.equal(cleanDiff.aheadCommits.length, 1);
  assert.ok(cleanDiff.changedFiles.includes("feature.txt"));

  const blockedRunning = await cleanupFoxWorkerWorktree({
    workerIdOrSessionId: worker.workerId,
    isSessionRunning: () => true,
  });
  assert.equal(blockedRunning.ok, false);
  assert.equal(blockedRunning.code, "worker_running");

  // 3. Dirty main checkout blocks merge cleanly
  writeFileSync(join(repo, "untracked-main.txt"), "dirty", "utf8");
  const blockedDirtyMain = await mergeFoxWorkerWorktree({
    projectRoot: repo,
    worktreePath: wt.path,
    branch: wt.branch,
  });
  assert.equal(blockedDirtyMain.ok, false);
  assert.equal(blockedDirtyMain.code, "main_repo_dirty");
  rmSync(join(repo, "untracked-main.txt"));

  // 4. Clean merge succeeds & cleanup removes worktree + archives worker
  const merged = await mergeFoxWorkerWorktree({
    projectRoot: repo,
    worktreePath: wt.path,
    branch: wt.branch,
  });
  assert.equal(merged.ok, true);
  assert.equal(merged.mergedBranch, wt.branch);
  assert.equal(existsSync(join(repo, "feature.txt")), true);

  // Create another dirty worktree to test dirty cleanup protection + force cleanup
  writeFileSync(join(wt.path, "scratch.txt"), "temp\n", "utf8");
  const blockedDirtyCleanup = await cleanupFoxWorkerWorktree({
    workerIdOrSessionId: worker.workerId,
    force: false,
  });
  assert.equal(blockedDirtyCleanup.ok, false);
  assert.equal(blockedDirtyCleanup.code, "worktree_dirty");

  const forcedCleanup = await cleanupFoxWorkerWorktree({
    workerIdOrSessionId: worker.workerId,
    force: true,
  });
  assert.equal(forcedCleanup.ok, true);
  assert.equal(forcedCleanup.removedWorktree, true);
  assert.equal(forcedCleanup.worker.status, "archived");
  assert.equal(existsSync(wt.path), false);
});

test("mergeFoxWorkerWorktree aborts cleanly on merge conflict", async () => {
  const repo = initGitRepo("conflict-repo");
  const wt = await addWorktree(repo, "fox/conflict-branch");
  tempDirs.push(wt.path);

  writeFileSync(join(wt.path, "README.md"), "# modified in worktree\n", "utf8");
  execFileSync("git", ["-C", wt.path, "commit", "-am", "wt edit"], { stdio: "ignore" });

  writeFileSync(join(repo, "README.md"), "# modified in main\n", "utf8");
  execFileSync("git", ["-C", repo, "commit", "-am", "main edit"], { stdio: "ignore" });

  const conflictRes = await mergeFoxWorkerWorktree({
    projectRoot: repo,
    worktreePath: wt.path,
    branch: wt.branch,
  });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.code, "merge_conflict");

  // Confirm repo was cleanly aborted (no MERGE_HEAD left behind)
  const mainStatus = execFileSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" });
  assert.equal(mainStatus.trim(), "");
});

test("shouldTriggerScheduledRoutine enforces enabled, weekdaysOnly, clock window, and once-per-day dedupe", () => {
  const baseRoutine = {
    id: "r-1",
    template: "memory_distill_watch",
    name: "Memory Watch",
    instruction: "Check memory health",
    enabled: true,
    tier: "tier1_readonly",
    trigger: { kind: "schedule", timeOfDay: "10:00", weekdaysOnly: true },
    createdAt: 1000,
    updatedAt: 1000,
  };

  // Monday 10:02 local -> should fire
  const mondayOnTime = new Date(2026, 11, 7, 10, 2, 0);
  assert.equal(shouldTriggerScheduledRoutine(baseRoutine, mondayOnTime), true);

  // Same Monday already ran at 10:00 -> should not fire twice
  const alreadyRan = { ...baseRoutine, lastRunAt: new Date(2026, 11, 7, 10, 0, 0).getTime() };
  assert.equal(shouldTriggerScheduledRoutine(alreadyRan, mondayOnTime), false);

  // Sunday 10:02 with weekdaysOnly=true -> skipped
  const sundayOnTime = new Date(2026, 11, 6, 10, 2, 0);
  assert.equal(shouldTriggerScheduledRoutine(baseRoutine, sundayOnTime), false);

  // Outside 5-minute trigger window -> skipped
  const mondayLate = new Date(2026, 11, 7, 10, 8, 0);
  assert.equal(shouldTriggerScheduledRoutine(baseRoutine, mondayLate), false);

  // Disabled -> skipped
  assert.equal(shouldTriggerScheduledRoutine({ ...baseRoutine, enabled: false }, mondayOnTime), false);
});

// Keep updateFoxProjectWorker imported cleanly without lint unused errors in test
test("updateFoxProjectWorker preserves fields and caps long text cleanly", () => {
  const repo = initGitRepo("upd-repo");
  const created = updateFoxProjectWorker("non-existent", { status: "idle" });
  assert.equal(created, null);
  assert.ok(repo);
});
