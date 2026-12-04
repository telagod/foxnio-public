import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { LOCAL_HOST_ID } from "@/lib/hosts/registry";
import { hostSessions } from "@/lib/hosts/session-index";
import { loadRegisteredProjectPaths } from "@/lib/omp/memory-distill";
import { auditSkillLibrary } from "@/lib/omp/skill-curation";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const cwd = searchParams.get("cwd")?.trim() || "";
    let projectPaths: string[] = [];

    if (cwd) {
      const allowedRoots = await getAllowedFileRoots();
      if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
        return Response.json({ error: "Access denied", code: "access_denied" }, { status: 403 });
      }
      projectPaths = [cwd];
    } else {
      const sessions = await hostSessions(LOCAL_HOST_ID).catch(() => []);
      const discovered = new Set<string>(loadRegisteredProjectPaths());
      for (const s of sessions) {
        if (s.projectRoot) discovered.add(s.projectRoot);
        else if (s.cwd) discovered.add(s.cwd);
      }
      projectPaths = [...discovered];
    }

    const report = await auditSkillLibrary({
      projectPaths,
      includeFullContent: false,
    });
    return Response.json(report);
  } catch (error) {
    const status =
      typeof error === "object" &&
      error !== null &&
      typeof (error as { statusCode?: unknown }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : 500;
    const message = error instanceof Error ? error.message : String(error);
    return Response.json({ error: message }, { status });
  }
}
