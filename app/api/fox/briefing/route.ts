import { buildServerFoxBriefing } from "@/lib/fox/briefing";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  Vary: "Cookie",
} as const;

/** GET /api/fox/briefing — strictly read-only cross-host telemetry briefing. */
export async function GET() {
  try {
    const snapshot = await buildServerFoxBriefing();
    return Response.json(snapshot, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error), code: "internal_error" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
