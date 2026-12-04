import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { SkillActivationMode, SkillTriggerConfig } from "@/lib/api-types";
import {
  existingPathWithinRootsChecker,
  getAllowedFileRoots,
  isExistingFilePathAllowed,
} from "@/lib/file-access";
import {
  createSkillOnDisk,
  getSkillScanRootDirs,
  getSkillToggleRoots,
  loadSkillsWithInstallInfo,
  loadUserSkillsWithInstallInfo,
  moveSkillScope,
  parseSkillFrontmatter,
  readDisableModelInvocation,
  SkillManageError,
} from "@/lib/skills-service";
import {
  hasActiveTrigger,
  readSkillTriggerState,
  syncAllConditionalArtifacts,
  syncSkillTtsrRule,
} from "@/lib/skill-triggers";

function errorResponse(err: unknown) {
  if (err instanceof SkillManageError) {
    return Response.json({ error: err.message, code: err.code }, { status: err.statusCode });
  }
  return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
}

async function authorizeEditableSkillFile(filePath: string, cwd?: string): Promise<string> {
  if (!filePath || path.basename(filePath) !== "SKILL.md") {
    throw new SkillManageError("not a SKILL.md file", 400, "not_a_skill_file");
  }
  if (!existsSync(filePath)) {
    throw new SkillManageError("file not found", 404, "file_not_found");
  }
  const allowedRoots = await getSkillToggleRoots(cwd);
  const resolved = realpathSync(filePath);
  if (!isExistingFilePathAllowed(resolved, allowedRoots)) {
    throw new SkillManageError("Access denied", 403, "access_denied");
  }
  return resolved;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      action?: string;
      filePath?: string;
      targetScope?: "project" | "global";
      scope?: "project" | "global";
      cwd?: string;
      overwrite?: boolean;
      slug?: string;
      name?: string;
      description?: string;
      body?: string;
      content?: string;
      activationMode?: SkillActivationMode;
      trigger?: SkillTriggerConfig;
    };

    switch (body.action) {
      case "move": {
        if (!body.filePath || (body.targetScope !== "project" && body.targetScope !== "global")) {
          return Response.json({ error: "filePath and targetScope required", code: "invalid_request" }, { status: 400 });
        }
        const result = await moveSkillScope({
          filePath: body.filePath,
          targetScope: body.targetScope,
          cwd: body.cwd,
          overwrite: body.overwrite,
        });
        return Response.json(result);
      }

      case "create": {
        if (
          !body.slug ||
          !body.description ||
          typeof body.body !== "string" ||
          (body.scope !== "project" && body.scope !== "global")
        ) {
          return Response.json(
            { error: "slug, description, body, and scope are required", code: "invalid_request" },
            { status: 400 },
          );
        }
        const result = await createSkillOnDisk({
          slug: body.slug,
          name: body.name,
          description: body.description,
          body: body.body,
          scope: body.scope,
          cwd: body.cwd,
          activationMode: body.activationMode,
          trigger: body.trigger,
          overwrite: body.overwrite,
        });
        return Response.json(result);
      }

      case "read_content": {
        const resolved = await authorizeEditableSkillFile(body.filePath ?? "", body.cwd);
        const content = readFileSync(resolved, "utf8");
        return Response.json({ content });
      }

      case "save_content": {
        if (typeof body.content !== "string") {
          return Response.json({ error: "content required", code: "content_required" }, { status: 400 });
        }
        const resolved = await authorizeEditableSkillFile(body.filePath ?? "", body.cwd);
        writeFileSync(resolved, body.content, "utf8");
        const baseDir = path.dirname(resolved);
        const { frontmatter } = parseSkillFrontmatter(body.content);
        const disabled = readDisableModelInvocation(frontmatter);
        const triggerState = readSkillTriggerState(baseDir);
        const mode: SkillActivationMode = !disabled
          ? "always"
          : triggerState.enabled && hasActiveTrigger(triggerState.trigger)
            ? "conditional"
            : "manual";
        const name =
          typeof frontmatter.name === "string" && frontmatter.name.trim()
            ? frontmatter.name.trim()
            : path.basename(baseDir);
        const description = typeof frontmatter.description === "string" ? frontmatter.description : "";
        const isUserOwned = existingPathWithinRootsChecker(new Set(getSkillScanRootDirs()))(resolved);
        const syncedRulePath = syncSkillTtsrRule(
          {
            name,
            description,
            filePath: resolved,
            baseDir,
            sourceInfo: { scope: isUserOwned ? "user" : "project" },
          },
          triggerState.trigger,
          mode,
          body.cwd,
        );
        return Response.json({ success: true, activationMode: mode, ...(syncedRulePath ? { syncedRulePath } : {}) });
      }

      case "sync": {
        if (body.cwd) {
          const allowedRoots = await getAllowedFileRoots();
          if (!isExistingFilePathAllowed(body.cwd, allowedRoots)) {
            return Response.json({ error: "Access denied", code: "access_denied" }, { status: 403 });
          }
        }
        const { skills } = body.cwd
          ? await loadSkillsWithInstallInfo(body.cwd)
          : await loadUserSkillsWithInstallInfo();
        const synced = syncAllConditionalArtifacts(skills, body.cwd);
        return Response.json({ success: true, ...synced });
      }

      default:
        return Response.json({ error: "Unsupported action", code: "unsupported_action" }, { status: 400 });
    }
  } catch (err) {
    return errorResponse(err);
  }
}
