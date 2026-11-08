import "server-only";
import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { advanceTicket, loadBoardData } from "./board";
import { KDS_COOKIE, authenticateScreen, type KdsScreen } from "./screens";

/*
 * The calls a paired kitchen screen makes (FASE3-01): read its store's board and move a ticket. Plain route
 * handlers, because a screen has no staff session. The token cookie is the only credential, it opens one
 * store, and a disabled or re-paired screen gets 401 on its next call (the board then returns to the pairing page).
 */

/** The kitchen screen's own permission: it may read the kitchen queue and move tickets, nothing else. */
const SCREEN_PERMISSIONS: ReadonlySet<string> = new Set(["order.kitchen"]);

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

function cookieValue(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return undefined; // a mangled cookie is no cookie: 401, not 500
      }
    }
  }
  return undefined;
}

export async function screenOf(request: Request): Promise<KdsScreen | null> {
  return authenticateScreen(getDb(), cookieValue(request, KDS_COOKIE));
}

export async function boardResponse(request: Request): Promise<Response> {
  const screen = await screenOf(request);
  if (!screen) return json({ error: "unauthorized" }, 401);
  return json(await loadBoardData(getDb(), screen.merchantId, screen.storeId));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function advanceResponse(request: Request): Promise<Response> {
  const screen = await screenOf(request);
  if (!screen) return json({ error: "unauthorized" }, 401);
  if (!request.headers.get("content-type")?.includes("application/json")) return json({ error: "bad_request" }, 415);
  const body = (await request.json().catch(() => null)) as { orderId?: unknown } | null;
  const orderId = typeof body?.orderId === "string" ? body.orderId : "";
  const db = getDb();
  if (!UUID.test(orderId)) return json({ ok: false, error: "Pesanan ini sudah tidak ada di dapur." });
  try {
    const result = await advanceTicket(db, {
      merchantId: screen.merchantId,
      storeId: screen.storeId,
      orderId,
      membershipId: null,
      screenId: screen.id,
      permissions: SCREEN_PERMISSIONS,
    });
    const board = await loadBoardData(db, screen.merchantId, screen.storeId);
    return json(result.moved ? { ok: true, board } : { ok: false, error: "Pesanan ini sudah tidak ada di dapur atau belum waktunya dimasak.", board });
  } catch {
    return json({ ok: false, error: "Tiket belum berubah karena ada gangguan di server. Coba ketuk lagi." });
  }
}
