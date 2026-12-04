import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { comparableProjectPath } from "../comparable-path";
import { getAgentDir } from "../omp/paths";
import { canonicalizePhysicalPath } from "./policy";

/**
 * Resolve FOXNIO's application data directory (matching Tauri's `dev.foxnio.client`).
 * Keeps explicit `FOXNIO_DATA_DIR` first, preserves test/custom `PI_CODING_AGENT_DIR`
 * isolation, and falls back to the platform app-data root otherwise.
 */
export function getFoxnioDataDir(): string {
  const override = process.env.FOXNIO_DATA_DIR?.trim();
  if (override) return resolve(override);

  if (process.env.PI_CODING_AGENT_DIR?.trim()) {
    return resolve(getAgentDir(), "omp-web");
  }

  switch (process.platform) {
    case "linux": {
      const xdgData = process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share");
      return resolve(xdgData, "dev.foxnio.client");
    }
    case "darwin":
      return resolve(homedir(), "Library", "Application Support", "dev.foxnio.client");
    case "win32": {
      const appData = process.env.APPDATA?.trim() || join(homedir(), "AppData", "Roaming");
      return resolve(appData, "dev.foxnio.client");
    }
    default:
      return resolve(getAgentDir(), "omp-web");
  }
}

export function getLegacyFoxWorkspaceDir(): string {
  return resolve(getAgentDir(), "omp-web", "fox");
}

export function getFoxWorkspaceDir(): string {
  return resolve(getFoxnioDataDir(), "fox");
}

export function getFoxMemoryPath(): string {
  return resolve(getFoxWorkspaceDir(), "MEMORY.md");
}

export function getFoxAgentsPath(): string {
  return resolve(getFoxWorkspaceDir(), "AGENTS.md");
}

export function getFoxBriefingPath(): string {
  return resolve(getFoxWorkspaceDir(), "BRIEFING.md");
}

export function getFoxSkillsDir(): string {
  return resolve(getFoxWorkspaceDir(), ".omp", "skills");
}

export function getFoxDistillSkillPath(): string {
  return resolve(getFoxSkillsDir(), "memory-distill", "SKILL.md");
}

function matchesDirectoryPath(dirPath: string, candidate: string): boolean {
  if (comparableProjectPath(resolve(dirPath)) === comparableProjectPath(candidate)) {
    return true;
  }
  return comparableProjectPath(canonicalizePhysicalPath(dirPath)) === comparableProjectPath(canonicalizePhysicalPath(candidate));
}

/**
 * Check whether `dirPath` points to FOX's dedicated home directory (active or legacy).
 * Compares both lexical and physical canonical forms so checks work before the
 * directory exists and across symlinks.
 */
export function isFoxWorkspacePath(dirPath: string | null | undefined): boolean {
  if (typeof dirPath !== "string") return false;
  const trimmed = dirPath.trim();
  if (!trimmed) return false;

  if (matchesDirectoryPath(trimmed, getFoxWorkspaceDir())) return true;
  const legacyDir = getLegacyFoxWorkspaceDir();
  if (comparableProjectPath(legacyDir) !== comparableProjectPath(getFoxWorkspaceDir())) {
    return matchesDirectoryPath(trimmed, legacyDir);
  }
  return false;
}

/**
 * Return true only when `dirPath` points to the legacy `~/.omp/agent/omp-web/fox`
 * location and NOT the active `<FOXNIO_DATA_DIR>/fox` project directory.
 */
export function isLegacyOnlyFoxWorkspacePath(dirPath: string | null | undefined): boolean {
  if (typeof dirPath !== "string") return false;
  const trimmed = dirPath.trim();
  if (!trimmed) return false;

  const activeDir = getFoxWorkspaceDir();
  const legacyDir = getLegacyFoxWorkspaceDir();
  if (comparableProjectPath(activeDir) === comparableProjectPath(legacyDir)) return false;
  if (matchesDirectoryPath(trimmed, activeDir)) return false;
  return matchesDirectoryPath(trimmed, legacyDir);
}
