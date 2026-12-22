import { listFoxEmployeeTemplates } from "@/lib/fox/employees";
import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { buildFoxStateSnapshot, hireFoxEmployee } from "@/lib/fox/store";
import type { FoxEmployeeCategory } from "@/lib/fox/types";
import { syncFoxWorkspaceContext } from "@/lib/fox/workspace";

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asOptionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

export async function GET() {
  try {
    const snapshot = await buildFoxStateSnapshot();
    return Response.json(
      {
        multiPersonaEnabled: Boolean(snapshot.multiPersonaEnabled),
        employees: snapshot.employees ?? [],
        templates: listFoxEmployeeTemplates(),
      },
      { headers: FOX_NO_STORE_HEADERS },
    );
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    const validCategories = new Set(["engineering", "review", "testing", "ops", "research", "custom"]);
    const category =
      typeof body.category === "string" && validCategories.has(body.category)
        ? (body.category as FoxEmployeeCategory)
        : undefined;

    const result = hireFoxEmployee({
      templateId: asOptionalString(body.templateId),
      name: asOptionalString(body.name),
      slug: asOptionalString(body.slug),
      role: asOptionalString(body.role),
      category,
      instructions: asOptionalString(body.instructions),
      ...(typeof body.defaultReadOnly === "boolean" ? { defaultReadOnly: body.defaultReadOnly } : {}),
      defaultModel: asOptionalString(body.defaultModel),
      ompAgentName: asOptionalString(body.ompAgentName),
      boundSkills: asOptionalStringArray(body.boundSkills),
      allowedProjects: asOptionalStringArray(body.allowedProjects),
      accentToken: asOptionalString(body.accentToken),
      avatarVariant: asOptionalString(body.avatarVariant),
    });

    void syncFoxWorkspaceContext().catch(() => {});
    return Response.json(result, { status: 201, headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
