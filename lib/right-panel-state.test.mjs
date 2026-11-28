import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_PERSISTED_PATCH_CHARS,
  MAX_PERSISTED_SESSIONS,
  RIGHT_PANEL_STORAGE_KEY,
  buildResourceTabId,
  closeTabInState,
  defaultSessionRightPanelState,
  deleteSessionRightPanelState,
  emptyRightPanelStore,
  getSessionRightPanelState,
  loadRightPanelStore,
  migrateSessionRightPanelState,
  openResourceInState,
  rightPanelSessionKey,
  saveRightPanelStore,
  updateTabInState,
  upsertSessionRightPanelState,
} from "./right-panel-state.ts";

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    dump: () => map,
  };
}

test("rightPanelSessionKey isolates hosts, sessions, and blank keys", () => {
  assert.equal(rightPanelSessionKey({ hostId: "h1", sessionId: "s1" }), "session:h1:s1");
  assert.equal(rightPanelSessionKey({ hostId: "h2", sessionId: "s1" }), "session:h2:s1");
  assert.equal(rightPanelSessionKey({ hostId: "local", blankKey: "/ws" }), "blank:/ws");
});

test("buildResourceTabId separates equal paths across kinds, hosts, and owners", () => {
  const f1 = buildResourceTabId({
    kind: "file",
    hostId: "h1",
    sourceSessionId: "s1",
    sourceCwd: "/shared",
    normalizedPath: "/shared/a.ts",
  });
  const f2 = buildResourceTabId({
    kind: "file",
    hostId: "h2",
    sourceSessionId: "s2",
    sourceCwd: "/shared",
    normalizedPath: "/shared/a.ts",
  });
  const d1 = buildResourceTabId({
    kind: "diff",
    hostId: "h1",
    sourceSessionId: "s1",
    sourceCwd: "/shared",
    normalizedPath: "/shared/a.ts",
  });
  const sub1 = buildResourceTabId({
    kind: "subagent",
    hostId: "h1",
    sourceSessionId: "s1",
    sourceCwd: "/shared",
    normalizedPath: "agent-1",
    subagentId: "agent-1",
  });
  assert.equal(new Set([f1, f2, d1, sub1]).size, 4);
});

test("openResourceInState deduplicates resources and flags alreadyVisible for reveal flash", () => {
  let state = defaultSessionRightPanelState();
  const first = openResourceInState(
    state,
    { label: "app.ts", filePath: "src/../src/app.ts", hostId: "local", sourceSessionId: "s1", sourceCwd: "/ws" },
    { lineTarget: { startLine: 10 }, nonce: 1 },
  );
  assert.equal(first.alreadyVisible, false);
  assert.equal(first.nextState.open, true);
  assert.equal(first.nextState.rightView, "file");
  assert.equal(first.nextState.tabs.length, 1);
  assert.equal(first.nextState.tabs[0].filePath, "/ws/src/app.ts");
  assert.deepEqual(first.nextState.tabs[0].lineTarget, { startLine: 10, nonce: 1 });

  state = updateTabInState(first.nextState, first.tabId, {
    rendererMode: "preview",
    wrapLines: true,
    scrollTop: 240,
  });

  // Re-opening same resource while visible sets alreadyVisible=true and preserves viewer prefs
  const second = openResourceInState(
    state,
    { label: "app.ts", filePath: "/ws/src/app.ts", hostId: "local", sourceSessionId: "s1", sourceCwd: "/ws" },
    { lineTarget: { startLine: 42, endLine: 45 }, nonce: 2 },
  );
  assert.equal(second.alreadyVisible, true);
  assert.equal(second.nextState.tabs.length, 1);
  assert.equal(second.nextState.tabs[0].rendererMode, "preview");
  assert.equal(second.nextState.tabs[0].wrapLines, true);
  assert.equal(second.nextState.tabs[0].scrollTop, 240);
  assert.deepEqual(second.nextState.tabs[0].lineTarget, { startLine: 42, endLine: 45, nonce: 2 });

  // Closing the only tab returns file view to empty landing page
  const closed = closeTabInState(second.nextState, first.tabId);
  assert.equal(closed.tabs.length, 0);
  assert.equal(closed.activeTabId, null);
  assert.equal(closed.rightView, "empty");
});

test("store enforces LRU eviction, strips large patches & line targets, and migrates/deletes safely", () => {
  let store = emptyRightPanelStore();
  for (let i = 0; i < MAX_PERSISTED_SESSIONS + 5; i += 1) {
    const key = rightPanelSessionKey({ hostId: "local", sessionId: `s-${i}` });
    const opened = openResourceInState(defaultSessionRightPanelState(), {
      label: `file-${i}.ts`,
      filePath: `/ws/file-${i}.ts`,
      hostId: "local",
      sourceSessionId: `s-${i}`,
      sourceCwd: "/ws",
      kind: i === MAX_PERSISTED_SESSIONS + 4 ? "diff" : "file",
      diffPatch: i === MAX_PERSISTED_SESSIONS + 4 ? "x".repeat(MAX_PERSISTED_PATCH_CHARS + 10) : undefined,
    }, { lineTarget: { startLine: 5 }, nonce: i + 1 });
    store = upsertSessionRightPanelState(store, key, opened.nextState);
  }
  assert.equal(store.order.length, MAX_PERSISTED_SESSIONS);
  assert.equal("session:local:s-0" in store.sessions, false);
  assert.equal("session:local:s-4" in store.sessions, false);
  assert.equal("session:local:s-5" in store.sessions, true);

  const storage = memoryStorage();
  saveRightPanelStore(store, storage);
  const reloaded = loadRightPanelStore(storage);
  const newest = getSessionRightPanelState(reloaded, `session:local:s-${MAX_PERSISTED_SESSIONS + 4}`);
  assert.equal(newest.tabs[0].diffPatch, undefined);
  assert.equal(newest.tabs[0].lineTarget, undefined);

  const blankKey = rightPanelSessionKey({ hostId: "local", blankKey: "/ws" });
  const blankOpened = openResourceInState(defaultSessionRightPanelState(), {
    label: "README.md",
    filePath: "/ws/README.md",
    hostId: "local",
    sourceSessionId: null,
    sourceCwd: "/ws",
  });
  let migrated = upsertSessionRightPanelState(reloaded, blankKey, blankOpened.nextState);
  migrated = migrateSessionRightPanelState(migrated, blankKey, "session:local:created-1");
  assert.equal(blankKey in migrated.sessions, false);
  assert.equal(getSessionRightPanelState(migrated, "session:local:created-1").tabs.length, 1);

  const deleted = deleteSessionRightPanelState(migrated, "session:local:created-1");
  assert.equal("session:local:created-1" in deleted.sessions, false);

  const corrupt = memoryStorage({ [RIGHT_PANEL_STORAGE_KEY]: "{not valid json" });
  assert.deepEqual(loadRightPanelStore(corrupt), emptyRightPanelStore());
});
