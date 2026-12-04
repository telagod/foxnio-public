import packageJson from "../../../../package.json";
import { AppDevicesUnreadableError, createAppDevice, normalizeDeviceName } from "@/lib/app-auth";
import { parseJsonWithinLimit, RequestBodyTooLargeError } from "@/lib/bounded-form-data";
import { isRecord } from "@/lib/type-guards";
import { isValidWebPassword, isWebPasswordEnabled } from "@/lib/web-auth";

const MAX_LOGIN_REQUEST_BYTES = 8 * 1024;
const noStore = { "cache-control": "no-store" };

export function GET(): Response {
  return Response.json(
    {
      ok: true,
      name: "foxnio",
      version: packageJson.version,
      authRequired: isWebPasswordEnabled(),
    },
    { headers: noStore },
  );
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await parseJsonWithinLimit(request, MAX_LOGIN_REQUEST_BYTES);
  } catch (error) {
    const status = error instanceof RequestBodyTooLargeError ? 413 : 400;
    return Response.json({ error: "Invalid login request" }, { status, headers: noStore });
  }
  if (!isRecord(body)) {
    return Response.json({ error: "Invalid login request" }, { status: 400, headers: noStore });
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

  const authRequired = isWebPasswordEnabled();
  if (authRequired) {
    if (typeof body.password !== "string" || !isValidWebPassword(body.password)) {
      return Response.json({ error: "Incorrect password", code: "invalid_password" }, { status: 401, headers: noStore });
    }
  }

  const platform = typeof body.platform === "string" ? body.platform : undefined;
  try {
    const { device, token } = createAppDevice(deviceName, platform);
    return Response.json({ ok: true, authRequired, device, token }, { headers: noStore });
  } catch (error) {
    if (error instanceof AppDevicesUnreadableError) {
      return Response.json({ error: "The paired app device registry cannot be read" }, { status: 503, headers: noStore });
    }
    throw error;
  }
}
