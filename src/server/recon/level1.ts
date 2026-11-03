import "server-only";
import { sql, type Kysely } from "kysely";
import { EXPLAIN_NOTE_MAX } from "@/lib/recon/limits";
import { classifyLevel1, sortByAttention, type ReconReason, type ReconStatus } from "@/lib/recon/level1";
import type { DB } from "@/server/db/types";
import { readNotificationFacts } from "@/server/payments/midtrans/recon-payload";
import type { ReportFilter } from "@/server/reports/filters";
import { ordersWhere, storesFor, type ReportScope } from "@/server/reports/scope";

/*
 * Reconciliation level 1 (ADR-089): each paid Midtrans payment of the range against the signed notifications
 * stored for it. Reads orders, payments, refunds and webhook_events and never writes them; the only writes are
 * to recon_matches (a derived result) and recon_resolutions (staff notes). Test orders are left out by
 * `ordersWhere`, the same filter every report uses (ADR-058). Every query is scoped by merchant, and the
 * notifications by the payment's own integration, so another merchant's notification never matches.
 */


export class ReconError extends Error {}

export interface Explained {
  at: Date;
  by: string;
  byName: string | null;
  note: string | null;
}

export interface ReconRow {
  /** `1:<payment id>`: the level and the payment, the key staff notes hang on. */
  matchKey: string;
  paymentId: string;
  orderId: string;
  orderNo: string;
  storeId: string;
  storeName: string;
  businessDate: string;
  paidAt: Date | null;
  amount: number;
  status: ReconStatus;
  reason: ReconReason;
  /** What Midtrans recorded, null when there is no figure. */
  actual: number | null;
  diff: number;
  explained: Explained | null;
}

export interface ReconActor {
  merchantId: string;
  /** null = every store. */
  storeIds: readonly string[] | null;
  membershipId: string;
}

const LEVEL = 1;
const keyOf = (paymentId: string) => `${LEVEL}:${paymentId}`;
const KEY = /^1:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const INSERT_CHUNK = 500;

export async function listLevel1(db: Kysely<DB>, scope: ReportScope, filter: ReportFilter): Promise<ReconRow[]> {
  const stores = storesFor(scope, filter.storeId);
  if (stores && stores.length === 0) return [];
  // Reconciliation has no channel filter; ignore one in the URL so the stored result matches the range.
  const range = { ...filter, channel: null };
  const found = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .innerJoin("integrations as i", "i.id", "p.integration_id")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "o.store_id").onRef("s.merchant_id", "=", "o.merchant_id"))
    .select([
      "p.id as paymentId",
      "o.id as orderId",
      "o.order_no as orderNo",
      "o.store_id as storeId",
      "s.name as storeName",
      sql<string>`o.business_date::text`.as("businessDate"),
      "p.paid_at as paidAt",
      "p.amount",
      sql<boolean>`p.verified_via = 'status_check' AND p.provider_transaction_id IS NOT NULL`.as("statusChecked"),
      sql<boolean>`EXISTS (SELECT 1 FROM refunds r WHERE r.payment_id = p.id AND r.status = 'succeeded')`.as("refunded"),
      // Only signed notifications of the payment's own integration, the three fields the match reads, oldest first.
      sql<unknown>`coalesce((
        SELECT jsonb_agg(jsonb_build_object('s', w.payload ->> 'transaction_status', 'f', w.payload ->> 'fraud_status', 'g', w.payload ->> 'gross_amount')
                         ORDER BY w.received_at, w.id)
          FROM webhook_events w
         WHERE w.integration_id = p.integration_id AND w.signature_valid AND w.payload ->> 'order_id' = p.provider_ref), '[]'::jsonb)`.as("events"),
    ])
    .where("i.merchant_id", "=", scope.merchantId)
    .where("i.provider_code", "=", "midtrans")
    .where("p.status", "=", "paid")
    .where(ordersWhere(scope, range))
    .orderBy("o.business_date")
    .orderBy("o.order_no")
    .execute();

  const computed = found.map((row) => {
    const amount = Number(row.amount);
    const notifications = (Array.isArray(row.events) ? row.events : []).flatMap((e) => readNotificationFacts(e) ?? []);
    return { row, amount, result: classifyLevel1({ amount, refunded: row.refunded, statusChecked: row.statusChecked, notifications }) };
  });

  // A page view writes only what changed: the stored rows of the range are read once, a payment whose result
  // is the same is left alone, and rows of payments no longer in the range result are removed. An unchanged
  // range therefore writes nothing, however often it is opened or however wide it is.
  await db.transaction().execute(async (trx) => {
    let stored = trx
      .selectFrom("recon_matches")
      .select(["payment_id", "store_id", sql<string>`business_date::text`.as("business_date"), "status", "reason_code", "expected_amount", "actual_amount", "diff_amount"])
      .where("merchant_id", "=", scope.merchantId)
      .where("level", "=", LEVEL)
      .where(sql<boolean>`business_date BETWEEN ${range.from}::date AND ${range.to}::date`);
    if (stores) stored = stored.where("store_id", "in", [...stores]);
    const before = new Map((await stored.execute()).map((r) => [r.payment_id, r]));

    const values = computed.map(({ row, result }) => ({
      merchant_id: scope.merchantId,
      store_id: row.storeId,
      level: LEVEL,
      payment_id: row.paymentId,
      order_id: row.orderId,
      business_date: row.businessDate,
      status: result.status,
      reason_code: result.reason,
      expected_amount: String(result.expected),
      actual_amount: result.actual === null ? null : String(result.actual),
      diff_amount: String(result.diff),
    }));
    const changed = values.filter((v) => {
      const old = before.get(v.payment_id);
      return (
        !old ||
        old.store_id !== v.store_id ||
        old.business_date !== v.business_date ||
        old.status !== v.status ||
        old.reason_code !== v.reason_code ||
        String(old.expected_amount) !== v.expected_amount ||
        (old.actual_amount === null ? null : String(old.actual_amount)) !== v.actual_amount ||
        String(old.diff_amount) !== v.diff_amount
      );
    });
    const keep = new Set(values.map((v) => v.payment_id));
    const gone = [...before.keys()].filter((id): id is string => id !== null && !keep.has(id));
    for (let i = 0; i < gone.length; i += INSERT_CHUNK) {
      await trx
        .deleteFrom("recon_matches")
        .where("merchant_id", "=", scope.merchantId)
        .where("level", "=", LEVEL)
        .where("payment_id", "in", gone.slice(i, i + INSERT_CHUNK))
        .execute();
    }
    for (let i = 0; i < changed.length; i += INSERT_CHUNK) {
      await trx
        .insertInto("recon_matches")
        .values(changed.slice(i, i + INSERT_CHUNK))
        .onConflict((oc) =>
          oc.columns(["merchant_id", "level", "payment_id"]).doUpdateSet((eb) => ({
            store_id: eb.ref("excluded.store_id"),
            business_date: eb.ref("excluded.business_date"),
            status: eb.ref("excluded.status"),
            reason_code: eb.ref("excluded.reason_code"),
            expected_amount: eb.ref("excluded.expected_amount"),
            actual_amount: eb.ref("excluded.actual_amount"),
            diff_amount: eb.ref("excluded.diff_amount"),
            matched_at: sql`now()`,
          })),
        )
        .execute();
    }
  });

  const explained = await currentExplanations(db, scope.merchantId, computed.map(({ row }) => keyOf(row.paymentId)));
  const rows: ReconRow[] = computed.map(({ row, amount, result }) => ({
    matchKey: keyOf(row.paymentId),
    paymentId: row.paymentId,
    orderId: row.orderId,
    orderNo: row.orderNo,
    storeId: row.storeId,
    storeName: row.storeName,
    businessDate: row.businessDate,
    paidAt: row.paidAt,
    amount,
    status: result.status,
    reason: result.reason,
    actual: result.actual,
    diff: result.diff,
    explained: explained.get(keyOf(row.paymentId)) ?? null,
  }));
  return sortByAttention(rows);
}

/** The newest note per key, where it is "explained" (an undone note is no longer shown). */
async function currentExplanations(db: Kysely<DB>, merchantId: string, keys: string[]): Promise<Map<string, Explained>> {
  const out = new Map<string, Explained>();
  if (keys.length === 0) return out;
  const rows = await db
    .selectFrom("recon_resolutions as r")
    .innerJoin("memberships as m", "m.id", "r.acted_by")
    .leftJoin("users as u", "u.id", "m.user_id")
    .select(["r.match_key", "r.action", "r.note", "r.acted_by", "r.acted_at", "u.full_name"])
    .distinctOn("r.match_key")
    .where("r.merchant_id", "=", merchantId)
    .where("r.match_key", "in", keys)
    .orderBy("r.match_key")
    .orderBy("r.acted_at", "desc")
    .orderBy("r.id", "desc")
    .execute();
  for (const r of rows) if (r.action === "explained") out.set(r.match_key, { at: r.acted_at, by: r.acted_by, byName: r.full_name, note: r.note });
  return out;
}

async function recordAction(db: Kysely<DB>, actor: ReconActor, matchKey: string, action: "explained" | "undone", note: string | null): Promise<void> {
  const payment = KEY.exec(matchKey)?.[1];
  const text = note?.trim() || null;
  if (!payment) throw new ReconError("Baris tidak ditemukan.");
  if (text && text.length > EXPLAIN_NOTE_MAX) throw new ReconError(`Catatan paling banyak ${EXPLAIN_NOTE_MAX} huruf.`);
  // The key comes from the browser: it must name a stored result of this merchant, in a store the actor may see.
  // The row is locked for the check and the insert, so two taps at once are handled one after the other.
  await db.transaction().execute(async (trx) => {
    let match = trx.selectFrom("recon_matches").select("status").where("merchant_id", "=", actor.merchantId).where("level", "=", LEVEL).where("payment_id", "=", payment);
    if (actor.storeIds) match = match.where("store_id", "in", actor.storeIds.length ? [...actor.storeIds] : [randomZeroUuid]);
    const found = await match.forUpdate().executeTakeFirst();
    if (!found) throw new ReconError("Baris tidak ditemukan.");
    if (action === "explained" && found.status === "cocok") throw new ReconError("Baris yang cocok tidak perlu ditandai.");
    const current = await currentExplanations(trx, actor.merchantId, [matchKey]);
    // A second tap on the same state writes nothing, so a double click leaves one note.
    if (current.has(matchKey) === (action === "explained")) return;
    await trx.insertInto("recon_resolutions").values({ merchant_id: actor.merchantId, match_key: matchKey, action, note: text, acted_by: actor.membershipId }).execute();
  });
}

const randomZeroUuid = "00000000-0000-0000-0000-000000000000";

export const explainMatch = (db: Kysely<DB>, actor: ReconActor, matchKey: string, note: string | null) => recordAction(db, actor, matchKey, "explained", note);
export const undoExplained = (db: Kysely<DB>, actor: ReconActor, matchKey: string, note: string | null) => recordAction(db, actor, matchKey, "undone", note);
