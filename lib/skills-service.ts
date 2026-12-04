import { execFile } from "child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, promises as fs, realpathSync, rmSync, writeFileSync } from "fs";
import { homedir } from "os";
import * as path from "path";
import { promisify } from "util";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { existingPathWithinRootsChecker, getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { resolveOmpBin, versionFingerprint, wrapWindowsScript } from "@/lib/omp/omp-cli";
import { ensureAgentDir, getAgentDir } from "@/lib/omp/paths";
import { createChildProcessEnvironment } from "@/lib/project-command-env";
import { isRecord } from "@/lib/type-guards";
import type {
  SkillActivationMode,
  SkillInfo,
  SkillTier,
  SkillTriggerConfig,
} from "@/lib/api-types";
import { annotateSkillsWithInstallInfo } from "@/lib/skill-lock";
import {
  ensureSkillRecallExtension,
  getExistingSyncedRulePath,
  hasActiveTrigger,
  normalizeTriggerConfig,
  readSkillTriggerState,
  removeSkillTtsrRule,
  resolveProjectRootFromSkillPath,
  syncSkillTtsrRule,
  writeSkillTrigger,
} from "@/lib/skill-triggers";

/**
 * Pure-Node skill discovery mirroring omp's providers
 * (oh-my-pi/packages/coding-agent/src/discovery/{builtin,claude,agents,codex,github}.ts).
 * omp-web cannot import the Bun-only SDK, so the scan rules are replicated:
 * each provider contributes <root>/<name>/SKILL.md skills, higher-priority
 * providers win name collisions, and `enabled: false` frontmatter hides a
 * skill entirely.
 */

export interface SkillDiagnostic {
  type: "error" | "warning" | "info";
  message: string;
  path?: string;
}

export interface SkillsWithDiagnostics {
  skills: SkillInfo[];
  diagnostics: SkillDiagnostic[];
}

interface SkillScanRoot {
  dir: string;
  /** Provider label surfaced as sourceInfo.source (".omp", ".claude", ...). */
  source: string;
  scope: "user" | "project";
  /** omp skips skills without a description for these providers. */
  requireDescription?: boolean;
}

export interface ParsedSkillFrontmatter {
  frontmatter: Record<string, unknown>;
  body: string;
}

/** Split YAML frontmatter from a markdown document. Returns an empty
 * frontmatter object when no `---` block is present or YAML is invalid. */
export function parseSkillFrontmatter(content: string): ParsedSkillFrontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  if (!match) return { frontmatter: {}, body: content };
  try {
    const parsed = parseYaml(match[1]) as unknown;
    const frontmatter =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    return { frontmatter, body: content.slice(match[0].length) };
  } catch {
    return { frontmatter: {}, body: content.slice(match[0].length) };
  }
}

function isTruthyFlag(value: unknown): boolean {
  return value === true || value === "true";
}

/** Ancestor directories from cwd up to the git repo root (or $HOME / fs root),
 * closest first — matches omp's project-level walk-up discovery. */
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

/** Scan roots in omp's provider priority order (highest first): .omp (100),
 * .claude (80), .agent/.agents + .codex + .github (70), managed skills (5). */
function buildScanRoots(cwd: string): SkillScanRoot[] {
  const home = homedir();
  const agentDir = getAgentDir();
  const ancestors = getAncestorDirs(cwd);
  const projectAncestors = ancestors.filter((dir) => dir !== home);
  const roots: SkillScanRoot[] = [];

  // builtin (.omp): project walk-up first (closest first), then user dir.
  for (const dir of projectAncestors) {
    roots.push({ dir: path.join(dir, ".omp", "skills"), source: ".omp", scope: "project", requireDescription: true });
  }
  roots.push({ dir: path.join(agentDir, "skills"), source: ".omp", scope: "user", requireDescription: true });

  // claude compat: user ~/.claude/skills + project .claude/skills walk-up.
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
  roots.push({ dir: path.join(claudeHome, "skills"), source: ".claude", scope: "user" });
  for (const dir of projectAncestors) {
    roots.push({ dir: path.join(dir, ".claude", "skills"), source: ".claude", scope: "project" });
  }

  // agent dirs compat (.agent/.agents): project walk-up + user home.
  for (const dir of projectAncestors) {
    roots.push({ dir: path.join(dir, ".agent", "skills"), source: ".agents", scope: "project" });
    roots.push({ dir: path.join(dir, ".agents", "skills"), source: ".agents", scope: "project" });
  }
  roots.push({ dir: path.join(home, ".agent", "skills"), source: ".agents", scope: "user" });
  roots.push({ dir: path.join(home, ".agents", "skills"), source: ".agents", scope: "user" });

  // codex compat: user ~/.codex/skills + project .codex/skills.
  roots.push({ dir: path.join(home, ".codex", "skills"), source: ".codex", scope: "user" });
  roots.push({ dir: path.join(cwd, ".codex", "skills"), source: ".codex", scope: "project" });

  // grok compat: project .grok/skills walk-up + user ~/.grok/skills.
  for (const dir of projectAncestors) {
    roots.push({ dir: path.join(dir, ".grok", "skills"), source: ".grok", scope: "project" });
  }
  roots.push({ dir: path.join(home, ".grok", "skills"), source: ".grok", scope: "user" });

  // github compat: <repoRoot>/.github/skills.
  const repoRoot = ancestors[ancestors.length - 1];
  roots.push({ dir: path.join(repoRoot, ".github", "skills"), source: ".github", scope: "project", requireDescription: true });

  // managed auto-learn skills (lowest priority).
  roots.push({ dir: path.join(agentDir, "managed-skills"), source: "managed", scope: "user", requireDescription: true });

  return roots;
}

/** Directories the discovery walk reads, for callers that must authorize a
 * skill path (single source of truth with buildScanRoots — a narrower list
 * would reject skills the app itself discovered and installed). Without a cwd
 * only the cwd-independent user-scope roots are returned. */
export function getSkillScanRootDirs(cwd?: string): string[] {
  return buildScanRoots(cwd ?? homedir()).map((root) => root.dir);
}

const DISABLE_INVOCATION_KEYS = ["disable-model-invocation", "disableModelInvocation", "hide"] as const;
/** Agent Skills standard spelling — used when no variant is present yet. */
const CANONICAL_DISABLE_KEY = DISABLE_INVOCATION_KEYS[0];

/** True when any of the three spellings omp honors is set
 * (frontmatter.hide === true || frontmatter.disableModelInvocation === true,
 * with `disable-model-invocation` normalized into the latter). */
export function readDisableModelInvocation(frontmatter: Record<string, unknown>): boolean {
  return DISABLE_INVOCATION_KEYS.some((key) => isTruthyFlag(frontmatter[key]));
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;
const DISABLE_KEY_LINE_RE = new RegExp(`^(?:${DISABLE_INVOCATION_KEYS.join("|")})[ \\t]*:.*$`);

/** Set/clear the disable-model-invocation flag in a SKILL.md, editing the key
 * line already present (in whichever of the three spellings) instead of
 * prepending a second copy, which would make the frontmatter invalid YAML. */
export function setDisableModelInvocation(content: string, disable: boolean): string {
  const match = FRONTMATTER_RE.exec(content);
  if (!match) {
    return disable ? `---\n${CANONICAL_DISABLE_KEY}: true\n---\n${content}` : content;
  }

  const eol = match[0].includes("\r\n") ? "\r\n" : "\n";
  const lines = match[1].split(/\r?\n/);
  const hits = lines.reduce<number[]>((acc, line, index) => {
    if (DISABLE_KEY_LINE_RE.test(line)) acc.push(index);
    return acc;
  }, []);

  let next: string[];
  if (disable) {
    if (hits.length === 0) {
      next = [`${CANONICAL_DISABLE_KEY}: true`, ...lines];
    } else {
      // Keep the spelling the file already uses; drop any duplicate variants so
      // a stale `hide: true` cannot re-enable hiding on the next toggle.
      const keep = hits[0];
      const keyName = /^([\w-]+)/.exec(lines[keep])?.[1] ?? CANONICAL_DISABLE_KEY;
      next = lines
        .map((line, index) => (index === keep ? `${keyName}: true` : line))
        .filter((_, index) => index === keep || !hits.includes(index));
    }
  } else {
    if (hits.length === 0) return content;
    next = lines.filter((_, index) => !hits.includes(index));
  }

  const block = `---${eol}${next.join(eol)}${eol}---${match[2]}`;
  return block + content.slice(match[0].length);
}

async function scanRoot(root: SkillScanRoot, diagnostics: SkillDiagnostic[]): Promise<SkillInfo[]> {
  let entries;
  try {
    // `root.dir` is user-controlled and can be outside the app. Keep this
    // runtime discovery opaque to Next's NFT tracer so builds never glob the
    // user's profile (or protected Windows junctions).
    const readDirectory = Reflect.get(fs, "readdir") as typeof fs.readdir;
    entries = await readDirectory(root.dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      diagnostics.push({
        type: "warning",
        message: `Failed to read skills directory: ${String(error)}`,
        path: root.dir,
      });
    }
    return [];
  }

  const skills: SkillInfo[] = [];
  await Promise.all(entries.map(async (entry) => {
    if (entry.name.startsWith(".")) return;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) return;
    const skillPath = path.join(root.dir, entry.name, "SKILL.md");
    let content: string;
    try {
      content = await fs.readFile(skillPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        diagnostics.push({ type: "warning", message: "Failed to read skill file", path: skillPath });
      }
      return;
    }
    const { frontmatter } = parseSkillFrontmatter(content);
    if (frontmatter.enabled === false) return;
    const description = typeof frontmatter.description === "string" ? frontmatter.description : "";
    if (root.requireDescription && !description) return;
    const rawName = frontmatter.name;
    const name = typeof rawName === "string" && rawName.trim() ? rawName.trim() : entry.name;
    skills.push({
      name,
      description,
      filePath: skillPath,
      baseDir: path.join(root.dir, entry.name),
      disableModelInvocation: readDisableModelInvocation(frontmatter),
      sourceInfo: { source: root.source, scope: root.scope },
    });
  }));
  return skills;
}

/** omp provider id (the `source` field is "provider:level") mapped to the
 * provider label the UI renders (the owning directory). */
const SOURCE_LABEL_BY_PROVIDER: Record<string, string> = {
  native: ".omp",
  claude: ".claude",
  agents: ".agents",
  codex: ".codex",
  grok: ".grok",
  github: ".github",
  "omp-managed": "managed",
};

/**
 * Map an `omp skill list --json` payload onto the app's SkillInfo shape.
 * Returns undefined for anything that is not a skills data object, and when
 * entries were present but none had the expected shape (upstream drift must
 * fall back to the replica, not render an empty list).
 */
export function skillsFromCliPayload(data: unknown): SkillsWithDiagnostics | undefined {
  if (!isRecord(data) || !Array.isArray(data.skills)) return undefined;
  const rawSkills = data.skills;
  const rawWarnings = Array.isArray(data.warnings) ? data.warnings : [];
  const skills: SkillInfo[] = [];
  for (const raw of rawSkills) {
    if (!isRecord(raw) || typeof raw.name !== "string" || typeof raw.filePath !== "string") continue;
    const [provider = "", scope = ""] = typeof raw.source === "string" ? raw.source.split(":") : [];
    skills.push({
      name: raw.name,
      description: typeof raw.description === "string" ? raw.description : "",
      filePath: raw.filePath,
      baseDir: typeof raw.baseDir === "string" ? raw.baseDir : raw.filePath.replace(/[\\/]SKILL\.md$/, ""),
      // omp's `hide` is the frontmatter `hide`/`disableModelInvocation`
      // (kebab key normalized), the same keys setDisableModelInvocation writes.
      disableModelInvocation: raw.hide === true,
      sourceInfo: { source: SOURCE_LABEL_BY_PROVIDER[provider] ?? provider, scope },
    });
  }
  if (rawSkills.length > 0 && skills.length === 0) return undefined;
  // omp warnings are { skillPath, message }.
  const diagnostics: SkillDiagnostic[] = [];
  for (const raw of rawWarnings) {
    if (!isRecord(raw) || typeof raw.message !== "string") continue;
    diagnostics.push({
      type: "warning",
      message: raw.message,
      ...(typeof raw.skillPath === "string" && raw.skillPath ? { path: raw.skillPath } : {}),
    });
  }
  return { skills, diagnostics };
}

const execFileAsync = promisify(execFile);
const SKILLS_CLI_TIMEOUT_MS = 15_000;
// A `skill list` that failed (binary predates the command, hangs, bad output,
// or omp rejects this project's config) is not re-spawned for the same binary
// and cwd until the binary changes on disk or this expires. Keyed per cwd so
// one broken project cannot hide omp's listing for every other project.
const SKILLS_CLI_MISS_TTL_MS = 5 * 60_000;
const skillsCliMisses = new Map<string, number>();

/**
 * Ask the omp binary for its skill listing (`omp skill list --json` run in cwd,
 * omp >= 18.3.3). The binary is the authoritative source — the same discovery
 * sessions use, including namespaced collision aliases this replica cannot
 * reproduce — and every exec re-reads disk, so installs, uninstalls and
 * toggles show immediately. Returns undefined when no binary is available,
 * when the binary predates the command, or on any exec/parse failure, letting
 * the caller fall back to the replica scan.
 */
async function discoverSkillsViaCli(cwd: string, ompBin: string | null): Promise<SkillsWithDiagnostics | undefined> {
  if (!ompBin) return undefined;
  const cwdPath = path.resolve(cwd);
  const missKey = `${versionFingerprint(ompBin) ?? ompBin}\0${cwdPath}`;
  const now = Date.now();
  if ((skillsCliMisses.get(missKey) ?? 0) > now) return undefined;
  // Windows .cmd/.bat launchers need cmd.exe, as in the version probe. The
  // directory goes in as the process cwd, never as an argument: cmd.exe would
  // interpret `&` and friends in a directory name.
  const target = wrapWindowsScript(ompBin, ["skill", "list", "--json"]);
  try {
    const { stdout } = await execFileAsync(target.file, target.args, {
      cwd: cwdPath,
      timeout: SKILLS_CLI_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      // Otherwise this child inherits the server's full environment,
      // including omp-web's own secrets.
      env: createChildProcessEnvironment(),
    });
    const listed = skillsFromCliPayload(JSON.parse(stdout));
    if (listed) return listed;
  } catch {
    // Missing/old binary, exec or parse failure — fall back to the replica.
  }
  for (const [key, retryAt] of skillsCliMisses) if (retryAt <= now) skillsCliMisses.delete(key);
  skillsCliMisses.set(missKey, now + SKILLS_CLI_MISS_TTL_MS);
  return undefined;
}

/** Discover skills for a cwd the way omp does: through the omp binary when it
 * supports `skill list`, else the replica scan below. In the replica, name
 * collisions resolve to the highest-priority provider (scan-root order);
 * result is sorted by name. `ompBin` is a test seam. `scope` "user" scans the
 * user roots only, before the collisions are resolved: a user root that is also
 * a project root (an agent directory below a project) keeps its user skills. */
export async function discoverSkills(
  cwd: string,
  ompBin: string | null = resolveOmpBin(),
  scope?: "user",
): Promise<SkillsWithDiagnostics> {
  const viaCli = await discoverSkillsViaCli(cwd, ompBin);
  if (viaCli) {
    // Supplement CLI discovery with compat roots OMP doesn't natively scan (e.g. .grok/skills).
    const grokRoots = buildScanRoots(cwd).filter(
      (root) => root.source === ".grok" && (!scope || root.scope === scope),
    );
    if (grokRoots.length === 0) return viaCli;
    const grokDiagnostics: SkillDiagnostic[] = [];
    const byName = new Map(viaCli.skills.map((skill) => [skill.name, skill] as const));
    for (const root of grokRoots) {
      for (const skill of await scanRoot(root, grokDiagnostics)) {
        if (!byName.has(skill.name)) byName.set(skill.name, skill);
      }
    }
    const mergedSkills = [...byName.values()].sort((a, b) => {
      const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      return cmp !== 0 ? cmp : a.filePath.localeCompare(b.filePath);
    });
    return { skills: mergedSkills, diagnostics: [...viaCli.diagnostics, ...grokDiagnostics] };
  }
  const diagnostics: SkillDiagnostic[] = [];
  const byName = new Map<string, SkillInfo>();
  for (const root of buildScanRoots(cwd)) {
    if (scope && root.scope !== scope) continue;
    for (const skill of await scanRoot(root, diagnostics)) {
      if (!byName.has(skill.name)) byName.set(skill.name, skill);
    }
  }
  const skills = [...byName.values()].sort((a, b) => {
    const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    return cmp !== 0 ? cmp : a.filePath.localeCompare(b.filePath);
  });
  return { skills, diagnostics };
}

/**
 * Roots a SKILL.md must sit under for PATCH /api/skills to rewrite it: the
 * allowed file roots (workspaces the user opened, so their files are the
 * user's) plus the replica's user-owned skill roots (with the project walk-up
 * roots when cwd is itself allowed). This is the allowlist main already had.
 * Skills omp lists from anywhere else (the plugin cache, registry installs,
 * custom directories outside a workspace) are read-only: their files belong
 * to an installer and an update would discard the edit.
 */
export async function getSkillToggleRoots(cwd?: string): Promise<Set<string>> {
  // Copy: getAllowedFileRoots returns its shared cache set.
  const roots = new Set(await getAllowedFileRoots());
  const scanCwd = cwd && isExistingFilePathAllowed(cwd, roots) ? cwd : undefined;
  for (const dir of getSkillScanRootDirs(scanCwd)) roots.add(dir);
  return roots;
}

async function discoverGlobalSkillNames(cwd: string): Promise<Set<string>> {
  const names = new Set<string>();
  const dummyDiagnostics: SkillDiagnostic[] = [];
  const userRoots = buildScanRoots(cwd).filter((root) => root.scope === "user");
  const scanned = await Promise.all(userRoots.map((root) => scanRoot(root, dummyDiagnostics)));
  for (const list of scanned) {
    for (const skill of list) names.add(skill.name);
  }
  return names;
}

function enrichSkillInfo(
  skill: SkillInfo,
  options: { cwd: string; globalNames: ReadonlySet<string> },
): SkillInfo {
  const triggerState = readSkillTriggerState(skill.baseDir);
  const triggerActive = Boolean(
    skill.disableModelInvocation && triggerState.enabled && hasActiveTrigger(triggerState.trigger),
  );
  const activationMode: SkillActivationMode = !skill.disableModelInvocation
    ? "always"
    : triggerActive
      ? "conditional"
      : "manual";
  const tier: SkillTier =
    skill.sourceInfo?.scope === "project"
      ? "project"
      : skill.sourceInfo?.scope === "user"
        ? "global"
        : "external";
  const overridesGlobal = tier === "project" && options.globalNames.has(skill.name);
  const syncedRulePath =
    activationMode === "conditional" ? getExistingSyncedRulePath(skill, options.cwd) : undefined;

  return {
    ...skill,
    tier,
    activationMode,
    ...(triggerState.trigger ? { trigger: triggerState.trigger, triggerEnabled: triggerState.enabled } : {}),
    ...(overridesGlobal ? { overridesGlobal: true } : {}),
    ...(syncedRulePath ? { syncedRulePath } : {}),
  };
}

export async function loadSkillsWithInstallInfo(cwd: string, ompBin: string | null = resolveOmpBin(), scope?: "user") {
  const [{ skills, diagnostics }, toggleRoots, globalNames] = await Promise.all([
    discoverSkills(cwd, ompBin, scope),
    getSkillToggleRoots(cwd),
    scope === "user" ? Promise.resolve(new Set<string>()) : discoverGlobalSkillNames(cwd),
  ]);
  const isTogglable = existingPathWithinRootsChecker(toggleRoots);
  return {
    skills: annotateSkillsWithInstallInfo(skills, { cwd, agentDir: getAgentDir() }).map((skill) =>
      enrichSkillInfo(
        {
          ...skill,
          togglable: isTogglable(skill.filePath),
        },
        { cwd, globalNames },
      ),
    ),
    diagnostics,
  };
}

/** The user level only, for a request without a cwd (a cluster member's settings act on this machine's, spec K7): omp
 * runs in its agent directory, where no project lies, and a project-scope entry is left out all the same. */
export async function loadUserSkillsWithInstallInfo(ompBin: string | null = resolveOmpBin()) {
  const listed = await loadSkillsWithInstallInfo(ensureAgentDir(), ompBin, "user");
  return { ...listed, skills: listed.skills.filter((skill) => skill.sourceInfo?.scope !== "project") };
}

const VALID_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const STRICT_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export class SkillManageError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface MoveSkillScopeResult {
  success: true;
  newFilePath: string;
  newBaseDir: string;
  targetScope: "project" | "global";
  activationMode: SkillActivationMode;
  syncedRulePath?: string;
}

/**
 * Move a user-owned skill directory between global (`~/.omp/agent/skills/<slug>`)
 * and project (`<cwd>/.omp/skills/<slug>`), transferring sidecar triggers and
 * updating native OMP TTSR rules cleanly.
 */
export async function moveSkillScope(opts: {
  filePath: string;
  targetScope: "project" | "global";
  cwd?: string;
  overwrite?: boolean;
}): Promise<MoveSkillScopeResult> {
  if (!opts.filePath || path.basename(opts.filePath) !== "SKILL.md") {
    throw new SkillManageError("not a SKILL.md file", 400, "not_a_skill_file");
  }
  if (!existsSync(opts.filePath)) {
    throw new SkillManageError("file not found", 404, "file_not_found");
  }

  const allowedRoots = await getAllowedFileRoots();
  if (opts.targetScope === "project") {
    if (!opts.cwd || !isExistingFilePathAllowed(opts.cwd, allowedRoots)) {
      throw new SkillManageError("Access denied for target project cwd", 403, "access_denied");
    }
  } else if (opts.cwd && !isExistingFilePathAllowed(opts.cwd, allowedRoots)) {
    throw new SkillManageError("Access denied for cwd", 403, "access_denied");
  }

  const toggleRoots = await getSkillToggleRoots(opts.cwd);
  const resolvedFilePath = realpathSync(opts.filePath);
  if (!isExistingFilePathAllowed(resolvedFilePath, toggleRoots)) {
    throw new SkillManageError("Access denied", 403, "access_denied");
  }

  const sourceDir = path.dirname(resolvedFilePath);
  const unresolvedSourceDir = path.dirname(path.resolve(opts.filePath));
  const slug = path.basename(unresolvedSourceDir);
  if (!VALID_SKILL_SLUG_RE.test(slug)) {
    throw new SkillManageError("Invalid skill folder slug", 400, "invalid_slug");
  }

  const targetRoot =
    opts.targetScope === "project"
      ? path.join(path.resolve(opts.cwd!), ".omp", "skills")
      : path.join(getAgentDir(), "skills");
  const targetDir = path.join(targetRoot, slug);
  const targetFilePath = path.join(targetDir, "SKILL.md");

  if (path.resolve(sourceDir) === path.resolve(targetDir)) {
    throw new SkillManageError("Skill is already in target tier", 400, "same_scope");
  }
  if (existsSync(targetDir) && !opts.overwrite) {
    throw new SkillManageError(`Target already contains ${slug}`, 409, "target_exists");
  }

  mkdirSync(targetRoot, { recursive: true });
  cpSync(sourceDir, targetDir, { recursive: true, force: Boolean(opts.overwrite) });

  const oldScope: "project" | "global" = /[/\\]\.(?:omp|claude|agents|agent|codex|grok|github)[\\/]skills[\\/]/i.test(
    unresolvedSourceDir,
  ) && !unresolvedSourceDir.startsWith(getAgentDir())
    ? "project"
    : "global";
  const oldProjectRoot =
    oldScope === "project" ? resolveProjectRootFromSkillPath(unresolvedSourceDir, opts.cwd) : undefined;
  removeSkillTtsrRule(slug, oldScope, oldProjectRoot);

  // Remove original writable folder unless it's a symlink.
  try {
    const stat = lstatSync(unresolvedSourceDir);
    if (!stat.isSymbolicLink() && isExistingFilePathAllowed(resolvedFilePath, toggleRoots)) {
      rmSync(sourceDir, { recursive: true, force: true });
    }
  } catch {
    // Best effort removal after successful copy.
  }

  const content = await fs.readFile(targetFilePath, "utf8");
  const { frontmatter } = parseSkillFrontmatter(content);
  const name = typeof frontmatter.name === "string" && frontmatter.name.trim() ? frontmatter.name.trim() : slug;
  const description = typeof frontmatter.description === "string" ? frontmatter.description : "";
  const disabledFlag = readDisableModelInvocation(frontmatter);
  const triggerState = readSkillTriggerState(targetDir);
  const activationMode: SkillActivationMode = !disabledFlag
    ? "always"
    : triggerState.enabled && hasActiveTrigger(triggerState.trigger)
      ? "conditional"
      : "manual";

  const syncedRulePath = syncSkillTtsrRule(
    {
      name,
      description,
      filePath: targetFilePath,
      baseDir: targetDir,
      sourceInfo: { source: ".omp", scope: opts.targetScope === "project" ? "project" : "user" },
    },
    triggerState.trigger,
    activationMode,
    opts.cwd,
  );
  if (activationMode === "conditional") ensureSkillRecallExtension();

  return {
    success: true,
    newFilePath: targetFilePath,
    newBaseDir: targetDir,
    targetScope: opts.targetScope,
    activationMode,
    ...(syncedRulePath ? { syncedRulePath } : {}),
  };
}

export interface CreateSkillOnDiskResult {
  success: true;
  filePath: string;
  baseDir: string;
  activationMode: SkillActivationMode;
  trigger?: SkillTriggerConfig;
  syncedRulePath?: string;
}

/** Write a spec-compliant SKILL.md + optional `.foxnio-trigger.json` + synced TTSR rule to disk. */
export async function createSkillOnDisk(opts: {
  slug: string;
  name?: string;
  description: string;
  body: string;
  scope: "project" | "global";
  cwd?: string;
  activationMode?: SkillActivationMode;
  trigger?: SkillTriggerConfig;
  overwrite?: boolean;
}): Promise<CreateSkillOnDiskResult> {
  const slug = opts.slug.trim().toLowerCase();
  if (!STRICT_SKILL_SLUG_RE.test(slug)) {
    throw new SkillManageError(
      "Skill slug must match /^[a-z0-9][a-z0-9-]{0,63}$/",
      400,
      "invalid_slug",
    );
  }
  const description = opts.description.replace(/\r?\n/g, " ").trim();
  if (!description) {
    throw new SkillManageError("Description is required", 400, "description_required");
  }
  const activationMode: SkillActivationMode = opts.activationMode ?? "conditional";
  const normalizedTrigger = opts.trigger
    ? normalizeTriggerConfig(opts.trigger, { strictRegex: true })
    : undefined;
  if (activationMode === "conditional" && !hasActiveTrigger(normalizedTrigger)) {
    throw new SkillManageError(
      "Conditional activation requires at least one trigger condition",
      400,
      "trigger_required",
    );
  }

  if (opts.scope === "project") {
    const allowedRoots = await getAllowedFileRoots();
    if (!opts.cwd || !isExistingFilePathAllowed(opts.cwd, allowedRoots)) {
      throw new SkillManageError("Access denied for project cwd", 403, "access_denied");
    }
  }

  const rootDir =
    opts.scope === "project"
      ? path.join(path.resolve(opts.cwd!), ".omp", "skills")
      : path.join(getAgentDir(), "skills");
  const baseDir = path.join(rootDir, slug);
  const filePath = path.join(baseDir, "SKILL.md");
  if (existsSync(filePath) && !opts.overwrite) {
    throw new SkillManageError(`Skill '${slug}' already exists in ${opts.scope}`, 409, "target_exists");
  }

  const skillName = (opts.name?.trim() || slug).replace(/\r?\n/g, " ");
  const fmObj: Record<string, unknown> = {
    name: skillName,
    description,
  };
  if (activationMode !== "always") {
    fmObj["disable-model-invocation"] = true;
  }

  const bodyClean = opts.body.trimStart();
  const fullDoc = `---\n${stringifyYaml(fmObj).trimEnd()}\n---\n\n${bodyClean.endsWith("\n") ? bodyClean : `${bodyClean}\n`}`;

  mkdirSync(baseDir, { recursive: true });
  writeFileSync(filePath, fullDoc, "utf8");

  const savedTrigger = normalizedTrigger
    ? writeSkillTrigger(baseDir, normalizedTrigger, { enabled: activationMode === "conditional" })
    : undefined;

  const syncedRulePath = syncSkillTtsrRule(
    {
      name: skillName,
      description,
      filePath,
      baseDir,
      sourceInfo: { source: ".omp", scope: opts.scope === "project" ? "project" : "user" },
    },
    savedTrigger,
    activationMode,
    opts.cwd,
  );
  if (activationMode === "conditional") ensureSkillRecallExtension();

  return {
    success: true,
    filePath,
    baseDir,
    activationMode,
    ...(savedTrigger ? { trigger: savedTrigger } : {}),
    ...(syncedRulePath ? { syncedRulePath } : {}),
  };
}

export interface SkillTierSuggestion {
  filePath: string;
  name: string;
  currentTier: SkillTier;
  currentMode: SkillActivationMode;
  suggestedTier: SkillTier;
  suggestedMode: SkillActivationMode;
  suggestedTrigger?: SkillTriggerConfig;
  reason: string;
}

/** Generate deterministic tier & conditional recall suggestions for active global skills. */
export function suggestSkillTiers(skills: SkillInfo[], cwd?: string): SkillTierSuggestion[] {
  const repoBasename = cwd ? path.basename(path.resolve(cwd)).toLowerCase() : "";
  const suggestions: SkillTierSuggestion[] = [];

  for (const skill of skills) {
    if (skill.togglable === false) continue;
    const currentTier: SkillTier =
      skill.tier ?? (skill.sourceInfo?.scope === "project" ? "project" : "global");
    const currentMode: SkillActivationMode =
      skill.activationMode ?? (skill.disableModelInvocation ? "manual" : "always");

    const nameTokens = skill.name
      .toLowerCase()
      .split(/[-_]+/)
      .filter((tok) => tok.length >= 3);
    const haystack = `${skill.name} ${skill.description}`.toLowerCase();

    if (
      currentTier === "global" &&
      repoBasename &&
      repoBasename.length >= 3 &&
      haystack.includes(repoBasename)
    ) {
      suggestions.push({
        filePath: skill.filePath,
        name: skill.name,
        currentTier,
        currentMode,
        suggestedTier: "project",
        suggestedMode: "conditional",
        suggestedTrigger: { keywords: [repoBasename, ...nameTokens.slice(0, 3)] },
        reason: `Mentions workspace "${repoBasename}" — better scoped to project`,
      });
      continue;
    }

    if (currentMode === "always" && nameTokens.length >= 2) {
      suggestions.push({
        filePath: skill.filePath,
        name: skill.name,
        currentTier,
        currentMode,
        suggestedTier: currentTier,
        suggestedMode: "conditional",
        suggestedTrigger: { keywords: [...new Set(nameTokens.slice(0, 4))] },
        reason: "Domain-specific workflow can move from always-on prompt to conditional recall",
      });
    }
  }

  return suggestions;
}
