import { apiErrorResponse } from "@/lib/api-utils";
import { LOCAL_HOST_ID } from "@/lib/hosts/registry";
import { ProjectPathError } from "@/lib/project-registry";
import { renameLocalProjectDirectory } from "@/lib/project-rename";
import { isRecord } from "@/lib/type-guards";

const CONFLICT_ERROR_CODES = new Set([
  "directory_exists",
  "workspace_has_running_sessions",
  "workspace_has_worktrees",
]);

/** POST /api/projects/rename  body: { cwd, newName, hostId? } */
export async function POST(req: Request) {
  try {
    const body: unknown = await req.json();
    if (!isRecord(body)) {
      return Response.json({ error: "Project target must be an object", code: "invalid_target" }, { status: 400 });
    }
    const hostId = typeof body.hostId === "string" ? body.hostId.trim() : "";
    if (hostId && hostId !== LOCAL_HOST_ID) {
      return Response.json(
        { error: "Renaming directories on remote hosts is not supported", code: "remote_rename_unsupported" },
        { status: 400 },
      );
    }
    const cwd = typeof body.cwd === "string" ? body.cwd : "";
    const newName = typeof body.newName === "string" ? body.newName : "";
    const result = await renameLocalProjectDirectory(cwd, newName);
    return Response.json(result);
  } catch (error) {
    if (error instanceof ProjectPathError) {
      const status = CONFLICT_ERROR_CODES.has(error.code) ? 409 : 400;
      return Response.json({ error: error.message, code: error.code }, { status });
    }
    if (error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code === "EEXIST") {
      return Response.json({ error: "Target directory already exists", code: "directory_exists" }, { status: 409 });
    }
    return apiErrorResponse(error);
  }
}
