import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, beforeEach } from "node:test";
import { linkLocalDaemon } from "./hosts/link-driver.test-helper.mjs";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "omp-default-cwd-route-")));
const fakeHome = join(root, "home");
mkdirSync(fakeHome, { recursive: true });
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const hub = await import("./hosts/hub.ts");
const { getAllowedFileRoots, isFilePathAllowed } = await import("./file-access.ts");
const { POST } = await import("../app/api/default-cwd/route.ts");

const registryFile = join(process.env.PI_CODING_AGENT_DIR, "projects.json");

beforeEach(() => {
  globalThis.__ompHostLists = undefined;
  globalThis.__piAllowedRootsCache = undefined;
  globalThis.__piAdditionalAllowedRoots = undefined;
});

after(() => {
  hub.closeHostLink("local");
  hub.flushLinkSamples();
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(root, { recursive: true, force: true });
});

test("POST /api/default-cwd?register=1 creates and registers ~/foxnio-workspace for local host, handles existing dir, and preserves bare default-cwd", async () => {
  let scratchCalls = 0;
  await linkLocalDaemon({
    home: () => ({ ok: true, value: { home: fakeHome } }),
    defaultCwd: () => {
      scratchCalls += 1;
      const scratch = join(fakeHome, "omp-cwd-20261203");
      mkdirSync(scratch, { recursive: true });
      return { ok: true, value: { cwd: scratch } };
    },
  });

  const firstRes = await POST(new Request("http://localhost/api/default-cwd?register=1", { method: "POST" }));
  assert.equal(firstRes.status, 200);
  const firstBody = await firstRes.json();
  const expectedWorkspace = join(fakeHome, "foxnio-workspace");
  assert.equal(firstBody.cwd, expectedWorkspace);
  assert.equal(firstBody.project.path, expectedWorkspace);
  assert.equal(firstBody.project.hostId, "local");
  assert.equal(existsSync(expectedWorkspace), true);
  assert.equal(scratchCalls, 0);

  const registry = JSON.parse(readFileSync(registryFile, "utf8"));
  assert.equal(registry.projects.some((entry) => entry.path === expectedWorkspace && !entry.hidden), true);

  const roots = await getAllowedFileRoots();
  assert.equal(isFilePathAllowed(join(expectedWorkspace, "notes.txt"), roots), true);

  // Calling ?register=1 again when the folder already exists still succeeds.
  const secondRes = await POST(new Request("http://localhost/api/default-cwd?register=1", { method: "POST" }));
  assert.equal(secondRes.status, 200);
  const secondBody = await secondRes.json();
  assert.equal(secondBody.cwd, expectedWorkspace);
  assert.equal(secondBody.project.path, expectedWorkspace);
  assert.equal(secondBody.project.hostId, "local");

  // Bare POST /api/default-cwd keeps legacy scratch behavior.
  const bareRes = await POST(new Request("http://localhost/api/default-cwd", { method: "POST" }));
  assert.equal(bareRes.status, 200);
  const bareBody = await bareRes.json();
  assert.equal(bareBody.cwd, join(fakeHome, "omp-cwd-20261203"));
  assert.equal(scratchCalls, 1);
});
