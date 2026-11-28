import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { evaluateAndCreateFoxApproval, listFoxApprovals } from "@/lib/fox/store";
import { isFoxActionKind } from "@/lib/fox/types";
import { isRecord } from "@/lib/type-guards";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("sessionId");
    const missionId = url.searchParams.get("missionId");
    const approvals = listFoxApprovals({ sessionId, missionId });
    return Response.json({ approvals }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    if (!isFoxActionKind(body.action)) {
      return Response.json(
        { error: "Invalid action kind.", code: "invalid_action_kind" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }
    const entityKind = body.entityKind === "mission" ? "mission" : "primary";
    const missionId = typeof body.missionId === "string" && body.missionId.trim() ? body.missionId.trim() : null;
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const requestedPath = typeof body.requestedPath === "string" ? body.requestedPath.trim() : "";
    if (!sessionId || !requestedPath) {
      return Response.json(
        { error: "sessionId and requestedPath are required.", code: "invalid_approval_request" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }

    const riskNotes = Array.isArray(body.riskNotes)
      ? body.riskNotes.filter((item): item is string => typeof item === "string")
      : undefined;

    const result = evaluateAndCreateFoxApproval({
      entityKind,
      missionId,
      sessionId,
      ...(typeof body.workerSessionId === "string" ? { workerSessionId: body.workerSessionId } : {}),
      ...(typeof body.hostId === "string" ? { hostId: body.hostId } : {}),
      ...(typeof body.hostLabel === "string" ? { hostLabel: body.hostLabel } : {}),
      intentSummary: typeof body.intentSummary === "string" ? body.intentSummary : "",
      action: body.action,
      requestedPath,
      riskNotes,
      readOnly: body.readOnly === true,
      mutating: typeof body.mutating === "boolean" ? body.mutating : undefined,
      isNativeAskAnswer: body.isNativeAskAnswer === true,
      containsSensitivePrompt: body.containsSensitivePrompt === true,
      uncertainAfterRestart: body.uncertainAfterRestart === true,
      ...(typeof body.activeMissionWorkers === "number" ? { activeMissionWorkers: body.activeMissionWorkers } : {}),
      ...(isRecord(body.params) ? { params: body.params } : {}),
    });

    return Response.json(result, {
      status: result.approval ? 201 : 200,
      headers: FOX_NO_STORE_HEADERS,
    });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
