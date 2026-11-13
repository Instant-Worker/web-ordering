import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { QuotaResetError, quotaState, wholePercent, type QuotaStatus } from "@/server/order/wa/quota-status";
import { getSetting, settingValueSql } from "@/server/platform/settings";
import { platformAudit } from "@/server/platform/audit";

/**
 * The web quota of Kak Servi (ROB-02b, ADR-107): one model message on the web chat costs one unit from the merchant's
 * web pool (`robot_web_quota`, 5,000 a month by default) and one from the branch's web count (`robot_quota_store`,
 * channel 'web', with an optional cap of its own). It is apart from the WhatsApp pool (`wa_ai_quota`). Each charge is
 * one transaction of conditional statements, so parallel messages on the last unit give one success; a branch at its
 * cap leaves the merchant pool and the other branches untouched. Studio reads the pool (`getWebQuotaStatus`); only a
 * Servana admin changes it (`adjustWebQuota`, ROB-01e).
 */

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
        VALUES (${merchantId}, ${month}, ${settingValueSql("web_ai_quota_default")}, ${now})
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

/** The web pool as Studio shows it. Reading never writes: a row of an earlier month counts as unused, as the first charge of the new month would make it. */
export async function getWebQuotaStatus(db: Kysely<DB>, merchantId: string, now = new Date()): Promise<QuotaStatus> {
  const { rows } = await sql<{ quota: number | null; used: number | null; stale: boolean | null; resets_on: string }>`
    SELECT q.quota, q.used, q.period_start < m.month AS stale, (m.month + interval '1 month')::date::text AS resets_on
    FROM (SELECT ${monthOf(now)} AS month) m
    LEFT JOIN robot_web_quota q ON q.merchant_id = ${merchantId}`.execute(db);
  const row = rows[0];
  const quota = row.quota ?? (await getSetting(db, "web_ai_quota_default"));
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

export interface WebQuotaChange {
  /** The new pool size; null keeps the current one. */
  quota: number | null;
  /** Start this month's count again at zero, in the pool and in every branch. */
  resetUsed: boolean;
  /** Why, written to the audit row. */
  reason: string;
}

const MAX_REASON = 500;

/** The reason a Servana admin types: required, so every change to the pool says why. */
export function parseReason(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "" || text.length > MAX_REASON) throw new QuotaResetError(`Alasan wajib diisi, paling banyak ${MAX_REASON} karakter.`, "reason");
  return text;
}

/**
 * Raises or resets the web pool by a Servana admin, and closes the merchant's open web request. The audit row with the
 * reason is written in the same transaction. The caller has checked the actor is a platform admin.
 */
export async function adjustWebQuota(db: Kysely<DB>, adminId: string, merchantId: string, change: WebQuotaChange, now = new Date()) {
  if (change.quota === null && !change.resetUsed) throw new QuotaResetError("Isi kuota baru atau pilih kosongkan pemakaian.");
  return db.transaction().execute(async (trx) => {
    // The same lock as saveStoreQuotas, so a branch cap saved at the same moment cannot pass the new pool.
    const merchant = await trx.selectFrom("merchants").select("id").where("id", "=", merchantId).where("deleted_at", "is", null).forUpdate().executeTakeFirst();
    if (!merchant) throw new QuotaResetError("Merchant tidak ditemukan.");
    if (change.quota !== null) {
      // The branch caps may not pass the pool (saveStoreQuotas keeps this); the same branches count: active and not deleted.
      const caps = await trx
        .selectFrom("robot_quota_store as q")
        .innerJoin("stores as s", "s.id", "q.store_id")
        .select(sql<string>`COALESCE(SUM(q.quota), 0)`.as("sum"))
        .where("q.merchant_id", "=", merchantId)
        .where("q.channel", "=", "web")
        .where("s.is_active", "=", true)
        .where("s.deleted_at", "is", null)
        .executeTakeFirstOrThrow();
      const sum = Number(caps.sum);
      if (sum > change.quota) {
        throw new QuotaResetError(`Jumlah batas cabang (${sum.toLocaleString("id-ID")}) melebihi kuota baru (${change.quota.toLocaleString("id-ID")}). Turunkan batas cabang di Studio dulu.`, "quota");
      }
    }
    const month = monthOf(now);
    await sql`
      INSERT INTO robot_web_quota (merchant_id, period_start, quota, updated_at)
      VALUES (${merchantId}, ${month}, ${settingValueSql("web_ai_quota_default")}, ${now})
      ON CONFLICT (merchant_id) DO NOTHING`.execute(trx);
    const before = await trx
      .selectFrom("robot_web_quota")
      .select(["quota", "used", sql<boolean>`period_start < ${month}`.as("stale")])
      .where("merchant_id", "=", merchantId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const usedBefore = before.stale ? 0 : before.used;
    const quota = change.quota ?? before.quota;
    // A month that has moved on starts at zero whatever the admin chose; otherwise the count is kept unless reset.
    const used = change.resetUsed || before.stale ? 0 : before.used;
    await trx
      .updateTable("robot_web_quota")
      .set({ period_start: sql`GREATEST(period_start, ${month})`, quota, used, updated_at: now })
      .where("merchant_id", "=", merchantId)
      .execute();
    if (change.resetUsed) {
      // The branches start the month again too, or a branch that was full would still refuse after the reset.
      await trx
        .updateTable("robot_quota_store")
        .set({ used: 0, period_start: sql`GREATEST(period_start, ${month})`, updated_at: now })
        .where("merchant_id", "=", merchantId)
        .where("channel", "=", "web")
        .execute();
    }
    await trx.updateTable("robot_quota_requests").set({ resolved_at: now }).where("merchant_id", "=", merchantId).where("channel", "=", "web").where("resolved_at", "is", null).execute();
    const result = { usedBefore, quotaBefore: before.quota, quotaAfter: quota };
    await platformAudit(trx, adminId, { action: "web_ai_quota_adjusted", merchantId, detail: { ...result, resetUsed: change.resetUsed, reason: change.reason } }, now);
    return result;
  });
}
