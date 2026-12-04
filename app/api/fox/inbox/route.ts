import { FOX_NO_STORE_HEADERS, foxErrorResponse, readFoxJsonBody } from "@/lib/fox/route-helpers";
import { dismissFoxInboxEvent, listFoxInbox, markFoxInboxRead } from "@/lib/fox/store";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const unreadOnly = params.get("unreadOnly") === "true";
    const projectRoot = params.get("projectRoot")?.trim() || undefined;
    const rawLimit = params.get("limit");
    const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
    const items = listFoxInbox({
      unreadOnly,
      projectRoot,
      ...(limit && Number.isFinite(limit) ? { limit } : {}),
    });
    const unreadCount = listFoxInbox({ unreadOnly: true }).length;
    return Response.json({ items, unreadCount }, { headers: FOX_NO_STORE_HEADERS });
  } catch (error) {
    return foxErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await readFoxJsonBody(request);
    const action = typeof body.action === "string" ? body.action.trim() : "";

    if (action === "mark_read") {
      const ids = body.ids === "all"
        ? "all"
        : Array.isArray(body.ids) && body.ids.every((id) => typeof id === "string")
          ? body.ids
          : "all";
      const outcome = markFoxInboxRead(ids);
      return Response.json(outcome, { headers: FOX_NO_STORE_HEADERS });
    }

    if (action === "dismiss") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id) {
        return Response.json(
          { error: "Inbox event id is required.", code: "invalid_inbox_id" },
          { status: 400, headers: FOX_NO_STORE_HEADERS },
        );
      }
      const dismissed = dismissFoxInboxEvent(id);
      const unreadCount = listFoxInbox({ unreadOnly: true }).length;
      return Response.json({ dismissed, unreadCount }, { headers: FOX_NO_STORE_HEADERS });
    }

    return Response.json(
      { error: "Unsupported inbox action.", code: "invalid_inbox_action" },
      { status: 400, headers: FOX_NO_STORE_HEADERS },
    );
  } catch (error) {
    return foxErrorResponse(error);
  }
}
