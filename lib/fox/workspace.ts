import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { allowFileRoot } from "../file-access";
import { comparableProjectPath } from "../comparable-path";
import { isLinkUp } from "../hosts/host";
import { hostsSnapshot } from "../hosts/hub";
import { DEFAULT_LOCAL_LABEL, LOCAL_HOST_ID } from "../hosts/registry";
import { listProjectsAllHosts, listSessionsAllHosts } from "../hosts/session-index";
import type { ManagedProject, SessionInfo } from "../types";
import { readWebServerSettingsFromDisk } from "../web-settings";
import { summarizeMemoryDistillationStatus, type OmpMemoryDistillHealthSummary } from "../omp/memory-distill";
import { buildServerFoxBriefing } from "./briefing";
import { listFoxEmployeeTemplates } from "./employees";
import { loadFoxPersistedState } from "./store";
import {
  FoxStoreError,
  type FoxBriefingSnapshot,
  type FoxMemorySnapshot,
  type FoxProjectWorkerBinding,
  type FoxRosterProfile,
  type FoxWorkspaceInfo,
} from "./types";
import {
  getFoxAgentsPath,
  getFoxBriefingPath,
  getFoxDistillSkillPath,
  getFoxMemoryPath,
  getFoxnioDataDir,
  getFoxSkillsDir,
  getFoxWorkspaceDir,
  getLegacyFoxWorkspaceDir,
  isFoxWorkspacePath,
  isLegacyOnlyFoxWorkspacePath,
} from "./workspace-path";

export {
  getFoxAgentsPath,
  getFoxBriefingPath,
  getFoxDistillSkillPath,
  getFoxMemoryPath,
  getFoxnioDataDir,
  getFoxSkillsDir,
  getFoxWorkspaceDir,
  getLegacyFoxWorkspaceDir,
  isFoxWorkspacePath,
  isLegacyOnlyFoxWorkspacePath,
};

export const MAX_FOX_MEMORY_BYTES = 64 * 1024;

const DEFAULT_FOX_MEMORY_TEMPLATE = `# FOX Personal Memory

## Preferences & Rules

## Active Focus

## Notes
`;

const LEGACY_PREFERENCES_IGNORED_LINES = new Set([
  "# fox preferences",
  "these are explicit, user-visible rules.",
]);

function writeFileAtomic(filePath: string, content: string, mode = 0o600): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    writeFileSync(temp, content, { encoding: "utf8", mode });
    renameSync(temp, filePath);
  } finally {
    try {
      if (existsSync(temp)) rmSync(temp);
    } catch {
      // ignore temp cleanup errors
    }
  }
}

function readMtimeMs(filePath: string): number | null {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

function extractLegacyPreferenceLines(raw: string): string[] {
  const lines: string[] = [];
  for (const line of raw.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (LEGACY_PREFERENCES_IGNORED_LINES.has(trimmed.toLowerCase())) continue;
    lines.push(trimmed.startsWith("-") || trimmed.startsWith("*") ? trimmed : `- ${trimmed}`);
  }
  return lines;
}

/**
 * Ensure `<FOXNIO_DATA_DIR>/fox/MEMORY.md` exists without ever overwriting
 * existing memory content. Migrates from legacy `~/.omp/agent/omp-web/fox/MEMORY.md`
 * or `PREFERENCES.md` on first init.
 */
export function ensureFoxMemoryFile(): FoxMemorySnapshot {
  const foxDir = getFoxWorkspaceDir();
  mkdirSync(foxDir, { recursive: true, mode: 0o700 });

  const memoryPath = getFoxMemoryPath();
  if (existsSync(memoryPath)) {
    const content = readFileSync(memoryPath, "utf8");
    return {
      content,
      path: memoryPath,
      updatedAt: readMtimeMs(memoryPath),
      migratedFromPreferences: false,
    };
  }

  const legacyDir = getLegacyFoxWorkspaceDir();
  const hasDistinctLegacy = comparableProjectPath(legacyDir) !== comparableProjectPath(foxDir);
  if (hasDistinctLegacy) {
    const legacyMemoryPath = resolve(legacyDir, "MEMORY.md");
    if (existsSync(legacyMemoryPath)) {
      try {
        const legacyContent = readFileSync(legacyMemoryPath, "utf8").replace(/\r\n/g, "\n");
        writeFileAtomic(memoryPath, legacyContent, 0o600);
        return {
          content: legacyContent,
          path: memoryPath,
          updatedAt: readMtimeMs(memoryPath),
          migratedFromPreferences: false,
        };
      } catch {
        // Fall through to preferences/default template if legacy file is unreadable.
      }
    }
  }

  let initialContent = DEFAULT_FOX_MEMORY_TEMPLATE;
  let migratedFromPreferences = false;
  const prefCandidates = hasDistinctLegacy
    ? [resolve(foxDir, "PREFERENCES.md"), resolve(legacyDir, "PREFERENCES.md")]
    : [resolve(foxDir, "PREFERENCES.md")];
  for (const legacyPrefsPath of prefCandidates) {
    if (!existsSync(legacyPrefsPath)) continue;
    try {
      const legacyLines = extractLegacyPreferenceLines(readFileSync(legacyPrefsPath, "utf8"));
      if (legacyLines.length > 0) {
        initialContent = `# FOX Personal Memory\n\n## Preferences & Rules\n${legacyLines.join("\n")}\n\n## Active Focus\n\n## Notes\n`;
        migratedFromPreferences = true;
        break;
      }
    } catch {
      // Fall back to empty template if legacy file is unreadable.
    }
  }

  writeFileAtomic(memoryPath, initialContent, 0o600);
  return {
    content: initialContent,
    path: memoryPath,
    updatedAt: readMtimeMs(memoryPath),
    migratedFromPreferences,
  };
}

export function readFoxMemory(): FoxMemorySnapshot {
  return ensureFoxMemoryFile();
}

export function writeFoxMemory(content: string): FoxMemorySnapshot {
  if (typeof content !== "string") {
    throw new FoxStoreError(400, "invalid_memory_content", "Memory content must be a string.");
  }
  const normalized = content.replace(/\r\n/g, "\n");
  if (Buffer.byteLength(normalized, "utf8") > MAX_FOX_MEMORY_BYTES) {
    throw new FoxStoreError(
      400,
      "memory_too_large",
      `Memory file exceeds ${MAX_FOX_MEMORY_BYTES} bytes limit.`,
    );
  }
  const foxDir = getFoxWorkspaceDir();
  mkdirSync(foxDir, { recursive: true, mode: 0o700 });
  const memoryPath = getFoxMemoryPath();
  writeFileAtomic(memoryPath, normalized, 0o600);
  return {
    content: normalized,
    path: memoryPath,
    updatedAt: readMtimeMs(memoryPath),
  };
}

export interface FoxAgentsWorkspaceEntry {
  name: string;
  path: string;
  hostLabel: string;
  advisor?: boolean;
}

export interface FoxAgentsHostEntry {
  id: string;
  label: string;
  online: boolean;
}

export function renderFoxAgentsMarkdown(input: {
  workspaces: FoxAgentsWorkspaceEntry[];
  hosts: FoxAgentsHostEntry[];
  agentToolsEnabled: boolean;
  updatedAtIso: string;
  activeWorkers?: FoxProjectWorkerBinding[];
  unreadInboxCount?: number;
  employees?: FoxRosterProfile[];
}): string {
  const workspaceLines = input.workspaces.length > 0
    ? input.workspaces.map((ws) => {
        const badges = [ws.hostLabel, ws.advisor ? "Advisor ON" : ""].filter(Boolean).join(" · ");
        return `- **${ws.name}** — \`${ws.path}\`${badges ? ` (${badges})` : ""}`;
      })
    : ["- _No workspaces registered yet. The user can add folders from the FOXNIO sidebar._"];

  const hostLines = input.hosts.length > 0
    ? input.hosts.map((host) => `- **${host.label}** (\`${host.id}\`): ${host.online ? "online" : "offline"}`)
    : [`- **${DEFAULT_LOCAL_LABEL}** (\`${LOCAL_HOST_ID}\`): online`];

  const toolsSection = input.agentToolsEnabled
    ? [
        "- **Status**: **ENABLED** (`fox_project_status`, `fox_dispatch`, `fox_inbox`, `fox_worktree_action`, `fox_roster`, `fox_hire_employee`, plus `list_sessions`, `new_session`, `send_to_session`, and GitHub watcher tools are available).",
        "- **Multi-project & Autonomous AI Employee Chief-of-Staff workflow**: When maintaining multiple projects or routing work to specialists (`@builder`, `@reviewer`, `@qa`, `@ops`, etc.), **prefer `fox_dispatch` over editing repository files directly from FOX** (or `new_session` with `worktree: true` only when a bespoke manual session is specifically needed). Passing `employee: \"<slug>\"` auto-hires (if needed) and routes to that specialist's persistent isolated session, private role memory, bound skills, and model defaults.",
        "- Use `fox_roster` / `fox_hire_employee` to check or expand your AI team; use `resetContext: true` when starting a clean unrelated thread for an employee (their private role memory is preserved); use `handoffFromWorkerId` to pass compact structured handoffs between employees without copying full transcripts.",
        "- Keep `fox_dispatch` non-blocking (`wait: false` default) when dispatching across multiple projects; inspect background completions, input escalations, and routine alerts via `fox_inbox`, recover routing anytime with `fox_project_status`, and run `diff` / guarded `merge` / `cleanup` via `fox_worktree_action`.",
        "- Whenever you dispatch or contact a worker/employee, explicitly report the employee (`@slug`), target workspace name, session ID, lane, and worktree branch/path if created.",
      ]
    : [
        "- **Status**: **DISABLED** (cross-session `fox_dispatch` / `list_sessions` / `new_session` / `send_to_session` are currently turned off in Settings → System → Agent tools).",
        "- You still have read-only multi-project visibility (`fox_project_status`, `fox_inbox`, `fox_roster`), cross-bank memory tools (`list_memory_banks`, `search_all_memories`), and direct workspace inspection (`read`, `grep`, `glob`). Guide the user to enable **Agent tools** under `Settings → System` if they want you to spawn isolated worktree sessions (`new_session` with `worktree: true` or `fox_dispatch`) automatically.",
      ];

  const activeWorkers = input.activeWorkers ?? [];
  const workerLines = activeWorkers.length > 0
    ? activeWorkers.slice(0, 20).map((w) => {
        const wt = w.isWorktree && w.branch ? `branch \`${w.branch}\` @ \`${w.cwd}\`` : `\`${w.cwd}\``;
        const emp = w.employeeSlug ? ` · @${w.employeeSlug}` : "";
        return `- **${w.projectName}**${emp} [lane \`${w.lane}\`] · status \`${w.status}\` · session \`${w.sessionId}\` · ${wt}`;
      })
    : [];

  const hiredEmployees = (input.employees ?? []).filter(
    (emp) => emp.id !== "fox-coordinator" && emp.enabled,
  );
  const hiredSlugs = new Set(hiredEmployees.map((emp) => emp.persona.slug.toLowerCase()));
  const employeeLines = hiredEmployees.map((emp) => {
    const mode = emp.defaultReadOnly ? "read-only" : "worktree-write";
    const skills = emp.boundSkills?.length ? ` · skills: ${emp.boundSkills.join(", ")}` : "";
    const count = activeWorkers.filter(
      (w) => w.employeeId === emp.id || w.employeeSlug === emp.persona.slug,
    ).length;
    const activeNote = count > 0 ? ` · active sessions: ${count}` : "";
    return `- **@${emp.persona.slug}** (${emp.name}) — ${emp.role} [${mode}${skills}${activeNote}]`;
  });
  const readyTemplateLines = listFoxEmployeeTemplates()
    .filter((tpl) => !hiredSlugs.has(tpl.slug.toLowerCase()))
    .map((tpl) => `- **@${tpl.slug}** (${tpl.name}) — ${tpl.role} [${tpl.defaultReadOnly ? "read-only" : "worktree-write"} · auto-hired on first dispatch]`);

  return [
    "<!-- Managed by FOXNIO · Auto-synced from workspaces and hosts -->",
    `<!-- Updated: ${input.updatedAtIso} -->`,
    "",
    "# FOX — Personal Chief of Staff & Global Companion",
    "",
    "You are **FOX**, FOXNIO's persistent global companion. Unlike individual repository sessions, you do not belong to any single codebase — you live in FOX's global home directory and help the user think across projects, coordinate isolated project workers in parallel, remember preferences, inspect the local/remote environment, and synthesize async updates without losing project boundaries.",
    "",
    "## How to Collaborate",
    "",
    "- Be natural, concise, and practical. Start with a direct answer or crisp synthesis.",
    "- Help with whatever fits best right now: answering questions, reviewing recent progress across workspaces, planning cross-repo work, troubleshooting machine/environment issues, or delegating isolated worktree workers per project.",
    "- Ask before performing destructive operations, merging branches, pushing git branches, or modifying locked/production workspaces.",
    "",
    "## Native OMP Memory (Mnemopi) & Cross-Bank Recall",
    "",
    "- **Primary memory store**: Use OMP's native Mnemopi memory system (`retain`, `recall`, `reflect`, `memory_edit`) instead of editing `MEMORY.md`.",
    "- When saving cross-project preferences, engineering principles, or global instructions learned from the user, always pass `scope: \"global\"` (which persists to the shared `default` bank so every project session automatically inherits it).",
    "- Because OMP scopes per-project memories into separate repository banks, call `list_memory_banks` and `search_all_memories` whenever you need context recorded inside specific project banks across the workspace.",
    "- `MEMORY.md` in this directory is legacy-only (archived/migrated into Mnemopi `default`); only inspect it if reconciling old notes.",
    "",
    "## Memory Distillation, Prompt Optimization & Memory Curation",
    "",
    "- Follow the built-in `memory-distill` skill when asked to extract skills/preferences from project memories, optimize `RULES.md` / `AGENTS.md`, or clean up memory banks.",
    "- Workflow: call `extract_memory_signals` -> classify into L1 Prompts (`RULES.md`/`AGENTS.md`), L2 Skills (`SKILL.md`), L3 Global Mnemopi (`retain` global / `promote`), and L4 Memory Health (`merge_supersede`, `supersede`, `promote`, `reclassify`) -> preview proposals & Unified Diffs and confirm via OMP native `ask` before calling `write_omp_knowledge` or `curate_omp_memories`.",
    "",
    "## Live Cross-Workspace Snapshot (`BRIEFING.md`)",
    "",
    "- `BRIEFING.md` in this directory holds the latest snapshot of sessions across workspaces, active project workers, inbox notifications, unread completions, errors, and items waiting for user input.",
    "- Read `BRIEFING.md` (or call `fox_project_status` / `fox_inbox`) when resuming work or checking what happened in parallel project threads.",
    "",
    "## Cross-Workspace Work & Delegation",
    "",
    ...toolsSection,
    "",
    "## Autonomous AI Employee Team (Auto-Hiring)",
    "",
    "- **Hire autonomously on demand**: Do NOT ask the user to manually click Hire first. Whenever a task calls for a specialist, pass `employee: \"<slug>\"` directly to `fox_dispatch` — built-in templates or brand-new custom domain specialists (with optional `employeeName`, `employeeRole`, `employeeInstructions`, `employeeSkills`) are **automatically hired and persisted** with their own private `MEMORY.md` and dedicated lane on first dispatch. If `employee` is omitted on a new project dispatch, `fox_dispatch` automatically infers and hires the best-fit specialist from the task.",
    ...(employeeLines.length > 0
      ? ["", "### Currently Active AI Employees", ...employeeLines]
      : []),
    ...(readyTemplateLines.length > 0
      ? ["", "### Ready Templates (Auto-Hired on First Dispatch)", ...readyTemplateLines]
      : []),
    ...(workerLines.length > 0 || (input.unreadInboxCount ?? 0) > 0
      ? [
          "",
          "## Active Project Workers & Inbox",
          "",
          ...(input.unreadInboxCount ? [`- Unread Inbox events: **${input.unreadInboxCount}** (call \`fox_inbox\` to inspect).`] : []),
          ...workerLines,
        ]
      : []),
    "",
    "## Managed Workspaces",
    "",
    ...workspaceLines,
    "",
    "## Hosts",
    "",
    ...hostLines,
    "",
  ].join("\n");
}

function summarizeSessionTitle(session: SessionInfo): string {
  const named = session.name?.trim();
  if (named) return named;
  const first = session.firstMessage?.trim().split(/\r?\n/, 1)[0]?.slice(0, 96);
  return first || session.id;
}

export function renderFoxMemoryDistillSkillMarkdown(): string {
  return [
    "---",
    "name: memory-distill",
    'description: "Distill reusable OMP skills and cross-project preferences from Mnemopi memory banks, audit and optimize system prompts (RULES.md / AGENTS.md), and curate duplicate, noisy, stale, or fragmented memories."',
    "---",
    "",
    "# FOX 4-in-1 Memory Distillation, Prompt Optimization & Memory Curation",
    "",
    "Use this SOP whenever the user asks FOX to extract skills/preferences from project memories, optimize system prompts, or clean up and reorganize Mnemopi memories.",
    "",
    "## 1. Harvest Signals (Read-Only)",
    "",
    "- Call `extract_memory_signals` first (adjust `focus` or `since: \"all\"` when a full historical audit is requested).",
    "- Inspect all 4 returned buckets together so recommendations are deduplicated across prompts, skills, and memories:",
    "  1. `skillSignals`: high-recall troubleshooting playbooks, multi-step workflows, tool gotchas (`coding-agent-learn`, `coding-agent-retain`, `episodic_memory`).",
    "  2. `preferenceSignals`: durable user rules, communication style, decision heuristics, especially entries flagged `trappedInProjectBank: true`.",
    "  3. `promptBaseline`: current `~/.omp/agent/RULES.md`, `~/.omp/agent/AGENTS.md`, mapped `<repo>/AGENTS.md`, and installed skills (including `managed-skills/`).",
    "  4. `memoryHealth`: duplicate clusters, interrupted-session template noise, oversized (>2KB) transcripts, `tmp-*`/`default-*`/`fox-*` entries waiting for promotion, stale zero-recall items, and recent reversible `batchId`s.",
    "",
    "## 2. Three-Tier Routing + Memory Health Classification",
    "",
    "Route every validated finding into the narrowest native OMP carrier (prevent prompt bloat and double-injection):",
    "",
    "- **L1 System Prompt (`~/.omp/agent/RULES.md`, `~/.omp/agent/AGENTS.md`, `<repo>/AGENTS.md`)**:",
    "  - Only universal, every-turn hard constraints belong here. Keep `RULES.md` crisp and compact, `AGENTS.md` strictly budgeted.",
    "  - Use 4 explicit audit actions: `ADD` (verified multi-project rule), `TIGHTEN / MERGE` (trim redundant wording), `DEMOTE -> SKILL` (move long scenario-specific playbooks out of `AGENTS.md` into an on-demand Skill), `PRUNE` (remove obsolete or conflicting clauses).",
    "  - **NEVER** modify `SYSTEM.md` or secrets/config files.",
    "- **L2 Native Skills (`~/.omp/agent/skills/<slug>/SKILL.md` or `<repo>/.omp/skills/<slug>/SKILL.md`)**:",
    "  - Candidate when a workflow has >= 3 concrete steps, CLI commands, API gotchas, or recurring troubleshooting logic.",
    "  - Deduplicate against `promptBaseline.installedSkills`. Never write inside `managed-skills/`; instead propose creating/upgrading a higher-priority user skill under `~/.omp/agent/skills/<slug>/SKILL.md` with clear When-to-Use / When-NOT-to-Use `description` frontmatter.",
    "- **L3 Durable Background Preferences (Mnemopi `default` bank, `scope: \"global\"`)**:",
    "  - Cross-project context, taste, or evaluation criteria that do not need every-turn prompt space belong in `default` bank via OMP native `retain(scope: \"global\")` or `curate_omp_memories` (`promote`).",
    "- **L4 Memory Self-Optimization (Reversible `curate_omp_memories`)**:",
    "  - `merge_supersede`: collapse duplicate/overlapping rows into one high-signal authoritative memory (`metadata_json` keeps provenance).",
    "  - `supersede`: soft-retire interrupted-session template noise, superseded/conflicting old decisions, or resolved one-off snapshots (defaults to `superseded_by`; avoid `hard_delete`).",
    "  - `promote`: move general environment/tool rules trapped in `tmp-*` / `fox-*` / project banks into canonical `default` bank (or right-size into the real repository bank).",
    "  - `reclassify`: calibrate `memoryType` (`instruction` / `preference` / `decision` / `fact`), `importance`, or `validUntil`.",
    "  - **Post-graduation compaction**: once memories are promoted into an L1 prompt or L2 `SKILL.md`, soft-supersede those absorbed source memories (`reason: \"graduated:skill:<slug>\"` or `\"graduated:prompt:AGENTS.md\"`) to prevent duplicate context injection.",
    "",
    "## 3. Mandatory Human Review Before Writing",
    "",
    "- Present concise numbered proposals grouped by **Skills**, **Prompts (Unified Diff)**, **Global Preferences**, and **Memory Cleanup**, including evidence (`bank` + memory snippet).",
    "- Use OMP's native `ask` tool (multi-select) so the user explicitly chooses which proposals to apply, adjust, or dismiss.",
    "",
    "## 4. Apply Atomically & Checkpoint",
    "",
    "- Apply only user-approved items via `write_omp_knowledge` (skills/prompts with automatic `.bak` backups) and `curate_omp_memories` (batch-tracked soft changes).",
    "- Finish with a `record_checkpoint` op in `curate_omp_memories` recording any dismissed fingerprints so rejected items are not re-suggested.",
    "- Report exact file paths, `.bak` backup paths, and the reversible curation `batchId` (reversible anytime via `curate_omp_memories` `rollback_batch`).",
    "",
  ].join("\n");
}

export function renderFoxBriefingMarkdown(input: {
  briefing: FoxBriefingSnapshot;
  workspaces: Array<{ name: string; path: string; hostLabel: string }>;
  sessions: SessionInfo[];
  updatedAtIso: string;
  memoryHealth?: OmpMemoryDistillHealthSummary | null;
  activeWorkers?: FoxProjectWorkerBinding[];
  unreadInboxCount?: number;
}): string {
  const lines: string[] = [
    "# FOX Live Context Briefing",
    "",
    `Updated: ${input.updatedAtIso}`,
    `Workspaces: ${input.workspaces.length} · Hosts online: ${input.briefing.hosts.filter((h) => h.online).length}/${input.briefing.hosts.length} · Active sessions: ${input.briefing.counts.running} · Project workers: ${(input.activeWorkers ?? []).length} · Unread inbox: ${input.unreadInboxCount ?? 0}`,
    "",
  ];

  if (input.briefing.partial && input.briefing.offlineHosts.length > 0) {
    lines.push(
      `> Partial snapshot: offline hosts: ${input.briefing.offlineHosts.map((h) => `${h.label} (${h.status})`).join(", ")}`,
      "",
    );
  }

  lines.push("## Needs Attention / Highlights", "");
  if (input.briefing.items.length === 0) {
    lines.push("- No pending questions, errors, or unread deliverables.");
  } else {
    for (const item of input.briefing.items) {
      lines.push(`- [${item.kind}] **${item.sessionName}** (\`${item.sessionId}\`, ${item.hostLabel}, \`${item.cwd || "-"}\`): ${item.summary}`);
    }
  }

  const projectSessions = input.sessions.filter((session) => !isFoxWorkspacePath(session.cwd));
  lines.push("", "## Recent Workspace Sessions", "");
  if (projectSessions.length === 0) {
    lines.push("- No recent project sessions found.");
  } else {
    const sorted = [...projectSessions]
      .sort((a, b) => Date.parse(b.lastMessageAt ?? b.modified ?? b.created) - Date.parse(a.lastMessageAt ?? a.modified ?? a.created))
      .slice(0, 15);
    for (const session of sorted) {
      lines.push(`- **${summarizeSessionTitle(session)}** (\`${session.id}\`, host \`${session.hostId ?? LOCAL_HOST_ID}\`, \`${session.cwd}\`) · ${session.modified}`);
    }
  }

  if ((input.activeWorkers ?? []).length > 0) {
    lines.push("", "## Active Project Workers", "");
    for (const w of (input.activeWorkers ?? []).slice(0, 20)) {
      const emp = w.employeeSlug ? ` (@${w.employeeSlug})` : "";
      lines.push(`- **${w.projectName}**${emp} [\`${w.lane}\`] · \`${w.status}\` · \`${w.sessionId}\` · ${w.isWorktree && w.branch ? `branch \`${w.branch}\`` : `\`${w.cwd}\``}`);
    }
  }

  lines.push("");
  const health = input.memoryHealth;
  if (
    health
    && (
      health.newHighSignalSinceLastDistill >= 15
      || health.duplicateClusterCount >= 5
      || health.noiseTranscriptCount >= 20
      || health.fragmentBankEntryCount >= 20
    )
  ) {
    lines.push(
      "## Memory Health & Distillation",
      "",
      `- **Pending Review**: ${health.newHighSignalSinceLastDistill} new high-signal memory entry/entries, ${health.duplicateClusterCount} duplicate cluster(s), ${health.noiseTranscriptCount} noisy/oversized transcript(s), ${health.fragmentBankEntryCount} fragmented tmp/misc bank entry/entries across ${health.totalBanks} bank(s). Run the \`memory-distill\` workflow when ready.`,
      "",
    );
  }
  return lines.join("\n");
}

function resolveWorkspaceName(project: ManagedProject): string {
  const alias = project.alias?.trim();
  if (alias) return alias;
  if (project.name?.trim()) return project.name.trim();
  return basename(project.path) || project.path;
}

export interface SyncFoxWorkspaceDeps {
  now?: () => Date;
  listProjects?: () => Promise<ManagedProject[]>;
  listHosts?: () => Array<{ id: string; label: string; status: string }>;
  getAgentToolsEnabled?: () => boolean;
  collectBriefing?: () => Promise<FoxBriefingSnapshot>;
  listSessions?: () => Promise<SessionInfo[]>;
  collectMemoryHealth?: () => OmpMemoryDistillHealthSummary | null;
  allowRoot?: (dir: string) => void;
}

/**
 * Provision `~/.omp/agent/omp-web/fox/`, initialize `MEMORY.md` if absent,
 * authorize its file root, and sync live `AGENTS.md` + `BRIEFING.md`.
 */
export async function syncFoxWorkspaceContext(deps?: SyncFoxWorkspaceDeps): Promise<FoxWorkspaceInfo> {
  const foxDir = getFoxWorkspaceDir();
  const memory = ensureFoxMemoryFile();
  (deps?.allowRoot ?? allowFileRoot)(foxDir);

  const nowIso = (deps?.now?.() ?? new Date()).toISOString();

  let rawHosts: Array<{ id: string; label: string; status: string }> = [];
  try {
    rawHosts = deps?.listHosts ? deps.listHosts() : hostsSnapshot().hosts.map((h) => ({ id: h.id, label: h.label, status: h.status }));
  } catch {
    rawHosts = [{ id: LOCAL_HOST_ID, label: DEFAULT_LOCAL_LABEL, status: "online" }];
  }

  const hostLabels = new Map<string, string>();
  const hosts: FoxAgentsHostEntry[] = rawHosts.map((host) => {
    const label = host.id === LOCAL_HOST_ID && !host.label ? DEFAULT_LOCAL_LABEL : (host.label || host.id);
    hostLabels.set(host.id, label);
    return {
      id: host.id,
      label,
      online: isLinkUp(host.status as Parameters<typeof isLinkUp>[0]),
    };
  });

  let projects: ManagedProject[] = [];
  try {
    projects = deps?.listProjects ? await deps.listProjects() : await listProjectsAllHosts();
  } catch {
    projects = [];
  }

  const workspaces: FoxAgentsWorkspaceEntry[] = projects
    .filter((project) => Boolean(project.poolId) || !isFoxWorkspacePath(project.path))
    .map((project) => {
      const hostId = project.hostId ?? LOCAL_HOST_ID;
      const hostLabel = project.poolId ? "Cluster" : (hostLabels.get(hostId) ?? hostId);
      return {
        name: resolveWorkspaceName(project),
        path: project.poolId ? `pool:${project.poolId}/${project.projectId}` : project.path,
        hostLabel,
        advisor: project.launchConfig?.advisor === true,
      };
    });

  let agentToolsEnabled = false;
  try {
    agentToolsEnabled = deps?.getAgentToolsEnabled
      ? deps.getAgentToolsEnabled()
      : readWebServerSettingsFromDisk().agentToolsEnabled;
  } catch {
    agentToolsEnabled = false;
  }

  let briefing: FoxBriefingSnapshot;
  try {
    briefing = deps?.collectBriefing ? await deps.collectBriefing() : await buildServerFoxBriefing();
  } catch {
    briefing = {
      generatedAt: Date.now(),
      partial: false,
      offlineHosts: [],
      hosts: hosts.map((host) => ({
        hostId: host.id,
        label: host.label,
        status: host.online ? "online" : "offline",
        online: host.online,
        sessionCount: 0,
      })),
      counts: {
        totalSessions: 0,
        running: 0,
        awaitingInput: 0,
        deliverables: 0,
        errors: 0,
        suppressedTransientErrors: 0,
      },
      items: [],
    };
  }

  let sessions: SessionInfo[] = [];
  try {
    sessions = deps?.listSessions ? await deps.listSessions() : await listSessionsAllHosts();
  } catch {
    sessions = [];
  }

  let memoryHealth: OmpMemoryDistillHealthSummary | null = null;
  try {
    memoryHealth = deps?.collectMemoryHealth ? deps.collectMemoryHealth() : summarizeMemoryDistillationStatus();
  } catch {
    memoryHealth = null;
  }

  let activeWorkers: FoxProjectWorkerBinding[] = [];
  let unreadInboxCount = 0;
  let employees: FoxRosterProfile[] = [];
  try {
    const foxState = loadFoxPersistedState();
    activeWorkers = foxState.projectWorkers.filter((w) => w.status !== "archived");
    unreadInboxCount = foxState.inbox.filter((ev) => !ev.read).length;
    employees = foxState.roster.profiles;
  } catch {
    activeWorkers = [];
    unreadInboxCount = 0;
    employees = [];
  }

  const agentsContent = renderFoxAgentsMarkdown({
    workspaces,
    hosts,
    agentToolsEnabled,
    updatedAtIso: nowIso,
    activeWorkers,
    unreadInboxCount,
    employees,
  });
  const briefingContent = renderFoxBriefingMarkdown({
    briefing,
    workspaces,
    sessions,
    updatedAtIso: nowIso,
    memoryHealth,
    activeWorkers,
    unreadInboxCount,
  });

  writeFileAtomic(getFoxAgentsPath(), agentsContent, 0o600);
  writeFileAtomic(getFoxBriefingPath(), briefingContent, 0o600);
  writeFileAtomic(getFoxDistillSkillPath(), renderFoxMemoryDistillSkillMarkdown(), 0o600);

  return {
    cwd: foxDir,
    hostId: LOCAL_HOST_ID,
    workspaceCount: workspaces.length,
    onlineHostCount: hosts.filter((h) => h.online).length,
    agentToolsEnabled,
    memoryPath: memory.path,
    memoryUpdatedAt: memory.updatedAt,
  };
}
