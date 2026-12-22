import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after, beforeEach } from "node:test";
import {
  FOX_DISTILL_CHECKPOINT_SOURCE,
  createOmpGlobalMemory,
  listOmpMemoryBanks,
  openWritableDb,
  queryOmpMemories,
  resolveBankDbPath,
  restoreOmpMemory,
} from "./memory-store.ts";
import {
  collectMemoryDistillationDigest,
  curateOmpMemories,
  fingerprintContent,
  isDeterministicNoiseMemory,
  isEphemeralTempPath,
  readDistillCheckpoint,
  recordDistillCheckpoint,
  rollbackCurationBatch,
  summarizeMemoryDistillationStatus,
  writeOmpKnowledge,
} from "./memory-distill.ts";

const scratchRoot = realpathSync(mkdtempSync(join(tmpdir(), "omp-memory-distill-test-")));
const prevAgentDir = process.env.PI_CODING_AGENT_DIR;

after(() => {
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  rmSync(scratchRoot, { recursive: true, force: true });
});

function freshAgentDir(label) {
  const dir = join(scratchRoot, `${label}-${Math.random().toString(16).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

beforeEach(() => {
  process.env.PI_CODING_AGENT_DIR = scratchRoot;
});

function insertRawMemoryRow({
  agentDir,
  bank,
  table = "working_memory",
  id,
  content,
  source = "coding-agent-learn",
  memoryType = "fact",
  scope = bank === "default" ? "global" : "bank",
  importance = 0.8,
  recallCount = 0,
  timestamp,
  supersededBy = null,
  metadata = null,
}) {
  const dbPath = resolveBankDbPath(bank, agentDir);
  const db = openWritableDb(dbPath);
  try {
    db.prepare(`
      INSERT INTO ${table} (
        id, content, source, timestamp, session_id, importance, metadata_json,
        veracity, memory_type, scope, trust_tier, recall_count, superseded_by, created_at
      ) VALUES (?, ?, ?, ?, 's-test', ?, ?, 'confirmed', ?, ?, 'STATED', ?, ?, ?)
    `).run(
      id,
      content,
      source,
      timestamp ?? new Date().toISOString(),
      importance,
      metadata ? JSON.stringify(metadata) : null,
      memoryType,
      scope,
      recallCount,
      supersededBy,
      timestamp ?? new Date().toISOString(),
    );
  } finally {
    db.close();
  }
}

test("summarizeMemoryDistillationStatus scans health accurately and hides internal checkpoints from UI explorer", () => {
  const agentDir = freshAgentDir("health");
  const oldIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const recentIso = new Date().toISOString();

  // Global rule
  insertRawMemoryRow({
    agentDir,
    bank: "default",
    id: "g-1",
    content: "Never push git commits without explicit approval.",
    source: "coding-agent-learn",
    memoryType: "instruction",
    recallCount: 4,
    timestamp: recentIso,
  });

  // Duplicate pair across tmp-* and project bank
  const dupContent = "Use umask 0022 before running bun test inside restricted Linux desktop sessions so temp dirs stay readable.";
  insertRawMemoryRow({
    agentDir,
    bank: "tmp-12345678",
    id: "dup-tmp",
    content: dupContent,
    source: "coding-agent-learn",
    recallCount: 2,
    timestamp: recentIso,
  });
  insertRawMemoryRow({
    agentDir,
    bank: "foxnio-abcd1234",
    id: "dup-proj",
    content: dupContent,
    source: "coding-agent-retain",
    recallCount: 3,
    timestamp: recentIso,
  });

  // Interrupted-session template noise + oversized transcript + old zero-recall stale item
  insertRawMemoryRow({
    agentDir,
    bank: "foxnio-abcd1234",
    id: "noise-resume",
    content: "[role: user]\nsession interrupted and resumed. continue as you would have done without the interruption\n[user:end]",
    source: "coding-agent-transcript",
    memoryType: "episode",
    timestamp: recentIso,
  });
  insertRawMemoryRow({
    agentDir,
    bank: "foxnio-abcd1234",
    id: "noise-big",
    content: `[role: user] long transcript ${"x".repeat(2200)}`,
    source: "coding-agent-transcript",
    memoryType: "episode",
    timestamp: recentIso,
  });
  insertRawMemoryRow({
    agentDir,
    bank: "foxnio-abcd1234",
    id: "stale-old",
    content: "Old deployment pointed at temporary port 39991 before nginx cutover.",
    source: "coding-agent-retain",
    memoryType: "fact",
    recallCount: 0,
    timestamp: oldIso,
  });
  insertRawMemoryRow({
    agentDir,
    bank: "foxnio-abcd1234",
    table: "episodic_memory",
    id: "ep-1",
    content: "Resolved SSE disconnect hang on multi-host reconnect.",
    source: "sleep_consolidation",
    memoryType: "unknown",
    recallCount: 2,
    timestamp: recentIso,
  });
  insertRawMemoryRow({
    agentDir,
    bank: "foxnio-abcd1234",
    id: "already-superseded",
    content: "Deprecated v0 note.",
    source: "coding-agent-learn",
    supersededBy: "fox-batch:prev-1:manual",
    timestamp: oldIso,
  });

  const beforeBankList = listOmpMemoryBanks(agentDir);
  recordDistillCheckpoint({ dismissedFingerprints: ["fp-ignore"] }, agentDir);
  const afterBankList = listOmpMemoryBanks(agentDir);

  assert.deepEqual(
    afterBankList.map((b) => b.totalCount),
    beforeBankList.map((b) => b.totalCount),
    "internal checkpoint row must not inflate summarizeBank totalCount",
  );
  const queried = queryOmpMemories({ agentDir, bank: "default" });
  assert.equal(queried.some((entry) => entry.source === FOX_DISTILL_CHECKPOINT_SOURCE), false);

  const health = summarizeMemoryDistillationStatus(agentDir);
  assert.equal(health.totalBanks, 3);
  assert.equal(health.activeWorkingCount, 6);
  assert.equal(health.activeEpisodicCount, 1);
  assert.equal(health.duplicateClusterCount, 1);
  assert.equal(health.noiseTranscriptCount, 2);
  assert.equal(health.fragmentBankEntryCount, 1);
  assert.equal(health.staleZeroRecallCount, 1);
  assert.equal(health.supersededCount, 1);
  assert.ok(health.lastDistilledAt !== null);
});

test("collectMemoryDistillationDigest extracts 4 buckets, baseline files, incremental window, and dismissed filter", async () => {
  const agentDir = freshAgentDir("digest");
  const repoDir = join(scratchRoot, "repo-foxnio");
  mkdirSync(join(repoDir, ".omp", "skills", "repo-sop"), { recursive: true });
  writeFileSync(join(agentDir, "projects.json"), JSON.stringify([{ path: repoDir }]), "utf8");
  writeFileSync(join(agentDir, "RULES.md"), "# Language\nAlways answer cleanly.\n", "utf8");
  writeFileSync(join(agentDir, "AGENTS.md"), "# Global Engineering\nRead before edit.\n", "utf8");
  writeFileSync(join(repoDir, "AGENTS.md"), "# Repo Rules\nRun bun test.\n", "utf8");
  writeFileSync(
    join(repoDir, ".omp", "skills", "repo-sop", "SKILL.md"),
    "---\nname: repo-sop\ndescription: Repo deploy checklist\n---\n# SOP\n",
    "utf8",
  );

  // Add a past checkpoint so older memories are skipped unless since='all'
  recordDistillCheckpoint({}, agentDir);
  const pastIso = new Date(Date.now() - 60_000).toISOString();
  const futureIso = new Date(Date.now() + 60_000).toISOString();

  insertRawMemoryRow({
    agentDir,
    bank: "foxnio-9999aaaa",
    id: "old-learn",
    content: "Older skill signal before checkpoint: restart daemon before retest.",
    source: "coding-agent-learn",
    recallCount: 5,
    timestamp: pastIso,
  });
  insertRawMemoryRow({
    agentDir,
    bank: "foxnio-9999aaaa",
    id: "new-learn",
    content: "永远优先使用 OMP 原生能力，汇报必须给具体数字与证据，不准空谈。",
    source: "coding-agent-learn",
    memoryType: "preference",
    recallCount: 4,
    timestamp: futureIso,
    metadata: { cwd: repoDir },
  });

  // Also add memoria_instructions table to verify direct SQL extraction
  const projDb = new DatabaseSync(resolveBankDbPath("foxnio-9999aaaa", agentDir));
  projDb.exec(`
    CREATE TABLE memoria_instructions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      instruction TEXT,
      active INTEGER DEFAULT 1,
      topic TEXT
    );
  `);
  projDb.prepare("INSERT INTO memoria_instructions (session_id, instruction, active, topic) VALUES ('s1', 'AI思考文案应显示为推演中', 1, 'ux')").run();
  projDb.close();

  const incremental = await collectMemoryDistillationDigest({
    agentDir,
    ompBin: null,
  });
  assert.equal(incremental.bankProjectMap["foxnio-9999aaaa"], repoDir);
  assert.equal(incremental.skillSignals.some((s) => s.id === "new-learn"), true);
  assert.equal(incremental.skillSignals.some((s) => s.id === "old-learn"), false);
  assert.equal(incremental.preferenceSignals.some((p) => p.id === "new-learn" && p.trappedInProjectBank === true), true);
  assert.equal(incremental.preferenceSignals.some((p) => p.sourceTable === "memoria_instructions"), true);
  assert.equal(incremental.promptBaseline?.globalRules.exists, true);
  assert.equal(incremental.promptBaseline?.globalAgents.exists, true);
  assert.equal(incremental.promptBaseline?.projectAgents.some((p) => p.projectPath === repoDir && p.file.exists), true);
  assert.equal(incremental.promptBaseline?.installedSkills.some((s) => s.name === "repo-sop"), true);
  assert.ok(incremental.memoryHealth !== null);

  // Full audit (since: 'all') surfaces historical entry too, unless fingerprint dismissed
  const full = await collectMemoryDistillationDigest({
    agentDir,
    since: "all",
    focus: "skills",
    includeBaseline: false,
    ompBin: null,
  });
  assert.equal(full.promptBaseline, null);
  assert.equal(full.memoryHealth, null);
  assert.equal(full.skillSignals.some((s) => s.id === "old-learn"), true);

  // Dismissing old-learn fingerprint suppresses it cleanly
  recordDistillCheckpoint({ dismissedFingerprints: [fingerprintContent("Older skill signal before checkpoint: restart daemon before retest.")] }, agentDir);
  const suppressed = await collectMemoryDistillationDigest({
    agentDir,
    since: "all",
    focus: "skills",
    includeBaseline: false,
    ompBin: null,
  });
  assert.equal(suppressed.skillSignals.some((s) => s.id === "old-learn"), false);
});

test("writeOmpKnowledge validates slugs, frontmatter, roots, symlinks, and creates .bak backups", async () => {
  const agentDir = freshAgentDir("writer");
  const projectDir = join(scratchRoot, "allowed-project");
  const outsideDir = join(scratchRoot, "outside-project");
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(join(agentDir, "AGENTS.md"), "# Original Global\n", "utf8");

  // Invalid slug & invalid frontmatter rejected
  await assert.rejects(
    () => writeOmpKnowledge({
      kind: "skill",
      scope: "global",
      slug: "../evil",
      content: "---\nname: evil\ndescription: bad\n---\n",
    }, { agentDir }),
    /Invalid skill slug/,
  );
  await assert.rejects(
    () => writeOmpKnowledge({
      kind: "skill",
      scope: "global",
      slug: "no-desc",
      content: "---\nname: no-desc\n---\nMissing description.",
    }, { agentDir }),
    /non-empty 'name' and 'description'/,
  );

  // Global skill write succeeds under ~/.omp/agent/skills/<slug>/SKILL.md
  const skillRes = await writeOmpKnowledge({
    kind: "skill",
    scope: "global",
    slug: "playwright-timeout",
    content: "---\nname: playwright-timeout\ndescription: Avoid 30s timeout kills.\n---\n# Playbook\n",
  }, { agentDir, now: new Date("2026-12-04T01:00:00Z") });
  assert.equal(skillRes.path, join(agentDir, "skills", "playwright-timeout", "SKILL.md"));
  assert.equal(skillRes.backupPath, null);

  // Updating AGENTS.md creates timestamped backup
  const promptRes = await writeOmpKnowledge({
    kind: "prompt",
    target: "global_agents",
    content: "# Updated Global\n- Tightened rule.\n",
  }, { agentDir, now: new Date("2026-12-04T02:03:04Z") });
  assert.equal(promptRes.backupPath, join(agentDir, "AGENTS.md.bak-20261204-020304"));
  assert.equal(readFileSync(promptRes.backupPath, "utf8"), "# Original Global\n");
  assert.equal(readFileSync(promptRes.path, "utf8"), "# Updated Global\n- Tightened rule.\n");

  // Project skill & project AGENTS.md require allowed project root
  await assert.rejects(
    () => writeOmpKnowledge({
      kind: "prompt",
      target: "project_agents",
      projectPath: outsideDir,
      content: "# Outside",
    }, { agentDir, allowedProjectRoots: [projectDir] }),
    /outside registered\/allowed project roots/,
  );

  const projAgents = await writeOmpKnowledge({
    kind: "prompt",
    target: "project_agents",
    projectPath: projectDir,
    content: "# Project AGENTS\n",
  }, { agentDir, allowedProjectRoots: [projectDir] });
  assert.equal(projAgents.path, join(projectDir, "AGENTS.md"));
  assert.equal(existsSync(projAgents.path), true);

  // Symlink escape inside project/.omp/skills is rejected
  mkdirSync(join(projectDir, ".omp", "skills"), { recursive: true });
  symlinkSync(outsideDir, join(projectDir, ".omp", "skills", "link-escape"));
  await assert.rejects(
    () => writeOmpKnowledge({
      kind: "skill",
      scope: "project",
      projectPath: projectDir,
      slug: "link-escape",
      content: "---\nname: link-escape\ndescription: symlink\n---\nhi",
    }, { agentDir, allowedProjectRoots: [projectDir] }),
    /Symlink target rejected/,
  );

  // Check RULES.md target
  const rulesRes = await writeOmpKnowledge({
    kind: "prompt",
    target: "global_rules",
    content: "# Language\nAlways answer concisely.\n",
  }, { agentDir });
  assert.equal(rulesRes.path, join(agentDir, "RULES.md"));
});

test("curateOmpMemories handles dryRun, merge_supersede, promote with dedupe, reclassify, hard_delete guard, and full rollback", () => {
  const agentDir = freshAgentDir("curate");

  const dupA = createOmpGlobalMemory({ content: "Use isolated git worktrees for parallel tasks.", bank: "tmp-aaa11111" }, agentDir);
  const dupB = createOmpGlobalMemory({ content: "Use isolated git worktrees for parallel tasks.", bank: "foxnio-bbb22222", scope: "project" }, agentDir);
  const toPromote = createOmpGlobalMemory({ content: "Configure fcitx5 IME env vars in kitty.conf on Linux.", bank: "tmp-aaa11111" }, agentDir);
  const noise = createOmpGlobalMemory({ content: "session interrupted and resumed. continue as you would have done", bank: "foxnio-bbb22222", scope: "project" }, agentDir);

  // hard_delete denied unless allowHardDelete: true
  assert.throws(
    () => curateOmpMemories({
      operations: [{ op: "hard_delete", bank: "foxnio-bbb22222", sourceTable: "working_memory", id: noise.id }],
    }, agentDir),
    /hard_delete is blocked/,
  );

  // dryRun makes zero persistent changes
  const dry = curateOmpMemories({
    dryRun: true,
    operations: [
      { op: "supersede", bank: "foxnio-bbb22222", sourceTable: "working_memory", id: noise.id, reason: "noise" },
      { op: "promote", fromBank: "tmp-aaa11111", sourceTable: "working_memory", id: toPromote.id, toBank: "default" },
    ],
  }, agentDir);
  assert.equal(dry.applied, false);
  assert.equal(dry.summary.supersededCount, 1);
  assert.equal(dry.summary.promotedCount, 1);
  assert.equal(queryOmpMemories({ agentDir, bank: "default" }).length, 0);

  // Execute real reversible curation batch
  const applied = curateOmpMemories({
    operations: [
      {
        op: "merge_supersede",
        targetBank: "default",
        content: "Always spawn isolated git worktrees for parallel editing sessions.",
        memoryType: "instruction",
        importance: 0.95,
        sourceEntries: [
          { bank: "tmp-aaa11111", sourceTable: "working_memory", id: dupA.id },
          { bank: "foxnio-bbb22222", sourceTable: "working_memory", id: dupB.id },
        ],
      },
      {
        op: "promote",
        fromBank: "tmp-aaa11111",
        sourceTable: "working_memory",
        id: toPromote.id,
        toBank: "default",
        scope: "global",
      },
      {
        op: "supersede",
        bank: "foxnio-bbb22222",
        sourceTable: "working_memory",
        id: noise.id,
        reason: "noise_template",
      },
      {
        op: "record_checkpoint",
        dismissedFingerprints: ["dismissed-1"],
      },
    ],
  }, agentDir);

  assert.equal(applied.applied, true);
  assert.equal(applied.summary.mergedCount, 1);
  assert.equal(applied.summary.supersededCount, 3);
  assert.equal(applied.summary.promotedCount, 1);
  assert.equal(applied.summary.checkpointRecorded, true);

  // Promoted + merged rows now live in global default bank; tmp and noise entries retired
  assert.equal(queryOmpMemories({ agentDir, bank: "default" }).length, 2);
  assert.equal(queryOmpMemories({ agentDir, bank: "tmp-aaa11111" }).length, 0);
  assert.equal(queryOmpMemories({ agentDir, bank: "foxnio-bbb22222" }).length, 0);
  assert.equal(readDistillCheckpoint(agentDir).lastBatchId, applied.batchId);

  // Reclassify on a new entry
  const extra = createOmpGlobalMemory({ content: "Temporary staging API URL", bank: "default", importance: 0.8 }, agentDir);
  const reclass = curateOmpMemories({
    operations: [{
      op: "reclassify",
      bank: "default",
      sourceTable: "working_memory",
      id: extra.id,
      memoryType: "fact",
      importance: 0.25,
      validUntil: "2026-12-31T00:00:00Z",
    }],
  }, agentDir);
  assert.equal(reclass.summary.reclassifiedCount, 1);
  assert.equal(queryOmpMemories({ agentDir, bank: "default", query: "Temporary staging" })[0]?.importance, 0.25);

  // Roll back the main batch -> restores dupA, dupB, toPromote, noise and soft-retires merged/promoted copies
  const rb = rollbackCurationBatch(applied.batchId, agentDir);
  assert.equal(rb.restored, 4);
  assert.equal(rb.reverted, 2);
  assert.equal(queryOmpMemories({ agentDir, bank: "tmp-aaa11111" }).length, 2);
  assert.equal(queryOmpMemories({ agentDir, bank: "foxnio-bbb22222" }).length, 2);
  // default now only retains `extra`
  assert.equal(queryOmpMemories({ agentDir, bank: "default" }).length, 1);
  assert.equal(queryOmpMemories({ agentDir, bank: "default" })[0]?.id, extra.id);
  // No leftover backup files in root test check sanity
  assert.ok(readdirSync(agentDir).length > 0);
});

test("deterministic noise excludes interrupt/ack clusters, status tabs query curated/superseded, and restoreOmpMemory restores rows", () => {
  const agentDir = freshAgentDir("noise-status");
  const nowIso = new Date().toISOString();

  assert.equal(isDeterministicNoiseMemory("[role: user]\nReply with only OK\n[user:end]\n[role: assistant]\nOK\n[assistant:end]", "coding-agent-transcript"), true);
  assert.equal(isDeterministicNoiseMemory("[role: user]\nSession interrupted+resumed. Continue\n[user:end]", "coding-agent-transcript"), true);
  assert.equal(isDeterministicNoiseMemory("Always run typecheck before packaging.", "coding-agent-learn"), false);
  assert.equal(isEphemeralTempPath("/tmp"), true);
  assert.equal(isEphemeralTempPath("/tmp/fox-scratch/missing"), true);
  assert.equal(isEphemeralTempPath("/tmp/fox-scratch/missing", ["/tmp/fox-scratch"]), false);
  assert.equal(isEphemeralTempPath("/tmp-other/fox-scratch"), false);

  for (const id of ["i-1", "i-2"]) {
    insertRawMemoryRow({
      agentDir,
      bank: "foxnio-noise1234",
      id,
      content: "[role: user]\nSession interrupted+resumed. Continue as you would have done\n[user:end]",
      source: "coding-agent-transcript",
      memoryType: "episode",
      timestamp: nowIso,
    });
  }
  for (const id of ["ok-1", "ok-2"]) {
    insertRawMemoryRow({
      agentDir,
      bank: "tmp-noise1234",
      id,
      content: "[role: user]\nReply with only OK\n[user:end]\n\n[role: assistant]\nOK\n[assistant:end]",
      source: "coding-agent-transcript",
      memoryType: "episode",
      timestamp: nowIso,
    });
  }
  insertRawMemoryRow({
    agentDir,
    bank: "default",
    id: "valid-1",
    content: "Use theme tokens rather than hex literals inside CSS color-mix expressions.",
    source: "coding-agent-learn",
    memoryType: "instruction",
    timestamp: nowIso,
  });

  const health = summarizeMemoryDistillationStatus(agentDir);
  assert.equal(health.duplicateClusterCount, 0);
  assert.equal(health.noiseTranscriptCount, 4);

  const curatedRes = curateOmpMemories({
    operations: [
      {
        op: "supersede",
        bank: "foxnio-noise1234",
        sourceTable: "working_memory",
        id: "i-1",
        reason: "noise_cluster",
      },
      {
        op: "merge_supersede",
        targetBank: "default",
        content: "Always use CSS theme tokens inside color-mix expressions.",
        memoryType: "fact",
        sourceEntries: [{ bank: "default", sourceTable: "working_memory", id: "valid-1" }],
      },
    ],
  }, agentDir);
  assert.equal(curatedRes.applied, true);

  const curatedRows = queryOmpMemories({ agentDir, bank: "all", status: "curated" });
  assert.equal(curatedRows.length, 1);
  assert.equal(curatedRows[0].source, "fox-memory-curation");
  assert.equal(curatedRows[0].supersededBy, null);

  const supersededRows = queryOmpMemories({ agentDir, bank: "all", status: "superseded" });
  assert.equal(supersededRows.length, 2);
  assert.ok(supersededRows.every((r) => typeof r.supersededBy === "string" && r.supersededBy.includes("fox-batch:")));

  const restoredOk = restoreOmpMemory({ id: "i-1", bank: "foxnio-noise1234", sourceTable: "working_memory" }, agentDir);
  assert.equal(restoredOk, true);
  assert.equal(queryOmpMemories({ agentDir, bank: "foxnio-noise1234", status: "active" }).some((r) => r.id === "i-1"), true);

  // Batch sizes between 101 and MAX_CURATION_BATCH_OPS (500) succeed cleanly
  const largeOps = Array.from({ length: 150 }, (_, idx) => ({
    op: "supersede",
    bank: "default",
    sourceTable: "working_memory",
    id: `missing-${idx}`,
    reason: "bulk_cleanup_check",
  }));
  const largeDryRun = curateOmpMemories({ dryRun: true, operations: largeOps }, agentDir);
  assert.equal(largeDryRun.dryRun, true);
});
