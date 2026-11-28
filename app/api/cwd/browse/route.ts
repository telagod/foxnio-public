import { apiErrorResponse, opErrorResponse, resolveWorkspaceHost } from "@/lib/api-utils";
import { parseJsonWithinLimit, RequestBodyTooLargeError } from "@/lib/bounded-form-data";
import { isRecord } from "@/lib/type-guards";

const MAX_CREATE_DIR_BODY_BYTES = 16 * 1024;

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const resolved = await resolveWorkspaceHost(params.get("hostId") ?? undefined, null);
    if ("response" in resolved) return resolved.response;
    const result = await resolved.host.workspaceOps.browseDirectories(params.get("path"));
    return result.ok ? Response.json(result.value) : opErrorResponse(result);
  } catch (error) { return apiErrorResponse(error); }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await parseJsonWithinLimit(request, MAX_CREATE_DIR_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return Response.json({ error: error.message, code: "request_too_large" }, { status: 413 });
    }
    return Response.json({ error: "Invalid JSON payload", code: "invalid_request" }, { status: 400 });
  }
  if (!isRecord(body)) {
    return Response.json({ error: "Invalid workspace request", code: "invalid_request" }, { status: 400 });
  }
  try {
    const parentPath = typeof body.parentPath === "string" ? body.parentPath : "";
    const name = typeof body.name === "string" ? body.name : "";
    const hostId = typeof body.hostId === "string" ? body.hostId : undefined;
    const resolved = await resolveWorkspaceHost(hostId, null);
    if ("response" in resolved) return resolved.response;
    const result = await resolved.host.workspaceOps.createDirectory(parentPath, name);
    return result.ok ? Response.json(result.value, { status: 201 }) : opErrorResponse(result);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
