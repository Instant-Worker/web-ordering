import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { BuzzerError, changeOrderBuzzer } from "@/server/order/buzzer";
import { GUEST_ORDER_SOURCES, getGuestOrder } from "@/server/order/place";

// "Ubah" on the status page: the guest changes the buzzer number of their own order until it is ready (R-BZ-05).
// The order id in the status link is the guest's key, as for the routes next door (ADR-041).
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "cache-control": "no-store" };
const STATUS = { not_found: 404, locked: 409, invalid: 422, taken: 409 } as const;

const problem = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status, headers: NO_STORE });

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string; orderId: string }> }) {
  const { tenantSlug, orderId } = await ctx.params;
  if (!process.env.DATABASE_URL || !UUID.test(orderId)) return problem(404, "not_found", "Pesanan tidak ditemukan.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) return problem(415, "invalid", "Kirim sebagai JSON.");
  const db = getDb();
  if (!(await consumeRate(db, "guest_buzzer_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return problem(429, "rate_limited", "Terlalu banyak permintaan. Coba lagi sebentar lagi.");
  }
  // Per order as well as per address (ADR-099): the order id in the link is the only key to the order.
  if (!(await consumeRate(db, "guest_buzzer_order", orderId.toLowerCase()))) {
    return problem(429, "rate_limited", "Terlalu banyak permintaan. Coba lagi sebentar lagi.");
  }
  const body: unknown = await request.json().catch(() => null);
  const raw = typeof body === "object" && body !== null ? (body as Record<string, unknown>).buzzerNumber : undefined;
  const merchant = await db
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", tenantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) return problem(404, "not_found", "Pesanan tidak ditemukan.");
  const id = orderId.toLowerCase();
  try {
    await changeOrderBuzzer(db, { merchantId: merchant.id, orderId: id, raw, actor: { type: "customer" }, sources: GUEST_ORDER_SOURCES });
  } catch (error) {
    if (error instanceof BuzzerError) return problem(STATUS[error.code], error.code, error.message);
    throw error;
  }
  const order = await getGuestOrder(db, merchant.id, id);
  return NextResponse.json({ order }, { headers: NO_STORE });
}
