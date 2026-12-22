import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { canonicalizePhysicalPath } from "./policy";
import {
  FoxStoreError,
  type FoxEmployeeTemplate,
  type FoxProjectWorkerBinding,
  type FoxRosterProfile,
} from "./types";
import { getFoxWorkspaceDir } from "./workspace-path";

const execFileAsync = promisify(execFile);

export const MAX_EMPLOYEE_MEMORY_BYTES = 32 * 1024;
export const DEFAULT_WAKEUP_STALE_THRESHOLD_MS = 2 * 60 * 60 * 1000;

export const FOX_EMPLOYEE_TEMPLATES: readonly FoxEmployeeTemplate[] = [
  {
    templateId: "builder",
    name: "Alex · Fullstack Engineer",
    slug: "builder",
    role: "Feature implementation, bug fixing & targeted test verification in isolated worktrees",
    category: "engineering",
    accentToken: "--accent",
    avatarVariant: "code",
    defaultReadOnly: false,
    instructions:
      "Implement requested features and fixes cleanly in an isolated Git worktree. Follow existing repo conventions, run typecheck/lint/tests after your final edit, and report changed files plus exact observed output.",
    boundSkills: ["verification-before-completion", "systematic-debugging"],
  },
  {
    templateId: "reviewer",
    name: "Vera · Code Reviewer",
    slug: "reviewer",
    role: "Rigorous diff audit, invariant checks, security review & regression hunting",
    category: "review",
    accentToken: "--status-success",
    avatarVariant: "shield",
    defaultReadOnly: true,
    instructions:
      "Operate strictly read-only. Inspect full git diffs and surrounding callers to catch bugs, race conditions, boundary edge cases, security issues, and missing test coverage before merge.",
    boundSkills: ["code-review-rigor"],
  },
  {
    templateId: "qa",
    name: "Quinn · QA & TDD Engineer",
    slug: "qa",
    role: "Regression reproduction, automated unit/integration tests & verification suites",
    category: "testing",
    accentToken: "--status-warning",
    avatarVariant: "flask",
    defaultReadOnly: false,
    instructions:
      "Reproduce failures first with failing tests, verify edge cases and error paths, and deliver deterministic regression suites without relaxing assertions.",
    boundSkills: ["test-driven-development", "verification-before-completion"],
  },
  {
    templateId: "ops",
    name: "Orion · Ops & Watchdog",
    slug: "ops",
    role: "Service diagnostics, logs/tunnel troubleshooting, CI failures & stalled-worker checks",
    category: "ops",
    accentToken: "--status-renamed",
    avatarVariant: "pulse",
    defaultReadOnly: true,
    instructions:
      "Diagnose infrastructure, build, tunnel, and runtime issues systematically by comparing facts across layers before suggesting or applying remediations.",
    boundSkills: ["systematic-debugging"],
  },
  {
    templateId: "architect",
    name: "Aria · Spec Architect",
    slug: "architect",
    role: "Codebase exploration, architecture specs, API boundary design & risk analysis",
    category: "research",
    accentToken: "--accent",
    avatarVariant: "compass",
    defaultReadOnly: true,
    instructions:
      "Inspect existing modules and contracts before designing specs. Surface consequential trade-offs clearly and produce tight implementation blueprints without prematurely editing code.",
    boundSkills: ["brainstorming-spec"],
  },
  {
    templateId: "steward",
    name: "Sora · Docs & Release Steward",
    slug: "steward",
    role: "Release readiness checklists, documentation sync, changelogs & worktree cleanup",
    category: "custom",
    accentToken: "--status-success",
    avatarVariant: "book",
    defaultReadOnly: false,
    instructions:
      "Keep release notes, docs, locales, and packaging checks aligned with actual codebase state; verify builds cleanly before handoff.",
    boundSkills: ["verification-before-completion"],
  },
];

export function listFoxEmployeeTemplates(): FoxEmployeeTemplate[] {
  return [...FOX_EMPLOYEE_TEMPLATES];
}

export function getFoxEmployeeTemplate(templateId: string): FoxEmployeeTemplate | null {
  const needle = templateId.trim().toLowerCase();
  return FOX_EMPLOYEE_TEMPLATES.find((t) => t.templateId === needle || t.slug === needle) ?? null;
}

export function sanitizeEmployeeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || "employee";
}

export function humanizeEmployeeSlug(slug: string): string {
  const cleaned = sanitizeEmployeeSlug(slug);
  return cleaned
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ") || "Specialist";
}

/**
 * Infer the best-fit built-in AI employee template from a task description
 * (and read-only preference) so FOX can auto-hire and route autonomously.
 */
export function inferFoxEmployeeTemplateForTask(
  task: string,
  readOnly?: boolean,
): FoxEmployeeTemplate {
  const text = task.trim();
  const findTpl = (id: string) =>
    FOX_EMPLOYEE_TEMPLATES.find((t) => t.templateId === id) ?? FOX_EMPLOYEE_TEMPLATES[0];

  if (/\b(review|audit|diff|pr|security|vulnerabilit|code review)\b|审查|评审|代码审查|审计|安全检查|レビュー/i.test(text)) {
    return findTpl("reviewer");
  }
  if (/\b(test|qa|e2e|unit test|integration test|repro|reproduce|regression|coverage|vitest|playwright)\b|测试|单测|单元测试|集成测试|复现|回归|テスト/i.test(text)) {
    return findTpl("qa");
  }
  if (/\b(ci|cd|deploy|docker|k8s|kubernetes|systemd|crash|outage|monitor|logs|proxy|tunnel|health|daemon)\b|运维|部署|监控|排查|崩溃|日志|デプロイ/i.test(text)) {
    return findTpl("ops");
  }
  if (/\b(architect|architecture|rfc|design doc|research|investigate|analyze|compare|tradeoff|plan)\b|架构|设计方案|调研|分析|规划|設計|調査/i.test(text)) {
    return findTpl("architect");
  }
  if (/\b(docs|readme|changelog|release notes|documentation|guide|translate|locale)\b|文档|说明|变更日志|翻译|ドキュメント/i.test(text)) {
    return findTpl("steward");
  }
  if (readOnly === true) {
    return findTpl("reviewer");
  }
  return findTpl("builder");
}

function writeFileAtomic(filePath: string, content: string, mode = 0o600): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    writeFileSync(temp, content, { encoding: "utf8", mode });
    renameSync(temp, filePath);
  } finally {
    try {
      if (existsSync(temp)) rmSync(temp);
    } catch {
      // ignore cleanup failures
    }
  }
}

export function getEmployeeMemoryPath(slug: string): string {
  return path.resolve(getFoxWorkspaceDir(), "employees", sanitizeEmployeeSlug(slug), "MEMORY.md");
}

function buildMemoryPreview(content: string): string {
  const lines = content
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  return lines.join(" · ").slice(0, 220);
}

/** Ensure per-employee private role memory exists at `<foxWorkspaceDir>/employees/<slug>/MEMORY.md`. */
export function ensureEmployeeMemoryFile(
  profile: Pick<FoxRosterProfile, "name" | "role" | "persona">,
): { path: string; content: string; preview: string } {
  const slug = sanitizeEmployeeSlug(profile.persona.slug);
  const filePath = getEmployeeMemoryPath(slug);
  if (existsSync(filePath)) {
    const content = readFileSync(filePath, "utf8");
    return { path: filePath, content, preview: buildMemoryPreview(content) };
  }

  const starter = [
    `# ${profile.name} (@${slug}) — Role Memory`,
    "",
    "## Role & Judgment Criteria",
    `- ${profile.role}`,
    "",
    "## Learned Patterns",
    "",
    "## Handoff Preferences",
    "",
  ].join("\n");
  writeFileAtomic(filePath, starter, 0o600);
  return { path: filePath, content: starter, preview: buildMemoryPreview(starter) };
}

export function readEmployeeMemory(slug: string): { path: string; content: string; preview: string } {
  const filePath = getEmployeeMemoryPath(slug);
  if (!existsSync(filePath)) {
    return { path: filePath, content: "", preview: "" };
  }
  try {
    const content = readFileSync(filePath, "utf8");
    return { path: filePath, content, preview: buildMemoryPreview(content) };
  } catch {
    return { path: filePath, content: "", preview: "" };
  }
}

export function writeEmployeeMemory(
  slug: string,
  content: string,
): { path: string; content: string; preview: string } {
  if (typeof content !== "string") {
    throw new FoxStoreError(400, "invalid_memory_content", "Employee memory content must be a string.");
  }
  const normalized = content.replace(/\r\n/g, "\n");
  if (Buffer.byteLength(normalized, "utf8") > MAX_EMPLOYEE_MEMORY_BYTES) {
    throw new FoxStoreError(
      400,
      "memory_too_large",
      `Employee memory exceeds ${MAX_EMPLOYEE_MEMORY_BYTES} bytes limit.`,
    );
  }
  const filePath = getEmployeeMemoryPath(slug);
  writeFileAtomic(filePath, normalized, 0o600);
  return { path: filePath, content: normalized, preview: buildMemoryPreview(normalized) };
}

/** Resolve an employee by id, `@slug` / `slug`, or exact display name (case-insensitive). */
export function resolveFoxEmployee(
  query: string,
  profiles: readonly FoxRosterProfile[],
): FoxRosterProfile | null {
  const raw = query.trim();
  if (!raw) return null;
  const noAt = raw.replace(/^@+/, "");
  const lower = noAt.toLowerCase();
  const rawLower = raw.toLowerCase();

  return (
    profiles.find((p) => p.id.toLowerCase() === rawLower || p.id.toLowerCase() === lower) ??
    profiles.find((p) => p.persona.slug.toLowerCase() === lower) ??
    profiles.find((p) => p.name.toLowerCase() === rawLower || p.name.toLowerCase() === lower) ??
    null
  );
}

/** Enforce optional per-employee workspace boundaries (`allowedProjects`). */
export function isProjectAllowedForEmployee(
  employee: FoxRosterProfile,
  projectRoot: string,
): boolean {
  if (!employee.allowedProjects || employee.allowedProjects.length === 0) return true;
  const canonicalTarget = canonicalizePhysicalPath(projectRoot);
  return employee.allowedProjects.some(
    (allowed) => canonicalizePhysicalPath(allowed) === canonicalTarget,
  );
}

export interface GitHeadInfo {
  headSha: string | null;
  recentCommits: string[];
  dirtyCount: number;
}

/** Probe short HEAD sha, dirty count, and commits between `previousHeadSha` and HEAD safely. */
export async function probeGitHeadInfo(
  cwd: string,
  previousHeadSha?: string | null,
): Promise<GitHeadInfo> {
  if (!cwd || !existsSync(cwd)) {
    return { headSha: null, recentCommits: [], dirtyCount: 0 };
  }
  try {
    const { stdout: headOut } = await execFileAsync(
      "git",
      ["rev-parse", "--short", "HEAD"],
      { cwd, timeout: 3000 },
    );
    const headSha = headOut.trim() || null;

    let dirtyCount = 0;
    try {
      const { stdout: statusOut } = await execFileAsync(
        "git",
        ["status", "--porcelain"],
        { cwd, timeout: 3000 },
      );
      dirtyCount = statusOut
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean).length;
    } catch {
      dirtyCount = 0;
    }

    let recentCommits: string[] = [];
    if (headSha && previousHeadSha && previousHeadSha !== headSha) {
      try {
        const { stdout: logOut } = await execFileAsync(
          "git",
          ["log", "--oneline", "-n", "8", `${previousHeadSha}..${headSha}`],
          { cwd, timeout: 3000 },
        );
        recentCommits = logOut
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
      } catch {
        recentCommits = [];
      }
    }

    return { headSha, recentCommits, dirtyCount };
  } catch {
    return { headSha: null, recentCommits: [], dirtyCount: 0 };
  }
}

/** Build a compact structured handoff block instead of concatenating noisy session history. */
export function formatEmployeeHandoffPacket(
  sourceWorker: FoxProjectWorkerBinding,
  note?: string,
): string {
  const fromLabel = sourceWorker.employeeSlug
    ? `${sourceWorker.employeeName ?? sourceWorker.employeeSlug} (@${sourceWorker.employeeSlug})`
    : `${sourceWorker.projectName} [${sourceWorker.lane}]`;
  const files = sourceWorker.changedFiles.slice(0, 15);
  const summary = (sourceWorker.lastOutputPreview || sourceWorker.taskSummary || "").trim().slice(0, 600);

  const lines = [
    `[Structured Handoff]`,
    `From: ${fromLabel}`,
    `Project: ${sourceWorker.projectName}`,
    `Workspace / Worktree: ${sourceWorker.cwd}${sourceWorker.branch ? ` (branch: ${sourceWorker.branch})` : ""}`,
  ];
  if (files.length > 0) {
    lines.push(`Changed files (${sourceWorker.changedFiles.length}): ${files.join(", ")}`);
  }
  if (summary) {
    lines.push(`Summary: ${summary}`);
  }
  if (note?.trim()) {
    lines.push(`Handoff note: ${note.trim()}`);
  }
  lines.push("Inspect the real repository files/diff at the workspace path above before acting.");
  return lines.join("\n");
}

/**
 * Layer 2 + Layer 3 Spawn Contract:
 * Gives a persistent AI Employee clear identity, workspace isolation, bound skills,
 * and strict three-domain memory boundaries (global + project Mnemopi + private role memory).
 */
export function buildEmployeeSpawnEnvelope(input: {
  employee: FoxRosterProfile;
  projectName: string;
  projectRoot: string;
  worktreeBranch?: string;
  readOnly: boolean;
  memoryPath: string;
  memoryContent: string;
  handoffBlock?: string;
}): string {
  const { employee } = input;
  const excerpt = input.memoryContent.trim().slice(0, 1200);
  const skills = (employee.boundSkills ?? []).map((s) => `skill://${s}`).join(", ");

  const lines = [
    `[FOX Hired Employee: ${employee.name} (@${employee.persona.slug}) · Role: ${employee.role} · Project: ${input.projectName} · Root: ${input.projectRoot}${input.worktreeBranch ? ` · Worktree Branch: ${input.worktreeBranch}` : ""}${input.readOnly ? " · Mode: READ-ONLY" : ""}]`,
  ];

  if (employee.instructions?.trim()) {
    lines.push(`Standing Instructions: ${employee.instructions.trim()}`);
  }

  lines.push(
    input.readOnly
      ? "Boundary: Operate strictly read-only. Do not modify repository files or run mutating commands."
      : input.worktreeBranch
        ? "Boundary: Operate in your isolated Git worktree branch. Implement cleanly, verify with fresh tests/checks, and report changed files + exact results."
        : "Boundary: Report changed files (if any), findings, and observed verification clearly.",
  );

  lines.push(
    `Three-Domain Memory Contract: (1) Shared user preferences live in Mnemopi \`default\` (scope: "global"); (2) Repo conventions/pitfalls live in Mnemopi project bank; (3) Your private role memory lives at \`${input.memoryPath}\` — record durable role-specific lessons there when helpful.`,
  );

  if (excerpt) {
    lines.push(`Role Memory Excerpt:\n${excerpt}`);
  }
  if (skills) {
    lines.push(`Bound Skills (read via \`skill://\` if applicable): ${skills}`);
  }
  if (input.handoffBlock) {
    lines.push(input.handoffBlock);
  }

  return lines.join("\n\n");
}

function formatIdleDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = (ms / 3_600_000).toFixed(1).replace(/\.0$/, "");
  return `${hours}h`;
}

/**
 * Layer 4 Stale Context Guard:
 * Returns null on fast turn-to-turn follow-ups when repo HEAD is unchanged and no handoff is attached.
 */
export function buildEmployeeWakeupDeltaEnvelope(input: {
  employee?: FoxRosterProfile;
  worker: FoxProjectWorkerBinding;
  nowMs?: number;
  currentHeadSha: string | null;
  recentCommits: string[];
  dirtyCount: number;
  handoffBlock?: string;
  staleThresholdMs?: number;
}): string | null {
  const nowMs = input.nowMs ?? Date.now();
  const staleThresholdMs = input.staleThresholdMs ?? DEFAULT_WAKEUP_STALE_THRESHOLD_MS;
  const elapsedMs = input.worker.updatedAt > 0 ? Math.max(0, nowMs - input.worker.updatedAt) : 0;
  const isStaleTime = elapsedMs >= staleThresholdMs;
  const prevSha = input.worker.lastHeadSha ?? null;
  const headDrifted = Boolean(input.currentHeadSha && prevSha && input.currentHeadSha !== prevSha);

  if (!isStaleTime && !headDrifted && !input.handoffBlock) {
    return null;
  }

  const lines: string[] = [
    `[Context Sync Delta${input.employee ? ` · @${input.employee.persona.slug}` : ""}]`,
  ];
  if (isStaleTime) {
    lines.push(
      `Time since last active turn: ${formatIdleDuration(elapsedMs)} — re-read modified files before assuming earlier turn state holds.`,
    );
  }
  if (headDrifted) {
    lines.push(`Repository HEAD advanced: ${prevSha} -> ${input.currentHeadSha}`);
    if (input.recentCommits.length > 0) {
      lines.push(`Commits since last turn:\n${input.recentCommits.map((c) => `  - ${c}`).join("\n")}`);
    }
  }
  if (input.dirtyCount > 0 && (isStaleTime || headDrifted)) {
    lines.push(`Working tree currently has ${input.dirtyCount} uncommitted path(s).`);
  }
  if (input.handoffBlock) {
    lines.push(input.handoffBlock);
  }
  return lines.join("\n");
}
