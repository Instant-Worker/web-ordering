import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { maskPhone } from "@/server/crm/contact";
import { getGuestOrder, type PlacedGuestOrder } from "@/server/order/place";
import { keptAmount } from "@/server/payments/settlement";
import { billOfSession } from "@/server/order/table-service";
import type { GuestTableBill } from "@/types/ordering";

export interface CounterReceipt {
  kind: "order";
  order: PlacedGuestOrder;
  storeName: string;
  /** The branch's time zone, for the order's time. */
  timeZone: string;
  /** "+62 812-****-7890": the guest can tell it is theirs; nobody else learns the number. */
  phoneMasked: string;
}

/** A table bill's struk (#598): every order on the bill, what it came to, and how it was paid. */
export interface BillReceipt {
  kind: "bill";
  bill: GuestTableBill;
  tableCode: string;
  /** Each paid payment on the bill, by the method's name as the merchant shows it ("Tunai", "QRIS"). */
  payments: { method: string; amount: number }[];
  /** When the bill was paid in full: the last payment. */
  paidAt: string | null;
  storeName: string;
  timeZone: string;
  phoneMasked: string;
}

const TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
const BILL_PAID = ["paid", "closed"];

/**
 * The receipt behind a receipt link (#402, R-ORD-7-02): only what the paper receipt shows. No staff
 * name, no member, no points balance. The token must belong to an order of this merchant, which must
 * be active; a test order never has one (the cashier's command refuses it). An order on a table's
 * bill opens the bill's page, once that bill is paid in full (#598).
 */
export async function getReceipt(db: Kysely<DB>, merchantSlug: string, token: string): Promise<CounterReceipt | BillReceipt | null> {
  if (!TOKEN.test(token)) return null;
  const row = await db
    .selectFrom("order_receipts as r")
    .innerJoin("merchants as m", "m.id", "r.merchant_id")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "r.store_id").onRef("s.merchant_id", "=", "r.merchant_id"))
    .innerJoin("orders as o", (join) => join.onRef("o.id", "=", "r.order_id").onRef("o.merchant_id", "=", "r.merchant_id"))
    .select(["r.merchant_id", "r.store_id", "r.order_id", "r.phone", "s.name as store_name", "s.timezone", "o.table_session_id"])
    .where("r.token", "=", token)
    .where("m.slug", "=", merchantSlug)
    .where("m.status", "=", "active")
    .where("m.deleted_at", "is", null)
    .executeTakeFirst();
  if (!row) return null;
  const common = { storeName: row.store_name, timeZone: row.timezone, phoneMasked: maskPhone(row.phone) };

  if (row.table_session_id) {
    // A test order (ADR-058) opens no struk page, as for a single order.
    const test = await db
      .selectFrom("orders")
      .select("id")
      .where("merchant_id", "=", row.merchant_id)
      .where("id", "=", row.order_id)
      .where("is_test", "=", true)
      .executeTakeFirst();
    if (test) return null;
    const session = await db
      .selectFrom("table_sessions as t")
      .innerJoin("dining_tables as d", "d.id", "t.table_id")
      .select(["t.id", "d.code"])
      .where("t.id", "=", row.table_session_id)
      .where("t.store_id", "=", row.store_id)
      .where("t.status", "in", BILL_PAID)
      .executeTakeFirst();
    if (!session) return null;
    const [bill, paid] = await Promise.all([
      billOfSession(db, row.store_id, session.id),
      db
        .selectFrom("payments as p")
        // A method removed since still leaves its payment on the struk, under a plain label.
        .leftJoin("merchant_payment_methods as mp", (join) => join.onRef("mp.id", "=", "p.merchant_payment_method_id").on("mp.merchant_id", "=", row.merchant_id))
        .leftJoin("payment_methods as pm", "pm.code", "mp.payment_method_code")
        // What the payment keeps after refunds, as Counter counts it; money given back is not shown.
        .select(["pm.display_name", keptAmount("p").as("kept"), "p.paid_at"])
        // Paid on the bill itself, or on one of its orders: both count toward the bill's total.
        .where((eb) =>
          eb.or([
            eb("p.table_session_id", "=", session.id),
            eb("p.order_id", "in", eb.selectFrom("orders as bo").select("bo.id").where("bo.table_session_id", "=", session.id).where("bo.merchant_id", "=", row.merchant_id)),
          ]),
        )
        .where("p.status", "=", "paid")
        .orderBy("p.paid_at")
        .orderBy("p.created_at")
        .execute(),
    ]);
    const kept = paid.filter((p) => Number(p.kept) > 0);
    const last = kept.map((p) => p.paid_at).filter((at): at is Date => at !== null).at(-1);
    return {
      kind: "bill",
      bill,
      tableCode: session.code,
      payments: kept.map((p) => ({ method: p.display_name ?? "Pembayaran", amount: Number(p.kept) })),
      paidAt: last ? last.toISOString() : null,
      ...common,
    };
  }

  const order = await getGuestOrder(db, row.merchant_id, row.order_id, ["web", "qr_table", "console", "whatsapp"]);
  if (!order || order.isTest) return null;
  return { kind: "order", order, ...common };
}
