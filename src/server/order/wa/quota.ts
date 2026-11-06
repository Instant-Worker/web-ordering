import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";

type Db = Kysely<DB>;

/*
 * The monthly quota of model replies per merchant (ADR-090, part c): 5,000 a month by Asia/Jakarta calendar, a
 * notice at 80 percent used, leftover not carried over. One reply is one inbound message the model read. Every
 * change is one conditional SQL statement, so twenty messages at the same time on the last unit give one success.
 */

export const DEFAULT_WA_AI_QUOTA = 5000;

export type ChargeResult = "charged" | "already" | "exhausted";

/** The first day of the Jakarta month `now` falls in, as SQL, so the month never depends on the server's zone. */
const monthOf = (now: Date) => sql<string>`date_trunc('month', ${now}::timestamptz AT TIME ZONE 'Asia/Jakarta')::date`;

/**
 * Charges one inbound message to the merchant's quota, once. A message already charged (read again after a crash)
 * is "already" and costs nothing more. "exhausted" charges nothing and leaves the message uncharged.
 */
export async function chargeAiReply(db: Db, merchantId: string, messageId: string, now: Date): Promise<ChargeResult> {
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
      INSERT INTO wa_ai_quota (merchant_id, period_start, updated_at)
      VALUES (${merchantId}, ${month}, ${now})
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
    // The refund goes back to the period this charge was counted in, whatever month it is by then or by the caller's clock.
    await trx.updateTable("wa_order_messages").set({ ai_charged_period: used.rows[0].period_start as never }).where("id", "=", messageId).execute();
    return "charged";
  });
}

/** Gives back the charge of a message whose model call failed. Once: a message not charged gives nothing back. */
export async function refundAiReply(db: Db, merchantId: string, messageId: string, now: Date): Promise<boolean> {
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
