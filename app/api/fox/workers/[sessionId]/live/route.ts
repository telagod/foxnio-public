import { FOX_NO_STORE_HEADERS, foxErrorResponse } from "@/lib/fox/route-helpers";
import { buildWorkerLiveSnapshot } from "@/lib/fox/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  try {
    const { sessionId } = await params;
    const worker = await buildWorkerLiveSnapshot(sessionId);
    return Response.json(worker, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
