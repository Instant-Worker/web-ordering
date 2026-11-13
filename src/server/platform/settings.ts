import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { platformAudit } from "@/server/platform/audit";

type Db = Kysely<DB> | Transaction<DB>;

/**
 * The settings an admin may change (ADM-06). Each has a default, a range and a label; a setting with no row uses its
 * default, so "reset to default" is deleting the row. Commission is in basis points (200 = 2%): integers only.
 */
export const PLATFORM_SETTINGS = {
  commission_default_bps: { label: "Komisi standar (basis poin, 200 = 2%)", default: 200, min: 0, max: 1000 },
  commission_cap_bps: { label: "Batas atas komisi (basis poin, 1000 = 10%)", default: 1000, min: 0, max: 10000 },
  wa_ai_quota_default: { label: "Kuota awal AI order WhatsApp per merchant per bulan", default: 5000, min: 0, max: 1_000_000 },
  web_ai_quota_default: { label: "Kuota awal AI chat web per merchant per bulan", default: 5000, min: 0, max: 1_000_000 },
} as const;

export type PlatformSettingKey = keyof typeof PLATFORM_SETTINGS;

export class SettingError extends Error {}

export const isSettingKey = (key: string): key is PlatformSettingKey => key in PLATFORM_SETTINGS;

/** SQL for a default that is read inside a statement, so a quota row made now carries the current default. */
export const settingValueSql = (key: PlatformSettingKey) =>
  sql<number>`COALESCE((SELECT value FROM platform_settings WHERE key = ${key}), ${PLATFORM_SETTINGS[key].default})`;

export async function getSetting(db: Db, key: PlatformSettingKey): Promise<number> {
  const row = await db.selectFrom("platform_settings").select("value").where("key", "=", key).executeTakeFirst();
  return row?.value ?? PLATFORM_SETTINGS[key].default;
}

export async function listSettings(db: Db) {
  const rows = await db.selectFrom("platform_settings").select(["key", "value", "updated_at"]).execute();
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return (Object.keys(PLATFORM_SETTINGS) as PlatformSettingKey[]).map((key) => ({
    key,
    ...PLATFORM_SETTINGS[key],
    value: byKey.get(key)?.value ?? PLATFORM_SETTINGS[key].default,
    changed: byKey.has(key),
    updatedAt: byKey.get(key)?.updated_at ?? null,
  }));
}

export function parseSettingValue(key: PlatformSettingKey, raw: unknown): number {
  const text = typeof raw === "string" ? raw.trim() : "";
  const { min, max, label } = PLATFORM_SETTINGS[key];
  if (!/^\d{1,9}$/.test(text)) throw new SettingError(`${label}: isi dengan bilangan bulat.`);
  const value = Number(text);
  if (value < min || value > max) throw new SettingError(`${label}: harus antara ${min} dan ${max}.`);
  return value;
}

/** Sets a setting (`value` null resets it to the default). The commission default may not pass the cap. */
export async function changeSetting(db: Kysely<DB>, adminId: string, key: PlatformSettingKey, value: number | null): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const before = await trx.selectFrom("platform_settings").select("value").where("key", "=", key).forUpdate().executeTakeFirst();
    const effective = value ?? PLATFORM_SETTINGS[key].default;
    if (key === "commission_default_bps" && effective > (await getSetting(trx, "commission_cap_bps"))) {
      throw new SettingError("Komisi standar tidak boleh melebihi batas atas.");
    }
    if (key === "commission_cap_bps" && effective < (await getSetting(trx, "commission_default_bps"))) {
      throw new SettingError("Batas atas tidak boleh di bawah komisi standar.");
    }
    if (value === null) await trx.deleteFrom("platform_settings").where("key", "=", key).execute();
    else {
      await trx
        .insertInto("platform_settings")
        .values({ key, value, updated_by: adminId })
        .onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_by: adminId, updated_at: sql`now()` }))
        .execute();
    }
    const old = before?.value ?? null;
    if ((old ?? PLATFORM_SETTINGS[key].default) === effective && (value === null) === (old === null)) return;
    await trx.insertInto("platform_settings_history").values({ key, old_value: old, new_value: value, changed_by: adminId }).execute();
    await platformAudit(trx, adminId, { action: "platform_setting_changed", detail: { key, from: old, to: value } });
  });
}
