import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { buildMissionWorkbenchSnapshot, completeFoxMission, stopFoxMission, updateFoxMission } from "@/lib/fox/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const workbench = await buildMissionWorkbenchSnapshot(id);
    return Response.json(workbench, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = await readFoxJsonBody(request);
    const action = typeof body.action === "string" ? body.action : "";

    if (action === "pause") {
      const mission = updateFoxMission(id, { status: "paused" });
      return Response.json({ mission }, { headers: FOX_NO_STORE_HEADERS });
    }
    if (action === "resume") {
      const mission = updateFoxMission(id, { status: "active" });
      return Response.json({ mission }, { headers: FOX_NO_STORE_HEADERS });
    }
    if (action === "stop") {
      const result = await stopFoxMission(id);
      return Response.json(result, { headers: FOX_NO_STORE_HEADERS });
    }
    if (action === "complete") {
      const mission = await completeFoxMission(id);
      return Response.json({ mission }, { headers: FOX_NO_STORE_HEADERS });
    }

    return Response.json(
      { error: "action must be pause, resume, stop, or complete.", code: "invalid_workbench_action" },
      { status: 400, headers: FOX_NO_STORE_HEADERS },
    );
  } catch (error) {
    return foxErrorResponse(error);
  }
}
