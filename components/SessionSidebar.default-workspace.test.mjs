import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach, before } from "node:test";
import React from "react";
const { act, cleanup, render, screen, waitFor } = await import("@testing-library/react/pure.js");

const { SessionSidebar } = await import("./SessionSidebar.tsx");

const eventStreams = new Map();
const eventWorker = {
  onmessage: null,
  onerror: null,
  postMessage(message) {
    if (message.op === "open") eventStreams.set(message.id, message.channel);
    else if (message.op === "close") eventStreams.delete(message.id);
  },
};

function pushHosts(hosts) {
  const id = [...eventStreams].findLast(([, channel]) => channel.kind === "hosts")?.[0];
  assert.ok(id, "the sidebar must hold a hosts channel");
  act(() => {
    eventWorker.onmessage({
      data: { id, type: "message", data: JSON.stringify({ hosts, pools: [] }) },
    });
  });
}

const inflight = new Set();
let serverState;

function resetServerState(overrides = {}) {
  serverState = {
    hosts: [{ id: "local", label: "", status: "online" }],
    projects: [],
    sessions: [],
    defaultCwdCalls: [],
    sessionFetches: 0,
    projectFetches: 0,
    ...overrides,
  };
}

before(() => {
  globalThis.Worker = function Worker() { return eventWorker; };
  globalThis.SharedWorker = undefined;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

  globalThis.fetch = (input, init = {}) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init.method ?? "GET").toUpperCase();
    let status = 200;
    let body = {};

    if (url.pathname === "/api/hosts") {
      body = { hosts: serverState.hosts, pools: [] };
    } else if (url.pathname === "/api/sessions") {
      serverState.sessionFetches += 1;
      body = { sessions: serverState.sessions, runningSessionIds: [] };
    } else if (url.pathname === "/api/projects") {
      serverState.projectFetches += 1;
      body = { projects: serverState.projects };
    } else if (url.pathname === "/api/default-cwd" && method === "POST") {
      serverState.defaultCwdCalls.push(url.search);
      const created = {
        path: "/home/u/foxnio-workspace",
        addedAt: "2026-12-03T18:00:00.000Z",
        hostId: "local",
      };
      serverState.projects = [created];
      body = { cwd: created.path, project: created };
    }

    const response = Promise.resolve(new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }));
    inflight.add(response);
    void response.then(() => setTimeout(() => inflight.delete(response), 0));
    return response;
  };
});

afterEach(async () => {
  await act(async () => {
    while (inflight.size > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  });
  cleanup();
  localStorage.clear();
  eventStreams.clear();
});

test("auto-provisions persistent default workspace when local host is online with no projects or sessions", async () => {
  resetServerState();
  const cwdChanges = [];
  const optionsHistory = [];

  render(React.createElement(SessionSidebar, {
    selectedSessionId: null,
    onSelectSession() {},
    addProjectOpen: false,
    setAddProjectOpen() {},
    usageVisible: false,
    onCwdChange: (cwd) => cwdChanges.push(cwd),
    onWorkspaceOptionsChange: (projects, _selected, cwd, _hostId, ready) => {
      optionsHistory.push({ count: projects.length, cwd, ready });
    },
  }));

  await waitFor(() => assert.deepEqual(serverState.defaultCwdCalls, ["?register=1"]));
  await waitFor(() => assert.ok(screen.getByTitle("/home/u/foxnio-workspace")));
  await waitFor(() => assert.equal(cwdChanges.at(-1), "/home/u/foxnio-workspace"));
  await waitFor(() => assert.equal(optionsHistory.at(-1)?.ready, true));
});

test("selects the most recently active OMP session workspace and skips default-cwd when OMP sessions exist", async () => {
  resetServerState({
    projects: [{ path: "/work/alpha" }, { path: "/work/zeta" }],
    sessions: [
      {
        id: "old-alpha",
        path: "/sessions/alpha.jsonl",
        cwd: "/work/alpha",
        projectRoot: "/work/alpha",
        name: "Older OMP Session",
        created: "2026-12-01T10:00:00.000Z",
        modified: "2026-12-01T10:00:00.000Z",
        messageCount: 2,
        firstMessage: "hi",
      },
      {
        id: "recent-zeta",
        path: "/sessions/zeta.jsonl",
        cwd: "/work/zeta",
        projectRoot: "/work/zeta",
        name: "Latest OMP Session",
        created: "2026-12-03T12:00:00.000Z",
        modified: "2026-12-03T12:00:00.000Z",
        messageCount: 3,
        firstMessage: "latest",
      },
    ],
  });
  const cwdChanges = [];

  render(React.createElement(SessionSidebar, {
    selectedSessionId: null,
    onSelectSession() {},
    addProjectOpen: false,
    setAddProjectOpen() {},
    usageVisible: false,
    onCwdChange: (cwd) => cwdChanges.push(cwd),
  }));

  await waitFor(() => assert.ok(screen.getByTitle("/work/zeta")));
  await waitFor(() => assert.equal(cwdChanges.at(-1), "/work/zeta"));
  assert.deepEqual(serverState.defaultCwdCalls, []);
});

test("refetches and surfaces discovered OMP sessions once local host transitions from offline to online", async () => {
  resetServerState({
    hosts: [{ id: "local", label: "", status: "offline" }],
    projects: [],
    sessions: [],
  });
  const cwdChanges = [];

  render(React.createElement(SessionSidebar, {
    selectedSessionId: null,
    onSelectSession() {},
    addProjectOpen: false,
    setAddProjectOpen() {},
    usageVisible: false,
    onCwdChange: (cwd) => cwdChanges.push(cwd),
  }));

  await waitFor(() => assert.ok(serverState.sessionFetches >= 1 && serverState.projectFetches >= 1));
  assert.deepEqual(serverState.defaultCwdCalls, []);

  serverState.hosts = [{ id: "local", label: "", status: "online" }];
  serverState.projects = [{ path: "/work/omp-discovered" }];
  serverState.sessions = [{
    id: "omp-1",
    path: "/sessions/omp-1.jsonl",
    cwd: "/work/omp-discovered",
    projectRoot: "/work/omp-discovered",
    name: "Recovered OMP session",
    created: "2026-12-03T15:00:00.000Z",
    modified: "2026-12-03T15:00:00.000Z",
    messageCount: 4,
    firstMessage: "hello",
  }];

  pushHosts(serverState.hosts);

  await waitFor(() => assert.ok(screen.getByTitle("/work/omp-discovered")));
  await waitFor(() => assert.ok(screen.getByText("Recovered OMP session")));
  await waitFor(() => assert.equal(cwdChanges.at(-1), "/work/omp-discovered"));
  assert.deepEqual(serverState.defaultCwdCalls, []);
});
