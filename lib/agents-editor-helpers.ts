export const BUILTIN_TOOL_OPTIONS = [
  "read",
  "edit",
  "write",
  "bash",
  "grep",
  "find",
  "glob",
  "lsp",
  "ast_grep",
  "web_search",
  "task",
] as const;

export const TOOL_PRESETS = {
  readonly: ["read", "grep", "find", "glob", "lsp", "ast_grep", "web_search"],
  coding: ["read", "edit", "write", "bash", "grep", "find", "glob", "lsp", "ast_grep"],
} as const;

export const AGENT_ROLE_SHORTCUTS = [
  "@default",
  "@advisor",
  "@slow",
  "@smol",
  "@task",
  "@vision",
] as const;

export type SpawnsMode = "none" | "all" | "specific";

const AGENT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function parseSpawnsField(spawns?: string[] | "*"): {
  mode: SpawnsMode;
  names: string[];
} {
  if (spawns === "*") return { mode: "all", names: [] };
  if (Array.isArray(spawns) && spawns.length > 0) {
    return {
      mode: "specific",
      names: spawns.map((s) => s.trim()).filter(Boolean),
    };
  }
  return { mode: "none", names: [] };
}

export function serializeSpawnsField(
  mode: SpawnsMode,
  names: readonly string[],
): string[] | "*" | undefined {
  if (mode === "all") return "*";
  if (mode === "specific") {
    const cleaned = names.map((s) => s.trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  return undefined;
}

export function toggleToken(list: readonly string[], token: string): string[] {
  const trimmed = token.trim();
  if (!trimmed) return [...list];
  if (list.includes(trimmed)) return list.filter((item) => item !== trimmed);
  return [...list, trimmed];
}

export function addToken(list: readonly string[], raw: string): string[] {
  const incoming = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (incoming.length === 0) return [...list];
  const next = [...list];
  for (const token of incoming) {
    if (!next.includes(token)) next.push(token);
  }
  return next;
}

export function validateAgentDraftName(raw: string): "required" | "pattern" | "reserved" | null {
  const trimmed = raw.trim();
  if (!trimmed) return "required";
  if (!AGENT_NAME_PATTERN.test(trimmed)) return "pattern";
  const lower = trimmed.toLowerCase();
  if (lower === "main" || lower === "sub") return "reserved";
  return null;
}
