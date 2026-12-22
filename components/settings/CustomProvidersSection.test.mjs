import "../../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { act, createElement, useState } from "react";

const { cleanup, fireEvent, render, screen, waitFor, within } = await import("@testing-library/react/pure.js");
const {
  MASKED_API_KEY,
  cleanModelForSave,
  formatCapacity,
  parseCapacity,
  validateApiKeyDraft,
  validateBaseUrl,
  validateCustomModels,
} = await import("../../lib/custom-provider-helpers.ts");
const { CustomProvidersSection } = await import("./CustomProvidersSection.tsx");

afterEach(cleanup);

function makeInitialConfig() {
  return {
    providers: {
      acme: {
        baseUrl: "https://acme.invalid/v1",
        api: "openai-completions",
        apiKey: MASKED_API_KEY,
        models: [
          {
            id: "acme-chat",
            name: "Acme Chat",
          },
        ],
      },
      local: {
        baseUrl: "http://localhost:11434/v1",
        api: "openai-completions",
        auth: "none",
        models: [
          { id: "qwen2.5:14b" },
        ],
      },
      nokey: {
        baseUrl: "https://nokey.invalid/v1",
        api: "openai-completions",
      },
    },
  };
}

function Harness({ initialConfig, onPersistSpy }) {
  const [config, setConfig] = useState(initialConfig);
  return createElement(CustomProvidersSection, {
    config,
    runtimeModelsByProvider: {},
    runtimeModelsLoading: false,
    onPersistConfig: async (nextConfig) => {
      onPersistSpy.push(nextConfig);
      setConfig(nextConfig);
      return { ok: true };
    },
  });
}

test("custom-provider helpers parse capacities, validate drafts, and normalize models", () => {
  assert.equal(parseCapacity("256K"), 256000);
  assert.equal(parseCapacity("1M"), 1000000);
  assert.equal(parseCapacity("131072"), 131072);
  assert.equal(parseCapacity("   "), undefined);
  assert.ok(Number.isNaN(parseCapacity("abc")));

  assert.equal(formatCapacity(256000), "256K");
  assert.equal(formatCapacity(1000000), "1M");
  assert.equal(formatCapacity(131072), "131072");

  assert.equal(validateBaseUrl("http://localhost:11434/v1"), true);
  assert.equal(validateBaseUrl("https://gateway.invalid/v1"), true);
  assert.equal(validateBaseUrl("ftp://gateway.invalid"), false);
  assert.equal(validateBaseUrl(""), false);
  assert.equal(validateBaseUrl("not-a-url"), false);

  assert.equal(validateApiKeyDraft(""), undefined);
  assert.equal(validateApiKeyDraft("sk-live-secret"), undefined);
  assert.equal(validateApiKeyDraft(MASKED_API_KEY), "keyMaskedCorrupted");
  assert.equal(validateApiKeyDraft(`${MASKED_API_KEY}abc`), "keyMaskedCorrupted");
  assert.equal(validateApiKeyDraft("abc\nxyz"), "keyIllegalCharacters");

  assert.deepEqual(validateCustomModels([{ id: "  " }]), { index: 0, key: "modelIdRequired" });
  assert.deepEqual(validateCustomModels([{ id: "m1" }, { id: "m1" }]), { index: 1, key: "modelIdDuplicate" });
  assert.deepEqual(validateCustomModels([{ id: "m1", contextWindow: Number.NaN }]), {
    index: 0,
    key: "modelContextInvalid",
  });
  assert.deepEqual(validateCustomModels([{ id: "m1", maxTokens: 0 }]), {
    index: 0,
    key: "modelMaxTokensInvalid",
  });
  assert.deepEqual(validateCustomModels([{ id: "m1", cost: { input: 1 } }]), {
    index: 0,
    key: "modelCostIncomplete",
  });
  assert.equal(
    validateCustomModels([
      { id: "m1", cost: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 0.5 } },
    ]),
    undefined,
  );

  assert.deepEqual(
    cleanModelForSave({
      id: "  acme-1  ",
      name: "   ",
      api: "",
      cost: {},
      headers: { "X-Custom": "1" },
    }),
    {
      id: "acme-1",
      headers: { "X-Custom": "1" },
    },
  );
});

test("row cards display Custom tag, credential dots, and collapsed model chips", () => {
  const view = render(
    createElement(Harness, {
      initialConfig: makeInitialConfig(),
      onPersistSpy: [],
    }),
  );

  const customTags = within(view.container).getAllByText("Custom");
  assert.equal(customTags.length, 3);

  assert.ok(within(view.container).getByRole("img", { name: "API key configured" }));
  assert.ok(within(view.container).getByRole("img", { name: "No API key required" }));
  assert.ok(within(view.container).getByRole("img", { name: "API key missing" }));

  assert.ok(within(view.container).getByRole("button", { name: "acme-chat" }));
  assert.ok(within(view.container).getByRole("button", { name: "qwen2.5:14b" }));
});

test("inline edit accordion saves shorthand capacity and discards changes on Cancel", async () => {
  const persisted = [];
  const view = render(
    createElement(Harness, {
      initialConfig: makeInitialConfig(),
      onPersistSpy: persisted,
    }),
  );

  await act(async () => {
    fireEvent.click(within(view.container).getByRole("button", { name: "Edit acme" }));
  });

  const keyInput = within(view.container).getByLabelText("API Key");
  assert.equal(keyInput.getAttribute("placeholder"), "Configured — enter a new value to replace");

  await act(async () => {
    fireEvent.click(within(view.container).getByRole("button", { name: "Model settings & limits 1" }));
  });

  const contextInput = within(view.container).getByLabelText("Context window 1");
  await act(async () => {
    fireEvent.change(contextInput, { target: { value: "256K" } });
    fireEvent.blur(contextInput);
  });

  await act(async () => {
    fireEvent.click(within(view.container).getByRole("button", { name: "Save" }));
  });

  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].providers.acme.apiKey, MASKED_API_KEY);
  assert.equal(persisted[0].providers.acme.models[0].contextWindow, 256000);
  await waitFor(() => {
    assert.ok(within(view.container).getByText("Saved acme."));
  });

  await act(async () => {
    fireEvent.click(within(view.container).getByRole("button", { name: "Edit acme" }));
  });
  const baseUrlInput = within(view.container).getByLabelText("Base URL");
  await act(async () => {
    fireEvent.change(baseUrlInput, { target: { value: "https://discarded.invalid/v1" } });
  });
  await act(async () => {
    fireEvent.click(within(view.container).getByRole("button", { name: "Cancel" }));
  });

  assert.equal(persisted.length, 1);
  assert.equal(within(view.container).queryByLabelText("Base URL"), null);
});

test("Ollama preset offers manual entry when discovery is unavailable, without exposing parser errors", async () => {
  const originalFetch = globalThis.fetch;
  const persisted = [];
  globalThis.fetch = async () => new Response(null, { status: 404 });
  try {
    const view = render(createElement(Harness, { initialConfig: { providers: {} }, onPersistSpy: persisted }));
    const form = within(view.container);
    fireEvent.click(form.getByRole("button", { name: "Add custom provider" }));
    const preset = form.getByRole("button", { name: "Ollama" });
    fireEvent.click(preset);
    assert.equal(preset.getAttribute("aria-pressed"), "true");
    assert.equal(form.getByLabelText("Provider ID").value, "ollama");
    assert.equal(form.getByLabelText("Base URL").value, "http://localhost:11434/v1");
    assert.equal(form.queryByLabelText("API key"), null);
    fireEvent.click(form.getByRole("button", { name: "Fetch available models" }));
    assert.match((await form.findByRole("alert")).textContent, /add a model manually/i);
    assert.equal(form.getByRole("button", { name: "Add Model" }).disabled, false);
    assert.deepEqual(persisted, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("inline create card fetches models via discover endpoint, adopts candidates, and creates provider", async () => {
  const originalFetch = globalThis.fetch;
  const discoverCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === "/api/models-config/discover") {
      discoverCalls.push(JSON.parse(String(init.body ?? "{}")));
      return Response.json({
        models: [
          { id: "model-alpha", contextWindow: 128000 },
          { id: "model-beta" },
        ],
      });
    }
    throw new Error(`Unexpected fetch URL: ${String(url)}`);
  };

  try {
    const persisted = [];
    const view = render(
      createElement(Harness, {
        initialConfig: { providers: {} },
        onPersistSpy: persisted,
      }),
    );

    await act(async () => {
      fireEvent.click(within(view.container).getByRole("button", { name: "Add custom provider" }));
    });

    const createBtn = within(view.container).getByRole("button", { name: "Create provider" });
    assert.equal(createBtn.disabled, true);

    await act(async () => {
      fireEvent.change(within(view.container).getByLabelText("Provider ID"), {
        target: { value: "my-gateway" },
      });
      fireEvent.change(within(view.container).getByLabelText("Base URL"), {
        target: { value: "https://gateway.invalid/v1" },
      });
      fireEvent.click(within(view.container).getByRole("checkbox", { name: "No API key required (auth: none)" }));
    });

    await act(async () => {
      fireEvent.click(within(view.container).getByRole("button", { name: "Fetch available models" }));
    });

    assert.equal(discoverCalls.length, 1);
    assert.equal(discoverCalls[0].providerName, "my-gateway");
    assert.equal(discoverCalls[0].baseUrl, "https://gateway.invalid/v1");
    assert.equal(discoverCalls[0].auth, "none");

    const dialog = await screen.findByRole("dialog", { name: "Choose models to add" });
    const adoptBtn = within(dialog).getByRole("button", { name: "Add selected (2)" });
    await act(async () => {
      fireEvent.click(adoptBtn);
    });

    const readyCreateBtn = within(view.container).getByRole("button", { name: "Create provider" });
    assert.equal(readyCreateBtn.disabled, false);

    await act(async () => {
      fireEvent.click(readyCreateBtn);
    });

    assert.equal(persisted.length, 1);
    assert.deepEqual(persisted[0].providers["my-gateway"], {
      baseUrl: "https://gateway.invalid/v1",
      api: "openai-completions",
      auth: "none",
      models: [
        { id: "model-alpha", contextWindow: 128000 },
        { id: "model-beta" },
      ],
    });
    assert.ok(within(view.container).getByText("Saved my-gateway."));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("delete confirmation removes only the chosen custom provider", async () => {
  const persisted = [];
  const view = render(
    createElement(Harness, {
      initialConfig: makeInitialConfig(),
      onPersistSpy: persisted,
    }),
  );

  await act(async () => {
    fireEvent.click(within(view.container).getByRole("button", { name: "Delete acme" }));
  });

  const dialog = await screen.findByRole("dialog");
  assert.ok(within(dialog).getByText("Delete provider acme?"));

  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  });

  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].providers.acme, undefined);
  assert.ok(persisted[0].providers.local);
  assert.ok(persisted[0].providers.nokey);
  assert.equal(within(view.container).queryByRole("button", { name: "Edit acme" }), null);
});
