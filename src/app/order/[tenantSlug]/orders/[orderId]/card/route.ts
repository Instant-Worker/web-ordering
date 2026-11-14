import { NextResponse, type NextRequest } from "next/server";
import { parseGuestCard } from "@/lib/payments/card";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { loadActiveGateway } from "@/server/payments/gateway";
import { CardPaymentError, payWithCard } from "@/server/payments/online";
import { captureServerError } from "@/server/telemetry/posthog";

// A guest pays an order with a card (PAY-14). The card number and CVV pass through this handler to the gateway and are
// never stored, logged, sent to telemetry or put in an answer. Nothing here marks the order paid: the status page asks the
// server for the gateway's status afterwards (ADR-034), never the 3-D Secure page's redirect.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "cache-control": "no-store" } as const;
const fail = (status: number, code: string, extra: Record<string, unknown> = {}) => NextResponse.json({ error: { code, ...extra } }, { status, headers: NO_STORE });

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string; orderId: string }> }) {
  const { tenantSlug, orderId } = await ctx.params;
  if (!process.env.DATABASE_URL || !UUID.test(orderId)) return fail(404, "not_found");
  const db = getDb();
  const id = orderId.toLowerCase();
  // Counted before the card is read, refused ones too: a loop of guesses stops here whatever it sends.
  if (!(await consumeRate(db, "card_attempt_ip", clientIp((name) => request.headers.get(name)) ?? "unknown")) || !(await consumeRate(db, "card_attempt_order", id))) {
    return fail(429, "rate_limited");
  }
  const merchant = await db
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", tenantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) return fail(404, "not_found");
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return fail(400, "invalid_request");
  }
  const checked = parseGuestCard(raw);
  // Only the field's name goes back, never the value.
  if (!checked.ok) return fail(422, "invalid_card", { field: checked.field });
  try {
    const gateway = await loadActiveGateway(db, merchant.id);
    if (!gateway) return fail(503, "payment_unavailable");
    const session = await payWithCard(db, gateway, { merchantId: merchant.id, orderId: id, card: checked.card, customerName: checked.card.holderName });
    // A 3-D Secure page to open, or null when the gateway is settling the card by itself.
    return NextResponse.json({ redirectUrl: session.redirectUrl || null }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof CardPaymentError) {
      if (error.code === "not_waiting_for_card") return fail(409, "not_waiting_for_card");
      return error.code === "card_refused" ? fail(422, "card_refused") : fail(503, "payment_unavailable");
    }
    // Only the error's own message is reported: the card never reaches an error.
    captureServerError(error, { service: "order", tags: { route: "card_payment", merchant_slug: tenantSlug } });
    return fail(500, "internal_error");
  }
}
