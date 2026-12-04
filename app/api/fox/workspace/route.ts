import { FOX_NO_STORE_HEADERS, foxErrorResponse } from "@/lib/fox/route-helpers";
import { syncFoxWorkspaceContext } from "@/lib/fox/workspace";

export async function GET() {
  try {
    const info = await syncFoxWorkspaceContext();
    return Response.json(info, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function POST() {
  try {
    const info = await syncFoxWorkspaceContext();
    return Response.json(info, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
