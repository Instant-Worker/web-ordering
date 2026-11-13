import { sql, type Kysely } from "kysely";
import { settingValueSql } from "@/server/platform/settings";
import type { DB } from "@/server/db/types";

type Db = Kysely<DB>;

/*
 * The monthly quota of model replies per merchant (ADR-090, part c): 5,000 a month by Asia/Jakarta calendar, a
 * notice at 80 percent used, leftover not carried over. One reply is one inbound message the model read. Every
 * change is one conditional SQL statement, so twenty messages at the same time on the last unit give one success.
 */

export type ChargeResult = "charged" | "already" | "exhausted";

/** The branch's own cap is used up: thrown inside the charge so the merchant's count and the mark roll back with it. */
class StoreFull extends Error {}

/** The first day of the Jakarta month `now` falls in, as SQL, so the month never depends on the server's zone. */
const monthOf = (now: Date) => sql<string>`date_trunc('month', ${now}::timestamptz AT TIME ZONE 'Asia/Jakarta')::date`;

/**
 * Charges one inbound message to the merchant's quota, once. A message already charged (read again after a crash)
 * is "already" and costs nothing more. "exhausted" charges nothing and leaves the message uncharged: the merchant total
 * is used up, or the branch has a cap of its own (ROB-01c) and has used it, which leaves the other branches untouched.
 */
export async function chargeAiReply(db: Db, merchantId: string, storeId: string, messageId: string, now: Date): Promise<ChargeResult> {
  try {
    return await charge(db, merchantId, storeId, messageId, now);
  } catch (error) {
    if (error instanceof StoreFull) return "exhausted";
    throw error;
  }
}

async function charge(db: Db, merchantId: string, storeId: string, messageId: string, now: Date): Promise<ChargeResult> {
  return db.transaction().execute(async (trx) => {
    const marked = await trx
      .updateTable("wa_order_messages")
      .set({ ai_charged_at: now })
      .where("id", "=", messageId)
      .where("ai_charged_at", "is", null)
      .returning("id")
      .executeTakeFirst();
    if (!marked) return "already";
    // The first use of a month makes the row, or starts the new month on the old one (used and the notice reset).
    const month = monthOf(now);
    const upsert = await sql<{ inserted: boolean; period_start: string; quota: number; reset_seq: number }>`
      INSERT INTO wa_ai_quota (merchant_id, period_start, quota, updated_at)
      VALUES (${merchantId}, ${month}, ${settingValueSql("wa_ai_quota_default")}, ${now})
      ON CONFLICT (merchant_id) DO UPDATE SET period_start = EXCLUDED.period_start, used = 0, warned_at = NULL, updated_at = ${now}
        WHERE wa_ai_quota.period_start < EXCLUDED.period_start
      RETURNING (xmax = 0) AS inserted, period_start::text, quota, reset_seq`.execute(trx);
    const rolled = upsert.rows[0];
    if (rolled && !rolled.inserted) {
      await trx
        .insertInto("wa_ai_quota_events")
        .values({ merchant_id: merchantId, kind: "month_roll", period_start: rolled.period_start, reset_seq: rolled.reset_seq, used: 0, quota: rolled.quota })
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
    const used = await sql<{ used: number; quota: number; period_start: string; reset_seq: number }>`
      UPDATE wa_ai_quota SET used = used + 1, updated_at = ${now}
      WHERE merchant_id = ${merchantId} AND used < quota
      RETURNING used, quota, period_start::text, reset_seq`.execute(trx);
    if (used.rows.length === 0) {
      // Nothing to charge: the mark goes back with the rest of this transaction's work.
      await trx.updateTable("wa_order_messages").set({ ai_charged_at: null }).where("id", "=", messageId).execute();
      const row = await trx.selectFrom("wa_ai_quota").select(["period_start", "reset_seq", "used", "quota"]).where("merchant_id", "=", merchantId).executeTakeFirst();
      if (row) {
        await trx
          .insertInto("wa_ai_quota_events")
          .values({ merchant_id: merchantId, kind: "exhausted", period_start: row.period_start, reset_seq: row.reset_seq, used: row.used, quota: row.quota })
          .onConflict((oc) => oc.doNothing())
          .execute();
      }
      return "exhausted";
    }
    // The branch's count, in the same transaction. No row or no cap: it only counts. A later month starts again at 1.
    const stale = sql<boolean>`robot_quota_store.period_start < excluded.period_start`;
    const branch = await trx
      .insertInto("robot_quota_store")
      .values({ merchant_id: merchantId, store_id: storeId, channel: "wa", period_start: month, used: 1, updated_at: now })
      .onConflict((oc) =>
        oc
          .columns(["merchant_id", "store_id", "channel"])
          .doUpdateSet({
            used: sql`CASE WHEN ${stale} THEN 1 ELSE robot_quota_store.used + 1 END`,
            // Only forward: a worker whose clock is a little behind must not move the month back.
            period_start: sql`CASE WHEN ${stale} THEN excluded.period_start ELSE robot_quota_store.period_start END`,
            updated_at: now,
          })
          .where(sql<boolean>`robot_quota_store.quota IS NULL OR (CASE WHEN ${stale} THEN 0 ELSE robot_quota_store.used END) < robot_quota_store.quota`),
      )
      .returning("store_id")
      .execute();
    if (branch.length === 0) throw new StoreFull();
    // The refund goes back to the period this charge was counted in, whatever month it is by then or by the caller's clock.
    await trx.updateTable("wa_order_messages").set({ ai_charged_period: used.rows[0].period_start as never }).where("id", "=", messageId).execute();
    return "charged";
  });
}

/** Gives back the charge of a message whose model call failed. Once: a message not charged gives nothing back. */
export async function refundAiReply(db: Db, merchantId: string, storeId: string, messageId: string, now: Date): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    // The row is locked first: RETURNING would show the cleared value, and the period is what the refund needs.
    const charged = await sql<{ period: string | null }>`
      SELECT ai_charged_period::text AS period FROM wa_order_messages WHERE id = ${messageId} AND ai_charged_at IS NOT NULL FOR UPDATE`.execute(trx);
    if (charged.rows.length === 0) return false;
    await sql`UPDATE wa_order_messages SET ai_charged_at = NULL, ai_charged_period = NULL WHERE id = ${messageId}`.execute(trx);
    const unmarked = charged;
    // A quota row that has moved on to a later month no longer holds this charge: nothing to give back.
    const period = unmarked.rows[0].period;
    if (period) await sql`UPDATE wa_ai_quota SET used = used - 1, updated_at = ${now} WHERE merchant_id = ${merchantId} AND period_start = ${period}::date AND used > 0`.execute(trx);
    if (period) {
      await trx
        .updateTable("robot_quota_store")
        .set({ used: sql`used - 1`, updated_at: now })
        .where("merchant_id", "=", merchantId)
        .where("store_id", "=", storeId)
        .where("channel", "=", "wa")
        .where(sql<boolean>`period_start = ${period}::date AND used > 0`)
        .execute();
    }
    return true;
  });
}

export interface QuotaWarning {
  periodStart: string;
  resetSeq: number;
  used: number;
  quota: number;
}

/**
 * Whoever calls this while 80 percent or more is used and the notice is not yet given gets the warning, and only
 * one caller does: the winner of a conditional update. `giveBackWarning` reopens it when nobody could be told.
 */
export async function claimQuotaWarning(db: Db, merchantId: string, now: Date): Promise<QuotaWarning | null> {
  const won = await sql<{ used: number; quota: number; period_start: string; reset_seq: number }>`
    UPDATE wa_ai_quota SET warned_at = ${now}
    WHERE merchant_id = ${merchantId} AND warned_at IS NULL AND quota > 0 AND used * 5 >= quota * 4
    RETURNING used, quota, period_start::text, reset_seq`.execute(db);
  const row = won.rows[0];
  if (!row) return null;
  await db
    .insertInto("wa_ai_quota_events")
    .values({ merchant_id: merchantId, kind: "warn80", period_start: row.period_start, reset_seq: row.reset_seq, used: row.used, quota: row.quota })
    .onConflict((oc) => oc.doNothing())
    .execute();
  return { periodStart: row.period_start, resetSeq: row.reset_seq, used: row.used, quota: row.quota };
}

export async function giveBackWarning(db: Db, merchantId: string, warning: QuotaWarning): Promise<void> {
  await db.updateTable("wa_ai_quota").set({ warned_at: null }).where("merchant_id", "=", merchantId).where("reset_seq", "=", warning.resetSeq).execute();
  await db
    .deleteFrom("wa_ai_quota_events")
    .where("merchant_id", "=", merchantId)
    .where("kind", "=", "warn80")
    .where(sql<boolean>`period_start = ${warning.periodStart}::date`)
    .where("reset_seq", "=", warning.resetSeq)
    .execute();
}
