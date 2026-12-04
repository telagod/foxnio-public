import { existsSync, readFileSync, realpathSync, writeFileSync } from "fs";
import { basename, dirname } from "path";
import * as path from "path";
import type { SkillActivationMode, SkillTriggerConfig } from "@/lib/api-types";
import {
  existingPathWithinRootsChecker,
  getAllowedFileRoots,
  isExistingFilePathAllowed,
} from "@/lib/file-access";
import {
  getSkillScanRootDirs,
  getSkillToggleRoots,
  loadSkillsWithInstallInfo,
  loadUserSkillsWithInstallInfo,
  parseSkillFrontmatter,
  readDisableModelInvocation,
  setDisableModelInvocation,
} from "@/lib/skills-service";
import {
  ensureSkillRecallExtension,
  hasActiveTrigger,
  readSkillTriggerState,
  setSkillTriggerEnabled,
  syncSkillTtsrRule,
  writeSkillTrigger,
} from "@/lib/skill-triggers";

function inferEditableSkillScope(filePath: string): "project" | "user" {
  const userRoots = new Set(getSkillScanRootDirs());
  const isUserOwned = existingPathWithinRootsChecker(userRoots)(filePath);
  return isUserOwned ? "user" : "project";
}

// GET /api/skills?cwd=<path>
// Lists what omp resolves (`omp skill list --json`), falling back to a scan
// of omp's skill roots on binaries that predate the command. Each skill
// carries `togglable`, the same check PATCH applies. Without a cwd: the user
// level only.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const cwd = searchParams.get("cwd");
  if (!cwd) {
    try {
      return Response.json(await loadUserSkillsWithInstallInfo());
    } catch (e) {
      return Response.json({ error: String(e) }, { status: 500 });
    }
  }

  try {
    const allowedRoots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
      return Response.json({ error: "Access denied", code: "access_denied" }, { status: 403 });
    }
    return Response.json(await loadSkillsWithInstallInfo(cwd));
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}

// PATCH /api/skills — update disable-model-invocation, activationMode, and/or conditional triggers on a SKILL.md
export async function PATCH(req: Request) {
  try {
    const body = (await req.json()) as {
      filePath?: string;
      disableModelInvocation?: boolean;
      activationMode?: SkillActivationMode;
      trigger?: SkillTriggerConfig | null;
      cwd?: string;
    };
    const { filePath, disableModelInvocation, activationMode, trigger, cwd } = body;
    if (!filePath) {
      return Response.json({ error: "filePath required", code: "file_path_required" }, { status: 400 });
    }
    if (basename(filePath) !== "SKILL.md") {
      return Response.json({ error: "not a SKILL.md file", code: "not_a_skill_file" }, { status: 400 });
    }
    if (!existsSync(filePath)) {
      return Response.json({ error: "file not found", code: "file_not_found" }, { status: 404 });
    }

    const allowedRoots = await getSkillToggleRoots(cwd);
    // Resolve symlinks once up front and authorize the resolved path: the
    // read/write below then operate on the same resolved path.
    const resolvedFilePath = realpathSync(filePath);
    if (!isExistingFilePathAllowed(resolvedFilePath, allowedRoots)) {
      return Response.json({ error: "Access denied", code: "access_denied" }, { status: 403 });
    }

    const baseDir = dirname(resolvedFilePath);
    const existingState = readSkillTriggerState(baseDir);
    let nextDisable = Boolean(disableModelInvocation);
    let nextMode: SkillActivationMode = activationMode ?? (nextDisable ? "manual" : "always");

    if (activationMode) {
      if (activationMode === "conditional") {
        const candidateTrigger = trigger !== undefined ? trigger : existingState.trigger;
        if (!hasActiveTrigger(candidateTrigger)) {
          return Response.json(
            { error: "At least one trigger condition is required", code: "trigger_required" },
            { status: 400 },
          );
        }
        try {
          writeSkillTrigger(baseDir, candidateTrigger, { enabled: true });
        } catch (err) {
          return Response.json(
            {
              error: err instanceof Error ? err.message : String(err),
              code: "invalid_trigger_regex",
            },
            { status: 400 },
          );
        }
        nextDisable = true;
        nextMode = "conditional";
      } else {
        // always or manual: keep stored trigger config disabled unless explicitly cleared via null.
        if (trigger === null) {
          writeSkillTrigger(baseDir, null);
        } else if (trigger !== undefined) {
          try {
            writeSkillTrigger(baseDir, trigger, { enabled: false });
          } catch (err) {
            return Response.json(
              {
                error: err instanceof Error ? err.message : String(err),
                code: "invalid_trigger_regex",
              },
              { status: 400 },
            );
          }
        } else if (existingState.trigger) {
          setSkillTriggerEnabled(baseDir, false);
        }
        nextDisable = activationMode === "manual";
        nextMode = activationMode;
      }
    } else {
      // Legacy boolean toggle path (e.g. ToggleSwitch + SettingsWave4.test.mjs).
      if (trigger !== undefined) {
        if (trigger === null) {
          writeSkillTrigger(baseDir, null);
        } else {
          try {
            writeSkillTrigger(baseDir, trigger, { enabled: nextDisable });
          } catch (err) {
            return Response.json(
              {
                error: err instanceof Error ? err.message : String(err),
                code: "invalid_trigger_regex",
              },
              { status: 400 },
            );
          }
        }
      } else if (!nextDisable && existingState.trigger) {
        setSkillTriggerEnabled(baseDir, false);
      }
      const updatedTriggerState = readSkillTriggerState(baseDir);
      nextMode = !nextDisable
        ? "always"
        : updatedTriggerState.enabled && hasActiveTrigger(updatedTriggerState.trigger)
          ? "conditional"
          : "manual";
    }

    const content = readFileSync(resolvedFilePath, "utf8");
    const updated = setDisableModelInvocation(content, nextDisable);
    if (updated !== content) writeFileSync(resolvedFilePath, updated, "utf8");

    const { frontmatter } = parseSkillFrontmatter(updated);
    const resultingDisabled = readDisableModelInvocation(frontmatter);
    const finalState = readSkillTriggerState(baseDir);
    const resolvedMode: SkillActivationMode = !resultingDisabled
      ? "always"
      : finalState.enabled && hasActiveTrigger(finalState.trigger)
        ? "conditional"
        : "manual";

    const name =
      typeof frontmatter.name === "string" && frontmatter.name.trim()
        ? frontmatter.name.trim()
        : path.basename(dirname(filePath));
    const description = typeof frontmatter.description === "string" ? frontmatter.description : "";
    const scope = inferEditableSkillScope(resolvedFilePath);

    const syncedRulePath = syncSkillTtsrRule(
      {
        name,
        description,
        filePath: path.resolve(filePath),
        baseDir,
        sourceInfo: { scope },
      },
      finalState.trigger,
      resolvedMode,
      cwd,
    );
    if (resolvedMode === "conditional" && nextMode === "conditional") {
      ensureSkillRecallExtension();
    }

    return Response.json({
      success: true,
      disableModelInvocation: resultingDisabled,
      activationMode: resolvedMode,
      ...(finalState.trigger
        ? { trigger: finalState.trigger, triggerEnabled: finalState.enabled }
        : {}),
      ...(syncedRulePath ? { syncedRulePath } : {}),
    });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
