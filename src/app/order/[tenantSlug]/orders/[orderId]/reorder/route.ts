import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { GUEST_ORDER_SOURCES } from "@/server/order/place";
import { reorderLines } from "@/lib/ordering/reorder";

// "Pesan lagi" on the history page: what an old order held, by dish and option id, and where it was placed.
// No price and no availability: the page sets the dishes against its own current menu, and checkout prices
// the cart again. The order id is the guest's key, as for the route above (ADR-041).
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_request: Request, ctx: { params: Promise<{ tenantSlug: string; orderId: string }> }) {
  const { tenantSlug, orderId } = await ctx.params;
  const notFound = () => NextResponse.json({ error: { code: "not_found" } }, { status: 404 });
  if (!process.env.DATABASE_URL || !UUID.test(orderId)) return notFound();
  const db = getDb();
  const merchant = await db
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", tenantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) return notFound();
  const id = orderId.toLowerCase();
  const order = await db
    .selectFrom("orders")
    .select(["store_id"])
    .where("id", "=", id)
    .where("merchant_id", "=", merchant.id)
    .where("source", "in", [...GUEST_ORDER_SOURCES])
    .executeTakeFirst();
  if (!order) return notFound();
  const rows = await db
    .selectFrom("order_items")
    .select(["id", "parent_order_item_id", "dish_id", "customization_option_id", "qty", "note", "name_snapshot"])
    .where("order_id", "=", id)
    .where("voided_at", "is", null)
    .orderBy("depth")
    .orderBy("sort_order")
    .execute();
  return NextResponse.json({ storeId: order.store_id, lines: reorderLines(rows) }, { headers: { "cache-control": "no-store" } });
}
