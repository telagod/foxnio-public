import { notifyRunningChange } from "../rpc-manager";
import { localDateKey } from "./routines";
import { appendFoxInboxEvent, executeFoxRoutine, listFoxEmployees, listFoxRoutines } from "./store";
import type { FoxRoutineRecord } from "./types";

const SCHEDULER_INTERVAL_MS = 60_000;
const TRIGGER_WINDOW_MINUTES = 5;

declare global {
  var __foxRoutineScheduler: { timer: ReturnType<typeof setInterval>; running: boolean } | undefined;
}

/**
 * Determine whether a scheduled Tier 1 FOX Routine is due to execute at `now`.
 * Honors enabled flag, weekdaysOnly, local clock window, and once-per-day dedupe.
 */
export function shouldTriggerScheduledRoutine(routine: FoxRoutineRecord, now = new Date()): boolean {
  if (!routine.enabled || routine.trigger.kind !== "schedule") return false;
  if (routine.trigger.weekdaysOnly) {
    const day = now.getDay();
    if (day === 0 || day === 6) return false;
  }

  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(routine.trigger.timeOfDay.trim());
  if (!match) return false;

  const targetMinutes = Number(match[1]) * 60 + Number(match[2]);
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  if (currentMinutes < targetMinutes || currentMinutes >= targetMinutes + TRIGGER_WINDOW_MINUTES) {
    return false;
  }

  if (typeof routine.lastRunAt === "number" && Number.isFinite(routine.lastRunAt)) {
    if (localDateKey(new Date(routine.lastRunAt)) === localDateKey(now)) {
      return false;
    }
  }
  return true;
}

export async function runDueFoxRoutines(now = new Date()): Promise<number> {
  const routines = listFoxRoutines();
  let executed = 0;

  for (const routine of routines) {
    if (!shouldTriggerScheduledRoutine(routine, now)) continue;
    try {
      const outcome = await executeFoxRoutine(routine.id, { manual: false, now });
      executed += 1;
      if (outcome.result.status === "ok" && outcome.result.findingsCount > 0) {
        const owner = routine.employeeId
          ? listFoxEmployees().find((e) => e.id === routine.employeeId)
          : undefined;
        appendFoxInboxEvent({
          kind: "routine",
          title: owner ? `@${owner.persona.slug} · ${routine.name}` : routine.name,
          summary: outcome.result.summary,
          ...(owner
            ? {
                employeeId: owner.id,
                employeeName: owner.name,
                employeeSlug: owner.persona.slug,
              }
            : {}),
        });
        notifyRunningChange({ refreshSessionList: true });
      }
    } catch {
      // Routine retries are bounded inside executeFoxRoutine; keep loop resilient
    }
  }

  return executed;
}

export function startFoxRoutineScheduler(): void {
  if (process.env.NODE_ENV === "test") return;
  if (globalThis.__foxRoutineScheduler) return;

  const state = {
    running: false,
    timer: setInterval(() => {
      if (state.running) return;
      state.running = true;
      void runDueFoxRoutines().finally(() => {
        state.running = false;
      });
    }, SCHEDULER_INTERVAL_MS),
  };
  state.timer.unref?.();
  globalThis.__foxRoutineScheduler = state;
}

export function stopFoxRoutineScheduler(): void {
  const state = globalThis.__foxRoutineScheduler;
  if (!state) return;
  clearInterval(state.timer);
  globalThis.__foxRoutineScheduler = undefined;
}
