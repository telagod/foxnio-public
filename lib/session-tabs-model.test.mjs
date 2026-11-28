import assert from "node:assert/strict";
import "../tests/setup-dom.mjs";
import test, { afterEach } from "node:test";

const {
  computeDisambiguatedTabs,
  computeVisibleSessionTabs,
  filterOverviewTabs,
  isImeComposingEvent,
  loadSessionTabsEnabled,
  moveSessionTabByDelta,
  reorderSessionTabs,
  saveSessionTabsEnabled,
  sessionTabKey,
} = await import("./session-tabs-model.ts");

afterEach(() => {
  localStorage.clear();
});

test("reorders and persists enabled preference immutably", () => {
  const initial = [{ id: "a" }, { id: "b" }, { id: "c", hostId: "h2" }];
  const reordered = reorderSessionTabs(initial, 0, 2);
  assert.deepEqual(reordered.map(sessionTabKey), ["local:b", "h2:c", "local:a"]);
  assert.deepEqual(initial.map(sessionTabKey), ["local:a", "local:b", "h2:c"]);

  const movedLeft = moveSessionTabByDelta(reordered, "h2:c", -1);
  assert.deepEqual(movedLeft.map(sessionTabKey), ["h2:c", "local:b", "local:a"]);

  assert.equal(loadSessionTabsEnabled(), true);
  saveSessionTabsEnabled(false);
  assert.equal(loadSessionTabsEnabled(), false);
  saveSessionTabsEnabled(true);
  assert.equal(loadSessionTabsEnabled(), true);
});

test("computeVisibleSessionTabs preserves canonical order across shrink/expand and pins active tab", () => {
  const ordered = [
    { key: "local:s1", label: "One" },
    { key: "local:s2", label: "Two" },
    { key: "local:s3", label: "Three" },
    { key: "local:s4", label: "Four" },
  ];

  // Unmeasured layout falls back to showing all tabs
  assert.equal(computeVisibleSessionTabs(ordered, "local:s4", 0).visibleTabs.length, 4);

  // Narrow viewport overflows s3 (and replaces tail slot with active s4 without mutating ordered)
  const narrow = computeVisibleSessionTabs(ordered, "local:s4", 420);
  assert.equal(narrow.showOverview, true);
  assert.deepEqual(narrow.visibleTabs.map((t) => t.key), ["local:s1", "local:s4"]);
  assert.deepEqual(narrow.overflowTabs.map((t) => t.key), ["local:s2", "local:s3"]);

  // Canonical order untouched when widening back out
  const wide = computeVisibleSessionTabs(ordered, "local:s4", 900);
  assert.equal(wide.showOverview, false);
  assert.deepEqual(wide.visibleTabs.map((t) => t.key), ["local:s1", "local:s2", "local:s3", "local:s4"]);
});

test("disambiguates duplicate titles, searches across fields, and guards CJK IME events", () => {
  const disambiguated = computeDisambiguatedTabs([
    {
      tab: { id: "s1" },
      key: "local:s1",
      session: null,
      title: "Fix build",
      projectName: "api",
      cwd: "/repos/api",
      hostId: "local",
      selected: false,
      running: false,
      awaitingInput: false,
      unread: false,
    },
    {
      tab: { id: "s2" },
      key: "local:s2",
      session: null,
      title: "Fix build",
      projectName: "web",
      cwd: "/repos/web",
      hostId: "remote-1",
      selected: true,
      running: true,
      awaitingInput: false,
      unread: false,
    },
    {
      tab: { id: "s3" },
      key: "local:s3",
      session: null,
      title: "Unique thread",
      projectName: "docs",
      cwd: "/repos/docs",
      hostId: "local",
      selected: false,
      running: false,
      awaitingInput: false,
      unread: false,
    },
  ]);

  assert.deepEqual(disambiguated.map((t) => t.needsProjectBadge), [true, true, false]);
  assert.deepEqual(filterOverviewTabs(disambiguated, "/repos/web").map((t) => t.key), ["local:s2"]);
  assert.deepEqual(filterOverviewTabs(disambiguated, "docs").map((t) => t.key), ["local:s3"]);

  assert.equal(isImeComposingEvent({ keyCode: 229 }, false, 0, 1000), true);
  assert.equal(isImeComposingEvent({ nativeEvent: { isComposing: true } }, false, 0, 1000), true);
  assert.equal(isImeComposingEvent({}, true, 0, 1000), true);
  assert.equal(isImeComposingEvent({}, false, 980, 1000), true);
  assert.equal(isImeComposingEvent({}, false, 900, 1000), false);
});
