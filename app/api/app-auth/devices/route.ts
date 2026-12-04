import { AppDevicesUnreadableError, listAppDevices, revokeAppDevice } from "@/lib/app-auth";
import { parseJsonWithinLimit, RequestBodyTooLargeError } from "@/lib/bounded-form-data";
import { isRecord } from "@/lib/type-guards";

const MAX_DELETE_REQUEST_BYTES = 8 * 1024;
const noStore = { "cache-control": "no-store" };

export function GET(): Response {
  try {
    return Response.json({ devices: listAppDevices() }, { headers: noStore });
  } catch (error) {
    if (error instanceof AppDevicesUnreadableError) {
      return Response.json({ error: "The paired app device registry cannot be read" }, { status: 503, headers: noStore });
    }
    throw error;
  }
}

export async function DELETE(request: Request): Promise<Response> {
  let id = new URL(request.url).searchParams.get("id")?.trim() ?? "";
  if (!id && request.body) {
    let body: unknown;
    try {
      body = await parseJsonWithinLimit(request, MAX_DELETE_REQUEST_BYTES);
    } catch (error) {
      const status = error instanceof RequestBodyTooLargeError ? 413 : 400;
      return Response.json({ error: "Invalid device deletion request" }, { status, headers: noStore });
    }
    if (isRecord(body) && typeof body.id === "string") {
      id = body.id.trim();
    }
  }
  if (!id) {
    return Response.json({ error: "Device id is required" }, { status: 400, headers: noStore });
  }

  try {
    if (!revokeAppDevice(id)) {
      return Response.json({ error: "Unknown app device" }, { status: 404, headers: noStore });
    }
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    if (error instanceof AppDevicesUnreadableError) {
      return Response.json({ error: "The paired app device registry cannot be read" }, { status: 503, headers: noStore });
    }
    throw error;
  }
}
