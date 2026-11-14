import "server-only";
import { sql, type Kysely } from "kysely";
import { getQuotaStatus } from "@/server/order/wa/quota-status";
import type { DB } from "@/server/db/types";
import { RobotSettingsError } from "./settings";
import { getWebQuotaStatus } from "./web-quota";
import { unformatNumber } from "@/lib/number-input";

/**
 * The quota of Kak Servi per branch (ROB-01c, ADR-107). The merchant total is `wa_ai_quota` (ADR-090); a branch may
 * have a cap of its own inside it, which the owner sets here and `chargeAiReply` enforces. The page and the actions
 * check `wa_order.manage` before calling these. Every query is scoped by `merchant_id`. Each takes the channel: the
 * WhatsApp total is `wa_ai_quota`, the web total is `robot_web_quota` (ROB-01e); the branch rows and the request
 * share the tables, told apart by `channel`.
 */

export type QuotaChannel = "wa" | "web";

const MAX_STORE_QUOTA = 1_000_000;

export interface StoreQuota {
  storeId: string;
  storeName: string;
  /** Replies this month in the channel. */
  used: number;
  /** The branch's own cap; null: it spends from the merchant total. */
  cap: number | null;
}

const month = (now: Date) => sql<string>`date_trunc('month', ${now}::timestamptz AT TIME ZONE 'Asia/Jakarta')::date`;

/** Every active branch with its count this month (a row from an earlier month counts as unused) and its cap. */
export async function listStoreQuotas(db: Kysely<DB>, merchantId: string, channel: QuotaChannel = "wa", now = new Date()): Promise<StoreQuota[]> {
  const [stores, rows] = await Promise.all([
    db
      .selectFrom("stores")
      .select(["id", "name"])
      .where("merchant_id", "=", merchantId)
      .where("is_active", "=", true)
      .where("deleted_at", "is", null)
      .orderBy("name")
      .execute(),
    db
      .selectFrom("robot_quota_store")
      .select(["store_id", "quota", "used", sql<boolean>`period_start < ${month(now)}`.as("stale")])
      .where("merchant_id", "=", merchantId)
      .where("channel", "=", channel)
      .execute(),
  ]);
  return stores.map((s) => {
    const row = rows.find((r) => r.store_id === s.id);
    return { storeId: s.id, storeName: s.name, used: row && !row.stale ? row.used : 0, cap: row?.quota ?? null };
  });
}

/** One cap from the form: empty clears it, otherwise a whole number from 0. */
export function parseCap(value: unknown): number | null {
  const text = typeof value === "string" ? unformatNumber(value) : null;
  if (text === "") return null;
  if (text === null || !/^\d{1,7}$/.test(text) || Number(text) > MAX_STORE_QUOTA) {
    throw new RobotSettingsError(`Batas cabang: angka bulat 0 sampai ${MAX_STORE_QUOTA.toLocaleString("id-ID")}, atau kosong.`, "cap", "input");
  }
  return Number(text);
}

/**
 * Sets the cap of every branch given, in one transaction. The caps together may not pass the merchant total, so what
 * the owner divides is never more than what the merchant has. Branches that are not the merchant's own are refused.
 */
export async function saveStoreQuotas(
  db: Kysely<DB>,
  merchantId: string,
  caps: ReadonlyMap<string, number | null>,
  channel: QuotaChannel = "wa",
  now = new Date(),
): Promise<void> {
  const total = (await (channel === "wa" ? getQuotaStatus(db, merchantId, now) : getWebQuotaStatus(db, merchantId, now))).quota;
  await db.transaction().execute(async (trx) => {
    // One writer per merchant at a time, so two saves cannot each fit under the total and together pass it.
    await trx.selectFrom("merchants").select("id").where("id", "=", merchantId).forUpdate().executeTakeFirst();
    const stores = await trx.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).where("deleted_at", "is", null).execute();
    const own = new Set(stores.map((s) => s.id));
    if ([...caps.keys()].some((id) => !own.has(id))) throw new RobotSettingsError("Cabang tidak ditemukan.");
    // Only branches the tab lists count: a deactivated branch's old cap would otherwise block saves with no way to clear it.
    const existing = await trx
      .selectFrom("robot_quota_store as q")
      .innerJoin("stores as s", "s.id", "q.store_id")
      .select(["q.store_id", "q.quota"])
      .where("q.merchant_id", "=", merchantId)
      .where("q.channel", "=", channel)
      .where("s.is_active", "=", true)
      .where("s.deleted_at", "is", null)
      .execute();
    const after = new Map(existing.map((r) => [r.store_id, r.quota]));
    for (const [id, cap] of caps) after.set(id, cap);
    const sum = [...after.values()].reduce<number>((acc, cap) => acc + (cap ?? 0), 0);
    if (sum > total) {
      throw new RobotSettingsError(`Jumlah batas cabang (${sum.toLocaleString("id-ID")}) melebihi kuota merchant (${total.toLocaleString("id-ID")}).`, "cap");
    }
    for (const [storeId, cap] of caps) {
      await trx
        .insertInto("robot_quota_store")
        .values({ merchant_id: merchantId, store_id: storeId, channel, period_start: month(now), quota: cap, updated_at: now })
        .onConflict((oc) => oc.columns(["merchant_id", "store_id", "channel"]).doUpdateSet({ quota: cap, updated_at: now }))
        .execute();
    }
  });
}

/** "Minta tambah kuota": records one open request for the Servana admin; asking again while it is open changes nothing. */
export async function requestMoreQuota(db: Kysely<DB>, merchantId: string, channel: QuotaChannel = "wa", now = new Date()): Promise<void> {
  await db
    .insertInto("robot_quota_requests")
    .values({ merchant_id: merchantId, channel, created_at: now })
    .onConflict((oc) => oc.columns(["merchant_id", "channel"]).where("resolved_at", "is", null).doNothing())
    .execute();
}

/** When the merchant's open request was made, or null when there is none. */
export async function openQuotaRequest(db: Kysely<DB>, merchantId: string, channel: QuotaChannel = "wa"): Promise<Date | null> {
  const row = await db.selectFrom("robot_quota_requests").select("created_at").where("merchant_id", "=", merchantId).where("channel", "=", channel).where("resolved_at", "is", null).executeTakeFirst();
  return row?.created_at ?? null;
}
