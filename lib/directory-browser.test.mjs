import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSubdirectory,
  DirectoryBrowserError,
  parseBreadcrumbs,
  validateSubdirectoryName,
} from "./directory-browser";

test("validateSubdirectoryName enforces cross-platform single-child directory naming rules", () => {
  assert.deepEqual(validateSubdirectoryName("  my-app  "), { ok: true, name: "my-app" });

  assert.equal(validateSubdirectoryName("   ").code, "empty_name");
  for (const invalid of [".", "..", "a/b", "a\\b", "bad\u0000name", "bad:name", "foo.", "CON", "nul.txt", "LPT1", "x".repeat(256)]) {
    const res = validateSubdirectoryName(invalid);
    assert.equal(res.ok, false, `expected '${invalid}' to be rejected`);
    assert.equal(res.code, "invalid_directory_name");
  }
});

test("parseBreadcrumbs splits POSIX, Windows drive, and UNC paths cleanly", () => {
  assert.deepEqual(parseBreadcrumbs("/home/alice/repo"), [
    { label: "/", path: "/" },
    { label: "home", path: "/home" },
    { label: "alice", path: "/home/alice" },
    { label: "repo", path: "/home/alice/repo" },
  ]);

  assert.deepEqual(parseBreadcrumbs("C:\\Users\\alice\\app"), [
    { label: "C:", path: "C:\\" },
    { label: "Users", path: "C:\\Users" },
    { label: "alice", path: "C:\\Users\\alice" },
    { label: "app", path: "C:\\Users\\alice\\app" },
  ]);

  assert.deepEqual(parseBreadcrumbs("\\\\fileserver\\team\\repo"), [
    { label: "\\\\fileserver\\team", path: "\\\\fileserver\\team" },
    { label: "repo", path: "\\\\fileserver\\team\\repo" },
  ]);
});

test("createSubdirectory creates an empty child folder atomically without git/file side effects", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ompweb-dir-browser-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const created = await createSubdirectory(root, "fresh-repo");
  assert.equal(created.name, "fresh-repo");
  assert.equal(existsSync(created.path), true);
  assert.deepEqual(readdirSync(created.path), []);

  await assert.rejects(
    () => createSubdirectory(root, "fresh-repo"),
    (error) => error instanceof DirectoryBrowserError && error.status === 409 && error.code === "directory_exists",
  );

  await assert.rejects(
    () => createSubdirectory(join(root, "missing-parent"), "child"),
    (error) => error instanceof DirectoryBrowserError && error.status === 404 && error.code === "directory_not_found",
  );

  const filePath = join(root, "plain-file");
  writeFileSync(filePath, "hello");
  await assert.rejects(
    () => createSubdirectory(filePath, "child"),
    (error) => error instanceof DirectoryBrowserError && error.status === 400 && error.code === "not_a_directory",
  );
});
