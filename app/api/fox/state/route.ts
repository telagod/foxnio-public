import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { bindPrimaryFoxSession, buildFoxStateSnapshot } from "@/lib/fox/store";

export async function GET() {
  try {
    const snapshot = await buildFoxStateSnapshot();
    return Response.json(snapshot, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    const sessionId = body.sessionId === null
      ? null
      : typeof body.sessionId === "string"
        ? body.sessionId.trim() || null
        : undefined;
    if (sessionId === undefined) {
      return Response.json(
        { error: "sessionId must be a string or null.", code: "invalid_session_id" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }
    const hostId = typeof body.hostId === "string" && body.hostId.trim() ? body.hostId.trim() : undefined;
    const cwd = body.cwd === null ? null : typeof body.cwd === "string" ? body.cwd : undefined;
    const resetEpoch = body.resetEpoch === true;
    const primary = bindPrimaryFoxSession({ sessionId, hostId, cwd, resetEpoch });
    return Response.json({ primary }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
