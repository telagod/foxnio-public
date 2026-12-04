import { discoverEndpointModels, ModelsDiscoverError } from "@/lib/omp/models-discover";
import { isRecord } from "@/lib/type-guards";

export async function POST(req: Request) {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON request body" }, { status: 400 });
  }
  if (!isRecord(raw)) {
    return Response.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }
  try {
    const models = await discoverEndpointModels({
      providerName: typeof raw.providerName === "string" ? raw.providerName : undefined,
      baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : undefined,
      api: typeof raw.api === "string" ? raw.api : undefined,
      apiKey: typeof raw.apiKey === "string" ? raw.apiKey : undefined,
      auth: raw.auth === "apiKey" || raw.auth === "none" || raw.auth === "oauth" ? raw.auth : undefined,
      signal: req.signal,
    });
    return Response.json({ models });
  } catch (error) {
    if (error instanceof ModelsDiscoverError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
