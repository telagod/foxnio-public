import { extractLineRangeSuffix, normalizeLocalPath } from "./file-links";
import { getFileName, getRelativeFilePath, joinFilePath } from "./file-paths";
import { isAudioPath, isDocumentPreviewPath, isImagePath } from "./file-types";
import { parseUnifiedPatch } from "./patch";
import type { DiffFileChangeStatus } from "./right-panel-state";
import type { AgentMessage, AssistantMessage, ToolCallContent, ToolResultMessage } from "./types";

export interface TurnChangedFile {
  filePath: string;
  relativePath: string;
  fileName: string;
  action: DiffFileChangeStatus;
  patch: string | null;
  additions: number;
  deletions: number;
  isBinary: boolean;
}

const MUTATING_TOOL_NAMES = new Set([
  "edit",
  "edit_file",
  "write",
  "write_file",
  "create",
  "create_file",
  "patch",
  "apply_patch",
  "delete",
  "delete_file",
  "remove_file",
  "move_file",
  "rename",
  "notebook_edit",
]);

function countPatchDelta(patch: string): { additions: number; deletions: number; isBinary: boolean } {
  let additions = 0;
  let deletions = 0;
  let isBinary = false;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
      isBinary = true;
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }
  return { additions, deletions, isBinary };
}

function resolveToolPath(rawPath: string, cwd?: string): string {
  const cleaned = extractLineRangeSuffix(rawPath.trim()).path;
  const absolute =
    cleaned.startsWith("/") ||
    cleaned.startsWith("~/") ||
    cleaned.startsWith("\\\\") ||
    /^[a-zA-Z]:[\\/]/.test(cleaned);
  if (cleaned.startsWith("~/")) return cleaned;
  if (!absolute && cwd) return normalizeLocalPath(joinFilePath(cwd, cleaned));
  return normalizeLocalPath(cleaned);
}

function readResultPatch(result: ToolResultMessage | undefined): string | null {
  const details = (result as (ToolResultMessage & { details?: unknown }) | undefined)?.details;
  if (!details || typeof details !== "object" || Array.isArray(details)) return null;
  const record = details as Record<string, unknown>;
  if (typeof record.patch === "string" && record.patch.trim()) return record.patch;
  if (typeof record.diff === "string" && record.diff.trim()) return record.diff;
  return null;
}

function inferAction(toolName: string, patch: string | null): DiffFileChangeStatus {
  const lower = toolName.toLowerCase();
  if (lower.includes("delete") || lower.includes("remove")) return "deleted";
  if (lower === "rename" || lower === "move_file") return "renamed";
  if (patch) {
    if (/^---\s+\/dev\/null/m.test(patch) || /^new file mode /m.test(patch)) return "added";
    if (/^\+\+\+\s+\/dev\/null/m.test(patch) || /^deleted file mode /m.test(patch)) return "deleted";
    return "modified";
  }
  if (lower.includes("create")) return "added";
  return "modified";
}

function countTextLines(text: string): number {
  if (!text) return 0;
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines.length;
}

function synthesizeAddedPatch(relativePath: string, content: string): string {
  const clean = content.replace(/\r\n/g, "\n");
  const lines = clean.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const body = lines.map((line) => `+${line}`).join("\n");
  return `--- /dev/null\n+++ b/${relativePath}\n@@ -0,0 +1,${lines.length} @@\n${body}`;
}

export function extractTurnChangedFiles(
  messages: AgentMessage[],
  startIdx: number,
  endIdx: number,
  toolResultsMap: Map<string, ToolResultMessage> | undefined,
  cwd?: string,
): TurnChangedFile[] {
  const ordered = new Map<string, TurnChangedFile>();

  for (let i = Math.max(0, startIdx); i < Math.min(messages.length, endIdx); i += 1) {
    const msg = messages[i];
    if (!msg || msg.role !== "assistant") continue;
    const assistant = msg as AssistantMessage;
    if (!Array.isArray(assistant.content)) continue;

    for (const block of assistant.content) {
      if (!block || typeof block !== "object" || block.type !== "toolCall") continue;
      const toolCall = block as ToolCallContent;
      const result = toolResultsMap?.get(toolCall.toolCallId);
      if (result?.partial === true || result?.isError === true) continue;

      const toolName = (toolCall.toolName ?? "").toLowerCase();
      const input =
        toolCall.input && typeof toolCall.input === "object" && !Array.isArray(toolCall.input)
          ? (toolCall.input as Record<string, unknown>)
          : {};
      const patch = readResultPatch(result);
      const isMutating = MUTATING_TOOL_NAMES.has(toolName) || patch !== null;
      if (!isMutating) continue;

      const rawPath =
        typeof input.path === "string"
          ? input.path
          : typeof input.file_path === "string"
            ? input.file_path
            : typeof input.targetPath === "string"
              ? input.targetPath
              : null;
      if (!rawPath || !rawPath.trim()) continue;
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rawPath.trim())) continue;

      const filePath = resolveToolPath(rawPath, cwd);
      const relativePath = getRelativeFilePath(filePath, cwd);
      const fileName = getFileName(filePath);
      const knownBinary = isImagePath(filePath) || isAudioPath(filePath) || isDocumentPreviewPath(filePath);

      let resolvedPatch = patch;
      let additions = 0;
      let deletions = 0;
      let isBinary = knownBinary;

      if (resolvedPatch) {
        const counts = countPatchDelta(resolvedPatch);
        additions = counts.additions;
        deletions = counts.deletions;
        isBinary = isBinary || counts.isBinary;
      } else if (
        !isBinary &&
        (toolName === "write" || toolName === "write_file" || toolName === "create" || toolName === "create_file") &&
        typeof input.content === "string"
      ) {
        additions = countTextLines(input.content);
        resolvedPatch = synthesizeAddedPatch(relativePath, input.content);
      }

      const action: DiffFileChangeStatus = isBinary ? "binary" : inferAction(toolName, resolvedPatch);
      const existing = ordered.get(filePath);
      if (existing) {
        ordered.set(filePath, {
          ...existing,
          action: existing.action === "added" && action === "modified" ? "added" : action,
          patch: resolvedPatch ?? existing.patch,
          additions: existing.additions + additions,
          deletions: existing.deletions + deletions,
          isBinary: existing.isBinary || isBinary,
        });
      } else {
        ordered.set(filePath, {
          filePath,
          relativePath,
          fileName,
          action,
          patch: resolvedPatch,
          additions,
          deletions,
          isBinary,
        });
      }
    }
  }

  return Array.from(ordered.values());
}

/**
 * True when a patch only contains additions OR only contains deletions (or status is added/deleted),
 * so split view would waste half the viewport on an empty column.
 */
export function isPureAddOrDeletePatch(patch: string | null | undefined, status?: string): boolean {
  if (status === "added" || status === "deleted") return true;
  if (!patch) return false;
  const files = parseUnifiedPatch(patch);
  if (!files || files.length === 0) return false;

  let hasAdded = false;
  let hasRemoved = false;
  for (const file of files) {
    for (const row of file.rows) {
      if (row.type !== "line") continue;
      if (row.left.type === "removed") hasRemoved = true;
      if (row.right.type === "added") hasAdded = true;
      if (hasAdded && hasRemoved) return false;
    }
  }
  return hasAdded !== hasRemoved;
}
