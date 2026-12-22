import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { discoverOmpAgentDirs, mergeOmpAgentDir } from "./agent-discovery.ts";
import { getFoxWorkspaceDir } from "../fox/workspace-path.ts";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "omp-agent-discovery-")));

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeSession(baseSessionsDir, projectSlug, fileName, mtimeSec, extraLine = "") {
  const dir = join(baseSessionsDir, projectSlug);
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, fileName);
  const content = [
    JSON.stringify({ type: "session", version: 3, id: fileName, timestamp: "2026-12-01T00:00:00.000Z", cwd: "/tmp/demo" }),
    ...(extraLine ? [extraLine] : []),
  ].join("\n") + "\n";
  writeFileSync(filePath, content, "utf8");
  const stamp = new Date(mtimeSec * 1000);
  utimesSync(filePath, stamp, stamp);
  return filePath;
}

test("discoverOmpAgentDirs finds default, sibling, profile, XDG, and systemd sources with deduplication and missing counts", () => {
  const caseRoot = join(root, "case-discover");
  const homeDir = join(caseRoot, "home");
  const ompRoot = join(homeDir, ".omp");
  const defaultAgentDir = join(ompRoot, "agent");
  const legacyDir = join(ompRoot, "ompweb-0.7.1-agent");
  const profileDir = join(ompRoot, "profiles", "work", "agent");
  const xdgHome = join(caseRoot, "xdg-data");
  const xdgOmpDir = join(xdgHome, "omp");
  const systemdDir = join(homeDir, ".config", "systemd", "user");

  mkdirSync(defaultAgentDir, { recursive: true });
  mkdirSync(legacyDir, { recursive: true });
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(join(xdgOmpDir, "sessions"), { recursive: true });
  mkdirSync(systemdDir, { recursive: true });

  // Active dir = defaultAgentDir with 2 sessions
  writeSession(join(defaultAgentDir, "sessions"), "-project-alpha", "2026-11-15T00-00-00Z_s1.jsonl", 1_760_000_000);
  writeSession(join(defaultAgentDir, "sessions"), "-project-alpha", "2026-11-15T00-00-00Z_continued.jsonl", 1_760_000_000);

  // Legacy systemd + sibling dir (same physical dir -> should deduplicate keeping "systemd" priority over "sibling")
  writeSession(join(legacyDir, "sessions"), "-project-alpha", "2026-11-15T00-00-00Z_s1.jsonl", 1_760_000_000); // identical
  writeSession(
    join(legacyDir, "sessions"),
    "-project-alpha",
    "2026-11-15T00-00-00Z_continued.jsonl",
    1_760_050_000,
    JSON.stringify({ type: "message", message: { role: "user", content: "follow up" } }),
  ); // newer & larger
  writeSession(join(legacyDir, "sessions"), "-project-beta", "2026-12-03T00-00-00Z_s2.jsonl", 1_764_700_000); // new session

  writeFileSync(
    join(systemdDir, "ompweb.service"),
    `[Service]\nEnvironment=${JSON.stringify(`PI_CODING_AGENT_DIR=${legacyDir}`)}\n`,
    "utf8",
  );

  // Profile dir with 1 session (older than legacy)
  writeSession(join(profileDir, "sessions"), "-project-gamma", "2026-11-20T00-00-00Z_p1.jsonl", 1_763_000_000);

  // XDG dir with 1 session
  writeSession(join(xdgOmpDir, "sessions"), "-project-xdg", "2026-11-18T00-00-00Z_x1.jsonl", 1_762_000_000);

  const snapshot = discoverOmpAgentDirs({
    homeDir,
    platform: "linux",
    env: { XDG_DATA_HOME: xdgHome, OMP_WEB_DESKTOP_MANAGED: "1" },
    activeDir: defaultAgentDir,
    activeSessionsDir: join(defaultAgentDir, "sessions"),
  });

  assert.equal(snapshot.activeDir, defaultAgentDir);
  assert.equal(snapshot.defaultDir, defaultAgentDir);
  assert.equal(snapshot.desktopManaged, true);
  assert.equal(snapshot.candidates.length, 4);

  const legacyMatches = snapshot.candidates.filter((c) => c.path === legacyDir);
  assert.equal(legacyMatches.length, 1);
  assert.equal(legacyMatches[0].source, "systemd");
  assert.equal(legacyMatches[0].sessionCount, 3);
  assert.equal(legacyMatches[0].missingSessionCount, 2);
  assert.equal(legacyMatches[0].projectCount, 2);

  assert.ok(snapshot.candidates.some((c) => c.source === "profile" && c.label === "profile:work" && c.missingSessionCount === 1));
  assert.ok(snapshot.candidates.some((c) => c.source === "xdg" && c.path === xdgOmpDir && c.missingSessionCount === 1));

  assert.ok(snapshot.recommendedAlternate);
  assert.equal(snapshot.recommendedAlternate.path, legacyDir);
});

test("mergeOmpAgentDir safely merges missing/newer sessions, companion files, blobs, and projects excluding FOX", () => {
  const caseRoot = join(root, "case-merge");
  const homeDir = join(caseRoot, "home");
  const targetDir = join(homeDir, ".omp", "agent");
  const sourceDir = join(homeDir, ".omp", "old-agent");
  const foxnioDataDir = join(caseRoot, "foxnio-data");
  const prevDataDir = process.env.FOXNIO_DATA_DIR;
  process.env.FOXNIO_DATA_DIR = foxnioDataDir;

  try {
    mkdirSync(join(targetDir, "blobs"), { recursive: true });
    mkdirSync(join(sourceDir, "blobs"), { recursive: true });

    // Target has s1 (same) and s_continued (older/smaller)
    writeSession(join(targetDir, "sessions"), "-project-one", "s1.jsonl", 1_760_000_000);
    writeSession(join(targetDir, "sessions"), "-project-one", "s_continued.jsonl", 1_760_000_000);

    // Source has s1 (same -> skip), s_continued (newer + larger -> update), s2 (new -> copy)
    writeSession(join(sourceDir, "sessions"), "-project-one", "s1.jsonl", 1_760_000_000);
    const updatedSrc = writeSession(
      join(sourceDir, "sessions"),
      "-project-one",
      "s_continued.jsonl",
      1_760_100_000,
      JSON.stringify({ type: "message", message: { role: "assistant", content: "continued" } }),
    );
    writeSession(join(sourceDir, "sessions"), "-project-two", "s2.jsonl", 1_761_000_000);

    // Companion upload directory inside project-two
    const companionDir = join(sourceDir, "sessions", "-project-two", "s2", "local");
    mkdirSync(companionDir, { recursive: true });
    writeFileSync(join(companionDir, "note.txt"), "artifact", "utf8");

    // Archived session file under archive/sessions
    const archiveProjectDir = join(sourceDir, "archive", "sessions", "-project-archived");
    mkdirSync(archiveProjectDir, { recursive: true });
    writeFileSync(join(archiveProjectDir, "2026-11-27_a1.jsonl.gz"), "fake-gzip-archive", "utf8");

    // Blobs: shared (skip) and new (copy), plus symlink ignored
    writeFileSync(join(targetDir, "blobs", "sha_existing"), "same", "utf8");
    writeFileSync(join(sourceDir, "blobs", "sha_existing"), "same", "utf8");
    writeFileSync(join(sourceDir, "blobs", "sha_new"), "new-blob-bytes", "utf8");
    symlinkSync(join(sourceDir, "blobs", "sha_new"), join(sourceDir, "blobs", "sha_symlink"));

    // projects.json: target has one with alias omitted; source adds alias, a new project, and a FOX path (excluded)
    const repoOne = join(caseRoot, "repo-one");
    const repoTwo = join(caseRoot, "repo-two");
    const foxWorkspace = getFoxWorkspaceDir();
    mkdirSync(repoOne, { recursive: true });
    mkdirSync(repoTwo, { recursive: true });

    writeFileSync(
      join(targetDir, "projects.json"),
      JSON.stringify({
        version: 1,
        projects: [{ path: repoOne, addedAt: "2026-11-01T00:00:00.000Z", hidden: false }],
      }),
      "utf8",
    );
    writeFileSync(
      join(sourceDir, "projects.json"),
      JSON.stringify({
        version: 1,
        projects: [
          { path: repoOne, addedAt: "2026-11-01T00:00:00.000Z", hidden: false, alias: "Repo One", launchConfig: { advisor: true } },
          { path: repoTwo, addedAt: "2026-11-20T00:00:00.000Z", hidden: false },
          { path: foxWorkspace, addedAt: "2026-12-01T00:00:00.000Z", hidden: false },
        ],
      }),
      "utf8",
    );

    // Reject arbitrary non-discovered path
    assert.throws(
      () => mergeOmpAgentDir("/etc", { homeDir, platform: "linux", env: {}, activeDir: targetDir, activeSessionsDir: join(targetDir, "sessions") }),
      (err) => err instanceof Error && err.status === 400,
    );

    const result = mergeOmpAgentDir(sourceDir, {
      homeDir,
      platform: "linux",
      env: {},
      targetDir,
      targetSessionsDir: join(targetDir, "sessions"),
    });

    assert.equal(result.sessionsCopied, 1);
    assert.equal(result.sessionsUpdated, 1);
    assert.equal(result.sessionsSkipped, 1);
    assert.equal(result.companionFilesCopied, 1);
    assert.equal(result.archivedFilesCopied, 1);
    assert.equal(result.blobsCopied, 1);
    assert.equal(result.projectsAdded, 1);
    assert.equal(result.configFilesCopied, 0);
    assert.equal(result.memoryBanksCopied, 0);
    assert.equal(result.memoryRowsMerged, 0);

    // Target got the updated content, companion file, new blob (not symlink), and clean projects.json
    assert.equal(
      readFileSync(join(targetDir, "sessions", "-project-one", "s_continued.jsonl"), "utf8"),
      readFileSync(updatedSrc, "utf8"),
    );
    assert.equal(readFileSync(join(targetDir, "sessions", "-project-two", "s2", "local", "note.txt"), "utf8"), "artifact");
    assert.equal(
      readFileSync(join(targetDir, "archive", "sessions", "-project-archived", "2026-11-27_a1.jsonl.gz"), "utf8"),
      "fake-gzip-archive",
    );
    assert.equal(readFileSync(join(targetDir, "blobs", "sha_new"), "utf8"), "new-blob-bytes");
    assert.equal(existsSync(join(targetDir, "blobs", "sha_symlink")), false);

    const mergedRegistry = JSON.parse(readFileSync(join(targetDir, "projects.json"), "utf8"));
    assert.equal(mergedRegistry.projects.length, 2);
    assert.equal(mergedRegistry.projects[0].alias, "Repo One");
    assert.deepEqual(mergedRegistry.projects[0].launchConfig, { advisor: true });
    assert.equal(mergedRegistry.projects[1].path, repoTwo);

    // Source stays completely untouched
    assert.equal(existsSync(join(sourceDir, "sessions", "-project-two", "s2.jsonl")), true);

    // Re-scanning after merge reports zero unimported sessions
    const after = discoverOmpAgentDirs({
      homeDir,
      platform: "linux",
      env: {},
      activeDir: targetDir,
      activeSessionsDir: join(targetDir, "sessions"),
    });
    const sourceEntry = after.candidates.find((c) => c.path === sourceDir);
    assert.ok(sourceEntry);
    assert.equal(sourceEntry.missingSessionCount, 0);
    assert.equal(after.recommendedAlternate, null);

    // Second merge is idempotent
    const second = mergeOmpAgentDir(sourceDir, {
      homeDir,
      platform: "linux",
      env: {},
      targetDir,
      targetSessionsDir: join(targetDir, "sessions"),
    });
    assert.equal(second.sessionsCopied, 0);
    assert.equal(second.sessionsUpdated, 0);
    assert.equal(second.archivedFilesCopied, 0);
    assert.equal(second.blobsCopied, 0);
    assert.equal(second.projectsAdded, 0);
  } finally {
    if (prevDataDir === undefined) delete process.env.FOXNIO_DATA_DIR;
    else process.env.FOXNIO_DATA_DIR = prevDataDir;
  }
});
