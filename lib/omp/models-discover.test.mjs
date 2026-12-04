import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const agentDir = mkdtempSync(join(tmpdir(), "omp-web-discover-test-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousXdg = process.env.XDG_DATA_HOME;
const previousEnvKey = process.env.TEST_DISCOVER_API_KEY;
process.env.PI_CODING_AGENT_DIR = agentDir;
delete process.env.XDG_DATA_HOME;
process.env.TEST_DISCOVER_API_KEY = "sk-from-env-999";

writeFileSync(
  join(agentDir, "models.yml"),
  `providers:
  acme-stored:
    baseUrl: https://stored.invalid/v1
    api: openai-completions
    apiKey: sk-stored-secret
  acme-env:
    baseUrl: https://env.invalid/v1
    api: openai-completions
    apiKey: TEST_DISCOVER_API_KEY
  acme-cmd:
    baseUrl: https://cmd.invalid/v1
    api: openai-completions
    apiKey: "!op read op://vault/key"
`,
  "utf8",
);

const { MASKED_API_KEY } = await import("./models-config.ts");
const { discoverEndpointModels, ModelsDiscoverError } = await import("./models-discover.ts");
const discoverRoute = await import("../../app/api/models-config/discover/route.ts");

test("OpenAI-compatible discovery parses { data }, deduplicates ids, and sends Bearer token", async () => {
  let capturedUrl = "";
  let capturedHeaders = {};
  const models = await discoverEndpointModels({
    baseUrl: "https://gateway.invalid/v1/",
    api: "openai-completions",
    apiKey: "sk-live-openai",
    fetchImpl: async (url, init) => {
      capturedUrl = String(url);
      capturedHeaders = init?.headers ?? {};
      return Response.json({
        data: [
          {
            id: "gpt-4.1",
            display_name: "GPT 4.1",
            context_window: 128000,
            max_output_tokens: 16384,
          },
          {
            id: "gpt-4.1",
            display_name: "Duplicate Should Ignore",
          },
          {
            id: "deepseek-chat",
            name: "deepseek-chat",
            context_length: 65536,
            max_tokens: 8192,
          },
        ],
      });
    },
  });

  assert.equal(capturedUrl, "https://gateway.invalid/v1/models");
  assert.equal(capturedHeaders.Authorization, "Bearer sk-live-openai");
  assert.equal(capturedHeaders["x-api-key"], undefined);
  assert.deepEqual(models, [
    {
      id: "gpt-4.1",
      name: "GPT 4.1",
      contextWindow: 128000,
      maxTokens: 16384,
    },
    {
      id: "deepseek-chat",
      contextWindow: 65536,
      maxTokens: 8192,
    },
  ]);
});

test("anthropic-messages discovery sends x-api-key and anthropic-version headers", async () => {
  let capturedHeaders = {};
  const models = await discoverEndpointModels({
    baseUrl: "https://anthropic.invalid/v1",
    api: "anthropic-messages",
    apiKey: "sk-ant-123",
    fetchImpl: async (_url, init) => {
      capturedHeaders = init?.headers ?? {};
      return Response.json({
        data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5" }],
      });
    },
  });

  assert.equal(capturedHeaders["x-api-key"], "sk-ant-123");
  assert.equal(capturedHeaders["anthropic-version"], "2023-06-01");
  assert.equal(capturedHeaders.Authorization, undefined);
  assert.deepEqual(models, [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }]);
});

test("Ollama-style { models } listing with auth='none' omits Authorization header", async () => {
  let capturedHeaders = {};
  const models = await discoverEndpointModels({
    baseUrl: "http://localhost:11434/v1",
    api: "openai-completions",
    auth: "none",
    apiKey: "should-be-ignored",
    fetchImpl: async (_url, init) => {
      capturedHeaders = init?.headers ?? {};
      return Response.json({
        models: [{ name: "qwen2.5-coder:14b" }, { id: "llama3.3", name: "Llama 3.3" }],
      });
    },
  });

  assert.equal(capturedHeaders.Authorization, undefined);
  assert.deepEqual(models, [
    { id: "qwen2.5-coder:14b" },
    { id: "llama3.3", name: "Llama 3.3" },
  ]);
});

test("stored masked key falls back to disk secret, env-var name resolves, and !command keys are blocked", async () => {
  let storedAuthHeader = "";
  await discoverEndpointModels({
    providerName: "acme-stored",
    baseUrl: "https://stored.invalid/v1",
    apiKey: MASKED_API_KEY,
    fetchImpl: async (_url, init) => {
      storedAuthHeader = init?.headers?.Authorization ?? "";
      return Response.json({ data: [{ id: "m1" }] });
    },
  });
  assert.equal(storedAuthHeader, "Bearer sk-stored-secret");

  let envAuthHeader = "";
  await discoverEndpointModels({
    providerName: "acme-env",
    baseUrl: "https://env.invalid/v1",
    fetchImpl: async (_url, init) => {
      envAuthHeader = init?.headers?.Authorization ?? "";
      return Response.json({ data: [{ id: "m2" }] });
    },
  });
  assert.equal(envAuthHeader, "Bearer sk-from-env-999");

  await assert.rejects(
    () =>
      discoverEndpointModels({
        providerName: "acme-cmd",
        baseUrl: "https://cmd.invalid/v1",
      }),
    (err) => err instanceof ModelsDiscoverError && err.status === 400 && /!command/.test(err.message),
  );
});

test("validation and upstream errors map to expected HTTP statuses", async () => {
  await assert.rejects(
    () => discoverEndpointModels({ baseUrl: "" }),
    (err) => err instanceof ModelsDiscoverError && err.status === 400,
  );
  await assert.rejects(
    () => discoverEndpointModels({ baseUrl: "ftp://bad.invalid" }),
    (err) => err instanceof ModelsDiscoverError && err.status === 400,
  );
  await assert.rejects(
    () =>
      discoverEndpointModels({
        baseUrl: "https://gemini.invalid/v1beta",
        api: "google-generative-ai",
      }),
    (err) => err instanceof ModelsDiscoverError && err.status === 400,
  );

  await assert.rejects(
    () =>
      discoverEndpointModels({
        baseUrl: "https://unauth.invalid/v1",
        apiKey: "bad",
        fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
      }),
    (err) => err instanceof ModelsDiscoverError && err.status === 502 && /check the API key/.test(err.message),
  );

  await assert.rejects(
    () =>
      discoverEndpointModels({
        baseUrl: "https://badjson.invalid/v1",
        fetchImpl: async () => new Response("<html>not json</html>", { status: 200 }),
      }),
    (err) => err instanceof ModelsDiscoverError && err.status === 502,
  );

  await assert.rejects(
    () =>
      discoverEndpointModels({
        baseUrl: "https://emptyobj.invalid/v1",
        fetchImpl: async () => Response.json({ ok: true }),
      }),
    (err) => err instanceof ModelsDiscoverError && err.status === 502,
  );
});

test("POST /api/models-config/discover returns 400 for malformed JSON and non-object body", async () => {
  const nullRes = await discoverRoute.POST(
    new Request("http://localhost/api/models-config/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    }),
  );
  assert.equal(nullRes.status, 400);

  const invalidJsonRes = await discoverRoute.POST(
    new Request("http://localhost/api/models-config/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    }),
  );
  assert.equal(invalidJsonRes.status, 400);
});

test("teardown restores environment and removes temp agent dir", () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (previousXdg === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = previousXdg;
  if (previousEnvKey === undefined) delete process.env.TEST_DISCOVER_API_KEY;
  else process.env.TEST_DISCOVER_API_KEY = previousEnvKey;
  rmSync(agentDir, { recursive: true, force: true });
});
