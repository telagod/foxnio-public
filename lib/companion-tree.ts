import { getFileDirectory, normalizeFilePathSlashes } from "./file-paths";

export const COMPANION_TREE_SPLIT_MIN = 560;
export const COMPANION_TREE_OVERLAY_MIN = 400;
export const COMPANION_TREE_MIN_WIDTH = 180;
export const COMPANION_TREE_DEFAULT_WIDTH = 220;
export const COMPANION_TREE_CONTENT_MIN_WIDTH = 320;

export type CompanionTreeTier = "split" | "overlay" | "full";

export function resolveCompanionTreeTier(panelWidth: number, isMobile: boolean): CompanionTreeTier {
  if (isMobile || !Number.isFinite(panelWidth) || panelWidth < COMPANION_TREE_OVERLAY_MIN) {
    return "full";
  }
  if (panelWidth < COMPANION_TREE_SPLIT_MIN) {
    return "overlay";
  }
  return "split";
}

export function clampCompanionTreeWidth(preferredWidth: number, panelWidth: number): number {
  const safePanel = Number.isFinite(panelWidth) && panelWidth > 0 ? panelWidth : COMPANION_TREE_SPLIT_MIN;
  const maxAllowed = Math.max(COMPANION_TREE_MIN_WIDTH, Math.round(safePanel - COMPANION_TREE_CONTENT_MIN_WIDTH));
  const raw = Number.isFinite(preferredWidth) ? Math.round(preferredWidth) : COMPANION_TREE_DEFAULT_WIDTH;
  return Math.min(maxAllowed, Math.max(COMPANION_TREE_MIN_WIDTH, raw));
}

export function isHiddenEntryName(name: string): boolean {
  return name.startsWith(".") && name !== "." && name !== "..";
}

/**
 * Returns ancestor directories from `rootCwd` down to the parent directory of `filePath`
 * (exclusive of `rootCwd` itself, which is always the tree root).
 */
export function ancestorDirectories(filePath: string, rootCwd: string): string[] {
  const normalizedRoot = normalizeFilePathSlashes(rootCwd).replace(/\/+$/, "");
  const fileDir = getFileDirectory(filePath).replace(/\/+$/, "");
  if (!normalizedRoot || !fileDir) return [];

  const caseInsensitive = /^[a-zA-Z]:\//.test(normalizedRoot) || normalizedRoot.startsWith("//");
  const rootKey = caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot;
  const dirKey = caseInsensitive ? fileDir.toLowerCase() : fileDir;

  if (dirKey === rootKey) return [];
  if (!dirKey.startsWith(`${rootKey}/`)) return [];

  const rel = fileDir.slice(normalizedRoot.length + 1);
  if (!rel) return [];

  const result: string[] = [];
  let cursor = normalizedRoot;
  for (const segment of rel.split("/").filter(Boolean)) {
    cursor = `${cursor}/${segment}`;
    result.push(cursor);
  }
  return result;
}
