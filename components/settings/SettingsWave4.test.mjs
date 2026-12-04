import "../../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";

const { cleanup, fireEvent, render, waitFor, within } = await import("@testing-library/react/pure.js");
const { SettingsConfig } = await import("../SettingsConfig.tsx");
const { SkillsConfig } = await import("../SkillsConfig.tsx");
const { PluginsConfig } = await import("../PluginsConfig.tsx");
const { AgentsConfig } = await import("../AgentsConfig.tsx");

const noop = () => {};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 25)));

const baseSettingsProps = {
  activeTab: "mcp",
  modal: true,
  toolCallsDefaultCollapsed: false, onToolCallsDefaultCollapsedChange: noop,
  hideToolActivity: false, onHideToolActivityChange: noop,
  expandThinkingByDefault: false, onExpandThinkingByDefaultChange: noop, onHideThinkingBlockChange: noop,
  providerUsageVisible: false, onProviderUsageVisibleChange: noop,
  scopeNativeSelectAll: false, onScopeNativeSelectAllChange: noop,
  openUrlAutomatically: false, onOpenUrlAutomaticallyChange: noop,
  cwd: "/work/repo", remoteHost: false, cluster: false, sessionId: null,
  onModelsSaved: noop, onPluginsReloaded: noop,
  appUpdate: null, onRefreshAppUpdate: async () => null,
  onRequestAppUpdate: noop, onSelectTab: noop, onClose: noop,
};

test("SettingsConfig Extensions & Tools renders sub-nav segmented bar, MCP Options group, and reachable Plugins without cwd", async () => {
  const originalFetch = globalThis.fetch;
  const selectedTabs = [];

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/api/omp-settings")) {
      return Response.json({
        settings: { mcp: { enableProjectConfig: true, renderMarkdownResults: true, notifications: false } },
      });
    }
    if (u.startsWith("/api/mcp")) return Response.json({ servers: [], inventory: [] });
    if (u.startsWith("/api/skills")) return Response.json({ skills: [] });
    if (u.startsWith("/api/plugins")) {
      return Response.json({ packages: [], totals: { extensions: 0, skills: 0, prompts: 0, themes: 0 }, diagnostics: [] });
    }
    return Response.json({});
  };

  try {
    let view;
    await act(async () => {
      view = render(createElement(SettingsConfig, {
        ...baseSettingsProps,
        activeTab: "mcp",
        onSelectTab: (tab) => selectedTabs.push(tab),
      }));
    });
    await settle();

    const queries = within(view.container);
    assert.ok(queries.getByRole("heading", { name: "Extensions & Tools" }));

    const subNav = queries.getByRole("group", { name: "Extensions & Tools" });
    const mcpBtn = within(subNav).getByRole("button", { name: "MCP Servers" });
    const skillsBtn = within(subNav).getByRole("button", { name: "Skills" });
    const pluginsBtn = within(subNav).getByRole("button", { name: "Plugins" });
    assert.equal(mcpBtn.getAttribute("aria-pressed"), "true");

    assert.ok(queries.getByRole("heading", { name: "OMP MCP Options" }));
    assert.ok(queries.getByRole("switch", { name: "Load Project MCP Servers" }));
    assert.ok(queries.getByRole("switch", { name: "Render MCP Markdown" }));
    assert.ok(queries.getByRole("switch", { name: "MCP Resource Updates" }));

    await act(async () => { fireEvent.click(skillsBtn); });
    await act(async () => { fireEvent.click(pluginsBtn); });
    assert.deepEqual(selectedTabs, ["skills", "plugins"]);

    await act(async () => {
      view.rerender(createElement(SettingsConfig, {
        ...baseSettingsProps,
        cwd: null,
        activeTab: "plugins",
        onSelectTab: (tab) => selectedTabs.push(tab),
      }));
    });
    await settle();

    assert.ok(view.container.querySelector("#settings-panel-plugins"));
    assert.ok(queries.getByRole("textbox", { name: "Source" }));
    assert.equal(queries.queryByRole("button", { name: "Close" }), null);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});

test("SkillsConfig embedded renders ext-toolbar summary, filters rail, toggles via ToggleSwitch, and omits modal Close", async () => {
  const originalFetch = globalThis.fetch;
  const patches = [];

  const initialSkills = [
    {
      name: "alpha-skill",
      description: "First skill",
      filePath: "/home/dev/.agents/skills/alpha/SKILL.md",
      sourceInfo: { source: "user", scope: "user" },
      disableModelInvocation: false,
      togglable: true,
    },
    {
      name: "beta-skill",
      description: "Dormant skill",
      filePath: "/home/dev/.agents/skills/beta/SKILL.md",
      sourceInfo: { source: "user", scope: "user" },
      disableModelInvocation: true,
      togglable: true,
    },
  ];

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("/api/skills") && init.method === "PATCH") {
      const body = JSON.parse(init.body);
      patches.push(body);
      return Response.json({ success: true });
    }
    if (u.startsWith("/api/skills")) return Response.json({ skills: initialSkills });
    return Response.json({});
  };

  try {
    let view;
    await act(async () => {
      view = render(createElement(SkillsConfig, { embedded: true, cwd: "/work/repo", onClose: noop }));
    });
    await settle();

    const queries = within(view.container);
    assert.ok(view.container.querySelector(".ext-toolbar"));
    assert.ok(queries.getByText("1/2 active"));
    assert.equal(queries.queryByRole("button", { name: "Close" }), null);

    const toggle = queries.getByRole("switch", { name: "alpha-skill" });
    assert.equal(toggle.getAttribute("aria-checked"), "true");
    await act(async () => { fireEvent.click(toggle); });
    await waitFor(() => assert.equal(patches.length, 1));
    assert.deepEqual(patches[0], {
      filePath: "/home/dev/.agents/skills/alpha/SKILL.md",
      disableModelInvocation: true,
      cwd: "/work/repo",
    });

    const filterInput = queries.getByRole("textbox", { name: "Filter installed skills…" });
    await act(async () => { fireEvent.change(filterInput, { target: { value: "beta" } }); });
    const rail = view.container.querySelector(".ext-workbench-rail");
    assert.ok(within(rail).getByText("beta-skill"));
    assert.equal(within(rail).queryByText("alpha-skill"), null);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});

test("PluginsConfig embedded renders ext-workbench, PackageDetail resources, ToggleSwitch, and omits modal Close", async () => {
  const originalFetch = globalThis.fetch;

  const pkg = {
    source: "npm:@foxnio/demo-plugin",
    scope: "global",
    status: "loaded",
    disabled: false,
    filtered: false,
    version: "1.2.3",
    packageName: "@foxnio/demo-plugin",
    installedPath: "/home/dev/.omp/plugins/demo",
    counts: { extensions: 1, skills: 1, prompts: 0, themes: 0 },
    resources: [
      { kind: "extension", name: "demo-ext", path: "/home/dev/.omp/plugins/demo/ext.ts", relativePath: "ext.ts" },
      { kind: "skill", name: "demo-skill", path: "/home/dev/.omp/plugins/demo/skills/demo/SKILL.md", relativePath: "skills/demo/SKILL.md" },
    ],
  };

  globalThis.fetch = async (url) => {
    if (String(url).startsWith("/api/plugins")) {
      return Response.json({
        packages: [pkg],
        totals: { extensions: 1, skills: 1, prompts: 0, themes: 0 },
        diagnostics: [],
      });
    }
    return Response.json({});
  };

  try {
    let view;
    await act(async () => {
      view = render(createElement(PluginsConfig, {
        embedded: true,
        cwd: "/work/repo",
        sessionId: "sess-1",
        onClose: noop,
      }));
    });
    await settle();

    const queries = within(view.container);
    assert.ok(view.container.querySelector(".ext-toolbar"));
    assert.ok(view.container.querySelector(".ext-workbench-grid"));
    assert.ok(queries.getByRole("heading", { name: "npm:@foxnio/demo-plugin" }));
    assert.ok(queries.getByText("demo-ext"));
    assert.ok(queries.getByText("demo-skill"));
    assert.ok(queries.getByRole("switch", { name: "Disable package" }));
    assert.equal(queries.queryByRole("button", { name: "Close" }), null);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});

test("AgentsConfig renders ext-toolbar, master-detail workbench, 2 form grids, bundled notice, and search filter", async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => Response.json({
    agents: [
      {
        name: "reviewer",
        description: "Reviews code carefully",
        model: ["@slow"],
        tools: ["read", "grep"],
        source: "bundled",
        scope: "bundled",
        filePath: "/tmp/bundled/reviewer.md",
        valid: true,
        enabled: true,
        body: "Review carefully.",
      },
      {
        name: "designer",
        description: "Implements UI components",
        model: ["@fast"],
        tools: ["read", "edit"],
        source: "user",
        scope: "user",
        filePath: "/home/dev/.omp/agent/agents/designer.md",
        valid: true,
        enabled: true,
        body: "Design cleanly.",
      },
    ],
  });

  try {
    let view;
    await act(async () => {
      view = render(createElement(AgentsConfig, { cwd: "/work/repo" }));
    });
    await settle();

    const queries = within(view.container);
    assert.ok(view.container.querySelector(".ext-toolbar"));
    assert.ok(view.container.querySelector(".agents-master-detail"));
    assert.ok(view.container.querySelector(".agents-list-card"));
    assert.equal(view.container.querySelectorAll(".agents-form-grid").length, 2);
    assert.ok(view.container.querySelector(".agents-bundled-banner"));

    const search = queries.getByRole("textbox", { name: "Filter agents" });
    await act(async () => { fireEvent.change(search, { target: { value: "designer" } }); });
    const listCard = view.container.querySelector(".agents-list-card");
    assert.ok(within(listCard).getByText("designer"));
    assert.equal(within(listCard).queryByText("reviewer"), null);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});

test("SkillsConfig surfaces skill audit summary pill, detail health card, and Organize Skills shortcut to FOX tab", async () => {
  const originalFetch = globalThis.fetch;
  const posts = [];
  const selectedTabs = [];

  globalThis.fetch = async (url, init = {}) => {
    const reqUrl = String(url);
    const method = init?.method ?? "GET";
    if (method === "POST") {
      posts.push({ reqUrl, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
      return Response.json({ job: { id: "distill-sk", status: "running" } }, { status: 202 });
    }
    if (reqUrl.startsWith("/api/skills/audit")) {
      return Response.json({
        totalSkills: 1,
        editableCount: 1,
        healthyCount: 0,
        needsPolishCount: 0,
        fragmentedOrMemoryCount: 1,
        overlapClusterCount: 0,
        entries: [
          {
            slug: "short-memo",
            name: "short-memo",
            filePath: "/home/dev/.omp/agent/skills/short-memo/SKILL.md",
            editable: true,
            score: 40,
            health: "fragmented_or_memory",
            issues: [
              { code: "too_short_like_memory", severity: "warning", detail: "120 chars" },
              { code: "missing_workflow_structure", severity: "warning" },
            ],
          },
        ],
      });
    }
    if (reqUrl.startsWith("/api/skills")) {
      return Response.json({
        skills: [
          {
            name: "short-memo",
            description: "Quick rule",
            filePath: "/home/dev/.omp/agent/skills/short-memo/SKILL.md",
            baseDir: "/home/dev/.omp/agent/skills/short-memo",
            disableModelInvocation: false,
            sourceInfo: { source: ".omp", scope: "user" },
            togglable: true,
          },
        ],
      });
    }
    return Response.json({});
  };

  try {
    let view;
    await act(async () => {
      view = render(createElement(SkillsConfig, {
        embedded: true,
        cwd: "/work/repo",
        onClose: noop,
        onSelectTab: (tab) => selectedTabs.push(tab),
      }));
    });
    await settle();

    const queries = within(view.container);
    assert.ok(queries.getByTestId("skills-audit-summary-pill"));
    assert.ok(queries.getByTestId("skill-audit-card"));
    assert.ok((queries.getByTestId("skill-audit-card").textContent ?? "").includes("40/100"));

    const organizeBtn = queries.getByTestId("skills-audit-organize-btn");
    await act(async () => {
      fireEvent.click(organizeBtn);
    });
    assert.equal(posts.some((p) => p.reqUrl === "/api/omp-memory/distill" && p.body?.focus === "skill_audit"), true);
    assert.deepEqual(selectedTabs, ["fox"]);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});
