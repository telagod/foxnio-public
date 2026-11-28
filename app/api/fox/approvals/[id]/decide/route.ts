import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { decideFoxApproval } from "@/lib/fox/store";
import type { FoxApprovalDecision } from "@/lib/fox/types";

function isApprovalDecision(value: unknown): value is FoxApprovalDecision {
  return value === "allow_once" || value === "always_allow" || value === "deny";
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = await readFoxJsonBody(request);
    if (!isApprovalDecision(body.decision)) {
      return Response.json(
        { error: "decision must be allow_once, always_allow, or deny.", code: "invalid_decision" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }

    const ruleScope = body.ruleScope === "mission" || body.ruleScope === "workspace" ? body.ruleScope : undefined;
    const result = decideFoxApproval(id, {
      decision: body.decision,
      ruleScope,
      ...(typeof body.ruleLabel === "string" ? { ruleLabel: body.ruleLabel } : {}),
      ...(typeof body.denyReason === "string" ? { denyReason: body.denyReason } : {}),
    });

    return Response.json(result, {
      status: result.conflict ? 409 : 200,
      headers: FOX_NO_STORE_HEADERS,
    });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
