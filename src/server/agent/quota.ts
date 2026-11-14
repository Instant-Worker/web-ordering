import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";

/**
 * The monthly question pool of one persona of one merchant (AGT-00, ADR-116). One question costs one unit. A charge is
 * one transaction of conditional statements, so parallel questions on the last unit give one success. It is apart
 * from the Kak Servi pools (`robot_web_quota`, `wa_ai_quota`). Raising it is a later admin step (ADM-06).
 */

export const DEFAULT_AGENT_QUOTA = 1000;

const monthOf = (now: Date) => sql<string>`date_trunc('month', ${now}::timestamptz AT TIME ZONE 'Asia/Jakarta')::date`;

/** Charges one question; returns the month it was counted in (for the refund), or null when the pool is full. */
export async function chargeAgentQuestion(db: Kysely<DB>, merchantId: string, persona: string, now: Date = new Date()): Promise<string | null> {
  return db.transaction().execute(async (trx) => {
    const month = monthOf(now);
    // The first use of a month makes the row, or starts the new month on the old one.
    await sql`
      INSERT INTO agent_quota (merchant_id, persona, period_start, quota, updated_at)
      VALUES (${merchantId}, ${persona}, ${month}, ${DEFAULT_AGENT_QUOTA}, ${now})
      ON CONFLICT (merchant_id, persona) DO UPDATE SET period_start = EXCLUDED.period_start, used = 0, updated_at = ${now}
        WHERE agent_quota.period_start < EXCLUDED.period_start`.execute(trx);
    const { rows } = await sql<{ period_start: string }>`
      UPDATE agent_quota SET used = used + 1, updated_at = ${now}
      WHERE merchant_id = ${merchantId} AND persona = ${persona} AND used < quota
      RETURNING period_start::text`.execute(trx);
    return rows[0]?.period_start ?? null;
  });
}

/** Gives back a charge whose model call failed, to the month it was counted in. A month that has moved on holds nothing to give back. */
export async function refundAgentQuestion(db: Kysely<DB>, merchantId: string, persona: string, period: string, now: Date = new Date()): Promise<void> {
  await sql`UPDATE agent_quota SET used = used - 1, updated_at = ${now}
    WHERE merchant_id = ${merchantId} AND persona = ${persona} AND period_start = ${period}::date AND used > 0`.execute(db);
}
