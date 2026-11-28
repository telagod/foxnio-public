import assert from "node:assert/strict";
import test from "node:test";
import { clearDraft, getDraft, setDraft } from "./draft-store";
import {
  blankSessionTargetKey,
  clearBlankSession,
  disambiguateWorkspaceLabels,
  resolveNewSessionTarget,
  reuseOrCreateBlankSession,
  transferBlankSessionDraft,
} from "./new-session-flow";

test("resolveNewSessionTarget enforces explicit > selectedSession > active > blank priority", () => {
  const localProject = { path: "/work/alpha", hostId: "local" };
  const remoteProject = { path: "/srv/beta", hostId: "h1" };
  const poolProject = { path: "", poolId: "cluster", projectId: "p1", name: "Pool App" };
  const session = {
    id: "s1",
    path: "/tmp/s1.jsonl",
    cwd: "/srv/beta",
    projectRoot: "/srv/beta",
    hostId: "h1",
    created: "2026-01-01T00:00:00Z",
    modified: "2026-01-01T00:00:00Z",
    messageCount: 1,
    firstMessage: "hi",
  };

  const explicitWin = resolveNewSessionTarget({
    explicit: { cwd: "/work/alpha", hostId: "local", project: localProject },
    selectedSession: session,
    activePoolProject: poolProject,
    activeCwd: "/ignored",
    projects: [localProject, remoteProject, poolProject],
  });
  assert.equal(explicitWin.cwd, "/work/alpha");
  assert.equal(explicitWin.project, localProject);

  const sessionWin = resolveNewSessionTarget({
    selectedSession: session,
    activeCwd: "/work/alpha",
    activeHostId: "local",
    projects: [localProject, remoteProject],
  });
  assert.equal(sessionWin.cwd, "/srv/beta");
  assert.equal(sessionWin.hostId, "h1");
  assert.equal(sessionWin.project, remoteProject);

  const poolWin = resolveNewSessionTarget({
    activePoolProject: poolProject,
    activeCwd: "/work/alpha",
    projects: [localProject, poolProject],
  });
  assert.equal(poolWin.cwd, null);
  assert.equal(poolWin.project, poolProject);

  const empty = resolveNewSessionTarget({});
  assert.deepEqual(empty, { cwd: null, hostId: undefined, project: null });
});

test("reuseOrCreateBlankSession keeps one blank session per target and respects incompatible initialization", () => {
  const registry = new Map();
  let seq = 0;
  const createId = () => `id-${++seq}`;
  const key = blankSessionTargetKey({ cwd: "/work/alpha", hostId: "local" });
  assert.equal(key, "new:/work/alpha");

  const first = reuseOrCreateBlankSession(registry, key, { createId });
  const second = reuseOrCreateBlankSession(registry, key, { createId });
  assert.equal(first, second);
  assert.equal(first.creationId, "id-1");

  const withInit = reuseOrCreateBlankSession(registry, key, { initialization: "{\"preset\":\"ro\"}", createId });
  assert.equal(withInit.creationId, "id-2");
  assert.notEqual(withInit.creationId, first.creationId);

  const sameInit = reuseOrCreateBlankSession(registry, key, { initialization: "{\"preset\":\"ro\"}", createId });
  assert.equal(sameInit, withInit);

  clearBlankSession(registry, key);
  const freshAfterClear = reuseOrCreateBlankSession(registry, key, { createId });
  assert.equal(freshAfterClear.creationId, "id-3");
});

test("transferBlankSessionDraft preserves text/attachments across same-host switch and filters foreign uploads cross-host", () => {
  const keyA = blankSessionTargetKey({ cwd: "/work/a", hostId: "local" });
  const keyB = blankSessionTargetKey({ cwd: "/work/b", hostId: "local" });
  const keyRemote = blankSessionTargetKey({ cwd: "/srv/r", hostId: "node-2" });

  clearDraft(keyA);
  clearDraft(keyB);
  clearDraft(keyRemote);

  setDraft(keyA, {
    value: "!keep prompt mode",
    images: [{ data: "AA==", mimeType: "image/png" }],
    files: [{ name: "notes.md", mimeType: "text/markdown", content: "hello", size: 5 }],
    promptOnly: true,
    uploads: [
      { id: "u1", name: "local.zip", size: 10, hostId: "local" },
      { id: "u2", name: "remote.zip", size: 12, hostId: "node-2" },
    ],
  });

  const sameHost = transferBlankSessionDraft(keyA, keyB, { sameHost: true, targetHostId: "local" });
  assert.deepEqual(sameHost, { moved: true, droppedUploads: 0 });
  assert.equal(getDraft(keyA), null);
  const movedB = getDraft(keyB);
  assert.equal(movedB?.value, "!keep prompt mode");
  assert.equal(movedB?.promptOnly, true);
  assert.equal(movedB?.uploads?.length, 2);

  setDraft(keyRemote, {
    value: "Existing target note",
    images: [],
    files: [],
  });
  const crossHost = transferBlankSessionDraft(keyB, keyRemote, { sameHost: false, targetHostId: "node-2" });
  assert.deepEqual(crossHost, { moved: true, droppedUploads: 1 });
  assert.equal(getDraft(keyB), null);
  const mergedRemote = getDraft(keyRemote);
  assert.equal(mergedRemote?.value, "Existing target note\n\n!keep prompt mode");
  assert.equal(mergedRemote?.images.length, 1);
  assert.equal(mergedRemote?.files.length, 1);
  assert.deepEqual(mergedRemote?.uploads?.map((u) => u.id), ["u2"]);

  clearDraft(keyRemote);
});

test("disambiguateWorkspaceLabels keeps unique names intact and short-suffixes collisions on POSIX and Windows", () => {
  const unique = { id: 1, name: "docs", path: "/home/u/docs" };
  const posixA = { id: 2, name: "app", path: "/home/u/team-a/app" };
  const posixB = { id: 3, name: "app", path: "/home/u/team-b/app" };
  const winA = { id: 4, name: "api", path: "C:\\work\\v1\\api" };
  const winB = { id: 5, name: "api", path: "D:\\work\\v1\\api" };

  const labels = disambiguateWorkspaceLabels(
    [unique, posixA, posixB, winA, winB],
    (item) => item.name,
    (item) => item.path,
  );
  assert.equal(labels.get(unique), "docs");
  assert.equal(labels.get(posixA), "team-a/app");
  assert.equal(labels.get(posixB), "team-b/app");
  assert.equal(labels.get(winA), "C:/work/v1/api");
  assert.equal(labels.get(winB), "D:/work/v1/api");
});
