import type { Kysely } from "kysely";
import type { ReceiptDetail } from "@/lib/crm/receipt-detail";
import type { DB } from "@/server/db/types";

type Line = ReceiptDetail["lines"][number];

/** The order's items that count (not voided), dishes first with their customizations under them. */
async function linesOf(db: Kysely<DB>, orderId: string): Promise<Line[]> {
  const rows = await db
    .selectFrom("order_items")
    .select(["id", "parent_order_item_id", "depth", "name_snapshot", "qty", "line_total"])
    .where("order_id", "=", orderId)
    .where("voided_at", "is", null)
    .orderBy("sort_order")
    .orderBy("id")
    .execute();
  const children = new Map<string, typeof rows>();
  for (const row of rows) {
    if (row.parent_order_item_id) children.set(row.parent_order_item_id, [...(children.get(row.parent_order_item_id) ?? []), row]);
  }
  const out: Line[] = [];
  const walk = (row: (typeof rows)[number], depth: number) => {
    out.push({ name: row.name_snapshot, qty: row.qty, lineTotal: Number(row.line_total), depth: Math.min(depth, 1) });
    for (const child of children.get(row.id) ?? []) walk(child, depth + 1);
  };
  for (const row of rows) if (!row.parent_order_item_id) walk(row, 0);
  return out;
}

/** Charges added to the total (service, tax); an inclusive one is already in the prices and is not a line. */
async function feesOf(db: Kysely<DB>, where: { orderId: string } | { sessionId: string }): Promise<{ label: string; amount: number }[]> {
  const rows = await db
    .selectFrom("order_charges")
    .select(["name", "amount"])
    .where("is_inclusive", "=", false)
    .$if("orderId" in where, (q) => q.where("order_id", "=", (where as { orderId: string }).orderId))
    .$if("sessionId" in where, (q) => q.where("table_session_id", "=", (where as { sessionId: string }).sessionId))
    .orderBy("sequence")
    .execute();
  return rows.map((r) => ({ label: r.name, amount: Number(r.amount) }));
}

/**
 * The struk email's detail for one order, from the order's own rows (names as sold, amounts in whole
 * rupiah). A rounding line is added when the order carries one. Nothing here invents a menu or a price.
 */
export async function orderEmailReceipt(
  db: Kysely<DB>,
  order: { id: string; orderNo: string; subtotal: number; discountTotal: number; grandTotal: number; roundingAmount: number },
  input: { branch: string; link: string },
): Promise<ReceiptDetail> {
  const fees = await feesOf(db, { orderId: order.id });
  if (order.roundingAmount !== 0) fees.push({ label: "Pembulatan", amount: order.roundingAmount });
  return { orderNo: order.orderNo, branch: input.branch, lines: await linesOf(db, order.id), subtotal: order.subtotal, discount: order.discountTotal, fees, total: order.grandTotal, link: input.link };
}

/**
 * A table bill's struk email: every order of the bill that went ahead (a heading line per round), then the
 * bill's own subtotal, discount, charges and total, as the WhatsApp struk's "Meja 1, 3 kali pesan".
 * A heading is a line with `heading: true`, no quantity and no amount.
 */
export async function billEmailReceipt(
  db: Kysely<DB>,
  session: { id: string; storeId: string },
  input: { label: string; branch: string; link: string },
): Promise<ReceiptDetail | null> {
  const bill = await db
    .selectFrom("table_sessions")
    .select(["subtotal", "discount_total", "grand_total"])
    .where("id", "=", session.id)
    .where("store_id", "=", session.storeId)
    .executeTakeFirst();
  if (!bill) return null;
  const orders = await db
    .selectFrom("orders")
    .select(["id", "order_no"])
    .where("table_session_id", "=", session.id)
    .where("store_id", "=", session.storeId)
    .where("is_test", "=", false)
    .where("status", "not in", ["cancelled", "expired", "pending_payment"])
    .orderBy("placed_at")
    .orderBy("id")
    .execute();
  const lines: Line[] = [];
  for (const [index, order] of orders.entries()) {
    lines.push({ name: `Pesanan ${index + 1} (${order.order_no})`, qty: 0, lineTotal: 0, depth: 0, heading: true }, ...(await linesOf(db, order.id)));
  }
  return {
    orderNo: input.label,
    branch: input.branch,
    lines,
    subtotal: Number(bill.subtotal),
    discount: Number(bill.discount_total),
    fees: await feesOf(db, { sessionId: session.id }),
    total: Number(bill.grand_total),
    link: input.link,
  };
}
