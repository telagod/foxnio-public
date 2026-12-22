import { readEmployeeMemory, writeEmployeeMemory } from "@/lib/fox/employees";
import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import {
  fireFoxEmployee,
  getFoxEmployee,
  listFoxProjectWorkers,
  updateFoxEmployee,
} from "@/lib/fox/store";
import type { FoxEmployeeCategory } from "@/lib/fox/types";
import { syncFoxWorkspaceContext } from "@/lib/fox/workspace";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const decoded = decodeURIComponent(id);
    const employee = getFoxEmployee(decoded);
    if (!employee) {
      return Response.json(
        { error: `Employee not found: ${decoded}`, code: "employee_not_found" },
        { status: 404, headers: FOX_NO_STORE_HEADERS },
      );
    }
    const activeWorkers = listFoxProjectWorkers().filter(
      (w) => w.employeeId === employee.id || w.employeeSlug === employee.persona.slug,
    );
    const memory = readEmployeeMemory(employee.persona.slug);
    return Response.json(
      { employee, memory, activeWorkers },
      { headers: FOX_NO_STORE_HEADERS },
    );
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
    const decoded = decodeURIComponent(id);
    const body = await readFoxJsonBody(request);
    const validCategories = new Set(["engineering", "review", "testing", "ops", "research", "custom"]);

    const updated = updateFoxEmployee(decoded, {
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(typeof body.role === "string" ? { role: body.role } : {}),
      ...(typeof body.category === "string" && validCategories.has(body.category)
        ? { category: body.category as FoxEmployeeCategory }
        : {}),
      ...(typeof body.instructions === "string" ? { instructions: body.instructions } : {}),
      ...(typeof body.defaultReadOnly === "boolean" ? { defaultReadOnly: body.defaultReadOnly } : {}),
      ...(body.defaultModel === null || typeof body.defaultModel === "string"
        ? { defaultModel: body.defaultModel }
        : {}),
      ...(body.ompAgentName === null || typeof body.ompAgentName === "string"
        ? { ompAgentName: body.ompAgentName }
        : {}),
      ...(Array.isArray(body.boundSkills)
        ? { boundSkills: body.boundSkills.filter((s): s is string => typeof s === "string") }
        : {}),
      ...(Array.isArray(body.allowedProjects)
        ? { allowedProjects: body.allowedProjects.filter((s): s is string => typeof s === "string") }
        : {}),
      ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
      ...(typeof body.accentToken === "string" ? { accentToken: body.accentToken } : {}),
      ...(typeof body.avatarVariant === "string" ? { avatarVariant: body.avatarVariant } : {}),
    });

    const memory =
      typeof body.memoryContent === "string"
        ? writeEmployeeMemory(updated.employee.persona.slug, body.memoryContent)
        : readEmployeeMemory(updated.employee.persona.slug);

    void syncFoxWorkspaceContext().catch(() => {});
    return Response.json(
      { ...updated, memory },
      { headers: FOX_NO_STORE_HEADERS },
    );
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
    const decoded = decodeURIComponent(id);
    const outcome = fireFoxEmployee(decoded);
    void syncFoxWorkspaceContext().catch(() => {});
    return Response.json(outcome, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
