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

/**
 * Charges added to the total (service, tax); an inclusive one is already in the prices and is not a line.
 * Over several orders (a table bill) the same charge is summed into one line, in the order it is applied.
 */
async function feesOf(db: Kysely<DB>, orderIds: string[]): Promise<{ label: string; amount: number }[]> {
  if (!orderIds.length) return [];
  const rows = await db
    .selectFrom("order_charges")
    .select(["name", "sequence", (eb) => eb.fn.sum<string>("amount").as("amount")])
    .where("order_id", "in", orderIds)
    .where("is_inclusive", "=", false)
    .groupBy(["name", "sequence"])
    .orderBy("sequence")
    .orderBy("name")
    .execute();
  return rows.map((r) => ({ label: r.name, amount: Number(r.amount) }));
}

/** The orders a table bill counts: the ones that went ahead (not cancelled), no test order. The WhatsApp label and this email share it. */
export async function billOrders(db: Kysely<DB>, storeId: string, sessionId: string): Promise<{ id: string; order_no: string }[]> {
  return db
    .selectFrom("orders")
    .select(["id", "order_no"])
    .where("table_session_id", "=", sessionId)
    .where("store_id", "=", storeId)
    .where("is_test", "=", false)
    .where("status", "<>", "cancelled")
    .orderBy("placed_at")
    .orderBy("id")
    .execute();
}

const PAYMENT_WORDS: Record<string, string> = { qris: "QRIS", cash_at_counter: "Bayar di kasir" };

/** How the order was paid, in the struk's words, only when every paid payment used one method we name. Nothing is guessed. */
async function paymentOf(db: Kysely<DB>, orderIds: string[]): Promise<string | undefined> {
  if (!orderIds.length) return undefined;
  const rows = await db
    .selectFrom("payments as p")
    .innerJoin("merchant_payment_methods as m", "m.id", "p.merchant_payment_method_id")
    .select("m.payment_method_code as code")
    .where("p.order_id", "in", orderIds)
    .where("p.status", "=", "paid")
    .execute();
  const codes = new Set(rows.map((r) => r.code));
  return codes.size === 1 ? PAYMENT_WORDS[[...codes][0]!] : undefined;
}

async function tableCode(db: Kysely<DB>, tableId: string | null): Promise<string | null> {
  if (!tableId) return null;
  return (await db.selectFrom("dining_tables").select("code").where("id", "=", tableId).executeTakeFirst())?.code ?? null;
}

/**
 * The struk email's detail for one order, from the order's own rows (names as sold, amounts in whole
 * rupiah). A rounding line is added when the order carries one. Nothing here invents a menu or a price.
 */
export async function orderEmailReceipt(
  db: Kysely<DB>,
  order: { id: string; orderNo: string; channel: string; tableId: string | null; subtotal: number; discountTotal: number; grandTotal: number; roundingAmount: number },
  input: { branch: string; link: string },
): Promise<ReceiptDetail> {
  const fees = await feesOf(db, [order.id]);
  if (order.roundingAmount !== 0) fees.push({ label: "Pembulatan", amount: order.roundingAmount });
  const table = await tableCode(db, order.tableId);
  const orderMode = table ? `Meja ${table}` : order.channel === "takeaway" ? "Ambil sendiri" : order.channel === "dine_in" ? "Makan di tempat" : undefined;
  const payment = await paymentOf(db, [order.id]);
  return {
    orderNo: order.orderNo,
    branch: input.branch,
    lines: await linesOf(db, order.id),
    subtotal: order.subtotal,
    discount: order.discountTotal,
    fees,
    total: order.grandTotal,
    link: input.link,
    ...(orderMode ? { orderMode } : {}),
    ...(payment ? { payment } : {}),
  };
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
    .select(["subtotal", "discount_total", "grand_total", "table_id"])
    .where("id", "=", session.id)
    .where("store_id", "=", session.storeId)
    .executeTakeFirst();
  if (!bill) return null;
  const orders = await billOrders(db, session.storeId, session.id);
  const lines: Line[] = [];
  for (const [index, order] of orders.entries()) {
    lines.push({ name: `Pesanan ${index + 1} (${order.order_no})`, qty: 0, lineTotal: 0, depth: 0, heading: true }, ...(await linesOf(db, order.id)));
  }
  const fees = await feesOf(db, orders.map((o) => o.id));
  // The bill's total is the sum of the orders' totals, which already carry each order's rounding.
  const rounding = orders.length
    ? Number((await db.selectFrom("orders").select((eb) => eb.fn.sum<string>("rounding_amount").as("n")).where("id", "in", orders.map((o) => o.id)).executeTakeFirstOrThrow()).n ?? 0)
    : 0;
  if (rounding !== 0) fees.push({ label: "Pembulatan", amount: rounding });
  const table = await tableCode(db, bill.table_id);
  const payment = await paymentOf(db, orders.map((o) => o.id));
  return {
    orderNo: input.label,
    branch: input.branch,
    lines,
    subtotal: Number(bill.subtotal),
    discount: Number(bill.discount_total),
    fees,
    total: Number(bill.grand_total),
    link: input.link,
    ...(table ? { orderMode: `Meja ${table}` } : {}),
    ...(payment ? { payment } : {}),
  };
}
