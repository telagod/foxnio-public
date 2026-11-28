import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

const {
  acquireLiveSessionsOwner,
  getLiveSessionsSnapshot,
  hasLiveSessionsOwner,
  publishLiveSessionsSnapshot,
  resetLiveSessionsStore,
  selectLiveSessionAttention,
  subscribeLiveSessions,
} = await import("./live-sessions-store.ts");

afterEach(() => {
  resetLiveSessionsStore();
});

test("tracks owner ref-counting and notifies subscribers on snapshot changes", () => {
  assert.equal(hasLiveSessionsOwner(), false);
  const releaseOne = acquireLiveSessionsOwner();
  const releaseTwo = acquireLiveSessionsOwner();
  assert.equal(hasLiveSessionsOwner(), true);

  let notifications = 0;
  const unsubscribe = subscribeLiveSessions(() => {
    notifications += 1;
  });

  const sessions = [
    { id: "s1", path: "/a", cwd: "/a", created: "2026-01-01", modified: "2026-01-01", messageCount: 1, firstMessage: "hi" },
  ];
  const runningSessionIds = new Set(["s1", "s2"]);
  const awaitingInputIds = new Set(["s2"]);
  const unreadSessionIds = new Set(["s3", "s1"]);

  publishLiveSessionsSnapshot({
    sessions,
    runningSessionIds,
    awaitingInputIds,
    unreadSessionIds,
    loaded: true,
  });

  assert.equal(notifications, 1);
  assert.equal(getLiveSessionsSnapshot().loaded, true);
  assert.deepEqual(getLiveSessionsSnapshot().exitedSessions, []);

  // Publishing identical object references avoids redundant listener notifications
  publishLiveSessionsSnapshot({
    sessions,
    runningSessionIds,
    awaitingInputIds,
    unreadSessionIds,
    loaded: true,
  });
  assert.equal(notifications, 1);

  const exitedSessions = [{ id: "s-crash", cwd: "/a", at: 123, code: 1, signal: null, detail: "boom" }];
  publishLiveSessionsSnapshot({
    sessions,
    runningSessionIds,
    awaitingInputIds,
    unreadSessionIds,
    exitedSessions,
    loaded: true,
  });
  assert.equal(notifications, 2);
  assert.equal(getLiveSessionsSnapshot().exitedSessions, exitedSessions);

  const attention = selectLiveSessionAttention(getLiveSessionsSnapshot());
  assert.equal(attention.runningCount, 2);
  assert.equal(attention.awaitingCount, 1);
  assert.equal(attention.unreadCount, 2);
  assert.deepEqual(attention.attentionIds, ["s2", "s1", "s3"]);

  unsubscribe();
  releaseOne();
  releaseOne(); // idempotent double release
  assert.equal(hasLiveSessionsOwner(), true);
  releaseTwo();
  assert.equal(hasLiveSessionsOwner(), false);
});
