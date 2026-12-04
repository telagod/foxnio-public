import { AppDevicesUnreadableError, normalizeDeviceName, redeemPairingCode } from "@/lib/app-auth";
import { parseJsonWithinLimit, RequestBodyTooLargeError } from "@/lib/bounded-form-data";
import { isRecord } from "@/lib/type-guards";

const MAX_REDEEM_REQUEST_BYTES = 8 * 1024;
const noStore = { "cache-control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await parseJsonWithinLimit(request, MAX_REDEEM_REQUEST_BYTES);
  } catch (error) {
    const status = error instanceof RequestBodyTooLargeError ? 413 : 400;
    return Response.json({ error: "Invalid pairing request" }, { status, headers: noStore });
  }
  if (!isRecord(body) || typeof body.code !== "string" || !body.code.trim()) {
    return Response.json({ error: "Pairing code is required" }, { status: 400, headers: noStore });
  }

  let deviceName: string;
  try {
    if (typeof body.deviceName !== "string") throw new Error("deviceName is required");
    deviceName = normalizeDeviceName(body.deviceName);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Invalid deviceName" },
      { status: 400, headers: noStore },
    );
  }

  const platform = typeof body.platform === "string" ? body.platform : undefined;
  try {
    const redeemed = redeemPairingCode(body.code.trim(), { deviceName, platform });
    if (!redeemed) {
      return Response.json({ error: "Invalid or expired pairing code" }, { status: 401, headers: noStore });
    }
    return Response.json({ ok: true, ...redeemed }, { headers: noStore });
  } catch (error) {
    if (error instanceof AppDevicesUnreadableError) {
      return Response.json({ error: "The paired app device registry cannot be read" }, { status: 503, headers: noStore });
    }
    throw error;
  }
}
