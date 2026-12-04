import {
  applyDistillProposals,
  cancelDistillJob,
  computeDistillQueueSummary,
  dismissDistillProposals,
  getDistillHealthSummary,
  getDistillState,
  readDistillConfig,
  resetDistillReviewedState,
  rollbackDistillBatch,
  setDistillEngineConfig,
  setJudgeModelRole,
  startDistillJob,
  type DistillEngineMode,
} from "@/lib/omp/memory-distill-pipeline";
import type { DistillFocus } from "@/lib/omp/memory-distill";

const VALID_FOCUS = new Set<DistillFocus>(["all", "skills", "skill_audit", "preferences", "prompt_audit", "memory_health"]);

function errorResponse(error: unknown): Response {
  const status =
    typeof error === "object" && error !== null && typeof (error as { statusCode?: unknown }).statusCode === "number"
      ? (error as { statusCode: number }).statusCode
      : 500;
  const message = error instanceof Error ? error.message : String(error);
  return Response.json({ error: message }, { status });
}

export async function GET() {
  try {
    return Response.json(await getDistillState());
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action.trim() : "";

    if (action === "start") {
      const rawFocus = typeof body.focus === "string" ? body.focus.trim() : "all";
      const focus: DistillFocus = VALID_FOCUS.has(rawFocus as DistillFocus) ? (rawFocus as DistillFocus) : "all";
      const since = body.since === "all" ? "all" : "incremental";
      const resetReviewed = body.resetReviewed === true;
      const autoApplyCurate =
        typeof body.autoApplyCurate === "boolean"
          ? body.autoApplyCurate
          : readDistillConfig().autoApplyCurate;
      const { job, runtime, queue } = await startDistillJob({ focus, since, resetReviewed, autoApplyCurate });
      return Response.json({ job, runtime, queue }, { status: 202 });
    }

    if (action === "cancel") {
      const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
      if (!jobId) return Response.json({ error: "jobId is required." }, { status: 400 });
      const job = cancelDistillJob(jobId);
      const queue = await computeDistillQueueSummary();
      return Response.json({ job, queue });
    }

    if (action === "apply") {
      const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
      const proposalIds = Array.isArray(body.proposalIds)
        ? body.proposalIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        : [];
      if (!jobId || proposalIds.length === 0) {
        return Response.json({ error: "jobId and non-empty proposalIds are required." }, { status: 400 });
      }
      const res = await applyDistillProposals(jobId, proposalIds);
      return Response.json({
        ...res,
        health: getDistillHealthSummary(),
      });
    }

    if (action === "dismiss") {
      const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
      const proposalIds = Array.isArray(body.proposalIds)
        ? body.proposalIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        : [];
      if (!jobId || proposalIds.length === 0) {
        return Response.json({ error: "jobId and non-empty proposalIds are required." }, { status: 400 });
      }
      const job = dismissDistillProposals(jobId, proposalIds);
      const queue = await computeDistillQueueSummary();
      return Response.json({ job, queue });
    }

    if (action === "rollback") {
      const batchId = typeof body.batchId === "string" ? body.batchId.trim() : "";
      const jobId = typeof body.jobId === "string" ? body.jobId.trim() : undefined;
      if (!batchId) return Response.json({ error: "batchId is required." }, { status: 400 });
      const res = rollbackDistillBatch(batchId, jobId);
      const queue = await computeDistillQueueSummary();
      return Response.json({
        ...res,
        health: getDistillHealthSummary(),
        queue,
      });
    }

    if (action === "use_systemone_judge") {
      const modelSelector = typeof body.modelSelector === "string" ? body.modelSelector.trim() : "";
      if (!modelSelector) return Response.json({ error: "modelSelector is required." }, { status: 400 });
      const runtime = await setJudgeModelRole(modelSelector);
      return Response.json({ runtime });
    }

    if (action === "set_engine") {
      const rawEngine = typeof body.engineMode === "string" ? body.engineMode.trim() : undefined;
      const engineMode =
        rawEngine === "configured" || rawEngine === "free_cloud" || rawEngine === "omp_local"
          ? (rawEngine as DistillEngineMode)
          : undefined;
      if (rawEngine !== undefined && !engineMode) {
        return Response.json({ error: "engineMode must be 'configured', 'free_cloud', or 'omp_local'." }, { status: 400 });
      }
      const localModelKey = typeof body.localModelKey === "string" ? body.localModelKey.trim() : undefined;
      const autoApplyCurate =
        typeof body.autoApplyCurate === "boolean" ? body.autoApplyCurate : undefined;
      const runtime = await setDistillEngineConfig({ engineMode, localModelKey, autoApplyCurate });
      return Response.json({ runtime });
    }

    if (action === "reset_reviewed") {
      const queue = await resetDistillReviewedState();
      return Response.json({ queue });
    }

    return Response.json(
      { error: "Unsupported action. Use start, cancel, apply, dismiss, rollback, use_systemone_judge, set_engine, or reset_reviewed." },
      { status: 400 },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
