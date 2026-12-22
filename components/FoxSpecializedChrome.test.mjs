import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { act, cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");
const { FoxTopbarRoster } = await import("./FoxTopbarRoster.tsx");
const { FoxBrainPanel } = await import("./FoxBrainPanel.tsx");
const { FoxSidebarPanel } = await import("./FoxSidebarPanel.tsx");
const { FoxProjectsPanel } = await import("./FoxRightWorkbench.tsx");
const { RightPanel } = await import("./RightPanel.tsx");
const { SessionSidebar } = await import("./SessionSidebar.tsx");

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

function sampleEmployees() {
  return [
    {
      id: "fox-coordinator",
      name: "FOX",
      role: "Global companion",
      persona: { id: "fox-coordinator", name: "FOX", slug: "fox", avatarVariant: "fox", accentToken: "--accent" },
      defaultReadOnly: false,
      enabled: true,
      builtIn: true,
      category: "custom",
      activeWorkersCount: 0,
      runningWorkersCount: 0,
      unreadInboxCount: 0,
      activeWorkers: [],
    },
    {
      id: "emp-builder",
      name: "Alex",
      role: "Fullstack Engineer",
      persona: { id: "emp-builder", name: "Alex", slug: "builder", avatarVariant: "code", accentToken: "--accent" },
      defaultReadOnly: false,
      enabled: true,
      builtIn: false,
      category: "engineering",
      activeWorkersCount: 1,
      runningWorkersCount: 1,
      unreadInboxCount: 2,
      activeWorkers: [],
    },
    {
      id: "fox-reviewer",
      name: "Vera",
      role: "Code Reviewer",
      persona: { id: "fox-reviewer", name: "Vera", slug: "reviewer", avatarVariant: "shield", accentToken: "--status-success" },
      defaultReadOnly: true,
      enabled: false,
      builtIn: true,
      category: "review",
      activeWorkersCount: 0,
      runningWorkersCount: 0,
      unreadInboxCount: 0,
      activeWorkers: [],
    },
  ];
}

test("FoxTopbarRoster replaces directory breadcrumb with Primary FOX, enabled @slug pills, and Hire/Team action", () => {
  let primaryClicks = 0;
  const mentioned = [];
  const teamClicks = [];

  const view = render(
    React.createElement(FoxTopbarRoster, {
      visualState: "working",
      hasError: false,
      statusLine: "1 running",
      employees: sampleEmployees(),
      teamPanelActive: false,
      onSelectPrimary: () => { primaryClicks += 1; },
      onMentionEmployee: (emp) => mentioned.push(emp.persona.slug),
      onOpenTeam: (openHire) => teamClicks.push(Boolean(openHire)),
    }),
  );

  assert.ok(view.getByTestId("fox-topbar-roster"));
  assert.ok(view.getByTestId("fox-topbar-primary-chip"));
  assert.ok(view.getByTestId("fox-topbar-emp-builder"));
  assert.equal(view.queryByTestId("fox-topbar-emp-reviewer"), null, "disabled employee stays hidden");

  fireEvent.click(view.getByTestId("fox-topbar-primary-chip"));
  fireEvent.click(view.getByTestId("fox-topbar-emp-builder"));
  fireEvent.click(view.getByTestId("fox-topbar-hire-btn"));

  assert.equal(primaryClicks, 1);
  assert.deepEqual(mentioned, ["builder"]);
  assert.deepEqual(teamClicks, [false]);
  cleanup();

  // Zero specialized employees -> displays Auto-hire Ready label and opens team deck cleanly
  const emptyView = render(
    React.createElement(FoxTopbarRoster, {
      visualState: "idle",
      statusLine: "Ready",
      employees: [sampleEmployees()[0]],
      teamPanelActive: false,
      onSelectPrimary() {},
      onMentionEmployee() {},
      onOpenTeam: (openHire) => teamClicks.push(Boolean(openHire)),
    }),
  );
  assert.match(emptyView.getByTestId("fox-topbar-hire-btn").textContent ?? "", /Auto/);
  fireEvent.click(emptyView.getByTestId("fox-topbar-hire-btn"));
  assert.deepEqual(teamClicks, [false, false]);
});

test("FoxBrainPanel renders cross-workspace pulse, saves MEMORY.md via /api/fox/memory, and opens settings", async () => {
  const putPayloads = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url === "/api/fox/memory") {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        putPayloads.push(body.content);
        return new Response(JSON.stringify({ content: body.content }), { status: 200 });
      }
      return new Response(JSON.stringify({ content: "# Initial Core Memory" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  const jumped = [];
  const dismissed = [];
  let openedSettings = 0;

  const view = render(
    React.createElement(FoxBrainPanel, {
      briefing: {
        generatedAt: Date.now(),
        partial: false,
        offlineHosts: [],
        hosts: [],
        counts: { totalSessions: 2, running: 0, awaitingInput: 1, deliverables: 0, errors: 0, suppressedTransientErrors: 0 },
        items: [
          {
            id: "b-1",
            kind: "attention",
            sessionId: "sess-1",
            hostId: "local",
            hostLabel: "Local",
            sessionName: "web-app",
            cwd: "/srv/web",
            summary: "Needs review approval",
            at: Date.now(),
          },
        ],
      },
      onJumpToSession: (sid, hid) => jumped.push({ sid, hid }),
      onMarkBriefingRead: (id) => dismissed.push(id),
      onOpenSettings: () => { openedSettings += 1; },
    }),
  );

  await waitFor(() => {
    assert.equal(view.getByTestId("fox-brain-memory-input").value, "# Initial Core Memory");
  });

  fireEvent.click(view.getByTestId("fox-brain-jump-b-1"));
  fireEvent.click(view.getByTestId("fox-brain-dismiss-b-1"));
  assert.deepEqual(jumped, [{ sid: "sess-1", hid: "local" }]);
  assert.deepEqual(dismissed, ["b-1"]);

  fireEvent.change(view.getByTestId("fox-brain-memory-input"), {
    target: { value: "# Updated FOX Core Memory\nUse clean helpers." },
  });
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-brain-save-memory"));
  });
  assert.deepEqual(putPayloads, ["# Updated FOX Core Memory\nUse clean helpers."]);

  fireEvent.click(view.getByTestId("fox-brain-open-settings"));
  assert.equal(openedSettings, 1);
});

test("FoxSidebarPanel and SessionSidebar foxModeActive render specialized FOX navigation and workspace switch", () => {
  let newChats = 0;
  const selectedThreads = [];
  const mentioned = [];
  const openedTeam = [];
  const inspectedWorkers = [];
  const switchedWorkspaces = [];

  const specializedContent = React.createElement(FoxSidebarPanel, {
    visualState: "idle",
    statusLine: "Ready",
    employees: sampleEmployees(),
    foxThreads: [
      { id: "fox-t-1", name: "Sprint triage", modified: new Date().toISOString(), running: false },
    ],
    activeThreadId: "fox-t-1",
    workers: [
      {
        sessionId: "w-1",
        hostId: "local",
        hostLabel: "Local",
        name: "web-app (@builder)",
        cwd: "/srv/web",
        running: true,
        awaitingInput: false,
        modified: new Date().toISOString(),
        changedFiles: [],
        projectName: "web-app",
        employeeSlug: "builder",
      },
    ],
    workspaces: [{ path: "/srv/web", name: "web-app" }],
    onNewFoxThread: () => { newChats += 1; },
    onSelectFoxThread: (sid) => selectedThreads.push(sid),
    onMentionEmployee: (emp) => mentioned.push(emp.persona.slug),
    onOpenTeam: (openHire) => openedTeam.push(Boolean(openHire)),
    onInspectWorker: (sid) => inspectedWorkers.push(sid),
    onSelectWorkspace: (path) => switchedWorkspaces.push(path),
  });

  const view = render(specializedContent);
  fireEvent.click(view.getByTestId("fox-sidebar-new-chat"));
  fireEvent.click(view.getByTestId("fox-sidebar-hire-btn"));
  fireEvent.click(view.getByTestId("fox-sidebar-emp-builder"));
  fireEvent.click(view.getByTestId("fox-sidebar-thread-fox-t-1"));
  fireEvent.click(view.getByTestId("fox-sidebar-worker-w-1"));
  fireEvent.click(view.getByTestId("fox-sidebar-ws-web-app"));

  assert.equal(newChats, 1);
  assert.deepEqual(openedTeam, [true]);
  assert.deepEqual(mentioned, ["builder"]);
  assert.deepEqual(selectedThreads, ["fox-t-1"]);
  assert.deepEqual(inspectedWorkers, ["w-1"]);
  assert.deepEqual(switchedWorkspaces, ["/srv/web"]);
  cleanup();

  const sidebarHtml = renderToStaticMarkup(
    React.createElement(SessionSidebar, {
      selectedSessionId: null,
      onSelectSession: () => {},
      addProjectOpen: false,
      setAddProjectOpen: () => {},
      unifiedTopBar: true,
      foxModeActive: true,
      foxSidebar: specializedContent,
    }),
  );
  assert.ok(sidebarHtml.includes("sidebar-fox-mode-switch"));
  assert.ok(sidebarHtml.includes("fox-sidebar-panel"));

  const dispatched = [];
  const projView = render(
    React.createElement(FoxProjectsPanel, {
      workers: [],
      workspaces: [{ path: "/srv/api", name: "api-svc" }],
      onInspectWorker() {},
      onTakeOver() {},
      onDispatchWorkspace: (ws) => dispatched.push(ws.name),
    }),
  );
  fireEvent.click(projView.getByTestId("fox-project-dispatch-api-svc"));
  assert.deepEqual(dispatched, ["api-svc"]);
});

test("RightPanel with hideWorkspaceTabs suppresses Explorer/Git/Worktrees tabs and renders custom FOX Team tab", () => {
  const view = render(
    React.createElement(RightPanel, {
      fileTabs: [],
      activeFileTabId: null,
      rightView: "explorer",
      onSelectView() {},
      rightPanelOpen: true,
      onClose() {},
      rightPanelWidth: null,
      rightPanelResizing: false,
      rightPanelRef: { current: null },
      fileExplorerRef: { current: null },
      revealPath: null,
      onRevealDone() {},
      explorerCwd: "/srv/fox",
      sourceSessionId: "fox-1",
      hostId: "local",
      worktrees: null,
      connectionDiagnosticsOn: false,
      explorerRefreshKey: 0,
      fileSearchOpen: false,
      onToggleFileSearch() {},
      onFileSearchOpenChange() {},
      explorerUploadBusy: false,
      onUploadBusyChange() {},
      explorerGitCount: 2,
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
      hideWorkspaceTabs: true,
      customTabs: [
        {
          id: "custom:fox-team",
          panelId: "workspace-file-panel-fox-team",
          label: translate("fox.team.tabLabel"),
          render: () => React.createElement("div", { "data-testid": "fox-custom-team-body" }, "AI Team Deck"),
        },
        {
          id: "custom:fox-brain",
          panelId: "workspace-file-panel-fox-brain",
          label: translate("fox.brain.tabLabel"),
          render: () => React.createElement("div", { "data-testid": "fox-custom-brain-body" }, "Brain Deck"),
        },
      ],
    }),
  );

  assert.equal(view.queryByRole("tab", { name: translate("sessionSidebar.explorer") }), null);
  assert.equal(view.queryByRole("tab", { name: translate("tabBar.git") }), null);
  assert.equal(view.queryByRole("tab", { name: translate("tabBar.worktrees") }), null);
  assert.equal(view.container.querySelector('[data-right-empty="true"]'), null);
  assert.ok(view.getByTestId("fox-custom-team-body"));
});
