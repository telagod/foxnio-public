import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "omp-project-rename-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const route = await import("../app/api/projects/rename/route.ts");
const { serializeTitleSlot } = await import("./omp/session-files.ts");

const sendRename = (body) => route.POST(new Request("http://localhost/api/projects/rename", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
}));

after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(root, { recursive: true, force: true });
});

test("POST /api/projects/rename renames folder on disk, preserves registry metadata, and migrates session headers losslessly", async () => {
  const workDir = join(root, "alpha");
  const subDir = join(workDir, "packages", "web");
  mkdirSync(subDir, { recursive: true });
  writeFileSync(join(workDir, "README.md"), "hello\n", "utf8");
  const canonicalWork = realpathSync(workDir);
  const canonicalSub = realpathSync(subDir);

  const otherDir = join(root, "beta-other");
  mkdirSync(otherDir, { recursive: true });
  const canonicalOther = realpathSync(otherDir);

  const agentDir = process.env.PI_CODING_AGENT_DIR;
  mkdirSync(agentDir, { recursive: true });
  const registryFile = join(agentDir, "projects.json");
  writeFileSync(registryFile, JSON.stringify({
    version: 1,
    projects: [
      {
        path: canonicalWork,
        addedAt: "2026-01-01T00:00:00.000Z",
        hidden: false,
        alias: "Old Display",
        sortOrder: 3,
        pinOrder: 1,
        launchConfig: { advisor: true },
      },
      {
        path: canonicalSub,
        addedAt: "2026-01-02T00:00:00.000Z",
        hidden: false,
      },
      {
        path: canonicalOther,
        addedAt: "2026-01-03T00:00:00.000Z",
        hidden: false,
      },
    ],
  }, null, 2));

  const sessionsProjDir = join(agentDir, "sessions", "alpha-project");
  mkdirSync(sessionsProjDir, { recursive: true });
  const slotLine = serializeTitleSlot({ title: "Fix sidebar", source: "user", updatedAt: "2026-01-01T00:00:00.000Z" });
  const entryLine1 = JSON.stringify({ type: "message", id: "m1", role: "user", content: "hi" });
  const sessionWithSlot = join(sessionsProjDir, "s1.jsonl");
  writeFileSync(
    sessionWithSlot,
    slotLine + JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: "2026-01-01T00:00:00.000Z", cwd: canonicalWork }) + "\n" + entryLine1 + "\n",
    "utf8",
  );

  const subSession = join(sessionsProjDir, "s2.jsonl");
  const entryLine2 = JSON.stringify({ type: "message", id: "m2", role: "assistant", content: "ok" });
  writeFileSync(
    subSession,
    JSON.stringify({ type: "session", version: 3, id: "s2", timestamp: "2026-01-02T00:00:00.000Z", cwd: canonicalSub }) + "\n" + entryLine2 + "\n",
    "utf8",
  );

  const unrelatedSession = join(sessionsProjDir, "s3.jsonl");
  const unrelatedRaw = JSON.stringify({ type: "session", version: 3, id: "s3", timestamp: "2026-01-03T00:00:00.000Z", cwd: canonicalOther }) + "\n" + entryLine1 + "\n";
  writeFileSync(unrelatedSession, unrelatedRaw, "utf8");

  const res = await sendRename({ cwd: canonicalWork, newName: "omega" });
  assert.equal(res.status, 200);
  const body = await res.json();

  const expectedNew = realpathSync(join(root, "omega"));
  assert.equal(body.oldPath, canonicalWork);
  assert.equal(body.newPath, expectedNew);
  assert.equal(body.migratedSessions, 2);
  assert.equal(existsSync(workDir), false);
  assert.equal(existsSync(expectedNew), true);
  assert.equal(readFileSync(join(expectedNew, "README.md"), "utf8"), "hello\n");

  const savedRegistry = JSON.parse(readFileSync(registryFile, "utf8"));
  const migratedMain = savedRegistry.projects.find((entry) => entry.path === expectedNew);
  assert.ok(migratedMain);
  assert.equal(migratedMain.alias, undefined, "stale alias is cleared after disk rename");
  assert.equal(migratedMain.sortOrder, 3);
  assert.equal(migratedMain.pinOrder, 1);
  assert.deepEqual(migratedMain.launchConfig, { advisor: true });
  assert.ok(savedRegistry.projects.some((entry) => entry.path === join(expectedNew, "packages", "web")));

  const s1Lines = readFileSync(sessionWithSlot, "utf8").split("\n");
  assert.equal(s1Lines[0] + "\n", slotLine, "256-byte title slot stays byte-identical");
  assert.equal(JSON.parse(s1Lines[1]).cwd, expectedNew);
  assert.equal(s1Lines[2], entryLine1, "transcript entry line stays untouched");

  const s2Lines = readFileSync(subSession, "utf8").split("\n");
  assert.equal(JSON.parse(s2Lines[0]).cwd, join(expectedNew, "packages", "web"));
  assert.equal(s2Lines[1], entryLine2);

  assert.equal(readFileSync(unrelatedSession, "utf8"), unrelatedRaw);
});

test("POST /api/projects/rename rejects invalid names, existing destinations, and remote hosts", async () => {
  const currentOmega = realpathSync(join(root, "omega"));

  for (const badName of ["", "   ", ".", "..", "a/b", "a\\b", "trail.", "CON"]) {
    const res = await sendRename({ cwd: currentOmega, newName: badName });
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(badName)}`);
    assert.equal((await res.json()).code, "invalid_folder_name");
  }

  const conflictRes = await sendRename({ cwd: currentOmega, newName: "beta-other" });
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).code, "directory_exists");

  const remoteRes = await sendRename({ cwd: currentOmega, newName: "gamma", hostId: "h1" });
  assert.equal(remoteRes.status, 400);
  assert.equal((await remoteRes.json()).code, "remote_rename_unsupported");
});
