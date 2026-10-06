import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { FeedbackError, guestFeedbackState, parseGuestFeedback, submitGuestFeedback, type FeedbackErrorCode } from "@/server/feedback/feedback";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { trackServer } from "@/server/telemetry/posthog";

// The guest rates a completed order from its status page. The order id in the status link is the
// guest's key, as for the status route next door (ADR-041).
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "cache-control": "no-store" };
const STATUS: Record<FeedbackErrorCode, number> = { invalid: 400, not_found: 404, disabled: 409, not_completed: 409, already_submitted: 409 };

type Context = { params: Promise<{ tenantSlug: string; orderId: string }> };

const notFound = () => NextResponse.json({ error: { code: "not_found", message: "" } }, { status: 404, headers: NO_STORE });

export async function GET(_request: Request, ctx: Context) {
  const { tenantSlug, orderId } = await ctx.params;
  if (!process.env.DATABASE_URL || !UUID.test(orderId)) return notFound();
  const feedback = await guestFeedbackState(getDb(), tenantSlug, orderId.toLowerCase());
  if (!feedback) return notFound();
  return NextResponse.json({ feedback }, { headers: NO_STORE });
}

export async function POST(request: NextRequest, ctx: Context) {
  const { tenantSlug, orderId } = await ctx.params;
  if (!process.env.DATABASE_URL || !UUID.test(orderId)) return notFound();
  const db = getDb();
  if (!(await consumeRate(db, "guest_feedback_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return NextResponse.json({ error: { code: "rate_limited", message: "" } }, { status: 429, headers: NO_STORE });
  }
  const body: unknown = await request.json().catch(() => null);
  const id = orderId.toLowerCase();
  try {
    const feedback = await submitGuestFeedback(db, tenantSlug, id, parseGuestFeedback(body));
    trackServer("order.feedback_submitted", { order_id: id, merchant_slug: tenantSlug, rating: feedback.rating ?? 0 }, { distinctId: `anonymous:${id}` });
    return NextResponse.json({ feedback }, { headers: NO_STORE });
  } catch (error) {
    if (!(error instanceof FeedbackError)) throw error;
    return NextResponse.json({ error: { code: error.code, message: error.message, field: error.field } }, { status: STATUS[error.code], headers: NO_STORE });
  }
}
