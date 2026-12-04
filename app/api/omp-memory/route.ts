import {
  createOmpGlobalMemory,
  deleteOmpMemory,
  listOmpMemoryBanks,
  migrateLegacyFoxMemoryMdToNative,
  queryOmpMemories,
  readOmpMemoryConfigStatus,
  restoreOmpMemory,
  updateOmpMemory,
  type OmpMemorySourceTable,
  type OmpMemoryStatusFilter,
} from "@/lib/omp/memory-store";
import {
  rollbackCurationBatch,
  summarizeMemoryDistillationStatus,
} from "@/lib/omp/memory-distill";

const VALID_TABLES = new Set<OmpMemorySourceTable>(["working_memory", "episodic_memory", "facts"]);
const VALID_STATUSES = new Set<OmpMemoryStatusFilter>(["active", "curated", "superseded", "all"]);

function errorResponse(error: unknown): Response {
  const status =
    typeof error === "object" && error !== null && typeof (error as { statusCode?: unknown }).statusCode === "number"
      ? (error as { statusCode: number }).statusCode
      : 500;
  const message = error instanceof Error ? error.message : String(error);
  return Response.json({ error: message }, { status });
}

function isSourceTable(value: unknown): value is OmpMemorySourceTable {
  return typeof value === "string" && VALID_TABLES.has(value as OmpMemorySourceTable);
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const bank = url.searchParams.get("bank")?.trim() || "all";
    const rawTable = url.searchParams.get("sourceTable")?.trim() || "all";
    const sourceTable = rawTable === "all" || isSourceTable(rawTable) ? rawTable : "all";
    const rawStatus = url.searchParams.get("status")?.trim() || "active";
    const status: OmpMemoryStatusFilter = VALID_STATUSES.has(rawStatus as OmpMemoryStatusFilter)
      ? (rawStatus as OmpMemoryStatusFilter)
      : "active";
    const query = url.searchParams.get("q") ?? undefined;
    const rawLimit = url.searchParams.get("limit");
    const parsedLimit = rawLimit ? Number(rawLimit) : undefined;
    const limit = typeof parsedLimit === "number" && Number.isFinite(parsedLimit) ? parsedLimit : undefined;

    return Response.json({
      config: readOmpMemoryConfigStatus(),
      health: summarizeMemoryDistillationStatus(),
      banks: listOmpMemoryBanks(),
      entries: queryOmpMemories({ bank, sourceTable, status, query, limit }),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.action === "migrate_fox_memory_md") {
      const migration = migrateLegacyFoxMemoryMdToNative();
      return Response.json({
        migration,
        config: readOmpMemoryConfigStatus(),
        health: summarizeMemoryDistillationStatus(),
        banks: listOmpMemoryBanks(),
        entries: queryOmpMemories({ bank: typeof body.bank === "string" ? body.bank : "default" }),
      });
    }
    if (body.action === "rollback_batch") {
      const batchId = typeof body.batchId === "string" ? body.batchId.trim() : "";
      if (!batchId) {
        return Response.json({ error: "batchId must be a non-empty string." }, { status: 400 });
      }
      const rollback = rollbackCurationBatch(batchId);
      return Response.json({
        rollback,
        config: readOmpMemoryConfigStatus(),
        health: summarizeMemoryDistillationStatus(),
        banks: listOmpMemoryBanks(),
        entries: queryOmpMemories({ bank: typeof body.bank === "string" ? body.bank : "all" }),
      });
    }
    if (body.action === "restore_entry") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      const bank = typeof body.bank === "string" ? body.bank.trim() : "";
      const sourceTable = body.sourceTable;
      if (!id || !bank || (sourceTable !== "working_memory" && sourceTable !== "episodic_memory")) {
        return Response.json(
          { error: "id, bank, and editable sourceTable (working_memory|episodic_memory) are required." },
          { status: 400 },
        );
      }
      const restored = restoreOmpMemory({ id, bank, sourceTable });
      if (!restored) {
        return Response.json({ error: "Superseded memory entry not found." }, { status: 404 });
      }
      return Response.json({
        restored: true,
        config: readOmpMemoryConfigStatus(),
        health: summarizeMemoryDistillationStatus(),
        banks: listOmpMemoryBanks(),
      });
    }

    if (typeof body.content !== "string" || !body.content.trim()) {
      return Response.json({ error: "content must be a non-empty string." }, { status: 400 });
    }
    const entry = createOmpGlobalMemory({
      content: body.content,
      memoryType: typeof body.memoryType === "string" ? body.memoryType : undefined,
      importance: typeof body.importance === "number" ? body.importance : undefined,
      scope: typeof body.scope === "string" ? body.scope : undefined,
      bank: typeof body.bank === "string" ? body.bank : "default",
    });
    return Response.json({ entry }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const bank = typeof body.bank === "string" ? body.bank.trim() : "";
    const sourceTable = body.sourceTable;
    if (!id || !bank || (sourceTable !== "working_memory" && sourceTable !== "episodic_memory")) {
      return Response.json(
        { error: "id, bank, and editable sourceTable (working_memory|episodic_memory) are required." },
        { status: 400 },
      );
    }

    const updated = updateOmpMemory({
      id,
      bank,
      sourceTable,
      content: typeof body.content === "string" ? body.content : undefined,
      importance: typeof body.importance === "number" ? body.importance : undefined,
      memoryType: typeof body.memoryType === "string" ? body.memoryType : undefined,
      scope: typeof body.scope === "string" ? body.scope : undefined,
    });
    if (!updated) {
      return Response.json({ error: "Memory entry not found." }, { status: 404 });
    }
    return Response.json({ entry: updated });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const url = new URL(request.url);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const id = (typeof body.id === "string" ? body.id : url.searchParams.get("id"))?.trim() || "";
    const bank = (typeof body.bank === "string" ? body.bank : url.searchParams.get("bank"))?.trim() || "";
    const sourceTableRaw = body.sourceTable ?? url.searchParams.get("sourceTable");

    if (!id || !bank || !isSourceTable(sourceTableRaw)) {
      return Response.json({ error: "id, bank, and sourceTable are required." }, { status: 400 });
    }
    const deleted = deleteOmpMemory({ id, bank, sourceTable: sourceTableRaw });
    if (!deleted) {
      return Response.json({ error: "Memory entry not found." }, { status: 404 });
    }
    return Response.json({ deleted: true });
  } catch (error) {
    return errorResponse(error);
  }
}
