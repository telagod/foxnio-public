import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { comparableProjectPath } from "../comparable-path";
import { LOCAL_HOST_ID } from "../hosts/registry";
import { createGitEnvironment } from "../project-command-env";
import { listWorktrees, removeWorktree } from "../worktree";
import { canonicalizePhysicalPath, evaluateFoxActionPolicy } from "./policy";
import {
  archiveFoxProjectWorker,
  findFoxProjectWorkerBySession,
  loadFoxPersistedState,
} from "./store";
import type { FoxProjectWorkerBinding } from "./types";

const execFileAsync = promisify(execFile);
const MAX_DIFF_PREVIEW_CHARS = 16_000;

export interface FoxWorkerDiffSummary {
  cwd: string;
  projectRoot: string;
  branch: string | null;
  isWorktree: boolean;
  dirty: boolean;
  statusLines: string[];
  changedFiles: string[];
  aheadCommits: string[];
  diffStat: string;
  diffPreview: string;
}

export type FoxWorktreeMergeResult =
  | {
      ok: true;
      mergedBranch: string;
      mainHeadSha: string;
      summary: string;
    }
  | {
      ok: false;
      code:
        | "invalid_worktree"
        | "workspace_read_only_locked"
        | "worktree_uncommitted_changes"
        | "main_repo_dirty"
        | "nothing_to_merge"
        | "merge_conflict"
        | "git_error";
      error: string;
    };

export type FoxWorktreeCleanupResult =
  | {
      ok: true;
      removedWorktree: boolean;
      worker: FoxProjectWorkerBinding;
    }
  | {
      ok: false;
      code: "worker_not_found" | "worker_running" | "worktree_dirty" | "git_error";
      error: string;
    };

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    timeout: 15_000,
    maxBuffer: 2 * 1024 * 1024,
    env: createGitEnvironment({ LC_ALL: "C" }),
  });
  return stdout.trimEnd();
}

function extractGitErrorMessage(error: unknown): string {
  const stderr = (error as { stderr?: string }).stderr;
  if (typeof stderr === "string" && stderr.trim()) return stderr.trim();
  return error instanceof Error ? error.message : String(error);
}

function parsePorcelainPaths(statusOutput: string): { statusLines: string[]; changedFiles: string[] } {
  const statusLines: string[] = [];
  const changedFiles: string[] = [];
  for (const rawLine of statusOutput.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    statusLines.push(rawLine);
    const body = rawLine.length > 3 ? rawLine.slice(3).trim() : rawLine.trim();
    const renameIdx = body.lastIndexOf(" -> ");
    const filePath = renameIdx >= 0 ? body.slice(renameIdx + 4).trim() : body;
    if (filePath) changedFiles.push(filePath);
  }
  return { statusLines, changedFiles };
}

function truncatePreview(text: string): string {
  if (text.length <= MAX_DIFF_PREVIEW_CHARS) return text;
  return `${text.slice(0, MAX_DIFF_PREVIEW_CHARS)}\n\n... (diff truncated at ${MAX_DIFF_PREVIEW_CHARS} chars)`;
}

/**
 * Inspect uncommitted changes and branch commits ahead of the main checkout
 * for a FOX worker directory without modifying repository state.
 */
export async function inspectFoxWorkerDiff(input: {
  cwd: string;
  projectRoot: string;
  branch: string | null;
  isWorktree: boolean;
}): Promise<FoxWorkerDiffSummary> {
  const { cwd, projectRoot, branch, isWorktree } = input;
  if (!existsSync(cwd)) {
    return {
      cwd,
      projectRoot,
      branch,
      isWorktree,
      dirty: false,
      statusLines: [],
      changedFiles: [],
      aheadCommits: [],
      diffStat: "",
      diffPreview: "",
    };
  }

  let statusLines: string[] = [];
  let changedFiles: string[] = [];
  try {
    const statusOut = await runGit(cwd, ["status", "--porcelain"]);
    const parsed = parsePorcelainPaths(statusOut);
    statusLines = parsed.statusLines;
    changedFiles = parsed.changedFiles;
  } catch {
    return {
      cwd,
      projectRoot,
      branch,
      isWorktree,
      dirty: false,
      statusLines: [],
      changedFiles: [],
      aheadCommits: [],
      diffStat: "",
      diffPreview: "",
    };
  }

  const dirty = statusLines.length > 0;
  let aheadCommits: string[] = [];
  let baseRef: string | null = null;

  if (isWorktree && branch && existsSync(projectRoot)) {
    try {
      const mainHead = (await runGit(projectRoot, ["rev-parse", "HEAD"])).trim();
      if (mainHead) {
        baseRef = mainHead;
        const aheadOut = await runGit(cwd, ["log", "--oneline", "-n", "20", `${mainHead}..HEAD`]);
        aheadCommits = aheadOut ? aheadOut.split(/\r?\n/).filter(Boolean) : [];
      }
    } catch {
      aheadCommits = [];
    }
  }

  let diffStat = "";
  let diffPreview = "";
  try {
    if (dirty) {
      diffStat = await runGit(cwd, ["diff", "HEAD", "--stat"]).catch(() => runGit(cwd, ["diff", "--stat"]));
      diffPreview = await runGit(cwd, ["diff", "HEAD"]).catch(() => runGit(cwd, ["diff"]));
    } else if (baseRef && aheadCommits.length > 0) {
      diffStat = await runGit(cwd, ["diff", "--stat", `${baseRef}...HEAD`]);
      diffPreview = await runGit(cwd, ["diff", `${baseRef}...HEAD`]);
    }
  } catch {
    diffStat = "";
    diffPreview = "";
  }

  if (changedFiles.length === 0 && baseRef && aheadCommits.length > 0) {
    try {
      const committedFiles = await runGit(cwd, ["diff", "--name-only", `${baseRef}...HEAD`]);
      changedFiles = committedFiles ? committedFiles.split(/\r?\n/).filter(Boolean) : [];
    } catch {
      // keep empty
    }
  }

  return {
    cwd,
    projectRoot,
    branch,
    isWorktree,
    dirty,
    statusLines,
    changedFiles,
    aheadCommits,
    diffStat,
    diffPreview: truncatePreview(diffPreview),
  };
}

/**
 * Guarded merge of a completed FOX worker worktree branch back into the main
 * checkout's current HEAD. Refuses dirty checkouts, read-only locked repos, and
 * auto-aborts cleanly on merge conflict.
 */
export async function mergeFoxWorkerWorktree(input: {
  projectRoot: string;
  worktreePath: string;
  branch: string;
  hostId?: string;
}): Promise<FoxWorktreeMergeResult> {
  const hostId = input.hostId?.trim() || LOCAL_HOST_ID;
  const branch = input.branch.trim();
  if (!branch || branch.startsWith("-")) {
    return { ok: false, code: "invalid_worktree", error: "A valid worker branch name is required to merge." };
  }

  const state = loadFoxPersistedState();
  const policyDecision = evaluateFoxActionPolicy({
    action: "git_commit",
    hostId,
    targetPath: input.projectRoot,
    missionId: null,
    rules: state.rules,
    agentToolsEnabled: true,
    mutating: true,
    params: { op: "merge_worktree", branch, worktreePath: input.worktreePath },
  });
  if (!policyDecision.allowed && policyDecision.tier === 3) {
    return { ok: false, code: "workspace_read_only_locked", error: policyDecision.reason };
  }

  let worktrees;
  try {
    worktrees = await listWorktrees(input.projectRoot);
  } catch (error) {
    return { ok: false, code: "git_error", error: extractGitErrorMessage(error) };
  }

  const targetKey = comparableProjectPath(canonicalizePhysicalPath(input.worktreePath));
  const matched = worktrees.find(
    (wt) => comparableProjectPath(canonicalizePhysicalPath(wt.path)) === targetKey,
  );
  if (!matched || matched.isMain) {
    return {
      ok: false,
      code: "invalid_worktree",
      error: `Not an active non-main worktree of ${input.projectRoot}: ${input.worktreePath}`,
    };
  }

  try {
    const wtStatus = await runGit(input.worktreePath, ["status", "--porcelain"]);
    if (wtStatus.trim().length > 0) {
      return {
        ok: false,
        code: "worktree_uncommitted_changes",
        error: "Worker worktree has uncommitted changes; commit or discard them before merging.",
      };
    }

    const mainStatus = await runGit(input.projectRoot, ["status", "--porcelain"]);
    if (mainStatus.trim().length > 0) {
      return {
        ok: false,
        code: "main_repo_dirty",
        error: "Main checkout has uncommitted changes; commit or stash them before merging.",
      };
    }

    const aheadCountOut = await runGit(input.projectRoot, ["rev-list", "--count", `HEAD..${branch}`]);
    const aheadCount = Number.parseInt(aheadCountOut.trim(), 10) || 0;
    if (aheadCount <= 0) {
      return {
        ok: false,
        code: "nothing_to_merge",
        error: `Branch "${branch}" has no commits ahead of HEAD.`,
      };
    }
  } catch (error) {
    return { ok: false, code: "git_error", error: extractGitErrorMessage(error) };
  }

  try {
    const summary = await runGit(input.projectRoot, [
      "merge",
      "--no-ff",
      branch,
      "-m",
      `Merge FOX worker branch ${branch}`,
    ]);
    const mainHeadSha = (await runGit(input.projectRoot, ["rev-parse", "--short", "HEAD"])).trim();
    return {
      ok: true,
      mergedBranch: branch,
      mainHeadSha,
      summary: summary || `Merged ${branch} at ${mainHeadSha}`,
    };
  } catch (error) {
    try {
      await runGit(input.projectRoot, ["merge", "--abort"]);
    } catch {
      // ignore if merge state already clean
    }
    return {
      ok: false,
      code: "merge_conflict",
      error: `Merge conflict while merging "${branch}": ${extractGitErrorMessage(error)}`,
    };
  }
}

/**
 * Remove an isolated FOX worker worktree (when present and non-main) and
 * archive its project-worker binding.
 */
export async function cleanupFoxWorkerWorktree(input: {
  workerIdOrSessionId: string;
  force?: boolean;
  isSessionRunning?: (sessionId: string) => boolean;
}): Promise<FoxWorktreeCleanupResult> {
  const binding = findFoxProjectWorkerBySession(input.workerIdOrSessionId);
  if (!binding) {
    return {
      ok: false,
      code: "worker_not_found",
      error: `FOX project worker not found: ${input.workerIdOrSessionId}`,
    };
  }

  if (input.isSessionRunning?.(binding.sessionId)) {
    return {
      ok: false,
      code: "worker_running",
      error: "Cannot clean up worktree while its worker session is still running.",
    };
  }

  let removedWorktree = false;
  if (binding.isWorktree && existsSync(binding.cwd)) {
    try {
      await removeWorktree(binding.projectRoot, binding.cwd, input.force === true);
      removedWorktree = true;
    } catch (error) {
      const msg = extractGitErrorMessage(error);
      if (/modified or untracked files/i.test(msg) || /dirty/i.test(msg)) {
        return {
          ok: false,
          code: "worktree_dirty",
          error: `Worktree has uncommitted or untracked changes (${msg}). Pass force=true if you intend to discard them.`,
        };
      }
      return { ok: false, code: "git_error", error: msg };
    }
  }

  const archived = archiveFoxProjectWorker(binding.workerId);
  return {
    ok: true,
    removedWorktree,
    worker: archived ?? { ...binding, status: "archived", archivedAt: Date.now() },
  };
}
