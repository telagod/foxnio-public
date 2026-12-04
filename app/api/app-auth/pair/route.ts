import { createPairingOffer } from "@/lib/app-auth";

const noStore = { "cache-control": "no-store" };

function requestOrigin(request: Request): string {
  const first = (name: string) => request.headers.get(name)?.split(",")[0]?.trim() || null;
  const own = new URL(request.url);
  const proto = first("x-forwarded-proto") ?? own.protocol.slice(0, -1);
  const host = first("x-forwarded-host") ?? request.headers.get("host") ?? own.host;
  try {
    const url = new URL(`${proto}://${host}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : own.origin;
  } catch {
    return own.origin;
  }
}

export function POST(request: Request): Response {
  const offer = createPairingOffer({ serverUrl: requestOrigin(request) });
  return Response.json({ ok: true, ...offer }, { headers: noStore });
}
