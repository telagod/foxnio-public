import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";

const { cleanup, fireEvent, render, waitFor, within } = await import("@testing-library/react/pure.js");
const { SkillsConfig } = await import("./SkillsConfig.tsx");

const noop = () => {};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 25)));

test("SkillsConfig multi-tier filter, conditional trigger editor save, simulator, and curated catalog work end-to-end", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];

  const mockSkills = [
    {
      name: "project-cutover",
      description: "Cutover workflow",
      filePath: "/work/repo/.omp/skills/project-cutover/SKILL.md",
      baseDir: "/work/repo/.omp/skills/project-cutover",
      disableModelInvocation: true,
      activationMode: "conditional",
      tier: "project",
      overridesGlobal: true,
      triggerEnabled: true,
      trigger: { keywords: ["cutover"], globs: ["**/tauri.conf.json"] },
      syncedRulePath: "/work/repo/.omp/rules/foxnio-skill--project-cutover.md",
      sourceInfo: { source: ".omp", scope: "project" },
      togglable: true,
    },
    {
      name: "global-verify",
      description: "Always verify cleanly",
      filePath: "/home/dev/.omp/agent/skills/global-verify/SKILL.md",
      baseDir: "/home/dev/.omp/agent/skills/global-verify",
      disableModelInvocation: false,
      activationMode: "always",
      tier: "global",
      sourceInfo: { source: ".omp", scope: "user" },
      togglable: true,
    },
  ];

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    requests.push({ url: u, method, body });

    if (u.startsWith("/api/skills/audit")) {
      return Response.json({
        totalSkills: 2,
        editableCount: 2,
        healthyCount: 2,
        needsPolishCount: 0,
        fragmentedOrMemoryCount: 0,
        overlapClusterCount: 0,
        entries: [],
      });
    }
    if (u.startsWith("/api/skills/simulate")) {
      return Response.json({
        recalled: [
          {
            name: "project-cutover",
            description: "Cutover workflow",
            tier: "project",
            filePath: mockSkills[0].filePath,
            reasons: ["keyword: cutover", "glob: **/tauri.conf.json"],
            score: 6,
          },
        ],
        summary: { total: 2, always: 1, conditional: 1, manual: 0 },
      });
    }
    if (u.startsWith("/api/skills/catalog") && method === "GET") {
      return Response.json({
        presets: [
          {
            id: "systematic-debugging",
            slug: "systematic-debugging",
            name: "Systematic Debugging",
            ecosystem: "superpowers",
            category: "debugging",
            summary: "Root-cause first debugging workflow",
            recommendedScope: "global",
            recommendedMode: "conditional",
            defaultTrigger: { keywords: ["bug", "debug"] },
            installedScopes: [],
          },
        ],
        localImports: [],
      });
    }
    if (u.startsWith("/api/skills/catalog") && method === "POST") {
      return Response.json({ success: true, filePath: "/home/dev/.omp/agent/skills/systematic-debugging/SKILL.md" });
    }
    if (u.startsWith("/api/skills") && method === "PATCH") {
      return Response.json({
        success: true,
        disableModelInvocation: body?.activationMode !== "always",
        activationMode: body?.activationMode ?? "conditional",
        trigger: body?.trigger,
        triggerEnabled: body?.activationMode === "conditional",
        syncedRulePath: "/work/repo/.omp/rules/foxnio-skill--project-cutover.md",
      });
    }
    if (u.startsWith("/api/skills")) {
      return Response.json({ skills: mockSkills });
    }
    return Response.json({});
  };

  try {
    let view;
    await act(async () => {
      view = render(createElement(SkillsConfig, { embedded: true, cwd: "/work/repo", onClose: noop }));
    });
    await settle();

    const queries = within(view.container);
    // Budget strip shows 1 always, 1 conditional, 0 manual.
    assert.ok(queries.getByText(/Always: 1 · Conditional: 1/));
    // Project skill shows override badge and conditional editor opens immediately.
    assert.ok(queries.getByTestId("skill-trigger-editor"));

    // Filter to Global -> project-cutover hides from rail.
    const tierBar = view.container.querySelector(".skill-tier-bar");
    const filterGroup = within(tierBar).getByRole("group");
    await act(async () => {
      fireEvent.click(within(filterGroup).getByRole("button", { name: "Global" }));
    });
    const rail = view.container.querySelector(".ext-workbench-rail");
    assert.equal(within(rail).queryByText("project-cutover"), null);
    assert.ok(within(rail).getByText("global-verify"));

    // Switch back to All and edit conditional keywords + save.
    await act(async () => {
      fireEvent.click(within(filterGroup).getByRole("button", { name: "All" }));
    });
    await act(async () => {
      fireEvent.click(within(rail).getByText("project-cutover"));
    });
    const kwInput = queries.getByLabelText("Keywords / Phrases");
    await act(async () => {
      fireEvent.change(kwInput, { target: { value: "cutover, systemd-run" } });
    });
    await act(async () => {
      fireEvent.click(queries.getByTestId("skill-save-triggers-btn"));
    });
    await waitFor(() =>
      assert.equal(
        requests.some(
          (r) =>
            r.method === "PATCH" &&
            r.body?.activationMode === "conditional" &&
            r.body?.trigger?.keywords?.includes("systemd-run"),
        ),
        true,
      ),
    );

    // Open Test Recall simulator and run dry-run.
    await act(async () => {
      fireEvent.click(queries.getByTestId("skills-test-recall-btn"));
    });
    assert.ok(queries.getByTestId("skills-recall-simulator"));
    await act(async () => {
      fireEvent.change(queries.getByLabelText("Test Prompt / Snippet"), {
        target: { value: "cutover tauri.conf.json" },
      });
    });
    await act(async () => {
      fireEvent.click(queries.getByTestId("skills-simulate-run-btn"));
    });
    await settle();
    assert.ok(queries.getByText("keyword: cutover"));
    assert.ok(queries.getByText("glob: **/tauri.conf.json"));

    // Open Add Skill -> Curated Packs -> install preset.
    await act(async () => {
      fireEvent.click(queries.getByTestId("skills-add-btn"));
    });
    await settle();
    assert.ok(queries.getByTestId("skills-curated-list"));
    await act(async () => {
      fireEvent.click(within(queries.getByTestId("skills-curated-list")).getByRole("button", { name: "Install" }));
    });
    await waitFor(() =>
      assert.equal(
        requests.some(
          (r) =>
            r.url === "/api/skills/catalog" &&
            r.method === "POST" &&
            r.body?.action === "install_preset" &&
            r.body?.presetId === "systematic-debugging",
        ),
        true,
      ),
    );
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});
