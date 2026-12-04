import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import {
  createFoxRoutine,
  deleteFoxRoutine,
  executeFoxRoutine,
  listFoxRoutines,
  updateFoxRoutine,
} from "@/lib/fox/store";
import type { FoxRoutineTemplateId, FoxRoutineTrigger } from "@/lib/fox/types";
import { isRecord } from "@/lib/type-guards";

function parseTemplate(value: unknown): FoxRoutineTemplateId {
  if (
    value === "morning_digest"
    || value === "stalled_worker_watch"
    || value === "post_merge_ci_check"
    || value === "memory_distill_watch"
    || value === "custom"
  ) {
    return value;
  }
  return "custom";
}

function parseTrigger(value: unknown): FoxRoutineTrigger | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "schedule" && typeof value.timeOfDay === "string") {
    return {
      kind: "schedule",
      timeOfDay: value.timeOfDay,
      ...(typeof value.weekdaysOnly === "boolean" ? { weekdaysOnly: value.weekdaysOnly } : {}),
    };
  }
  if (value.kind === "on_return" && typeof value.minAwayMinutes === "number") {
    return { kind: "on_return", minAwayMinutes: value.minAwayMinutes };
  }
  if (value.kind === "event" && (value.event === "worker_stalled" || value.event === "repo_changed")) {
    return { kind: "event", event: value.event };
  }
  return undefined;
}

export async function GET() {
  try {
    return Response.json({ routines: listFoxRoutines() }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    if (body.action === "run") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id) {
        return Response.json(
          { error: "Routine id is required.", code: "invalid_routine_id" },
          { status: 400, headers: FOX_NO_STORE_HEADERS },
        );
      }
      const outcome = await executeFoxRoutine(id, { manual: body.manual !== false });
      return Response.json(outcome, { headers: FOX_NO_STORE_HEADERS });
    }

    const routine = createFoxRoutine({
      name: typeof body.name === "string" ? body.name : "",
      instruction: typeof body.instruction === "string" ? body.instruction : "",
      template: parseTemplate(body.template),
      trigger: parseTrigger(body.trigger),
      enabled: body.enabled !== false,
    });
    return Response.json({ routine }, { status: 201, headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) {
      return Response.json(
        { error: "Routine id is required.", code: "invalid_routine_id" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }
    const trigger = parseTrigger(body.trigger);
    const routine = updateFoxRoutine(id, {
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(typeof body.instruction === "string" ? { instruction: body.instruction } : {}),
      ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
      ...(trigger ? { trigger } : {}),
    });
    return Response.json({ routine }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const id = new URL(request.url).searchParams.get("id")?.trim();
    if (!id) {
      return Response.json(
        { error: "Routine id query parameter is required.", code: "invalid_routine_id" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }
    const deleted = deleteFoxRoutine(id);
    if (!deleted) {
      return Response.json(
        { error: `Routine not found: ${id}`, code: "routine_not_found" },
        { status: 404, headers: FOX_NO_STORE_HEADERS },
      );
    }
    return Response.json({ ok: true, id }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
