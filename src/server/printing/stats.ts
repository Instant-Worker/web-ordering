import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * How well a store's printing kept its promise (ADR-027): tickets out within 5 seconds, none printed
 * twice, fewer than 3% left to the cashier. Counted over jobs the app printed on its own: reprints a
 * cashier asked for are left out, and so are jobs from the last SETTLE_MS, which may still be retrying.
 */

/** A job still failing after this long has used its quick retries and needs someone to look. */
const SETTLE_MS = 2 * 60_000;

export const PRINT_TARGET_MS = 5_000;
export const PRINT_TARGET_CASHIER_RATE = 0.03;

export interface PrintStats {
  /** Jobs in the period, apart from reprints and the last few minutes. */
  total: number;
  /** Printed without anyone's help. */
  printed: number;
  /** Share of printed jobs that came out within PRINT_TARGET_MS of being queued; null without any. */
  withinTarget: number | null;
  medianMs: number | null;
  p95Ms: number | null;
  /** Not printed on its own: failed, uncertain, still waiting (no device printed it), or decided by a cashier. */
  needCashier: number;
  needCashierRate: number | null;
  /** Printed on its own after more than one attempt. */
  retried: number;
}

/** The store's print record from `since` to `now`. The caller checks that the store belongs to the merchant. */
export async function printStats(db: Kysely<DB>, storeId: string, since: Date, now = new Date()): Promise<PrintStats> {
  const row = await db
    .selectFrom("print_jobs")
    .select([
      sql<string>`count(*)`.as("total"),
      sql<string>`count(*) filter (where status = 'printed' and resolution is null)`.as("printed"),
      sql<string>`count(*) filter (where status = 'printed' and resolution is null and printed_at - created_at <= ${`${PRINT_TARGET_MS} milliseconds`}::interval)`.as(
        "within_target",
      ),
      sql<number | null>`percentile_cont(0.5) within group (order by extract(epoch from printed_at - created_at) * 1000) filter (where status = 'printed' and resolution is null)`.as(
        "median_ms",
      ),
      sql<number | null>`percentile_cont(0.95) within group (order by extract(epoch from printed_at - created_at) * 1000) filter (where status = 'printed' and resolution is null)`.as(
        "p95_ms",
      ),
      sql<string>`count(*) filter (where status <> 'printed' or resolution is not null)`.as("need_cashier"),
      sql<string>`count(*) filter (where attempts > 1 and status = 'printed' and resolution is null)`.as("retried"),
    ])
    .where("store_id", "=", storeId)
    .where("created_at", ">=", since)
    .where("created_at", "<", new Date(now.getTime() - SETTLE_MS))
    .where("is_reprint", "=", false)
    .executeTakeFirstOrThrow();

  const total = Number(row.total);
  const printed = Number(row.printed);
  const needCashier = Number(row.need_cashier);
  const ms = (value: number | null) => (value === null ? null : Math.round(Number(value)));
  return {
    total,
    printed,
    withinTarget: printed ? Number(row.within_target) / printed : null,
    medianMs: ms(row.median_ms),
    p95Ms: ms(row.p95_ms),
    needCashier,
    needCashierRate: total ? needCashier / total : null,
    retried: Number(row.retried),
  };
}
