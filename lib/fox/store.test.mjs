import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { removeTempDir } from "../../tests/remove-temp-dir.mjs";
import { comparableProjectPath } from "../comparable-path.ts";
import { computeActionParamsDigest, getFoxTokenLedger } from "./policy.ts";
import {
  FoxStoreError,
  bindPrimaryFoxSession,
  buildFoxStateSnapshot,
  buildMissionWorkbenchSnapshot,
  completeFoxMission,
  createFoxMission,
  createFoxRoutine,
  createFoxRule,
  decideFoxApproval,
  deleteFoxMission,
  deleteFoxRoutine,
  deleteFoxRule,
  evaluateAndCreateFoxApproval,
  executeFoxRoutine,
  getFoxSettingsSnapshot,
  listFoxRoutines,
  listFoxRules,
  loadFoxPersistedState,
  recordFoxEvidence,
  setFoxEvidenceCheckOff,
  stopFoxMission,
  updateFoxAttentionSettings,
  updateFoxMission,
  updateFoxRosterConfig,
  updateFoxRoutine,
} from "./store.ts";

let prevAgentDir;
let tempDirs = [];

beforeEach(() => {
  prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "fox-store-test-")));
  tempDirs.push(dir);
  process.env.PI_CODING_AGENT_DIR = dir;
  getFoxTokenLedger().reset();
});

afterEach(async () => {
  getFoxTokenLedger().reset();
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  for (const dir of tempDirs.splice(0)) await removeTempDir(dir);
});

test("parallel Topic Missions stay isolated from Primary FOX and preserve dispatch budget across pause/resume", () => {
  const primary = bindPrimaryFoxSession({ sessionId: "s-primary", hostId: "local", cwd: "/srv/hub" });
  assert.equal(primary.sessionId, "s-primary");
  assert.equal(primary.epoch, 1);

  const m1 = createFoxMission({
    title: "Auth Rewrite",
    objective: "Update OAuth callbacks",
    sessionId: "s-mission-1",
    hostId: "local",
    cwd: "/srv/web",
  });
  const m2 = createFoxMission({
    title: "CI Timeout",
    objective: "Investigate node-2 build timeout",
    sessionId: "s-mission-2",
    hostId: "node-2",
    cwd: "/srv/api",
  });

  // Consuming dispatches and pausing m1 never resets dispatchesUsed or mutates m2 / primary
  updateFoxMission(m1.missionId, { incrementDispatches: 3 });
  const paused = updateFoxMission(m1.missionId, { status: "paused" });
  assert.equal(paused.status, "paused");
  assert.equal(paused.budget.dispatchesUsed, 3);

  const resumed = updateFoxMission(m1.missionId, { status: "active" });
  assert.equal(resumed.status, "active");
  assert.equal(resumed.budget.dispatchesUsed, 3);

  const state = loadFoxPersistedState();
  assert.equal(state.primary.sessionId, "s-primary");
  assert.equal(state.missions.length, 2);
  assert.equal(state.missions.find((m) => m.missionId === m2.missionId)?.status, "active");

  // Archiving is required before deleting
  assert.throws(() => deleteFoxMission(m2.missionId), FoxStoreError);
  updateFoxMission(m2.missionId, { status: "archived" });
  assert.deepEqual(deleteFoxMission(m2.missionId), { deleted: true });
});

test("approval card flow handles allow_once single-use tokens, always_allow Custom Rules, deny notes, and multi-tab conflicts", () => {
  const mission = createFoxMission({
    title: "Write Middleware",
    objective: "Edit auth handler",
    sessionId: "s-mission-approval",
    hostId: "local",
    cwd: "/srv/auth",
  });

  // Request approval #1 -> Allow once issues single-use bound token
  const queuedOne = evaluateAndCreateFoxApproval({
    entityKind: "mission",
    missionId: mission.missionId,
    sessionId: mission.sessionId,
    hostId: "local",
    hostLabel: "This machine",
    intentSummary: "Modify auth middleware",
    action: "file_write",
    requestedPath: "/srv/auth",
    riskNotes: ["Modifies repository working tree"],
    params: { file: "auth.ts" },
    agentToolsEnabled: true,
  });
  assert.ok(queuedOne.approval);
  assert.equal(queuedOne.approval.status, "pending");

  const decidedOnce = decideFoxApproval(queuedOne.approval.id, { decision: "allow_once", agentToolsEnabled: true });
  assert.equal(decidedOnce.conflict, false);
  assert.equal(decidedOnce.approval.status, "approved_once");
  assert.ok(decidedOnce.tokenId);

  // Second browser tab deciding the same card hits idempotent conflict without throwing
  const secondTab = decideFoxApproval(queuedOne.approval.id, { decision: "deny", agentToolsEnabled: true });
  assert.equal(secondTab.conflict, true);
  assert.equal(secondTab.approval.status, "approved_once");

  // Single-use token verifies and prevents replay
  const digest = computeActionParamsDigest({
    action: "file_write",
    hostId: "local",
    canonicalTargetPath: queuedOne.approval.canonicalTargetPath,
    params: { file: "auth.ts" },
  });
  const consumed = getFoxTokenLedger().consumeToken({
    tokenId: decidedOnce.tokenId,
    action: "file_write",
    canonicalTargetPath: queuedOne.approval.canonicalTargetPath,
    paramsDigest: digest,
    sessionId: mission.sessionId,
    sessionEpoch: mission.epoch,
  });
  assert.equal(consumed.ok, true);
  const replay = getFoxTokenLedger().consumeToken({
    tokenId: decidedOnce.tokenId,
    action: "file_write",
    canonicalTargetPath: queuedOne.approval.canonicalTargetPath,
    paramsDigest: digest,
    sessionId: mission.sessionId,
    sessionEpoch: mission.epoch,
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, "token_consumed");

  // Request approval #2 -> Always allow (mission-scoped) precipitates readable Custom Rule
  const queuedTwo = evaluateAndCreateFoxApproval({
    entityKind: "mission",
    missionId: mission.missionId,
    sessionId: mission.sessionId,
    hostId: "local",
    intentSummary: "Write session tests",
    action: "file_write",
    requestedPath: "/srv/auth/test.ts",
    agentToolsEnabled: true,
  });
  assert.ok(queuedTwo.approval);
  const decidedAlways = decideFoxApproval(queuedTwo.approval.id, {
    decision: "always_allow",
    ruleScope: "mission",
    agentToolsEnabled: true,
  });
  assert.equal(decidedAlways.approval.status, "approved_rule");
  assert.ok(decidedAlways.rule);
  assert.equal(decidedAlways.rule.scope.kind, "mission");
  assert.equal(listFoxRules().length, 1);

  // Subsequent matching request for the same mission now passes Tier 2 automatically without queuing a card
  const autoPass = evaluateAndCreateFoxApproval({
    entityKind: "mission",
    missionId: mission.missionId,
    sessionId: mission.sessionId,
    hostId: "local",
    intentSummary: "Another file edit in mission",
    action: "file_write",
    requestedPath: "/srv/auth/other.ts",
    agentToolsEnabled: true,
  });
  assert.equal(autoPass.approval, null);
  assert.ok(autoPass.tokenId);

  // Deny stores steering note
  const queuedPush = evaluateAndCreateFoxApproval({
    entityKind: "mission",
    missionId: mission.missionId,
    sessionId: mission.sessionId,
    hostId: "local",
    intentSummary: "Push branch to origin",
    action: "git_push",
    requestedPath: "/srv/auth",
    agentToolsEnabled: true,
  });
  assert.ok(queuedPush.approval);
  const denied = decideFoxApproval(queuedPush.approval.id, {
    decision: "deny",
    denyReason: "Run integration tests locally first",
  });
  assert.equal(denied.approval.status, "denied");
  assert.equal(denied.approval.denyReason, "Run integration tests locally first");
});

test("read_only_lock rule blocks approval even after pending approval card was created", async () => {
  const dir = tempDirs[0];
  const realWorkspace = join(dir, "real-prod");
  const symlinkWorkspace = join(dir, "alias-prod");
  mkdirSync(realWorkspace, { recursive: true });
  symlinkSync(realWorkspace, symlinkWorkspace, "dir");

  const queued = evaluateAndCreateFoxApproval({
    entityKind: "primary",
    missionId: null,
    sessionId: "s-primary",
    hostId: "local",
    intentSummary: "Edit config in prod alias",
    action: "file_write",
    requestedPath: symlinkWorkspace,
    agentToolsEnabled: true,
  });
  assert.ok(queued.approval);

  const lock = createFoxRule({
    label: "Freeze prod workspace",
    effect: "read_only_lock",
    actions: [],
    scope: { kind: "workspace", hostId: "local", canonicalRoot: symlinkWorkspace },
  });
  assert.equal(lock.scope.canonicalRoot, comparableProjectPath(realWorkspace));

  assert.throws(
    () => decideFoxApproval(queued.approval.id, { decision: "allow_once", agentToolsEnabled: true }),
    (error) => error instanceof FoxStoreError && error.code === "workspace_read_only_locked",
  );

  // Snapshot never auto-enables agentToolsEnabled and leaves nonSandboxNotice = true
  const snapshot = await buildFoxStateSnapshot();
  assert.equal(snapshot.agentToolsEnabled, false);
  assert.equal(snapshot.nonSandboxNotice, true);

  deleteFoxRule(lock.id);
});

test("evidence check-off, completion hard gate, and stopFoxMission epoch/approval revocation behave deterministically", async () => {
  const dir = tempDirs[0];
  const repoDir = join(dir, "mission-repo");
  mkdirSync(repoDir, { recursive: true });

  const mission = createFoxMission({
    title: "Gate Mission",
    objective: "Verify sign-off hard gate",
    sessionId: "fox-mission:gate",
    hostId: "local",
    cwd: repoDir,
  });

  // Cannot complete without evidence
  await assert.rejects(
    () => completeFoxMission(mission.missionId),
    (error) => error instanceof FoxStoreError && error.code === "completion_gate_blocked",
  );

  // Record unbound evidence -> still blocked until human check-off
  const ev = recordFoxEvidence(mission.missionId, {
    criterionId: "c1",
    criterionLabel: "All tests verified",
    kind: "check",
    summary: "Ran unit tests cleanly",
    command: "npm test",
    cwd: repoDir,
    boundGitSha: null,
  });

  const beforeSignOff = await buildMissionWorkbenchSnapshot(mission.missionId);
  assert.equal(beforeSignOff.completionGate.canComplete, false);
  assert.ok(beforeSignOff.completionGate.blockers.some((b) => b.code === "human_signoff_required"));

  // Pending approval also blocks completion
  const pending = evaluateAndCreateFoxApproval({
    entityKind: "mission",
    missionId: mission.missionId,
    sessionId: mission.sessionId,
    hostId: "local",
    intentSummary: "Write file",
    action: "file_write",
    requestedPath: repoDir,
    agentToolsEnabled: true,
  });
  assert.ok(pending.approval);

  const signed = await setFoxEvidenceCheckOff(mission.missionId, ev.id, true);
  assert.equal(signed.humanCheckedOff, true);

  // Still blocked by pending approval
  await assert.rejects(
    () => completeFoxMission(mission.missionId),
    (error) => error instanceof FoxStoreError && error.code === "completion_gate_blocked",
  );

  // Stop mission expires pending approval and bumps epoch
  const stopped = await stopFoxMission(mission.missionId);
  assert.equal(stopped.mission.status, "paused");
  assert.equal(stopped.mission.epoch, 2);
  assert.equal(stopped.sideEffectsNotice, true);

  const expiredApproval = loadFoxPersistedState().approvals.find((a) => a.id === pending.approval.id);
  assert.equal(expiredApproval?.status, "expired");

  // Resume + complete succeeds now that pending approval is expired and evidence is signed off
  updateFoxMission(mission.missionId, { status: "active" });
  const completed = await completeFoxMission(mission.missionId);
  assert.equal(completed.status, "completed");
});

test("Quiet Hours, Tier 1 Routines & v2.5 Roster persist without pausing or blocking active Missions", async () => {
  const dir = tempDirs[0];
  const active = createFoxMission({
    title: "Authorized Active Mission",
    objective: "Must keep running during Quiet Hours",
    sessionId: "fox-mission:active",
    hostId: "local",
    cwd: dir,
  });
  assert.equal(active.status, "active");
  const initialEpoch = active.epoch;

  // Enable Quiet Hours & lower daily cap
  const withQuiet = updateFoxAttentionSettings({
    dailyProactiveCap: 2,
    transientRetryCap: 4,
    quietHours: { enabled: true, start: "00:00", end: "23:59" },
  });
  assert.equal(withQuiet.attention.quietHours.enabled, true);
  assert.equal(withQuiet.attention.quietHoursNeverBlockMissions, true);
  assert.equal(withQuiet.activeAuthorizedMissionsCount, 1);

  // Disable all built-in routines
  for (const routine of listFoxRoutines()) {
    updateFoxRoutine(routine.id, { enabled: false });
  }

  // Active authorized Mission must remain completely untouched
  const afterRoutinesOff = loadFoxPersistedState().missions.find((m) => m.missionId === active.missionId);
  assert.equal(afterRoutinesOff?.status, "active");
  assert.equal(afterRoutinesOff?.epoch, initialEpoch);

  // Built-in routines cannot be deleted
  assert.throws(
    () => deleteFoxRoutine("routine-morning-digest"),
    (error) => error instanceof FoxStoreError && error.code === "builtin_routine_protected",
  );

  // Create custom Tier 1 routine, run read-only scan, update Roster, and verify persistence
  const custom = createFoxRoutine({
    name: "Nightly CI audit",
    instruction: "Check failing tests across workspaces read-only.",
    trigger: { kind: "schedule", timeOfDay: "09:30", weekdaysOnly: true },
  });
  assert.equal(custom.tier, "tier1_readonly");

  const runOutcome = await executeFoxRoutine(custom.id, {
    manual: true,
    collectBriefing: async () => ({
      generatedAt: Date.now(),
      partial: false,
      offlineHosts: [],
      hosts: [{ hostId: "local", label: "Local", status: "online", online: true, sessionCount: 1 }],
      counts: { totalSessions: 1, running: 1, awaitingInput: 0, deliverables: 1, errors: 0, suppressedTransientErrors: 0 },
      items: [],
    }),
  });
  assert.equal(runOutcome.result.status, "ok");
  assert.equal(runOutcome.result.tierEnforced, "tier1_readonly");
  assert.equal(runOutcome.result.authorizedMissionsUntouched, true);
  assert.equal(runOutcome.routine.lastRunStatus, "ok");

  const rosterSnap = updateFoxRosterConfig({
    multiPersonaEnabled: true,
    toggleProfile: { id: "fox-reviewer", enabled: true },
  });
  assert.equal(rosterSnap.roster.multiPersonaEnabled, true);
  assert.equal(rosterSnap.roster.profiles.find((p) => p.id === "fox-reviewer")?.enabled, true);

  // Reload from disk cleanly
  const reloaded = getFoxSettingsSnapshot();
  assert.equal(reloaded.attention.quietHours.enabled, true);
  assert.equal(reloaded.roster.multiPersonaEnabled, true);
  assert.ok(reloaded.routines.some((r) => r.id === custom.id && r.lastRunStatus === "ok"));

  assert.equal(deleteFoxRoutine(custom.id), true);
  updateFoxMission(active.missionId, { status: "archived" });
  assert.deepEqual(deleteFoxMission(active.missionId), { deleted: true });
});
