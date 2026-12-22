import { LOCAL_HOST_ID } from "../hosts/registry";
import { isRecord } from "../type-guards";
import {
  notifyRunningChange,
  onSessionMove,
  tapSessionFrames,
  type AgentEvent,
  type AgentSessionWrapper,
} from "../rpc-manager";
import { probeGitHeadInfo } from "./employees";
import {
  appendFoxInboxEvent,
  findFoxProjectWorkerBySession,
  getTrackedFoxWorkerSessionIds,
  rebindFoxWorkerSessionId,
  updateFoxProjectWorker,
} from "./store";
import { syncFoxWorkspaceContext } from "./workspace";

interface CoordinatorObserverState {
  unsubTap: () => void;
  unsubMove: () => void;
  inFlightCompletions: Set<string>;
}

declare global {
  var __foxCoordinatorObserver: CoordinatorObserverState | undefined;
}

const OBSERVED_UI_METHODS = new Set(["askDialog", "formDialog", "confirm"]);

function extractUiPromptSummary(event: AgentEvent): string {
  const args = Array.isArray(event.args) ? event.args : [];
  const method = typeof event.method === "string" ? event.method : "";
  if (method === "askDialog" && Array.isArray(args[0]) && isRecord(args[0][0])) {
    const q = args[0][0].question;
    if (typeof q === "string" && q.trim()) return q.trim().slice(0, 280);
  }
  if (typeof args[0] === "string" && args[0].trim()) {
    return args[0].trim().slice(0, 280);
  }
  if (typeof args[1] === "string" && args[1].trim()) {
    return args[1].trim().slice(0, 280);
  }
  return "Worker is paused waiting for your confirmation or answer.";
}

async function handleWorkerTurnCompleted(
  wrapper: AgentSessionWrapper,
  inFlightCompletions: Set<string>,
): Promise<void> {
  const sessionId = wrapper.sessionId;
  if (!sessionId || inFlightCompletions.has(sessionId)) return;
  inFlightCompletions.add(sessionId);
  try {
    const binding = findFoxProjectWorkerBySession(sessionId);
    if (!binding || binding.status === "archived") return;

    let preview = "";
    if (wrapper.isAlive()) {
      try {
        const last = (await wrapper.send({ type: "get_last_assistant_text" })) as { text?: unknown } | null;
        if (last && typeof last.text === "string" && last.text.trim()) {
          preview = last.text.trim().slice(0, 800);
        }
      } catch {
        // Ignore transient timeout while child is settling or exiting
      }
    }

    let changedFiles = binding.changedFiles;
    try {
      const status = await wrapper.host.workspaceOps.gitStatus(wrapper.cwd);
      if (status.ok) {
        changedFiles = status.value.files.slice(0, 20).map((f) => f.filePath);
      }
    } catch {
      // Keep prior changedFiles if git status fails
    }

    const headInfo =
      binding.hostId === LOCAL_HOST_ID
        ? await probeGitHeadInfo(wrapper.cwd).catch(() => ({ headSha: null, recentCommits: [], dirtyCount: 0 }))
        : { headSha: null, recentCommits: [], dirtyCount: 0 };

    const updated = updateFoxProjectWorker(binding.workerId, {
      status: "idle",
      ...(preview ? { lastOutputPreview: preview } : {}),
      changedFiles,
      ...(headInfo.headSha !== null ? { lastHeadSha: headInfo.headSha } : {}),
    });

    const empPrefix = binding.employeeSlug ? `@${binding.employeeSlug} · ` : "";
    const summary = preview || updated?.lastOutputPreview || binding.taskSummary || "Worker finished its run.";
    appendFoxInboxEvent({
      kind: "completed",
      workerId: binding.workerId,
      sessionId,
      hostId: binding.hostId,
      hostLabel: wrapper.host.label,
      projectRoot: binding.projectRoot,
      projectName: binding.projectName,
      branch: binding.branch,
      ...(binding.employeeId ? { employeeId: binding.employeeId } : {}),
      ...(binding.employeeName ? { employeeName: binding.employeeName } : {}),
      ...(binding.employeeSlug ? { employeeSlug: binding.employeeSlug } : {}),
      title: `${empPrefix}${binding.projectName}${binding.branch ? ` (${binding.branch})` : ""}`,
      summary,
      changedFiles,
    });

    notifyRunningChange({ refreshSessionList: true });
    void syncFoxWorkspaceContext().catch(() => {});
  } finally {
    inFlightCompletions.delete(sessionId);
  }
}

/**
 * Start the process-wide FOX worker observer once.
 * Uses an O(1) tracked-session lookup so non-FOX sessions pay zero I/O.
 */
export function startFoxCoordinatorObserver(): void {
  if (globalThis.__foxCoordinatorObserver) return;
  const inFlightCompletions = new Set<string>();

  const unsubMove = onSessionMove((from, to) => {
    const changed = rebindFoxWorkerSessionId(from, to);
    if (changed) {
      notifyRunningChange({ refreshSessionList: true });
    }
  });

  const unsubTap = tapSessionFrames((wrapper, event) => {
    const type = event.type;
    const isTrackedEnd = type === "agent_end" && event.isTerminal !== false;
    const isTrackedUi = type === "ui_request" && typeof event.method === "string" && OBSERVED_UI_METHODS.has(event.method);
    const isTrackedError =
      type === "prompt_error"
      || (type === "notice" && event.level === "error" && typeof event.message === "string" && event.message.includes("exited unexpectedly"));

    if (!isTrackedEnd && !isTrackedUi && !isTrackedError) return;

    const sessionId = wrapper.sessionId;
    if (!sessionId || !getTrackedFoxWorkerSessionIds().has(sessionId)) return;

    if (isTrackedEnd) {
      void handleWorkerTurnCompleted(wrapper, inFlightCompletions);
      return;
    }

    const binding = findFoxProjectWorkerBySession(sessionId);
    if (!binding || binding.status === "archived") return;

    const empPrefix = binding.employeeSlug ? `@${binding.employeeSlug} · ` : "";
    const empMeta = {
      ...(binding.employeeId ? { employeeId: binding.employeeId } : {}),
      ...(binding.employeeName ? { employeeName: binding.employeeName } : {}),
      ...(binding.employeeSlug ? { employeeSlug: binding.employeeSlug } : {}),
    };

    if (isTrackedUi) {
      const summary = extractUiPromptSummary(event);
      updateFoxProjectWorker(binding.workerId, { status: "needs_input" });
      appendFoxInboxEvent({
        kind: "needs_input",
        workerId: binding.workerId,
        sessionId,
        hostId: binding.hostId,
        hostLabel: wrapper.host.label,
        projectRoot: binding.projectRoot,
        projectName: binding.projectName,
        branch: binding.branch,
        ...empMeta,
        title: `${empPrefix}${binding.projectName} needs input`,
        summary,
      });
      notifyRunningChange({ refreshSessionList: true });
      return;
    }

    const errMessage =
      typeof event.errorMessage === "string" && event.errorMessage.trim()
        ? event.errorMessage.trim()
        : typeof event.error === "string" && event.error.trim()
          ? event.error.trim()
          : typeof event.message === "string" && event.message.trim()
            ? event.message.trim()
            : "Worker encountered an execution error.";
    updateFoxProjectWorker(binding.workerId, {
      status: "error",
      lastOutputPreview: errMessage,
    });
    appendFoxInboxEvent({
      kind: "error",
      workerId: binding.workerId,
      sessionId,
      hostId: binding.hostId,
      hostLabel: wrapper.host.label,
      projectRoot: binding.projectRoot,
      projectName: binding.projectName,
      branch: binding.branch,
      ...empMeta,
      title: `${empPrefix}${binding.projectName} error`,
      summary: errMessage,
    });
    notifyRunningChange({ refreshSessionList: true });
  });

  globalThis.__foxCoordinatorObserver = { unsubTap, unsubMove, inFlightCompletions };
}

export function stopFoxCoordinatorObserver(): void {
  const active = globalThis.__foxCoordinatorObserver;
  if (!active) return;
  active.unsubTap();
  active.unsubMove();
  active.inFlightCompletions.clear();
  globalThis.__foxCoordinatorObserver = undefined;
}
