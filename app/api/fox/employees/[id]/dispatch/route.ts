import { comparableProjectPath } from "@/lib/comparable-path";
import { canonicalizePhysicalPath } from "@/lib/fox/policy";
import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import {
  archiveFoxProjectWorker,
  getFoxEmployee,
  listFoxProjectWorkers,
} from "@/lib/fox/store";
import { syncFoxWorkspaceContext } from "@/lib/fox/workspace";
import { dispatchFoxEmployeeViaRpc } from "@/lib/rpc-manager";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const decoded = decodeURIComponent(id);
    const employee = getFoxEmployee(decoded);
    if (!employee) {
      return Response.json(
        { error: `Employee not found: ${decoded}`, code: "employee_not_found" },
        { status: 404, headers: FOX_NO_STORE_HEADERS },
      );
    }

    const body = await readFoxJsonBody(request);
    const action = typeof body.action === "string" ? body.action.trim() : "dispatch";

    if (action === "reset_context") {
      const targetWorkerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
      const targetRootKey =
        typeof body.projectRoot === "string" && body.projectRoot.trim()
          ? comparableProjectPath(canonicalizePhysicalPath(body.projectRoot.trim()))
          : "";

      const matching = listFoxProjectWorkers().filter((w) => {
        const owns = w.employeeId === employee.id || w.employeeSlug === employee.persona.slug;
        if (!owns) return false;
        if (targetWorkerId && w.workerId !== targetWorkerId && w.sessionId !== targetWorkerId) return false;
        if (targetRootKey && comparableProjectPath(w.projectRoot) !== targetRootKey) return false;
        return true;
      });

      const archivedIds: string[] = [];
      for (const w of matching) {
        const res = archiveFoxProjectWorker(w.workerId);
        if (res) archivedIds.push(w.workerId);
      }

      void syncFoxWorkspaceContext().catch(() => {});
      return Response.json(
        { reset: true, archivedWorkers: archivedIds.length, workerIds: archivedIds },
        { headers: FOX_NO_STORE_HEADERS },
      );
    }

    if (action !== "dispatch") {
      return Response.json(
        { error: "Unsupported employee action.", code: "invalid_action" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }

    const project = typeof body.project === "string" ? body.project.trim() : "";
    const task = typeof body.task === "string" ? body.task.trim() : "";
    if (!project || !task) {
      return Response.json(
        { error: "project and task are required.", code: "invalid_dispatch" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }

    const strategy =
      body.strategy === "reuse" || body.strategy === "new_worktree" || body.strategy === "direct"
        ? body.strategy
        : undefined;

    const outcome = await dispatchFoxEmployeeViaRpc({
      employee: employee.id,
      project,
      task,
      strategy,
      ...(typeof body.resetContext === "boolean" ? { resetContext: body.resetContext } : {}),
      ...(typeof body.readOnly === "boolean" ? { readOnly: body.readOnly } : {}),
      ...(typeof body.handoffFromWorkerId === "string"
        ? { handoffFromWorkerId: body.handoffFromWorkerId }
        : {}),
    });

    return Response.json(outcome, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
