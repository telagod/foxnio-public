import { parseJsonWithinLimit, RequestBodyTooLargeError } from "../bounded-form-data";
import { isRecord } from "../type-guards";
import { FoxStoreError } from "./store";

export const FOX_MAX_BODY_BYTES = 64 * 1024;

export const FOX_NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  Vary: "Cookie",
} as const;

export async function readFoxJsonBody(request: Request): Promise<Record<string, unknown>> {
  const parsed: unknown = await parseJsonWithinLimit<unknown>(request, FOX_MAX_BODY_BYTES);
  if (!isRecord(parsed)) {
    throw new FoxStoreError(400, "invalid_json_object", "Request body must be a JSON object.");
  }
  return parsed;
}

export function foxErrorResponse(error: unknown): Response {
  if (error instanceof FoxStoreError) {
    return Response.json(
      {
        error: error.message,
        code: error.code,
        ...(error.details ?? {}),
      },
      { status: error.status, headers: FOX_NO_STORE_HEADERS },
    );
  }
  if (error instanceof RequestBodyTooLargeError) {
    return Response.json(
      { error: error.message, code: "request_too_large" },
      { status: 413, headers: FOX_NO_STORE_HEADERS },
    );
  }
  if (error instanceof SyntaxError) {
    return Response.json(
      { error: "Request body must be valid JSON.", code: "invalid_json" },
      { status: 400, headers: FOX_NO_STORE_HEADERS },
    );
  }
  return Response.json(
    { error: error instanceof Error ? error.message : String(error), code: "internal_error" },
    { status: 500, headers: FOX_NO_STORE_HEADERS },
  );
}
