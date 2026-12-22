import { summarizeMemoryDistillationStatus, type OmpMemoryDistillHealthSummary } from "../omp/memory-distill";
import { buildServerFoxBriefing } from "./briefing";
import type {
  FoxAttentionSettings,
  FoxBriefingSnapshot,
  FoxQuietHoursConfig,
  FoxRosterConfig,
  FoxRoutineRecord,
  FoxRoutineRunResult,
} from "./types";

const CLOCK_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function defaultFoxRoutines(now = Date.now()): FoxRoutineRecord[] {
  return [
    {
      id: "routine-morning-digest",
      template: "morning_digest",
      name: "Morning & Return Digest",
      instruction: "Summarize deliverables, waiting prompts, and non-transient errors across online hosts.",
      enabled: true,
      tier: "tier1_readonly",
      trigger: { kind: "on_return", minAwayMinutes: 60 },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "routine-stalled-watch",
      template: "stalled_worker_watch",
      name: "Stalled Worker Watch",
      instruction: "Surface idle workers that stopped with incomplete todo steps or pending asks (read-only).",
      enabled: true,
      tier: "tier1_readonly",
      trigger: { kind: "event", event: "worker_stalled" },
      employeeId: "fox-ops",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "routine-post-merge-ci",
      template: "post_merge_ci_check",
      name: "Post-Merge & Evidence Drift Watch",
      instruction: "Remind when Git HEAD changes invalidate existing verification evidence.",
      enabled: false,
      tier: "tier1_readonly",
      trigger: { kind: "event", event: "repo_changed" },
      employeeId: "fox-reviewer",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "routine-memory-distill-watch",
      template: "memory_distill_watch",
      name: "Memory Health & Skill Distillation Watch",
      instruction: "Read-only scan of Mnemopi banks for new skill/preference signals, duplicates, noisy transcripts, and fragmented tmp entries.",
      enabled: false,
      tier: "tier1_readonly",
      trigger: { kind: "schedule", timeOfDay: "10:00", weekdaysOnly: true },
      createdAt: now,
      updatedAt: now,
    },
  ];
}

export function defaultFoxAttentionSettings(): FoxAttentionSettings {
  return {
    dailyProactiveCap: 3,
    transientRetryCap: 3,
    quietHours: {
      enabled: false,
      start: "22:00",
      end: "08:00",
    },
    quietHoursNeverBlockMissions: true,
  };
}

export function defaultFoxRosterConfig(): FoxRosterConfig {
  return {
    multiPersonaEnabled: false,
    profiles: [
      {
        id: "fox-coordinator",
        name: "Primary FOX",
        role: "Cross-workspace engineering coordinator",
        persona: { slug: "fox", accentToken: "--accent", avatarVariant: "fox" },
        defaultReadOnly: true,
        enabled: true,
        builtIn: true,
        category: "custom",
        instructions: "Coordinate projects, hire and route tasks to specialized AI employees, and synthesize async completions cleanly.",
        memoryBank: "default",
      },
      {
        id: "fox-reviewer",
        name: "Code Reviewer",
        role: "Diff audit, invariant checks & evidence review",
        persona: { slug: "reviewer", accentToken: "--status-success", avatarVariant: "shield" },
        defaultReadOnly: true,
        enabled: false,
        builtIn: true,
        category: "review",
        instructions: "Audit diffs rigorously for correctness regressions, race conditions, boundary bugs, security flaws, and test coverage gaps without modifying workspace files.",
        boundSkills: ["code-review-rigor"],
        memoryBank: "employee:reviewer",
      },
      {
        id: "fox-ops",
        name: "Node Watch",
        role: "Multi-host health, CI & stalled-worker diagnostics",
        persona: { slug: "ops", accentToken: "--status-renamed", avatarVariant: "pulse" },
        defaultReadOnly: true,
        enabled: false,
        builtIn: true,
        category: "ops",
        instructions: "Diagnose service health, CI breaks, proxy/tunnel instability, and stalled background workers systematically from logs and metrics.",
        boundSkills: ["systematic-debugging"],
        memoryBank: "employee:ops",
      },
    ],
  };
}

export function localDateKey(now = new Date()): string {
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isValidClockTime(value: string): boolean {
  return CLOCK_TIME_RE.test(value.trim());
}

function clockMinutes(value: string): number | null {
  const match = CLOCK_TIME_RE.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours * 60 + minutes;
}

/**
 * Determine whether local wall-clock time falls inside Quiet Hours.
 * Supports overnight intervals (`22:00` -> `08:00`) and same-day windows (`13:00` -> `14:30`).
 */
export function isWithinQuietHours(quietHours: FoxQuietHoursConfig, now = new Date()): boolean {
  if (!quietHours.enabled) return false;
  const start = clockMinutes(quietHours.start);
  const end = clockMinutes(quietHours.end);
  if (start === null || end === null || start === end) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  if (start < end) {
    return current >= start && current < end;
  }
  return current >= start || current < end;
}

/**
 * Separate proactive Routine throttling from already-authorized Mission workflows:
 * Quiet Hours & daily caps NEVER pause, suppress, or interfere with `authorized_mission`.
 */
export function evaluateAttentionDecision(input: {
  attention: FoxAttentionSettings;
  sentToday: number;
  source: "routine" | "authorized_mission";
  now?: Date;
}): { allowDelivery: boolean; reason: "ok" | "quiet_hours" | "daily_cap" | "mission_exempt" } {
  if (input.source === "authorized_mission") {
    return { allowDelivery: true, reason: "mission_exempt" };
  }
  if (isWithinQuietHours(input.attention.quietHours, input.now)) {
    return { allowDelivery: false, reason: "quiet_hours" };
  }
  if (input.sentToday >= Math.max(0, Math.floor(input.attention.dailyProactiveCap))) {
    return { allowDelivery: false, reason: "daily_cap" };
  }
  return { allowDelivery: true, reason: "ok" };
}

function summarizeBriefingForRoutine(
  routine: FoxRoutineRecord,
  snapshot: FoxBriefingSnapshot,
): { summary: string; findingsCount: number } {
  const onlineHosts = snapshot.hosts.filter((h) => h.online).length;
  const partialNote = snapshot.partial ? ` (${snapshot.offlineHosts.length} host offline)` : "";

  if (routine.template === "stalled_worker_watch") {
    const flagged = snapshot.counts.awaitingInput + snapshot.counts.errors;
    return {
      findingsCount: flagged,
      summary: flagged > 0
        ? `Stalled/attention check: ${snapshot.counts.awaitingInput} waiting input, ${snapshot.counts.errors} error(s)${partialNote}.`
        : `No stalled workers or pending escalations across ${onlineHosts} online host(s)${partialNote}.`,
    };
  }

  if (routine.template === "post_merge_ci_check") {
    const checksCount = snapshot.counts.deliverables + snapshot.counts.errors;
    return {
      findingsCount: checksCount,
      summary: checksCount > 0
        ? `Verification scan: ${snapshot.counts.deliverables} ready deliverable(s), ${snapshot.counts.errors} error(s)${partialNote}.`
        : `All workspaces clean across ${onlineHosts} online host(s)${partialNote}.`,
    };
  }

  const totalFindings = snapshot.counts.deliverables + snapshot.counts.awaitingInput + snapshot.counts.errors;
  return {
    findingsCount: totalFindings,
    summary: totalFindings > 0
      ? `Read-only digest (${onlineHosts} host(s)): ${snapshot.counts.deliverables} ready, ${snapshot.counts.awaitingInput} waiting, ${snapshot.counts.errors} error(s)${partialNote}.`
      : `All clear across ${onlineHosts} online host(s)${partialNote}.`,
  };
}

function summarizeMemoryHealthForRoutine(health: OmpMemoryDistillHealthSummary): { summary: string; findingsCount: number } {
  const issues = health.duplicateClusterCount + health.noiseTranscriptCount;
  const findingsCount = health.newHighSignalSinceLastDistill + issues;
  if (findingsCount === 0 && health.fragmentBankEntryCount === 0) {
    return {
      findingsCount: 0,
      summary: `Mnemopi memory clean across ${health.totalBanks} bank(s).`,
    };
  }
  return {
    findingsCount,
    summary: `Memory watch (${health.totalBanks} bank(s)): ${health.newHighSignalSinceLastDistill} new high-signal, ${health.duplicateClusterCount} duplicate cluster(s), ${health.noiseTranscriptCount} noisy transcript(s), ${health.fragmentBankEntryCount} fragmented tmp entry/entries.`,
  };
}

/**
 * Execute an unattended or manual FOX Routine strictly inside Tier 1 Read-Only boundaries.
 * Zero file writes, zero command side effects, zero worker dispatch, zero quota charge on retries.
 */
export async function executeReadOnlyRoutineScan(input: {
  routine: FoxRoutineRecord;
  attention: FoxAttentionSettings;
  sentToday: number;
  manual?: boolean;
  now?: Date;
  collectBriefing?: () => Promise<FoxBriefingSnapshot>;
  collectMemoryHealth?: () => OmpMemoryDistillHealthSummary;
}): Promise<{
  result: FoxRoutineRunResult;
  consumedQuota: boolean;
  suppressedReason?: "quiet_hours" | "daily_cap";
  transientRetriesUsed: number;
}> {
  const executedAt = (input.now ?? new Date()).getTime();
  const cap = Math.max(0, Math.floor(input.attention.dailyProactiveCap));

  if (!input.manual) {
    const decision = evaluateAttentionDecision({
      attention: input.attention,
      sentToday: input.sentToday,
      source: "routine",
      now: input.now,
    });
    if (!decision.allowDelivery && (decision.reason === "quiet_hours" || decision.reason === "daily_cap")) {
      return {
        consumedQuota: false,
        suppressedReason: decision.reason,
        transientRetriesUsed: 0,
        result: {
          routineId: input.routine.id,
          executedAt,
          status: decision.reason === "quiet_hours" ? "suppressed_quiet" : "suppressed_budget",
          tierEnforced: "tier1_readonly",
          summary: decision.reason === "quiet_hours"
            ? "Suppressed during Quiet Hours (authorized Missions remain unaffected)."
            : "Suppressed after reaching daily proactive notification cap.",
          findingsCount: 0,
          authorizedMissionsUntouched: true,
          proactiveQuotaUsedToday: input.sentToday,
          proactiveQuotaCap: cap,
        },
      };
    }
  }

  const maxRetries = Math.max(0, Math.min(5, Math.floor(input.attention.transientRetryCap)));
  const collect = input.collectBriefing ?? buildServerFoxBriefing;
  const collectHealth = input.collectMemoryHealth ?? summarizeMemoryDistillationStatus;
  let lastError = "Routine read-only scan failed";

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const { summary, findingsCount } = input.routine.template === "memory_distill_watch"
        ? summarizeMemoryHealthForRoutine(collectHealth())
        : summarizeBriefingForRoutine(input.routine, await collect());
      const consumedQuota = !input.manual;
      return {
        consumedQuota,
        transientRetriesUsed: attempt,
        result: {
          routineId: input.routine.id,
          executedAt,
          status: "ok",
          tierEnforced: "tier1_readonly",
          summary,
          findingsCount,
          authorizedMissionsUntouched: true,
          proactiveQuotaUsedToday: consumedQuota ? input.sentToday + 1 : input.sentToday,
          proactiveQuotaCap: cap,
        },
      };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  return {
    consumedQuota: false,
    transientRetriesUsed: maxRetries,
    result: {
      routineId: input.routine.id,
      executedAt,
      status: "error",
      tierEnforced: "tier1_readonly",
      summary: lastError,
      findingsCount: 0,
      authorizedMissionsUntouched: true,
      proactiveQuotaUsedToday: input.sentToday,
      proactiveQuotaCap: cap,
    },
  };
}
