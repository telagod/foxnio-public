import type { Link, Nodes, Root } from "mdast";
import { normalizeFilePathSlashes } from "./file-paths";

export interface LocalFileTarget {
  filePath: string;
  startLine?: number;
  endLine?: number;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Extract trailing `:line`, `:line:col`, or `:start-end` without mangling a Windows drive letter (`C:\...`). */
export function extractLineRangeSuffix(filePath: string): { path: string; startLine?: number; endLine?: number } {
  const hashMatch = filePath.match(/#L(\d+)(?:-L?(\d+))?$/i);
  if (hashMatch) {
    const startLine = Number(hashMatch[1]);
    const endLine = hashMatch[2] ? Number(hashMatch[2]) : undefined;
    return {
      path: filePath.slice(0, hashMatch.index),
      startLine: Number.isFinite(startLine) && startLine > 0 ? startLine : undefined,
      endLine: endLine && Number.isFinite(endLine) && endLine >= startLine ? endLine : undefined,
    };
  }

  const colonMatch = filePath.match(/:(\d+)(?:-(\d+))?(?::\d+)?$/);
  if (colonMatch && colonMatch.index !== undefined && colonMatch.index > 0) {
    const prefix = filePath.slice(0, colonMatch.index);
    const startLine = Number(colonMatch[1]);
    const endLine = colonMatch[2] ? Number(colonMatch[2]) : undefined;
    return {
      path: prefix,
      startLine: Number.isFinite(startLine) && startLine > 0 ? startLine : undefined,
      endLine: endLine && Number.isFinite(endLine) && endLine >= startLine ? endLine : undefined,
    };
  }

  return { path: filePath };
}

export function normalizeLocalPath(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  const isWindowsDrive = /^[a-zA-Z]:\//.test(normalized);
  const isUnc = normalized.startsWith("//");
  const leadingSlash = normalized.startsWith("/") && !isWindowsDrive && !isUnc;
  const parts: string[] = [];

  for (const part of normalized.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") {
        parts.pop();
      } else if (!leadingSlash && !isWindowsDrive && !isUnc) {
        parts.push(part);
      }
      continue;
    }
    parts.push(part);
  }

  const joined = parts.join("/");
  if (isWindowsDrive) return joined;
  if (isUnc) return `//${joined}`;
  return leadingSlash ? `/${joined}` : joined;
}

function isPathInside(candidate: string, root: string): boolean {
  const normalizedCandidate = normalizeLocalPath(candidate).replace(/\/+$/, "");
  const normalizedRoot = normalizeLocalPath(root).replace(/\/+$/, "");
  const useCaseInsensitive = /^[a-zA-Z]:\//.test(normalizedCandidate) || /^[a-zA-Z]:\//.test(normalizedRoot);
  const filePath = useCaseInsensitive ? normalizedCandidate.toLowerCase() : normalizedCandidate;
  const rootPath = useCaseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot;
  return filePath === rootPath || filePath.startsWith(`${rootPath}/`);
}

function looksLikeRelativeFileHref(href: string): boolean {
  if (href.startsWith("#") || href.startsWith("?")) return false;
  if (href.startsWith("./") || href.startsWith("../")) return true;
  if (href.includes("/")) return true;
  return /(^|\/)\.?[^/]+\.[^/.]+(?::\d+(?:-\d+|:\d+)?)?$/.test(href);
}

function fileUrlToPath(href: string): string | null {
  try {
    const url = new URL(href);
    if (url.protocol !== "file:") return null;
    const pathname = safeDecode(url.pathname);
    if (url.hostname) {
      return `//${url.hostname}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
    }
    if (/^\/[a-zA-Z]:\//.test(pathname)) return pathname.slice(1);
    return pathname;
  } catch {
    return null;
  }
}

export function resolveLocalFileTarget(
  href: string | undefined,
  baseDir?: string,
  relativeRoot = baseDir,
): LocalFileTarget | null {
  if (!href) return null;

  const rawTrimmed = href.trim();
  const fragmentExtracted = extractLineRangeSuffix(rawTrimmed);
  const withoutHash = fragmentExtracted.path.split("#", 1)[0];
  const cleanHref = withoutHash.split("?", 1)[0].trim();
  if (!cleanHref) return null;

  const decodedHref = safeDecode(cleanHref);
  const colonExtracted = extractLineRangeSuffix(decodedHref);
  const startLine = fragmentExtracted.startLine ?? colonExtracted.startLine;
  const endLine = fragmentExtracted.endLine ?? colonExtracted.endLine;

  const isBackslashUncPath = colonExtracted.path.startsWith("\\\\");
  const normalizedHref = normalizeFilePathSlashes(colonExtracted.path);
  const lowerHref = normalizedHref.toLowerCase();

  if (lowerHref.startsWith("/api/")) return null;
  if (!isBackslashUncPath && normalizedHref.startsWith("//")) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(normalizedHref) && !lowerHref.startsWith("file:") && !/^[a-zA-Z]:\//.test(normalizedHref)) {
    return null;
  }

  let candidate: string | null = null;
  let candidateKind: "absolute" | "relative" | null = null;

  if (lowerHref.startsWith("file:")) {
    candidate = fileUrlToPath(normalizedHref);
    candidateKind = candidate ? "absolute" : null;
  } else if (/^[a-zA-Z]:\//.test(normalizedHref)) {
    candidate = normalizedHref;
    candidateKind = "absolute";
  } else if (normalizedHref.startsWith("/")) {
    candidate = normalizedHref;
    candidateKind = "absolute";
  } else if (normalizedHref.startsWith("~/")) {
    // Kept as `~/…`: the file API expands it to the server user's home.
    candidate = normalizedHref;
    candidateKind = "absolute";
  } else if (baseDir && looksLikeRelativeFileHref(normalizedHref)) {
    candidate = `${normalizeFilePathSlashes(baseDir).replace(/\/+$/, "")}/${normalizedHref}`;
    candidateKind = "relative";
  }

  if (!candidate) return null;

  const filePath = extractLineRangeSuffix(normalizeLocalPath(candidate)).path;
  if (candidateKind === "relative" && relativeRoot && !isPathInside(filePath, relativeRoot)) return null;
  // `~/../x` normalizes out of the home dir; it no longer names a home path.
  if (normalizedHref.startsWith("~/") && !filePath.startsWith("~/")) return null;

  return {
    filePath,
    ...(startLine !== undefined ? { startLine } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
  };
}

export function resolveLocalFileHref(
  href: string | undefined,
  baseDir?: string,
  relativeRoot = baseDir,
): string | null {
  return resolveLocalFileTarget(href, baseDir, relativeRoot)?.filePath ?? null;
}

const PATH_SEGMENT = String.raw`[\w.@+~\[\]-]+`;
/**
 * Inline code that is exactly one local path, with an optional `:line[:col]` or `:start-end` line range.
 * Conservative on purpose — anything with spaces, quotes, parens, `?`, `#` or
 * a scheme stays code:
 * - POSIX absolute with 2+ segments (`/var/tmp/x.png`; `/compact` stays a command)
 * - `~/` home paths and `C:\` / `C:/` drive paths
 * - relative paths with a directory AND a letter-led extension (`src/a.ts`,
 *   `./b.md`; `a/b`, `foo.bar`, `x/2.5` stay code)
 */
const INLINE_CODE_PATH_RE = new RegExp(
  "^(?:"
    + `/${PATH_SEGMENT}(?:/${PATH_SEGMENT})+`
    + `|~/${PATH_SEGMENT}(?:/${PATH_SEGMENT})*`
    + String.raw`|[A-Za-z]:[\\/]${PATH_SEGMENT}(?:[\\/]${PATH_SEGMENT})*`
    + `|(?:${PATH_SEGMENT}/)+[\\w.@+~\\[\\]-]*\\.[A-Za-z][A-Za-z0-9]*`
    + String.raw`)(?::\d+(?:-\d+)?(?::\d+)?)?$`,
);

/**
 * Remark plugin: inline code holding exactly one local file path becomes a
 * link, which MarkdownBody's `a` renderer opens in the file panel through the
 * same `resolveLocalFileTarget` call. Code already inside a link stays as is.
 */
export function remarkInlineCodeFileLinks({ cwd }: { cwd?: string } = {}) {
  const linkInlineCode = (node: Nodes): void => {
    if (!("children" in node) || node.type === "link" || node.type === "linkReference") return;
    const children = node.children as Nodes[];
    children.forEach((child, index) => {
      if (child.type === "inlineCode" && INLINE_CODE_PATH_RE.test(child.value) && resolveLocalFileHref(child.value, cwd)) {
        // react-markdown's URL sanitizer reads a colon before any `/` (`C:\`, or
        // `b.txt:3` once `\` is %-encoded) as a scheme; the resolver decodes `%3A`.
        children[index] = { type: "link", url: child.value.replaceAll(":", "%3A"), children: [child] } satisfies Link;
      } else {
        linkInlineCode(child);
      }
    });
  };
  return (tree: Root) => linkInlineCode(tree);
}
