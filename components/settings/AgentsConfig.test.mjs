import "../../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { act, createElement } from "react";

const { cleanup, fireEvent, render, screen, waitFor, within } = await import("@testing-library/react/pure.js");
const helpers = await import("../../lib/agents-editor-helpers.ts");
const { AgentsConfig } = await import("../AgentsConfig.tsx");

afterEach(cleanup);

test("agents-editor helpers validate names, manage token lists, and serialize spawns modes", () => {
  assert.equal(helpers.validateAgentDraftName(""), "required");
  assert.equal(helpers.validateAgentDraftName("bad name!"), "pattern");
  assert.equal(helpers.validateAgentDraftName("main"), "reserved");
  assert.equal(helpers.validateAgentDraftName("Sub"), "reserved");
  assert.equal(helpers.validateAgentDraftName("code-auditor"), null);

  assert.deepEqual(helpers.toggleToken(["read", "grep"], "grep"), ["read"]);
  assert.deepEqual(helpers.toggleToken(["read"], "bash"), ["read", "bash"]);
  assert.deepEqual(helpers.addToken(["@slow"], "anthropic/claude-opus, @slow, @smol"), [
    "@slow",
    "anthropic/claude-opus",
    "@smol",
  ]);

  assert.deepEqual(helpers.parseSpawnsField(undefined), { mode: "none", names: [] });
  assert.deepEqual(helpers.parseSpawnsField("*"), { mode: "all", names: [] });
  assert.deepEqual(helpers.parseSpawnsField(["scout", "reviewer"]), {
    mode: "specific",
    names: ["scout", "reviewer"],
  });

  assert.equal(helpers.serializeSpawnsField("none", ["scout"]), undefined);
  assert.equal(helpers.serializeSpawnsField("all", []), "*");
  assert.deepEqual(helpers.serializeSpawnsField("specific", ["scout"]), ["scout"]);
  assert.equal(helpers.serializeSpawnsField("specific", []), undefined);
});

function makeAgentsFixture() {
  return [
    {
      name: "reviewer",
      description: "Code review specialist",
      model: ["@slow"],
      tools: ["read", "grep"],
      thinkingLevel: "high",
      source: "bundled",
      scope: "bundled",
      filePath: "/tmp/bundled/reviewer.md",
      valid: true,
      enabled: true,
      body: "Review code carefully.",
    },
    {
      name: "custom-auditor",
      description: "Custom security auditor",
      model: ["@smol"],
      tools: ["read", "bash"],
      spawns: ["reviewer"],
      thinkingLevel: "medium",
      blocking: false,
      source: "user",
      scope: "user",
      filePath: "/home/dev/.omp/agent/agents/custom-auditor.md",
      valid: true,
      enabled: true,
      body: "Audit carefully.",
    },
  ];
}

test("AgentsConfig filters by scope pill, builds structured save payloads, and confirms delete", async () => {
  const originalFetch = globalThis.fetch;
  let agentsState = makeAgentsFixture();
  const postCalls = [];
  const deleteCalls = [];

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("/api/models")) {
      return Response.json({
        modelList: [
          { provider: "anthropic", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
        ],
      });
    }
    if (u.startsWith("/api/agents") && (!init.method || init.method === "GET")) {
      return Response.json({ agents: agentsState });
    }
    if (u === "/api/agents" && init.method === "POST") {
      const payload = JSON.parse(String(init.body ?? "{}"));
      postCalls.push(payload);
      return Response.json({ success: true });
    }
    if (u === "/api/agents" && init.method === "DELETE") {
      const payload = JSON.parse(String(init.body ?? "{}"));
      deleteCalls.push(payload);
      agentsState = agentsState.filter((a) => a.name !== payload.name);
      return Response.json({ success: true });
    }
    throw new Error(`Unexpected fetch: ${init.method ?? "GET"} ${u}`);
  };

  try {
    const view = render(createElement(AgentsConfig, { cwd: "/work/repo" }));

    await waitFor(() => {
      assert.ok(within(view.container).getByRole("button", { name: /Remove model @slow/ }));
    });

    // Switch scope filter pill to bundled -> hides custom-auditor in roster.
    await act(async () => {
      fireEvent.click(within(view.container).getByRole("button", { name: "bundled (1)" }));
    });
    const listCard = view.container.querySelector(".agents-list-card");
    assert.ok(within(listCard).getByText("reviewer"));
    assert.equal(within(listCard).queryByText("custom-auditor"), null);

    // Click bundled reviewer -> shows .agents-bundled-banner and "Save copy" CTA.
    await act(async () => {
      fireEvent.click(within(listCard).getByText("reviewer"));
    });
    assert.ok(view.container.querySelector(".agents-bundled-banner"));
    assert.ok(within(view.container).getByRole("button", { name: "Save copy" }));

    // Switch back to All and select custom-auditor for structured edits.
    await act(async () => {
      fireEvent.click(within(view.container).getByRole("button", { name: "All (2)" }));
    });
    await act(async () => {
      fireEvent.click(within(listCard).getByText("custom-auditor"));
    });

    // Replace @smol with @advisor via chip remove + custom token input.
    await act(async () => {
      fireEvent.click(within(view.container).getByRole("button", { name: "Remove model @smol" }));
    });
    const modelDraftInput = within(view.container).getByPlaceholderText("custom model or @role");
    await act(async () => {
      fireEvent.change(modelDraftInput, { target: { value: "@advisor" } });
      fireEvent.click(within(view.container).getByRole("button", { name: "Add model token" }));
    });

    // Apply Read-only tools preset.
    await act(async () => {
      fireEvent.click(within(view.container).getByRole("button", { name: "Read-only" }));
    });

    // Switch Subagent spawning to Any (*).
    await act(async () => {
      fireEvent.click(within(view.container).getByRole("button", { name: "Any (*)" }));
    });

    // Flip Blocking toggle inside Advanced OMP behavior.
    await act(async () => {
      fireEvent.click(within(view.container).getByRole("switch", { name: "Blocking" }));
    });

    // Save structured agent.
    await act(async () => {
      fireEvent.click(within(view.container).getByRole("button", { name: "Save" }));
    });

    await waitFor(() => {
      assert.equal(postCalls.length, 1);
    });
    assert.deepEqual(postCalls[0].agent.model, ["@advisor"]);
    assert.deepEqual(postCalls[0].agent.tools, helpers.TOOL_PRESETS.readonly);
    assert.equal(postCalls[0].agent.spawns, "*");
    assert.equal(postCalls[0].agent.blocking, true);

    // Delete must go through ConfirmDialog before DELETE fires (wait until post-save reload finishes).
    const removeBtn = within(view.container).getByRole("button", { name: "Remove" });
    await waitFor(() => {
      assert.equal(removeBtn.disabled, false);
    });
    await act(async () => {
      fireEvent.click(removeBtn);
    });
    assert.equal(deleteCalls.length, 0);

    const dialog = await screen.findByRole("dialog");
    assert.ok(within(dialog).getByText("Remove agent custom-auditor?"));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    });

    await waitFor(() => {
      assert.equal(deleteCalls.length, 1);
    });
    assert.equal(deleteCalls[0].name, "custom-auditor");
    assert.equal(deleteCalls[0].scope, "user");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
