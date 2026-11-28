import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import React from "react";
const { cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");

const { RightPanel } = await import("./RightPanel.tsx");
const { DiffReviewTab } = await import("./DiffReviewTab.tsx");
const { SubagentSidePanel } = await import("./SubagentSidePanel.tsx");

const originalFetch = globalThis.fetch;
const originalResizeObserver = globalThis.ResizeObserver;
const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  globalThis.CSS ??= { escape: (value) => value };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  globalThis.ResizeObserver = originalResizeObserver;
  if (originalMatchMedia) window.matchMedia = originalMatchMedia;
  else delete window.matchMedia;
  localStorage.clear();
});

function baseRightPanelProps(overrides = {}) {
  return {
    fileTabs: [],
    activeFileTabId: null,
    rightView: "empty",
    onSelectView() {},
    rightPanelOpen: true,
    onClose() {},
    rightPanelWidth: null,
    rightPanelResizing: false,
    rightPanelRef: { current: null },
    fileExplorerRef: { current: null },
    revealPath: null,
    onRevealDone() {},
    explorerCwd: "/ws",
    sourceSessionId: "s1",
    hostId: "local",
    worktrees: null,
    connectionDiagnosticsOn: true,
    explorerRefreshKey: 0,
    fileSearchOpen: false,
    onToggleFileSearch() {},
    onFileSearchOpenChange() {},
    explorerUploadBusy: false,
    onUploadBusyChange() {},
    explorerGitCount: 3,
    explorerIsRepo: true,
    explorerRefreshing: false,
    isMobile: false,
    isCompactOverlay: false,
    onOpenFile() {},
    onSelectFileTab() {},
    onCloseFileTab() {},
    onCloseOtherFileTabs() {},
    onCloseAllFileTabs() {},
    onMentionActiveFile() {},
    onCopyActiveFilePath() {},
    onDownloadActiveFile() {},
    onRevealActiveFile() {},
    onExplorerRefresh() {},
    onExplorerRefreshDone() {},
    onAtMention() {},
    onAtMentions() {},
    onMentionLines() {},
    onExplorerGitStatus() {},
    onResetRightPanelWidth() {},
    onRightPanelResizeStart() {},
    onRightPanelResizeKey() {},
    ...overrides,
  };
}

test("RightPanel renders empty-state quick-action cards and routes clicks cleanly", () => {
  const views = [];
  const view = render(
    React.createElement(RightPanel, baseRightPanelProps({ onSelectView: (v) => views.push(v) })),
  );

  fireEvent.click(view.getByRole("button", { name: new RegExp(translate("rightPanel.quickExplorer")) }));
  fireEvent.click(view.getByRole("button", { name: new RegExp(translate("rightPanel.quickGit")) }));
  fireEvent.click(view.getByRole("button", { name: new RegExp(translate("rightPanel.quickWorktrees")) }));
  fireEvent.click(view.getByRole("button", { name: new RegExp(translate("rightPanel.quickConnection")) }));
  assert.deepEqual(views, ["explorer", "git", "worktrees", "connection"]);
});

test("RightPanel supports extensible customTabs seam and 600ms reveal flash", async () => {
  const selected = [];
  const tabs = [
    {
      id: "file:local:s1:/ws:/ws/a.ts",
      kind: "file",
      label: "a.ts",
      filePath: "/ws/a.ts",
      hostId: "local",
      sourceSessionId: "s1",
      sourceCwd: "/ws",
    },
  ];
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("/api/git/")) return Response.json({ supported: false });
    return Response.json({ content: "const a = 1;", language: "typescript", size: 12 });
  };
  globalThis.Worker = class { onmessage = null; onerror = null; postMessage() {} };

  const customTabs = [
    {
      id: "custom:fox-tasks",
      panelId: "workspace-custom-fox-tasks",
      label: "FOX Tasks",
      badge: 2,
      render: () => React.createElement("div", null, "Custom FOX panel body"),
    },
  ];

  const view = render(
    React.createElement(
      RightPanel,
      baseRightPanelProps({
        fileTabs: tabs,
        activeFileTabId: tabs[0].id,
        rightView: "file",
        customTabs,
        onSelectView: (v) => selected.push(v),
        revealFlash: { tabId: tabs[0].id, nonce: 1 },
      }),
    ),
  );

  const stage = view.container.querySelector("#workspace-file-panel-file");
  assert.equal(stage?.classList.contains("is-reveal-flash"), true);

  fireEvent.click(view.getByRole("tab", { name: "FOX Tasks" }));
  assert.deepEqual(selected, ["custom:fox-tasks"]);

  await waitFor(() => assert.equal(stage?.classList.contains("is-reveal-flash"), false), { timeout: 1200 });
});

test("DiffReviewTab defaults pure add/delete patches to single-column, supports split toggle, and opens full file", () => {
  let layoutPicked = null;
  let openedFull = false;
  const pureAdd = "--- a/new.ts\n+++ b/new.ts\n@@ -0,0 +1,2 @@\n+line 1\n+line 2\n";
  const view = render(
    React.createElement(DiffReviewTab, {
      filePath: "/ws/new.ts",
      hostId: "local",
      cwd: "/ws",
      patch: pureAdd,
      status: "added",
      onLayoutChange: (layout) => { layoutPicked = layout; },
      onOpenFullFile: () => { openedFull = true; },
    }),
  );

  assert.equal(view.container.querySelector(".diff-review-shell")?.getAttribute("data-diff-layout"), "unified");
  fireEvent.click(view.getByRole("button", { name: translate("diffReview.split") }));
  assert.equal(layoutPicked, "split");

  const mixedPatch = "--- a/mod.ts\n+++ b/mod.ts\n@@ -1 +1 @@\n-old\n+new\n";
  view.rerender(
    React.createElement(DiffReviewTab, {
      filePath: "/ws/mod.ts",
      hostId: "local",
      cwd: "/ws",
      patch: mixedPatch,
      status: "modified",
      onLayoutChange: (layout) => { layoutPicked = layout; },
      onOpenFullFile: () => { openedFull = true; },
    }),
  );
  assert.equal(view.container.querySelector(".diff-review-shell")?.getAttribute("data-diff-layout"), "split");
  fireEvent.click(view.getByRole("button", { name: translate("diffReview.openFullFile") }));
  assert.equal(openedFull, true);
});

test("SubagentSidePanel renders completion and transcript inside docked right panel", async () => {
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes("mode=completion")) {
      return Response.json({ completion: "Audit finished cleanly.", truncated: false });
    }
    return Response.json({
      sessionFile: "/ws/subagent.jsonl",
      fromByte: 0,
      nextByte: 10,
      totalBytes: 10,
      messages: [{ role: "assistant", content: [{ type: "text", text: "Subagent reply" }] }],
    });
  };

  const view = render(
    React.createElement(SubagentSidePanel, {
      subagentId: "AgentFox1",
      sessionId: "sess-1",
      hostId: "local",
      agent: "reviewer",
      task: "Check changes",
      active: true,
    }),
  );

  await waitFor(() => assert.match(view.container.textContent ?? "", /Audit finished cleanly\./));
  fireEvent.click(view.getByRole("button", { name: translate("subagentTranscript.showTranscript") }));
  await waitFor(() => assert.match(view.container.textContent ?? "", /Subagent reply/));
});
