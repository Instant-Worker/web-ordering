import { NextResponse, type NextRequest } from "next/server";
import { guestClaim, guestDraw, guestWinState } from "@/server/crm-bridge/win-campaign";
import { CrmError } from "@/server/crm/errors";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";

// The prize campaign on a paid order's status page (ADR-048). The order id is the guest's key, as on
// the status route; the server reads the payment state itself and draws on its own.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "cache-control": "no-store" };
const notFound = () => NextResponse.json({ error: { code: "not_found" } }, { status: 404, headers: NO_STORE });
// A rule the guest can act on (a wrong number, an order cancelled since); the prize stays as it was.
const crmRefusal = (error: CrmError) => NextResponse.json({ error: { code: error.code, message: error.message } }, { status: 422, headers: NO_STORE });

async function merchantId(tenantSlug: string): Promise<string | null> {
  const merchant = await getDb()
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", tenantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  return merchant?.id ?? null;
}

type Params = { params: Promise<{ tenantSlug: string; orderId: string }> };

export async function GET(_request: NextRequest, ctx: Params) {
  const { tenantSlug, orderId } = await ctx.params;
  if (!process.env.DATABASE_URL || !UUID.test(orderId)) return notFound();
  const merchant = await merchantId(tenantSlug);
  try {
    const state = merchant ? await guestWinState(getDb(), merchant, orderId.toLowerCase()) : null;
    if (!state) return notFound();
    return NextResponse.json(state, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof CrmError) return crmRefusal(error);
    throw error;
  }
}

/**
 * `{ "action": "draw", "campaignId": "…" }` plays the offered campaign once; `{ "action": "claim",
 * "phone": "0812…" }` gives a won prize a member.
 */
export async function POST(request: NextRequest, ctx: Params) {
  const { tenantSlug, orderId } = await ctx.params;
  if (!process.env.DATABASE_URL || !UUID.test(orderId)) return notFound();
  const body = (await request.json().catch(() => null)) as unknown;
  const action = body && typeof body === "object" && "action" in body ? body.action : null;
  const phone = body && typeof body === "object" && "phone" in body && typeof body.phone === "string" ? body.phone.slice(0, 40) : null;
  const campaignId =
    body && typeof body === "object" && "campaignId" in body && typeof body.campaignId === "string" && UUID.test(body.campaignId)
      ? body.campaignId.toLowerCase()
      : null;
  if (!(action === "draw" && campaignId) && !(action === "claim" && phone)) {
    return NextResponse.json({ error: { code: "invalid", message: "" } }, { status: 400, headers: NO_STORE });
  }
  const db = getDb();
  if (!(await consumeRate(db, "win_campaign_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return NextResponse.json({ error: { code: "rate_limited" } }, { status: 429, headers: NO_STORE });
  }
  const merchant = await merchantId(tenantSlug);
  if (!merchant) return notFound();
  const id = orderId.toLowerCase();
  try {
    const draw = action === "draw" ? await guestDraw(db, merchant, id, campaignId!) : await guestClaim(db, merchant, id, phone!);
    if (draw === undefined) return notFound();
    if (draw === null) return NextResponse.json({ error: { code: "not_eligible" } }, { status: 409, headers: NO_STORE });
    return NextResponse.json({ draw }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof CrmError) return crmRefusal(error);
    throw error;
  }
}
