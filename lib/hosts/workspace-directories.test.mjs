import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { filePathApiSegments } from "../file-paths.ts";
import { workspaceHarness } from "./workspace-test-helper.mjs";

test("directory navigation and scratch creation stay on their host, and browsing grants no file access", async (t) => {
  const f = await workspaceHarness(); t.after(() => f.close());
  const owner = await f.startHost(), other = await f.startHost();
  const home = (await owner.host.workspaceOps.home()).value.home;
  const folder = join(home, "browse-only"); mkdirSync(folder); writeFileSync(join(folder,"private.txt"),"owning machine");
  const browsed = await owner.host.workspaceOps.browseDirectories("~"); assert.equal(browsed.ok,true); assert.equal(browsed.value.path,home); assert.ok(browsed.value.directories.some((x)=>x.path===folder));
  const input={segments:filePathApiSegments(folder),sessionId:null}; assert.equal((await owner.host.workspaceOps.listFiles(input,false)).status,403);
  await owner.host.sessionOps.validateCwd(folder); assert.equal((await owner.host.workspaceOps.listFiles(input,false)).ok,true); assert.equal((await other.host.workspaceOps.listFiles(input,false)).status,403);
  const scratch=await owner.host.workspaceOps.defaultCwd();assert.equal(scratch.ok,true);assert.equal(scratch.value.cwd.startsWith(join(home,"omp-cwd-")),true);
  assert.equal((await owner.host.workspaceOps.listFiles({segments:filePathApiSegments(scratch.value.cwd),sessionId:null},false)).ok,true);
  assert.equal((await other.host.workspaceOps.listFiles({segments:filePathApiSegments(scratch.value.cwd),sessionId:null},false)).status,403);
});

test("createDirectory executes on its owning host, rejects invalid/conflicting names, and grants no file read access", async (t) => {
  const f = await workspaceHarness(); t.after(() => f.close());
  const owner = await f.startHost(), other = await f.startHost();
  const home = (await owner.host.workspaceOps.home()).value.home;

  const created = await owner.host.workspaceOps.createDirectory(home, "new-workspace");
  assert.equal(created.ok, true);
  assert.equal(created.value.name, "new-workspace");
  assert.equal(created.value.path, join(home, "new-workspace"));

  const browsed = await owner.host.workspaceOps.browseDirectories(home);
  assert.equal(browsed.ok, true);
  assert.ok(browsed.value.directories.some((entry) => entry.path === created.value.path));

  // Creating must NOT silently register/allow file access on either host before validation.
  const input = { segments: filePathApiSegments(created.value.path), sessionId: null };
  assert.equal((await owner.host.workspaceOps.listFiles(input, false)).status, 403);
  assert.equal((await other.host.workspaceOps.listFiles(input, false)).status, 403);

  const conflict = await owner.host.workspaceOps.createDirectory(home, "new-workspace");
  assert.equal(conflict.ok, false);
  assert.equal(conflict.status, 409);

  const traversal = await owner.host.workspaceOps.createDirectory(home, "../escape");
  assert.equal(traversal.ok, false);
  assert.equal(traversal.status, 400);
});
