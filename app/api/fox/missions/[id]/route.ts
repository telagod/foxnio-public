import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { deleteFoxMission, updateFoxMission } from "@/lib/fox/store";
import type { FoxMissionStatus } from "@/lib/fox/types";

function isMissionStatus(value: unknown): value is FoxMissionStatus {
  return value === "active" || value === "paused" || value === "completed" || value === "archived";
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = await readFoxJsonBody(request);
    if (body.status !== undefined && !isMissionStatus(body.status)) {
      return Response.json(
        { error: "Invalid mission status.", code: "invalid_mission_status" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }

    const mission = updateFoxMission(id, {
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(typeof body.title === "string" ? { title: body.title } : {}),
      ...(typeof body.objective === "string" ? { objective: body.objective } : {}),
      ...(typeof body.sessionId === "string" ? { sessionId: body.sessionId } : {}),
      ...(typeof body.cwd === "string" ? { cwd: body.cwd } : {}),
      ...(Array.isArray(body.workspaceRoots)
        ? { workspaceRoots: body.workspaceRoots.filter((item): item is string => typeof item === "string") }
        : {}),
      ...(typeof body.incrementDispatches === "number" ? { incrementDispatches: body.incrementDispatches } : {}),
      ...(body.bumpEpoch === true ? { bumpEpoch: true } : {}),
    });
    return Response.json({ mission }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const result = deleteFoxMission(id);
    return Response.json(result, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
