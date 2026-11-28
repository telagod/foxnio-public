import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { createFoxRule, deleteFoxRule, listFoxRules, updateFoxRule } from "@/lib/fox/store";
import { isFoxActionKind, type FoxRuleScope } from "@/lib/fox/types";
import { isRecord } from "@/lib/type-guards";

function parseRuleScope(raw: unknown): FoxRuleScope | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === "global") return { kind: "global" };
  if (raw.kind === "mission" && typeof raw.missionId === "string" && raw.missionId.trim()) {
    return { kind: "mission", missionId: raw.missionId.trim() };
  }
  if (
    raw.kind === "workspace"
    && typeof raw.canonicalRoot === "string"
    && raw.canonicalRoot.trim()
  ) {
    return {
      kind: "workspace",
      canonicalRoot: raw.canonicalRoot.trim(),
      hostId: typeof raw.hostId === "string" && raw.hostId.trim() ? raw.hostId.trim() : "local",
    };
  }
  return null;
}

export async function GET() {
  try {
    return Response.json({ rules: listFoxRules() }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    const effect = body.effect === "read_only_lock" ? "read_only_lock" : "allow";
    const scope = parseRuleScope(body.scope);
    if (!scope) {
      return Response.json(
        { error: "Invalid rule scope.", code: "invalid_rule_scope" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }
    const actions = Array.isArray(body.actions) ? body.actions.filter(isFoxActionKind) : [];
    const rule = createFoxRule({
      label: typeof body.label === "string" ? body.label : "",
      effect,
      actions,
      scope,
      enabled: body.enabled !== false,
      source: body.source === "manual" || body.source === "approval_card" ? body.source : "settings",
    });
    return Response.json({ rule }, { status: 201, headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) {
      return Response.json(
        { error: "Rule id is required.", code: "invalid_rule_id" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }
    const actions = Array.isArray(body.actions) ? body.actions.filter(isFoxActionKind) : undefined;
    const rule = updateFoxRule(id, {
      ...(typeof body.label === "string" ? { label: body.label } : {}),
      ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
      ...(actions ? { actions } : {}),
    });
    return Response.json({ rule }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const id = new URL(request.url).searchParams.get("id")?.trim();
    if (!id) {
      return Response.json(
        { error: "Rule id query parameter is required.", code: "invalid_rule_id" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }
    const result = deleteFoxRule(id);
    return Response.json(result, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
