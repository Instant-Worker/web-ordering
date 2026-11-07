import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";

/**
 * The web quota of Kak Servi (ROB-02b, ADR-107): one model message on the web chat costs one unit from the merchant's
 * web pool (`robot_web_quota`, 5,000 a month by default) and one from the branch's web count (`robot_quota_store`,
 * channel 'web', with an optional cap of its own). It is apart from the WhatsApp pool (`wa_ai_quota`). Each charge is
 * one transaction of conditional statements, so parallel messages on the last unit give one success; a branch at its
 * cap leaves the merchant pool and the other branches untouched.
 */

export const DEFAULT_WEB_AI_QUOTA = 5000;

/** The branch's own cap is used up: thrown inside the charge so the merchant's count rolls back with it. */
class BranchFull extends Error {}

const monthOf = (now: Date) => sql<string>`date_trunc('month', ${now}::timestamptz AT TIME ZONE 'Asia/Jakarta')::date`;

/** Charges one model message; returns the month it was counted in (for the refund), or null when the pool or the branch is full. */
export async function chargeWebReply(db: Kysely<DB>, merchantId: string, storeId: string, now: Date): Promise<string | null> {
  try {
    return await db.transaction().execute(async (trx) => {
      const month = monthOf(now);
      // The first use of a month makes the row, or starts the new month on the old one.
      await sql`
        INSERT INTO robot_web_quota (merchant_id, period_start, quota, updated_at)
        VALUES (${merchantId}, ${month}, ${DEFAULT_WEB_AI_QUOTA}, ${now})
        ON CONFLICT (merchant_id) DO UPDATE SET period_start = EXCLUDED.period_start, used = 0, updated_at = ${now}
          WHERE robot_web_quota.period_start < EXCLUDED.period_start`.execute(trx);
      const pool = await sql<{ period_start: string }>`
        UPDATE robot_web_quota SET used = used + 1, updated_at = ${now}
        WHERE merchant_id = ${merchantId} AND used < quota
        RETURNING period_start::text`.execute(trx);
      if (pool.rows.length === 0) return null;
      const stale = sql<boolean>`robot_quota_store.period_start < excluded.period_start`;
      const branch = await trx
        .insertInto("robot_quota_store")
        .values({ merchant_id: merchantId, store_id: storeId, channel: "web", period_start: month, used: 1, updated_at: now })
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
      if (branch.length === 0) throw new BranchFull();
      return pool.rows[0].period_start;
    });
  } catch (error) {
    if (error instanceof BranchFull) return null;
    throw error;
  }
}

/** Gives back a charge whose model call failed, to the month it was counted in. A month that has moved on holds nothing to give back. */
export async function refundWebReply(db: Kysely<DB>, merchantId: string, storeId: string, period: string, now: Date): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`UPDATE robot_web_quota SET used = used - 1, updated_at = ${now} WHERE merchant_id = ${merchantId} AND period_start = ${period}::date AND used > 0`.execute(trx);
    await trx
      .updateTable("robot_quota_store")
      .set({ used: sql`used - 1`, updated_at: now })
      .where("merchant_id", "=", merchantId)
      .where("store_id", "=", storeId)
      .where("channel", "=", "web")
      .where(sql<boolean>`period_start = ${period}::date AND used > 0`)
      .execute();
  });
}
