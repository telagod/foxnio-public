import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("model-roles PUT invalidates cache + utility RPC and /api/models resolves live modelRoles.default over cached defaultModel", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "omp-web-model-roles-route-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousFingerprint = globalThis.__ompModelsConfigFingerprint;
  const previousCacheState = globalThis.__piModelsCacheState;
  const previousUtilityState = globalThis.__ompUtilityRpcState;

  process.env.PI_CODING_AGENT_DIR = dir;
  globalThis.__ompModelsConfigFingerprint = undefined;

  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    globalThis.__ompModelsConfigFingerprint = previousFingerprint;
    globalThis.__piModelsCacheState = previousCacheState;
    globalThis.__ompUtilityRpcState = previousUtilityState;
    rmSync(dir, { recursive: true, force: true });
  });

  writeFileSync(
    join(dir, "config.yml"),
    "modelRoles:\n  default: lmn/deepseek-v4.1-flash:max\n  smol: openai/gpt-4o-mini\n",
    "utf8",
  );

  let disposed = 0;
  globalThis.__ompUtilityRpcState = {
    proc: {
      isAlive: true,
      async dispose() {
        disposed += 1;
      },
    },
    idleTimer: null,
    queue: Promise.resolve(),
  };

  globalThis.__piModelsCacheState = {
    entries: new Map([
      [
        "global",
        {
          data: {
            models: {
              "commandcode:claude-sonnet-5": "Claude Sonnet 5",
              "lmn:deepseek-v4.1-flash": "ds41",
              "lmn:windsurf/swe-2-1": "SWE-2.1",
            },
            modelList: [
              { id: "claude-sonnet-5", name: "Claude Sonnet 5", provider: "commandcode" },
              { id: "deepseek-v4.1-flash", name: "ds41", provider: "lmn" },
              { id: "windsurf/swe-2-1", name: "SWE-2.1", provider: "lmn" },
            ],
            defaultModel: { provider: "commandcode", modelId: "claude-sonnet-5" },
            thinkingLevels: {},
          },
          expiresAt: Date.now() + 60_000,
        },
      ],
    ]),
    inFlight: new Map(),
    generation: 0,
  };

  const modelsRoute = await import("./route.ts");
  const modelRolesRoute = await import("../model-roles/route.ts");

  const getRes = await modelsRoute.GET();
  assert.equal(getRes.status, 200);
  const body = await getRes.json();
  assert.deepEqual(
    body.defaultModel,
    { provider: "lmn", modelId: "deepseek-v4.1-flash" },
    "configured modelRoles.default overrides stale cached defaultModel",
  );

  // Verify PUT /api/model-roles updates config.yml, invalidates cache, and disposes utility RPC.
  const putRes = await modelRolesRoute.PUT(
    new Request("http://localhost/api/model-roles", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roles: { default: "lmn/windsurf/swe-2-1:high" } }),
    }),
  );
  assert.equal(putRes.status, 200);
  assert.equal(disposed, 1, "PUT /api/model-roles must dispose utility RPC so get_state cannot return stale defaults");
  assert.equal(globalThis.__ompUtilityRpcState.proc, null);
  assert.equal(globalThis.__piModelsCacheState.entries.size, 0, "PUT /api/model-roles invalidates cached models");
  assert.ok(globalThis.__piModelsCacheState.generation >= 1);

  // Contract check: GET /api/models watches both models.yml and config.yml (getSettingsPath).
  const routeSource = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
  assert.match(routeSource, /getModelsConfigPath/);
  assert.match(routeSource, /getSettingsPath/);
});
