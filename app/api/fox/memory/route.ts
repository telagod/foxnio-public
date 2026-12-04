import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { readFoxMemory, writeFoxMemory } from "@/lib/fox/workspace";

export async function GET() {
  try {
    return Response.json(readFoxMemory(), { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    if (typeof body.content !== "string") {
      return Response.json(
        { error: "content must be a string.", code: "invalid_memory_content" },
        { status: 400, headers: FOX_NO_STORE_HEADERS },
      );
    }
    const memory = writeFoxMemory(body.content);
    return Response.json(memory, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}
