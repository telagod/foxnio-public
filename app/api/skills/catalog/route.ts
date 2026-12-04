import type {
  SkillActivationMode,
  SkillInstallScope,
  SkillTriggerConfig,
} from "@/lib/api-types";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import {
  discoverImportableExternalSkills,
  importExternalSkill,
  installCuratedPreset,
  listCuratedPresets,
} from "@/lib/skill-catalog";
import {
  loadSkillsWithInstallInfo,
  loadUserSkillsWithInstallInfo,
  SkillManageError,
} from "@/lib/skills-service";

function errorResponse(err: unknown) {
  if (err instanceof SkillManageError) {
    return Response.json({ error: err.message, code: err.code }, { status: err.statusCode });
  }
  return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const cwd = searchParams.get("cwd")?.trim() || undefined;
    if (cwd) {
      const allowedRoots = await getAllowedFileRoots();
      if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
        return Response.json({ error: "Access denied", code: "access_denied" }, { status: 403 });
      }
    }

    const { skills } = cwd
      ? await loadSkillsWithInstallInfo(cwd)
      : await loadUserSkillsWithInstallInfo();

    return Response.json({
      presets: listCuratedPresets(skills, cwd),
      localImports: discoverImportableExternalSkills(cwd, skills),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      action?: string;
      presetId?: string;
      sourcePath?: string;
      scope?: SkillInstallScope;
      targetScope?: SkillInstallScope;
      cwd?: string;
      activationMode?: SkillActivationMode;
      trigger?: SkillTriggerConfig;
      overwrite?: boolean;
    };

    if (body.action === "install_preset") {
      if (!body.presetId) {
        return Response.json({ error: "presetId required", code: "preset_id_required" }, { status: 400 });
      }
      const res = await installCuratedPreset({
        presetId: body.presetId,
        scope: body.scope,
        cwd: body.cwd,
        activationMode: body.activationMode,
        trigger: body.trigger,
        overwrite: body.overwrite,
      });
      return Response.json(res);
    }

    if (body.action === "import_local") {
      if (!body.sourcePath) {
        return Response.json({ error: "sourcePath required", code: "source_path_required" }, { status: 400 });
      }
      const res = await importExternalSkill({
        sourcePath: body.sourcePath,
        targetScope: body.targetScope ?? body.scope ?? "global",
        cwd: body.cwd,
        activationMode: body.activationMode,
        trigger: body.trigger,
        overwrite: body.overwrite,
      });
      return Response.json(res);
    }

    return Response.json({ error: "Unsupported action", code: "unsupported_action" }, { status: 400 });
  } catch (err) {
    return errorResponse(err);
  }
}
