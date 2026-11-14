import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { platformAudit } from "@/server/platform/audit";
import { getSetting } from "@/server/platform/settings";
import { unformatNumber } from "@/lib/number-input";

/**
 * What Studio shows of the quota and what a Servana admin may do to it (ADR-090, part d2). Reading never writes:
 * a row still in an earlier month counts as unused, as the first charge of the new month would make it.
 */

export type QuotaState = "ok" | "near" | "out";

export interface QuotaStatus {
  quota: number;
  used: number;
  remaining: number;
  /** Whole percent used, rounded down, at most 100. */
  percent: number;
  state: QuotaState;
  /** The first day of next month in Asia/Jakarta, as `YYYY-MM-DD`: when the quota is full again. */
  resetsOn: string;
}

/** Whole percent, rounded down, in integer arithmetic only (the money guard of this folder allows no float rounding). */
export function wholePercent(part: number, total: number): number {
  const scaled = part * 100;
  return (scaled - (scaled % total)) / total;
}

export function quotaState(used: number, quota: number): QuotaState {
  if (used >= quota) return "out";
  return used * 5 >= quota * 4 ? "near" : "ok";
}

const MAX_QUOTA = 1_000_000;

export async function getQuotaStatus(db: Kysely<DB>, merchantId: string, now = new Date()): Promise<QuotaStatus> {
  const { rows } = await sql<{ quota: number | null; used: number | null; stale: boolean | null; resets_on: string }>`
    SELECT q.quota, q.used, q.period_start < m.month AS stale, (m.month + interval '1 month')::date::text AS resets_on
    FROM (SELECT date_trunc('month', ${now}::timestamptz AT TIME ZONE 'Asia/Jakarta')::date AS month) m
    LEFT JOIN wa_ai_quota q ON q.merchant_id = ${merchantId}`.execute(db);
  const row = rows[0];
  const quota = row.quota ?? (await getSetting(db, "wa_ai_quota_default"));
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

export class QuotaResetError extends Error {
  /** The `name` of the form field the message is about; without one the form shows it as a general error. */
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

export function parseQuota(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const text = unformatNumber(String(value));
  if (!/^\d{1,7}$/.test(text) || Number(text) > MAX_QUOTA) throw new QuotaResetError(`Kuota: angka bulat 0 sampai ${MAX_QUOTA.toLocaleString("id-ID")}.`, "quota");
  return Number(text);
}

export interface QuotaReset {
  usedBefore: number;
  quotaBefore: number;
  quotaAfter: number;
}

/**
 * Reset by a Servana admin: used back to zero in this month, the quota kept or set, the 80 percent notice open again
 * (`reset_seq` + 1, `warned_at` cleared), and the event written in the same transaction. The caller has checked the
 * actor is a platform admin; this takes no merchant permission because none may reset a quota.
 */
export async function resetAiQuota(db: Kysely<DB>, adminId: string, merchantId: string, newQuota: number | null, now = new Date()): Promise<QuotaReset> {
  return db.transaction().execute(async (trx) => {
    const merchant = await trx.selectFrom("merchants").select("id").where("id", "=", merchantId).where("deleted_at", "is", null).executeTakeFirst();
    if (!merchant) throw new QuotaResetError("Merchant tidak ditemukan.");
    const month = sql<string>`date_trunc('month', ${now}::timestamptz AT TIME ZONE 'Asia/Jakarta')::date`;
    await trx
      .insertInto("wa_ai_quota")
      .values({ merchant_id: merchantId, period_start: month })
      .onConflict((oc) => oc.column("merchant_id").doNothing())
      .execute();
    const before = await trx
      .selectFrom("wa_ai_quota")
      .select(["quota", "used", sql<boolean>`period_start < ${month}`.as("stale")])
      .where("merchant_id", "=", merchantId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const quota = newQuota ?? before.quota;
    const after = await trx
      .updateTable("wa_ai_quota")
      .set({ period_start: sql`GREATEST(period_start, ${month})`, quota, used: 0, warned_at: null, reset_seq: sql`reset_seq + 1`, updated_at: now })
      .where("merchant_id", "=", merchantId)
      .returning("reset_seq")
      .executeTakeFirstOrThrow();
    const usedBefore = before.stale ? 0 : before.used;
    await trx
      .insertInto("wa_ai_quota_events")
      .values({ merchant_id: merchantId, kind: "admin_reset", period_start: month, reset_seq: after.reset_seq, used: usedBefore, quota, actor_id: adminId })
      .execute();
    // The branches start the month again too, or a branch that was full would still refuse after the reset.
    await trx.updateTable("robot_quota_store").set({ used: 0, period_start: sql`GREATEST(period_start, ${month})`, updated_at: now }).where("merchant_id", "=", merchantId).where("channel", "=", "wa").execute();
    // The merchant's request for more WhatsApp quota is answered by this reset or raise; the web request is not.
    await trx.updateTable("robot_quota_requests").set({ resolved_at: now }).where("merchant_id", "=", merchantId).where("channel", "=", "wa").where("resolved_at", "is", null).execute();
    const reset = { usedBefore, quotaBefore: before.quota, quotaAfter: quota };
    // The platform audit row is written in this transaction too: a reset is never recorded in one place only.
    await platformAudit(trx, adminId, { action: "wa_ai_quota_reset", merchantId, detail: { ...reset } }, now);
    return reset;
  });
}
