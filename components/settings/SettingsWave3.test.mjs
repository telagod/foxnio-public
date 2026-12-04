import "../../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";

const { cleanup, fireEvent, render, waitFor, within } = await import("@testing-library/react/pure.js");
const { HostsConfig } = await import("../HostsConfig.tsx");
const { UsageConfig } = await import("../UsageConfig.tsx");
const { ModelsConfig } = await import("../ModelsConfig.tsx");

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 25)));

test("HostsConfig renders unified header, cluster bar, hairline host setting rows, and HostUpdates", async () => {
  const originalWorker = globalThis.Worker;
  const originalFetch = globalThis.fetch;
  const workers = [];
  class FakeWorker {
    onmessage = null;
    onerror = null;
    posted = [];
    constructor() { workers.push(this); }
    postMessage(message) { this.posted.push(message); }
  }

  globalThis.Worker = FakeWorker;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === "/api/hosts" && (!init.method || init.method === "GET")) {
      return Response.json({
        hosts: [],
        pools: [
          {
            id: "pool-1",
            label: "Studio Cluster",
            enabled: true,
            members: [
              { hostId: "local", projectsRoot: "/srv/local", provisioned: true, draining: false },
              { hostId: "h1", projectsRoot: "/srv/h1", provisioned: true, draining: false },
            ],
            projects: [],
          },
        ],
      });
    }
    if (u.includes("/updates")) {
      return Response.json({
        ompweb: { currentVersion: "0.7.4", availableVersion: null, updateAvailable: false, canUpdate: false, blockedReason: null, updateCommand: "", installMethod: "npm", protocolVersion: 12 },
        omp: { currentVersion: "18.20.0" },
        operation: null,
      });
    }
    return Response.json({});
  };

  try {
    let view;
    await act(async () => {
      view = render(createElement(HostsConfig));
    });
    await waitFor(() => assert.ok(workers[0]?.posted.some((m) => m.op === "open" && m.channel.kind === "hosts")));
    const { id } = workers[0].posted.findLast((m) => m.op === "open" && m.channel.kind === "hosts");
    const hostsPayload = [
      { id: "local", label: "", status: "online", ompVersion: "omp/18.20.0", platform: "linux", hostVersion: 12, serverVersion: 12, lastSeenAt: null, workspaceOps: ["gitOrigins"] },
      { id: "h1", label: "Workstation", status: "online", ompVersion: "omp/18.20.0", platform: "darwin", hostVersion: 12, serverVersion: 12, lastSeenAt: null, workspaceOps: ["gitOrigins"], allowAgentStart: true, shareCredentials: false },
    ];
    await act(async () => {
      workers[0].onmessage({ data: { id, type: "message", data: JSON.stringify({ hosts: hostsPayload }) } });
    });
    await settle();

    const queries = within(view.container);
    assert.ok(queries.getByRole("heading", { name: "Linked hosts" }));
    assert.ok(queries.getByRole("button", { name: "Add host" }));
    assert.ok(view.container.querySelector(".hosts-cluster-bar"));
    assert.ok(queries.getByText("Cluster: Studio Cluster"));
    assert.ok(queries.getByRole("button", { name: "Rename cluster" }));

    const workstationCard = queries.getByRole("button", { name: "Rename Workstation" }).closest("li");
    assert.ok(workstationCard?.classList.contains("hosts-card"));
    assert.ok(workstationCard?.querySelector(".hosts-card-settings"));
    assert.ok(workstationCard?.querySelector(".host-updates-panel"));

    const clusterToggle = within(workstationCard).getByRole("switch", { name: "Workstation is in the cluster" });
    assert.equal(clusterToggle.getAttribute("aria-checked"), "true");
    assert.ok(within(workstationCard).getByRole("switch", { name: "Agents can start sessions on Workstation without asking" }));
    const shareToggle = within(workstationCard).getByRole("switch", { name: "Use this server's provider logins on Workstation" });
    assert.equal(shareToggle.disabled, true);
    assert.ok(shareToggle.getAttribute("aria-describedby"));
  } finally {
    cleanup();
    globalThis.Worker = originalWorker;
    globalThis.fetch = originalFetch;
  }
});

test("UsageConfig renders unified header, SettingsSegmented bars, 5 KPI cards, and SettingsStatusStrip on error", async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;

  const baseReport = {
    summary: {
      totalCost: 12.5,
      totalTokens: 150000,
      inputTokens: 100000,
      outputTokens: 50000,
      reasoningTokens: 5000,
      cacheReadTokens: 40000,
      cacheWriteTokens: 2000,
      cachePercentage: 40,
      cacheSavings: 3.2,
      tokensPerActiveDay: 50000,
      costQuality: { providerReported: 85, modelPriced: 15, unpriced: 0 },
    },
    scanInfo: { transcriptsScanned: 4, transcriptsOutsideWindow: 0, usageRecordsCount: 12, durationSeconds: 0.2 },
    providers: [
      { provider: "anthropic", name: "Anthropic", color: "#d97706", cost: 10, tokens: 120000, share: 80 },
      { provider: "openai", name: "OpenAI", color: "#10b981", cost: 2.5, tokens: 30000, share: 20 },
    ],
    modelBreakdown: [{ provider: "anthropic", model: "claude-sonnet-4", cost: 10, share: 80, tokens: 120000 }],
    dayBreakdown: [{ date: "2026-12-03", label: "Dec 3", cost: 12.5, share: 100, tokens: 150000 }],
    projectBreakdown: [{ hostId: "local", hostLabel: "", project: "/srv/app", projectName: "app", cost: 12.5, tokens: 150000, share: 100, sessionsCount: 2 }],
    hostBreakdown: [
      { hostId: "local", label: "", state: "current", syncedAt: null, cost: 10, tokens: 120000, share: 80, sessionsCount: 1 },
      { hostId: "h1", label: "Laptop", state: "current", syncedAt: 1000, cost: 2.5, tokens: 30000, share: 20, sessionsCount: 1 },
    ],
    timeSeries: [
      { label: "Dec 2", totalCost: 4.5, totalTokens: 50000, byProvider: { anthropic: { cost: 4.5, tokens: 50000 } } },
      { label: "Dec 3", totalCost: 8.0, totalTokens: 100000, byProvider: { anthropic: { cost: 5.5, tokens: 70000 }, openai: { cost: 2.5, tokens: 30000 } } },
    ],
  };

  globalThis.fetch = async (url) => {
    if (String(url).startsWith("/api/usage")) {
      callCount += 1;
      if (callCount >= 2) {
        return new Response("", { status: 503, statusText: "Service Unavailable" });
      }
      return Response.json(baseReport);
    }
    return Response.json({});
  };

  try {
    let view;
    await act(async () => {
      view = render(createElement(UsageConfig));
    });
    await settle();

    const queries = within(view.container);
    assert.ok(queries.getByRole("heading", { name: "Usage" }));
    assert.equal(view.container.querySelectorAll(".usage-kpi-card").length, 5);
    assert.ok(queries.getByRole("button", { name: "Daily" }));
    assert.ok(queries.getByRole("button", { name: "Monthly" }));
    assert.ok(queries.getByRole("button", { name: "Projects" }));
    assert.ok(queries.getByRole("button", { name: "COST" }));
    assert.ok(queries.getByRole("button", { name: "TOKENS" }));
    assert.ok(queries.getByRole("button", { name: "Bars" }));
    assert.ok(queries.getByRole("button", { name: "Trend" }));
    assert.ok(queries.getByRole("button", { name: "MODEL" }));
    assert.ok(queries.getByRole("button", { name: "HOST" }));

    // 1:1 non-warped SVG (preserveAspectRatio is never "none")
    const svg = view.container.querySelector(".usage-chart-svg");
    assert.ok(svg);
    assert.notEqual(svg.getAttribute("preserveAspectRatio"), "none");

    // Switching to Trend renders smooth spline path
    fireEvent.click(queries.getByRole("button", { name: "Trend" }));
    assert.ok(view.container.querySelector(".usage-chart-svg path"));

    // Clicking Anthropic provider chip highlights/filters model breakdown cleanly
    const anthropicChip = view.container.querySelector(".usage-provider-chip");
    assert.ok(anthropicChip);
    fireEvent.click(anthropicChip);
    assert.equal(queries.getByRole("button", { name: "Show all providers" }).textContent.includes("Show all providers"), true);

    // Switching to Projects granularity switches table view with zero extra network call
    const callsBeforeProjects = callCount;
    fireEvent.click(queries.getByRole("button", { name: "Projects" }));
    assert.equal(callCount, callsBeforeProjects, "switching Daily -> Projects uses existing daily report");
    assert.equal(queries.getByRole("button", { name: "PROJECT" }).getAttribute("aria-pressed"), "true");

    await act(async () => {
      fireEvent.click(queries.getByRole("button", { name: "Refresh usage data" }));
    });
    await settle();

    assert.equal(queries.getByRole("alert").textContent, "Could not load usage data: Failed to fetch usage: Service Unavailable");
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});

test("ModelsConfig renders 3 single-level segments, unified hairline Providers screen, Models & Roles, and Defaults & Advanced", async () => {
  const originalFetch = globalThis.fetch;
  let envVarsClicked = 0;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === "/api/models-config") return Response.json({ providers: {} });
    if (u === "/api/auth/providers") {
      return Response.json({
        providers: [{ id: "anthropic", name: "Anthropic", usesCallbackServer: false, loggedIn: true }],
      });
    }
    if (u === "/api/auth/all-providers") {
      return Response.json({
        providers: [{ id: "openai", displayName: "OpenAI", configured: true, modelCount: 2 }],
      });
    }
    if (u.startsWith("/api/auth/accounts/")) return Response.json({ supported: true, accounts: [] });
    if (u.startsWith("/api/provider-usage")) return Response.json({ reports: [] });
    if (u === "/api/models") {
      return Response.json({
        modelList: [
          { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", thinkingLevels: ["low", "high"], supportsVision: true },
          { provider: "openai", id: "gpt-4o", name: "GPT-4o", supportsVision: true },
          { provider: "openai", id: "gpt-4o-mini", name: "GPT-4o mini" },
        ],
        connectedProviders: [],
      });
    }
    if (u === "/api/model-roles") return Response.json({ roles: {} });
    if (u === "/api/omp-settings") return Response.json({ settings: { advisor: { enabled: true }, defaultThinkingLevel: "high" } });
    return Response.json({});
  };

  try {
    let view;
    await act(async () => {
      view = render(createElement(ModelsConfig, {
        embedded: true,
        onClose: () => {},
        onOpenEnvVars: () => { envVarsClicked += 1; },
      }));
    });
    await settle();

    const queries = within(view.container);
    const providersTabBtn = queries.getByRole("button", { name: /Providers & Keys/ });
    const rolesTabBtn = queries.getByRole("button", { name: /Models & Roles/ });
    const defaultsTabBtn = queries.getByRole("button", { name: /Defaults & Advanced/ });

    assert.equal(providersTabBtn.getAttribute("aria-pressed"), "true");
    assert.ok(view.container.querySelector(".providers-topbar"));
    assert.equal(view.container.querySelector(".providers-subnav-pills"), null, "no 3rd-level nested subnav pills");

    // Unified Providers & Keys screen shows OAuth inline row, read-only Env key badge, Custom Providers, and env-vars shortcut
    assert.ok(queries.getByRole("heading", { name: "Accounts & Environment Keys" }));
    assert.ok(queries.getByText("Env / System key · 2 models"));
    assert.equal(queries.queryByRole("button", { name: "Manage" }), null, "read-only env keys have no dead-end Manage button");
    assert.ok(view.container.querySelector(".providers-custom-header"));
    assert.ok(queries.getByRole("button", { name: "Add custom provider" }));

    // Expand OAuth row inline
    const configureBtn = queries.getByRole("button", { name: "Configure" });
    await act(async () => { fireEvent.click(configureBtn); });
    await settle();
    assert.ok(view.container.querySelector(".provider-row-drawer"));
    assert.ok(queries.getByRole("button", { name: "Close" }));

    // Footnote link jumps to env vars
    fireEvent.click(queries.getByRole("button", { name: "Configure OMP env vars →" }));
    assert.equal(envVarsClicked, 1);

    // Switch to Models & Roles: renders ModelRolesPanel (with Advisor toggle) + ComposerModelPickerPanel together
    await act(async () => { fireEvent.click(rolesTabBtn); });
    await settle();
    assert.equal(rolesTabBtn.getAttribute("aria-pressed"), "true");
    assert.ok(queries.getByRole("switch", { name: "Enable Advisor" }));
    assert.ok(view.container.querySelector(".cmp-workbench"));

    // Switch to Defaults & Advanced: renders ModelDefaultsPage + collapsible Native OMP Registry
    await act(async () => { fireEvent.click(defaultsTabBtn); });
    await settle();
    assert.equal(defaultsTabBtn.getAttribute("aria-pressed"), "true");
    assert.ok(queries.getByRole("group", { name: "Reasoning" }));
    assert.ok(queries.getByText("Advanced · Native OMP model registry overrides"));
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});
