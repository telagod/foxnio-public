import { apiErrorResponse, opErrorResponse, resolveWorkspaceHost } from "@/lib/api-utils";
import { allowFileRoot } from "@/lib/file-access";
import { LOCAL_HOST_ID } from "@/lib/hosts/registry";
import type { OpResult } from "@/lib/hosts/session-ops";
import type { ManagedProject } from "@/lib/types";

const DEFAULT_WORKSPACE_DIR_NAME = "foxnio-workspace";

function joinHostChild(parent: string, name: string): string {
  const isWin = /^[A-Za-z]:[\\/]/.test(parent) || parent.includes("\\");
  const sep = isWin ? "\\" : "/";
  const trimmed = parent.replace(/[\\/]+$/, "");
  return `${trimmed || sep}${sep}${name}`;
}

function registeredResponse(hostId: string, project: ManagedProject) {
  if (hostId === LOCAL_HOST_ID) allowFileRoot(project.path);
  return Response.json({ cwd: project.path, project: { ...project, hostId } });
}

export async function POST(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const resolved = await resolveWorkspaceHost(params.get("hostId") ?? undefined, null);
    if ("response" in resolved) return resolved.response;

    if (params.get("register") !== "1") {
      const result = await resolved.host.workspaceOps.defaultCwd();
      return result.ok ? Response.json(result.value) : opErrorResponse(result);
    }

    const home = await resolved.host.workspaceOps.home().catch(() => null);
    if (home?.ok && home.value.home) {
      const targetPath = joinHostChild(home.value.home, DEFAULT_WORKSPACE_DIR_NAME);
      const created = await resolved.host.workspaceOps.createDirectory(home.value.home, DEFAULT_WORKSPACE_DIR_NAME).catch(() => null);
      if (created && (created.ok || created.status === 409)) {
        const added = await resolved.host.sessionOps.addProject(targetPath).catch(() => null as OpResult<ManagedProject> | null);
        if (added?.ok) return registeredResponse(resolved.host.id, added.value);
      }
    }

    const fallback = await resolved.host.workspaceOps.defaultCwd();
    if (!fallback.ok) return opErrorResponse(fallback);
    const addedFallback = await resolved.host.sessionOps.addProject(fallback.value.cwd).catch(() => null as OpResult<ManagedProject> | null);
    if (addedFallback?.ok) return registeredResponse(resolved.host.id, addedFallback.value);
    return Response.json(fallback.value);
  } catch (error) { return apiErrorResponse(error); }
}
