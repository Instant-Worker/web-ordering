import "server-only";
import { sql, type Kysely } from "kysely";
import { ATTENTION_L2, classifyLevel2, paymentGroup, type Level2Reason, type Level2Status, type PaymentGroup, type SettlementLine } from "@/lib/recon/level2";
import type { DB } from "@/server/db/types";
import { MIDTRANS_SOURCE } from "@/server/payments/midtrans/recon-presets";
import type { ReportFilter } from "@/server/reports/filters";
import { ordersWhere, storesFor, type ReportScope } from "@/server/reports/scope";

/*
 * Reconciliation level 2 (ADR-089 part b): the paid Midtrans payments of the range against the lines of the
 * uploaded reports. Reads only; nothing is written (the result is derived and recomputed on each view). The
 * payments are the same set as level 1 (test orders out through `ordersWhere`). Every query names the merchant
 * of the session; a report line of another merchant never matches, whatever its order id says.
 */

export const LATE_DEFAULT = 3;

export interface Level2Row {
  paymentId: string;
  orderNo: string;
  storeName: string;
  businessDate: string;
  amount: number;
  status: Level2Status;
  reason: Level2Reason;
  actual: number | null;
  diff: number;
  /** Null = the report has no fee column, not "no fee". */
  fee: number | null;
  net: number | null;
  settledOn: string | null;
  /** The late limit (business days) that applied to this payment. */
  lateDays: number;
}

export interface UnknownLine {
  id: string;
  kind: string;
  orderId: string | null;
  transactionId: string | null;
  gross: number;
  settledOn: string | null;
}

export interface Level2View {
  /** False until the merchant has uploaded a report: nothing is judged before that. */
  hasData: boolean;
  rows: Level2Row[];
  unknown: UnknownLine[];
  unknownCount: number;
  lateDays: { default: number; groups: Partial<Record<PaymentGroup, number>> };
  coverage: { from: string; to: string } | null;
}

export async function lateRules(db: Kysely<DB>, merchantId: string): Promise<Level2View["lateDays"]> {
  const settings = await db.selectFrom("recon_settings").select("late_days_default").where("merchant_id", "=", merchantId).executeTakeFirst();
  const rules = await db.selectFrom("recon_late_rules").select(["payment_group", "late_days"]).where("merchant_id", "=", merchantId).execute();
  return { default: settings?.late_days_default ?? LATE_DEFAULT, groups: Object.fromEntries(rules.map((r) => [r.payment_group, r.late_days])) };
}

export async function listLevel2(db: Kysely<DB>, scope: ReportScope, filter: ReportFilter, today: string): Promise<Level2View> {
  const lateDays = await lateRules(db, scope.merchantId);
  const empty: Level2View = { hasData: false, rows: [], unknown: [], unknownCount: 0, lateDays, coverage: null };
  const stores = storesFor(scope, filter.storeId);
  if (stores && stores.length === 0) return empty;
  const range = { ...filter, channel: null };
  const span = await db
    .selectFrom("recon_settlement_lines")
    .select([(eb) => eb.fn.countAll<string>().as("n"), sql<string | null>`min(settled_on)::text`.as("from"), sql<string | null>`max(settled_on)::text`.as("to")])
    .where("merchant_id", "=", scope.merchantId)
    .where("source", "=", MIDTRANS_SOURCE)
    .executeTakeFirstOrThrow();
  if (Number(span.n) === 0) return empty;

  const payments = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .innerJoin("integrations as i", "i.id", "p.integration_id")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "o.store_id").onRef("s.merchant_id", "=", "o.merchant_id"))
    .select([
      "p.id as paymentId", "p.provider_ref as ref", "p.provider_transaction_id as tx", "o.order_no as orderNo", "s.name as storeName", "p.amount",
      sql<string>`o.business_date::text`.as("businessDate"),
      sql<boolean>`EXISTS (SELECT 1 FROM refunds r WHERE r.payment_id = p.id AND r.status = 'succeeded')`.as("refunded"),
    ])
    .where("i.merchant_id", "=", scope.merchantId)
    .where("i.provider_code", "=", "midtrans")
    .where("p.status", "=", "paid")
    .where(ordersWhere(scope, range))
    .orderBy("o.business_date")
    .orderBy("o.order_no")
    .execute();

  const refs = payments.flatMap((p) => (p.ref ? [p.ref] : []));
  const txs = payments.flatMap((p) => (p.tx ? [p.tx] : []));
  const found =
    refs.length + txs.length === 0
      ? []
      : await db
          .selectFrom("recon_settlement_lines")
          .select(["id", "report_kind", "provider_order_id", "provider_transaction_id", "payment_type", "gross_amount", "fee_amount", "net_amount", sql<string | null>`settled_on::text`.as("settledOn")])
          .where("merchant_id", "=", scope.merchantId)
          .where("source", "=", MIDTRANS_SOURCE)
          .where(sql<boolean>`provider_order_id = ANY(${refs}::text[]) OR (provider_order_id IS NULL AND provider_transaction_id = ANY(${txs}::text[]))`)
          .execute();
  const byOrder = new Map<string, typeof found>();
  const byTx = new Map<string, typeof found>();
  for (const l of found) {
    const [map, key] = l.provider_order_id ? [byOrder, l.provider_order_id] : [byTx, l.provider_transaction_id ?? ""];
    map.set(key, [...(map.get(key) ?? []), l]);
  }

  const rows: Level2Row[] = payments.map((p) => {
    const own = [...(p.ref ? (byOrder.get(p.ref) ?? []) : []), ...(p.tx ? (byTx.get(p.tx) ?? []) : [])];
    const lines: SettlementLine[] = own.map((l) => ({
      id: l.id, kind: l.report_kind as SettlementLine["kind"], gross: Number(l.gross_amount), fee: l.fee_amount === null ? null : Number(l.fee_amount),
      net: l.net_amount === null ? null : Number(l.net_amount), settledOn: l.settledOn,
    }));
    const group = paymentGroup(own[0]?.payment_type ?? null);
    const late = lateDays.groups[group] ?? lateDays.default;
    const amount = Number(p.amount);
    const r = classifyLevel2({ amount, refunded: p.refunded, paidOn: p.businessDate, today, lateDays: late, lines });
    return { paymentId: p.paymentId, orderNo: p.orderNo, storeName: p.storeName, businessDate: p.businessDate, amount, status: r.status, reason: r.reason, actual: r.actual, diff: r.diff, fee: r.fee, net: r.net, settledOn: r.settledOn, lateDays: late };
  });

  // Report lines that name no payment of this merchant. A viewer limited to some stores does not see them: they have no store.
  let unknown: UnknownLine[] = [];
  let unknownCount = 0;
  if (!scope.storeIds && !filter.storeId) {
    const orphan = db
      .selectFrom("recon_settlement_lines as l")
      .where("l.merchant_id", "=", scope.merchantId)
      .where("l.source", "=", MIDTRANS_SOURCE)
      // A payout comes after the sale: lines settled up to 30 days after the range belong to it (a report covers 30 days at most).
      .where(sql<boolean>`(l.settled_on IS NULL OR l.settled_on BETWEEN ${range.from}::date AND ${range.to}::date + 30)`)
      .where(sql<boolean>`NOT EXISTS (
        SELECT 1 FROM payments p JOIN integrations i ON i.id = p.integration_id AND i.merchant_id = ${scope.merchantId}::uuid
         WHERE p.provider_ref = l.provider_order_id OR (l.provider_order_id IS NULL AND p.provider_transaction_id = l.provider_transaction_id))`);
    unknownCount = Number((await orphan.select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);
    unknown = (
      await orphan
        .select(["l.id", "l.report_kind", "l.provider_order_id", "l.provider_transaction_id", "l.gross_amount", sql<string | null>`l.settled_on::text`.as("settledOn")])
        .orderBy("l.settled_on")
        .orderBy("l.row_no")
        .limit(200)
        .execute()
    ).map((l) => ({ id: l.id, kind: l.report_kind, orderId: l.provider_order_id, transactionId: l.provider_transaction_id, gross: Number(l.gross_amount), settledOn: l.settledOn }));
  }
  rows.sort((a, b) => ATTENTION_L2[a.status] - ATTENTION_L2[b.status]);
  return { hasData: true, rows, unknown, unknownCount, lateDays, coverage: span.from && span.to ? { from: span.from, to: span.to } : null };
}

/** Saved by staff with `recon.upload`; a blank group means "use the default". */
export async function saveLateRules(db: Kysely<DB>, merchantId: string, value: { default: number; groups: Partial<Record<PaymentGroup, number>> }): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto("recon_settings")
      .values({ merchant_id: merchantId, late_days_default: value.default })
      .onConflict((oc) => oc.column("merchant_id").doUpdateSet({ late_days_default: value.default, updated_at: sql`now()` }))
      .execute();
    await trx.deleteFrom("recon_late_rules").where("merchant_id", "=", merchantId).execute();
    const rules = (Object.entries(value.groups) as [PaymentGroup, number][]).map(([payment_group, late_days]) => ({ merchant_id: merchantId, payment_group, late_days }));
    if (rules.length) await trx.insertInto("recon_late_rules").values(rules).execute();
  });
}
