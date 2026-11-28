import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import {
  getFoxSettingsSnapshot,
  updateFoxAttentionSettings,
  updateFoxRosterConfig,
} from "@/lib/fox/store";
import { isRecord } from "@/lib/type-guards";

export async function GET() {
  try {
    return Response.json(getFoxSettingsSnapshot(), { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    let snapshot = getFoxSettingsSnapshot();

    if (isRecord(body.attention)) {
      const quietRaw = isRecord(body.attention.quietHours) ? body.attention.quietHours : undefined;
      snapshot = updateFoxAttentionSettings({
        ...(typeof body.attention.dailyProactiveCap === "number"
          ? { dailyProactiveCap: body.attention.dailyProactiveCap }
          : {}),
        ...(typeof body.attention.transientRetryCap === "number"
          ? { transientRetryCap: body.attention.transientRetryCap }
          : {}),
        ...(quietRaw
          ? {
              quietHours: {
                ...(typeof quietRaw.enabled === "boolean" ? { enabled: quietRaw.enabled } : {}),
                ...(typeof quietRaw.start === "string" ? { start: quietRaw.start } : {}),
                ...(typeof quietRaw.end === "string" ? { end: quietRaw.end } : {}),
              },
            }
          : {}),
      });
    }

    if (isRecord(body.roster)) {
      const toggleRaw = isRecord(body.roster.toggleProfile) ? body.roster.toggleProfile : undefined;
      snapshot = updateFoxRosterConfig({
        ...(typeof body.roster.multiPersonaEnabled === "boolean"
          ? { multiPersonaEnabled: body.roster.multiPersonaEnabled }
          : {}),
        ...(toggleRaw && typeof toggleRaw.id === "string" && typeof toggleRaw.enabled === "boolean"
          ? { toggleProfile: { id: toggleRaw.id, enabled: toggleRaw.enabled } }
          : {}),
      });
    }

    return Response.json(snapshot, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
