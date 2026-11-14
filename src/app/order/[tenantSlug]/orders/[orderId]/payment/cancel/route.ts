import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { getGuestOrder } from "@/server/order/place";
import { cancelGuestPayment } from "@/server/payments/online";
import { captureServerError } from "@/server/telemetry/posthog";

// The guest confirmed leaving the page of a payment still open (QR, virtual account, e-wallet). The server asks the
// gateway to cancel it and answers with the order as it now stands, so a payment that settled first is still paid.
// Nothing from the browser decides the outcome.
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
  let outcome: string;
  try {
    outcome = (await cancelGuestPayment(db, merchant.id, id)).outcome;
  } catch (error) {
    captureServerError(error, { service: "order", tags: { route: "payment_cancel", merchant_slug: tenantSlug } });
    return NextResponse.json({ error: { code: "unavailable" } }, { status: 503 });
  }
  const order = await getGuestOrder(db, merchant.id, id);
  if (!order) return NextResponse.json({ error: { code: "not_found" } }, { status: 404 });
  // `unavailable`: the gateway did not answer, so the payment is still open and the guest may try again.
  if (outcome === "unavailable") return NextResponse.json({ error: { code: "unavailable" }, order }, { status: 503 });
  return NextResponse.json({ outcome, order }, { headers: { "cache-control": "no-store" } });
}
