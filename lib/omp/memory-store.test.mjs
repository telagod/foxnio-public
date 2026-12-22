import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after, beforeEach } from "node:test";
import {
  createOmpGlobalMemory,
  deleteOmpMemory,
  listOmpMemoryBanks,
  mergeOmpMnemopiDir,
  migrateLegacyFoxMemoryMdToNative,
  openReadOnlyDb,
  openWritableDb,
  queryOmpMemories,
  readOmpMemoryConfigStatus,
  resolveBankDbPath,
  updateOmpMemory,
} from "./memory-store.ts";

const scratchRoot = realpathSync(mkdtempSync(join(tmpdir(), "omp-memory-store-test-")));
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

test("resolveBankDbPath validates bank names and blocks path traversal", () => {
  const agentDir = freshAgentDir("path-check");
  assert.equal(resolveBankDbPath("default", agentDir), join(agentDir, "memories", "mnemopi", "mnemopi.db"));
  assert.equal(
    resolveBankDbPath("foxnio-abc12345", agentDir),
    join(agentDir, "memories", "mnemopi", "banks", "foxnio-abc12345", "mnemopi.db"),
  );
  assert.throws(() => resolveBankDbPath("../escape", agentDir), /Invalid Mnemopi bank name/);
  assert.throws(() => resolveBankDbPath("foo/bar", agentDir), /Invalid Mnemopi bank name/);
  assert.throws(() => resolveBankDbPath("..", agentDir), /Invalid Mnemopi bank name/);
});

test("a closed WAL bank reopens for queries without changing the file or permitting writes", () => {
  const dbPath = join(freshAgentDir("closed # wal"), "mnemopi.db");
  assert.throws(() => openReadOnlyDb(dbPath));
  assert.equal(existsSync(dbPath), false);
  const writer = openWritableDb(dbPath);
  writer.exec("CREATE TABLE sample (n INTEGER); INSERT INTO sample VALUES (7)");
  writer.close();
  const before = readFileSync(dbPath);
  const reader = openReadOnlyDb(dbPath);
  try {
    assert.equal(reader.prepare("SELECT n FROM sample").get().n, 7);
    assert.throws(() => reader.exec("DELETE FROM sample"), /read.?only/i);
  } finally {
    reader.close();
  }
  assert.deepEqual(readFileSync(dbPath), before);
});

test("create, list banks, CJK/punctuation query, update, and delete work end-to-end", () => {
  const agentDir = freshAgentDir("crud");
  assert.deepEqual(listOmpMemoryBanks(agentDir), []);

  const createdDefault = createOmpGlobalMemory(
    {
      content: "中文配置规范：禁止执行 git push，测试使用 bun test (#352).",
      memoryType: "instruction",
      importance: 0.9,
      bank: "default",
    },
    agentDir,
  );
  const createdProject = createOmpGlobalMemory(
    {
      content: "Project repo uses /tmp/cache and Tauri 2 desktop bundle.",
      memoryType: "fact",
      importance: 0.7,
      bank: "foxnio-1234abcd",
      scope: "project",
    },
    agentDir,
  );

  // Also insert an episodic entry and structured fact directly into project bank
  const projDb = new DatabaseSync(resolveBankDbPath("foxnio-1234abcd", agentDir));
  projDb.prepare(
    "INSERT INTO episodic_memory (id, content, source, timestamp, memory_type, scope, importance) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("ep-1", "Migrated sidebar layout to collapsible project rows", "session-1", "2026-12-03T12:00:00Z", "summary", "project", 0.6);
  projDb.prepare(
    "INSERT INTO facts (fact_id, session_id, subject, predicate, object, confidence) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("fact-1", "s-1", "FOXNIO", "targets", "Linux amd64 deb", 0.95);
  projDb.close();

  const banks = listOmpMemoryBanks(agentDir);
  assert.equal(banks.length, 2);
  assert.equal(banks[0].bank, "default");
  assert.equal(banks[0].workingCount, 1);
  assert.equal(banks[1].bank, "foxnio-1234abcd");
  assert.equal(banks[1].workingCount, 1);
  assert.equal(banks[1].episodicCount, 1);
  assert.equal(banks[1].factsCount, 1);
  assert.equal(banks[1].totalCount, 3);

  // Unfiltered "all" query lists global default bank entries before project banks
  const allUnfiltered = queryOmpMemories({ agentDir, bank: "all" });
  assert.equal(allUnfiltered.length, 4);
  assert.equal(allUnfiltered[0].bank, "default");

  // Search with CJK + punctuation tokens never throws FTS5 syntax errors
  const cjkHits = queryOmpMemories({ agentDir, bank: "all", query: "中文配置 #352 bun" });
  assert.equal(cjkHits.length, 1);
  assert.equal(cjkHits[0].id, createdDefault.id);

  // Search project facts
  const factHits = queryOmpMemories({ agentDir, bank: "foxnio-1234abcd", sourceTable: "facts", query: "Linux deb" });
  assert.equal(factHits.length, 1);
  assert.equal(factHits[0].content, "FOXNIO targets Linux amd64 deb");

  // Update working memory
  const updated = updateOmpMemory(
    {
      id: createdDefault.id,
      bank: "default",
      sourceTable: "working_memory",
      content: "Updated rule: always use umask 0022 with bun test.",
    },
    agentDir,
  );
  assert.equal(updated?.content, "Updated rule: always use umask 0022 with bun test.");
  assert.equal(queryOmpMemories({ agentDir, bank: "default", query: "umask 0022" }).length, 1);

  // Delete working + facts
  assert.equal(deleteOmpMemory({ id: createdProject.id, bank: "foxnio-1234abcd", sourceTable: "working_memory" }, agentDir), true);
  assert.equal(deleteOmpMemory({ id: "fact-1", bank: "foxnio-1234abcd", sourceTable: "facts" }, agentDir), true);
  assert.equal(deleteOmpMemory({ id: "missing", bank: "default", sourceTable: "working_memory" }, agentDir), false);
});

test("migrateLegacyFoxMemoryMdToNative imports legacy rules idempotently and tracks pending count", () => {
  const agentDir = freshAgentDir("migrate");
  process.env.PI_CODING_AGENT_DIR = agentDir;
  mkdirSync(join(agentDir, "omp-web", "fox"), { recursive: true });
  writeFileSync(
    join(agentDir, "omp-web", "fox", "MEMORY.md"),
    [
      "# FOX Personal Memory",
      "",
      "<!-- comment -->",
      "- Prefer OMP native capabilities over custom subsystems.",
      "* Never force-push or rewrite history.",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(agentDir, "config.yml"),
    "memory:\n  backend: mnemopi\nmnemopi:\n  scoping: per-project-tagged\nautolearn:\n  enabled: true\n",
    "utf8",
  );

  const beforeStatus = readOmpMemoryConfigStatus(agentDir);
  assert.equal(beforeStatus.backend, "mnemopi");
  assert.equal(beforeStatus.scoping, "per-project-tagged");
  assert.equal(beforeStatus.autolearnEnabled, true);
  assert.equal(beforeStatus.legacyFoxMemoryExists, true);
  assert.equal(beforeStatus.legacyFoxMemoryPendingCount, 2);

  const first = migrateLegacyFoxMemoryMdToNative(agentDir);
  assert.deepEqual(first, { migrated: 2, skipped: 0, total: 2 });

  const afterStatus = readOmpMemoryConfigStatus(agentDir);
  assert.equal(afterStatus.legacyFoxMemoryPendingCount, 0);

  const second = migrateLegacyFoxMemoryMdToNative(agentDir);
  assert.deepEqual(second, { migrated: 0, skipped: 2, total: 2 });
});

test("mergeOmpMnemopiDir merges default and project banks idempotently without mutating source", () => {
  const srcAgentDir = freshAgentDir("merge-src");
  const dstAgentDir = freshAgentDir("merge-dst");

  // Populate source default + named bank including optional tables (triples, annotations, memory_embeddings)
  const srcDefault = createOmpGlobalMemory({ content: "Source global rule A", bank: "default" }, srcAgentDir);
  createOmpGlobalMemory({ content: "Source global rule B", bank: "default" }, srcAgentDir);
  createOmpGlobalMemory({ content: "Repo X design note", bank: "repox-1111aaaa", scope: "project" }, srcAgentDir);

  const srcDefaultPath = resolveBankDbPath("default", srcAgentDir);
  const srcDb = new DatabaseSync(srcDefaultPath);
  srcDb.exec(`
    CREATE TABLE annotations (id INTEGER PRIMARY KEY AUTOINCREMENT, memory_id TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL);
    CREATE UNIQUE INDEX idx_annot_unique ON annotations(memory_id, kind, value);
    CREATE TABLE memory_embeddings (memory_id TEXT PRIMARY KEY, embedding_json TEXT NOT NULL, model TEXT);
  `);
  srcDb.prepare("INSERT INTO annotations (memory_id, kind, value) VALUES (?, ?, ?)").run(srcDefault.id, "tag", "policy");
  srcDb.prepare("INSERT INTO memory_embeddings (memory_id, embedding_json, model) VALUES (?, ?, ?)").run(srcDefault.id, "[0.1,0.2]", "bge");
  srcDb.prepare("INSERT INTO triples (subject, predicate, object) VALUES (?, ?, ?)").run("FOX", "uses", "Mnemopi");
  srcDb.close();

  // Pre-seed destination with Source global rule A to verify dedup
  const dstExistingDb = resolveBankDbPath("default", dstAgentDir);
  mkdirSync(join(dstAgentDir, "memories", "mnemopi"), { recursive: true });
  const preSrcBytes = readFileSync(srcDefaultPath);

  const firstMerge = mergeOmpMnemopiDir(srcAgentDir, dstAgentDir);
  assert.equal(firstMerge.banksCopied, 2);
  assert.ok(firstMerge.rowsMerged >= 6);
  assert.equal(existsSync(dstExistingDb), true);

  // Verify source database binary wasn't modified
  assert.deepEqual(readFileSync(srcDefaultPath), preSrcBytes);

  // Verify optional tables copied into destination
  const dstDb = openReadOnlyDb(dstExistingDb);
  assert.equal((dstDb.prepare("SELECT COUNT(*) AS c FROM annotations").get()).c, 1);
  assert.equal((dstDb.prepare("SELECT COUNT(*) AS c FROM memory_embeddings").get()).c, 1);
  assert.equal((dstDb.prepare("SELECT COUNT(*) AS c FROM triples").get()).c, 1);
  dstDb.close();

  // Second merge is strictly idempotent
  const secondMerge = mergeOmpMnemopiDir(srcAgentDir, dstAgentDir);
  assert.deepEqual(secondMerge, { banksCopied: 0, rowsMerged: 0 });
});
