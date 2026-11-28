import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { comparableProjectPath } from "../comparable-path";
import { getHost } from "../hosts/hub";
import { LOCAL_HOST_ID } from "../hosts/registry";
import { createGitEnvironment } from "../project-command-env";
import type {
  FoxCompletionGateBlocker,
  FoxCompletionGateResult,
  FoxEvidenceItem,
  FoxRepoGitState,
} from "./types";

const execFileAsync = promisify(execFile);

function findMatchingRepoState(
  item: FoxEvidenceItem,
  repoStates: readonly FoxRepoGitState[],
): FoxRepoGitState | undefined {
  const targetCwd = comparableProjectPath(item.cwd);
  return repoStates.find(
    (repo) => repo.hostId === item.hostId && comparableProjectPath(repo.cwd) === targetCwd,
  );
}

/**
 * Validate evidence items against current repository Git SHA and dirty state.
 * Unbound evidence (`boundGitSha === null`) stays visibly flagged as unbound in UI.
 */
export function evaluateEvidenceStaleness(
  items: readonly FoxEvidenceItem[],
  repoStates: readonly FoxRepoGitState[],
): FoxEvidenceItem[] {
  return items.map((item) => {
    if (item.boundGitSha === null) {
      return { ...item, stale: false };
    }
    const repo = findMatchingRepoState(item, repoStates);
    if (!repo) {
      return { ...item };
    }
    if (repo.headSha !== null && repo.headSha !== item.boundGitSha) {
      return {
        ...item,
        stale: true,
        staleReason: "git_sha_drifted",
        status: "stale",
        humanCheckedOff: false,
      };
    }
    if (item.boundDirty === false && repo.dirty === true) {
      return {
        ...item,
        stale: true,
        staleReason: "working_tree_modified",
        status: "stale",
        humanCheckedOff: false,
      };
    }
    return {
      ...item,
      stale: false,
      staleReason: undefined,
    };
  });
}

/**
 * Hard completion gate implementing fox-v2-design.md §1.3 #4 & §5.4:
 * Worker idle != completion; stale/failed/pending/un-signed evidence blocks `goal complete`.
 */
export function evaluateCompletionGate(input: {
  evidence: readonly FoxEvidenceItem[];
  pendingApprovals: number;
  pendingAsks: number;
  activeWorkers: number;
  uncertainDispatches?: number;
  requireEvidence?: boolean;
}): FoxCompletionGateResult {
  const blockers: FoxCompletionGateBlocker[] = [];
  const { evidence, pendingApprovals, pendingAsks, activeWorkers, uncertainDispatches = 0, requireEvidence = true } = input;

  if (requireEvidence && evidence.length === 0) {
    blockers.push({
      code: "no_evidence",
      message: "At least one verification or delivery evidence record is required before completion.",
    });
  }

  let staleCount = 0;
  let checkedOffCount = 0;
  for (const item of evidence) {
    const isStale = item.stale === true || item.status === "stale";
    if (isStale) {
      staleCount += 1;
      blockers.push({
        code: "stale_evidence",
        itemId: item.id,
        message: `Evidence "${item.criterionLabel}" is stale (${item.staleReason ?? "code drifted"}) and must be re-verified.`,
      });
    } else if (item.status !== "passed") {
      blockers.push({
        code: "criterion_not_passed",
        itemId: item.id,
        message: `Criterion "${item.criterionLabel}" is ${item.status}.`,
      });
    }

    if (item.humanCheckedOff && !isStale) {
      checkedOffCount += 1;
    } else if (!isStale && item.status === "passed") {
      blockers.push({
        code: "human_signoff_required",
        itemId: item.id,
        message: `Human sign-off required for "${item.criterionLabel}".`,
      });
    }
  }

  if (pendingApprovals > 0) {
    blockers.push({
      code: "pending_approvals",
      message: `${pendingApprovals} pending approval card(s) must be resolved.`,
    });
  }
  if (pendingAsks > 0) {
    blockers.push({
      code: "pending_asks",
      message: `${pendingAsks} worker ask dialog(s) remain unanswered.`,
    });
  }
  if (activeWorkers > 0) {
    blockers.push({
      code: "active_workers",
      message: `${activeWorkers} worker session(s) are still running.`,
    });
  }
  if (uncertainDispatches > 0) {
    blockers.push({
      code: "uncertain_dispatch",
      message: `${uncertainDispatches} post-restart uncertain dispatch(es) remain unresolved.`,
    });
  }

  return {
    canComplete: blockers.length === 0,
    blockers,
    checkedOffCount,
    totalCriteriaCount: evidence.length,
    staleCount,
  };
}

/** Read-only repository Git SHA & dirty probe across local & linked remote hosts. */
export async function probeGitRepoState(hostId: string, cwd: string): Promise<FoxRepoGitState> {
  if (!cwd) return { hostId, cwd, headSha: null, dirty: false };

  if (hostId === LOCAL_HOST_ID) {
    try {
      const env = createGitEnvironment({ LC_ALL: "C" });
      const [{ stdout: shaOut }, { stdout: statusOut }] = await Promise.all([
        execFileAsync("git", ["-C", cwd, "rev-parse", "HEAD"], { timeout: 4_000, env }),
        execFileAsync("git", ["-C", cwd, "status", "--porcelain"], { timeout: 4_000, env }),
      ]);
      return {
        hostId,
        cwd,
        headSha: shaOut.trim() || null,
        dirty: statusOut.trim().length > 0,
      };
    } catch {
      return { hostId, cwd, headSha: null, dirty: false };
    }
  }

  try {
    const host = getHost(hostId);
    if (!host) return { hostId, cwd, headSha: null, dirty: false };
    const status = await host.workspaceOps.gitStatus(cwd);
    if (!status.ok) return { hostId, cwd, headSha: null, dirty: false };
    return {
      hostId,
      cwd,
      headSha: null,
      dirty: status.value.files.length > 0,
    };
  } catch {
    return { hostId, cwd, headSha: null, dirty: false };
  }
}
