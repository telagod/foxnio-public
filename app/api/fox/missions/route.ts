import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { buildFoxStateSnapshot, createFoxMission } from "@/lib/fox/store";

export async function GET() {
  try {
    const snapshot = await buildFoxStateSnapshot();
    return Response.json({ missions: snapshot.missions }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    const title = typeof body.title === "string" ? body.title : "";
    const objective = typeof body.objective === "string" ? body.objective : title;
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
    const hostId = typeof body.hostId === "string" ? body.hostId : undefined;
    const cwd = typeof body.cwd === "string" ? body.cwd : "";
    const workspaceRoots = Array.isArray(body.workspaceRoots)
      ? body.workspaceRoots.filter((item): item is string => typeof item === "string")
      : undefined;

    const mission = createFoxMission({
      title,
      objective,
      sessionId,
      hostId,
      cwd,
      workspaceRoots,
    });
    return Response.json({ mission }, { status: 201, headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
