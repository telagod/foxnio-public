import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import React from "react";
import test from "node:test";
const { act, render, cleanup, fireEvent, screen, waitFor } = await import("@testing-library/react/pure.js");
const { SessionSidebar } = await import("./SessionSidebar.tsx");
const { SidebarPortalMenu } = await import("./SessionSidebar-chrome.tsx");
const { MobileOverlayBackContext } = await import("../hooks/useSidebarHistory.ts");
const { ProjectRow } = await import("./SessionSidebar-rows.tsx");
const { toast } = await import("./ui/toast.tsx");
const { translate } = await import("../lib/i18n/index.tsx");

test("mobile Back dismisses the sidebar menu and restores focus to its trigger", async () => {
  let back;
  function Sidebar() {
    const anchor = React.useRef(null);
    const [open, setOpen] = React.useState(true);
    return React.createElement("div", null,
      React.createElement("button", { ref: anchor }, "Options"),
      React.createElement(SidebarPortalMenu, { open, anchor, onClose: () => setOpen(false) },
        React.createElement("button", null, "Sort")));
  }
  try {
    render(React.createElement(MobileOverlayBackContext.Provider, { value: (handler) => { back = handler; } },
      React.createElement(Sidebar)));
    await waitFor(() => assert.equal(document.activeElement, screen.getByText("Sort")));
    act(() => back());
    assert.equal(screen.queryByRole("menu"), null);
    assert.equal(back, null);
    await waitFor(() => assert.equal(document.activeElement, screen.getByText("Options")));
  } finally {
    cleanup();
  }
});

test("sidebar menus fit between the safe area and bottom navigation at the selected zoom", () => {
  const root = document.documentElement;
  const previous = root.style.getPropertyValue("--ui-scale");
  try {
    root.style.setProperty("--ui-scale", "1.2");
    const { container } = render(React.createElement("div", { className: "sidebar-shell" }, React.createElement("button")));
    const sidebar = container.firstElementChild;
    let bottom = 240;
    sidebar.getBoundingClientRect = () => ({ top: 24, bottom });
    const button = sidebar.firstElementChild;
    button.getBoundingClientRect = () => ({ top: 84, bottom: 132, left: 120, right: 168 });
    render(React.createElement(SidebarPortalMenu, { open: true, anchor: { current: button }, onClose() {} }));
    const menu = screen.getByRole("menu");
    assert.equal(menu.style.overflowY, "auto");
    assert.equal(menu.style.maxHeight, "164px");
    Object.defineProperty(menu, "offsetHeight", { get: () => parseFloat(menu.style.maxHeight) });
    fireEvent(window, new window.Event("resize"));
    assert.equal(menu.style.top, "28px");
    bottom = 384;
    fireEvent(window, new window.Event("resize"));
    assert.equal(menu.style.maxHeight, "284px");
    assert.equal(menu.style.top, "28px");
  } finally {
    cleanup();
    root.style.setProperty("--ui-scale", previous);
  }
});

// The event-stream transport keeps the first worker it was given for the whole file.
const workers = [];
class FakeWorker {
  posted = [];
  constructor() { workers.push(this); }
  postMessage(message) { this.posted.push(message); }
}

test("failed workspace alias rename and failed advisor toggle keep state safe and report errors without unhandled rejections", async () => {
  const original = { fetch: globalThis.fetch, Worker: globalThis.Worker, SharedWorker: globalThis.SharedWorker, matchMedia: window.matchMedia, error: toast.error };
  const errors = [];
  const writes = [];
  globalThis.Worker = FakeWorker;
  globalThis.SharedWorker = undefined;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  toast.error = (message) => { errors.push(message); };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/projects") {
      if (init.method === "PATCH") {
        writes.push(JSON.parse(init.body));
        return Response.json({ error: "Workspace update refused", code: "workspace_write_refused" }, { status: 400 });
      }
      return Response.json({ projects: [{ path: "/workspace", launchConfig: { profile: "work" } }] });
    }
    if (url.pathname === "/api/sessions") return Response.json({ sessions: [] });
    return Response.json({});
  };
  try {
    render(React.createElement(SessionSidebar, {
      selectedSessionId: null, selectedCwd: "/workspace", skipInitialProjectSelection: true,
      onSelectSession() {}, addProjectOpen: false, setAddProjectOpen() {}, usageVisible: false,
    }));
    await waitFor(() => assert.ok(screen.getByTitle("/workspace")));
    fireEvent.click(screen.getByRole("button", { name: translate("commandPalette.actions") }));
    fireEvent.click(screen.getByRole("menuitem", { name: translate("projects.remove", { name: "workspace" }) }));
    assert.ok(screen.getByRole("button", { name: translate("projects.removeConfirmLabel") }), "remove menu item opens confirm dialog");
    fireEvent.click(screen.getByRole("button", { name: translate("sessionSidebar.cancel") }));

    fireEvent.click(screen.getByRole("button", { name: translate("commandPalette.actions") }));
    fireEvent.click(screen.getByRole("menuitem", { name: translate("projects.rename") }));
    const folderCheckbox = screen.getByRole("checkbox");
    fireEvent.click(folderCheckbox);
    const alias = screen.getByRole("textbox", { name: translate("projects.aliasPrompt") });
    fireEvent.change(alias, { target: { value: "New name" } });
    fireEvent.click(screen.getByRole("button", { name: translate("projects.renameConfirm") }));
    await waitFor(() => assert.deepEqual(errors, ["Workspace update refused"]));
    assert.equal(writes[0].alias, "New name");
    assert.equal((await screen.findByRole("alert")).textContent, "Workspace update refused");
    assert.ok(screen.getByRole("button", { name: translate("projects.renameConfirm") }), "rename dialog remains open on error for retry");
    assert.ok(screen.getByTitle("/workspace"), "the failed rename does not replace the displayed workspace");
    fireEvent.click(screen.getByRole("button", { name: translate("sessionSidebar.cancel") }));

    fireEvent.click(screen.getByRole("button", { name: translate("commandPalette.actions") }));
    const advisorItem = await screen.findByRole("menuitemcheckbox", { name: new RegExp(translate("projects.advisorMode")) });
    fireEvent.click(advisorItem);
    await waitFor(() => assert.equal(errors.length, 2));
    assert.deepEqual(writes[1].launchConfig, { profile: "work", advisor: true });
  } finally {
    cleanup();
    globalThis.fetch = original.fetch;
    globalThis.Worker = original.Worker;
    globalThis.SharedWorker = original.SharedWorker;
    window.matchMedia = original.matchMedia;
    toast.error = original.error;
  }
});

test("a pinned project row names its node; other rows carry no node label", () => {
  const noop = () => {};
  const row = (extra) => React.createElement(ProjectRow, {
    project: { path: "/srv/app", hostId: "h1" }, isActive: false, isExpanded: false, activity: undefined, tree: [], hiddenCount: 0,
    selectedSessionId: null, runningSessionIds: new Set(), unreadSessionIds: new Set(), exitedSessions: new Map(), relativeTimeNow: 0,
    onActivate: noop, onToggleExpand: noop, onRemoveProject: noop, onOpenRename: noop, onToggleAdvisor: async () => {},
    onMoveProject: noop, pinnable: false, onTogglePin: noop, dragKey: "/srv/app", dragGroup: "h1", isDragging: false, dropPosition: null,
    removeBusy: false, onSelectSession: noop, ...extra,
  });
  try {
    render(row({ node: { label: "Build box" } }));
    const button = screen.getByRole("button", { name: new RegExp(translate("hosts.onNode", { node: "Build box" })) });
    assert.equal(button.getAttribute("aria-describedby"), null, "an online node adds no description");
    assert.equal(screen.getByText("Build box").getAttribute("title"), translate("hosts.onNode", { node: "Build box" }));
    cleanup();
    const { container } = render(row({ node: { label: "Build box", statusText: "offline", unavailableReason: "Build box is offline." } }));
    const offline = screen.getByRole("button", { name: /On Build box/ });
    assert.equal(container.querySelector(`[id="${offline.getAttribute("aria-describedby")}"]`)?.textContent, "Build box is offline.");
    assert.ok(offline.getAttribute("title").endsWith("Build box is offline."));
    assert.equal(container.querySelector("section").style.opacity, "0.55");
    assert.ok(container.textContent.includes("Build box · offline"));
    cleanup();
    render(row({}));
    assert.equal(screen.queryByText("Build box"), null);
  } finally {
    cleanup();
  }
});

test("the sidebar orders a cluster's pool projects and its members' projects as one list, and marks an offline node", async () => {
  const original = { fetch: globalThis.fetch, Worker: globalThis.Worker, SharedWorker: globalThis.SharedWorker, matchMedia: window.matchMedia };
  globalThis.Worker = FakeWorker;
  globalThis.SharedWorker = undefined;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const hostRows = [
    { id: "local", label: "", status: "online" },
    { id: "h1", label: "Build box", status: "offline", hostVersion: null, serverVersion: 9 },
  ];
  const pools = [{ id: "cluster", label: "Cluster", enabled: true, members: [{ hostId: "local" }, { hostId: "h1" }], projects: [] }];
  const writes = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/hosts") return Response.json({ hosts: hostRows, pools });
    if (url.pathname === "/api/projects" && init.method === "PATCH") {
      const body = JSON.parse(init.body);
      writes.push(body);
      // The first store refuses: the others are still written.
      return body.poolId ? Response.json({ error: "Pool registry unavailable" }, { status: 503 }) : Response.json({ projects: [] });
    }
    if (url.pathname === "/api/projects") {
      return Response.json({ projects: [
        { path: "/a", hostId: "h1", sortOrder: 2 },
        { path: "/l", hostId: "local", sortOrder: 0 },
        { path: "pool:cluster:x", poolId: "cluster", projectId: "x", name: "shared", origin: "git@example.com:o/shared.git", sortOrder: 1 },
      ] });
    }
    if (url.pathname === "/api/sessions") return Response.json({ sessions: [] });
    return Response.json({});
  };
  try {
    window.localStorage.setItem("omp-web:project-sort", "none");
    const { container } = render(React.createElement(SessionSidebar, {
      selectedSessionId: null, skipInitialProjectSelection: true,
      onSelectSession() {}, addProjectOpen: false, setAddProjectOpen() {}, usageVisible: false,
    }));
    await waitFor(() => assert.equal(container.querySelectorAll(".sidebar-project-identity").length, 3));
    const names = [...container.querySelectorAll(".sidebar-project-identity")].map((button) => button.textContent);
    // Manual order across the pool's registry and each member's: no store goes first.
    assert.deepEqual(names.map((name) => name[0]), ["l", "s", "a"], names.join(" | "));
    const pinned = screen.getByRole("button", { name: /On Build box/ });
    assert.ok(pinned.textContent.includes(translate("hostsConfig.statusOffline")), "an offline node shows its status");
    const reason = container.querySelector(`[id="${pinned.getAttribute("aria-describedby")}"]`);
    assert.ok(reason?.textContent.includes("Build box"), "the button is described by the unavailable reason");
    assert.ok(screen.queryByRole("button", { name: /On This machine/ }), "this machine's pinned project names its node");

    // Moving this machine's project below the pool's one writes the moved positions, one batch per store; the
    // offline member's project keeps its position, so its store gets no request.
    const errors = [];
    const originalError = toast.error;
    toast.error = (message) => { errors.push(message); };
    try {
      const headers = container.querySelectorAll(".sidebar-project-header");
      assert.ok(container.querySelector(`[aria-label="${translate("commandPalette.actions")}"]`), "hover actions button renders directly");
      fireEvent.keyDown(headers[0], { key: "ArrowDown", altKey: true });
      await waitFor(() => assert.equal(errors.length, 1));
      assert.deepEqual(errors, [translate("projects.reorderFailed")]);
      assert.deepEqual(writes, [
        { poolId: "cluster", updates: [{ projectId: "x", sortOrder: 0 }] },
        { updates: [{ cwd: "/l", sortOrder: 1 }] },
      ]);
      // Moving the offline member's own project would change its store: refused before anything is written.
      fireEvent.keyDown(headers[2], { key: "ArrowUp", altKey: true });
      await waitFor(() => assert.equal(errors.length, 2));
      assert.match(errors[1], /Build box/);
      assert.equal(writes.length, 2, "nothing written for a move that needs an offline member");
    } finally {
      toast.error = originalError;
    }
  } finally {
    cleanup();
    window.localStorage.removeItem("omp-web:project-sort");
    globalThis.fetch = original.fetch;
    globalThis.Worker = original.Worker;
    globalThis.SharedWorker = original.SharedWorker;
    window.matchMedia = original.matchMedia;
  }
});

test("the sidebar refetches its projects and sessions when the loaded pools change, not on their first load or an unchanged frame", async () => {
  const original = { fetch: globalThis.fetch, Worker: globalThis.Worker, SharedWorker: globalThis.SharedWorker, matchMedia: window.matchMedia };
  globalThis.Worker = FakeWorker;
  globalThis.SharedWorker = undefined;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  // The remote host stays offline: nothing comes online, which refetches on its own.
  const hosts = [{ id: "local", label: "", status: "online" }, { id: "h1", label: "Build box", status: "offline", hostVersion: null, serverVersion: 9 }];
  const cluster = (...hostIds) => [{ id: "cluster", label: "Cluster", enabled: true, members: hostIds.map((hostId) => ({ hostId })), projects: [] }];
  let projectLoads = 0;
  let sessionLoads = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/hosts") return Response.json({ hosts, pools: cluster("local") });
    if (url.pathname === "/api/projects") {
      projectLoads++;
      return Response.json({ projects: [] });
    }
    if (url.pathname === "/api/sessions") {
      sessionLoads++;
      return Response.json({ sessions: [] });
    }
    return Response.json({});
  };
  try {
    render(React.createElement(SessionSidebar, {
      selectedSessionId: null, skipInitialProjectSelection: true,
      onSelectSession() {}, addProjectOpen: false, setAddProjectOpen() {}, usageVisible: false,
    }));
    await screen.findByRole("region", { name: "Cluster" });
    assert.equal(projectLoads, 1, "loading the pools does not fetch the projects again");
    const { id } = workers[0].posted.findLast((message) => message.op === "open" && message.channel.kind === "hosts");
    const frame = (pools) => act(() => workers[0].onmessage({ data: { id, type: "message", data: JSON.stringify({ hosts, pools }) } }));
    const sessionsBefore = sessionLoads;
    frame(cluster("local"));
    assert.equal(projectLoads, 1, "a frame with the same pools");
    assert.equal(sessionLoads, sessionsBefore, "a frame with the same pools");
    // The server tags sessions with the cluster's bindings: they move to the new projects only when fetched again.
    frame(cluster("local", "h1"));
    assert.equal(projectLoads, 2, "a host joined");
    assert.equal(sessionLoads, sessionsBefore + 1, "a host joined");
  } finally {
    cleanup();
    window.localStorage.removeItem("omp-web:project-sort");
    globalThis.fetch = original.fetch;
    globalThis.Worker = original.Worker;
    globalThis.SharedWorker = original.SharedWorker;
    window.matchMedia = original.matchMedia;
  }
});

test("clicking a project row expands it and clicking again closes it", async () => {
  const original = { fetch: globalThis.fetch, Worker: globalThis.Worker, SharedWorker: globalThis.SharedWorker, matchMedia: window.matchMedia };
  globalThis.Worker = FakeWorker;
  globalThis.SharedWorker = undefined;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.localStorage.setItem("omp-web:expanded-projects", JSON.stringify([]));
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/hosts") return Response.json({ hosts: [{ id: "local", label: "", status: "online" }], pools: [] });
    if (url.pathname === "/api/projects") return Response.json({ projects: [{ path: "/work/demo", hostId: "local" }] });
    if (url.pathname === "/api/sessions") {
      return Response.json({
        sessions: [{
          id: "sess-demo-1",
          path: "/sessions/demo-1.jsonl",
          cwd: "/work/demo",
          projectRoot: "/work/demo",
          name: "Demo Conversation",
          created: "2026-12-03T10:00:00.000Z",
          modified: "2026-12-03T11:00:00.000Z",
          messageCount: 2,
          firstMessage: "hi",
        }],
      });
    }
    return Response.json({});
  };
  try {
    const { container } = render(React.createElement(SessionSidebar, {
      selectedSessionId: null, skipInitialProjectSelection: true,
      onSelectSession() {}, addProjectOpen: false, setAddProjectOpen() {},
    }));
    const identityBtn = await waitFor(() => {
      const btn = container.querySelector(".sidebar-project-identity");
      assert.ok(btn);
      return btn;
    });
    assert.equal(identityBtn.getAttribute("aria-expanded"), "false");
    assert.equal(screen.queryByText("Demo Conversation"), null);

    fireEvent.click(identityBtn);
    await waitFor(() => assert.equal(identityBtn.getAttribute("aria-expanded"), "true"));
    assert.ok(screen.getByText("Demo Conversation"));

    fireEvent.click(identityBtn);
    await waitFor(() => assert.equal(identityBtn.getAttribute("aria-expanded"), "false"));
    assert.equal(screen.queryByText("Demo Conversation"), null);
  } finally {
    cleanup();
    window.localStorage.removeItem("omp-web:expanded-projects");
    globalThis.fetch = original.fetch;
    globalThis.Worker = original.Worker;
    globalThis.SharedWorker = original.SharedWorker;
    window.matchMedia = original.matchMedia;
  }
});
