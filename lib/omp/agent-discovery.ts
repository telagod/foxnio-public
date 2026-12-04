import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { comparableProjectPath } from "../comparable-path";
import { isFoxWorkspacePath } from "../fox/workspace-path";
import { parseProjectRegistry, type ProjectRegistryEntry, type ProjectRegistryFile } from "../project-registry";
import { mergeOmpMnemopiDir } from "./memory-store";
import { getAgentDir, getSessionsDir } from "./paths";

export type OmpAgentDirSource = "active" | "default" | "xdg" | "profile" | "sibling" | "systemd";

export interface OmpAgentDirCandidate {
  path: string;
  sessionsDir: string;
  source: OmpAgentDirSource;
  label: string;
  isActive: boolean;
  isDefault: boolean;
  sessionCount: number;
  missingSessionCount: number;
  projectCount: number;
  latestSessionAt: string | null;
  hasAuthDb: boolean;
  hasModelsConfig: boolean;
  hasProjectsRegistry: boolean;
  hasBlobs: boolean;
}

export interface OmpAgentDiscoverySnapshot {
  activeDir: string;
  activeSessionsDir: string;
  defaultDir: string;
  candidates: OmpAgentDirCandidate[];
  recommendedAlternate: OmpAgentDirCandidate | null;
  desktopManaged: boolean;
}

export interface OmpAgentMergeResult {
  sourceDir: string;
  targetDir: string;
  sessionsCopied: number;
  sessionsUpdated: number;
  sessionsSkipped: number;
  companionFilesCopied: number;
  archivedFilesCopied: number;
  blobsCopied: number;
  projectsAdded: number;
  configFilesCopied: number;
  memoryBanksCopied: number;
  memoryRowsMerged: number;
}

export interface OmpDiscoveryOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  activeDir?: string;
  activeSessionsDir?: string;
}

interface ScannedSessionFile {
  mtimeMs: number;
  size: number;
}

interface SessionRootScan {
  files: Map<string, ScannedSessionFile>;
  projectCount: number;
  latestMtimeMs: number | null;
}

interface RawCandidate {
  path: string;
  sessionsDir: string;
  source: OmpAgentDirSource;
  label: string;
  isActive: boolean;
  isDefault: boolean;
}

const SOURCE_PRIORITY: Record<OmpAgentDirSource, number> = {
  active: 6,
  default: 5,
  xdg: 4,
  profile: 3,
  systemd: 2,
  sibling: 1,
};

const MTIME_EPSILON_MS = 1000;
const MAX_SYSTEMD_UNIT_FILES = 32;
const MAX_SYSTEMD_UNIT_BYTES = 64 * 1024;
const SIBLING_AGENT_DIR_RE = /(?:^|[-_])agent$/i;
const SYSTEMD_UNIT_NAME_RE = /(?:omp|foxnio|pi)/i;
const SAFE_PROFILE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const OPTIONAL_CONFIG_FILES = ["config.yml", "models.yml", "mcp.json", "AGENTS.md", "RULES.md"] as const;

function canonicalPath(value: string): string {
  const resolved = path.resolve(value);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function isRealDirectory(dirPath: string): boolean {
  try {
    const stat = lstatSync(dirPath);
    return !stat.isSymbolicLink() && stat.isDirectory();
  } catch {
    return false;
  }
}

function isRegularNonSymlinkFile(filePath: string): boolean {
  try {
    const stat = lstatSync(filePath);
    return !stat.isSymbolicLink() && stat.isFile();
  } catch {
    return false;
  }
}

function hasAnyRegularFileInDir(dirPath: string): boolean {
  if (!isRealDirectory(dirPath)) return false;
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isSymbolicLink() && entry.isFile()) return true;
    }
  } catch {
    // ignore unreadable directory
  }
  return false;
}

function safeReaddir(dirPath: string): Dirent[] {
  try {
    return readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

function scanSessionsRoot(sessionsDir: string): SessionRootScan {
  const files = new Map<string, ScannedSessionFile>();
  if (!isRealDirectory(sessionsDir)) {
    return { files, projectCount: 0, latestMtimeMs: null };
  }

  let projectCount = 0;
  let latestMtimeMs: number | null = null;

  for (const projectEntry of safeReaddir(sessionsDir)) {
    if (projectEntry.isSymbolicLink() || !projectEntry.isDirectory()) continue;
    const projectDir = path.join(sessionsDir, projectEntry.name);
    let projectHasSession = false;

    for (const fileEntry of safeReaddir(projectDir)) {
      if (fileEntry.isSymbolicLink() || !fileEntry.isFile() || !fileEntry.name.endsWith(".jsonl")) continue;
      const fullPath = path.join(projectDir, fileEntry.name);
      try {
        const stat = lstatSync(fullPath);
        if (stat.isSymbolicLink() || !stat.isFile()) continue;
        projectHasSession = true;
        files.set(`${projectEntry.name}/${fileEntry.name}`, {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
        });
        if (latestMtimeMs === null || stat.mtimeMs > latestMtimeMs) {
          latestMtimeMs = stat.mtimeMs;
        }
      } catch {
        // skip unreadable session files
      }
    }

    if (projectHasSession) projectCount += 1;
  }

  return { files, projectCount, latestMtimeMs };
}

function tokenizeSystemdEnvironmentValue(raw: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i])) i += 1;
    if (i >= raw.length) break;

    let current = "";
    let quote: '"' | "'" | null = null;
    while (i < raw.length) {
      const ch = raw[i];
      if (quote) {
        if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
          current += raw[i + 1];
          i += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
          i += 1;
          continue;
        }
        current += ch;
        i += 1;
      } else {
        if (ch === '"' || ch === "'") {
          quote = ch;
          i += 1;
          continue;
        }
        if (/\s/.test(ch)) break;
        current += ch;
        i += 1;
      }
    }
    if (current) tokens.push(current);
  }
  return tokens;
}

function extractSystemdAgentDirs(systemdUserDir: string, homeDir: string): string[] {
  if (!isRealDirectory(systemdUserDir)) return [];
  const results: string[] = [];
  let scanned = 0;

  for (const entry of safeReaddir(systemdUserDir)) {
    if (scanned >= MAX_SYSTEMD_UNIT_FILES) break;
    if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".service")) continue;
    if (!SYSTEMD_UNIT_NAME_RE.test(entry.name)) continue;

    const unitPath = path.join(systemdUserDir, entry.name);
    let stat;
    try {
      stat = lstatSync(unitPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_SYSTEMD_UNIT_BYTES) continue;
    scanned += 1;

    let text: string;
    try {
      text = readFileSync(unitPath, "utf8");
    } catch {
      continue;
    }

    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith(";")) continue;
      const match = /^Environment\s*=\s*(.+)$/.exec(line);
      if (!match) continue;
      for (const token of tokenizeSystemdEnvironmentValue(match[1])) {
        if (!token.startsWith("PI_CODING_AGENT_DIR=")) continue;
        let value = token.slice("PI_CODING_AGENT_DIR=".length).trim();
        if (!value) continue;
        if (value.startsWith("%h/")) value = path.join(homeDir, value.slice(3));
        else if (value === "%h") value = homeDir;
        else if (value.startsWith("~/")) value = path.join(homeDir, value.slice(2));
        if (!path.isAbsolute(value)) continue;
        if (isRealDirectory(value)) results.push(canonicalPath(value));
      }
    }
  }

  return results;
}

function hasUsableAgentState(dirPath: string): {
  hasAuthDb: boolean;
  hasModelsConfig: boolean;
  hasProjectsRegistry: boolean;
  hasBlobs: boolean;
  hasConfigYml: boolean;
} {
  return {
    hasAuthDb: isRegularNonSymlinkFile(path.join(dirPath, "agent.db")),
    hasModelsConfig:
      isRegularNonSymlinkFile(path.join(dirPath, "models.yml"))
      || isRegularNonSymlinkFile(path.join(dirPath, "models.yaml")),
    hasProjectsRegistry: isRegularNonSymlinkFile(path.join(dirPath, "projects.json")),
    hasBlobs: hasAnyRegularFileInDir(path.join(dirPath, "blobs")),
    hasConfigYml:
      isRegularNonSymlinkFile(path.join(dirPath, "config.yml"))
      || isRegularNonSymlinkFile(path.join(dirPath, "config.yaml")),
  };
}

function timestampOrNegOne(iso: string | null): number {
  if (!iso) return -1;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : -1;
}

function makeHttpError(message: string, status = 400): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

/**
 * Discover all OMP agent/session directories visible on this machine and compare
 * them against the currently active OMP directory so the UI can surface and
 * safely merge any unimported conversations.
 */
export function discoverOmpAgentDirs(options?: OmpDiscoveryOptions): OmpAgentDiscoverySnapshot {
  const homeDir = canonicalPath(options?.homeDir ?? homedir());
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const configDirName = env.PI_CONFIG_DIR?.trim() || ".omp";
  const configRoot = path.join(homeDir, configDirName);

  const activeDir = canonicalPath(options?.activeDir ?? getAgentDir());
  const activeSessionsDir = canonicalPath(options?.activeSessionsDir ?? getSessionsDir());
  const defaultDir = canonicalPath(path.join(configRoot, "agent"));

  const rawCandidates: RawCandidate[] = [];

  // 1. Active directory (always present in snapshot).
  rawCandidates.push({
    path: activeDir,
    sessionsDir: activeSessionsDir,
    source: "active",
    label: path.basename(activeDir) || activeDir,
    isActive: true,
    isDefault: activeDir === defaultDir,
  });

  // 2. Standard ~/.omp/agent default directory.
  if (isRealDirectory(defaultDir)) {
    rawCandidates.push({
      path: defaultDir,
      sessionsDir: path.join(defaultDir, "sessions"),
      source: "default",
      label: "agent",
      isActive: false,
      isDefault: true,
    });
  }

  // 3. Opt-in XDG data root (~/.local/share/omp or $XDG_DATA_HOME/omp).
  if (platform === "linux" || platform === "darwin") {
    const xdgBase = env.XDG_DATA_HOME?.trim() || path.join(homeDir, ".local", "share");
    const xdgRoot = canonicalPath(path.join(xdgBase, "omp"));
    const xdgSessions = path.join(xdgRoot, "sessions");
    if (isRealDirectory(xdgSessions)) {
      rawCandidates.push({
        path: xdgRoot,
        sessionsDir: xdgSessions,
        source: "xdg",
        label: "xdg/omp",
        isActive: false,
        isDefault: false,
      });
    }
  }

  // 4. Named OMP profiles (~/.omp/profiles/*/agent).
  const profilesDir = path.join(configRoot, "profiles");
  if (isRealDirectory(profilesDir)) {
    for (const entry of safeReaddir(profilesDir)) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (entry.name === "default" || !SAFE_PROFILE_NAME_RE.test(entry.name)) continue;
      const profileAgentDir = canonicalPath(path.join(profilesDir, entry.name, "agent"));
      if (!isRealDirectory(profileAgentDir)) continue;
      rawCandidates.push({
        path: profileAgentDir,
        sessionsDir: path.join(profileAgentDir, "sessions"),
        source: "profile",
        label: `profile:${entry.name}`,
        isActive: false,
        isDefault: false,
      });
    }
  }

  // 5. Linux systemd user service PI_CODING_AGENT_DIR declarations.
  if (platform === "linux") {
    const systemdDir = path.join(homeDir, ".config", "systemd", "user");
    for (const agentPath of extractSystemdAgentDirs(systemdDir, homeDir)) {
      rawCandidates.push({
        path: agentPath,
        sessionsDir: path.join(agentPath, "sessions"),
        source: "systemd",
        label: path.basename(agentPath) || agentPath,
        isActive: false,
        isDefault: agentPath === defaultDir,
      });
    }
  }

  // 6. Sibling *agent directories under ~/.omp/ (e.g. ompweb-0.7.1-agent).
  if (isRealDirectory(configRoot)) {
    for (const entry of safeReaddir(configRoot)) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (entry.name === "agent" || !SIBLING_AGENT_DIR_RE.test(entry.name)) continue;
      const candidatePath = canonicalPath(path.join(configRoot, entry.name));
      const state = hasUsableAgentState(candidatePath);
      const hasSessions = isRealDirectory(path.join(candidatePath, "sessions"));
      if (!hasSessions && !state.hasAuthDb && !state.hasConfigYml && !state.hasModelsConfig) continue;
      rawCandidates.push({
        path: candidatePath,
        sessionsDir: path.join(candidatePath, "sessions"),
        source: "sibling",
        label: entry.name,
        isActive: false,
        isDefault: false,
      });
    }
  }

  // Deduplicate by both canonical path AND canonical sessionsDir while keeping highest-priority source.
  const deduped: RawCandidate[] = [];
  for (const candidate of rawCandidates) {
    const candPathKey = canonicalPath(candidate.path);
    const candSessionsKey = canonicalPath(candidate.sessionsDir);
    const existingIndex = deduped.findIndex(
      (item) => canonicalPath(item.path) === candPathKey || canonicalPath(item.sessionsDir) === candSessionsKey,
    );
    if (existingIndex === -1) {
      deduped.push({
        ...candidate,
        path: candPathKey,
        sessionsDir: candSessionsKey,
      });
      continue;
    }
    const existing = deduped[existingIndex];
    const replace = SOURCE_PRIORITY[candidate.source] > SOURCE_PRIORITY[existing.source];
    if (replace) {
      deduped[existingIndex] = {
        ...candidate,
        path: candPathKey,
        sessionsDir: candSessionsKey,
        isActive: existing.isActive || candidate.isActive,
        isDefault: existing.isDefault || candidate.isDefault,
      };
    } else {
      existing.isActive = existing.isActive || candidate.isActive;
      existing.isDefault = existing.isDefault || candidate.isDefault;
    }
  }

  const activeCandidate = deduped.find((c) => c.isActive)!;
  const activeScan = scanSessionsRoot(activeCandidate.sessionsDir);

  const built: OmpAgentDirCandidate[] = [];
  for (const entry of deduped) {
    const scan = entry.isActive ? activeScan : scanSessionsRoot(entry.sessionsDir);
    const state = hasUsableAgentState(entry.path);
    const hasSessionsBlobs = entry.sessionsDir !== path.join(entry.path, "sessions")
      && hasAnyRegularFileInDir(path.join(path.dirname(entry.sessionsDir), "blobs"));
    const sessionCount = scan.files.size;

    if (!entry.isActive) {
      if (!isRealDirectory(entry.path) && !isRealDirectory(entry.sessionsDir)) continue;
      if (sessionCount === 0 && !state.hasAuthDb && !state.hasModelsConfig && !state.hasProjectsRegistry) continue;
    }

    let missingSessionCount = 0;
    if (!entry.isActive) {
      for (const [key, srcFile] of scan.files.entries()) {
        const targetFile = activeScan.files.get(key);
        if (!targetFile) {
          missingSessionCount += 1;
        } else if (srcFile.mtimeMs > targetFile.mtimeMs + MTIME_EPSILON_MS && srcFile.size >= targetFile.size) {
          missingSessionCount += 1;
        }
      }
    }

    built.push({
      path: entry.path,
      sessionsDir: entry.sessionsDir,
      source: entry.source,
      label: entry.label,
      isActive: entry.isActive,
      isDefault: entry.isDefault,
      sessionCount,
      missingSessionCount,
      projectCount: scan.projectCount,
      latestSessionAt: scan.latestMtimeMs !== null ? new Date(scan.latestMtimeMs).toISOString() : null,
      hasAuthDb: state.hasAuthDb,
      hasModelsConfig: state.hasModelsConfig,
      hasProjectsRegistry: state.hasProjectsRegistry,
      hasBlobs: state.hasBlobs || hasSessionsBlobs,
    });
  }

  built.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    const aHasMissing = a.missingSessionCount > 0;
    const bHasMissing = b.missingSessionCount > 0;
    if (aHasMissing !== bHasMissing) return aHasMissing ? -1 : 1;
    const latestDiff = timestampOrNegOne(b.latestSessionAt) - timestampOrNegOne(a.latestSessionAt);
    if (latestDiff !== 0) return latestDiff;
    if (b.sessionCount !== a.sessionCount) return b.sessionCount - a.sessionCount;
    return SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source];
  });

  const nonActiveMissing = built
    .filter((candidate) => !candidate.isActive && candidate.missingSessionCount > 0)
    .sort((a, b) => {
      const latestDiff = timestampOrNegOne(b.latestSessionAt) - timestampOrNegOne(a.latestSessionAt);
      if (latestDiff !== 0) return latestDiff;
      return b.missingSessionCount - a.missingSessionCount;
    });

  return {
    activeDir: activeCandidate.path,
    activeSessionsDir: activeCandidate.sessionsDir,
    defaultDir,
    candidates: built,
    recommendedAlternate: nonActiveMissing[0] ?? null,
    desktopManaged: env.OMP_WEB_DESKTOP_MANAGED === "1",
  };
}

function copyFileAtomicPreserveTimes(srcPath: string, destPath: string): void {
  const srcStat = statSync(srcPath);
  const parentDir = path.dirname(destPath);
  mkdirSync(parentDir, { recursive: true });
  const tempPath = `${destPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    copyFileSync(srcPath, tempPath);
    try {
      utimesSync(tempPath, srcStat.atime, srcStat.mtime);
    } catch {
      // Best-effort mtime preservation on filesystems that disallow utimes.
    }
    renameSync(tempPath, destPath);
  } finally {
    try {
      if (existsSync(tempPath)) rmSync(tempPath, { force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const parentDir = path.dirname(filePath);
  mkdirSync(parentDir, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    renameSync(tempPath, filePath);
  } finally {
    try {
      if (existsSync(tempPath)) rmSync(tempPath, { force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

function copyMissingTreeFiles(srcDir: string, destDir: string): number {
  if (!isRealDirectory(srcDir)) return 0;
  let copied = 0;

  for (const entry of safeReaddir(srcDir)) {
    if (entry.isSymbolicLink()) continue;
    const srcChild = path.join(srcDir, entry.name);
    const destChild = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copied += copyMissingTreeFiles(srcChild, destChild);
    } else if (entry.isFile()) {
      if (existsSync(destChild)) continue;
      copyFileAtomicPreserveTimes(srcChild, destChild);
      copied += 1;
    }
  }

  return copied;
}

function readRegistrySafe(filePath: string): ProjectRegistryFile {
  if (!isRegularNonSymlinkFile(filePath)) return { version: 1, projects: [] };
  try {
    return parseProjectRegistry(readFileSync(filePath, "utf8"));
  } catch {
    return { version: 1, projects: [] };
  }
}

function mergeProjectsRegistryFiles(sourceDir: string, targetDir: string): number {
  const sourceRegistryPath = path.join(sourceDir, "projects.json");
  if (!isRegularNonSymlinkFile(sourceRegistryPath)) return 0;

  const targetRegistryPath = path.join(targetDir, "projects.json");
  const sourceRegistry = readRegistrySafe(sourceRegistryPath);
  const targetRegistry = readRegistrySafe(targetRegistryPath);

  const mergedProjects: ProjectRegistryEntry[] = targetRegistry.projects.map((entry) => ({ ...entry }));
  const indexByKey = new Map<string, number>();
  for (let i = 0; i < mergedProjects.length; i += 1) {
    indexByKey.set(comparableProjectPath(mergedProjects[i].path), i);
  }

  let projectsAdded = 0;
  let metadataUpdated = false;

  for (const srcEntry of sourceRegistry.projects) {
    if (isFoxWorkspacePath(srcEntry.path)) continue;
    const key = comparableProjectPath(srcEntry.path);
    const existingIdx = indexByKey.get(key);
    if (existingIdx === undefined) {
      indexByKey.set(key, mergedProjects.length);
      mergedProjects.push({ ...srcEntry });
      projectsAdded += 1;
      continue;
    }
    const existing = mergedProjects[existingIdx];
    if (!existing.alias && srcEntry.alias) {
      existing.alias = srcEntry.alias;
      metadataUpdated = true;
    }
    if (!existing.launchConfig && srcEntry.launchConfig) {
      existing.launchConfig = srcEntry.launchConfig;
      metadataUpdated = true;
    }
  }

  if (projectsAdded > 0 || metadataUpdated) {
    writeJsonAtomic(targetRegistryPath, { version: 1, projects: mergedProjects } satisfies ProjectRegistryFile);
  }

  return projectsAdded;
}

/**
 * Non-destructively merge sessions, companion artifacts, content-addressed blobs,
 * projects registry entries (excluding FOX workspaces), and optional missing configs
 * from a discovered secondary OMP agent directory into the active target directory.
 */
export function mergeOmpAgentDir(
  sourceDir: string,
  options?: OmpDiscoveryOptions & { targetDir?: string; targetSessionsDir?: string; includeConfig?: boolean },
): OmpAgentMergeResult {
  if (typeof sourceDir !== "string" || !sourceDir.trim()) {
    throw makeHttpError("Source directory is required", 400);
  }

  const effectiveActiveDir = options?.targetDir ?? options?.activeDir;
  const effectiveActiveSessionsDir =
    options?.targetSessionsDir
    ?? options?.activeSessionsDir
    ?? (effectiveActiveDir
      ? canonicalPath(effectiveActiveDir) === canonicalPath(getAgentDir())
        ? getSessionsDir()
        : path.join(effectiveActiveDir, "sessions")
      : undefined);
  const snapshot = discoverOmpAgentDirs({
    ...options,
    ...(effectiveActiveDir ? { activeDir: effectiveActiveDir } : {}),
    ...(effectiveActiveSessionsDir ? { activeSessionsDir: effectiveActiveSessionsDir } : {}),
  });

  const canonicalSource = canonicalPath(sourceDir);
  const candidate = snapshot.candidates.find(
    (entry) => !entry.isActive && canonicalPath(entry.path) === canonicalSource,
  );
  if (!candidate) {
    throw makeHttpError("Source directory is not a discovered secondary OMP directory", 400);
  }

  const targetDir = canonicalPath(snapshot.activeDir);
  const targetSessionsDir = canonicalPath(snapshot.activeSessionsDir);
  const candidateSessionsDir = canonicalPath(candidate.sessionsDir);

  if (canonicalSource === targetDir || candidateSessionsDir === targetSessionsDir) {
    throw makeHttpError("Source directory matches the active target directory", 400);
  }

  let sessionsCopied = 0;
  let sessionsUpdated = 0;
  let sessionsSkipped = 0;
  let companionFilesCopied = 0;

  if (isRealDirectory(candidateSessionsDir)) {
    for (const projectEntry of safeReaddir(candidateSessionsDir)) {
      if (projectEntry.isSymbolicLink() || !projectEntry.isDirectory()) continue;
      const srcProjectDir = path.join(candidateSessionsDir, projectEntry.name);
      const destProjectDir = path.join(targetSessionsDir, projectEntry.name);

      for (const item of safeReaddir(srcProjectDir)) {
        if (item.isSymbolicLink()) continue;
        const srcItemPath = path.join(srcProjectDir, item.name);
        const destItemPath = path.join(destProjectDir, item.name);

        if (item.isDirectory()) {
          companionFilesCopied += copyMissingTreeFiles(srcItemPath, destItemPath);
          continue;
        }

        if (!item.isFile() || !item.name.endsWith(".jsonl")) continue;
        let srcStat;
        try {
          srcStat = lstatSync(srcItemPath);
        } catch {
          continue;
        }
        if (srcStat.isSymbolicLink() || !srcStat.isFile()) continue;

        if (!existsSync(destItemPath)) {
          copyFileAtomicPreserveTimes(srcItemPath, destItemPath);
          sessionsCopied += 1;
          continue;
        }

        let destStat;
        try {
          destStat = lstatSync(destItemPath);
        } catch {
          continue;
        }
        if (
          !destStat.isSymbolicLink()
          && destStat.isFile()
          && srcStat.mtimeMs > destStat.mtimeMs + MTIME_EPSILON_MS
          && srcStat.size >= destStat.size
        ) {
          copyFileAtomicPreserveTimes(srcItemPath, destItemPath);
          sessionsUpdated += 1;
        } else {
          sessionsSkipped += 1;
        }
      }
    }
  }

  const targetArchiveSessionsDir = path.join(path.dirname(targetSessionsDir), "archive", "sessions");
  const canonicalTargetArchiveDir = canonicalPath(targetArchiveSessionsDir);
  const candidateArchiveSessionsDirs = Array.from(
    new Set([
      canonicalPath(path.join(path.dirname(candidateSessionsDir), "archive", "sessions")),
      canonicalPath(path.join(candidate.path, "archive", "sessions")),
    ]),
  );
  let archivedFilesCopied = 0;
  for (const srcArchiveDir of candidateArchiveSessionsDirs) {
    if (srcArchiveDir === canonicalTargetArchiveDir || !isRealDirectory(srcArchiveDir)) continue;
    archivedFilesCopied += copyMissingTreeFiles(srcArchiveDir, targetArchiveSessionsDir);
  }

  const targetBlobsDir = path.join(path.dirname(targetSessionsDir), "blobs");
  const candidateBlobsDirs = Array.from(
    new Set([
      canonicalPath(path.join(candidate.path, "blobs")),
      canonicalPath(path.join(path.dirname(candidateSessionsDir), "blobs")),
    ]),
  );
  let blobsCopied = 0;
  for (const srcBlobsDir of candidateBlobsDirs) {
    if (!isRealDirectory(srcBlobsDir)) continue;
    for (const blobEntry of safeReaddir(srcBlobsDir)) {
      if (blobEntry.isSymbolicLink() || !blobEntry.isFile()) continue;
      const srcBlobPath = path.join(srcBlobsDir, blobEntry.name);
      const destBlobPath = path.join(targetBlobsDir, blobEntry.name);
      if (existsSync(destBlobPath)) continue;
      copyFileAtomicPreserveTimes(srcBlobPath, destBlobPath);
      blobsCopied += 1;
    }
  }

  const projectsAdded = mergeProjectsRegistryFiles(candidate.path, targetDir);
  const memoryMerge = mergeOmpMnemopiDir(candidate.path, targetDir);

  let configFilesCopied = 0;
  if (options?.includeConfig === true) {
    for (const fileName of OPTIONAL_CONFIG_FILES) {
      const srcConfigPath = path.join(candidate.path, fileName);
      const destConfigPath = path.join(targetDir, fileName);
      if (!isRegularNonSymlinkFile(srcConfigPath) || existsSync(destConfigPath)) continue;
      copyFileAtomicPreserveTimes(srcConfigPath, destConfigPath);
      configFilesCopied += 1;
    }
  }

  return {
    sourceDir: candidate.path,
    targetDir,
    sessionsCopied,
    sessionsUpdated,
    sessionsSkipped,
    companionFilesCopied,
    archivedFilesCopied,
    blobsCopied,
    projectsAdded,
    configFilesCopied,
    memoryBanksCopied: memoryMerge.banksCopied,
    memoryRowsMerged: memoryMerge.rowsMerged,
  };
}
