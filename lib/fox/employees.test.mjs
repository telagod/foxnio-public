import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { AgentToolGuard } from "../agent-tools.ts";
import { closeNotificationStore } from "../notification-store.ts";
import { getFoxAgentsPath } from "./workspace-path.ts";
import { addWorktree } from "../worktree.ts";
import {
  buildEmployeeSpawnEnvelope,
  buildEmployeeWakeupDeltaEnvelope,
  formatEmployeeHandoffPacket,
  inferFoxEmployeeTemplateForTask,
  listFoxEmployeeTemplates,
  readEmployeeMemory,
  writeEmployeeMemory,
} from "./employees.ts";
import { executeFoxCoordinatorTool } from "./coordinator-tools.ts";
import {
  createFoxRule,
  fireFoxEmployee,
  getFoxEmployee,
  hireFoxEmployee,
  listFoxEmployees,
  listFoxProjectWorkers,
  updateFoxEmployee,
  updateFoxProjectWorker,
} from "./store.ts";
import {
  GET as employeesListGet,
  POST as employeesHirePost,
} from "../../app/api/fox/employees/route.ts";
import {
  DELETE as employeeFireDelete,
  GET as employeeDetailGet,
  PATCH as employeeDetailPatch,
} from "../../app/api/fox/employees/[id]/route.ts";
import { POST as employeeDispatchPost } from "../../app/api/fox/employees/[id]/dispatch/route.ts";

let prevAgentDir;
let prevFoxnioDataDir;
const tempDirs = [];

function initGitRepo(name) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `fox-emp-repo-${name}-`)));
  tempDirs.push(dir);
  execFileSync("git", ["-C", dir, "init"], { stdio: "ignore" });
  execFileSync("git", ["-C", dir, "config", "user.name", "FOX Test"], { stdio: "ignore" });
  execFileSync("git", ["-C", dir, "config", "user.email", "fox@test.local"], { stdio: "ignore" });
  writeFileSync(join(dir, "README.md"), `# ${name}\ninitial\n`, "utf8");
  execFileSync("git", ["-C", dir, "add", "."], { stdio: "ignore" });
  execFileSync("git", ["-C", dir, "commit", "-m", "initial commit"], { stdio: "ignore" });
  return dir;
}

beforeEach(() => {
  prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  prevFoxnioDataDir = process.env.FOXNIO_DATA_DIR;
  delete process.env.FOXNIO_DATA_DIR;
  const agentDir = realpathSync.native(mkdtempSync(join(tmpdir(), "fox-emp-agent-")));
  tempDirs.push(agentDir);
  process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(() => {
  closeNotificationStore();
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  if (prevFoxnioDataDir === undefined) delete process.env.FOXNIO_DATA_DIR;
  else process.env.FOXNIO_DATA_DIR = prevFoxnioDataDir;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("employee hire/update/fire lifecycle, built-in reactivation, coordinator protection, and 32KB MEMORY.md cap", () => {
  const initial = listFoxEmployees();
  assert.ok(initial.some((p) => p.id === "fox-coordinator" && p.enabled));
  assert.ok(initial.some((p) => p.id === "fox-reviewer" && !p.enabled && p.builtIn));
  assert.ok(listFoxEmployeeTemplates().some((t) => t.templateId === "builder"));

  // Reserved slug "fox" and firing coordinator are rejected
  assert.throws(
    () => hireFoxEmployee({ name: "FOX Clone", slug: "fox", role: "Duplicate coordinator" }),
    /reserved/i,
  );
  assert.throws(() => fireFoxEmployee("fox-coordinator"), /Primary FOX/i);

  // Hiring built-in template reactivates fox-reviewer cleanly instead of creating duplicate
  const reviewerHire = hireFoxEmployee({ templateId: "reviewer" });
  assert.equal(reviewerHire.employee.id, "fox-reviewer");
  assert.equal(reviewerHire.employee.enabled, true);

  // Template hire creates builder employee and private MEMORY.md
  const builderHire = hireFoxEmployee({ templateId: "builder" });
  assert.equal(builderHire.employee.persona.slug, "builder");
  assert.equal(builderHire.employee.defaultReadOnly, false);
  assert.equal(builderHire.settings.roster.multiPersonaEnabled, true);

  // Duplicate active slug fails with 409
  assert.throws(
    () => hireFoxEmployee({ name: "Builder 2", slug: "builder", role: "Duplicate builder" }),
    /already hired/i,
  );

  // Custom employee creation + update + private memory 32KB cap
  const custom = hireFoxEmployee({
    name: "Perf Analyst",
    slug: "perf",
    role: "Latency & flamegraph specialist",
    category: "research",
    defaultReadOnly: true,
    boundSkills: ["profiling"],
  });
  assert.equal(custom.employee.persona.slug, "perf");

  const updated = updateFoxEmployee(custom.employee.id, {
    role: "Flamegraph & memory profiler",
    defaultModel: "claude-sonnet",
  });
  assert.equal(updated.employee.role, "Flamegraph & memory profiler");
  assert.equal(updated.employee.defaultModel, "claude-sonnet");

  const savedMem = writeEmployeeMemory("perf", "# Perf Notes\nAlways isolate baseline run.\n");
  assert.ok(existsSync(savedMem.path));
  assert.match(readEmployeeMemory("perf").content, /Always isolate baseline run/);
  assert.throws(
    () => writeEmployeeMemory("perf", "x".repeat(32 * 1024 + 10)),
    /exceeds 32768 bytes/i,
  );

  // Built-in employee fire disables only; custom employee fire removes from roster
  const firedBuiltIn = fireFoxEmployee("fox-reviewer");
  assert.equal(firedBuiltIn.removed, false);
  assert.equal(firedBuiltIn.disabledOnly, true);
  assert.equal(getFoxEmployee("fox-reviewer")?.enabled, false);

  const firedCustom = fireFoxEmployee("perf");
  assert.equal(firedCustom.removed, true);
  assert.equal(getFoxEmployee("perf"), null);
});

test("buildEmployeeSpawnEnvelope and buildEmployeeWakeupDeltaEnvelope enforce 4-layer context contracts", () => {
  const { employee } = hireFoxEmployee({ templateId: "builder" });
  writeEmployeeMemory("builder", "# Builder Role Memory\nRun npm run typecheck before handoff.\n");
  const mem = readEmployeeMemory("builder");

  const handoff = formatEmployeeHandoffPacket({
    workerId: "pw-rev-1",
    parentSessionId: "primary-1",
    missionId: null,
    projectRoot: "/srv/app",
    projectName: "app",
    hostId: "local",
    lane: "emp-reviewer",
    sessionId: "sess-rev-1",
    cwd: "/srv/app",
    branch: null,
    isWorktree: false,
    readOnly: true,
    taskSummary: "Review auth callback",
    status: "idle",
    createdAt: 1000,
    updatedAt: 2000,
    changedFiles: ["src/auth.ts"],
    lastOutputPreview: "Found PKCE edge case when verifier is empty.",
    employeeId: "fox-reviewer",
    employeeName: "Reviewer",
    employeeSlug: "reviewer",
  });

  const spawnEnvelope = buildEmployeeSpawnEnvelope({
    employee,
    projectName: "app",
    projectRoot: "/srv/app",
    worktreeBranch: "fox/app-builder",
    readOnly: false,
    memoryPath: mem.path,
    memoryContent: mem.content,
    handoffBlock: handoff,
  });
  assert.match(spawnEnvelope, /@builder/);
  assert.match(spawnEnvelope, /Three-Domain Memory Contract/);
  assert.match(spawnEnvelope, /Run npm run typecheck before handoff/);
  assert.match(spawnEnvelope, /skill:\/\/verification-before-completion/);
  assert.match(spawnEnvelope, /From: Reviewer \(@reviewer\)/);
  assert.match(spawnEnvelope, /PKCE edge case/);

  const baseWorker = {
    workerId: "pw-bld-1",
    parentSessionId: "primary-1",
    missionId: null,
    projectRoot: "/srv/app",
    projectName: "app",
    hostId: "local",
    lane: "emp-builder",
    sessionId: "sess-bld-1",
    cwd: "/srv/wt-bld",
    branch: "fox/app-builder",
    isWorktree: true,
    readOnly: false,
    taskSummary: "Implement fix",
    status: "idle",
    createdAt: 10_000,
    updatedAt: 50_000,
    changedFiles: [],
    lastHeadSha: "abc111",
  };

  // Fast turn with unchanged HEAD -> null (zero redundant delta tokens)
  assert.equal(
    buildEmployeeWakeupDeltaEnvelope({
      employee,
      worker: baseWorker,
      nowMs: 55_000,
      currentHeadSha: "abc111",
      recentCommits: [],
      dirtyCount: 1,
    }),
    null,
  );

  // HEAD drift OR stale (>2h) -> emits compact delta
  const drifted = buildEmployeeWakeupDeltaEnvelope({
    employee,
    worker: baseWorker,
    nowMs: 50_000 + 3 * 3_600_000,
    currentHeadSha: "def222",
    recentCommits: ["def222 fix pkce"],
    dirtyCount: 2,
  });
  assert.ok(drifted);
  assert.match(drifted, /Time since last active turn: 3h/);
  assert.match(drifted, /Repository HEAD advanced: abc111 -> def222/);
  assert.match(drifted, /def222 fix pkce/);
  assert.match(drifted, /2 uncommitted path/);
});

test("fox_roster, fox_hire_employee, and fox_dispatch enforce per-employee lanes, allowedProjects, wakeup delta, handoff, and resetContext", async () => {
  const projA = initGitRepo("app");
  const projB = initGitRepo("docs");

  let counter = 0;
  const createdCalls = [];
  const deliverCalls = [];

  const deps = {
    ops: {
      listHosts: () => [{ id: "local", label: "Local", online: true, allowAgentStart: true }],
      async listSessions() {
        return [];
      },
      async sessionHostId() {
        return "local";
      },
      async createSession(input) {
        counter += 1;
        const sid = `emp-sess-${counter}`;
        let launchCwd = input.cwd;
        let worktreeBranch;
        if (input.worktree) {
          const wt = await addWorktree(input.cwd, input.branch || `fox/wt-${counter}`);
          launchCwd = wt.path;
          worktreeBranch = wt.branch;
          tempDirs.push(wt.path);
        }
        createdCalls.push({ ...input, launchCwd, worktreeBranch });
        return {
          sessionId: sid,
          sessionName: input.name ?? null,
          ...(worktreeBranch ? { worktreeBranch } : {}),
          session: {
            id: sid,
            name: input.name ?? null,
            hostId: input.hostId,
            hostLabel: "Local",
            cwd: launchCwd,
          },
        };
      },
      async deliver(input) {
        const delivery = "prompt";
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
      { path: projA, name: "app", hostId: "local" },
      { path: projB, name: "docs", hostId: "local" },
    ],
    isSessionRunning: () => false,
    isSessionAwaitingInput: () => false,
  };

  const makeCtx = () => ({
    sourceSessionId: "fox-primary-emp",
    sourceSessionName: "Primary FOX",
    sourceRequestId: `req-${Math.random()}`,
    sourceCwd: "/tmp/fox",
    sourceHostId: "local",
    sourceHostLabel: "Local",
    enabled: true,
    guard: new AgentToolGuard(),
    confirm: async () => true,
  });

  // Hire @builder and @qa via fox_hire_employee (scope @qa only to projA)
  await executeFoxCoordinatorTool("fox_hire_employee", { templateId: "builder" }, deps, makeCtx());
  await executeFoxCoordinatorTool(
    "fox_hire_employee",
    { templateId: "qa", allowedProjects: [projA] },
    deps,
    makeCtx(),
  );
  // Activate built-in @reviewer too
  await executeFoxCoordinatorTool("fox_hire_employee", { templateId: "reviewer" }, deps, makeCtx());

  const roster = await executeFoxCoordinatorTool("fox_roster", {}, deps, makeCtx());
  assert.ok(roster.employees.some((e) => e.persona.slug === "builder"));
  assert.ok(roster.employees.some((e) => e.persona.slug === "reviewer" && e.enabled));

  // Dispatch @builder and @reviewer on same project -> distinct lanes ("emp-builder" vs "emp-reviewer")
  const bld1 = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "app", employee: "@builder", task: "Implement endpoint" },
    deps,
    makeCtx(),
  );
  assert.equal(bld1.action, "created");
  assert.equal(bld1.worker.lane, "emp-builder");
  assert.equal(bld1.worker.employeeSlug, "builder");
  assert.equal(bld1.worker.readOnly, false);

  const rev1 = await executeFoxCoordinatorTool(
    "fox_dispatch",
    {
      project: "app",
      employee: "reviewer",
      task: "Audit builder implementation",
      handoffFromWorkerId: bld1.worker.sessionId,
    },
    deps,
    makeCtx(),
  );
  assert.equal(rev1.action, "created");
  assert.equal(rev1.worker.lane, "emp-reviewer");
  assert.equal(rev1.worker.readOnly, true);
  assert.notEqual(rev1.worker.sessionId, bld1.worker.sessionId);
  assert.match(createdCalls[1].prompt, /\[Structured Handoff\]\nFrom: .*\(@builder\)/);

  // @qa is scoped only to projA -> dispatching on projB must fail
  await assert.rejects(
    () => executeFoxCoordinatorTool(
      "fox_dispatch",
      { project: "docs", employee: "qa", task: "Check docs" },
      deps,
      makeCtx(),
    ),
    /not authorized for workspace/i,
  );

  // Advance git HEAD in projA so follow-up onto @builder receives Wakeup Delta envelope
  writeFileSync(join(projA, "README.md"), "# app\nsecond commit\n", "utf8");
  execFileSync("git", ["-C", projA, "add", "."], { stdio: "ignore" });
  execFileSync("git", ["-C", projA, "commit", "-m", "chore: advance head"], { stdio: "ignore" });

  // Also test on-branch or root SHA drift: update bld1's lastHeadSha to old SHA to simulate drift
  updateFoxProjectWorker(bld1.worker.sessionId, { lastHeadSha: "0000000" });

  const bldFollow = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "app", employee: "builder", task: "Add unit tests" },
    deps,
    makeCtx(),
  );
  assert.equal(bldFollow.action, "reused");
  assert.match(deliverCalls[0].message, /\[Context Sync Delta · @builder\]/);
  assert.match(deliverCalls[0].message, /Repository HEAD advanced: 0000000 ->/);

  // Write builder private memory and dispatch with resetContext: true -> archives old worker, spawns fresh, retains memory
  writeEmployeeMemory("builder", "# Builder Role Memory\nSticky architecture note.\n");
  const bldReset = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "app", employee: "builder", task: "Fresh rewrite", resetContext: true },
    deps,
    makeCtx(),
  );
  assert.equal(bldReset.action, "created");
  assert.notEqual(bldReset.worker.sessionId, bld1.worker.sessionId);
  assert.match(createdCalls[2].prompt, /Sticky architecture note/);
  const activeBuilders = listFoxProjectWorkers().filter((w) => w.employeeSlug === "builder");
  assert.equal(activeBuilders.length, 1);
  assert.equal(activeBuilders[0].sessionId, bldReset.worker.sessionId);
});

test("REST endpoints /api/fox/employees CRUD, MEMORY.md update, and reset_context work end-to-end", async () => {
  const listRes1 = await employeesListGet();
  assert.equal(listRes1.status, 200);
  const listData1 = await listRes1.json();
  assert.ok(Array.isArray(listData1.templates) && listData1.templates.length >= 6);

  const hireReq = new Request("http://localhost/api/fox/employees", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Docs Writer",
      slug: "docs",
      role: "API & README documentation",
      category: "custom",
      defaultReadOnly: false,
      boundSkills: ["docs"],
    }),
  });
  const hireRes = await employeesHirePost(hireReq);
  assert.equal(hireRes.status, 201);
  const hireBody = await hireRes.json();
  assert.equal(hireBody.employee.persona.slug, "docs");
  assert.match(readFileSync(getFoxAgentsPath(), "utf8"), /Docs Writer/);

  const getRes = await employeeDetailGet(new Request("http://localhost/api/fox/employees/emp-docs"), {
    params: Promise.resolve({ id: "emp-docs" }),
  });
  assert.equal(getRes.status, 200);
  const detail = await getRes.json();
  assert.equal(detail.employee.persona.slug, "docs");
  assert.match(detail.memory.content, /Docs Writer/);

  const patchReq = new Request("http://localhost/api/fox/employees/emp-docs", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      role: "Technical documentation author",
      memoryContent: "# Docs Role Memory\nUse concise tables.\n",
    }),
  });
  const patchRes = await employeeDetailPatch(patchReq, {
    params: Promise.resolve({ id: "emp-docs" }),
  });
  assert.equal(patchRes.status, 200);
  const patchBody = await patchRes.json();
  assert.equal(patchBody.employee.role, "Technical documentation author");
  assert.match(readFileSync(getFoxAgentsPath(), "utf8"), /Technical documentation author/);
  assert.match(patchBody.memory.content, /Use concise tables/);

  const resetReq = new Request("http://localhost/api/fox/employees/emp-docs/dispatch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "reset_context" }),
  });
  const resetRes = await employeeDispatchPost(resetReq, {
    params: Promise.resolve({ id: "emp-docs" }),
  });
  assert.equal(resetRes.status, 200);
  const resetBody = await resetRes.json();
  assert.equal(resetBody.reset, true);
  assert.equal(resetBody.archivedWorkers, 0);

  const delRes = await employeeFireDelete(new Request("http://localhost/api/fox/employees/emp-docs"), {
    params: Promise.resolve({ id: "emp-docs" }),
  });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.removed, true);
  assert.doesNotMatch(readFileSync(getFoxAgentsPath(), "utf8"), /Docs Writer/);
});

test("inferFoxEmployeeTemplateForTask and fox_dispatch auto-hire template, custom, and inferred specialists safely", async () => {
  assert.equal(inferFoxEmployeeTemplateForTask("请帮我审查这个 PR 的安全漏洞").slug, "reviewer");
  assert.equal(inferFoxEmployeeTemplateForTask("Write regression unit test for login").slug, "qa");
  assert.equal(inferFoxEmployeeTemplateForTask("排查 nginx 崩溃日志与 CI 部署失败").slug, "ops");
  assert.equal(inferFoxEmployeeTemplateForTask("Design architecture RFC for sharding").slug, "architect");
  assert.equal(inferFoxEmployeeTemplateForTask("更新 CHANGELOG 和发布文档").slug, "steward");
  assert.equal(inferFoxEmployeeTemplateForTask("Inspect config file", true).slug, "reviewer");
  assert.equal(inferFoxEmployeeTemplateForTask("Implement billing retry logic").slug, "builder");

  const projApp = initGitRepo("auto-app");
  const projApi = initGitRepo("auto-api");
  const projLocked = initGitRepo("locked-api");

  let counter = 0;
  const createdCalls = [];
  const deps = {
    ops: {
      listHosts: () => [{ id: "local", label: "Local", online: true, allowAgentStart: true }],
      async listSessions() {
        return [];
      },
      async sessionHostId() {
        return "local";
      },
      async createSession(input) {
        counter += 1;
        const sid = `autohire-sess-${counter}`;
        let launchCwd = input.cwd;
        let worktreeBranch;
        if (input.worktree) {
          const wt = await addWorktree(input.cwd, input.branch || `fox/ah-${counter}`);
          launchCwd = wt.path;
          worktreeBranch = wt.branch;
          tempDirs.push(wt.path);
        }
        createdCalls.push({ ...input, launchCwd, worktreeBranch });
        return {
          sessionId: sid,
          sessionName: input.name ?? null,
          ...(worktreeBranch ? { worktreeBranch } : {}),
          session: {
            id: sid,
            name: input.name ?? null,
            hostId: input.hostId,
            hostLabel: "Local",
            cwd: launchCwd,
          },
        };
      },
      async deliver(input) {
        return {
          accepted: true,
          targetSessionId: input.sessionId,
          delivery: "prompt",
          waited: false,
          responseText: null,
        };
      },
      github: {},
    },
    listProjects: async () => [
      { path: projApp, name: "auto-app", hostId: "local" },
      { path: projApi, name: "auto-api", hostId: "local" },
      { path: projLocked, name: "locked-api", hostId: "local" },
    ],
    isSessionRunning: () => false,
    isSessionAwaitingInput: () => false,
  };
  const makeCtx = (enabled = true) => ({
    sourceSessionId: "fox-primary-auto",
    sourceSessionName: "Primary FOX",
    sourceRequestId: `req-${Math.random()}`,
    sourceCwd: "/tmp/fox",
    sourceHostId: "local",
    sourceHostLabel: "Local",
    enabled,
    guard: new AgentToolGuard(),
    confirm: async () => true,
  });

  // 1. Policy gates block BEFORE auto-hiring into roster
  await assert.rejects(
    () => executeFoxCoordinatorTool(
      "fox_dispatch",
      { project: "auto-app", employee: "@builder", task: "Should fail disabled" },
      deps,
      makeCtx(false),
    ),
    /Agent tools are disabled/,
  );
  assert.equal(getFoxEmployee("builder"), null);

  createFoxRule({
    label: "Lock locked-api read only",
    effect: "read_only_lock",
    actions: ["file_write"],
    scope: { kind: "workspace", canonicalRoot: projLocked, hostId: "local" },
  });
  await assert.rejects(
    () => executeFoxCoordinatorTool(
      "fox_dispatch",
      { project: "locked-api", employee: "@builder", task: "Mutate locked repo" },
      deps,
      makeCtx(true),
    ),
    /locked read-only/i,
  );
  assert.equal(getFoxEmployee("builder"), null);

  // 2. Omitting employee infers & auto-hires @reviewer for security review prompt
  const inferredRev = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "auto-app", task: "请做一次代码审查和安全审计 diff 检查" },
    deps,
    makeCtx(true),
  );
  assert.equal(inferredRev.action, "created");
  assert.equal(inferredRev.autoHired, true);
  assert.equal(inferredRev.employee.slug, "reviewer");
  assert.equal(getFoxEmployee("fox-reviewer")?.hiredBy, "auto");
  assert.equal(inferredRev.worker.readOnly, true);

  // 3. Passing unhired template slug "@builder" auto-hires & creates isolated worktree
  const autoBld = await executeFoxCoordinatorTool(
    "fox_dispatch",
    { project: "auto-api", employee: "@builder", task: "Implement billing webhook" },
    deps,
    makeCtx(true),
  );
  assert.equal(autoBld.action, "created");
  assert.equal(autoBld.autoHired, true);
  assert.equal(autoBld.employee.slug, "builder");
  assert.equal(getFoxEmployee("builder")?.hiredBy, "auto");
  assert.ok(readEmployeeMemory("builder").content.includes("Role Memory"));

  // 4. Passing brand-new custom slug auto-hires & persists custom role + skills
  const autoCustom = await executeFoxCoordinatorTool(
    "fox_dispatch",
    {
      project: "auto-app",
      employee: "@sec-audit",
      employeeName: "Sec Audit",
      employeeRole: "AppSec & Secrets Auditor",
      employeeInstructions: "Inspect JWT and OAuth state handling.",
      employeeSkills: ["security-review"],
      readOnly: true,
      task: "Audit session cookie flags",
    },
    deps,
    makeCtx(true),
  );
  assert.equal(autoCustom.autoHired, true);
  assert.equal(autoCustom.employee.slug, "sec-audit");
  const persistedCustom = getFoxEmployee("sec-audit");
  assert.equal(persistedCustom?.name, "Sec Audit");
  assert.equal(persistedCustom?.hiredBy, "auto");
  assert.deepEqual(persistedCustom?.boundSkills, ["security-review"]);

  // 5. Explicit autoHire=false rejects unhired unknown employee
  await assert.rejects(
    () => executeFoxCoordinatorTool(
      "fox_dispatch",
      { project: "auto-app", employee: "@never-hire", autoHire: false, task: "noop" },
      deps,
      makeCtx(true),
    ),
    /not found/i,
  );
});
