import "../../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { act, createElement, useState } from "react";

const { cleanup, fireEvent, render, screen, waitFor, within } = await import("@testing-library/react/pure.js");
const { default: userEvent } = await import("@testing-library/user-event");
const helpers = await import("../../lib/model-roles-helpers.ts");
const { ComposerModelPickerPanel } = await import("./ComposerModelPickerPanel.tsx");
const { ModelRolesPanel } = await import("./ModelRolesPanel.tsx");
const { ModelPickerPanel } = await import("../ChatInput-model-picker.tsx");

afterEach(cleanup);

function makeLargeModelsFixture() {
  const models = [
    {
      provider: "anthropic",
      id: "claude-sonnet-4-5",
      name: "Claude Sonnet 4.5",
      input: ["text", "image"],
      supportsVision: true,
      thinkingLevels: ["off", "low", "medium", "high"],
    },
    {
      provider: "anthropic",
      id: "claude-opus-4-5",
      name: "Claude Opus 4.5",
      input: ["text", "image"],
      supportsVision: true,
      thinkingLevels: ["off", "medium", "high", "xhigh"],
    },
    {
      provider: "local",
      id: "deepseek-r1:14b",
      name: "DeepSeek R1 14B",
      input: ["text"],
      supportsVision: false,
      thinkingLevels: ["off", "high"],
    },
    {
      provider: "openai",
      id: "gpt-4o-mini",
      name: "GPT-4o mini",
      input: ["text", "image"],
      supportsVision: true,
      thinkingLevels: ["off"],
    },
  ];
  for (let i = 0; i < 196; i += 1) {
    models.push({
      provider: i % 2 === 0 ? "openrouter" : "together",
      id: `bulk-model-${String(i).padStart(3, "0")}`,
      name: `Bulk Model ${i}`,
      input: i % 10 === 0 ? ["text", "image"] : ["text"],
      supportsVision: i % 10 === 0,
      thinkingLevels: ["off"],
    });
  }
  return models;
}

test("model-roles helpers handle Ollama colon tags, effort sanitization, vision gating, linked advisor+slow, and pinning", () => {
  assert.deepEqual(helpers.parseRoleSelector("anthropic/claude-opus-4-5:high"), {
    modelId: "anthropic/claude-opus-4-5",
    effort: "high",
  });
  assert.deepEqual(helpers.parseRoleSelector("ollama/qwen2.5:14b"), {
    modelId: "ollama/qwen2.5:14b",
    effort: "",
  });
  assert.deepEqual(helpers.parseRoleSelector("openrouter/deepseek/r1:free"), {
    modelId: "openrouter/deepseek/r1:free",
    effort: "",
  });
  assert.equal(helpers.formatRoleSelector("local/deepseek-r1:14b", "high"), "local/deepseek-r1:14b:high");

  const r1Model = { provider: "local", id: "deepseek-r1:14b", name: "R1", input: ["text"], thinkingLevels: ["off", "high"] };
  assert.equal(helpers.sanitizeEffortForModel("high", r1Model), "high");
  assert.equal(helpers.sanitizeEffortForModel("medium", r1Model), "");
  assert.equal(helpers.sanitizeEffortForModel("high", undefined), "");

  const strippedVisionModel = { provider: "commandcode", id: "deepseek/deepseek-v4-pro", name: "DS V4", input: ["text", "image"], supportsVision: false };
  const trueVisionModel = { provider: "openai", id: "gpt-4o", name: "GPT-4o", input: ["text", "image"], supportsVision: true };
  assert.equal(helpers.isVisionModel(strippedVisionModel), false);
  assert.equal(helpers.isVisionModel(trueVisionModel), true);

  assert.equal(
    helpers.shouldShowVisionSlot({ default: "openai/gpt-4o" }, [strippedVisionModel, trueVisionModel]).visible,
    false,
  );
  assert.equal(
    helpers.shouldShowVisionSlot({ default: "commandcode/deepseek/deepseek-v4-pro" }, [strippedVisionModel, trueVisionModel]).visible,
    true,
  );
  assert.equal(
    helpers.shouldShowVisionSlot(
      { default: "openai/gpt-4o", vision: "openai/gpt-4o" },
      [strippedVisionModel, trueVisionModel],
    ).reason,
    "explicit_override",
  );

  assert.deepEqual(
    helpers.applyAdvisorSlotChange({ default: "openai/gpt-4o" }, "openai/gpt-4o:high"),
    { default: "openai/gpt-4o", advisor: "openai/gpt-4o:high", slow: "openai/gpt-4o:high" },
  );
  assert.deepEqual(
    helpers.applyAdvisorSlotChange(
      { advisor: "openai/a", slow: "anthropic/b" },
      "openai/c",
    ),
    { advisor: "openai/c", slow: "anthropic/b" },
  );

  const builtAll = helpers.buildComposerPickerVirtualRows({
    models: [strippedVisionModel, trueVisionModel],
    visibleModelKeys: new Set(["openai:gpt-4o"]),
    query: "",
    providerFilter: null,
    visionOnly: false,
  });
  assert.equal(builtAll.pinnedCount, 1);
  assert.equal(builtAll.totalSelectedMatching, 1);
  assert.equal(builtAll.rows[0].type, "pinned-header");
  assert.equal(builtAll.rows[1].model.id, "gpt-4o");
  assert.equal(builtAll.providerStats[0].provider, "openai");

  const builtSelected = helpers.buildComposerPickerVirtualRows({
    models: [strippedVisionModel, trueVisionModel],
    visibleModelKeys: new Set(["openai:gpt-4o"]),
    query: "",
    providerFilter: helpers.SELECTED_RAIL_KEY,
    visionOnly: false,
  });
  assert.equal(builtSelected.rows.length, 1);
  assert.equal(builtSelected.rows[0].type, "model");
  assert.equal(builtSelected.rows[0].model.id, "gpt-4o");
});

test("ComposerModelPickerPanel renders native two-pane workbench, Selected rail, and virtualizes large catalogs", async () => {
  const models = makeLargeModelsFixture();

  function PickerHarness() {
    const [visibleKeys, setVisibleKeys] = useState(
      () => new Set(["anthropic:claude-sonnet-4-5", "local:deepseek-r1:14b"]),
    );
    return createElement(ComposerModelPickerPanel, {
      models,
      connectedProviders: [],
      runtimeModelsLoading: false,
      visibleModelKeys: visibleKeys,
      activeRoleModelKeys: new Set(["anthropic:claude-sonnet-4-5"]),
      onToggleModel: (model, checked) => {
        setVisibleKeys((curr) => {
          const next = new Set(curr ?? []);
          const k = `${model.provider}:${model.id}`;
          if (checked) next.add(k);
          else next.delete(k);
          return next;
        });
      },
      onToggleProvider: () => {},
      onReplaceVisibleKeys: (next) => setVisibleKeys(next),
      onRefresh: () => {},
      onEnableConnectedProvider: async () => {},
    });
  }

  const view = render(createElement(PickerHarness));

  assert.ok(view.container.querySelector(".cmp-workbench"));
  assert.ok(view.container.querySelector(".cmp-rail"));
  assert.ok(within(view.container).getByText("Pinned selected (2)"));

  const renderedRows = view.container.querySelectorAll(".cmp-model-row");
  assert.ok(renderedRows.length > 0 && renderedRows.length < 35, `Expected virtualized slice, got ${renderedRows.length}`);
  assert.equal(renderedRows[0].getAttribute("data-pinned"), "true");

  await act(async () => {
    fireEvent.click(within(view.container).getByRole("button", { name: /^Selected/ }));
  });
  assert.equal(view.container.querySelectorAll(".cmp-model-row").length, 2);

  await act(async () => {
    fireEvent.click(within(view.container).getByRole("button", { name: "Vision only" }));
  });
  assert.equal(view.container.querySelectorAll(".cmp-model-row").length, 1);

  await act(async () => {
    fireEvent.click(within(view.container).getByRole("button", { name: /^anthropic/ }));
  });
  assert.ok(view.container.querySelector(".cmp-pane-provider-bar"));
  assert.ok(within(view.container).getByLabelText("Show anthropic/claude-opus-4-5 in composer"));

  await act(async () => {
    fireEvent.click(within(view.container).getAllByRole("button", { name: "Clear selection" })[0]);
  });
  assert.equal(within(view.container).queryByText(/Pinned selected/), null);
});

test("ModelRolesPanel uses SettingsGroup rows, allows manual Vision toggle, sanitizes thinking efforts, and links advisor+slow", async () => {
  const originalFetch = globalThis.fetch;
  let storedRoles = {
    default: "anthropic/claude-sonnet-4-5:medium",
    advisor: "anthropic/claude-opus-4-5",
    slow: "anthropic/claude-opus-4-5",
    customExtra: "anthropic/claude-sonnet-4-5",
  };
  const putPayloads = [];

  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === "/api/model-roles" && (!init.method || init.method === "GET")) {
      return Response.json({ path: "/tmp/config.yml", roles: storedRoles });
    }
    if (String(url) === "/api/model-roles" && init.method === "PUT") {
      const parsed = JSON.parse(String(init.body ?? "{}"));
      putPayloads.push(parsed.roles);
      storedRoles = parsed.roles;
      return Response.json({ success: true, roles: storedRoles });
    }
    throw new Error(`Unexpected fetch: ${String(url)}`);
  };

  try {
    const models = makeLargeModelsFixture().slice(0, 4);
    const visibleKeys = new Set([
      "anthropic:claude-sonnet-4-5",
      "anthropic:claude-opus-4-5",
      "local:deepseek-r1:14b",
    ]);

    const user = userEvent.setup();
    const view = render(
      createElement(ModelRolesPanel, {
        models,
        visibleModelKeys: visibleKeys,
      }),
    );

    await waitFor(() => {
      assert.ok(within(view.container).getByRole("combobox", { name: "Model override for default" }));
    });
    assert.ok(within(view.container).getByText("Showing 3 models selected in Composer Model Picker."));
    assert.equal(view.container.querySelector('[data-role="vision"]'), null);

    // Multimodal Main still lets users manually expand Vision row via ToggleSwitch!
    await user.click(within(view.container).getByRole("switch", { name: "Assign dedicated vision fallback model" }));
    assert.ok(view.container.querySelector('[data-role="vision"]'));

    await user.click(within(view.container).getByRole("button", { name: "Follow Main" }));
    assert.equal(view.container.querySelector('[data-role="vision"]'), null);

    // Switch Main to text-only DeepSeek R1 -> clears unsupported :medium AND opens Vision row!
    await user.click(within(view.container).getByRole("combobox", { name: "Model override for default" }));
    assert.equal(screen.queryByRole("option", { name: /GPT-4o mini/ }), null);
    await user.click(await screen.findByRole("option", { name: /DeepSeek R1 14B/ }));

    assert.ok(view.container.querySelector('[data-role="vision"]'));

    // Vision dropdown lists image-capable candidates cleanly at the top (no [Vision] spam).
    await user.click(within(view.container).getByRole("combobox", { name: "Model override for vision" }));
    const visionOptions = await screen.findAllByRole("option");
    assert.ok(visionOptions[1].textContent?.includes("Claude Sonnet 4.5"));
    assert.equal(visionOptions[1].textContent?.includes("[Vision]"), false);
    await user.click(visionOptions[1]);

    // Advisor linked edit updates both advisor and slow on save.
    await user.click(within(view.container).getByRole("combobox", { name: "Model override for advisor" }));
    await user.click(await screen.findByRole("option", { name: /DeepSeek R1 14B/ }));

    await user.click(within(view.container).getByRole("button", { name: "Save OMP roles" }));

    await waitFor(() => {
      assert.equal(putPayloads.length, 1);
    });
    assert.equal(putPayloads[0].default, "local/deepseek-r1:14b");
    assert.equal(putPayloads[0].vision, "anthropic/claude-sonnet-4-5");
    assert.equal(putPayloads[0].advisor, "local/deepseek-r1:14b");
    assert.equal(putPayloads[0].slow, "local/deepseek-r1:14b");
    assert.equal(putPayloads[0].customExtra, "anthropic/claude-sonnet-4-5");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ModelRolesPanel keeps independent slow override intact when advisor != slow", async () => {
  const originalFetch = globalThis.fetch;
  const putPayloads = [];

  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === "/api/model-roles" && (!init.method || init.method === "GET")) {
      return Response.json({
        path: "/tmp/config.yml",
        roles: {
          default: "anthropic/claude-sonnet-4-5",
          advisor: "anthropic/claude-opus-4-5",
          slow: "local/deepseek-r1:14b",
        },
      });
    }
    if (String(url) === "/api/model-roles" && init.method === "PUT") {
      const parsed = JSON.parse(String(init.body ?? "{}"));
      putPayloads.push(parsed.roles);
      return Response.json({ success: true, roles: parsed.roles });
    }
    throw new Error(`Unexpected fetch: ${String(url)}`);
  };

  try {
    const models = makeLargeModelsFixture().slice(0, 4);
    const user = userEvent.setup();
    const view = render(
      createElement(ModelRolesPanel, {
        models,
        visibleModelKeys: null,
      }),
    );

    await waitFor(() => {
      assert.ok(within(view.container).getByText("advisor ≠ slow"));
    });

    await user.click(within(view.container).getByRole("combobox", { name: "Model override for advisor" }));
    await user.click(await screen.findByRole("option", { name: /GPT-4o mini/ }));
    await user.click(within(view.container).getByRole("button", { name: "Save OMP roles" }));

    await waitFor(() => {
      assert.equal(putPayloads.length, 1);
    });
    assert.equal(putPayloads[0].advisor, "openai/gpt-4o-mini");
    assert.equal(putPayloads[0].slow, "local/deepseek-r1:14b");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ChatInput ModelPickerPanel virtualizes long provider lists and pins active model first", () => {
  const options = Array.from({ length: 150 }, (_, index) => ({
    provider: "openrouter",
    modelId: `model-${String(index).padStart(3, "0")}`,
    name: `Model ${String(index).padStart(3, "0")}`,
  }));

  const view = render(
    createElement(ModelPickerPanel, {
      modelOptions: options,
      filteredModelOptions: options,
      currentModel: { provider: "openrouter", modelId: "model-140" },
      modelSearchQuery: "",
      onSearchQueryChange: () => {},
      isMobile: false,
      onSelectModel: () => {},
    }),
  );

  const items = within(view.container).getAllByRole("menuitemradio");
  assert.ok(items.length > 0 && items.length < 35, `Expected virtualized items, got ${items.length}`);
  assert.ok(items[0].textContent?.includes("Model 140"));
});

test("ModelRolesPanel renders Judge role row prioritizing System-1 judgeModels and persists judge role", async () => {
  const originalFetch = globalThis.fetch;
  const putPayloads = [];

  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === "/api/model-roles" && (!init.method || init.method === "GET")) {
      return Response.json({
        path: "/tmp/config.yml",
        roles: { default: "anthropic/claude-sonnet-4-5" },
      });
    }
    if (String(url) === "/api/model-roles" && init.method === "PUT") {
      const parsed = JSON.parse(String(init.body ?? "{}"));
      putPayloads.push(parsed.roles);
      return Response.json({ success: true, roles: parsed.roles });
    }
    throw new Error(`Unexpected fetch: ${String(url)}`);
  };

  try {
    const models = makeLargeModelsFixture().slice(0, 3);
    const judgeModels = [
      {
        provider: "commandcode",
        id: "typesafe/jev",
        name: "TypeSafe Jev",
        api: "typesafe",
        kind: "judge",
        input: ["text"],
        thinkingLevels: ["off"],
      },
    ];
    const user = userEvent.setup();
    const view = render(
      createElement(ModelRolesPanel, {
        models,
        judgeModels,
        visibleModelKeys: new Set(["anthropic:claude-sonnet-4-5"]),
      }),
    );

    const judgeRow = await waitFor(() => {
      const el = view.container.querySelector('[data-role="judge"]');
      assert.ok(el);
      return el;
    });

    await user.click(within(judgeRow).getByRole("combobox", { name: "Model override for judge" }));
    const jevOption = await screen.findByRole("option", { name: /commandcode\/typesafe\/jev \(System-1\)/ });
    await user.click(jevOption);

    assert.ok(judgeRow.querySelector(".roles-systemone-badge"));
    assert.equal(within(judgeRow).getByRole("combobox", { name: "Thinking level for judge" }).disabled, true);

    await user.click(within(view.container).getByRole("button", { name: "Save OMP roles" }));
    await waitFor(() => assert.equal(putPayloads.length, 1));
    assert.equal(putPayloads[0].judge, "commandcode/typesafe/jev");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
