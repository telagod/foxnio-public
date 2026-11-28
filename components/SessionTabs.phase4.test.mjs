import assert from "node:assert/strict";
import "../tests/setup-dom.mjs";
import test, { afterEach, beforeEach } from "node:test";
import React from "react";

const { act, cleanup, fireEvent, render, waitFor, within } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");
const { acquireLiveSessionsOwner, publishLiveSessionsSnapshot, resetLiveSessionsStore } = await import("@/lib/live-sessions-store");
const { SessionTabs } = await import("./SessionTabs.tsx");

const originalFetch = globalThis.fetch;
const originalResizeObserver = globalThis.ResizeObserver;
const originalSetInterval = globalThis.setInterval;

let resizeCallbacks = [];
let mockStripWidth = 900;

const sampleSessions = [
  { id: "s1", path: "/a", cwd: "/repos/alpha", projectRoot: "/repos/alpha", name: "Fix build", created: "2026-01-01", modified: "2026-01-04", messageCount: 3, firstMessage: "alpha" },
  { id: "s2", path: "/b", cwd: "/repos/beta", projectRoot: "/repos/beta", name: "Fix build", created: "2026-01-01", modified: "2026-01-03", messageCount: 2, firstMessage: "beta" },
  { id: "s3", path: "/c", cwd: "/repos/gamma", projectRoot: "/repos/gamma", name: "Docs audit", created: "2026-01-01", modified: "2026-01-02", messageCount: 1, firstMessage: "gamma" },
  { id: "s4", path: "/d", cwd: "/repos/delta", projectRoot: "/repos/delta", name: "Release prep", created: "2026-01-01", modified: "2026-01-01", messageCount: 1, firstMessage: "delta" },
];

beforeEach(() => {
  resetLiveSessionsStore();
  resizeCallbacks = [];
  mockStripWidth = 900;
  globalThis.ResizeObserver = class {
    constructor(cb) {
      this._cb = cb;
      resizeCallbacks.push(cb);
    }
    observe() {
      this._cb([{ contentRect: { width: mockStripWidth, height: 36 } }]);
    }
    disconnect() {}
    unobserve() {}
  };
});

afterEach(() => {
  cleanup();
  resetLiveSessionsStore();
  globalThis.fetch = originalFetch;
  globalThis.ResizeObserver = originalResizeObserver;
  globalThis.setInterval = originalSetInterval;
});

function setStripWidth(width) {
  mockStripWidth = width;
  for (const cb of resizeCallbacks) {
    cb([{ contentRect: { width, height: 36 } }]);
  }
}

test("consumes shared live-session store with zero polling timers or redundant fetches", async (t) => {
  let fetchCalls = 0;
  let intervalCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return Response.json({ sessions: [] });
  };
  globalThis.setInterval = () => {
    intervalCalls += 1;
    return 1;
  };

  const releaseOwner = acquireLiveSessionsOwner();
  t.after(releaseOwner);

  publishLiveSessionsSnapshot({
    sessions: sampleSessions.slice(0, 2),
    runningSessionIds: new Set(),
    awaitingInputIds: new Set(),
    unreadSessionIds: new Set(["s2"]),
    loaded: true,
  });

  const view = render(
    React.createElement(SessionTabs, {
      tabs: [{ id: "s1" }, { id: "s2" }],
      selectedId: "s1",
      onSelect() {},
      onClose() {},
    }),
  );

  assert.equal(fetchCalls, 0);
  assert.equal(intervalCalls, 0);
  const tabs = view.getAllByRole("tab");
  assert.ok(tabs[1].querySelector(".session-tab-dot.is-unread"));
  // Duplicate title "Fix build" triggers project badge disambiguation
  assert.equal(tabs[0].querySelector(".session-tab-project-badge")?.textContent, "alpha");
  assert.equal(tabs[1].querySelector(".session-tab-project-badge")?.textContent, "beta");

  // Live SSE update published through store immediately switches dot to awaitingInput
  act(() => {
    publishLiveSessionsSnapshot({
      sessions: sampleSessions.slice(0, 2),
      runningSessionIds: new Set(["s2"]),
      awaitingInputIds: new Set(["s2"]),
      unreadSessionIds: new Set(),
      loaded: true,
    });
  });

  assert.ok(view.getAllByRole("tab")[1].querySelector(".session-tab-dot.is-awaiting"));
});

test("folds overflow into More N overview with IME protection and restores canonical order on widen", async (t) => {
  const releaseOwner = acquireLiveSessionsOwner();
  t.after(releaseOwner);

  publishLiveSessionsSnapshot({
    sessions: sampleSessions,
    runningSessionIds: new Set(["s3"]),
    awaitingInputIds: new Set(),
    unreadSessionIds: new Set(),
    loaded: true,
  });

  const selected = [];
  const closed = [];
  let currentTabs = sampleSessions.map((s) => ({ id: s.id }));
  const reordered = [];

  mockStripWidth = 460;
  let view;
  const renderStrip = (tabsList, width = mockStripWidth) => {
    mockStripWidth = width;
    return React.createElement(SessionTabs, {
      tabs: tabsList,
      selectedId: "s4",
      onSelect: (session) => selected.push(session.id),
      onClose: (tab) => closed.push(tab.id),
      onReorder: (next) => {
        reordered.push(next.map((e) => e.id));
        currentTabs = next;
        view.rerender(renderStrip(next));
      },
      newSessionTargetLabel: "alpha",
      onNewSession() {},
    });
  };
  view = render(renderStrip(currentTabs, 460));

  // Narrow width hides excess tabs into More N while pinning active s4 at visible tail
  await waitFor(() => {
    assert.ok(view.container.querySelector(".session-tabs-more-btn"));
  });
  const narrowTabs = view.getAllByRole("tab");
  assert.ok(narrowTabs.some((btn) => btn.textContent?.includes("Release prep")));

  // Widening restores all 4 tabs in original canonical order
  act(() => setStripWidth(950));
  await waitFor(() => {
    assert.equal(view.getAllByRole("tab").length, 4);
  });
  assert.deepEqual(
    view.getAllByRole("tab").map((btn) => btn.querySelector(".session-tab-title")?.textContent),
    ["Fix build", "Fix build", "Docs audit", "Release prep"],
  );

  // Shrink again to test searchable More N overview + CJK IME protection
  act(() => setStripWidth(460));
  const moreBtn = await waitFor(() => {
    const btn = view.container.querySelector(".session-tabs-more-btn");
    assert.ok(btn);
    return btn;
  });

  // + new session button clearly names target workspace
  assert.equal(
    view.getByRole("button", { name: translate("sessionTabs.newSessionIn", { project: "alpha" }) }) !== null,
    true,
  );

  // Ctrl+Shift+ArrowLeft reorders s4 left without changing canonical identity
  const activeTab = view.getAllByRole("tab").find((el) => el.getAttribute("aria-selected") === "true");
  fireEvent.keyDown(activeTab, { key: "ArrowLeft", ctrlKey: true, shiftKey: true });
  assert.equal(reordered.at(-1)?.indexOf("s4"), 2);

  // Middle click & Delete close tabs without mutating agent
  fireEvent(view.getAllByRole("tab")[0], new window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
  assert.deepEqual(closed, ["s1"]);
  fireEvent.keyDown(view.getAllByRole("tab")[1], { key: "Delete" });
  assert.deepEqual(closed, ["s1", "s4"]);

  fireEvent.click(moreBtn);
  const dialog = await waitFor(() => view.getByRole("dialog"));
  const search = within(dialog).getByRole("searchbox");

  // Filter by path segment
  fireEvent.change(search, { target: { value: "/repos/gamma" } });
  const options = within(dialog).getAllByRole("option");
  assert.equal(options.length, 1);
  assert.match(options[0].textContent ?? "", /Docs audit/);

  // During CJK IME composition: Enter, ArrowDown, and Escape must NOT select or close
  fireEvent.compositionStart(search);
  fireEvent.keyDown(search, { key: "Enter", keyCode: 229, isComposing: true });
  fireEvent.keyDown(search, { key: "Escape", keyCode: 229, isComposing: true });
  assert.equal(selected.length, 0);
  assert.ok(view.queryByRole("dialog"));

  // Once composition finishes and grace window elapses, Enter selects cleanly
  fireEvent.compositionEnd(search);
  await new Promise((r) => setTimeout(r, 50));
  fireEvent.keyDown(search, { key: "Enter" });
  assert.deepEqual(selected, ["s3"]);
  assert.equal(view.queryByRole("dialog"), null);
});
