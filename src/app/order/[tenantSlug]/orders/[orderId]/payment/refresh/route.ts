import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { getGuestOrder } from "@/server/order/place";
import { checkPaymentNow } from "@/server/payments/online";
import { captureServerError } from "@/server/telemetry/posthog";

// "Saya sudah bayar" on the page of a payment still open (QR, virtual account, e-wallet). The server asks the gateway
// now and answers with the order as it stands. The request carries nothing about the payment: only the gateway's
// answer, applied the way a notification is, can make the order paid.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string; orderId: string }> }) {
  const { tenantSlug, orderId } = await ctx.params;
  if (!process.env.DATABASE_URL || !UUID.test(orderId)) return NextResponse.json({ error: { code: "not_found" } }, { status: 404 });
  const db = getDb();
  const id = orderId.toLowerCase();
  // Per address, and per order too: the order id in the link is the only key to the order.
  const allowed =
    (await consumeRate(db, "payment_check_ip", clientIp((name) => request.headers.get(name)) ?? "unknown")) &&
    (await consumeRate(db, "payment_manual_check_order", id));
  if (!allowed) return NextResponse.json({ error: { code: "rate_limited" } }, { status: 429 });
  const merchant = await db
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", tenantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) return NextResponse.json({ error: { code: "not_found" } }, { status: 404 });
  let outcome: string;
  try {
    outcome = (await checkPaymentNow(db, merchant.id, id)).outcome;
  } catch (error) {
    captureServerError(error, { service: "order", tags: { route: "payment_refresh", merchant_slug: tenantSlug } });
    return NextResponse.json({ error: { code: "unavailable" } }, { status: 503 });
  }
  const order = await getGuestOrder(db, merchant.id, id);
  if (!order) return NextResponse.json({ error: { code: "not_found" } }, { status: 404 });
  // `unavailable`: the gateway did not answer, so nothing changed and the guest may try again.
  if (outcome === "unavailable") return NextResponse.json({ error: { code: "unavailable" }, order }, { status: 503 });
  return NextResponse.json({ outcome, order }, { headers: { "cache-control": "no-store" } });
}
