import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { FoxStoreError } from "./types.ts";
import {
  MAX_FOX_MEMORY_BYTES,
  ensureFoxMemoryFile,
  getFoxAgentsPath,
  getFoxBriefingPath,
  getFoxDistillSkillPath,
  getFoxMemoryPath,
  getFoxWorkspaceDir,
  isFoxWorkspacePath,
  renderFoxAgentsMarkdown,
  syncFoxWorkspaceContext,
  writeFoxMemory,
} from "./workspace.ts";

let prevAgentDir;
const tempDirs = [];

beforeEach(() => {
  prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fox-workspace-test-"));
  tempDirs.push(dir);
  process.env.PI_CODING_AGENT_DIR = dir;
});

afterEach(() => {
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isFoxWorkspacePath recognizes exact and trailing-slash FOX paths and ignores user repos", () => {
  const foxDir = getFoxWorkspaceDir();
  assert.equal(isFoxWorkspacePath(foxDir), true);
  assert.equal(isFoxWorkspacePath(`${foxDir}/`), true);
  assert.equal(isFoxWorkspacePath("/tmp/other-repo"), false);
  assert.equal(isFoxWorkspacePath(""), false);
  assert.equal(isFoxWorkspacePath(null), false);
});

test("ensureFoxMemoryFile creates template, migrates legacy PREFERENCES.md once, and never overwrites MEMORY.md", () => {
  const foxDir = getFoxWorkspaceDir();
  mkdirSync(foxDir, { recursive: true });
  const prefsPath = join(foxDir, "PREFERENCES.md");
  writeFileSync(
    prefsPath,
    "# FOX Preferences\n\nThese are explicit, user-visible rules.\n\n- Prefer concise TypeScript patches.\n",
    "utf8",
  );

  const migrated = ensureFoxMemoryFile();
  assert.equal(migrated.migratedFromPreferences, true);
  assert.equal(migrated.path, getFoxMemoryPath());
  assert.match(migrated.content, /# FOX Personal Memory/);
  assert.match(migrated.content, /- Prefer concise TypeScript patches\./);
  assert.equal(existsSync(prefsPath), true, "legacy PREFERENCES.md is preserved");

  // Manually edit MEMORY.md and ensure repeated ensure calls do not overwrite it
  const custom = "# FOX Personal Memory\n\n## Preferences & Rules\n- Custom rule preserved.\n";
  writeFileSync(getFoxMemoryPath(), custom, "utf8");
  const second = ensureFoxMemoryFile();
  assert.equal(second.migratedFromPreferences, false);
  assert.equal(second.content, custom);
});

test("writeFoxMemory persists normalized content atomically and rejects oversized payloads", () => {
  const saved = writeFoxMemory("# Memory\r\n- Remember Vite proxy rule\r\n");
  assert.equal(saved.content, "# Memory\n- Remember Vite proxy rule\n");
  assert.equal(readFileSync(getFoxMemoryPath(), "utf8"), "# Memory\n- Remember Vite proxy rule\n");
  assert.ok(typeof saved.updatedAt === "number" && saved.updatedAt > 0);

  const oversized = "x".repeat(MAX_FOX_MEMORY_BYTES + 1);
  assert.throws(
    () => writeFoxMemory(oversized),
    (err) => err instanceof FoxStoreError && err.code === "memory_too_large" && err.status === 400,
  );
});

test("renderFoxAgentsMarkdown lists workspaces, hosts, Native OMP Memory instructions, and toggles agent tools status", () => {
  const enabledMd = renderFoxAgentsMarkdown({
    workspaces: [
      { name: "foxnio", path: "/repo/foxnio", hostLabel: "This machine", advisor: true },
      { name: "worker-api", path: "/srv/worker", hostLabel: "Build Box" },
    ],
    hosts: [
      { id: "local", label: "This machine", online: true },
      { id: "node-2", label: "Build Box", online: false },
    ],
    agentToolsEnabled: true,
    updatedAtIso: "2026-12-03T00:00:00.000Z",
  });
  assert.match(enabledMd, /\*\*Status\*\*: \*\*ENABLED\*\*/);
  assert.match(enabledMd, /Native OMP Memory \(Mnemopi\)/);
  assert.match(enabledMd, /scope: "global"/);
  assert.match(enabledMd, /list_memory_banks/);
  assert.match(enabledMd, /search_all_memories/);
  assert.match(enabledMd, /worktree: true/);
  assert.match(enabledMd, /\*\*foxnio\*\* — `\/repo\/foxnio` \(This machine · Advisor ON\)/);
  assert.match(enabledMd, /\*\*Build Box\*\* \(`node-2`\): offline/);

  const disabledMd = renderFoxAgentsMarkdown({
    workspaces: [],
    hosts: [{ id: "local", label: "This machine", online: true }],
    agentToolsEnabled: false,
    updatedAtIso: "2026-12-03T00:00:00.000Z",
  });
  assert.match(disabledMd, /\*\*Status\*\*: \*\*DISABLED\*\*/);
});

test("syncFoxWorkspaceContext writes AGENTS.md + BRIEFING.md, authorizes root, excludes FOX cwd from sessions list, and preserves MEMORY.md", async () => {
  writeFoxMemory("# My Persistent Memory\n- Never overwrite me.\n");
  const authorizedRoots = [];
  const foxDir = getFoxWorkspaceDir();

  const info = await syncFoxWorkspaceContext({
    now: () => new Date("2026-12-03T00:30:00.000Z"),
    allowRoot: (dir) => { authorizedRoots.push(dir); },
    listHosts: () => [{ id: "local", label: "This machine", status: "online" }],
    listProjects: async () => [
      { path: foxDir, hostId: "local" },
      { path: "/repo/web", alias: "Web App", hostId: "local", launchConfig: { advisor: true } },
    ],
    getAgentToolsEnabled: () => true,
    collectBriefing: async () => ({
      generatedAt: 1000,
      partial: false,
      offlineHosts: [],
      hosts: [{ hostId: "local", label: "This machine", status: "online", online: true, sessionCount: 2 }],
      counts: { totalSessions: 2, running: 1, awaitingInput: 0, deliverables: 0, errors: 0, suppressedTransientErrors: 0 },
      items: [],
    }),
    collectMemoryHealth: () => ({
      lastDistilledAt: null,
      lastBatchId: null,
      totalBanks: 4,
      activeWorkingCount: 50,
      activeEpisodicCount: 10,
      newHighSignalSinceLastDistill: 18,
      duplicateClusterCount: 6,
      noiseTranscriptCount: 12,
      fragmentBankEntryCount: 5,
      staleZeroRecallCount: 3,
      supersededCount: 0,
    }),
    listSessions: async () => [
      {
        id: "fox-thread-1",
        path: "/tmp/fox.jsonl",
        cwd: foxDir,
        name: "FOX Thread",
        created: "2026-12-03T00:00:00.000Z",
        modified: "2026-12-03T00:10:00.000Z",
        messageCount: 2,
        firstMessage: "hi",
        hostId: "local",
      },
      {
        id: "repo-thread-1",
        path: "/tmp/web.jsonl",
        cwd: "/repo/web",
        name: "Fix auth",
        created: "2026-12-03T00:00:00.000Z",
        modified: "2026-12-03T00:20:00.000Z",
        messageCount: 4,
        firstMessage: "fix auth",
        hostId: "local",
      },
    ],
  });

  assert.equal(info.cwd, foxDir);
  assert.equal(info.workspaceCount, 1);
  assert.equal(info.onlineHostCount, 1);
  assert.equal(info.agentToolsEnabled, true);
  assert.deepEqual(authorizedRoots, [foxDir]);

  const agentsText = readFileSync(getFoxAgentsPath(), "utf8");
  assert.match(agentsText, /\*\*Web App\*\* — `\/repo\/web`/);
  assert.match(agentsText, /memory-distill/);
  assert.doesNotMatch(agentsText, new RegExp(foxDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const briefingText = readFileSync(getFoxBriefingPath(), "utf8");
  assert.match(briefingText, /\*\*Fix auth\*\*/);
  assert.match(briefingText, /## Memory Health & Distillation/);
  assert.match(briefingText, /18 new high-signal/);
  assert.doesNotMatch(briefingText, /fox-thread-1/);

  const distillSkillText = readFileSync(getFoxDistillSkillPath(), "utf8");
  assert.match(distillSkillText, /^---\nname: memory-distill\ndescription:/);
  assert.match(distillSkillText, /extract_memory_signals/);
  assert.match(distillSkillText, /curate_omp_memories/);

  assert.equal(readFileSync(getFoxMemoryPath(), "utf8"), "# My Persistent Memory\n- Never overwrite me.\n");
});

test("FOXNIO_DATA_DIR overrides getFoxnioDataDir, isolates legacy FOX path, and migrates legacy MEMORY.md", async () => {
  const { getFoxnioDataDir, getLegacyFoxWorkspaceDir, isLegacyOnlyFoxWorkspacePath } = await import("./workspace-path.ts");
  const dataRoot = mkdtempSync(join(tmpdir(), "foxnio-data-dir-test-"));
  tempDirs.push(dataRoot);
  const prevDataDir = process.env.FOXNIO_DATA_DIR;
  try {
    const legacyDir = getLegacyFoxWorkspaceDir();
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, "MEMORY.md"), "# Legacy Memory\n- Keep me across migration.\n", "utf8");

    process.env.FOXNIO_DATA_DIR = dataRoot;
    assert.equal(getFoxnioDataDir(), dataRoot);
    assert.equal(getFoxWorkspaceDir(), join(dataRoot, "fox"));
    assert.equal(isFoxWorkspacePath(join(dataRoot, "fox")), true);
    assert.equal(isFoxWorkspacePath(legacyDir), true);
    assert.equal(isLegacyOnlyFoxWorkspacePath(legacyDir), true);
    assert.equal(isLegacyOnlyFoxWorkspacePath(join(dataRoot, "fox")), false);

    const ensured = ensureFoxMemoryFile();
    assert.equal(ensured.path, join(dataRoot, "fox", "MEMORY.md"));
    assert.match(ensured.content, /Keep me across migration\./);
  } finally {
    if (prevDataDir === undefined) delete process.env.FOXNIO_DATA_DIR;
    else process.env.FOXNIO_DATA_DIR = prevDataDir;
  }
});
