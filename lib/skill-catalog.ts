import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import type {
  CuratedSkillPreset,
  ExternalSkillCandidate,
  SkillActivationMode,
  SkillInfo,
  SkillInstallScope,
  SkillTriggerConfig,
} from "@/lib/api-types";
import {
  existingPathWithinRootsChecker,
  getAllowedFileRoots,
  isExistingFilePathAllowed,
} from "@/lib/file-access";
import { getAgentDir } from "@/lib/omp/paths";
import {
  createSkillOnDisk,
  parseSkillFrontmatter,
  setDisableModelInvocation,
  SkillManageError,
} from "@/lib/skills-service";
import {
  ensureSkillRecallExtension,
  hasActiveTrigger,
  normalizeTriggerConfig,
  syncSkillTtsrRule,
  writeSkillTrigger,
} from "@/lib/skill-triggers";

export interface CuratedPresetDefinition extends Omit<CuratedSkillPreset, "installedScopes"> {
  description: string;
  body: string;
}

export const CURATED_SKILL_PRESET_DEFINITIONS: readonly CuratedPresetDefinition[] = [
  {
    id: "systematic-debugging",
    slug: "systematic-debugging",
    name: "Systematic Debugging",
    ecosystem: "superpowers",
    category: "debugging",
    summary:
      "Root-cause debugging discipline: reproduce first, trace data flow backward, form a single falsifiable hypothesis, fix cleanly, and add a regression check.",
    description:
      "Use when investigating bugs, test failures, or unexpected behavior before proposing any fix — trace root cause and isolate a minimal reproduction first.",
    recommendedScope: "global",
    recommendedMode: "conditional",
    defaultTrigger: {
      keywords: [
        "bug",
        "debug",
        "root cause",
        "flaky",
        "stack trace",
        "报错",
        "排查",
        "定位根因",
        "regression",
      ],
    },
    skillsShPackage: "obra/superpowers@systematic-debugging",
    body: `# Systematic Debugging

## When to Use
Activate whenever investigating test failures, runtime exceptions, flaky behavior, build breaks, or unexplained regressions. Never guess-fix multiple unrelated things at once.

## Steps
1. **Reproduce deterministically**: Run the exact failing command or test and observe the raw error output, exit code, and stack trace before editing any file.
2. **Isolate the boundary**: Trace backward from the symptom site (callers, state transitions, inputs, env vars) to pinpoint where expected invariants first diverge.
3. **Form one falsifiable hypothesis**: Check one concrete assumption against logs, tests, or source code rather than applying speculative edits.
4. **Fix at the cause, not the symptom**: Apply the narrowest structural repair that eliminates the underlying flaw without hiding errors.
5. **Verify against regression**: Re-run the exact reproduction command plus related unit/integration checks, and add a regression assertion covering the failure mode.
`,
  },
  {
    id: "verification-before-completion",
    slug: "verification-before-completion",
    name: "Verification Before Completion",
    ecosystem: "superpowers",
    category: "workflow",
    summary:
      "Evidence-first completion gate: run fresh build/lint/test commands after the final edit and never claim success from memory or stale output.",
    description:
      "Use before claiming any implementation, fix, or refactor is done — run fresh verification commands after the final edit and cite only observed output.",
    recommendedScope: "global",
    recommendedMode: "always",
    skillsShPackage: "obra/superpowers@verification-before-completion",
    body: `# Verification Before Completion

## When to Use
Apply as the mandatory final check before concluding any coding task, bug fix, config change, or deployment step.

## Steps
1. **Identify affected surfaces**: Determine which typecheck, lint, test suites, and runtime/build commands actually exercise your final changes.
2. **Run after the last edit**: Never rely on checks executed before an intervening edit. Re-run relevant verification commands cleanly.
3. **Inspect full counts & exit status**: Confirm exit code 0, zero skipped assertions on target tests, and no hidden warnings masking broken behavior.
4. **Verify runtime/artifact output when applicable**: If a UI, API route, or package was changed, smoke-test the built artifact or endpoint directly.
5. **Report facts verbatim**: State only file paths, symbols, commands run, and counts actually observed in tool output.
`,
  },
  {
    id: "brainstorming-spec",
    slug: "brainstorming-spec",
    name: "Brainstorming & Spec Design",
    ecosystem: "superpowers",
    category: "workflow",
    summary:
      "Turn ambiguous requests into tight technical specs: inspect context first, surface architecture forks early, and pick the cleanest minimal design.",
    description:
      "Use when designing new features, multi-module architectures, or ambiguous requirements — clarify constraints and compare trade-offs before writing code.",
    recommendedScope: "global",
    recommendedMode: "conditional",
    defaultTrigger: {
      keywords: [
        "brainstorm",
        "spec",
        "architecture",
        "design doc",
        "方案设计",
        "架构设计",
        "需求拆解",
      ],
    },
    skillsShPackage: "obra/superpowers@brainstorming",
    body: `# Brainstorming & Spec Design

## When to Use
Use before coding nontrivial features, schema changes, or cross-cutting refactors where multiple viable designs exist.

## Steps
1. **Explore existing constraints first**: Read relevant modules, types, tests, and config boundaries in the repo before proposing abstractions.
2. **Surface hidden forks**: Identify at most 2-3 consequential trade-offs (state ownership, runtime boundaries, backwards compatibility) and clarify ambiguities early.
3. **Compare concrete options**: Lay out simple vs extensible approaches with failure modes, migration cost, and verification strategy.
4. **Lock a tight implementation plan**: Specify exact files, public contracts, edge cases, and non-goals before starting edits.
5. **Verify scope discipline**: Cut speculative features that do not serve the stated goal cleanly.
`,
  },
  {
    id: "test-driven-development",
    slug: "test-driven-development",
    name: "Test-Driven Development",
    ecosystem: "superpowers",
    category: "workflow",
    summary:
      "Strict Red-Green-Refactor loop for logic, parsers, API routes, and edge cases — watch the new test fail first for the right reason.",
    description:
      "Use when implementing business logic, parsers, state machines, or bug fixes via TDD — write a failing test first, implement minimally, then refactor.",
    recommendedScope: "global",
    recommendedMode: "conditional",
    defaultTrigger: {
      keywords: ["tdd", "test-driven", "red-green", "测试驱动", "先写测试"],
      globs: ["**/*.test.*", "**/*.spec.*"],
    },
    skillsShPackage: "obra/superpowers@test-driven-development",
    body: `# Test-Driven Development (Red-Green-Refactor)

## When to Use
Activate when adding deterministic functions, API handlers, parsers, or regression fixes where behavior can be pinned with fast tests.

## Steps
1. **Write one focused failing test (Red)**: Assert the exact public behavior and failure cases before modifying production code.
2. **Confirm failure for the expected reason**: Run the test runner and verify it fails due to missing behavior rather than syntax or harness setup errors.
3. **Implement minimal passing code (Green)**: Write the clearest code needed to satisfy the test without speculative over-engineering.
4. **Re-run tests cleanly**: Confirm the new test and existing neighbors pass completely.
5. **Refactor safely**: Remove duplication, clarify naming, and re-run the suite to ensure invariants stay green.
`,
  },
  {
    id: "code-review-rigor",
    slug: "code-review-rigor",
    name: "Rigorous Code Review",
    ecosystem: "anthropic",
    category: "review",
    summary:
      "High-signal diff & PR audit focused on correctness, boundary conditions, concurrency/state bugs, security surfaces, and maintainability.",
    description:
      "Use when auditing diffs, reviewing pull requests, or verifying subagent changes — hunt real bugs, race conditions, security flaws, and silent regressions.",
    recommendedScope: "global",
    recommendedMode: "conditional",
    defaultTrigger: {
      keywords: [
        "code review",
        "pr review",
        "audit diff",
        "代码评审",
        "审查改动",
        "security audit",
      ],
      agents: ["main", "reviewer"],
    },
    body: `# Rigorous Code Review

## When to Use
Invoke when reviewing git diffs, inspecting completed work from subagents, or auditing critical subsystems prior to release.

## Steps
1. **Inspect the full diff in context**: Read surrounding functions and callers, not just isolated hunk lines, to understand invariants.
2. **Check failure & boundary paths**: Look for unchecked errors, path traversal/auth gaps, null/undefined handling, partial writes, and cleanup leaks.
3. **Check state & client/server isolation**: Verify async races, stale closures, cache invalidation, and no server-only imports leaked into client bundles.
4. **Verify test coverage of changed branches**: Ensure tests actually exercise new edge cases without mocked-away assertions.
5. **Report prioritized findings**: Lead with concrete severity-ranked defects citing exact \`file:line\` locations and reproduction risk before nits.
`,
  },
  {
    id: "frontend-design-craft",
    slug: "frontend-design-craft",
    name: "Frontend Design Craft",
    ecosystem: "anthropic",
    category: "frontend",
    summary:
      "Intentional UI craft: consistent design tokens, restrained visual hierarchy, crisp spacing, keyboard/focus polish, and zero hardcoded hex drift.",
    description:
      "Use when designing or refining web UI components, layouts, or CSS — enforce cohesive tokens, accessibility, responsive flow, and visual hierarchy.",
    recommendedScope: "global",
    recommendedMode: "conditional",
    defaultTrigger: {
      keywords: [
        "ui design",
        "frontend design",
        "landing page",
        "polish ui",
        "界面设计",
        "视觉优化",
        "排版",
        "css layout",
      ],
      globs: ["**/*.tsx", "**/*.css", "**/*.vue", "**/*.svelte"],
    },
    skillsShPackage: "anthropics/skills@frontend-design",
    body: `# Frontend Design Craft

## When to Use
Use when creating or upgrading UI surfaces, modals, dashboards, or CSS styles so layouts feel cohesive, deliberate, and responsive.

## Steps
1. **Inherit the design system tokens**: Reuse existing CSS variables (surfaces, borders, spacing, typography, semantic status colors) — avoid one-off hardcoded hex colors.
2. **Establish clear visual hierarchy**: Separate primary actions, metadata pills, and secondary editors cleanly without cramped borders or badge clutter.
3. **Preserve interactive polish**: Ensure clear hover, focus-visible rings, disabled states, empty states, and smooth wrapping on narrow screens.
4. **Verify accessibility & i18n**: Use proper button/switch/input labels, keyboard navigation, and localized copy without hardcoded UI strings.
5. **Test build & layout**: Verify responsive rendering and ensure zero bundle or CSS build warnings.
`,
  },
  {
    id: "skill-authoring-standard",
    slug: "skill-authoring-standard",
    name: "Skill Authoring Standard",
    ecosystem: "agy",
    category: "authoring",
    summary:
      "Author concise, spec-compliant Agent Skills with clean YAML frontmatter, sharp when-to-use trigger cues, progressive disclosure, and verification steps.",
    description:
      "Use when creating, auditing, or refactoring SKILL.md files — keep triggers sharp, workflows actionable, and noisy details in references/ or scripts/.",
    recommendedScope: "global",
    recommendedMode: "conditional",
    defaultTrigger: {
      keywords: [
        "create skill",
        "new skill",
        "skill.md",
        "写一个skill",
        "制作skill",
        "技能规范",
      ],
      globs: ["**/SKILL.md"],
    },
    body: `# Skill Authoring Standard

## When to Use
Activate whenever creating a new Skill, refactoring bloated skills, or deciding whether a lesson belongs in memory vs a reusable Skill.

## Steps
1. **Separate memory from skill**: Single facts or preferences belong in memory; repeatable multi-step workflows, checklists, and guardrails belong in a Skill.
2. **Write tight frontmatter**: Use lowercase hyphenated \`name\` matching folder slug and a single-line \`description\` (<240 chars) stating concrete "Use when..." trigger cues.
3. **Choose the right tier & activation**: Scope repo-specific runbooks to \`project\`; keep general workflows \`global\`; set \`conditional\` triggers for specialized domains to avoid prompt bloat.
4. **Structure with progressive disclosure**: Keep \`SKILL.md\` scannable with numbered steps + verification checks, moving long docs into \`references/\` and helpers into \`scripts/\`.
5. **Validate & dry-run**: Run skill spec audit and recall simulation to confirm zero overlap and accurate triggering.
`,
  },
  {
    id: "git-worktree-isolation",
    slug: "git-worktree-isolation",
    name: "Git Worktree Isolation",
    ecosystem: "superpowers",
    category: "ops",
    summary:
      "Safe parallel development using isolated git worktrees: verify branch hygiene, bootstrap deps safely, run tests in isolation, and merge cleanly.",
    description:
      "Use when isolating parallel feature branches, multi-agent edits, or risky refactors in git worktrees without disturbing the main checkout.",
    recommendedScope: "global",
    recommendedMode: "conditional",
    defaultTrigger: {
      keywords: ["worktree", "git worktree", "并行分支", "隔离分支"],
    },
    skillsShPackage: "obra/superpowers@using-git-worktrees",
    body: `# Git Worktree Isolation

## When to Use
Use whenever spinning up an isolated workspace for parallel agent work, large refactors, or hotfix verification without touching active edits in the primary tree.

## Steps
1. **Check git status & clean branch base**: Inspect current branch, uncommitted changes, and gitignore rules before creating a sibling worktree directory.
2. **Create isolated worktree**: Use \`git worktree add <path> -b <branch>\` (or existing branch) outside dirty build artifacts.
3. **Bootstrap environment safely**: Link or install dependencies inside the worktree without mutating shared global service state or running builds in live served checkouts.
4. **Run verification inside the worktree**: Execute lint/typecheck/tests rooted inside the worktree path before proposing merge/cherry-pick.
5. **Land and prune cleanly**: Merge or hand off changes back cleanly, then remove obsolete worktrees with \`git worktree remove\` and \`git worktree prune\`.
`,
  },
];

/** Return all curated presets annotated with whether each is installed globally or in the current project. */
export function listCuratedPresets(installedSkills: SkillInfo[], cwd?: string): CuratedSkillPreset[] {
  const agentDir = getAgentDir();
  return CURATED_SKILL_PRESET_DEFINITIONS.map((def) => {
    const scopes = new Set<SkillInstallScope>();
    for (const s of installedSkills) {
      if (s.name === def.slug || path.basename(s.baseDir) === def.slug) {
        if (s.sourceInfo?.scope === "project") scopes.add("project");
        else if (s.sourceInfo?.scope === "user") scopes.add("global");
      }
    }
    if (existsSync(path.join(agentDir, "skills", def.slug, "SKILL.md"))) {
      scopes.add("global");
    }
    if (cwd && existsSync(path.join(path.resolve(cwd), ".omp", "skills", def.slug, "SKILL.md"))) {
      scopes.add("project");
    }
    return {
      id: def.id,
      slug: def.slug,
      name: def.name,
      ecosystem: def.ecosystem,
      category: def.category,
      summary: def.summary,
      recommendedScope: def.recommendedScope,
      recommendedMode: def.recommendedMode,
      ...(def.defaultTrigger ? { defaultTrigger: def.defaultTrigger } : {}),
      ...(def.skillsShPackage ? { skillsShPackage: def.skillsShPackage } : {}),
      installedScopes: [...scopes],
    };
  });
}

/** Find a curated preset definition by id or slug. */
export function getCuratedPresetById(idOrSlug: string): CuratedPresetDefinition | undefined {
  return CURATED_SKILL_PRESET_DEFINITIONS.find(
    (p) => p.id === idOrSlug || p.slug === idOrSlug,
  );
}

/** Install a curated preset deterministically onto disk using its recommended or overridden tier & triggers. */
export async function installCuratedPreset(opts: {
  presetId: string;
  scope?: SkillInstallScope;
  cwd?: string;
  activationMode?: SkillActivationMode;
  trigger?: SkillTriggerConfig;
  overwrite?: boolean;
}) {
  const preset = getCuratedPresetById(opts.presetId);
  if (!preset) {
    throw new SkillManageError(`Unknown curated preset: ${opts.presetId}`, 404, "preset_not_found");
  }
  const scope = opts.scope ?? preset.recommendedScope;
  const activationMode = opts.activationMode ?? preset.recommendedMode;
  const trigger =
    opts.trigger ??
    (activationMode === "conditional" ? preset.defaultTrigger : undefined) ??
    preset.defaultTrigger;

  return createSkillOnDisk({
    slug: preset.slug,
    name: preset.slug,
    description: preset.description,
    body: preset.body,
    scope,
    cwd: opts.cwd,
    activationMode,
    trigger,
    overwrite: opts.overwrite,
  });
}

interface ExternalScanLocation {
  dir: string;
  origin: ExternalSkillCandidate["origin"];
  originDetail?: string;
}

function buildExternalScanLocations(cwd?: string): ExternalScanLocation[] {
  const home = homedir();
  const locations: ExternalScanLocation[] = [];

  // AGY built-in skills + enabled plugin skills
  locations.push({
    dir: path.join(home, ".gemini", "antigravity", "builtin", "skills"),
    origin: "agy-builtin",
  });
  const agyPluginsDir = path.join(home, ".gemini", "config", "plugins");
  try {
    if (existsSync(agyPluginsDir)) {
      for (const pluginEntry of readdirSync(agyPluginsDir, { withFileTypes: true })) {
        if (!pluginEntry.isDirectory() && !pluginEntry.isSymbolicLink()) continue;
        const pluginSkillsDir = path.join(agyPluginsDir, pluginEntry.name, "skills");
        if (existsSync(pluginSkillsDir)) {
          locations.push({
            dir: pluginSkillsDir,
            origin: "agy-plugin",
            originDetail: pluginEntry.name,
          });
        }
      }
    }
  } catch {
    // ignore missing or unreadable plugin dirs
  }

  // Claude Code skills
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
  locations.push({ dir: path.join(claudeHome, "skills"), origin: "claude" });
  if (cwd) {
    locations.push({ dir: path.join(path.resolve(cwd), ".claude", "skills"), origin: "claude", originDetail: "project" });
  }

  // OpenAI Codex skills (+ .system built-ins)
  locations.push({ dir: path.join(home, ".codex", "skills"), origin: "codex" });
  locations.push({ dir: path.join(home, ".codex", "skills", ".system"), origin: "codex-system" });

  // Grok Build/Bot skills
  locations.push({ dir: path.join(home, ".grok", "skills"), origin: "grok" });
  if (cwd) {
    locations.push({ dir: path.join(path.resolve(cwd), ".grok", "skills"), origin: "grok", originDetail: "project" });
  }

  // Shared .agents/.agent dir
  locations.push({ dir: path.join(home, ".agents", "skills"), origin: "agents" });
  locations.push({ dir: path.join(home, ".agent", "skills"), origin: "agents" });

  return locations;
}

/** Strict allowlist of external tool skill directories that may be imported via API. */
export function getImportableExternalRoots(cwd?: string): string[] {
  return buildExternalScanLocations(cwd).map((loc) => loc.dir);
}

/** Discover read-only skills installed in AGY, Claude Code, Codex, Grok, and `.agents` directories. */
export function discoverImportableExternalSkills(
  cwd?: string,
  installedSkills?: SkillInfo[],
): ExternalSkillCandidate[] {
  const agentDir = getAgentDir();
  const seenPaths = new Set<string>();
  const out: ExternalSkillCandidate[] = [];

  const globalInstalledNames = new Set<string>();
  const projectInstalledNames = new Set<string>();
  for (const s of installedSkills ?? []) {
    const slug = path.basename(s.baseDir);
    if (s.sourceInfo?.scope === "project") {
      projectInstalledNames.add(s.name);
      projectInstalledNames.add(slug);
    } else if (s.sourceInfo?.scope === "user") {
      globalInstalledNames.add(s.name);
      globalInstalledNames.add(slug);
    }
  }

  for (const loc of buildExternalScanLocations(cwd)) {
    let entries;
    try {
      entries = readdirSync(loc.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const baseDir = path.join(loc.dir, entry.name);
      const skillPath = path.join(baseDir, "SKILL.md");
      if (!existsSync(skillPath)) continue;

      let real: string;
      try {
        real = realpathSync(skillPath);
      } catch {
        continue;
      }
      if (seenPaths.has(real)) continue;
      seenPaths.add(real);

      let content = "";
      try {
        content = readFileSync(real, "utf8");
      } catch {
        continue;
      }

      const { frontmatter } = parseSkillFrontmatter(content);
      const slug = entry.name.trim();
      const name =
        typeof frontmatter.name === "string" && frontmatter.name.trim()
          ? frontmatter.name.trim()
          : slug;
      const description =
        typeof frontmatter.description === "string"
          ? frontmatter.description.replace(/\s+/g, " ").trim()
          : "";

      const alreadyInGlobal =
        globalInstalledNames.has(name) ||
        globalInstalledNames.has(slug) ||
        existsSync(path.join(agentDir, "skills", slug, "SKILL.md")) ||
        existsSync(path.join(agentDir, "managed-skills", slug, "SKILL.md"));
      const alreadyInProject =
        projectInstalledNames.has(name) ||
        projectInstalledNames.has(slug) ||
        Boolean(cwd && existsSync(path.join(path.resolve(cwd), ".omp", "skills", slug, "SKILL.md")));

      out.push({
        slug,
        name,
        description,
        origin: loc.origin,
        ...(loc.originDetail ? { originDetail: loc.originDetail } : {}),
        filePath: skillPath,
        baseDir,
        alreadyInGlobal,
        alreadyInProject,
      });
    }
  }

  return out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/**
 * Copy a validated external tool skill into `<cwd>/.omp/skills` or `<agentDir>/skills`,
 * apply its activation mode + conditional triggers, and sync OMP TTSR/extension artifacts.
 */
export async function importExternalSkill(opts: {
  sourcePath: string;
  targetScope: SkillInstallScope;
  cwd?: string;
  activationMode?: SkillActivationMode;
  trigger?: SkillTriggerConfig;
  overwrite?: boolean;
}): Promise<{
  success: true;
  filePath: string;
  baseDir: string;
  activationMode: SkillActivationMode;
  syncedRulePath?: string;
}> {
  if (!opts.sourcePath || path.basename(opts.sourcePath) !== "SKILL.md") {
    throw new SkillManageError("sourcePath must point to SKILL.md", 400, "not_a_skill_file");
  }
  if (!existsSync(opts.sourcePath)) {
    throw new SkillManageError("source SKILL.md not found", 404, "file_not_found");
  }

  if (opts.targetScope === "project") {
    const allowedRoots = await getAllowedFileRoots();
    if (!opts.cwd || !isExistingFilePathAllowed(opts.cwd, allowedRoots)) {
      throw new SkillManageError("Access denied for project cwd", 403, "access_denied");
    }
  }

  const externalRoots = new Set(getImportableExternalRoots(opts.cwd));
  const isAllowedExternal = existingPathWithinRootsChecker(externalRoots);
  const resolvedSource = realpathSync(opts.sourcePath);
  if (!isAllowedExternal(resolvedSource)) {
    throw new SkillManageError("Access denied: outside importable tool directories", 403, "access_denied");
  }

  const sourceDir = path.dirname(resolvedSource);
  const slug = path
    .basename(path.dirname(path.resolve(opts.sourcePath)))
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(slug)) {
    throw new SkillManageError("Invalid skill folder slug", 400, "invalid_slug");
  }

  const targetRoot =
    opts.targetScope === "project"
      ? path.join(path.resolve(opts.cwd!), ".omp", "skills")
      : path.join(getAgentDir(), "skills");
  const targetDir = path.join(targetRoot, slug);
  const targetSkillFile = path.join(targetDir, "SKILL.md");

  if (existsSync(targetDir) && !opts.overwrite) {
    throw new SkillManageError(`Skill '${slug}' already exists in ${opts.targetScope}`, 409, "target_exists");
  }

  const activationMode: SkillActivationMode = opts.activationMode ?? "always";
  let normalizedTrigger = opts.trigger
    ? normalizeTriggerConfig(opts.trigger, { strictRegex: true })
    : undefined;
  if (activationMode === "conditional" && !hasActiveTrigger(normalizedTrigger)) {
    const autoKeywords = slug
      .split(/[-_]+/)
      .filter((t) => t.length >= 2)
      .slice(0, 4);
    normalizedTrigger = normalizeTriggerConfig(
      { keywords: autoKeywords.length > 0 ? autoKeywords : [slug] },
      { strictRegex: true },
    );
  }

  mkdirSync(targetRoot, { recursive: true });
  cpSync(sourceDir, targetDir, { recursive: true, force: Boolean(opts.overwrite), dereference: true });

  const originalContent = readFileSync(targetSkillFile, "utf8");
  const updatedContent = setDisableModelInvocation(originalContent, activationMode !== "always");
  if (updatedContent !== originalContent) {
    writeFileSync(targetSkillFile, updatedContent, "utf8");
  }

  const { frontmatter } = parseSkillFrontmatter(updatedContent);
  const name =
    typeof frontmatter.name === "string" && frontmatter.name.trim()
      ? frontmatter.name.trim()
      : slug;
  const description = typeof frontmatter.description === "string" ? frontmatter.description : "";

  const savedTrigger = normalizedTrigger
    ? writeSkillTrigger(targetDir, normalizedTrigger, { enabled: activationMode === "conditional" })
    : undefined;

  const syncedRulePath = syncSkillTtsrRule(
    {
      name,
      description,
      filePath: targetSkillFile,
      baseDir: targetDir,
      sourceInfo: { source: ".omp", scope: opts.targetScope === "project" ? "project" : "user" },
    },
    savedTrigger,
    activationMode,
    opts.cwd,
  );
  if (activationMode === "conditional") ensureSkillRecallExtension();

  return {
    success: true,
    filePath: targetSkillFile,
    baseDir: targetDir,
    activationMode,
    ...(syncedRulePath ? { syncedRulePath } : {}),
  };
}
