import { apiErrorResponse } from "@/lib/api-utils";
import { invalidateLocalSessionLists } from "@/lib/hosts/session-index";
import { discoverOmpAgentDirs, mergeOmpAgentDir } from "@/lib/omp/agent-discovery";
import { invalidateSessionFileListCache } from "@/lib/omp/session-files";
import { invalidateSessionListCache } from "@/lib/session-reader";

export function GET() {
  try {
    return Response.json(discoverOmpAgentDirs());
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    let body: { action?: unknown; sourceDir?: unknown; includeConfig?: unknown };
    try {
      body = (await request.json()) as { action?: unknown; sourceDir?: unknown; includeConfig?: unknown };
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return Response.json({ error: "Request body must be an object" }, { status: 400 });
    }
    if (body.action !== "merge") {
      return Response.json({ error: "Unsupported action" }, { status: 400 });
    }
    if (typeof body.sourceDir !== "string" || !body.sourceDir.trim()) {
      return Response.json({ error: "sourceDir is required" }, { status: 400 });
    }

    const result = mergeOmpAgentDir(body.sourceDir, {
      includeConfig: body.includeConfig === true,
    });
    invalidateSessionListCache();
    invalidateSessionFileListCache();
    invalidateLocalSessionLists();

    return Response.json({
      ok: true,
      result,
      snapshot: discoverOmpAgentDirs(),
    });
  } catch (error) {
    if (error instanceof Error && (error as Error & { status?: unknown }).status === 400) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    return apiErrorResponse(error);
  }
}
