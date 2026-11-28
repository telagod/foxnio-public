import assert from "node:assert/strict";
import test from "node:test";
import {
  abbreviateHomePath,
  buildProjectHierarchy,
  computeMonotonicWatermark,
  reconcileManualOrder,
  resolveSessionStatus,
} from "./sidebar-model.ts";

test("buildProjectHierarchy nests child workspaces within the same host and promotes on parent removal", () => {
  const projects = [
    { path: "/home/dev/repo", hostId: "local" },
    { path: "/home/dev/repo/packages/web", hostId: "local" },
    { path: "/home/dev/repo/packages/web/apps/demo", hostId: "local" },
    { path: "/home/dev/repo-other", hostId: "local" },
    { path: "/home/dev/repo/packages/remote-sub", hostId: "mac" },
  ];

  const tree = buildProjectHierarchy(projects);
  assert.equal(tree.length, 3);
  assert.equal(tree[0].project.path, "/home/dev/repo");
  assert.equal(tree[0].depth, 0);
  assert.equal(tree[0].children[0].project.path, "/home/dev/repo/packages/web");
  assert.equal(tree[0].children[0].depth, 1);
  assert.equal(tree[0].children[0].children[0].project.path, "/home/dev/repo/packages/web/apps/demo");
  assert.equal(tree[0].children[0].children[0].depth, 2);
  // /home/dev/repo-other must NOT match /home/dev/repo
  assert.equal(tree[1].project.path, "/home/dev/repo-other");
  // remote host stays independent root even with nested path
  assert.equal(tree[2].project.path, "/home/dev/repo/packages/remote-sub");
  assert.equal(tree[2].depth, 0);

  // Removing parent promotes child cleanly
  const withoutMiddle = buildProjectHierarchy(projects.filter((p) => p.path !== "/home/dev/repo/packages/web"));
  assert.equal(withoutMiddle[0].children[0].project.path, "/home/dev/repo/packages/web/apps/demo");
  assert.equal(withoutMiddle[0].children[0].depth, 1);
});

test("computeMonotonicWatermark lifts for active/unread/selected sessions and never shrinks until reset", () => {
  const sessions = Array.from({ length: 70 }, (_, idx) => ({ id: `s-${idx}` }));

  // Idle within default 5
  const base = computeMonotonicWatermark({
    sessions,
    previousWatermark: 0,
    activeIds: new Set(),
    selectedSessionId: "s-1",
  });
  assert.equal(base, 5);

  // Active item at index 11 -> lifts to 12
  const lifted = computeMonotonicWatermark({
    sessions,
    previousWatermark: base,
    activeIds: new Set(["s-11"]),
    selectedSessionId: "s-1",
  });
  assert.equal(lifted, 12);

  // Once s-11 finishes, passing previousWatermark keeps 12 without collapsing rows
  const afterFinish = computeMonotonicWatermark({
    sessions,
    previousWatermark: lifted,
    activeIds: new Set(),
    selectedSessionId: "s-1",
  });
  assert.equal(afterFinish, 12);

  // Selected session beyond scanWindow (index 62) lifts watermark even past 50
  const searchSelected = computeMonotonicWatermark({
    sessions,
    previousWatermark: afterFinish,
    activeIds: new Set(),
    selectedSessionId: "s-62",
  });
  assert.equal(searchSelected, 63);

  // Explicit reset passes previousWatermark: 0
  const reset = computeMonotonicWatermark({
    sessions,
    previousWatermark: 0,
    activeIds: new Set(),
    selectedSessionId: null,
  });
  assert.equal(reset, 5);
});

test("resolveSessionStatus applies strict priority: warning > ongoing > error > done > null", () => {
  assert.equal(resolveSessionStatus({ awaitingInput: true, isRunning: true, exited: true, isUnread: true }), "warning");
  assert.equal(resolveSessionStatus({ isRunning: true, exited: true, isUnread: true }), "ongoing");
  assert.equal(resolveSessionStatus({ exited: true, isUnread: true }), "error");
  assert.equal(resolveSessionStatus({ isUnread: true }), "done");
  assert.equal(resolveSessionStatus({}), null);
});

test("abbreviateHomePath shortens home prefixes safely", () => {
  assert.equal(abbreviateHomePath("/home/telagod/project/foxnio", "/home/telagod"), "~/project/foxnio");
  assert.equal(abbreviateHomePath("/home/telagod", "/home/telagod"), "~");
  assert.equal(abbreviateHomePath("/home/telagod2/project", "/home/telagod"), "/home/telagod2/project");
});

test("reconcileManualOrder keeps saved order for surviving ids and appends new sessions", () => {
  assert.deepEqual(
    reconcileManualOrder(["a", "b", "c", "d"], ["c", "gone", "a", "c"]),
    ["c", "a", "b", "d"],
  );
});
