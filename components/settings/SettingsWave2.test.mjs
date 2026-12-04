import "../../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";

const { cleanup, fireEvent, render, waitFor, within } = await import("@testing-library/react/pure.js");
const { IntelligenceSettingsPage } = await import("./IntelligenceSettingsPage");
const { SystemSettingsPage } = await import("./SystemSettingsPage");
const { FoxSettingsConfig } = await import("../FoxSettingsConfig");

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 25)));

test("IntelligenceSettingsPage renders segmented controls, compaction ordering, and fallback policy/chains", () => {
  const sectionPatches = [];
  const fallbackPatches = [];

  const view = render(
    createElement(IntelligenceSettingsPage, {
      nativeSettings: {
        compaction: { enabled: true, autoContinue: true, midTurnEnabled: true },
        memory: { backend: "mnemopi" },
        autolearn: { enabled: true, autoContinue: true },
        mnemopi: { scoping: "per-project", autoRecall: true, autoRetain: true },
        retry: { enabled: true, maxRetries: 2, modelFallback: false },
      },
      patchSection: (key, patch) => sectionPatches.push({ key, patch }),
    }),
  );

  try {
    const queries = within(view.container);

    const backendGroup = queries.getByRole("group", { name: "Memory Backend" });
    fireEvent.click(within(backendGroup).getByRole("button", { name: "Local summaries" }));

    const scopeGroup = queries.getByRole("group", { name: "Memory Scope" });
    fireEvent.click(within(scopeGroup).getByRole("button", { name: "Global" }));

    const retryGroup = queries.getByRole("group", { name: "Max Attempts" });
    fireEvent.click(within(retryGroup).getByRole("button", { name: "4" }));

    // Reorder first compaction method down: ["remote", "snapcompact", ...] -> ["snapcompact", "remote", ...]
    fireEvent.click(queries.getByRole("button", { name: "Move Server compaction down" }));
    // Toggle off "Shake" from default ["remote", "snapcompact", "handoff", "shake", "soft"]
    fireEvent.click(queries.getByRole("checkbox", { name: "Shake, position 4" }));

    assert.deepEqual(sectionPatches, [
      { key: "memory", patch: { backend: "local" } },
      { key: "mnemopi", patch: { scoping: "global" } },
      { key: "retry", patch: { maxRetries: 4 } },
      { key: "compaction", patch: { methodOrder: ["snapcompact", "remote", "handoff", "shake", "soft"] } },
      { key: "compaction", patch: { methodOrder: ["remote", "snapcompact", "handoff", "soft"] } },
    ]);

    view.rerender(
      createElement(IntelligenceSettingsPage, {
        embedded: true,
        models: [{ provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", thinkingLevels: ["low", "high"] }],
        nativeSettings: {
          compaction: { enabled: true },
          memory: { backend: "mnemopi" },
          retry: { enabled: true, maxRetries: 2, modelFallback: true, fallbackRevertPolicy: "cooldown-expiry" },
        },
        patchSection: (key, patch) => fallbackPatches.push({ key, patch }),
      }),
    );

    const revertGroup = queries.getByRole("group", { name: "Return to primary" });
    fireEvent.click(within(revertGroup).getByRole("button", { name: "Never" }));
    assert.deepEqual(fallbackPatches, [{ key: "retry", patch: { fallbackRevertPolicy: "never" } }]);
    assert.ok(queries.getByText("Role fallback chains"));

    view.rerender(
      createElement(IntelligenceSettingsPage, {
        nativeSettings: {
          compaction: { enabled: false },
          memory: { backend: "off" },
          retry: { enabled: false },
        },
        patchSection: () => {},
      }),
    );

    assert.ok(view.container.querySelector('[data-search-id="continue-after-compaction"]')?.classList.contains("is-disabled"));
    assert.ok(view.container.querySelector('[data-search-id="compact-mid-turn"]')?.classList.contains("is-disabled"));
    assert.ok(view.container.querySelector('[data-search-id="compaction-method-order"]')?.classList.contains("is-disabled"));
    assert.ok(view.container.querySelector('[data-search-id="memory-scope"]')?.classList.contains("is-disabled"));
    assert.ok(view.container.querySelector('[data-search-id="model-fallback"]')?.classList.contains("is-disabled"));
  } finally {
    cleanup();
  }
});

test("SystemSettingsPage groups settings, preserves update action, and manages Windows service controls", async () => {
  const originalFetch = globalThis.fetch;
  const serviceActions = [];
  let requestedUpdate = 0;

  let serviceState = {
    isWindows: true,
    isInstalled: true,
    autostart: false,
    isRunning: false,
    port: 3000,
    hostname: "127.0.0.1",
    mode: "start",
    desktopShortcutExists: true,
    startMenuShortcutExists: true,
    startupShortcutExists: false,
    logFile: "C:\\omp\\service.log",
    configFile: "C:\\omp\\config.json",
    serviceUrl: "http://127.0.0.1:3000",
    version: "0.7.4",
  };

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === "/api/windows-service" && (!init.method || init.method === "GET")) {
      return Response.json(serviceState);
    }
    if (u === "/api/windows-service" && init.method === "POST") {
      const payload = JSON.parse(String(init.body ?? "{}"));
      serviceActions.push(payload);
      if (payload.action === "toggle-autostart") serviceState = { ...serviceState, autostart: Boolean(payload.autostart) };
      if (payload.action === "start") serviceState = { ...serviceState, isRunning: true };
      return Response.json({ success: true, status: serviceState });
    }
    if (u === "/api/web-settings") {
      return Response.json({
        autoResumeSessions: false,
        agentToolsEnabled: false,
        githubWritesUnasked: false,
        githubActionsPermissions: { dispatch: "ask", cancel: "ask", rerun: "ask" },
        uploadRetentionDays: 30,
        agentEnv: {},
      });
    }
    if (u === "/api/app-devices") {
      return Response.json({ devices: [] });
    }
    return Response.json({});
  };

  try {
    let view;
    await act(async () => {
      view = render(
        createElement(SystemSettingsPage, {
          cluster: false,
          isMobile: false,
          appUpdate: {
            currentVersion: "0.7.4",
            availableVersion: "0.7.5",
            updateAvailable: true,
            selfUpdateSupported: true,
          },
          onRefreshAppUpdate: async () => null,
          onRequestAppUpdate: () => { requestedUpdate += 1; },
        }),
      );
    });
    await settle();

    const queries = within(view.container);
    assert.ok(queries.getByRole("heading", { name: "Session & Storage" }));
    assert.ok(queries.getByRole("heading", { name: "Software Updates" }));

    const updateBtn = queries.getByRole("button", { name: "Update and restart" });
    await act(async () => {
      fireEvent.click(updateBtn);
    });
    assert.equal(requestedUpdate, 1);

    await waitFor(() => assert.ok(queries.getByRole("heading", { name: "Windows Background Service & System Tray" })));

    const autostartToggle = queries.getByRole("switch", { name: "Start with Windows" });
    await act(async () => {
      fireEvent.click(autostartToggle);
    });
    await settle();

    const startBtn = queries.getByRole("button", { name: "Start Tray Manager" });
    await act(async () => {
      fireEvent.click(startBtn);
    });
    await settle();

    assert.deepEqual(serviceActions, [
      { action: "toggle-autostart", autostart: true },
      { action: "start" },
    ]);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});

test("FoxSettingsConfig renders SettingsGroup sections and saves daily proactive cap segmented choice", async () => {
  const originalFetch = globalThis.fetch;
  const patches = [];
  let snapshot = {
    rules: [],
    routines: [
      {
        id: "routine-morning-digest",
        template: "morning_digest",
        name: "Morning & Return Digest",
        instruction: "Check hosts",
        enabled: true,
        tier: "tier1_readonly",
        trigger: { kind: "on_return", minAwayMinutes: 60 },
        createdAt: 1000,
        updatedAt: 1000,
      },
    ],
    attention: {
      dailyProactiveCap: 2,
      transientRetryCap: 3,
      quietHours: { enabled: false, start: "22:00", end: "08:00" },
      quietHoursNeverBlockMissions: true,
    },
    roster: {
      multiPersonaEnabled: false,
      profiles: [
        {
          id: "fox-coordinator",
          name: "Primary FOX",
          role: "Cross-workspace engineering coordinator",
          persona: { slug: "fox", accentToken: "--accent", avatarVariant: "fox" },
          defaultReadOnly: true,
          enabled: true,
        },
      ],
    },
    proactiveUsageToday: {
      dateKey: "2026-12-03",
      sentCount: 0,
      suppressedQuietCount: 0,
      suppressedBudgetCount: 0,
      transientRetriesUsed: 0,
    },
    activeAuthorizedMissionsCount: 1,
  };

  globalThis.fetch = async (url, init = {}) => {
    const path = String(url);
    const method = init.method ?? "GET";
    if (path === "/api/fox/settings" && method === "GET") return Response.json(snapshot);
    if (path === "/api/fox/memory" && method === "GET") {
      return Response.json({ content: "# Memory", path: "/tmp/MEMORY.md", updatedAt: 1000, migratedFromPreferences: false });
    }
    if (path === "/api/fox/settings" && method === "PATCH") {
      const body = JSON.parse(String(init.body ?? "{}"));
      patches.push(body);
      if (typeof body?.attention?.dailyProactiveCap === "number") {
        snapshot = {
          ...snapshot,
          attention: { ...snapshot.attention, dailyProactiveCap: body.attention.dailyProactiveCap },
        };
      }
      return Response.json(snapshot);
    }
    return Response.json({});
  };

  try {
    let view;
    await act(async () => {
      view = render(createElement(FoxSettingsConfig, { cwd: "/srv/app" }));
    });
    await waitFor(() => assert.ok(view.getByTestId("fox-settings-root")));

    await act(async () => {
      fireEvent.click(view.getByTestId("fox-tab-automation"));
    });
    await waitFor(() => assert.ok(view.getByRole("group", { name: "Daily proactive digest cap" })));

    const capGroup = view.getByRole("group", { name: "Daily proactive digest cap" });
    await act(async () => {
      fireEvent.click(within(capGroup).getByRole("button", { name: "5" }));
    });
    await settle();

    assert.deepEqual(patches, [{ attention: { dailyProactiveCap: 5 } }]);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});
