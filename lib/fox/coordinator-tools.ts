import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type { AgentToolContext, AgentToolSessionOps } from "../agent-tools";
import { formatSessionOriginHeader, type MessageOrigin } from "../message-origin";
import type { HostToolDefinition } from "../pi-types";
import type { ManagedProject } from "../types";
import { isRecord } from "../type-guards";
import { comparableProjectPath } from "../comparable-path";
import { LOCAL_HOST_ID } from "../hosts/registry";
import { resolveProject } from "../worktree";
import { canonicalizePhysicalPath, evaluateFoxActionPolicy, type ActiveMutatingWriter } from "./policy";
import {
  archiveFoxProjectWorker,
  findActiveFoxProjectWorker,
  findFoxProjectWorkerBySession,
  listFoxInbox,
  listFoxProjectWorkers,
  loadFoxPersistedState,
  markFoxInboxRead,
  updateFoxProjectWorker,
  upsertFoxProjectWorker,
} from "./store";
import type { FoxProjectWorkerBinding } from "./types";
import {
  cleanupFoxWorkerWorktree,
  inspectFoxWorkerDiff,
  mergeFoxWorkerWorktree,
} from "./worktree-ops";

export const FOX_COORDINATOR_READ_TOOL_NAMES = new Set(["fox_project_status", "fox_inbox"]);
export const FOX_COORDINATOR_WRITE_TOOL_NAMES = new Set(["fox_dispatch", "fox_worktree_action"]);
export const FOX_COORDINATOR_TOOL_NAMES = new Set([
  ...FOX_COORDINATOR_READ_TOOL_NAMES,
  ...FOX_COORDINATOR_WRITE_TOOL_NAMES,
]);

export const FOX_COORDINATOR_READ_TOOL_DEFINITIONS: HostToolDefinition[] = [
  {
    name: "fox_project_status",
    description:
      "Read-only overview of all managed workspaces, read-only lock status, active per-project FOX workers (session IDs, isolated Git worktrees/branches, running/idle/needs_input state, changed files), and unread inbox count. Call this to orient across projects or recover routing after context compaction.",
    parameters: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Optional project name, alias, or directory path to filter.",
        },
        includeArchived: {
          type: "boolean",
          description: "Include archived project workers (defaults to false).",
        },
      },
    },
  },
  {
    name: "fox_inbox",
    description:
      "Read asynchronous completion reports, pending input escalations, errors, and scheduled routine findings pushed by background project workers so Primary FOX stays non-blocking across multiple projects.",
    parameters: {
      type: "object",
      properties: {
        unreadOnly: {
          type: "boolean",
          description: "Only return unread inbox events (defaults to false).",
        },
        project: {
          type: "string",
          description: "Optional project name, alias, or directory path to filter.",
        },
        limit: {
          type: "number",
          description: "Maximum inbox items to return (1-60, defaults to 20).",
        },
        markRead: {
          type: "boolean",
          description: "Mark the returned inbox items as read (defaults to false).",
        },
      },
    },
  },
];

export const FOX_COORDINATOR_WRITE_TOOL_DEFINITIONS: HostToolDefinition[] = [
  {
    name: "fox_dispatch",
    description:
      "Route a task to a target project's persistent isolated worker (creating an isolated Git worktree by default on Git repos, or reusing the project's active lane worker for follow-ups in continuous conversation). Non-blocking by default so you can manage multiple projects simultaneously.",
    parameters: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Target project name, alias, or workspace path from Managed Workspaces.",
        },
        task: {
          type: "string",
          description: "Self-contained goal, instruction, or follow-up feedback for the project worker.",
        },
        lane: {
          type: "string",
          description: "Optional parallel task lane name (e.g. 'auth', 'tests'). Defaults to 'default'.",
        },
        strategy: {
          type: "string",
          enum: ["reuse", "new_worktree", "direct"],
          description:
            "'reuse' (default) continues the existing worker for (project, lane) or spawns a new isolated worktree worker; 'new_worktree' forces a fresh parallel worktree lane; 'direct' runs in main checkout (guarded by single-writer exclusion).",
        },
        readOnly: {
          type: "boolean",
          description: "Set true for strictly read-only inspection/diagnosis (allowed even on read-only locked workspaces).",
        },
        branch: {
          type: "string",
          description: "Optional explicit branch name when creating a new isolated worktree.",
        },
        host: {
          type: "string",
          description: "Optional target host id or label.",
        },
        model: {
          type: "string",
          description: "Optional model override as 'provider/modelId'.",
        },
        wait: {
          type: "boolean",
          description: "Wait synchronously for completion (defaults to false; keep false when coordinating multiple projects).",
        },
        waitTimeoutMs: {
          type: "number",
          description: "Sync wait timeout in ms when wait=true (max 180000).",
        },
      },
      required: ["project", "task"],
    },
  },
  {
    name: "fox_worktree_action",
    description:
      "Inspect diff, guarded-merge a clean committed worktree branch into main checkout, clean up an idle worktree, or archive a project worker.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["diff", "merge", "cleanup", "archive"],
          description: "Lifecycle operation on a tracked project worker.",
        },
        workerId: {
          type: "string",
          description: "Worker ID or worker sessionId (omit if specifying project + optional lane).",
        },
        project: {
          type: "string",
          description: "Project name, alias, or path (when workerId is omitted).",
        },
        lane: {
          type: "string",
          description: "Worker lane name (defaults to 'default').",
        },
        force: {
          type: "boolean",
          description: "Force cleanup of a dirty worktree (only when user confirms discarding uncommitted changes).",
        },
      },
      required: ["action"],
    },
  },
];

export interface FoxCoordinatorDeps {
  ops: AgentToolSessionOps;
  listProjects: () => Promise<ManagedProject[]>;
  isSessionRunning: (sessionId: string) => boolean;
  isSessionAwaitingInput?: (sessionId: string) => boolean;
  waitForSessionTurn?: (sessionId: string, timeoutMs: number) => Promise<string | null>;
  syncWorkspace?: () => Promise<void>;
  isGitRepo?: (projectRoot: string) => Promise<boolean>;
}

const MAX_WAIT_TIMEOUT_MS = 180_000;
const DEFAULT_WAIT_TIMEOUT_MS = 60_000;
const MAX_TASK_CHARS = 100_000;

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("FOX coordinator tool arguments must be an object.");
  return value;
}

function optionalString(args: Record<string, unknown>, field: string): string | undefined {
  const value = args[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`FOX tool argument "${field}" must be a non-empty string when provided.`);
  }
  return value.trim();
}

function requiredString(args: Record<string, unknown>, field: string): string {
  const value = optionalString(args, field);
  if (!value) throw new Error(`FOX tool argument "${field}" is required.`);
  return value;
}

function sanitizeSlug(raw: string, fallback: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return slug || fallback;
}

function projectLabel(project: ManagedProject): string {
  return project.alias?.trim() || project.name?.trim() || basename(project.path) || project.path;
}

function parseModel(args: Record<string, unknown>): { provider?: string; modelId?: string } {
  const model = optionalString(args, "model");
  if (!model) return {};
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) {
    throw new Error('Argument "model" must use "provider/modelId" format.');
  }
  return { provider: model.slice(0, slash), modelId: model.slice(slash + 1) };
}

export interface ResolvedFoxProject {
  projectRoot: string;
  projectName: string;
  hostId: string;
}

/**
 * Resolve a natural project reference (alias, name, basename, canonical path,
 * or existing filesystem directory) onto a canonical project target.
 */
export async function resolveFoxProjectTarget(
  query: string,
  projects: ManagedProject[],
  defaultHostId = LOCAL_HOST_ID,
): Promise<ResolvedFoxProject> {
  const trimmed = query.trim();
  if (!trimmed) throw new Error('Argument "project" must not be empty.');

  const lower = trimmed.toLowerCase();
  const queryCanonical = isAbsolute(trimmed) ? comparableProjectPath(canonicalizePhysicalPath(trimmed)) : null;

  if (queryCanonical) {
    const exactPath = projects.find(
      (p) => !p.poolId && comparableProjectPath(canonicalizePhysicalPath(p.path)) === queryCanonical,
    );
    if (exactPath) {
      return {
        projectRoot: canonicalizePhysicalPath(exactPath.path),
        projectName: projectLabel(exactPath),
        hostId: exactPath.hostId ?? defaultHostId,
      };
    }
  }

  const exactLabelMatches = projects.filter((p) => {
    const candidates = [p.alias?.trim(), p.name?.trim(), basename(p.path)].filter((c): c is string => Boolean(c));
    return candidates.some((c) => c.toLowerCase() === lower);
  });
  if (exactLabelMatches.length === 1) {
    const match = exactLabelMatches[0];
    return {
      projectRoot: canonicalizePhysicalPath(match.path),
      projectName: projectLabel(match),
      hostId: match.hostId ?? defaultHostId,
    };
  }
  if (exactLabelMatches.length > 1) {
    throw new Error(
      `Project reference "${trimmed}" matches multiple workspaces: ${exactLabelMatches.map((p) => `${projectLabel(p)} (${p.path})`).join(", ")}. Pass the exact path.`,
    );
  }

  const partialMatches = projects.filter((p) => {
    const haystack = `${p.alias ?? ""}\n${p.name ?? ""}\n${p.path}`.toLowerCase();
    return haystack.includes(lower);
  });
  if (partialMatches.length === 1) {
    const match = partialMatches[0];
    return {
      projectRoot: canonicalizePhysicalPath(match.path),
      projectName: projectLabel(match),
      hostId: match.hostId ?? defaultHostId,
    };
  }
  if (partialMatches.length > 1) {
    throw new Error(
      `Project reference "${trimmed}" is ambiguous (${partialMatches.map((p) => `${projectLabel(p)} — ${p.path}`).join(", ")}). Pass a clearer name or exact path.`,
    );
  }

  if (isAbsolute(trimmed) && existsSync(trimmed)) {
    const resolved = await resolveProject(trimmed).catch(() => null);
    const root = canonicalizePhysicalPath(resolved?.projectRoot ?? trimmed);
    return {
      projectRoot: root,
      projectName: basename(root) || root,
      hostId: defaultHostId,
    };
  }

  const available = projects.map((p) => `${projectLabel(p)} (${p.path})`).join(", ");
  throw new Error(
    `Unknown project "${trimmed}".${available ? ` Known workspaces: ${available}.` : " No managed workspaces are registered."}`,
  );
}

async function detectGitRepoDefault(projectRoot: string): Promise<boolean> {
  if (!existsSync(projectRoot)) return false;
  if (existsSync(join(projectRoot, ".git"))) return true;
  try {
    const info = await resolveProject(projectRoot);
    return info.isTopLevel && (info.branch !== null || info.isWorktree);
  } catch {
    return false;
  }
}

function buildFoxOrigin(
  ctx: AgentToolContext,
  tool: "new_session" | "send_to_session",
  delivery: "prompt" | "steer" | "followUp",
): MessageOrigin {
  return {
    v: 1,
    kind: "session",
    sentAt: new Date().toISOString(),
    session: {
      id: ctx.sourceSessionId,
      name: ctx.sourceSessionName,
      hostId: ctx.sourceHostId,
      hostLabel: ctx.sourceHostLabel,
      ...(ctx.sourceCwd ? { cwd: ctx.sourceCwd } : {}),
      tool,
      delivery,
    },
  };
}

function resolveWorkerTarget(
  args: Record<string, unknown>,
  projects: ManagedProject[],
  defaultHostId: string,
): Promise<FoxProjectWorkerBinding> {
  return (async () => {
    const workerId = optionalString(args, "workerId");
    if (workerId) {
      const found = findFoxProjectWorkerBySession(workerId);
      if (!found) throw new Error(`FOX worker not found: ${workerId}`);
      return found;
    }
    const projectQuery = optionalString(args, "project");
    if (!projectQuery) {
      throw new Error('Provide either "workerId" or "project" to select a worker.');
    }
    const resolved = await resolveFoxProjectTarget(projectQuery, projects, defaultHostId);
    const lane = optionalString(args, "lane") ?? "default";
    const found = findActiveFoxProjectWorker({
      projectRoot: resolved.projectRoot,
      hostId: resolved.hostId,
      lane,
    });
    if (found) return found;
    const anyLane = listFoxProjectWorkers({ projectRoot: resolved.projectRoot })[0];
    if (!anyLane) {
      throw new Error(`No active FOX worker found for project "${resolved.projectName}" (${resolved.projectRoot}).`);
    }
    return anyLane;
  })();
}

/**
 * Execute high-level FOX Multi-Project Orchestration tools.
 */
export async function executeFoxCoordinatorTool(
  toolName: string,
  args: unknown,
  deps: FoxCoordinatorDeps,
  ctx: AgentToolContext,
): Promise<unknown> {
  if (!FOX_COORDINATOR_TOOL_NAMES.has(toolName)) {
    throw new Error(`Unknown FOX coordinator tool: ${toolName}.`);
  }
  const record = args == null ? {} : asRecord(args);

  if (toolName === "fox_project_status") {
    ctx.guard.checkRate(ctx.sourceSessionId);
    const projects = await deps.listProjects();
    const state = loadFoxPersistedState();
    const projectFilterQuery = optionalString(record, "project");
    const resolvedFilter = projectFilterQuery
      ? await resolveFoxProjectTarget(projectFilterQuery, projects, ctx.sourceHostId)
      : null;

    const workers = listFoxProjectWorkers({
      includeArchived: record.includeArchived === true,
      projectRoot: resolvedFilter?.projectRoot,
    }).map((worker) => {
      const running = deps.isSessionRunning(worker.sessionId);
      const awaitingInput = deps.isSessionAwaitingInput?.(worker.sessionId) ?? false;
      return {
        ...worker,
        running,
        awaitingInput,
        unreadInboxCount: state.inbox.filter(
          (ev) => !ev.read && (ev.workerId === worker.workerId || ev.sessionId === worker.sessionId),
        ).length,
      };
    });

    const workspaces = projects.map((project) => {
      const root = canonicalizePhysicalPath(project.path);
      const hostId = project.hostId ?? LOCAL_HOST_ID;
      const lockCheck = evaluateFoxActionPolicy({
        action: "file_write",
        hostId,
        targetPath: root,
        missionId: null,
        rules: state.rules,
        agentToolsEnabled: ctx.enabled,
        readOnly: false,
      });
      return {
        name: projectLabel(project),
        path: root,
        hostId,
        readOnlyLocked: !lockCheck.allowed && lockCheck.tier === 3 && lockCheck.code === "workspace_read_only_locked",
      };
    });

    return {
      workspaces,
      workers,
      unreadInboxCount: state.inbox.filter((ev) => !ev.read).length,
    };
  }

  if (toolName === "fox_inbox") {
    ctx.guard.checkRate(ctx.sourceSessionId);
    const projects = await deps.listProjects();
    const projectQuery = optionalString(record, "project");
    const resolvedFilter = projectQuery
      ? await resolveFoxProjectTarget(projectQuery, projects, ctx.sourceHostId)
      : null;
    const rawLimit = record.limit;
    if (rawLimit !== undefined && (typeof rawLimit !== "number" || !Number.isFinite(rawLimit))) {
      throw new Error('Argument "limit" must be a finite number.');
    }
    const limit = typeof rawLimit === "number" ? Math.max(1, Math.min(60, Math.floor(rawLimit))) : 20;
    const items = listFoxInbox({
      unreadOnly: record.unreadOnly === true,
      projectRoot: resolvedFilter?.projectRoot,
      limit,
    });
    if (record.markRead === true && items.length > 0) {
      markFoxInboxRead(items.map((item) => item.id));
    }
    const remainingUnread = listFoxInbox({ unreadOnly: true }).length;
    return { items, returnedCount: items.length, unreadCount: remainingUnread };
  }

  if (toolName === "fox_dispatch") {
    ctx.guard.checkRate(ctx.sourceSessionId);
    const depth = ctx.guard.checkChainDepth(ctx.sourceSessionId);

    const projectQuery = requiredString(record, "project");
    const task = requiredString(record, "task");
    if (task.length > MAX_TASK_CHARS) {
      throw new Error(`Argument "task" exceeds ${MAX_TASK_CHARS} characters.`);
    }

    const strategyRaw = optionalString(record, "strategy") ?? "reuse";
    if (strategyRaw !== "reuse" && strategyRaw !== "new_worktree" && strategyRaw !== "direct") {
      throw new Error('Argument "strategy" must be "reuse", "new_worktree", or "direct".');
    }

    const readOnly = record.readOnly === true;
    const explicitLane = optionalString(record, "lane");
    const requestedLane = sanitizeSlug(explicitLane ?? "default", "default");
    const explicitBranch = optionalString(record, "branch");
    const requestedHost = optionalString(record, "host");
    const { provider, modelId } = parseModel(record);

    const wait = record.wait === true;
    const rawTimeout = record.waitTimeoutMs;
    if (rawTimeout !== undefined && (typeof rawTimeout !== "number" || !Number.isFinite(rawTimeout) || rawTimeout <= 0)) {
      throw new Error('Argument "waitTimeoutMs" must be a positive number.');
    }
    const waitTimeoutMs = Math.min(MAX_WAIT_TIMEOUT_MS, Math.floor(rawTimeout ?? DEFAULT_WAIT_TIMEOUT_MS));

    const projects = await deps.listProjects();
    const targetProject = await resolveFoxProjectTarget(projectQuery, projects, ctx.sourceHostId);
    const hosts = deps.ops.listHosts();
    const targetHostLabelOrId = requestedHost ?? targetProject.hostId;
    const resolvedHost = hosts.find(
      (h) =>
        h.id.toLowerCase() === targetHostLabelOrId.toLowerCase()
        || h.label.toLowerCase() === targetHostLabelOrId.toLowerCase(),
    );
    const hostId = resolvedHost?.id ?? targetProject.hostId;

    const state = loadFoxPersistedState();
    const activeWorkers = listFoxProjectWorkers();
    const activeMutatingWriters: ActiveMutatingWriter[] = activeWorkers
      .filter((worker) => !worker.readOnly && deps.isSessionRunning(worker.sessionId))
      .map((worker) => ({
        workerSessionId: worker.sessionId,
        hostId: worker.hostId,
        canonicalDir: canonicalizePhysicalPath(worker.cwd),
      }));

    // Reuse active worker in (projectRoot, hostId, lane) unless caller asked for new_worktree or direct without binding.
    const existingWorker =
      strategyRaw === "reuse"
        ? findActiveFoxProjectWorker({ projectRoot: targetProject.projectRoot, hostId, lane: requestedLane })
        : null;
    const reusable =
      existingWorker && (hostId !== LOCAL_HOST_ID || existsSync(existingWorker.cwd))
        ? existingWorker
        : null;

    if (reusable) {
      const dispatchGate = evaluateFoxActionPolicy({
        action: "dispatch_worker",
        hostId,
        targetPath: reusable.cwd,
        pathAliases: [targetProject.projectRoot],
        missionId: reusable.missionId,
        rules: state.rules,
        agentToolsEnabled: ctx.enabled,
        readOnly,
        mutating: false,
      });
      if (!dispatchGate.allowed && dispatchGate.tier === 3) {
        throw new Error(dispatchGate.reason);
      }
      if (!readOnly) {
        const writeGate = evaluateFoxActionPolicy({
          action: "file_write",
          hostId,
          targetPath: reusable.cwd,
          pathAliases: [targetProject.projectRoot],
          missionId: reusable.missionId,
          rules: state.rules,
          agentToolsEnabled: ctx.enabled,
          readOnly: false,
          mutating: true,
          activeMutatingWriters,
          workerSessionId: reusable.sessionId,
        });
        if (!writeGate.allowed && writeGate.tier === 3) {
          throw new Error(writeGate.reason);
        }
      }

      const isTargetRunning = deps.isSessionRunning(reusable.sessionId);
      const delivery: "prompt" | "followUp" = isTargetRunning ? "followUp" : "prompt";
      const origin = buildFoxOrigin(ctx, "send_to_session", delivery);
      const result = await deps.ops.deliver({
        sessionId: reusable.sessionId,
        message: `${formatSessionOriginHeader(origin)}\n\n${task}`,
        clientMessageId: randomUUID(),
        origin,
        delivery,
        wait,
        waitTimeoutMs,
      });
      ctx.guard.setDepth(reusable.sessionId, depth);
      const updated = updateFoxProjectWorker(reusable.workerId, {
        taskSummary: task,
        status: "running",
      });
      return {
        action: "reused",
        nonBlocking: !wait,
        delivery: result.delivery,
        waited: result.waited,
        responseText: result.responseText,
        worker: updated ?? reusable,
      };
    }

    // Creating a new worker
    const checkGit = deps.isGitRepo ?? detectGitRepoDefault;
    const isGitRepo = hostId === LOCAL_HOST_ID ? await checkGit(targetProject.projectRoot) : false;

    let useWorktree = false;
    if (strategyRaw === "new_worktree") {
      if (hostId !== LOCAL_HOST_ID || !isGitRepo) {
        throw new Error('Strategy "new_worktree" requires a local Git repository.');
      }
      useWorktree = true;
    } else if (strategyRaw === "reuse") {
      useWorktree = !readOnly && hostId === LOCAL_HOST_ID && isGitRepo;
    } else {
      useWorktree = false;
    }

    // Policy check BEFORE spawning or adding a worktree:
    // 1) Always check `dispatch_worker` (enforces `agent_tools_disabled` and dispatch locks even when readOnly=false)
    // 2) Whenever `!readOnly`, also check `file_write` so rules scoped to `file_write` and `single_writer_conflict` apply
    const spawnDispatchGate = evaluateFoxActionPolicy({
      action: "dispatch_worker",
      hostId,
      targetPath: targetProject.projectRoot,
      missionId: null,
      rules: state.rules,
      agentToolsEnabled: ctx.enabled,
      readOnly,
      mutating: false,
    });
    if (!spawnDispatchGate.allowed && spawnDispatchGate.tier === 3) {
      throw new Error(spawnDispatchGate.reason);
    }
    if (!readOnly) {
      const spawnWriteGate = evaluateFoxActionPolicy({
        action: "file_write",
        hostId,
        targetPath: targetProject.projectRoot,
        missionId: null,
        rules: state.rules,
        agentToolsEnabled: ctx.enabled,
        readOnly: false,
        mutating: !useWorktree,
        activeMutatingWriters,
      });
      if (!spawnWriteGate.allowed && spawnWriteGate.tier === 3) {
        if (spawnWriteGate.code === "single_writer_conflict") {
          throw new Error(
            `${spawnWriteGate.reason} Use strategy: "new_worktree" (or pass a distinct lane) so the new worker operates in an isolated Git worktree.`,
          );
        }
        throw new Error(spawnWriteGate.reason);
      }
    }

    // Compute distinct lane if creating an extra parallel worktree without explicit lane name
    let effectiveLane = requestedLane;
    if (
      !explicitLane
      && (strategyRaw === "new_worktree" || findActiveFoxProjectWorker({ projectRoot: targetProject.projectRoot, hostId, lane: effectiveLane }))
    ) {
      effectiveLane = `task-${randomUUID().slice(0, 6)}`;
    }

    const projectSlug = sanitizeSlug(targetProject.projectName, "project");
    const laneSlug = sanitizeSlug(effectiveLane, "task");
    const worktreeBranch = useWorktree
      ? explicitBranch || `fox/${projectSlug}${effectiveLane !== "default" ? `-${laneSlug}` : ""}-${randomUUID().slice(0, 6)}`
      : undefined;
    const workerName = `${targetProject.projectName}${effectiveLane !== "default" ? ` (${effectiveLane})` : ""}`;

    const headerLines = [
      `[FOX Project Worker · Project: ${targetProject.projectName} · Root: ${targetProject.projectRoot}${worktreeBranch ? ` · Isolated Worktree Branch: ${worktreeBranch}` : ""}${readOnly ? " · Mode: READ-ONLY" : ""}]`,
      readOnly
        ? "Work strictly read-only in this turn; do not modify repository files or run mutating commands."
        : useWorktree
          ? "You are operating inside an isolated Git worktree branch. Implement carefully, run targeted tests/checks, and report changed files and verification output clearly."
          : "Report findings, changed files (if any), and verification results clearly.",
    ].join("\n");

    const origin = buildFoxOrigin(ctx, "new_session", "prompt");
    const wrappedPrompt = `${formatSessionOriginHeader(origin)}\n\n${headerLines}\n\n${task}`;

    const created = await deps.ops.createSession(
      {
        cwd: targetProject.projectRoot,
        hostId,
        explicitHost: Boolean(requestedHost),
        shareWorkspace: false,
        ...(useWorktree ? { worktree: true, branch: worktreeBranch } : {}),
        prompt: wrappedPrompt,
        clientMessageId: randomUUID(),
        origin,
        provider,
        modelId,
        name: workerName,
      },
      async (target) => {
        if (target.id === ctx.sourceHostId || (ctx.sourceHostId === LOCAL_HOST_ID && target.allowAgentStart !== false)) {
          return true;
        }
        return ctx.confirm(`Start a project worker on ${target.label} in ${targetProject.projectRoot}?`, {
          kind: "new_session",
          from: {
            id: ctx.sourceSessionId,
            name: ctx.sourceSessionName,
            hostId: ctx.sourceHostId,
            hostLabel: ctx.sourceHostLabel,
            ...(ctx.sourceCwd ? { cwd: ctx.sourceCwd } : {}),
          },
          host: { id: target.id, label: target.label },
          cwd: targetProject.projectRoot,
          name: workerName,
          message: task,
        });
      },
    );

    ctx.guard.setDepth(created.sessionId, depth);
    const parentMission = state.missions.find((m) => m.sessionId === ctx.sourceSessionId);
    const binding = upsertFoxProjectWorker({
      parentSessionId: ctx.sourceSessionId,
      missionId: parentMission?.missionId ?? null,
      projectRoot: targetProject.projectRoot,
      projectName: targetProject.projectName,
      hostId: created.session.hostId,
      lane: effectiveLane,
      sessionId: created.sessionId,
      cwd: created.session.cwd ?? targetProject.projectRoot,
      branch: created.worktreeBranch ?? worktreeBranch ?? null,
      isWorktree: Boolean(useWorktree || created.worktreeBranch),
      readOnly,
      taskSummary: task,
      status: "running",
    });

    void deps.syncWorkspace?.().catch(() => {});

    let waitedResult: { waited: boolean; responseText: string | null } = { waited: false, responseText: null };
    if (wait && deps.waitForSessionTurn) {
      const responseText = await deps.waitForSessionTurn(created.sessionId, waitTimeoutMs);
      waitedResult = { waited: true, responseText };
    }

    return {
      action: "created",
      nonBlocking: !wait,
      ...waitedResult,
      worktreeBranch: binding.branch,
      worker: binding,
    };
  }

  // fox_worktree_action
  ctx.guard.checkRate(ctx.sourceSessionId);
  const action = requiredString(record, "action");
  if (action !== "diff" && action !== "merge" && action !== "cleanup" && action !== "archive") {
    throw new Error('Argument "action" must be "diff", "merge", "cleanup", or "archive".');
  }

  const projects = await deps.listProjects();
  const worker = await resolveWorkerTarget(record, projects, ctx.sourceHostId);

  if (action === "diff") {
    const diff = await inspectFoxWorkerDiff({
      cwd: worker.cwd,
      projectRoot: worker.projectRoot,
      branch: worker.branch,
      isWorktree: worker.isWorktree,
    });
    return { worker, diff };
  }

  if (action === "archive") {
    const archived = archiveFoxProjectWorker(worker.workerId);
    void deps.syncWorkspace?.().catch(() => {});
    return { archived: true, worker: archived ?? worker };
  }

  if (action === "merge") {
    if (!worker.isWorktree || !worker.branch) {
      throw new Error(`Worker "${worker.projectName}" does not use an isolated worktree branch to merge.`);
    }
    const allowed = await ctx.confirm(
      `Merge FOX worker branch "${worker.branch}" (${worker.projectName}) into main checkout ${worker.projectRoot}?`,
    );
    if (!allowed) return { merged: false, declined: true, worker };
    const result = await mergeFoxWorkerWorktree({
      projectRoot: worker.projectRoot,
      worktreePath: worker.cwd,
      branch: worker.branch,
      hostId: worker.hostId,
    });
    if (!result.ok) throw new Error(result.error);
    return { merged: true, ...result, worker };
  }

  // cleanup
  const force = record.force === true;
  const allowed = await ctx.confirm(
    `Remove isolated worktree for ${worker.projectName}${worker.branch ? ` (${worker.branch})` : ""} and archive this worker?`,
  );
  if (!allowed) return { cleaned: false, declined: true, worker };
  const result = await cleanupFoxWorkerWorktree({
    workerIdOrSessionId: worker.workerId,
    force,
    isSessionRunning: deps.isSessionRunning,
  });
  if (!result.ok) throw new Error(result.error);
  void deps.syncWorkspace?.().catch(() => {});
  return { cleaned: true, ...result };
}
