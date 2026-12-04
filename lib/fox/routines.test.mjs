import assert from "node:assert/strict";
import test from "node:test";

const {
  defaultFoxAttentionSettings,
  defaultFoxRoutines,
  evaluateAttentionDecision,
  executeReadOnlyRoutineScan,
  isWithinQuietHours,
} = await import("./routines.ts");

function makeBriefing(overrides = {}) {
  return {
    generatedAt: 1000,
    partial: false,
    offlineHosts: [],
    hosts: [{ hostId: "local", label: "Local", status: "online", online: true, sessionCount: 2 }],
    counts: {
      totalSessions: 2,
      running: 1,
      awaitingInput: 1,
      deliverables: 1,
      errors: 0,
      suppressedTransientErrors: 0,
    },
    items: [],
    ...overrides,
  };
}

test("isWithinQuietHours handles overnight and same-day windows accurately", () => {
  const overnight = { enabled: true, start: "22:00", end: "08:00" };
  assert.equal(isWithinQuietHours(overnight, new Date(2026, 10, 28, 23, 30)), true);
  assert.equal(isWithinQuietHours(overnight, new Date(2026, 10, 29, 7, 15)), true);
  assert.equal(isWithinQuietHours(overnight, new Date(2026, 10, 29, 12, 0)), false);

  const midday = { enabled: true, start: "13:00", end: "14:30" };
  assert.equal(isWithinQuietHours(midday, new Date(2026, 10, 29, 13, 45)), true);
  assert.equal(isWithinQuietHours(midday, new Date(2026, 10, 29, 15, 0)), false);
  assert.equal(isWithinQuietHours({ ...overnight, enabled: false }, new Date(2026, 10, 28, 23, 30)), false);
});

test("evaluateAttentionDecision never blocks authorized Missions during Quiet Hours or exhausted daily cap", () => {
  const attention = {
    ...defaultFoxAttentionSettings(),
    dailyProactiveCap: 2,
    quietHours: { enabled: true, start: "22:00", end: "08:00" },
  };
  const quietNight = new Date(2026, 10, 28, 23, 15);
  const daytime = new Date(2026, 10, 29, 11, 0);

  assert.deepEqual(
    evaluateAttentionDecision({ attention, sentToday: 5, source: "authorized_mission", now: quietNight }),
    { allowDelivery: true, reason: "mission_exempt" },
  );
  assert.deepEqual(
    evaluateAttentionDecision({ attention, sentToday: 0, source: "routine", now: quietNight }),
    { allowDelivery: false, reason: "quiet_hours" },
  );
  assert.deepEqual(
    evaluateAttentionDecision({ attention, sentToday: 2, source: "routine", now: daytime }),
    { allowDelivery: false, reason: "daily_cap" },
  );
  assert.deepEqual(
    evaluateAttentionDecision({ attention, sentToday: 1, source: "routine", now: daytime }),
    { allowDelivery: true, reason: "ok" },
  );
});

test("executeReadOnlyRoutineScan enforces Tier 1 read-only, suppresses quiet/budget, and retries transient failures without quota burn", async () => {
  const [morning] = defaultFoxRoutines(1000);
  const baseAttention = {
    ...defaultFoxAttentionSettings(),
    dailyProactiveCap: 3,
    transientRetryCap: 2,
    quietHours: { enabled: true, start: "22:00", end: "08:00" },
  };

  // Automatic run during quiet hours -> suppressed_quiet without consuming quota
  const quietRun = await executeReadOnlyRoutineScan({
    routine: morning,
    attention: baseAttention,
    sentToday: 0,
    manual: false,
    now: new Date(2026, 10, 28, 23, 0),
    collectBriefing: async () => {
      throw new Error("should not call briefing during quiet hours");
    },
  });
  assert.equal(quietRun.consumedQuota, false);
  assert.equal(quietRun.suppressedReason, "quiet_hours");
  assert.equal(quietRun.result.status, "suppressed_quiet");
  assert.equal(quietRun.result.tierEnforced, "tier1_readonly");
  assert.equal(quietRun.result.authorizedMissionsUntouched, true);

  // Manual run during quiet hours -> executes Tier 1 read-only scan without consuming scheduled quota
  let calls = 0;
  const retriedManual = await executeReadOnlyRoutineScan({
    routine: morning,
    attention: baseAttention,
    sentToday: 1,
    manual: true,
    now: new Date(2026, 10, 28, 23, 0),
    collectBriefing: async () => {
      calls += 1;
      if (calls === 1) throw new Error("transient glitch");
      return makeBriefing();
    },
  });
  assert.equal(calls, 2);
  assert.equal(retriedManual.consumedQuota, false);
  assert.equal(retriedManual.transientRetriesUsed, 1);
  assert.equal(retriedManual.result.status, "ok");
  assert.equal(retriedManual.result.tierEnforced, "tier1_readonly");
  assert.equal(retriedManual.result.findingsCount, 2);

  // Exhausted retries -> error without burning proactive quota
  const failedAuto = await executeReadOnlyRoutineScan({
    routine: morning,
    attention: { ...baseAttention, quietHours: { enabled: false, start: "22:00", end: "08:00" } },
    sentToday: 1,
    manual: false,
    now: new Date(2026, 10, 29, 10, 0),
    collectBriefing: async () => {
      throw new Error("host unreachable");
    },
  });
  assert.equal(failedAuto.consumedQuota, false);
  assert.equal(failedAuto.transientRetriesUsed, 2);
  assert.equal(failedAuto.result.status, "error");
  assert.match(failedAuto.result.summary, /host unreachable/);

  // Memory distillation watch template runs purely via read-only collectMemoryHealth
  const distillWatch = defaultFoxRoutines(1000).find((r) => r.template === "memory_distill_watch");
  assert.ok(distillWatch);
  assert.equal(distillWatch.enabled, false);
  const watchRun = await executeReadOnlyRoutineScan({
    routine: distillWatch,
    attention: baseAttention,
    sentToday: 0,
    manual: true,
    collectBriefing: async () => {
      throw new Error("should not call collectBriefing for memory_distill_watch");
    },
    collectMemoryHealth: () => ({
      lastDistilledAt: null,
      lastBatchId: null,
      totalBanks: 5,
      activeWorkingCount: 40,
      activeEpisodicCount: 12,
      newHighSignalSinceLastDistill: 9,
      duplicateClusterCount: 3,
      noiseTranscriptCount: 4,
      fragmentBankEntryCount: 6,
      staleZeroRecallCount: 2,
      supersededCount: 1,
    }),
  });
  assert.equal(watchRun.result.status, "ok");
  assert.equal(watchRun.result.tierEnforced, "tier1_readonly");
  assert.equal(watchRun.result.findingsCount, 16);
  assert.match(watchRun.result.summary, /9 new high-signal/);
});
