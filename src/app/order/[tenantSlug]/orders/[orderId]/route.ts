import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { getGuestOrder } from "@/server/order/place";

// The status page polls this; an order id is a random UUID the guest got back when placing it.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_request: Request, ctx: { params: Promise<{ tenantSlug: string; orderId: string }> }) {
  const { tenantSlug, orderId } = await ctx.params;
  if (!process.env.DATABASE_URL || !UUID.test(orderId)) return NextResponse.json({ error: { code: "not_found" } }, { status: 404 });
  const db = getDb();
  // The order id is the guest's key to their order (it is in the status link they may share), so no
  // entry cookie is asked for; a suspended merchant's orders are not served.
  const merchant = await db
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", tenantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  const order = merchant ? await getGuestOrder(db, merchant.id, orderId.toLowerCase()) : null;
  if (!order) return NextResponse.json({ error: { code: "not_found" } }, { status: 404 });
  return NextResponse.json({ order }, { headers: { "cache-control": "no-store" } });
}
