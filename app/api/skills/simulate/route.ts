import type { SkillSimulateResult } from "@/lib/api-types";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { loadSkillsWithInstallInfo, loadUserSkillsWithInstallInfo } from "@/lib/skills-service";
import { evaluateSkillRecall, hasActiveTrigger } from "@/lib/skill-triggers";

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      cwd?: string | null;
      prompt?: string;
      filePaths?: unknown;
    };
    const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : undefined;
    if (cwd) {
      const allowedRoots = await getAllowedFileRoots();
      if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
        return Response.json({ error: "Access denied", code: "access_denied" }, { status: 403 });
      }
    }

    const { skills } = cwd
      ? await loadSkillsWithInstallInfo(cwd)
      : await loadUserSkillsWithInstallInfo();

    const filePaths = Array.isArray(body.filePaths)
      ? body.filePaths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : undefined;

    const recalled = evaluateSkillRecall({
      skills,
      prompt: typeof body.prompt === "string" ? body.prompt : "",
      cwd,
      filePaths,
    });

    let always = 0;
    let conditional = 0;
    let manual = 0;
    for (const s of skills) {
      const mode =
        s.activationMode ??
        (!s.disableModelInvocation
          ? "always"
          : s.triggerEnabled !== false && hasActiveTrigger(s.trigger)
            ? "conditional"
            : "manual");
      if (mode === "always") always += 1;
      else if (mode === "conditional") conditional += 1;
      else manual += 1;
    }

    const payload: SkillSimulateResult = {
      recalled,
      summary: {
        total: skills.length,
        always,
        conditional,
        manual,
      },
    };
    return Response.json(payload);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
