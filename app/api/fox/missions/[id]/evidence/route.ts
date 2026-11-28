import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { recordFoxEvidence, setFoxEvidenceCheckOff } from "@/lib/fox/store";
import type { FoxCriterionStatus, FoxEvidenceKind } from "@/lib/fox/types";

function isEvidenceKind(value: unknown): value is FoxEvidenceKind {
  return value === "check" || value === "artifact" || value === "worker_report" || value === "human_note";
}

function isCriterionStatus(value: unknown): value is FoxCriterionStatus {
  return value === "passed" || value === "needs_reverify" || value === "blocked" || value === "stale";
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = await readFoxJsonBody(request);
    const kind = isEvidenceKind(body.kind) ? body.kind : "check";
    const status = isCriterionStatus(body.status) ? body.status : "passed";

    const evidence = recordFoxEvidence(id, {
      criterionId: typeof body.criterionId === "string" ? body.criterionId : "",
      criterionLabel: typeof body.criterionLabel === "string" ? body.criterionLabel : "",
      kind,
      summary: typeof body.summary === "string" ? body.summary : "",
      ...(typeof body.command === "string" ? { command: body.command } : {}),
      ...(typeof body.observedOutput === "string" ? { observedOutput: body.observedOutput } : {}),
      ...(typeof body.artifactPath === "string" ? { artifactPath: body.artifactPath } : {}),
      ...(typeof body.workerSessionId === "string" ? { workerSessionId: body.workerSessionId } : {}),
      ...(typeof body.hostId === "string" ? { hostId: body.hostId } : {}),
      cwd: typeof body.cwd === "string" ? body.cwd : "",
      boundGitSha: typeof body.boundGitSha === "string" ? body.boundGitSha : null,
      ...(typeof body.boundDirty === "boolean" ? { boundDirty: body.boundDirty } : {}),
      status,
    });
    return Response.json({ evidence }, { status: 201, headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = await readFoxJsonBody(request);
    const evidenceId = typeof body.evidenceId === "string" ? body.evidenceId.trim() : "";
    if (!evidenceId || typeof body.checkedOff !== "boolean") {
      return Response.json(
        { error: "evidenceId and boolean checkedOff are required.", code: "invalid_checkoff_request" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }
    const evidence = await setFoxEvidenceCheckOff(id, evidenceId, body.checkedOff);
    return Response.json({ evidence }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
