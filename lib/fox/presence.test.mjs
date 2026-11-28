import assert from "node:assert/strict";
import test from "node:test";
import {
  deriveFoxDotVisualState,
  derivePrimaryFoxSummary,
  isSafeAccentToken,
  pickHighestPriorityFoxTarget,
} from "./presence.ts";

function makeLive(overrides = {}) {
  return {
    sessions: [],
    runningSessionIds: new Set(),
    awaitingInputIds: new Set(),
    unreadSessionIds: new Set(),
    exitedSessions: [],
    loaded: true,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeBriefing(overrides = {}) {
  return {
    generatedAt: 2000,
    partial: false,
    offlineHosts: [],
    hosts: [{ hostId: "local", label: "This machine", status: "online", online: true, sessionCount: 2 }],
    counts: {
      totalSessions: 2,
      running: 0,
      awaitingInput: 0,
      deliverables: 0,
      errors: 0,
      suppressedTransientErrors: 0,
    },
    items: [],
    ...overrides,
  };
}

test("deriveFoxDotVisualState enforces strict 5-state priority", () => {
  assert.equal(deriveFoxDotVisualState({}), "idle");
  assert.equal(deriveFoxDotVisualState({ deliverableCount: 2 }), "done");
  assert.equal(deriveFoxDotVisualState({ readingCount: 1, deliverableCount: 2 }), "reading");
  assert.equal(deriveFoxDotVisualState({ runningCount: 1, readingCount: 1, deliverableCount: 2 }), "working");
  assert.equal(deriveFoxDotVisualState({ pendingAsks: 1, runningCount: 3 }), "attention");
  assert.equal(deriveFoxDotVisualState({ pendingApprovals: 1, runningCount: 3 }), "attention");
  assert.equal(deriveFoxDotVisualState({ errorCount: 1, runningCount: 3 }), "attention");
});

test("derivePrimaryFoxSummary captures attention, error flag, working, reading, done, partial, and idle", () => {
  const idle = derivePrimaryFoxSummary({
    live: makeLive(),
    briefing: makeBriefing(),
    onlineHostCount: 1,
    offlineHostCount: 0,
    now: 5000,
  });
  assert.equal(idle.summary.visualState, "idle");
  assert.equal(idle.statusKind, "idle");
  assert.equal(idle.hasError, false);
  assert.equal(idle.summary.entityId, "primary");

  const partial = derivePrimaryFoxSummary({
    live: makeLive(),
    briefing: makeBriefing({
      partial: true,
      offlineHosts: [{ hostId: "node-2", label: "node-2", status: "offline" }],
    }),
    onlineHostCount: 1,
    offlineHostCount: 1,
  });
  assert.equal(partial.summary.visualState, "idle");
  assert.equal(partial.statusKind, "partial");
  assert.equal(partial.offlineHostCount, 1);

  const done = derivePrimaryFoxSummary({
    live: makeLive({ unreadSessionIds: new Set(["s1"]) }),
    briefing: makeBriefing(),
    onlineHostCount: 1,
    offlineHostCount: 0,
  });
  assert.equal(done.summary.visualState, "done");
  assert.equal(done.statusKind, "done");
  assert.equal(done.deliverableCount, 1);

  const reading = derivePrimaryFoxSummary({
    live: makeLive(),
    briefing: makeBriefing(),
    onlineHostCount: 1,
    offlineHostCount: 0,
    reading: true,
  });
  assert.equal(reading.summary.visualState, "reading");
  assert.equal(reading.statusKind, "reading");

  const working = derivePrimaryFoxSummary({
    live: makeLive({ runningSessionIds: new Set(["s1", "s2"]) }),
    briefing: makeBriefing(),
    onlineHostCount: 1,
    offlineHostCount: 0,
    reading: true,
  });
  assert.equal(working.summary.visualState, "working");
  assert.equal(working.statusKind, "working");
  assert.equal(working.runningCount, 2);

  const errored = derivePrimaryFoxSummary({
    live: makeLive({
      exitedSessions: [{ id: "s-err", cwd: "/repo", hostId: "node-2", at: 4000, code: 1, signal: null, detail: "failed" }],
    }),
    briefing: makeBriefing(),
    onlineHostCount: 1,
    offlineHostCount: 0,
  });
  assert.equal(errored.summary.visualState, "attention");
  assert.equal(errored.statusKind, "error");
  assert.equal(errored.hasError, true);
  assert.equal(errored.attentionCount, 1);

  const approving = derivePrimaryFoxSummary({
    live: makeLive(),
    briefing: makeBriefing(),
    onlineHostCount: 1,
    offlineHostCount: 0,
    pendingApprovals: 2,
  });
  assert.equal(approving.summary.visualState, "attention");
  assert.equal(approving.statusKind, "attention");
  assert.equal(approving.summary.pendingApprovals, 2);
  assert.equal(approving.attentionCount, 2);
});

test("pickHighestPriorityFoxTarget prioritizes attention > error > awaitingInput > crashed > deliverable", () => {
  const briefing = makeBriefing({
    items: [
      { id: "d1", kind: "deliverable", sessionId: "s-done", hostId: "local", hostLabel: "local", sessionName: "Done", cwd: "/a", summary: "Done", at: 100 },
      { id: "e1", kind: "error", sessionId: "s-err", hostId: "h1", hostLabel: "node-1", sessionName: "Err", cwd: "/b", summary: "Err", at: 200 },
      { id: "a1", kind: "attention", sessionId: "s-ask", hostId: "h2", hostLabel: "node-2", sessionName: "Ask", cwd: "/c", summary: "Ask", at: 300 },
    ],
  });
  assert.deepEqual(pickHighestPriorityFoxTarget(makeLive(), briefing), { sessionId: "s-ask", hostId: "h2" });

  assert.deepEqual(
    pickHighestPriorityFoxTarget(
      makeLive({
        sessions: [{ id: "s-live-ask", hostId: "node-3", path: "/x", cwd: "/x", created: "", modified: "", messageCount: 1, firstMessage: "hi" }],
        awaitingInputIds: new Set(["s-live-ask"]),
      }),
      null,
    ),
    { sessionId: "s-live-ask", hostId: "node-3" },
  );

  assert.equal(pickHighestPriorityFoxTarget(makeLive(), null), null);
});

test("isSafeAccentToken only accepts valid CSS custom property names", () => {
  assert.equal(isSafeAccentToken("--accent"), true);
  assert.equal(isSafeAccentToken("--status-warning"), true);
  assert.equal(isSafeAccentToken(undefined), false);
  assert.equal(isSafeAccentToken("#ff0000"), false);
  assert.equal(isSafeAccentToken("var(--accent)"), false);
  assert.equal(isSafeAccentToken("--bad;color:red"), false);
});
