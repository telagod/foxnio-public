import assert from "node:assert/strict";
import test from "node:test";
import { aggregateFoxBriefing } from "./briefing.ts";

function makeSession(overrides) {
  const { id, ...rest } = overrides;
  return {
    id,
    path: `/sessions/${id}.jsonl`,
    cwd: "/repo/app",
    created: "2026-11-28T00:00:00.000Z",
    modified: "2026-11-28T01:00:00.000Z",
    messageCount: 2,
    firstMessage: `Task ${id}`,
    hostId: "local",
    ...rest,
  };
}

test("aggregateFoxBriefing surfaces offline hosts honestly as partial", () => {
  const snapshot = aggregateFoxBriefing({
    now: 100_000,
    hosts: [
      { id: "local", label: "", status: "online" },
      { id: "node-2", label: "Build Box", status: "offline" },
      { id: "node-3", label: "Mac Mini", status: "omp-missing" },
    ],
    sessions: [
      makeSession({ id: "s1", hostId: "local" }),
      makeSession({ id: "s2", hostId: "node-2" }),
    ],
    runningSessions: [],
    exitedSessions: [],
    notifications: [],
  });

  assert.equal(snapshot.partial, true);
  assert.deepEqual(snapshot.offlineHosts, [{ hostId: "node-2", label: "Build Box", status: "offline" }]);
  assert.equal(snapshot.hosts.length, 3);
  assert.equal(snapshot.hosts[0]?.label, "This machine");
  assert.equal(snapshot.hosts[0]?.online, true);
  assert.equal(snapshot.hosts[2]?.online, true); // omp-missing keeps link up
  assert.equal(snapshot.counts.totalSessions, 2);
});

test("aggregateFoxBriefing suppresses self-healed transient errors and preserves real crashes", () => {
  const now = Date.parse("2026-11-28T10:00:00.000Z");
  const errRunningAt = now - 30_000;
  const errCompletedAt = now - 60_000;
  const errLaterTurnAt = now - 90_000;

  const sessions = [
    makeSession({ id: "s-run", name: "Running Retry", hostId: "local" }),
    makeSession({ id: "s-done", name: "Recovered Completion", hostId: "node-1" }),
    makeSession({
      id: "s-active",
      name: "Active Later",
      hostId: "local",
      lastMessageAt: new Date(errLaterTurnAt + 10_000).toISOString(),
    }),
    makeSession({ id: "s-crash", name: "Crashed Worker", hostId: "node-2" }),
  ];

  const notifications = [
    {
      id: "s-run:error",
      at: errRunningAt,
      read: false,
      event: { type: "error", sessionId: "s-run", sessionName: "Running Retry", detail: "rate limit retry" },
    },
    {
      id: "s-done:error",
      at: errCompletedAt,
      read: false,
      event: { type: "error", sessionId: "s-done", sessionName: "Recovered Completion", detail: "transient 502" },
    },
    {
      id: "s-done:completed",
      at: errCompletedAt + 5_000,
      read: false,
      event: { type: "completed", sessionId: "s-done", sessionName: "Recovered Completion", detail: "All tests green" },
    },
    {
      id: "s-active:error",
      at: errLaterTurnAt,
      read: false,
      event: { type: "error", sessionId: "s-active", sessionName: "Active Later", detail: "stale error" },
    },
  ];

  const exitedSessions = [
    { id: "s-crash", cwd: "/repo/worker", hostId: "node-2", at: now - 5_000, code: 1, signal: null, detail: "segfault" },
  ];

  const snapshot = aggregateFoxBriefing({
    now,
    hosts: [
      { id: "local", label: "", status: "online" },
      { id: "node-1", label: "GPU Host", status: "online" },
      { id: "node-2", label: "Worker Host", status: "online" },
    ],
    sessions,
    runningSessions: [{ id: "s-run", cwd: "/repo/app", hostId: "local" }],
    exitedSessions,
    notifications,
  });

  assert.equal(snapshot.counts.suppressedTransientErrors, 3);
  assert.equal(snapshot.counts.errors, 1);
  assert.equal(snapshot.counts.deliverables, 1);
  assert.equal(snapshot.items.length, 2);
  assert.equal(snapshot.items[0]?.kind, "error");
  assert.equal(snapshot.items[0]?.sessionId, "s-crash");
  assert.equal(snapshot.items[0]?.hostLabel, "Worker Host");
  assert.equal(snapshot.items[1]?.kind, "deliverable");
  assert.equal(snapshot.items[1]?.sessionId, "s-done");
});

test("aggregateFoxBriefing orders exception-first (attention > error > deliverable), filters 24h deliverables, and caps at 12", () => {
  const now = 1_000_000_000;
  const oldDeliverableAt = now - (25 * 60 * 60 * 1000);
  const notifications = [
    {
      id: "old:completed",
      at: oldDeliverableAt,
      read: false,
      event: { type: "completed", sessionId: "s-old", sessionName: "Old", detail: "stale done" },
    },
    {
      id: "ask-1:input",
      at: now - 5_000,
      read: false,
      event: {
        type: "input",
        sessionId: "s-ask",
        sessionName: "OAuth Refactor",
        detail: "Choose strategy",
        requestId: "req-1",
      },
    },
  ];

  const activeSessions = [makeSession({ id: "s-ask", name: "OAuth Refactor" })];
  for (let i = 0; i < 15; i += 1) {
    activeSessions.push(makeSession({ id: `s-d-${i}`, name: `Deliverable ${i}` }));
    notifications.push({
      id: `d-${i}:completed`,
      at: now - 10_000 - i * 1000,
      read: false,
      event: { type: "completed", sessionId: `s-d-${i}`, sessionName: `Deliverable ${i}`, detail: `Done ${i}` },
    });
  }
  notifications.push({
    id: "ghost:completed",
    at: now - 2_000,
    read: false,
    event: { type: "completed", sessionId: "s-deleted-ghost", sessionName: "Deleted Session", detail: "Turn completed" },
  });

  const snapshot = aggregateFoxBriefing({
    now,
    hosts: [{ id: "local", label: "Local", status: "online" }],
    sessions: activeSessions,
    runningSessions: [],
    exitedSessions: [{ id: "s-err", cwd: "/repo", at: now - 20_000, code: 2, signal: null, detail: "build fail" }],
    notifications,
  });

  assert.equal(snapshot.counts.awaitingInput, 1);
  assert.equal(snapshot.counts.errors, 1);
  assert.equal(snapshot.counts.deliverables, 15);
  assert.equal(snapshot.items.length, 12);
  assert.equal(snapshot.items[0]?.kind, "attention");
  assert.equal(snapshot.items[0]?.requestId, "req-1");
  assert.equal(snapshot.items[1]?.kind, "error");
  assert.equal(snapshot.items[2]?.kind, "deliverable");
  assert.ok(!snapshot.items.some((item) => item.sessionId === "s-old"));
  assert.ok(!snapshot.items.some((item) => item.sessionId === "s-deleted-ghost"));
});
