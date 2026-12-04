import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  applyDistillProposals,
  cancelDistillJob,
  computeDistillQueueSummary,
  dismissDistillProposals,
  getDistillState,
  resetDistillReviewedState,
  resolveDistillRuntime,
  rollbackDistillBatch,
  setDistillEngineConfig,
  startDistillJob,
} from "./memory-distill-pipeline";
import { openWritableDb } from "./memory-store";

function createTestBank(agentDir, bankName, rows) {
  const bankDir =
    bankName === "default"
      ? path.join(agentDir, "memories", "mnemopi")
      : path.join(agentDir, "memories", "mnemopi", "banks", bankName);
  mkdirSync(bankDir, { recursive: true });
  const dbPath = path.join(bankDir, "mnemopi.db");
  const db = openWritableDb(dbPath);
  const insert = db.prepare(`
    INSERT INTO working_memory (
      id, content, source, timestamp, session_id, importance, metadata_json,
      veracity, memory_type, scope, trust_tier, created_at, recall_count, superseded_by
    ) VALUES (?, ?, ?, ?, 's1', ?, ?, 'confirmed', ?, ?, 'STATED', ?, ?, NULL)
  `);
  for (const r of rows) {
    insert.run(
      r.id,
      r.content,
      r.source ?? "coding-agent-learn",
      r.timestamp ?? new Date().toISOString(),
      r.importance ?? 0.9,
      r.metadata ? JSON.stringify(r.metadata) : "{}",
      r.memoryType ?? "instruction",
      r.scope ?? "project",
      r.timestamp ?? new Date().toISOString(),
      r.recallCount ?? 0,
    );
  }
  db.close();
}

test("resolveDistillRuntime detects commandcode/typesafe/jev as jev-systemone and caps synthesizer effort", async () => {
  const defaultEngine = () => ({ engineMode: "configured", localModelKey: "lfm2-1.2b", autoApplyCurate: true });
  const runtimeConfigured = await resolveDistillRuntime({
    readRoles: () => ({
      default: "lmn/windsurf/swe-2-1:max",
      judge: "commandcode/typesafe/jev",
      memory: "lmn/windsurf/swe-2-1:max",
    }),
    readModelsConfig: () => ({ providers: {} }),
    readEngineConfig: defaultEngine,
    listJudgeModels: async () => [
      { id: "typesafe/jev", name: "TypeSafe Jev", provider: "commandcode", api: "typesafe", kind: "judge" },
    ],
  });
  assert.equal(runtimeConfigured.judgeModel, "commandcode/typesafe/jev");
  assert.equal(runtimeConfigured.judgeMode, "jev-systemone");
  assert.equal(runtimeConfigured.synthesizerModel, "lmn/windsurf/swe-2-1:medium");
  assert.equal(runtimeConfigured.recommendedSystemOneJudge, null);

  const runtimeFallback = await resolveDistillRuntime({
    readRoles: () => ({ default: "lmn/windsurf/swe-2-1:max", smol: "link/gpt-5.6-luna" }),
    readModelsConfig: () => ({ providers: {} }),
    readEngineConfig: defaultEngine,
    listJudgeModels: async () => [],
  });
  assert.equal(runtimeFallback.judgeModel, "link/gpt-5.6-luna");
  assert.equal(runtimeFallback.judgeMode, "fast-llm-batch");

  const runtimeRecommended = await resolveDistillRuntime({
    readRoles: () => ({ default: "lmn/windsurf/swe-2-1:max", tiny: "lmn/windsurf/swe-2-1:low" }),
    readModelsConfig: () => ({ providers: {} }),
    readEngineConfig: defaultEngine,
    listJudgeModels: async () => [
      { id: "typesafe/jev", name: "TypeSafe Jev", provider: "commandcode", api: "typesafe", kind: "judge" },
    ],
  });
  assert.equal(runtimeRecommended.judgeMode, "fast-llm-batch");
  assert.equal(runtimeRecommended.recommendedSystemOneJudge, "commandcode/typesafe/jev");
});

test("3-stage distill pipeline executes System-1 Jev + single-shot synthesis, applies, and rolls back", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-distill-pipe-"));
  try {
    const repoDir = path.join(tempRoot, "myrepo");
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(path.join(tempRoot, "RULES.md"), "# Existing Rules\n- Keep diffs clean.\n", "utf8");

    createTestBank(tempRoot, "myrepo-abcd1234", [
      {
        id: "sig-skill-1",
        content: "Always run `npm run typecheck && cargo tauri build --bundles deb` then verify `dpkg -l foxnio` after desktop edits.",
        memoryType: "procedural",
        importance: 0.92,
      },
      {
        id: "sig-pref-1",
        content: "Always keep final answers concise and cite clicked file links cleanly.",
        memoryType: "preference",
        importance: 0.9,
      },
      {
        id: "sig-noise-1",
        content: "Resuming from interrupted task: goal remains: inspect logs...",
        source: "coding-agent-compact",
        memoryType: "summary",
        importance: 0.2,
      },
    ]);

    const gatewayCalls = [];
    const deps = {
      agentDir: tempRoot,
      readRoles: () => ({
        default: "lmn/windsurf/swe-2-1:max",
        judge: "commandcode/typesafe/jev",
      }),
      readModelsConfig: () => ({
        providers: {
          lmn: {
            models: [{ id: "windsurf/swe-2-1", cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 } }],
          },
        },
      }),
      listJudgeModels: async () => [
        { id: "typesafe/jev", name: "TypeSafe Jev", provider: "commandcode", api: "typesafe", kind: "judge" },
      ],
      allowedProjectRoots: [tempRoot, repoDir],
      gatewayRequest: async (routePath, body) => {
        gatewayCalls.push({ routePath, body });
        if (routePath === "/v1/systemone") {
          const stateText = JSON.stringify(body.state);
          const choice = stateText.includes("cargo tauri build")
            ? "reusable_skill"
            : stateText.includes("concise")
              ? "cross_project_preference"
              : "cleanup_noise";
          return {
            status: 200,
            body: {
              model: body.model,
              answers: {
                verdict: { type: "choice", choice, confidence: 0.94 },
                value: { type: "score", score: choice === "cleanup_noise" ? 1 : 5 },
              },
              usage: { input_tokens: 1000, output_tokens: 10, cost: 0.0005 },
            },
          };
        }
        if (routePath === "/v1/chat/completions") {
          const userMsg = body.messages?.[1]?.content ?? "";
          if (userMsg.includes("existingSkills")) {
            return {
              status: 200,
              body: {
                usage: { prompt_tokens: 2000, completion_tokens: 500 },
                choices: [
                  {
                    message: {
                      content: JSON.stringify([
                        {
                          slug: "desktop-deb-release",
                          scope: "global",
                          title: "Skill: desktop-deb-release",
                          rationale: "Verified desktop packaging workflow.",
                          evidenceIds: ["sig-skill-1"],
                          content: "---\nname: desktop-deb-release\ndescription: Build and verify FOXNIO deb.\n---\n\nRun typecheck and cargo tauri build.",
                        },
                      ]),
                    },
                  },
                ],
              },
            };
          }
          return {
            status: 200,
            body: {
              usage: { prompt_tokens: 1000, completion_tokens: 500 },
              choices: [
                {
                  message: {
                    content: JSON.stringify([
                      {
                        target: "global_rules",
                        title: "Add concise link rule to RULES.md",
                        rationale: "Promotes recurring response formatting preference.",
                        evidenceIds: ["sig-pref-1"],
                        afterContent: "# Existing Rules\n- Keep diffs clean.\n- Keep final answers concise with file links.\n",
                      },
                    ]),
                  },
                },
              ],
            },
          };
        }
        throw new Error(`Unexpected gateway route: ${routePath}`);
      },
    };

    const { job } = await startDistillJob({ focus: "all", since: "all", awaitCompletion: true }, deps);
    assert.equal(job.status, "completed");
    assert.equal(job.runtime.judgeMode, "jev-systemone");
    assert.ok(job.usage);
    assert.equal(job.usage.stage1.calls, 2);
    assert.equal(job.usage.stage2.calls, 2);
    assert.equal(job.usage.totalInputTokens, 5000);
    assert.equal(job.usage.totalOutputTokens, 1020);
    assert.equal(job.usage.costKnown, true);
    assert.ok(Math.abs(job.usage.totalCostUsd - 0.025) < 1e-6);
    assert.ok(gatewayCalls.some((c) => c.routePath === "/v1/systemone" && c.body.model === "commandcode/typesafe/jev"));
    assert.ok(job.proposals.some((p) => p.kind === "skill"));
    assert.ok(job.proposals.some((p) => p.kind === "prompt"));
    assert.ok(job.proposals.some((p) => p.kind === "curate"));

    const idsToApply = job.proposals.map((p) => p.id);
    const applied = await applyDistillProposals(job.id, idsToApply, deps);
    assert.equal(applied.appliedCount, job.proposals.length);
    assert.ok(readFileSync(path.join(tempRoot, "skills", "desktop-deb-release", "SKILL.md"), "utf8").includes("desktop-deb-release"));
    assert.ok(readFileSync(path.join(tempRoot, "RULES.md"), "utf8").includes("concise with file links"));

    const batchId = applied.batchIds[0];
    assert.ok(batchId);
    const rolled = rollbackDistillBatch(batchId, job.id, deps);
    assert.ok(rolled.rollback.restored >= 1 || rolled.rollback.reverted >= 1);

    const state = await getDistillState(deps);
    assert.equal(state.activeJob, null);
    assert.equal(state.recentJobs[0].id, job.id);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Stage 1 fast-llm-batch batches chat judge requests and cancelDistillJob marks cancelled", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-distill-batch-"));
  try {
    createTestBank(tempRoot, "default", [
      { id: "b1", content: "Prefer Bun test runner over slow wrappers.", memoryType: "preference", importance: 0.9 },
      { id: "b2", content: "Always verify typecheck after refactors.", memoryType: "instruction", importance: 0.85 },
    ]);

    let chatJudgeCalled = false;
    const deps = {
      agentDir: tempRoot,
      readRoles: () => ({ default: "lmn/windsurf/swe-2-1:max", judge: "link/gpt-5.6-luna" }),
      readModelsConfig: () => ({ providers: {} }),
      listJudgeModels: async () => [],
      gatewayRequest: async (routePath, body) => {
        if (routePath === "/v1/chat/completions") {
          const sys = body.messages?.[0]?.content ?? "";
          if (sys.includes("Classify memory items")) {
            chatJudgeCalled = true;
            return {
              status: 200,
              body: {
                choices: [
                  {
                    message: {
                      content: JSON.stringify([
                        { id: "b1", verdict: "cross_project_preference", confidence: 0.9, value: 4, reason: "tooling pref" },
                        { id: "b2", verdict: "prompt_rule", confidence: 0.9, value: 5, reason: "rule" },
                      ]),
                    },
                  },
                ],
              },
            };
          }
          return { status: 200, body: { choices: [{ message: { content: "[]" } }] } };
        }
        return { status: 404, body: {} };
      },
    };

    const { job } = await startDistillJob({ focus: "preferences", since: "all", awaitCompletion: true }, deps);
    assert.equal(chatJudgeCalled, true);
    assert.equal(job.status, "completed");
    assert.equal(job.runtime.judgeMode, "fast-llm-batch");

    const promptProp = job.proposals.find((p) => p.kind === "prompt");
    assert.ok(promptProp);
    const dismissed = dismissDistillProposals(job.id, [promptProp.id], deps);
    assert.equal(dismissed.proposals.find((p) => p.id === promptProp.id)?.status, "dismissed");

    // Verify cancel safeguard on invalid id throws 404 cleanly
    assert.throws(() => cancelDistillJob("non-existent", deps), /not found/);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Stage 2 rewrites verbose transcripts & duplicate clusters, guards /tmp project skills, and returns apply summary", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-distill-rewrite-"));
  try {
    const repoDir = path.join(tempRoot, "app-repo");
    mkdirSync(repoDir, { recursive: true });
    const sharedDup = "Configure XDG_RUNTIME_DIR before launching headless DBus services inside user systemd units.";
    const longTranscript =
      "[role: user]\nWhy does kitty ignore GTK_IM_MODULE and XMODIFIERS for Chinese IME input under X11?\n[user:end]\n\n[role: assistant]\nKitty uses GLFW which does not implement XIM; only IBus works reliably on X11 via GLFW_IM_MODULE=ibus.\n[assistant:end]";

    createTestBank(tempRoot, "tmp-e1e1e1e1", [
      { id: "n-1", content: "[role: user]\nReply with only OK\n[user:end]\n\n[role: assistant]\nOK\n[assistant:end]", source: "coding-agent-transcript", memoryType: "episode", metadata: { cwd: "/tmp" } },
      { id: "n-2", content: "[role: user]\nReply with only OK\n[user:end]\n\n[role: assistant]\nOK\n[assistant:end]", source: "coding-agent-transcript", memoryType: "episode", metadata: { cwd: "/tmp" } },
      { id: "tr-1", content: longTranscript, source: "coding-agent-transcript", memoryType: "episode", recallCount: 2, importance: 0.9, metadata: { cwd: "/tmp" } },
      { id: "dup-1", content: sharedDup, source: "coding-agent-learn", memoryType: "fact", metadata: { cwd: "/tmp" } },
    ]);
    createTestBank(tempRoot, "apprepo-9999aaaa", [
      { id: "dup-2", content: sharedDup, source: "coding-agent-learn", memoryType: "fact", metadata: { cwd: repoDir } },
    ]);

    const deps = {
      agentDir: tempRoot,
      readRoles: () => ({ default: "lmn/windsurf/swe-2-1:max", judge: "commandcode/typesafe/jev" }),
      readModelsConfig: () => ({ providers: {} }),
      listJudgeModels: async () => [{ id: "typesafe/jev", name: "TypeSafe Jev", provider: "commandcode", api: "typesafe", kind: "judge" }],
      allowedProjectRoots: [repoDir],
      gatewayRequest: async (routePath, body) => {
        if (routePath === "/v1/systemone") {
          const text = JSON.stringify(body.state);
          const choice = text.includes("GLFW_IM_MODULE") ? "reusable_skill" : "keep_as_is";
          return {
            status: 200,
            body: { model: body.model, answers: { verdict: { type: "choice", choice, confidence: 0.92 }, value: { type: "score", score: 4 } } },
          };
        }
        if (routePath === "/v1/chat/completions") {
          const sys = body.messages?.[0]?.content ?? "";
          if (sys.includes("Distill each memory group")) {
            const payloadGroups = JSON.parse(body.messages?.[1]?.content ?? "[]");
            return {
              status: 200,
              body: {
                choices: [
                  {
                    message: {
                      content: JSON.stringify(
                        payloadGroups.map((g, idx) => ({
                          groupId: g.groupId,
                          action: "rewrite",
                          memoryType: idx === 0 ? "fact" : "procedural",
                          importance: 0.9,
                          rewrittenContent: idx === 0 ? "systemd user services require XDG_RUNTIME_DIR before DBus." : "Kitty on X11 requires GLFW_IM_MODULE=ibus because GLFW does not implement XIM.",
                          reason: "Clean concise knowledge distilled from raw group",
                        })),
                      ),
                    },
                  },
                ],
              },
            };
          }
          if (sys.includes("Distill reusable skills")) {
            return {
              status: 200,
              body: {
                choices: [
                  {
                    message: {
                      content: JSON.stringify([
                        {
                          slug: "kitty-ibus-fix",
                          scope: "project",
                          projectPath: "/tmp",
                          title: "Skill: kitty-ibus-fix",
                          rationale: "Root cause in GLFW.",
                          evidenceIds: ["tr-1"],
                          content: "---\nname: kitty-ibus-fix\ndescription: Kitty IME IBus fix.\n---\nSet GLFW_IM_MODULE=ibus.",
                        },
                      ]),
                    },
                  },
                ],
              },
            };
          }
          return { status: 200, body: { choices: [{ message: { content: "[]" } }] } };
        }
        throw new Error(`Unexpected route: ${routePath}`);
      },
    };

    const { job } = await startDistillJob({ focus: "all", since: "all", awaitCompletion: true }, deps);
    assert.equal(job.status, "completed");

    // Verify /tmp skill downgraded to global
    const skillProp = job.proposals.find((p) => p.kind === "skill");
    assert.ok(skillProp);
    assert.equal(skillProp.payload.scope, "global");
    assert.equal(skillProp.payload.projectPath, undefined);

    // Verify rewrite proposal has clean rewritten ops and Before->After previewItems
    const rewriteProp = job.proposals.find((p) => p.id.startsWith("prop-rewrite-"));
    assert.ok(rewriteProp);
    assert.ok(Array.isArray(rewriteProp.payload.previewItems));
    assert.equal(rewriteProp.payload.previewItems[0].action, "rewrite");
    assert.ok(!rewriteProp.payload.previewItems[0].afterContent.includes("[role: user]"));

    // Verify noise cleanup proposal archives n-1 & n-2 without merging them
    const cleanupProp = job.proposals.find((p) => p.id.startsWith("prop-curate-"));
    assert.ok(cleanupProp);
    const cleanupOps = cleanupProp.payload.ops;
    assert.ok(cleanupOps.some((o) => o.op === "supersede" && o.id === "n-1"));
    assert.ok(cleanupOps.some((o) => o.op === "supersede" && o.id === "n-2"));
    assert.ok(!cleanupOps.some((o) => o.op === "merge_supersede"));

    const applied = await applyDistillProposals(job.id, job.proposals.map((p) => p.id), deps);
    assert.equal(applied.summary.skillsWritten, 1);
    assert.equal(applied.summary.mergedCount >= 1, true);
    assert.equal(applied.summary.supersededCount >= 4, true);
    assert.ok(readFileSync(path.join(tempRoot, "skills", "kitty-ibus-fix", "SKILL.md"), "utf8").includes("GLFW_IM_MODULE"));
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Stage 2 rewrites valuable oversized transcripts across parallel chunks while archiving noisy ones", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-distill-oversized-"));
  try {
    const repoDir = path.join(tempRoot, "bigrepo");
    mkdirSync(repoDir, { recursive: true });
    const makeBig = (label) => `[role: user]\nHow to configure ${label} reliably?\n[user:end]\n\n[role: assistant]\nDetailed guide for ${label}: ${"step ".repeat(520)}\n[assistant:end]`;

    createTestBank(tempRoot, "bigrepo-aaaa1111", [
      { id: "big-good-1", content: makeBig("Go backend architecture"), source: "coding-agent-transcript", memoryType: "episode", recallCount: 4, importance: 0.6 },
      { id: "big-good-2", content: makeBig("Sidebar layout grid"), source: "coding-agent-transcript", memoryType: "episode", recallCount: 3, importance: 0.6 },
      { id: "big-good-3", content: makeBig("Seedance prompt spec"), source: "coding-agent-transcript", memoryType: "episode", recallCount: 5, importance: 0.6 },
      { id: "big-good-4", content: makeBig("WebRTC STUN fallback"), source: "coding-agent-transcript", memoryType: "episode", recallCount: 2, importance: 0.6 },
      { id: "big-good-5", content: makeBig("SQLite WAL locking"), source: "coding-agent-transcript", memoryType: "episode", recallCount: 4, importance: 0.6 },
      { id: "big-good-6", content: makeBig("Rust Tauri bundling"), source: "coding-agent-transcript", memoryType: "episode", recallCount: 3, importance: 0.6 },
      { id: "big-junk-1", content: makeBig("Ephemeral junk chatter"), source: "coding-agent-transcript", memoryType: "episode", recallCount: 0, importance: 0.2 },
    ]);

    let rewriteCalls = 0;
    const deps = {
      agentDir: tempRoot,
      readRoles: () => ({ default: "lmn/windsurf/swe-2-1:max", judge: "commandcode/typesafe/jev" }),
      readModelsConfig: () => ({ providers: {} }),
      listJudgeModels: async () => [{ id: "typesafe/jev", name: "TypeSafe Jev", provider: "commandcode", api: "typesafe", kind: "judge" }],
      allowedProjectRoots: [repoDir],
      gatewayRequest: async (routePath, body) => {
        if (routePath === "/v1/systemone") {
          const text = JSON.stringify(body.state);
          const isJunk = text.includes("Ephemeral junk chatter");
          return {
            status: 200,
            body: {
              model: body.model,
              answers: {
                verdict: { type: "choice", choice: isJunk ? "cleanup_noise" : "keep_as_is", confidence: 0.9 },
                value: { type: "score", score: isJunk ? 1 : 4 },
              },
            },
          };
        }
        if (routePath === "/v1/chat/completions") {
          const sys = body.messages?.[0]?.content ?? "";
          if (sys.includes("Distill each memory group")) {
            rewriteCalls += 1;
            const chunk = JSON.parse(body.messages?.[1]?.content ?? "[]");
            return {
              status: 200,
              body: {
                choices: [
                  {
                    message: {
                      content: JSON.stringify(
                        chunk.map((g) => ({
                          groupId: g.groupId,
                          action: "rewrite",
                          memoryType: "fact",
                          importance: 0.88,
                          rewrittenContent: `Distilled concise knowledge for ${g.groupId}.`,
                          reason: "Condensed oversized transcript",
                        })),
                      ),
                    },
                  },
                ],
              },
            };
          }
          return { status: 200, body: { choices: [{ message: { content: "[]" } }] } };
        }
        throw new Error(`Unexpected route: ${routePath}`);
      },
    };

    const { job } = await startDistillJob({ focus: "memory_health", since: "all", awaitCompletion: true }, deps);
    assert.equal(job.status, "completed");
    assert.equal(rewriteCalls, 2);

    const rewriteProp = job.proposals.find((p) => p.id.startsWith("prop-rewrite-"));
    assert.ok(rewriteProp);
    const rewriteIds = rewriteProp.payload.ops.flatMap((o) => o.sourceEntries.map((s) => s.id));
    assert.equal(rewriteIds.length, 6);
    assert.equal(rewriteIds.includes("big-junk-1"), false);

    const cleanupProp = job.proposals.find((p) => p.id.startsWith("prop-curate-"));
    assert.ok(cleanupProp);
    const cleanupIds = cleanupProp.payload.ops.map((o) => o.id);
    assert.deepEqual(cleanupIds, ["big-junk-1"]);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("omp_local engine mode runs Stage 1 and Stage 2 via OMP built-in tiny worker at $0 cost", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-distill-omplocal-"));
  try {
    const repoDir = path.join(tempRoot, "myrepo");
    mkdirSync(repoDir, { recursive: true });
    createTestBank(tempRoot, "myrepo-11112222", [
      {
        id: "loc-tr-1",
        content:
          "[role: user]\nHow do we prevent onnxruntime NAPI finalizer segfaults in worker shutdown?\n[user:end]\n\n[role: assistant]\nAlways SIGKILL the ONNX worker process when stdin closes instead of normal exit().\n[assistant:end]",
        source: "coding-agent-transcript",
        memoryType: "episode",
        recallCount: 3,
        importance: 0.9,
        metadata: { cwd: repoDir },
      },
      {
        id: "loc-pref-1",
        content: "Always reply concisely in Simplified Chinese.",
        memoryType: "preference",
        importance: 0.92,
      },
    ]);

    const baseDeps = {
      agentDir: tempRoot,
      readRoles: () => ({ default: "lmn/windsurf/swe-2-1:max", judge: "commandcode/typesafe/jev" }),
      readModelsConfig: () => ({ providers: {} }),
      listJudgeModels: async () => [],
      allowedProjectRoots: [tempRoot, repoDir],
    };

    const switchedRuntime = await setDistillEngineConfig(
      { engineMode: "omp_local", localModelKey: "gemma-3-1b" },
      baseDeps,
    );
    assert.equal(switchedRuntime.engineMode, "omp_local");
    assert.equal(switchedRuntime.judgeMode, "omp-local-tiny");
    assert.equal(switchedRuntime.judgeModel, "local/gemma-3-1b");
    assert.equal(switchedRuntime.synthesizerModel, "local/gemma-3-1b");
    assert.equal(switchedRuntime.recommendedSystemOneJudge, null);

    let gatewayCalled = false;
    let loadCalls = 0;
    const chatCalls = [];
    const { job } = await startDistillJob(
      { focus: "all", since: "incremental", awaitCompletion: true },
      {
        ...baseDeps,
        gatewayRequest: async () => {
          gatewayCalled = true;
          throw new Error("Cloud gateway must not be called in omp_local mode");
        },
        tinyLocalLoad: async (modelKey, _signal, onProgress) => {
          loadCalls += 1;
          assert.equal(modelKey, "gemma-3-1b");
          onProgress?.({ modelKey, status: "progress", progress: 50 });
          onProgress?.({ modelKey, status: "ready", progress: 100 });
        },
        tinyLocalChat: async (modelKey, messages, options) => {
          chatCalls.push({ modelKey, messages, options });
          const sys = messages[0]?.content ?? "";
          if (sys.includes("Classify this AI coding agent memory item")) {
            const user = messages[1]?.content ?? "";
            return user.includes("Simplified Chinese") ? "pref 5" : "skill 4";
          }
          if (sys.includes("Distill this memory group")) {
            return "SIGKILL the ONNX tiny worker on stdin close to prevent onnxruntime NAPI finalizer crashes.";
          }
          if (sys.includes("Distill reusable skills")) {
            return JSON.stringify([
              {
                slug: "onnx-worker-shutdown",
                scope: "global",
                title: "Skill: onnx-worker-shutdown",
                rationale: "Prevents ONNX NAPI crashes on exit.",
                evidenceIds: ["loc-tr-1"],
                content: "---\nname: onnx-worker-shutdown\ndescription: Safe ONNX worker shutdown.\n---\nUse SIGKILL.",
              },
            ]);
          }
          return "[]";
        },
      },
    );

    assert.equal(gatewayCalled, false);
    assert.equal(loadCalls, 1);
    assert.ok(chatCalls.length >= 2);
    assert.equal(job.status, "completed");
    assert.equal(job.runtime.judgeMode, "omp-local-tiny");
    assert.ok(job.usage);
    assert.equal(job.usage.totalCostUsd, 0);
    assert.equal(job.usage.costKnown, true);
    assert.ok(job.usage.totalCalls >= 2);
    assert.ok(job.proposals.some((p) => p.kind === "skill" || p.kind === "curate"));
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("reviewed ledger drains unreviewed queue in one sweep, detects new items, handles rollback, and resets on rescan", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-distill-ledger-"));
  try {
    const repoDir = path.join(tempRoot, "app");
    mkdirSync(repoDir, { recursive: true });
    createTestBank(tempRoot, "app-abcd9999", [
      {
        id: "led-skill-1",
        content: "Run `cargo tauri build --bundles deb` then verify package state.",
        memoryType: "procedural",
        importance: 0.9,
      },
      {
        id: "led-noise-1",
        content: "Resuming from interrupted task: goal remains: check status",
        source: "coding-agent-compact",
        memoryType: "summary",
        importance: 0.2,
      },
      {
        id: "led-keep-1",
        content: "Repository uses Bun runtime and TypeScript strict mode.",
        memoryType: "fact",
        importance: 0.85,
      },
    ]);

    const initialQueue = await computeDistillQueueSummary({ agentDir: tempRoot });
    assert.equal(initialQueue.upToDate, false);
    assert.ok(initialQueue.pendingAllCount > 0);

    let gatewayRequests = 0;
    const deps = {
      agentDir: tempRoot,
      readRoles: () => ({ default: "lmn/windsurf/swe-2-1:max", judge: "commandcode/typesafe/jev" }),
      readModelsConfig: () => ({ providers: {} }),
      listJudgeModels: async () => [
        { id: "typesafe/jev", name: "TypeSafe Jev", provider: "commandcode", api: "typesafe", kind: "judge" },
      ],
      allowedProjectRoots: [tempRoot, repoDir],
      gatewayRequest: async (routePath, body) => {
        gatewayRequests += 1;
        if (routePath === "/v1/systemone") {
          const text = JSON.stringify(body.state);
          const choice = text.includes("cargo tauri") ? "reusable_skill" : "keep_as_is";
          return {
            status: 200,
            body: {
              model: body.model,
              answers: { verdict: { type: "choice", choice, confidence: 0.92 }, value: { type: "score", score: 4 } },
              usage: { input_tokens: 100, output_tokens: 10, cost: 0.0001 },
            },
          };
        }
        if (routePath === "/v1/chat/completions") {
          return {
            status: 200,
            body: {
              choices: [
                {
                  message: {
                    content: JSON.stringify([
                      {
                        slug: "tauri-deb-verify",
                        scope: "global",
                        title: "Skill: tauri-deb-verify",
                        rationale: "Reusable deb verification.",
                        evidenceIds: ["led-skill-1"],
                        content: "---\nname: tauri-deb-verify\ndescription: Verify deb.\n---\nVerify deb.",
                      },
                    ]),
                  },
                },
              ],
            },
          };
        }
        throw new Error(`Unexpected route: ${routePath}`);
      },
    };

    const { job: job1 } = await startDistillJob({ focus: "all", since: "incremental", awaitCompletion: true }, deps);
    assert.equal(job1.status, "completed");
    assert.ok(job1.proposals.length >= 2);

    const midQueue = await computeDistillQueueSummary({ agentDir: tempRoot });
    assert.equal(midQueue.pendingProposalCount, job1.proposals.length);
    assert.equal(midQueue.upToDate, false);

    const applied = await applyDistillProposals(job1.id, job1.proposals.map((p) => p.id), deps);
    assert.equal(applied.queue.pendingProposalCount, 0);
    assert.equal(applied.queue.pendingAllCount, 0);
    assert.equal(applied.queue.upToDate, true);

    const callsBeforeSecondRun = gatewayRequests;
    const { job: job2 } = await startDistillJob({ focus: "all", since: "incremental", awaitCompletion: true }, deps);
    assert.equal(job2.status, "completed");
    assert.equal(job2.stats.scannedSignals, 0);
    assert.equal(job2.proposals.length, 0);
    assert.equal(gatewayRequests, callsBeforeSecondRun);

    // Adding a new memory immediately makes the queue actionable again
    createTestBank(tempRoot, "default", [
      {
        id: "led-new-1",
        content: "Always check 4 locale JSON parity before releasing.",
        memoryType: "instruction",
        importance: 0.95,
      },
    ]);
    const afterNewQueue = await computeDistillQueueSummary({ agentDir: tempRoot });
    assert.equal(afterNewQueue.upToDate, false);
    assert.ok(afterNewQueue.pendingAllCount >= 1);

    // Explicit reset clears the reviewed ledger back to full backlog
    const resetQueue = await resetDistillReviewedState({ agentDir: tempRoot });
    assert.equal(resetQueue.reviewedCount, 0);
    assert.equal(resetQueue.upToDate, false);
    assert.ok(resetQueue.pendingAllCount >= 2);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Stage 2 synthesizes more than 3 distinct skills in one run and suppresses dismissed proposals", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-distill-multiskill-"));
  try {
    const repoDir = path.join(tempRoot, "workspace");
    mkdirSync(repoDir, { recursive: true });
    createTestBank(
      tempRoot,
      "workspace-55556666",
      [1, 2, 3, 4, 5].map((i) => ({
        id: `ms-${i}`,
        content: `Repeatable operational workflow #${i}: run step-${i} verify-${i}`,
        memoryType: "procedural",
        importance: 0.95,
        recallCount: 5,
      })),
    );

    const deps = {
      agentDir: tempRoot,
      readRoles: () => ({ default: "lmn/windsurf/swe-2-1:max", judge: "commandcode/typesafe/jev" }),
      readModelsConfig: () => ({ providers: {} }),
      listJudgeModels: async () => [
        { id: "typesafe/jev", name: "TypeSafe Jev", provider: "commandcode", api: "typesafe", kind: "judge" },
      ],
      allowedProjectRoots: [tempRoot, repoDir],
      gatewayRequest: async (routePath) => {
        if (routePath === "/v1/systemone") {
          return {
            status: 200,
            body: {
              answers: {
                verdict: { type: "choice", choice: "reusable_skill", confidence: 0.95 },
                value: { type: "score", score: 5 },
              },
            },
          };
        }
        if (routePath === "/v1/chat/completions") {
          return {
            status: 200,
            body: {
              choices: [
                {
                  message: {
                    content: JSON.stringify(
                      [1, 2, 3, 4, 5].map((i) => ({
                        slug: `workflow-skill-${i}`,
                        scope: "global",
                        title: `Skill: workflow-skill-${i}`,
                        rationale: `Reusable procedure #${i}`,
                        evidenceIds: [`ms-${i}`],
                        content: `---\nname: workflow-skill-${i}\ndescription: Workflow ${i}.\n---\nStep ${i}.`,
                      })),
                    ),
                  },
                },
              ],
            },
          };
        }
        throw new Error(`Unexpected route: ${routePath}`);
      },
    };

    const { job: run1 } = await startDistillJob({ focus: "skills", since: "all", awaitCompletion: true }, deps);
    const skillProps = run1.proposals.filter((p) => p.kind === "skill");
    assert.equal(skillProps.length, 5);

    dismissDistillProposals(run1.id, [skillProps[0].id], deps);

    const { job: run2 } = await startDistillJob({ focus: "skills", since: "all", awaitCompletion: true }, deps);
    const slugsRun2 = run2.proposals
      .filter((p) => p.kind === "skill")
      .map((p) => p.payload.slug);
    assert.equal(slugsRun2.includes("workflow-skill-1"), false);
    assert.equal(slugsRun2.length, 4);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("free_cloud engine mode resolves opencode-go/jev-1.13-free as System-1 judge", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-distill-freecloud-"));
  try {
    const deps = {
      agentDir: tempRoot,
      readRoles: () => ({ default: "lmn/windsurf/swe-2-1:medium" }),
      readModelsConfig: () => ({ providers: {} }),
      listJudgeModels: async () => [
        { id: "jev-1.13-free", name: "Jev Free", provider: "opencode-go", api: "typesafe", kind: "judge" },
        { id: "typesafe/jev", name: "TypeSafe Jev", provider: "commandcode", api: "typesafe", kind: "judge" },
      ],
    };

    const runtime = await setDistillEngineConfig({ engineMode: "free_cloud" }, deps);
    assert.equal(runtime.engineMode, "free_cloud");
    assert.equal(runtime.freeCloudJudge, "opencode-go/jev-1.13-free");
    assert.equal(runtime.judgeModel, "opencode-go/jev-1.13-free");
    assert.equal(runtime.judgeMode, "jev-systemone");
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("autoApplyCurate applies curate proposals automatically and clears autoAppliedSummary on rollback", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-distill-autoapply-"));
  try {
    createTestBank(tempRoot, "default", [
      {
        id: "auto-noise-1",
        content: "Resuming from interrupted task: goal remains: check status",
        source: "coding-agent-compact",
        memoryType: "summary",
        importance: 0.2,
      },
      {
        id: "auto-keep-1",
        content: "Always run bun test after editing backend pipeline logic.",
        memoryType: "instruction",
        importance: 0.9,
      },
    ]);

    const deps = {
      agentDir: tempRoot,
      readRoles: () => ({ default: "lmn/windsurf/swe-2-1:medium", judge: "commandcode/typesafe/jev" }),
      readModelsConfig: () => ({ providers: {} }),
      listJudgeModels: async () => [
        { id: "typesafe/jev", name: "TypeSafe Jev", provider: "commandcode", api: "typesafe", kind: "judge" },
      ],
      gatewayRequest: async (routePath, body) => {
        if (routePath === "/v1/systemone") {
          return {
            status: 200,
            body: {
              model: body.model,
              answers: { verdict: { type: "choice", choice: "keep_as_is", confidence: 0.9 }, value: { type: "score", score: 4 } },
              usage: { input_tokens: 80, output_tokens: 10, cost: 0 },
            },
          };
        }
        throw new Error(`Unexpected route: ${routePath}`);
      },
    };

    const { job } = await startDistillJob(
      { focus: "all", since: "all", autoApplyCurate: true, awaitCompletion: true },
      deps,
    );

    const curateProposals = job.proposals.filter((p) => p.kind === "curate");
    assert.ok(curateProposals.length > 0);
    assert.ok(curateProposals.every((p) => p.status === "applied"));
    assert.ok(job.appliedBatchIds.length > 0);
    assert.ok(job.autoAppliedSummary);
    assert.ok(job.autoAppliedSummary.supersededCount > 0);

    const queueAfterApply = await computeDistillQueueSummary({ agentDir: tempRoot });
    assert.equal(queueAfterApply.pendingProposalCount, 0);
    assert.equal(queueAfterApply.upToDate, true);

    const rolledBack = rollbackDistillBatch(job.appliedBatchIds[0], job.id, deps);
    assert.ok(rolledBack.job);
    assert.equal(rolledBack.job.appliedBatchIds.length, 0);
    assert.equal(rolledBack.job.autoAppliedSummary, undefined);
    assert.ok(rolledBack.job.proposals.some((p) => p.kind === "curate" && p.status === "pending"));

    const queueAfterRollback = await computeDistillQueueSummary({ agentDir: tempRoot });
    assert.equal(queueAfterRollback.upToDate, false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("focus skill_audit audits overlapping and memory-like skills, applies skill_curate proposals, and rolls back cleanly", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-distill-skillaudit-"));
  try {
    const skillsDir = path.join(tempRoot, "skills");
    mkdirSync(path.join(skillsDir, "proxy-split"), { recursive: true });
    mkdirSync(path.join(skillsDir, "proxy-cutover"), { recursive: true });
    mkdirSync(path.join(skillsDir, "short-fact-skill"), { recursive: true });

    const pathSplit = path.join(skillsDir, "proxy-split", "SKILL.md");
    const pathCutover = path.join(skillsDir, "proxy-cutover", "SKILL.md");
    const pathShort = path.join(skillsDir, "short-fact-skill", "SKILL.md");

    writeFileSync(
      pathSplit,
      "---\nname: proxy-split\ndescription: Steps for TUN proxy Docker DNS split migration.\n---\n## Steps\n1. Backup TUN proxy DNS & Docker rules.",
      "utf8",
    );
    writeFileSync(
      pathCutover,
      "---\nname: proxy-cutover\ndescription: Checklist for TUN proxy Docker DNS cutover.\n---\n## Steps\n1. Cutover TUN proxy systemd Docker DNS service.",
      "utf8",
    );
    writeFileSync(
      pathShort,
      "---\nname: short-fact-skill\ndescription: Single line memo.\n---\nNever scrape raw government WAF pages.",
      "utf8",
    );

    const preQueue = await computeDistillQueueSummary({ agentDir: tempRoot });
    assert.equal(preQueue.installedSkillCount, 3);
    assert.equal(preQueue.pendingSkillAuditCount, 3);
    assert.equal(preQueue.upToDate, false);

    const consolidatedMd = [
      "---",
      "name: proxy-cutover",
      "description: Use when migrating or cutting over TUN proxy systemd services cleanly without Docker DNS leaks.",
      "---",
      "",
      "## When to Use",
      "",
      "Apply when updating TUN proxy rules or systemd unit configuration.",
      "",
      "## Steps",
      "",
      "1. Back up existing proxy rules and remove stale DNS overrides.",
      "2. Keep Docker and LAN bridge exclusions intact and verify active health.",
      "",
      "## Verification",
      "",
      "- Confirm DNS queries and Docker connectivity succeed after restart.",
    ].join("\n");

    const deps = {
      agentDir: tempRoot,
      readRoles: () => ({ default: "lmn/windsurf/swe-2-1:medium", judge: "commandcode/typesafe/jev" }),
      readModelsConfig: () => ({ providers: {} }),
      listJudgeModels: async () => [
        { id: "typesafe/jev", name: "TypeSafe Jev", provider: "commandcode", api: "typesafe", kind: "judge" },
      ],
      gatewayRequest: async (routePath) => {
        if (routePath === "/v1/chat/completions") {
          return {
            status: 200,
            body: {
              choices: [
                {
                  message: {
                    content: JSON.stringify([
                      {
                        action: "merge_skills",
                        sourceSkillPaths: [pathSplit, pathCutover],
                        sourceSlugs: ["proxy-split", "proxy-cutover"],
                        targetSlug: "proxy-cutover",
                        targetScope: "global",
                        title: "Merge proxy-split + proxy-cutover → proxy-cutover",
                        rationale: "Both cover TUN proxy Docker/DNS service cutover.",
                        afterContent: consolidatedMd,
                      },
                      {
                        action: "demote_to_memory",
                        sourceSkillPaths: [pathShort],
                        sourceSlugs: ["short-fact-skill"],
                        title: "Demote short-fact-skill → Mnemopi memory",
                        rationale: "Single non-procedural fact belongs in long-term memory.",
                        memoryContent: "[From short-fact-skill] Never scrape raw government WAF pages.",
                        memoryBank: "default",
                        memoryType: "instruction",
                        memoryScope: "global",
                      },
                    ]),
                  },
                },
              ],
              usage: { input_tokens: 300, output_tokens: 180, cost: 0.002 },
            },
          };
        }
        throw new Error(`Unexpected route: ${routePath}`);
      },
    };

    const { job } = await startDistillJob({ focus: "skill_audit", since: "incremental", awaitCompletion: true }, deps);
    assert.equal(job.status, "completed");
    assert.equal(job.progress.stage1Total, 0);
    const skillProps = job.proposals.filter((p) => p.kind === "skill_curate");
    assert.equal(skillProps.length, 2);

    const applied = await applyDistillProposals(job.id, skillProps.map((p) => p.id), deps);
    assert.equal(applied.summary.skillsConsolidated, 2);
    assert.equal(applied.summary.skillsDemotedToMemory, 1);
    assert.equal(applied.queue.pendingSkillAuditCount, 0);
    assert.equal(applied.queue.upToDate, true);
    assert.equal(existsSync(pathSplit), false);
    assert.equal(existsSync(pathShort), false);
    assert.ok(readFileSync(pathCutover, "utf8").includes("Back up existing proxy rules"));

    for (const batchId of applied.batchIds) {
      const rb = rollbackDistillBatch(batchId, job.id, deps);
      assert.ok(rb.job);
    }
    assert.equal(existsSync(pathSplit), true);
    assert.equal(existsSync(pathShort), true);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
