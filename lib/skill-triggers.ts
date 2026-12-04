import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import * as path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type {
  SkillActivationMode,
  SkillInfo,
  SkillRecallMatch,
  SkillTier,
  SkillTriggerConfig,
} from "@/lib/api-types";
import { getAgentDir } from "@/lib/omp/paths";

export const TRIGGER_FILENAME = ".foxnio-trigger.json";
export const MANAGED_RULE_PREFIX = "foxnio-skill--";
export const MANAGED_RULE_MARKER = "<!-- foxnio-managed-skill-trigger -->";
export const SKILL_RECALL_EXTENSION_FILENAME = "foxnio-skill-recall.ts";

const MAX_TRIGGER_ITEMS = 32;
const MAX_SIMILARITY_RECALL_PER_TURN = 3;

const VALID_REPEAT_MODES = new Set(["once", "after-gap", "always"]);
const WORKSPACE_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "dist",
  "dist-desktop",
  "target",
  ".turbo",
  "__pycache__",
  ".venv",
]);

export interface SkillTriggerSidecar {
  version: 1;
  enabled: boolean;
  trigger: SkillTriggerConfig;
}

export interface SkillTriggerState {
  enabled: boolean;
  trigger?: SkillTriggerConfig;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeStringList(
  value: unknown,
  options?: { validateRegex?: boolean; strictRegex?: boolean },
): string[] | undefined {
  const rawItems = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[\r\n,]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const item of rawItems) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (seen.has(trimmed)) continue;
    if (options?.validateRegex) {
      try {
        // Validate regex compilation cleanly up front.
        new RegExp(trimmed, "i");
      } catch (err) {
        if (options.strictRegex) {
          throw new Error(
            `Invalid regex pattern "${trimmed}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        continue;
      }
    }
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_TRIGGER_ITEMS) break;
  }

  return out.length > 0 ? out : undefined;
}

/** Normalize a raw trigger payload and drop empty fields. */
export function normalizeTriggerConfig(
  raw: unknown,
  opts?: { strictRegex?: boolean },
): SkillTriggerConfig | undefined {
  if (!isPlainObject(raw)) return undefined;

  const normalized: SkillTriggerConfig = {};
  const keywords = normalizeStringList(raw.keywords);
  const promptPatterns = normalizeStringList(raw.promptPatterns, {
    validateRegex: true,
    strictRegex: opts?.strictRegex,
  });
  const globs = normalizeStringList(raw.globs);
  const projectFiles = normalizeStringList(raw.projectFiles);
  const projectDeps = normalizeStringList(raw.projectDeps);
  const codePatterns = normalizeStringList(raw.codePatterns, {
    validateRegex: true,
    strictRegex: opts?.strictRegex,
  });
  const astPatterns = normalizeStringList(raw.astPatterns);
  const agents = normalizeStringList(raw.agents);

  if (keywords) normalized.keywords = keywords;
  if (promptPatterns) normalized.promptPatterns = promptPatterns;
  if (globs) normalized.globs = globs;
  if (projectFiles) normalized.projectFiles = projectFiles;
  if (projectDeps) normalized.projectDeps = projectDeps;
  if (codePatterns) normalized.codePatterns = codePatterns;
  if (astPatterns) normalized.astPatterns = astPatterns;
  if (agents) normalized.agents = agents;

  if (typeof raw.repeatMode === "string" && VALID_REPEAT_MODES.has(raw.repeatMode)) {
    normalized.repeatMode = raw.repeatMode as SkillTriggerConfig["repeatMode"];
  }

  if (!hasActiveTrigger(normalized)) return undefined;
  return normalized;
}

/** True when at least one trigger condition (keyword, regex, glob, workspace, code, or AST) is defined. */
export function hasActiveTrigger(trigger?: SkillTriggerConfig | null): boolean {
  if (!trigger) return false;
  return (
    (trigger.keywords?.length ?? 0) > 0 ||
    (trigger.promptPatterns?.length ?? 0) > 0 ||
    (trigger.globs?.length ?? 0) > 0 ||
    (trigger.projectFiles?.length ?? 0) > 0 ||
    (trigger.projectDeps?.length ?? 0) > 0 ||
    (trigger.codePatterns?.length ?? 0) > 0 ||
    (trigger.astPatterns?.length ?? 0) > 0
  );
}

/** Read both the `enabled` state and trigger definition from `<baseDir>/.foxnio-trigger.json`. */
export function readSkillTriggerState(baseDir: string): SkillTriggerState {
  const filePath = path.join(baseDir, TRIGGER_FILENAME);
  try {
    if (!existsSync(filePath)) return { enabled: false };
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!isPlainObject(parsed)) return { enabled: false };
    const candidate = isPlainObject(parsed.trigger) ? parsed.trigger : parsed;
    const trigger = normalizeTriggerConfig(candidate, { strictRegex: false });
    if (!trigger) return { enabled: false };
    const enabled = typeof parsed.enabled === "boolean" ? parsed.enabled : true;
    return { enabled, trigger };
  } catch {
    return { enabled: false };
  }
}

/** Read saved trigger rules from `<baseDir>/.foxnio-trigger.json` (only active sidecar config). */
export function readSkillTrigger(baseDir: string): SkillTriggerConfig | undefined {
  return readSkillTriggerState(baseDir).trigger;
}

function writeTextAtomic(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  writeFileSync(tempPath, content, "utf8");
  renameSync(tempPath, filePath);
}

/**
 * Persist or remove `<baseDir>/.foxnio-trigger.json`.
 * Preserving `enabled: false` lets callers toggle between manual/always and conditional without losing trigger rules.
 */
export function writeSkillTrigger(
  baseDir: string,
  trigger: SkillTriggerConfig | null | undefined,
  options?: { enabled?: boolean },
): SkillTriggerConfig | undefined {
  const filePath = path.join(baseDir, TRIGGER_FILENAME);
  if (trigger === null || trigger === undefined) {
    rmSync(filePath, { force: true });
    return undefined;
  }

  const normalized = normalizeTriggerConfig(trigger, { strictRegex: true });
  if (!normalized) {
    rmSync(filePath, { force: true });
    return undefined;
  }

  const payload: SkillTriggerSidecar = {
    version: 1,
    enabled: options?.enabled !== false,
    trigger: normalized,
  };
  writeTextAtomic(filePath, `${JSON.stringify(payload, null, 2)}\n`);
  return normalized;
}

/** Update the `enabled` flag of an existing `.foxnio-trigger.json` without erasing trigger definitions. */
export function setSkillTriggerEnabled(baseDir: string, enabled: boolean): SkillTriggerState {
  const current = readSkillTriggerState(baseDir);
  if (!current.trigger) return { enabled: false };
  if (current.enabled === enabled) return current;
  const saved = writeSkillTrigger(baseDir, current.trigger, { enabled });
  return { enabled: Boolean(saved) && enabled, trigger: saved };
}

/** Extract the filesystem slug directory name for a skill. */
export function getSkillSlug(skill: { name: string; filePath: string; baseDir?: string }): string {
  const raw = skill.baseDir
    ? path.basename(skill.baseDir)
    : path.basename(path.dirname(skill.filePath));
  const candidate = (raw || skill.name || "skill")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return candidate || "skill";
}

/** Derive project root from a project-scoped skill's path, falling back to `cwd`. */
export function resolveProjectRootFromSkillPath(
  filePath: string,
  fallbackCwd?: string,
): string | undefined {
  const resolved = path.resolve(filePath);
  const match = /^(.+?)[\\/]\.(?:omp|claude|agents|agent|codex|grok|github)[\\/]skills[\\/]/i.exec(
    resolved,
  );
  if (match?.[1]) return match[1];
  return fallbackCwd ? path.resolve(fallbackCwd) : undefined;
}

/** Resolve the `.omp/rules` or `<agentDir>/rules` directory that owns managed TTSR rules for this skill. */
export function resolveManagedRuleDir(
  skill: { filePath: string; sourceInfo?: { source?: string; scope?: string } },
  cwd?: string,
): string {
  if (skill.sourceInfo?.scope === "project") {
    const projectRoot = resolveProjectRootFromSkillPath(skill.filePath, cwd);
    if (projectRoot) return path.join(projectRoot, ".omp", "rules");
  }
  return path.join(getAgentDir(), "rules");
}

/** Compute the managed TTSR rule path for a skill slug in a rule directory. */
export function rulePathForSkill(slug: string, ruleDir: string): string {
  const safeSlug = slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "skill";
  return path.join(ruleDir, `${MANAGED_RULE_PREFIX}${safeSlug}.md`);
}

/** Locate an active managed TTSR rule file for a skill if present on disk. */
export function getExistingSyncedRulePath(
  skill: {
    name: string;
    filePath: string;
    baseDir?: string;
    sourceInfo?: { source?: string; scope?: string };
  },
  cwd?: string,
): string | undefined {
  const ruleDir = resolveManagedRuleDir(skill, cwd);
  const rulePath = rulePathForSkill(getSkillSlug(skill), ruleDir);
  return existsSync(rulePath) ? rulePath : undefined;
}

/**
 * Build OMP native TTSR rule markdown for a conditional skill.
 * Returns null if none of `globs`, `codePatterns`, or `astPatterns` are configured
 * (prompt-only triggers stay on Channel A to avoid useless always-on/noisy rules).
 */
export function buildManagedTtsrRuleMarkdown(
  skill: { name: string; description: string },
  trigger: SkillTriggerConfig,
): string | null {
  const hasGlobs = (trigger.globs?.length ?? 0) > 0;
  const hasCode = (trigger.codePatterns?.length ?? 0) > 0;
  const hasAst = (trigger.astPatterns?.length ?? 0) > 0;

  if (!hasGlobs && !hasCode && !hasAst) return null;

  const cleanDesc = (skill.description || skill.name).replace(/\s+/g, " ").trim().slice(0, 180);
  const frontmatter: Record<string, unknown> = {
    description: `Conditional trigger for skill ${skill.name}: ${cleanDesc}`,
  };

  if (hasGlobs && trigger.globs) {
    frontmatter.globs = trigger.globs;
  }

  // OMP's rule-buckets.ts only promotes a rule into TTSR when condition/astCondition/question is set.
  if (hasCode && trigger.codePatterns) {
    frontmatter.condition = trigger.codePatterns;
  } else if (hasGlobs && !hasAst) {
    frontmatter.condition = ["\\S"];
    frontmatter.scope = ["tool:edit", "tool:write"];
  }

  if (hasAst && trigger.astPatterns) {
    frontmatter.astCondition = trigger.astPatterns;
  }

  if (trigger.agents && trigger.agents.length > 0) {
    frontmatter.agents = trigger.agents;
  }

  frontmatter.interruptMode = "never";
  frontmatter.repeatMode = trigger.repeatMode ?? "once";

  const yamlHeader = stringifyYaml(frontmatter).trimEnd();
  const body = [
    MANAGED_RULE_MARKER,
    `Conditional skill \`${skill.name}\` matched the current file or code context.`,
    `Read \`skill://${skill.name}\` with the \`read\` tool before proceeding so you follow its workflow and guardrails.`,
    "",
    `Summary: ${cleanDesc}`,
    "",
  ].join("\n");

  return `---\n${yamlHeader}\n---\n\n${body}`;
}

function removeManagedRuleIfOwned(rulePath: string): void {
  if (!existsSync(rulePath)) return;
  try {
    const content = readFileSync(rulePath, "utf8");
    if (content.includes(MANAGED_RULE_MARKER)) {
      rmSync(rulePath, { force: true });
    }
  } catch {
    // Best-effort cleanup only.
  }
}

/** Sync or delete the OMP native TTSR trigger rule for a single skill. */
export function syncSkillTtsrRule(
  skill: {
    name: string;
    description: string;
    filePath: string;
    baseDir?: string;
    sourceInfo?: { source?: string; scope?: string };
  },
  trigger: SkillTriggerConfig | undefined,
  activationMode: SkillActivationMode,
  cwd?: string,
): string | undefined {
  const ruleDir = resolveManagedRuleDir(skill, cwd);
  const rulePath = rulePathForSkill(getSkillSlug(skill), ruleDir);

  if (activationMode === "conditional" && trigger) {
    const markdown = buildManagedTtsrRuleMarkdown(skill, trigger);
    if (markdown) {
      writeTextAtomic(rulePath, markdown);
      return rulePath;
    }
  }

  removeManagedRuleIfOwned(rulePath);
  return undefined;
}

/** Remove a managed TTSR trigger rule for a skill slug from project or global scope. */
export function removeSkillTtsrRule(
  slug: string,
  scope: "project" | "global",
  projectRoot?: string,
): void {
  const ruleDir =
    scope === "project" && projectRoot
      ? path.join(projectRoot, ".omp", "rules")
      : path.join(getAgentDir(), "rules");
  removeManagedRuleIfOwned(rulePathForSkill(slug, ruleDir));
}

/** Full path to the managed OMP Channel-A recall extension (`~/.omp/agent/extensions/foxnio-skill-recall.ts`). */
export function getSkillRecallExtensionPath(): string {
  return path.join(getAgentDir(), "extensions", SKILL_RECALL_EXTENSION_FILENAME);
}

/**
 * Generate the self-contained OMP native extension for Turn-1 prompt + workspace skill recall.
 * Uses only Node built-ins (`node:fs`, `node:path`, `node:os`) so OMP imports it without extra deps.
 */
export function buildSkillRecallExtensionSource(): string {
  return `// Auto-managed by FOXNIO multi-tier skill manager. Do not edit manually.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";

interface TriggerConfig {
  keywords?: string[];
  promptPatterns?: string[];
  globs?: string[];
  projectFiles?: string[];
  projectDeps?: string[];
  codePatterns?: string[];
  astPatterns?: string[];
  agents?: string[];
  repeatMode?: "once" | "after-gap" | "always";
}

interface DiscoveredConditionalSkill {
  name: string;
  description: string;
  tier: "project" | "global";
  trigger: TriggerConfig;
}

function getAgentDir(): string {
  const override = process.env.PI_CODING_AGENT_DIR;
  if (override) return path.resolve(override);
  return path.join(homedir(), process.env.PI_CONFIG_DIR || ".omp", "agent");
}

function getAncestorDirs(cwd: string): string[] {
  const home = homedir();
  const dirs: string[] = [];
  let current = path.resolve(cwd);
  while (true) {
    dirs.push(current);
    if (existsSync(path.join(current, ".git"))) break;
    if (current === home) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^$()|[\\]\\\\{}]/g, "\\\\$&");
}

function globToRegExp(glob: string): RegExp {
  const norm = glob.trim().replace(/\\\\/g, "/").replace(/^\\.\\//, "");
  let pattern = "^";
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i];
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          pattern += "(?:.*/)?";
          i += 2;
        } else {
          pattern += ".*";
          i += 1;
        }
      } else {
        pattern += "[^/]*";
      }
      continue;
    }
    if (ch === "?") {
      pattern += "[^/]";
      continue;
    }
    pattern += escapeRegExp(ch);
  }
  pattern += "$";
  return new RegExp(pattern, "i");
}

function matchGlob(glob: string, candidates: string[]): boolean {
  if (!candidates.length) return false;
  const re = globToRegExp(glob);
  const matchBasenameToo = !glob.includes("/");
  for (const rawPath of candidates) {
    const norm = rawPath.replace(/\\\\/g, "/").replace(/^\\.\\//, "");
    if (re.test(norm)) return true;
    if (matchBasenameToo) {
      const base = path.posix.basename(norm);
      if (re.test(base)) return true;
    }
  }
  return false;
}

function parseSimpleSkillFrontmatter(content: string): {
  name?: string;
  description?: string;
  hidden: boolean;
  disabled: boolean;
} {
  const match = /^---\\r?\\n([\\s\\S]*?)\\r?\\n---(?:\\r?\\n|$)/.exec(content);
  if (!match) return { hidden: false, disabled: false };
  const lines = match[1].split(/\\r?\\n/);
  let name: string | undefined;
  let description = "";
  let hidden = false;
  let disabled = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || /^\\s/.test(line) || line.trimStart().startsWith("#")) continue;
    const kv = /^([a-zA-Z0-9_-]+)\\s*:\\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    let val = kv[2].trim();

    if (key === "description" && (val === ">" || val === ">-" || val === "|" || val === "|-")) {
      const chunks: string[] = [];
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^\\s+/.test(lines[j])) {
          chunks.push(lines[j].trim());
          i = j;
        } else {
          break;
        }
      }
      val = chunks.join(" ");
    } else if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }

    if (key === "name" && val) name = val;
    else if (key === "description" && val) description = val;
    else if (
      (key === "disable-model-invocation" || key === "disableModelInvocation" || key === "hide") &&
      val.toLowerCase() === "true"
    ) {
      hidden = true;
    } else if (key === "enabled" && val.toLowerCase() === "false") {
      disabled = true;
    }
  }

  return { name, description, hidden, disabled };
}

function detectWorkspaceContext(cwd: string): { files: Set<string>; deps: Set<string> } {
  const files = new Set<string>();
  const deps = new Set<string>();
  const scanDirs: string[] = [];

  try {
    const entries = readdirSync(cwd, { withFileTypes: true });
    scanDirs.push(cwd);
    let subdirs = 0;
    for (const entry of entries) {
      files.add(entry.name);
      if (
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        !${JSON.stringify([...WORKSPACE_SKIP_DIRS])}.includes(entry.name) &&
        subdirs < 20
      ) {
        scanDirs.push(path.join(cwd, entry.name));
        subdirs += 1;
      }
    }
  } catch {
    return { files, deps };
  }

  for (const dir of scanDirs) {
    const pkgPath = path.join(dir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, Record<string, unknown>>;
        for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
          const bag = pkg[section];
          if (!bag || typeof bag !== "object") continue;
          for (const dep of Object.keys(bag)) deps.add(dep.toLowerCase());
        }
      } catch {
        // ignore invalid json
      }
    }

    const cargoPath = path.join(dir, "Cargo.toml");
    if (existsSync(cargoPath)) {
      try {
        const cargo = readFileSync(cargoPath, "utf8");
        let inDeps = false;
        for (const rawLine of cargo.split(/\\r?\\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith("#")) continue;
          if (line.startsWith("[")) {
            inDeps = /dependencies\\]$/.test(line);
            continue;
          }
          if (!inDeps) continue;
          const m = /^([A-Za-z0-9_-]+)\\s*=/.exec(line);
          if (m?.[1]) deps.add(m[1].toLowerCase());
        }
      } catch {
        // ignore
      }
    }

    const pyprojectPath = path.join(dir, "pyproject.toml");
    if (existsSync(pyprojectPath)) {
      try {
        const pyText = readFileSync(pyprojectPath, "utf8");
        for (const m of pyText.matchAll(/["']([A-Za-z0-9_.-]+)(?:[<>=!~\\s"']|$)/g)) {
          if (m[1]) deps.add(m[1].toLowerCase());
        }
      } catch {
        // ignore
      }
    }
  }

  return { files, deps };
}

function extractPathTokens(prompt: string): string[] {
  const tokens = new Set<string>();
  for (const m of prompt.matchAll(/(?:^|[\\s\`'"(])([A-Za-z0-9_.*~\\/-]+\\.[A-Za-z0-9]{1,8}|[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.\\/-]+)(?=$|[\\s\`'"):,;])/g)) {
    const candidate = m[1];
    if (!candidate || /^\\d+(?:\\.\\d+)+$/.test(candidate) || candidate.includes("://")) continue;
    tokens.add(candidate);
  }
  return [...tokens];
}

function discoverConditionalSkills(cwd: string): DiscoveredConditionalSkill[] {
  const home = homedir();
  const agentDir = getAgentDir();
  const ancestors = getAncestorDirs(cwd);
  const projectAncestors = ancestors.filter((d) => d !== home);
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
  const roots: Array<{ dir: string; tier: "project" | "global" }> = [];

  for (const dir of projectAncestors) {
    roots.push({ dir: path.join(dir, ".omp", "skills"), tier: "project" });
  }
  roots.push({ dir: path.join(agentDir, "skills"), tier: "global" });
  roots.push({ dir: path.join(claudeHome, "skills"), tier: "global" });
  for (const dir of projectAncestors) {
    roots.push({ dir: path.join(dir, ".claude", "skills"), tier: "project" });
    roots.push({ dir: path.join(dir, ".agent", "skills"), tier: "project" });
    roots.push({ dir: path.join(dir, ".agents", "skills"), tier: "project" });
  }
  roots.push({ dir: path.join(home, ".agent", "skills"), tier: "global" });
  roots.push({ dir: path.join(home, ".agents", "skills"), tier: "global" });
  roots.push({ dir: path.join(home, ".codex", "skills"), tier: "global" });
  roots.push({ dir: path.join(cwd, ".codex", "skills"), tier: "project" });
  for (const dir of projectAncestors) {
    roots.push({ dir: path.join(dir, ".grok", "skills"), tier: "project" });
  }
  roots.push({ dir: path.join(home, ".grok", "skills"), tier: "global" });
  const repoRoot = ancestors[ancestors.length - 1];
  roots.push({ dir: path.join(repoRoot, ".github", "skills"), tier: "project" });
  roots.push({ dir: path.join(agentDir, "managed-skills"), tier: "global" });

  const byName = new Map<string, DiscoveredConditionalSkill>();
  for (const root of roots) {
    let entries;
    try {
      entries = readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const baseDir = path.join(root.dir, entry.name);
      const skillPath = path.join(baseDir, "SKILL.md");
      const triggerPath = path.join(baseDir, "${TRIGGER_FILENAME}");
      if (!existsSync(skillPath) || !existsSync(triggerPath)) continue;
      try {
        const parsedSkill = parseSimpleSkillFrontmatter(readFileSync(skillPath, "utf8"));
        if (parsedSkill.disabled || !parsedSkill.hidden) continue;
        const sidecar = JSON.parse(readFileSync(triggerPath, "utf8")) as { enabled?: boolean; trigger?: TriggerConfig };
        if (sidecar.enabled === false || !sidecar.trigger) continue;
        const name = (parsedSkill.name || entry.name).trim();
        if (byName.has(name)) continue;
        byName.set(name, {
          name,
          description: parsedSkill.description || name,
          tier: root.tier,
          trigger: sidecar.trigger,
        });
      } catch {
        // Ignore malformed skill/sidecar files cleanly.
      }
    }
  }
  return [...byName.values()];
}

export default function foxnioSkillRecallExtension(pi: any) {
  const recalledInSession = new Set<string>();

  if (typeof pi?.on === "function") {
    pi.on("session_switch", () => {
      recalledInSession.clear();
    });

    pi.on("before_agent_start", async (event: any, ctx: any) => {
      if (event?.reason && event.reason !== "prompt") return undefined;
      const prompt = typeof event?.prompt === "string" ? event.prompt : "";
      if (!prompt.trim() || prompt.trimStart().startsWith("/")) return undefined;

      const cwd = typeof ctx?.cwd === "string" && ctx.cwd ? ctx.cwd : process.cwd();
      const skills = discoverConditionalSkills(cwd);
      if (skills.length === 0) return undefined;

      const promptLower = prompt.toLowerCase();
      const promptPaths = extractPathTokens(prompt);
      const needsWorkspace = skills.some(
        (s) => (s.trigger.projectFiles?.length ?? 0) > 0 || (s.trigger.projectDeps?.length ?? 0) > 0,
      );
      const workspace = needsWorkspace ? detectWorkspaceContext(cwd) : { files: new Set<string>(), deps: new Set<string>() };

      const matches: Array<{ name: string; description: string; tier: "project" | "global"; reasons: string[]; score: number }> = [];

      for (const skill of skills) {
        if (recalledInSession.has(skill.name)) continue;
        const t = skill.trigger;
        let score = 0;
        let nonWorkspaceMatched = false;
        const reasons: string[] = [];

        let kwBonus = 0;
        for (const kw of t.keywords ?? []) {
          const clean = kw.trim();
          if (!clean) continue;
          const isShortAscii = !/[^\\x00-\\x7F]/.test(clean) && clean.length <= 3 && /^[a-z0-9._-]+$/i.test(clean);
          const hit = isShortAscii
            ? new RegExp("(?<![a-z0-9_])" + escapeRegExp(clean) + "(?![a-z0-9_])", "i").test(prompt)
            : promptLower.includes(clean.toLowerCase());
          if (hit) {
            nonWorkspaceMatched = true;
            reasons.push(\`keyword: \${clean}\`);
            if (kwBonus < 6) {
              score += 3;
              kwBonus += 3;
            }
          }
        }

        for (const pat of t.promptPatterns ?? []) {
          try {
            if (new RegExp(pat, "i").test(prompt)) {
              nonWorkspaceMatched = true;
              score += 4;
              reasons.push(\`regex: \${pat}\`);
            }
          } catch {
            // ignore bad regex
          }
        }

        for (const pat of t.codePatterns ?? []) {
          try {
            if (new RegExp(pat, "i").test(prompt)) {
              nonWorkspaceMatched = true;
              score += 4;
              reasons.push(\`code: \${pat}\`);
            }
          } catch {
            // ignore
          }
        }

        for (const glob of t.globs ?? []) {
          if (matchGlob(glob, promptPaths)) {
            nonWorkspaceMatched = true;
            score += 3;
            reasons.push(\`glob: \${glob}\`);
          }
        }

        const hasNonWorkspaceConfig =
          (t.keywords?.length ?? 0) > 0 ||
          (t.promptPatterns?.length ?? 0) > 0 ||
          (t.codePatterns?.length ?? 0) > 0 ||
          (t.globs?.length ?? 0) > 0;

        if (!hasNonWorkspaceConfig || nonWorkspaceMatched) {
          for (const rel of t.projectFiles ?? []) {
            if (existsSync(path.join(cwd, rel)) || workspace.files.has(path.basename(rel))) {
              score += 2;
              reasons.push(\`file: \${rel}\`);
            }
          }
          for (const dep of t.projectDeps ?? []) {
            if (workspace.deps.has(dep.trim().toLowerCase())) {
              score += 2;
              reasons.push(\`dep: \${dep}\`);
            }
          }
        }

        if (reasons.length === 0) continue;
        if (skill.tier === "project") score += 1;
        matches.push({ name: skill.name, description: skill.description, tier: skill.tier, reasons, score });
      }

      if (matches.length === 0) return undefined;
      matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
      const picked = matches.slice(0, ${MAX_SIMILARITY_RECALL_PER_TURN});
      for (const m of picked) recalledInSession.add(m.name);

      return {
        message: {
          customType: "foxnio-skill-recall",
          content: [
            "<foxnio-skill-recall>",
            "Conditional skills matched this prompt. Read relevant \`skill://\` URL(s) via the \`read\` tool before proceeding:",
            ...picked.map((m) => \`- skill://\${m.name} (\${m.tier}) — \${m.description} [matched: \${m.reasons.join(", ")}]\`),
            "</foxnio-skill-recall>",
          ].join("\\n"),
          display: false,
          details: {
            recalled: picked.map((m) => ({ name: m.name, tier: m.tier, reasons: m.reasons })),
          },
        },
      };
    });
  }
}
`;
}

/** Write `~/.omp/agent/extensions/foxnio-skill-recall.ts` when missing or stale (idempotent). */
export function ensureSkillRecallExtension(): string {
  const targetPath = getSkillRecallExtensionPath();
  const nextContent = buildSkillRecallExtensionSource();
  try {
    if (existsSync(targetPath) && readFileSync(targetPath, "utf8") === nextContent) {
      return targetPath;
    }
  } catch {
    // rewrite below
  }
  writeTextAtomic(targetPath, nextContent);
  return targetPath;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
}

/** Compile a file glob pattern (`**`, `*`, `?`) into a case-insensitive RegExp on forward-slash paths. */
export function globToRegExp(glob: string): RegExp {
  const norm = glob.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  let pattern = "^";
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i];
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          pattern += "(?:.*/)?";
          i += 2;
        } else {
          pattern += ".*";
          i += 1;
        }
      } else {
        pattern += "[^/]*";
      }
      continue;
    }
    if (ch === "?") {
      pattern += "[^/]";
      continue;
    }
    pattern += escapeRegExp(ch);
  }
  pattern += "$";
  return new RegExp(pattern, "i");
}

function matchGlobAgainstPaths(glob: string, filePaths: string[]): boolean {
  if (filePaths.length === 0) return false;
  const re = globToRegExp(glob);
  const matchBasenameToo = !glob.includes("/");
  for (const raw of filePaths) {
    const norm = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!norm) continue;
    if (re.test(norm)) return true;
    if (matchBasenameToo) {
      const base = path.posix.basename(norm);
      if (re.test(base)) return true;
    }
  }
  return false;
}

function extractPathTokensFromPrompt(prompt: string): string[] {
  const tokens = new Set<string>();
  const re =
    /(?:^|[\s`'"(])([A-Za-z0-9_.*~/-]+\.[A-Za-z0-9]{1,8}|[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+)(?=$|[\s`'"):,;])/g;
  for (const m of prompt.matchAll(re)) {
    const token = m[1];
    if (!token) continue;
    if (/^\d+(?:\.\d+)+$/.test(token) || token.includes("://")) continue;
    tokens.add(token);
  }
  return [...tokens];
}

/** Detect top-level files and dependencies (Node/Rust/Python) for a workspace directory. */
export function detectWorkspaceContext(cwd?: string): {
  files: Set<string>;
  deps: Set<string>;
} {
  const files = new Set<string>();
  const deps = new Set<string>();
  if (!cwd) return { files, deps };

  const scanDirs: string[] = [];
  try {
    const entries = readdirSync(cwd, { withFileTypes: true });
    scanDirs.push(cwd);
    let subdirs = 0;
    for (const entry of entries) {
      files.add(entry.name);
      if (
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        !WORKSPACE_SKIP_DIRS.has(entry.name) &&
        subdirs < 20
      ) {
        scanDirs.push(path.join(cwd, entry.name));
        subdirs += 1;
      }
    }
  } catch {
    return { files, deps };
  }

  for (const dir of scanDirs) {
    const pkgPath = path.join(dir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<
          string,
          Record<string, unknown>
        >;
        for (const section of [
          "dependencies",
          "devDependencies",
          "peerDependencies",
          "optionalDependencies",
        ]) {
          const bag = pkg[section];
          if (!isPlainObject(bag)) continue;
          for (const dep of Object.keys(bag)) deps.add(dep.toLowerCase());
        }
      } catch {
        // ignore invalid package.json
      }
    }

    const cargoPath = path.join(dir, "Cargo.toml");
    if (existsSync(cargoPath)) {
      try {
        const cargo = readFileSync(cargoPath, "utf8");
        let inDeps = false;
        for (const rawLine of cargo.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith("#")) continue;
          if (line.startsWith("[")) {
            inDeps = /dependencies\]$/.test(line);
            continue;
          }
          if (!inDeps) continue;
          const m = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
          if (m?.[1]) deps.add(m[1].toLowerCase());
        }
      } catch {
        // ignore invalid Cargo.toml
      }
    }

    const pyprojectPath = path.join(dir, "pyproject.toml");
    if (existsSync(pyprojectPath)) {
      try {
        const pyText = readFileSync(pyprojectPath, "utf8");
        for (const m of pyText.matchAll(/["']([A-Za-z0-9_.-]+)(?:[<>=!~\s"']|$)/g)) {
          if (m[1]) deps.add(m[1].toLowerCase());
        }
      } catch {
        // ignore invalid pyproject.toml
      }
    }
  }

  return { files, deps };
}

/**
 * Evaluate which conditional skills would be recalled for a given prompt, workspace, and optional file paths.
 * Matches the exact scoring and precedence behavior of the managed OMP extension + TTSR simulator.
 */
export function evaluateSkillRecall(input: {
  skills: SkillInfo[];
  prompt: string;
  cwd?: string;
  filePaths?: string[];
  alreadyRecalled?: ReadonlySet<string>;
  maxPerTurn?: number;
}): SkillRecallMatch[] {
  const prompt = input.prompt ?? "";
  const promptLower = prompt.toLowerCase();
  const maxPerTurn = Math.max(1, input.maxPerTurn ?? MAX_SIMILARITY_RECALL_PER_TURN);
  const pathCandidates = [
    ...(input.filePaths ?? []),
    ...extractPathTokensFromPrompt(prompt),
  ]
    .map((p) => p.trim())
    .filter(Boolean);

  // Respect tier priority on equal names: project overrides global overrides external.
  const sortedByPrecedence = [...input.skills].sort((a, b) => {
    const rank = (s: SkillInfo) =>
      s.sourceInfo?.scope === "project" ? 0 : s.sourceInfo?.scope === "user" ? 1 : 2;
    return rank(a) - rank(b);
  });

  const dedupedByName = new Map<string, SkillInfo>();
  for (const s of sortedByPrecedence) {
    if (!dedupedByName.has(s.name)) dedupedByName.set(s.name, s);
  }

  const conditionalSkills = [...dedupedByName.values()].filter((s) => {
    const mode: SkillActivationMode =
      s.activationMode ??
      (!s.disableModelInvocation
        ? "always"
        : s.triggerEnabled !== false && hasActiveTrigger(s.trigger)
          ? "conditional"
          : "manual");
    return mode === "conditional" && hasActiveTrigger(s.trigger);
  });

  if (conditionalSkills.length === 0) return [];

  const needsWorkspace = conditionalSkills.some(
    (s) =>
      (s.trigger?.projectFiles?.length ?? 0) > 0 ||
      (s.trigger?.projectDeps?.length ?? 0) > 0,
  );
  const workspace = needsWorkspace
    ? detectWorkspaceContext(input.cwd)
    : { files: new Set<string>(), deps: new Set<string>() };

  const matches: SkillRecallMatch[] = [];
  for (const skill of conditionalSkills) {
    if (input.alreadyRecalled?.has(skill.name)) continue;
    const trigger = skill.trigger;
    if (!trigger) continue;

    let score = 0;
    let nonWorkspaceMatched = false;
    const reasons: string[] = [];

    let keywordScore = 0;
    for (const rawKw of trigger.keywords ?? []) {
      const kw = rawKw.trim();
      if (!kw) continue;
      const isShortAscii =
        !/[^\x00-\x7F]/.test(kw) && kw.length <= 3 && /^[a-z0-9._-]+$/i.test(kw);
      const hit = isShortAscii
        ? new RegExp(`(?<![a-z0-9_])${escapeRegExp(kw)}(?![a-z0-9_])`, "i").test(prompt)
        : promptLower.includes(kw.toLowerCase());
      if (hit) {
        nonWorkspaceMatched = true;
        reasons.push(`keyword: ${kw}`);
        if (keywordScore < 6) {
          score += 3;
          keywordScore += 3;
        }
      }
    }

    for (const pat of trigger.promptPatterns ?? []) {
      try {
        if (new RegExp(pat, "i").test(prompt)) {
          nonWorkspaceMatched = true;
          score += 4;
          reasons.push(`regex: ${pat}`);
        }
      } catch {
        // ignore invalid regex
      }
    }

    for (const pat of trigger.codePatterns ?? []) {
      try {
        if (new RegExp(pat, "i").test(prompt)) {
          nonWorkspaceMatched = true;
          score += 4;
          reasons.push(`code: ${pat}`);
        }
      } catch {
        // ignore invalid regex
      }
    }

    for (const glob of trigger.globs ?? []) {
      if (matchGlobAgainstPaths(glob, pathCandidates)) {
        nonWorkspaceMatched = true;
        score += 3;
        reasons.push(`glob: ${glob}`);
      }
    }

    const hasNonWorkspaceConfig =
      (trigger.keywords?.length ?? 0) > 0 ||
      (trigger.promptPatterns?.length ?? 0) > 0 ||
      (trigger.codePatterns?.length ?? 0) > 0 ||
      (trigger.globs?.length ?? 0) > 0;

    if (!hasNonWorkspaceConfig || nonWorkspaceMatched) {
      for (const rel of trigger.projectFiles ?? []) {
        const exists =
          (input.cwd && existsSync(path.join(input.cwd, rel))) ||
          workspace.files.has(path.basename(rel));
        if (exists) {
          score += 2;
          reasons.push(`file: ${rel}`);
        }
      }
      for (const dep of trigger.projectDeps ?? []) {
        if (workspace.deps.has(dep.trim().toLowerCase())) {
          score += 2;
          reasons.push(`dep: ${dep}`);
        }
      }
    }

    if (reasons.length === 0) continue;
    const tier: SkillTier =
      skill.tier ??
      (skill.sourceInfo?.scope === "project"
        ? "project"
        : skill.sourceInfo?.scope === "user"
          ? "global"
          : "external");
    if (tier === "project") score += 1;

    matches.push({
      name: skill.name,
      description: skill.description,
      tier,
      filePath: skill.filePath,
      reasons,
      score,
    });
  }

  matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return matches.slice(0, maxPerTurn);
}

function pruneOrphanedManagedRules(ruleDir: string, activeRulePaths: ReadonlySet<string>): void {
  if (!existsSync(ruleDir)) return;
  try {
    const entries = readdirSync(ruleDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!entry.name.startsWith(MANAGED_RULE_PREFIX) || !entry.name.endsWith(".md")) continue;
      const fullPath = path.join(ruleDir, entry.name);
      if (activeRulePaths.has(fullPath)) continue;
      removeManagedRuleIfOwned(fullPath);
    }
  } catch {
    // best effort
  }
}

/**
 * Ensure the managed OMP extension is installed and all conditional skills' TTSR rules
 * are in sync (pruning orphaned managed rules from global and active project rule dirs).
 */
export function syncAllConditionalArtifacts(
  skills: SkillInfo[],
  cwd?: string,
): { extensionPath: string; syncedRules: string[] } {
  const extensionPath = ensureSkillRecallExtension();
  const syncedRules: string[] = [];
  const activeSet = new Set<string>();
  const scannedRuleDirs = new Set<string>([path.join(getAgentDir(), "rules")]);
  if (cwd) {
    scannedRuleDirs.add(path.join(path.resolve(cwd), ".omp", "rules"));
  }

  for (const skill of skills) {
    const ruleDir = resolveManagedRuleDir(skill, cwd);
    scannedRuleDirs.add(ruleDir);
    const mode: SkillActivationMode =
      skill.activationMode ??
      (!skill.disableModelInvocation
        ? "always"
        : skill.triggerEnabled !== false && hasActiveTrigger(skill.trigger)
          ? "conditional"
          : "manual");
    const synced = syncSkillTtsrRule(skill, skill.trigger, mode, cwd);
    if (synced) {
      syncedRules.push(synced);
      activeSet.add(synced);
    }
  }

  for (const ruleDir of scannedRuleDirs) {
    pruneOrphanedManagedRules(ruleDir, activeSet);
  }

  return { extensionPath, syncedRules };
}

/** Check whether a YAML rule frontmatter string is parseable (used in tests/diagnostics). */
export function parseRuleFrontmatterYaml(markdown: string): Record<string, unknown> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!m?.[1]) return {};
  const parsed = parseYaml(m[1]) as unknown;
  return isPlainObject(parsed) ? parsed : {};
}
