import { existsSync, realpathSync, renameSync } from "fs";
import { homedir } from "os";
import { basename, dirname, join } from "path";
import { comparableProjectPath } from "./comparable-path";
import { allowFileRoot } from "./file-access";
import { getAgentDir, getConfigRoot } from "./omp/paths";
import { migrateSessionFilesCwd } from "./omp/session-files";
import { samePath } from "./paths";
import {
  loadProjectRegistry,
  ProjectPathError,
  renameProjectInRegistry,
  saveProjectRegistry,
  validateProjectPath,
} from "./project-registry";
import { releaseIdleRpcSessionsUnder } from "./rpc-manager";
import { invalidateSessionListCache } from "./session-reader";
import type { ManagedProject } from "./types";
import { invalidateProjectCache, listWorktrees, resolveProject } from "./worktree";

const WINDOWS_RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isPathEqualOrInside(candidate: string, root: string): boolean {
  const compCandidate = comparableProjectPath(candidate);
  const compRoot = comparableProjectPath(root);
  if (!compCandidate || !compRoot) return false;
  if (compCandidate === compRoot) return true;
  const prefix = compRoot === "/" ? "/" : `${compRoot}/`;
  return compCandidate.startsWith(prefix);
}

/**
 * Validate a single directory segment for workspace folder renaming. Rejects
 * traversal segments, separators, control characters, trailing dots/spaces, and
 * reserved Windows device names.
 */
export function validateFolderSegment(name: string): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (
    !trimmed
    || trimmed === "."
    || trimmed === ".."
    || trimmed.includes("/")
    || trimmed.includes("\\")
    || trimmed.endsWith(".")
    || hasControlChars(trimmed)
    || WINDOWS_RESERVED_NAME_RE.test(trimmed)
  ) {
    throw new ProjectPathError("invalid_folder_name", "Invalid workspace folder name");
  }
  return trimmed;
}

function toManagedProject(entry: {
  path: string;
  addedAt: string;
  alias?: string;
  sortOrder?: number;
  pinOrder?: number;
  launchConfig?: ManagedProject["launchConfig"];
}): ManagedProject {
  return {
    path: entry.path,
    addedAt: entry.addedAt,
    ...(entry.alias !== undefined ? { alias: entry.alias } : {}),
    ...(entry.sortOrder !== undefined ? { sortOrder: entry.sortOrder } : {}),
    ...(entry.pinOrder !== undefined ? { pinOrder: entry.pinOrder } : {}),
    ...(entry.launchConfig !== undefined ? { launchConfig: entry.launchConfig } : {}),
  };
}

/**
 * Rename a local workspace folder on disk, atomically update `projects.json`
 * and migrate session JSONL `header.cwd` entries pointing inside `oldRoot`.
 */
export async function renameLocalProjectDirectory(
  cwd: string,
  newName: string,
): Promise<{ project: ManagedProject; oldPath: string; newPath: string; migratedSessions: number }> {
  const trimmedName = validateFolderSegment(newName);
  const oldPath = validateProjectPath(cwd);
  const resolved = await resolveProject(oldPath);
  if (resolved.isWorktree) {
    throw new ProjectPathError("cannot_rename_worktree", "Git worktree directories cannot be renamed here");
  }
  const canonicalOld = resolved.projectRoot;

  if (
    dirname(canonicalOld) === canonicalOld
    || isPathEqualOrInside(homedir(), canonicalOld)
    || isPathEqualOrInside(getConfigRoot(), canonicalOld)
    || isPathEqualOrInside(getAgentDir(), canonicalOld)
    || isPathEqualOrInside(canonicalOld, getAgentDir())
    || isPathEqualOrInside(process.cwd(), canonicalOld)
  ) {
    throw new ProjectPathError("cannot_rename_protected_dir", "This directory is protected and cannot be renamed");
  }

  const targetPath = join(dirname(canonicalOld), trimmedName);
  if (basename(canonicalOld) === trimmedName) {
    const existing = loadProjectRegistry().projects.find(
      (entry) => comparableProjectPath(entry.path) === comparableProjectPath(canonicalOld),
    );
    return {
      project: existing ? toManagedProject(existing) : { path: canonicalOld },
      oldPath: canonicalOld,
      newPath: canonicalOld,
      migratedSessions: 0,
    };
  }

  const isCaseOnlyRename = samePath(canonicalOld, targetPath) && basename(canonicalOld) !== trimmedName;
  if (!isCaseOnlyRename && existsSync(targetPath)) {
    throw new ProjectPathError("directory_exists", `Target directory already exists: ${targetPath}`);
  }

  try {
    const worktrees = await listWorktrees(canonicalOld);
    if (worktrees.length > 1) {
      throw new ProjectPathError("workspace_has_worktrees", "Remove linked Git worktrees before renaming this repository");
    }
  } catch (error) {
    if (error instanceof ProjectPathError) throw error;
    // Ignore non-git directories where listWorktrees fails.
  }

  const rpcRelease = await releaseIdleRpcSessionsUnder(canonicalOld, isPathEqualOrInside);
  if (rpcRelease.blockedByRunning > 0) {
    throw new ProjectPathError("workspace_has_running_sessions", "Wait for active sessions in this workspace to finish before renaming the folder");
  }

  if (isCaseOnlyRename) {
    const tempPath = `${canonicalOld}.foxnio-rename-${process.pid}-${Date.now()}`;
    renameSync(canonicalOld, tempPath);
    renameSync(tempPath, targetPath);
  } else {
    renameSync(canonicalOld, targetPath);
  }

  let finalNewPath = targetPath;
  try {
    finalNewPath = realpathSync(targetPath);
  } catch {
    // Fall back to resolved sibling path.
  }

  const nextRegistry = renameProjectInRegistry(loadProjectRegistry(), canonicalOld, finalNewPath);
  saveProjectRegistry(nextRegistry);
  const migratedSessions = migrateSessionFilesCwd(canonicalOld, finalNewPath);

  invalidateProjectCache();
  invalidateSessionListCache();
  allowFileRoot(finalNewPath);

  const migratedEntry = nextRegistry.projects.find(
    (entry) => comparableProjectPath(entry.path) === comparableProjectPath(finalNewPath),
  );
  return {
    project: migratedEntry ? toManagedProject(migratedEntry) : { path: finalNewPath },
    oldPath: canonicalOld,
    newPath: finalNewPath,
    migratedSessions,
  };
}
