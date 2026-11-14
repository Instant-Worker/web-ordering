import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { quotaState, wholePercent, type QuotaStatus } from "@/server/order/wa/quota-status";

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

/** The pool of one persona as the panel shows it. Reading never writes: a row of an earlier month counts as unused. */
export async function getAgentQuotaStatus(db: Kysely<DB>, merchantId: string, persona: string, now: Date = new Date()): Promise<QuotaStatus> {
  const { rows } = await sql<{ quota: number | null; used: number | null; stale: boolean | null; resets_on: string }>`
    SELECT q.quota, q.used, q.period_start < m.month AS stale, (m.month + interval '1 month')::date::text AS resets_on
    FROM (SELECT ${monthOf(now)} AS month) m
    LEFT JOIN agent_quota q ON q.merchant_id = ${merchantId} AND q.persona = ${persona}`.execute(db);
  const row = rows[0];
  const quota = row.quota ?? DEFAULT_AGENT_QUOTA;
  const used = row.stale ? 0 : (row.used ?? 0);
  return {
    quota,
    used,
    remaining: Math.max(quota - used, 0),
    percent: quota > 0 ? Math.min(wholePercent(used, quota), 100) : 100,
    state: quotaState(used, quota),
    resetsOn: row.resets_on,
  };
}
