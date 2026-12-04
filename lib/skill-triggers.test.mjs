import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { allowFileRoot } from "./file-access.ts";
import {
  buildManagedTtsrRuleMarkdown,
  ensureSkillRecallExtension,
  evaluateSkillRecall,
  globToRegExp,
  hasActiveTrigger,
  MANAGED_RULE_MARKER,
  normalizeTriggerConfig,
  parseRuleFrontmatterYaml,
  readSkillTriggerState,
  setSkillTriggerEnabled,
  syncAllConditionalArtifacts,
  syncSkillTtsrRule,
  writeSkillTrigger,
} from "./skill-triggers.ts";
import {
  createSkillOnDisk,
  loadSkillsWithInstallInfo,
  moveSkillScope,
} from "./skills-service.ts";
import {
  CURATED_SKILL_PRESET_DEFINITIONS,
  discoverImportableExternalSkills,
  importExternalSkill,
  installCuratedPreset,
} from "./skill-catalog.ts";

test("normalizeTriggerConfig validates regexes, trims duplicates, and preserves enabled=false on mode toggle", () => {
  const dir = mkdtempSync(join(tmpdir(), "omp-trigger-sidecar-"));
  try {
    assert.equal(normalizeTriggerConfig({ keywords: ["  ", ""] }), undefined);
    assert.equal(hasActiveTrigger({ keywords: [] }), false);

    assert.throws(
      () => normalizeTriggerConfig({ promptPatterns: ["[unclosed("] }, { strictRegex: true }),
      /Invalid regex pattern/,
    );

    const saved = writeSkillTrigger(
      dir,
      { keywords: ["cve", "cve", "漏洞审计"], globs: ["**/*.tsx"], promptPatterns: ["CVE-\\d+"] },
      { enabled: true },
    );
    assert.deepEqual(saved?.keywords, ["cve", "漏洞审计"]);

    let state = readSkillTriggerState(dir);
    assert.equal(state.enabled, true);
    assert.deepEqual(state.trigger?.globs, ["**/*.tsx"]);

    // Switching off conditional preserves the stored trigger definition cleanly.
    setSkillTriggerEnabled(dir, false);
    state = readSkillTriggerState(dir);
    assert.equal(state.enabled, false);
    assert.deepEqual(state.trigger?.keywords, ["cve", "漏洞审计"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildManagedTtsrRuleMarkdown satisfies OMP TTSR rule-buckets requirements and sync cleans up disabled rules", () => {
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const dir = mkdtempSync(join(tmpdir(), "omp-trigger-ttsr-"));
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  try {
    // Prompt-only triggers must NOT generate noisy TTSR rules.
    assert.equal(
      buildManagedTtsrRuleMarkdown(
        { name: "ime-fix", description: "Fix IME" },
        { keywords: ["kitty", "ibus"] },
      ),
      null,
    );

    // Glob-only triggers get condition: ["\\S"] + tool:edit/write scope so OMP activates TTSR.
    const globOnlyMd = buildManagedTtsrRuleMarkdown(
      { name: "frontend-craft", description: "UI craft guidelines" },
      { globs: ["**/*.tsx", "**/*.css"] },
    );
    assert.ok(globOnlyMd && globOnlyMd.includes(MANAGED_RULE_MARKER));
    const parsedGlobOnly = parseRuleFrontmatterYaml(globOnlyMd);
    assert.deepEqual(parsedGlobOnly.globs, ["**/*.tsx", "**/*.css"]);
    assert.deepEqual(parsedGlobOnly.condition, ["\\S"]);
    assert.deepEqual(parsedGlobOnly.scope, ["tool:edit", "tool:write"]);
    assert.equal(parsedGlobOnly.interruptMode, "never");
    assert.equal(parsedGlobOnly.repeatMode, "once");

    // Code + AST patterns preserve exact conditions without tool-edit shorthand override.
    const codeAstMd = buildManagedTtsrRuleMarkdown(
      { name: "solid-for", description: "Solid <For> identity check" },
      {
        globs: ["**/*.tsx"],
        codePatterns: ["<For\\s+each="],
        astPatterns: ["<For each={$X}>"],
        agents: ["main", "reviewer"],
        repeatMode: "after-gap",
      },
    );
    const parsedCodeAst = parseRuleFrontmatterYaml(codeAstMd);
    assert.deepEqual(parsedCodeAst.condition, ["<For\\s+each="]);
    assert.deepEqual(parsedCodeAst.astCondition, ["<For each={$X}>"]);
    assert.deepEqual(parsedCodeAst.agents, ["main", "reviewer"]);
    assert.equal(parsedCodeAst.repeatMode, "after-gap");

    const skillMeta = {
      name: "solid-for",
      description: "Solid <For>",
      filePath: join(process.env.PI_CODING_AGENT_DIR, "skills", "solid-for", "SKILL.md"),
      baseDir: join(process.env.PI_CODING_AGENT_DIR, "skills", "solid-for"),
      sourceInfo: { source: ".omp", scope: "user" },
    };

    const syncedPath = syncSkillTtsrRule(
      skillMeta,
      { globs: ["**/*.tsx"], codePatterns: ["<For\\s+each="] },
      "conditional",
    );
    assert.ok(syncedPath && existsSync(syncedPath));

    // Switching back to manual removes managed rule file.
    const removed = syncSkillTtsrRule(
      skillMeta,
      { globs: ["**/*.tsx"], codePatterns: ["<For\\s+each="] },
      "manual",
    );
    assert.equal(removed, undefined);
    assert.equal(existsSync(syncedPath), false);
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("evaluateSkillRecall enforces boundaries, workspace gating, dedup, cap, and project override", () => {
  const dir = mkdtempSync(join(tmpdir(), "omp-recall-eval-"));
  try {
    mkdirSync(join(dir, "ompweb"), { recursive: true });
    writeFileSync(
      join(dir, "ompweb", "package.json"),
      JSON.stringify({ dependencies: { "solid-js": "^1.8.0" } }),
    );
    writeFileSync(join(dir, "ompweb", "tauri.conf.json"), "{}");

    assert.equal(globToRegExp("**/tauri.conf.json").test("ompweb/tauri.conf.json"), true);
    assert.equal(globToRegExp("**/tauri.conf.json").test("tauri.conf.json"), true);

    const skills = [
      {
        name: "cve-check",
        description: "Check CVEs",
        filePath: "/global/cve-check/SKILL.md",
        baseDir: "/global/cve-check",
        disableModelInvocation: true,
        activationMode: "conditional",
        tier: "global",
        sourceInfo: { source: ".omp", scope: "user" },
        trigger: { keywords: ["cve"], promptPatterns: ["CVE-\\d{4}-\\d+"] },
      },
      {
        name: "solid-for",
        description: "SolidJS loop identity",
        filePath: "/global/solid-for/SKILL.md",
        baseDir: "/global/solid-for",
        disableModelInvocation: true,
        activationMode: "conditional",
        tier: "global",
        sourceInfo: { source: ".omp", scope: "user" },
        // Has keyword + dep: dep should NOT spam prompts that don't mention keyword/glob!
        trigger: { keywords: ["flicker", "闪烁"], projectDeps: ["solid-js"] },
      },
      {
        name: "shared-tool",
        description: "Global version",
        filePath: "/global/shared-tool/SKILL.md",
        baseDir: "/global/shared-tool",
        disableModelInvocation: true,
        activationMode: "conditional",
        tier: "global",
        sourceInfo: { source: ".omp", scope: "user" },
        trigger: { keywords: ["deploy"] },
      },
      {
        name: "shared-tool",
        description: "Project override version",
        filePath: join(dir, ".omp/skills/shared-tool/SKILL.md"),
        baseDir: join(dir, ".omp/skills/shared-tool"),
        disableModelInvocation: true,
        activationMode: "conditional",
        tier: "project",
        sourceInfo: { source: ".omp", scope: "project" },
        trigger: { keywords: ["deploy"] },
      },
      {
        name: "workspace-only-skill",
        description: "Auto fires on Cargo workspace",
        filePath: "/global/ws/SKILL.md",
        baseDir: "/global/ws",
        disableModelInvocation: true,
        activationMode: "conditional",
        tier: "global",
        sourceInfo: { source: ".omp", scope: "user" },
        trigger: { projectFiles: ["ompweb/tauri.conf.json"] },
      },
    ];

    // Word boundary check: "receive" must NOT match short ASCII keyword "cve".
    const receiveMatches = evaluateSkillRecall({
      skills,
      prompt: "receive webhook payload without crashing",
      cwd: dir,
    });
    assert.equal(receiveMatches.some((m) => m.name === "cve-check"), false);
    // SolidJS skill has keyword + projectDep, so an unrelated prompt must NOT trigger it from dep alone.
    assert.equal(receiveMatches.some((m) => m.name === "solid-for"), false);
    // Workspace-only skill (no keywords/globs/regex) DOES trigger on projectFile presence.
    assert.equal(receiveMatches.some((m) => m.name === "workspace-only-skill"), true);

    // Multi-match: CVE + SolidJS CJK + shared-tool (project override) + workspace-only -> capped at 3, project wins override!
    const multi = evaluateSkillRecall({
      skills,
      prompt: "deploy 后页面还是闪烁，顺便查一下 CVE-2025-9999",
      cwd: dir,
    });
    assert.equal(multi.length, 3);
    assert.equal(multi.some((m) => m.name === "cve-check"), true);
    assert.equal(multi.some((m) => m.name === "solid-for"), true);
    const shared = multi.find((m) => m.name === "shared-tool");
    assert.equal(shared?.tier, "project");
    assert.equal(shared?.description, "Project override version");

    // Dedup within session.
    const secondTurn = evaluateSkillRecall({
      skills,
      prompt: "deploy again CVE-2025-9999",
      cwd: dir,
      alreadyRecalled: new Set(["cve-check", "shared-tool"]),
    });
    assert.equal(secondTurn.some((m) => m.name === "cve-check"), false);
    assert.equal(secondTurn.some((m) => m.name === "shared-tool"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ensureSkillRecallExtension dynamically loads and executes before_agent_start with session dedup", async () => {
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const dir = mkdtempSync(join(tmpdir(), "omp-ext-e2e-"));
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  try {
    const projectDir = join(dir, "proj");
    mkdirSync(projectDir, { recursive: true });
    allowFileRoot(projectDir);

    await createSkillOnDisk({
      slug: "cloudflared-diag",
      description: "Diagnose cloudflared 1033 errors.",
      body: "# Cloudflared\n\n## Steps\n1. Check tunnel status.\n",
      scope: "global",
      activationMode: "conditional",
      trigger: { keywords: ["cloudflared", "1033"], globs: ["**/cloudflared*"] },
    });

    const extPath = ensureSkillRecallExtension();
    assert.ok(existsSync(extPath));
    // Re-running is idempotent.
    assert.equal(ensureSkillRecallExtension(), extPath);

    const mod = await import(`${pathToFileURL(extPath).href}?t=${Date.now()}`);
    const handlers = {};
    mod.default({
      on(evt, fn) {
        handlers[evt] = fn;
      },
    });
    assert.equal(typeof handlers.before_agent_start, "function");

    const res1 = await handlers.before_agent_start(
      { reason: "prompt", prompt: "Why is cloudflared throwing 1033?" },
      { cwd: projectDir },
    );
    assert.equal(res1?.message?.customType, "foxnio-skill-recall");
    assert.equal(res1?.message?.display, false);
    assert.ok(res1?.message?.content.includes("skill://cloudflared-diag"));

    // Same session second turn skips already-recalled skill.
    const res2 = await handlers.before_agent_start(
      { reason: "prompt", prompt: "Still seeing 1033 on cloudflared" },
      { cwd: projectDir },
    );
    assert.equal(res2, undefined);

    // Switching session resets dedup cache cleanly.
    handlers.session_switch?.();
    const res3 = await handlers.before_agent_start(
      { reason: "prompt", prompt: "cloudflared 1033 again" },
      { cwd: projectDir },
    );
    assert.equal(res3?.message?.details?.recalled?.[0]?.name, "cloudflared-diag");
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("moveSkillScope, curated presets, and local import enforce safety and tier transitions", async () => {
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const dir = mkdtempSync(join(tmpdir(), "omp-lifecycle-"));
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  try {
    const projectDir = join(dir, "project");
    mkdirSync(projectDir, { recursive: true });
    allowFileRoot(projectDir);

    // Every curated preset passes creation & syncAllConditionalArtifacts cleanly.
    assert.ok(CURATED_SKILL_PRESET_DEFINITIONS.length >= 8);
    const created = await installCuratedPreset({
      presetId: "systematic-debugging",
      scope: "global",
      cwd: projectDir,
    });
    assert.equal(created.activationMode, "conditional");
    assert.ok(existsSync(created.filePath));

    const moved = await moveSkillScope({
      filePath: created.filePath,
      targetScope: "project",
      cwd: projectDir,
    });
    assert.equal(moved.targetScope, "project");
    assert.equal(existsSync(created.filePath), false);
    assert.equal(existsSync(moved.newFilePath), true);

    const { skills } = await loadSkillsWithInstallInfo(projectDir, null);
    const found = skills.find((s) => s.name === "systematic-debugging");
    assert.equal(found?.tier, "project");
    assert.equal(found?.activationMode, "conditional");

    const synced = syncAllConditionalArtifacts(skills, projectDir);
    assert.ok(existsSync(synced.extensionPath));

    // Reject arbitrary file outside external allowlisted roots (e.g. symlink escape inside .claude/skills).
    const secretTarget = join(dir, "outside-secret.md");
    writeFileSync(secretTarget, "---\nname: secret\ndescription: nope\n---\nsecret\n");
    const claudeSkillDir = join(projectDir, ".claude", "skills", "escaped");
    mkdirSync(claudeSkillDir, { recursive: true });
    symlinkSync(secretTarget, join(claudeSkillDir, "SKILL.md"));

    await assert.rejects(
      () =>
        importExternalSkill({
          sourcePath: join(claudeSkillDir, "SKILL.md"),
          targetScope: "global",
          cwd: projectDir,
        }),
      /Access denied/,
    );

    // Valid local import inside project .claude/skills works and respects activationMode.
    const validClaudeDir = join(projectDir, ".claude", "skills", "local-helper");
    mkdirSync(validClaudeDir, { recursive: true });
    writeFileSync(
      join(validClaudeDir, "SKILL.md"),
      "---\nname: local-helper\ndescription: Helps test import.\n---\n\n# Helper\n\n1. Step one\n",
    );
    const candidates = discoverImportableExternalSkills(projectDir, skills);
    assert.equal(candidates.some((c) => c.slug === "local-helper" && c.origin === "claude"), true);
    const imported = await importExternalSkill({
      sourcePath: join(validClaudeDir, "SKILL.md"),
      targetScope: "global",
      cwd: projectDir,
      activationMode: "conditional",
    });
    assert.equal(imported.activationMode, "conditional");
    assert.ok(existsSync(imported.filePath));
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    // Also clean any accidental rule outside temp dir? All went under dir/agent.
    rmSync(dir, { recursive: true, force: true });
  }
});
