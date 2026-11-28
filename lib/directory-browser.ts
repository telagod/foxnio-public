import * as fsPromises from "fs/promises";
import { homedir } from "os";
import path from "path";
import {
  parseBreadcrumbs,
  validateSubdirectoryName,
  type DirectoryValidationError,
  type PathBreadcrumb,
} from "./directory-paths";

export {
  parseBreadcrumbs,
  validateSubdirectoryName,
  type DirectoryValidationError,
  type PathBreadcrumb,
};

export interface BrowsableDirectory {
  name: string;
  path: string;
}

export function shouldShowWindowsDrivePicker(
  directory?: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "win32" && !directory;
}

export function getWindowsDriveCandidates(): BrowsableDirectory[] {
  return "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((letter) => ({
    name: `${letter}:`,
    path: `${letter}:\\`,
  }));
}

export async function listWindowsDrives(): Promise<BrowsableDirectory[]> {
  const candidates = await Promise.all(getWindowsDriveCandidates().map(async (drive) => {
    try {
      const driveStat = await fsPromises.stat(drive.path);
      return driveStat.isDirectory() ? drive : null;
    } catch {
      return null;
    }
  }));
  return candidates.filter((drive): drive is BrowsableDirectory => drive !== null);
}

export function getBrowseStartDirectory(directory?: string): string {
  return directory || homedir();
}

export function normalizeDirectory(directory: string): string {
  if (directory === "~") return homedir();
  if (directory.startsWith("~/")) return path.resolve(homedir(), directory.slice(2));
  return path.resolve(directory);
}

export function getParentDirectory(directory: string): string | null {
  const pathApi = /^[a-zA-Z]:[\\/]/.test(directory) || directory.startsWith("\\\\")
    ? path.win32
    : directory.startsWith("/") ? path.posix : path;
  const normalized = pathApi.normalize(directory);
  const parent = pathApi.dirname(normalized);
  return parent === normalized ? null : parent;
}

export async function resolveDirectory(directory: string): Promise<string> {
  return fsPromises.realpath(normalizeDirectory(directory));
}

export async function listDirectories(directory: string): Promise<BrowsableDirectory[]> {
  const entries = await fsPromises.readdir(directory, { withFileTypes: true });
  // Skip broken, inaccessible, or non-directory symlinks.
  const candidates = await Promise.all(entries.map(async (entry) => {
    if (entry.isDirectory()) {
      return { name: entry.name, path: path.join(directory, entry.name) };
    }
    if (!entry.isSymbolicLink()) return null;

    try {
      const entryPath = path.join(directory, entry.name);
      const realEntryPath = await fsPromises.realpath(entryPath);
      const entryStat = await fsPromises.stat(realEntryPath);
      if (!entryStat.isDirectory()) return null;
      return { name: entry.name, path: entryPath };
    } catch {
      return null;
    }
  }));

  return candidates
    .filter((entry): entry is BrowsableDirectory => entry !== null)
    .sort((left, right) => left.name.localeCompare(right.name));
}

export class DirectoryBrowserError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function errnoCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

/**
 * Atomically creates a single direct child directory under an existing resolved
 * parent directory. Never overwrites existing entries, initializes git, or
 * creates extra files.
 */
export async function createSubdirectory(
  parentPath: string,
  rawName: string,
): Promise<{ path: string; name: string }> {
  const validated = validateSubdirectoryName(rawName);
  if (!validated.ok) {
    throw new DirectoryBrowserError(validated.status, validated.code, validated.error);
  }

  let resolvedParent: string;
  try {
    resolvedParent = await resolveDirectory(parentPath);
  } catch (error) {
    const err = errnoCode(error);
    if (err === "EACCES" || err === "EPERM") {
      throw new DirectoryBrowserError(403, "permission_denied", "Permission denied");
    }
    throw new DirectoryBrowserError(404, "directory_not_found", "Parent directory does not exist");
  }

  let parentStat: Awaited<ReturnType<typeof fsPromises.stat>>;
  try {
    parentStat = await fsPromises.stat(resolvedParent);
  } catch (error) {
    const err = errnoCode(error);
    if (err === "EACCES" || err === "EPERM") {
      throw new DirectoryBrowserError(403, "permission_denied", "Permission denied");
    }
    throw new DirectoryBrowserError(404, "directory_not_found", "Parent directory does not exist");
  }
  if (!parentStat.isDirectory()) {
    throw new DirectoryBrowserError(400, "not_a_directory", "Parent path is not a directory");
  }

  const target = path.join(resolvedParent, validated.name);
  if (path.dirname(target) !== resolvedParent) {
    throw new DirectoryBrowserError(400, "invalid_directory_name", "Invalid folder name");
  }

  try {
    await fsPromises.mkdir(target, { recursive: false });
  } catch (error) {
    const err = errnoCode(error);
    if (err === "EEXIST") {
      throw new DirectoryBrowserError(409, "directory_exists", "A folder or file with that name already exists");
    }
    if (err === "EACCES" || err === "EPERM" || err === "EROFS") {
      throw new DirectoryBrowserError(403, "permission_denied", "Permission denied");
    }
    if (err === "ENAMETOOLONG" || err === "EINVAL") {
      throw new DirectoryBrowserError(400, "invalid_directory_name", "Invalid folder name");
    }
    if (err === "ENOTDIR") {
      throw new DirectoryBrowserError(400, "not_a_directory", "Parent path is not a directory");
    }
    if (err === "ENOENT") {
      throw new DirectoryBrowserError(404, "directory_not_found", "Parent directory does not exist");
    }
    throw error;
  }

  const realTarget = await fsPromises.realpath(target);
  return { path: realTarget, name: validated.name };
}
