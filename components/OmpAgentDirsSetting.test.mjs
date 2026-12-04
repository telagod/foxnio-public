import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { act, createElement } from "react";

const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");
const { OmpAgentDirsSetting } = await import("./settings/OmpAgentDirsSetting.tsx");
const {
  OmpAgentDiscoveryBanner,
  OMP_AGENT_DISCOVERY_DISMISSED_KEY,
} = await import("./OmpAgentDiscoveryBanner.tsx");

const originalFetch = globalThis.fetch;

function makeSnapshot({ desktopManaged = true, missingSessionCount = 4 } = {}) {
  const alternate = {
    path: "/home/u/.omp/ompweb-0.7.1-agent",
    sessionsDir: "/home/u/.omp/ompweb-0.7.1-agent/sessions",
    source: "systemd",
    label: "ompweb-0.7.1-agent",
    isActive: false,
    isDefault: false,
    sessionCount: 12,
    missingSessionCount,
    projectCount: 3,
    latestSessionAt: "2026-12-03T10:00:00.000Z",
    hasAuthDb: true,
    hasModelsConfig: true,
    hasProjectsRegistry: true,
    hasBlobs: true,
  };
  return {
    activeDir: "/home/u/.omp/agent",
    activeSessionsDir: "/home/u/.omp/agent/sessions",
    defaultDir: "/home/u/.omp/agent",
    desktopManaged,
    candidates: [
      {
        path: "/home/u/.omp/agent",
        sessionsDir: "/home/u/.omp/agent/sessions",
        source: "active",
        label: "agent",
        isActive: true,
        isDefault: true,
        sessionCount: 8,
        missingSessionCount: 0,
        projectCount: 2,
        latestSessionAt: "2026-11-15T00:00:00.000Z",
        hasAuthDb: true,
        hasModelsConfig: true,
        hasProjectsRegistry: true,
        hasBlobs: true,
      },
      alternate,
    ],
    recommendedAlternate: missingSessionCount > 0 ? alternate : null,
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  delete window.__FOXNIO_APP__;
  globalThis.fetch = originalFetch;
});

test("OmpAgentDirsSetting renders active & discovered dirs, merges sessions, and triggers desktop directory switch", async () => {
  const calls = [];
  let mergedCount = 0;

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    if (u === "/api/omp-agent-dirs" && (!init?.method || init.method === "GET")) {
      return Response.json(makeSnapshot({ desktopManaged: true, missingSessionCount: 4 }));
    }
    if (u === "/api/omp-agent-dirs" && init?.method === "POST") {
      return Response.json({
        ok: true,
        result: {
          sourceDir: "/home/u/.omp/ompweb-0.7.1-agent",
          targetDir: "/home/u/.omp/agent",
          sessionsCopied: 4,
          sessionsUpdated: 0,
          sessionsSkipped: 8,
          companionFilesCopied: 2,
          archivedFilesCopied: 0,
          blobsCopied: 5,
          projectsAdded: 2,
          configFilesCopied: 0,
          memoryBanksCopied: 1,
          memoryRowsMerged: 12,
        },
        snapshot: makeSnapshot({ desktopManaged: true, missingSessionCount: 0 }),
      });
    }
    if (u === "/_foxnio/api/local/agent-dir" && init?.method === "POST") {
      return Response.json({ ok: true, configuredAgentDir: "/home/u/.omp/ompweb-0.7.1-agent" });
    }
    return Response.json({});
  };

  render(createElement(OmpAgentDirsSetting, { onSessionsMerged: () => { mergedCount += 1; } }));

  await waitFor(() => assert.ok(screen.getByTestId("omp-agent-active-row")));
  assert.ok(screen.getByText("/home/u/.omp/agent"));
  assert.ok(screen.getByTestId("omp-agent-unimported-ompweb-0.7.1-agent"));

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: translate("ompAgentDirs.mergeAction") }));
  });

  await waitFor(() => assert.equal(mergedCount, 1));
  assert.equal(screen.queryByTestId("omp-agent-unimported-ompweb-0.7.1-agent"), null);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: translate("ompAgentDirs.switchAction") }));
  });

  const switchCall = calls.find((c) => c.url === "/_foxnio/api/local/agent-dir" && c.method === "POST");
  assert.ok(switchCall);
  assert.deepEqual(switchCall.body, { agentDir: "/home/u/.omp/ompweb-0.7.1-agent" });
});

test("OmpAgentDiscoveryBanner surfaces unimported sessions, supports merging, and remembers dismissal", async () => {
  let merged = 0;
  let openedSettings = 0;

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u === "/api/omp-agent-dirs" && (!init?.method || init.method === "GET")) {
      return Response.json(makeSnapshot({ desktopManaged: true, missingSessionCount: 3 }));
    }
    if (u === "/api/omp-agent-dirs" && init?.method === "POST") {
      return Response.json({
        ok: true,
        result: {
          sourceDir: "/home/u/.omp/ompweb-0.7.1-agent",
          targetDir: "/home/u/.omp/agent",
          sessionsCopied: 3,
          sessionsUpdated: 0,
          sessionsSkipped: 9,
          companionFilesCopied: 0,
          archivedFilesCopied: 0,
          blobsCopied: 1,
          projectsAdded: 1,
          configFilesCopied: 0,
          memoryBanksCopied: 0,
          memoryRowsMerged: 0,
        },
        snapshot: makeSnapshot({ desktopManaged: true, missingSessionCount: 0 }),
      });
    }
    return Response.json({});
  };

  render(
    createElement(OmpAgentDiscoveryBanner, {
      onMerged: () => { merged += 1; },
      onOpenSettings: () => { openedSettings += 1; },
    }),
  );

  await waitFor(() => assert.ok(screen.getByTestId("omp-agent-discovery-banner")));
  fireEvent.click(screen.getByRole("button", { name: translate("ompAgentDirs.bannerOpenSettings") }));
  assert.equal(openedSettings, 1);

  fireEvent.click(screen.getByRole("button", { name: translate("ompAgentDirs.dismiss") }));
  await waitFor(() => assert.equal(screen.queryByTestId("omp-agent-discovery-banner"), null));
  assert.equal(
    localStorage.getItem(OMP_AGENT_DISCOVERY_DISMISSED_KEY),
    "/home/u/.omp/ompweb-0.7.1-agent:2026-12-03T10:00:00.000Z:3",
  );
  cleanup();

  // Remounting with cleared dismissal allows merging cleanly
  localStorage.clear();
  render(
    createElement(OmpAgentDiscoveryBanner, {
      onMerged: () => { merged += 1; },
      onOpenSettings: () => {},
    }),
  );
  await waitFor(() => assert.ok(screen.getByTestId("omp-agent-discovery-banner")));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: translate("ompAgentDirs.bannerMerge") }));
  });
  await waitFor(() => assert.equal(merged, 1));
  await waitFor(() => assert.equal(screen.queryByTestId("omp-agent-discovery-banner"), null));
});
