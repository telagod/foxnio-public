import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import {
  archiveFoxProjectWorker,
  findFoxProjectWorkerBySession,
} from "@/lib/fox/store";
import {
  cleanupFoxWorkerWorktree,
  inspectFoxWorkerDiff,
  mergeFoxWorkerWorktree,
} from "@/lib/fox/worktree-ops";
import { listSessionsAllHosts } from "@/lib/hosts/session-index";
import { deliverFoxWorkerFollowUp, getRpcSession } from "@/lib/rpc-manager";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  try {
    const { sessionId } = await params;
    const body = await readFoxJsonBody(request);
    const action = typeof body.action === "string" ? body.action.trim() : "";
    const binding = findFoxProjectWorkerBySession(sessionId);
    const targetSessionId = binding?.sessionId ?? sessionId;

    if (action === "follow_up") {
      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!message) {
        return Response.json(
          { error: "Follow-up message is required.", code: "invalid_message" },
          { status: 400, headers: FOX_NO_STORE_HEADERS },
        );
      }
      const result = await deliverFoxWorkerFollowUp(targetSessionId, message);
      return Response.json(result, { headers: FOX_NO_STORE_HEADERS });
    }

    if (action === "abort") {
      const rpc = getRpcSession(targetSessionId);
      if (!rpc?.isAlive()) {
        return Response.json({ aborted: false, reason: "not_running" }, { headers: FOX_NO_STORE_HEADERS });
      }
      await rpc.send({ type: "abort" });
      return Response.json({ aborted: true, sessionId: targetSessionId }, { headers: FOX_NO_STORE_HEADERS });
    }

    if (action === "diff") {
      let cwd = binding?.cwd ?? getRpcSession(targetSessionId)?.cwd ?? "";
      if (!cwd) {
        const sessions = await listSessionsAllHosts().catch(() => []);
        cwd = sessions.find((s) => s.id === targetSessionId)?.cwd ?? "";
      }
      if (!cwd) {
        return Response.json(
          { error: `Worker workspace directory not found for ${sessionId}.`, code: "worker_not_found" },
          { status: 404, headers: FOX_NO_STORE_HEADERS },
        );
      }
      const diff = await inspectFoxWorkerDiff({
        cwd,
        projectRoot: binding?.projectRoot ?? cwd,
        branch: binding?.branch ?? null,
        isWorktree: binding?.isWorktree ?? false,
      });
      return Response.json({ diff }, { headers: FOX_NO_STORE_HEADERS });
    }

    if (action === "merge") {
      if (!binding || !binding.isWorktree || !binding.branch) {
        return Response.json(
          { error: "This worker is not bound to an isolated Git worktree branch.", code: "invalid_worktree" },
          { status: 400, headers: FOX_NO_STORE_HEADERS },
        );
      }
      const result = await mergeFoxWorkerWorktree({
        projectRoot: binding.projectRoot,
        worktreePath: binding.cwd,
        branch: binding.branch,
        hostId: binding.hostId,
      });
      if (!result.ok) {
        const status = result.code === "workspace_read_only_locked"
          ? 403
          : result.code === "invalid_worktree"
            ? 400
            : 409;
        return Response.json(result, { status, headers: FOX_NO_STORE_HEADERS });
      }
      return Response.json(result, { headers: FOX_NO_STORE_HEADERS });
    }

    if (action === "cleanup") {
      const force = body.force === true;
      const result = await cleanupFoxWorkerWorktree({
        workerIdOrSessionId: binding?.workerId ?? targetSessionId,
        force,
        isSessionRunning: (sid) => Boolean(getRpcSession(sid)?.isRunning()),
      });
      if (!result.ok) {
        const status = result.code === "worker_not_found"
          ? 404
          : result.code === "worker_running" || result.code === "worktree_dirty"
            ? 409
            : 400;
        return Response.json(
          { ...result, dirty: result.code === "worktree_dirty" },
          { status, headers: FOX_NO_STORE_HEADERS },
        );
      }
      return Response.json(result, { headers: FOX_NO_STORE_HEADERS });
    }

    if (action === "archive") {
      const archived = archiveFoxProjectWorker(binding?.workerId ?? targetSessionId);
      if (!archived) {
        return Response.json(
          { error: `FOX worker not found: ${sessionId}`, code: "worker_not_found" },
          { status: 404, headers: FOX_NO_STORE_HEADERS },
        );
      }
      return Response.json({ archived: true, worker: archived }, { headers: FOX_NO_STORE_HEADERS });
    }

    return Response.json(
      { error: "Unsupported worker action.", code: "invalid_worker_action" },
      { status: 400, headers: FOX_NO_STORE_HEADERS },
    );
  } catch (error) {
    return foxErrorResponse(error);
  }
}
