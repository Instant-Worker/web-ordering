import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { getGuestOrder } from "@/server/order/place";
import { checkOrderPayment } from "@/server/payments/online";
import { captureServerError } from "@/server/telemetry/posthog";

// The status page calls this while a guest pays, and when the gateway sends the guest back. It never
// takes the browser's word: the server asks the gateway for the payment's status (ADR-034), then
// answers with the order as the guest may see it.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string; orderId: string }> }) {
  const { tenantSlug, orderId } = await ctx.params;
  if (!process.env.DATABASE_URL || !UUID.test(orderId)) return NextResponse.json({ error: { code: "not_found" } }, { status: 404 });
  const db = getDb();
  if (!(await consumeRate(db, "payment_check_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return NextResponse.json({ error: { code: "rate_limited" } }, { status: 429 });
  }
  const merchant = await db
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", tenantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) return NextResponse.json({ error: { code: "not_found" } }, { status: 404 });
  const id = orderId.toLowerCase();
  try {
    await checkOrderPayment(db, merchant.id, id);
  } catch (error) {
    // The order is still shown; the next poll checks again.
    captureServerError(error, { service: "order", tags: { route: "payment_check", merchant_slug: tenantSlug } });
  }
  const order = await getGuestOrder(db, merchant.id, id);
  if (!order) return NextResponse.json({ error: { code: "not_found" } }, { status: 404 });
  return NextResponse.json({ order }, { headers: { "cache-control": "no-store" } });
}
