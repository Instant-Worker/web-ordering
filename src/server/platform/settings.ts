import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { platformAudit } from "@/server/platform/audit";

type Db = Kysely<DB> | Transaction<DB>;

/**
 * The settings an admin may change (ADM-06). Each has a default, a range and a label; a setting with no row uses its
 * default, so "reset to default" is deleting the row. Commission is in basis points (200 = 2%): integers only.
 */
type SettingMeta = { label: string; default: number; min: number; max: number; percent: boolean; group: SettingGroup; switch?: true; risky?: true; env?: string };
export type SettingGroup = "email" | "ai" | "agent" | "kill" | "komisi";

export const PLATFORM_SETTINGS = {
  commission_default_bps: { label: "Komisi standar (%)", default: 200, min: 0, max: 1000, percent: true, group: "komisi" },
  commission_cap_bps: { label: "Batas atas komisi (%)", default: 1000, min: 0, max: 10000, percent: true, group: "komisi" },
  wa_ai_quota_default: { label: "Kuota awal AI order WhatsApp per merchant per bulan", default: 5000, min: 0, max: 1_000_000, percent: false, group: "ai" },
  web_ai_quota_default: { label: "Kuota awal AI chat web per merchant per bulan", default: 5000, min: 0, max: 1_000_000, percent: false, group: "ai" },
  // Moved from the environment (#1541). `env` is the variable that still answers while no row is set, and goes away in the last step.
  email_receipts_enabled: { label: "Struk lewat email untuk semua merchant", default: 0, min: 0, max: 1, percent: false, group: "email", switch: true, env: "EMAIL_RECEIPTS" },
  email_daily_limit: { label: "Batas email per hari untuk seluruh platform", default: 100, min: 1, max: 1_000_000, percent: false, group: "email", env: "EMAIL_DAILY_LIMIT" },
  email_receipt_reserve: { label: "Jatah email per hari yang disisihkan untuk struk", default: 30, min: 0, max: 1_000_000, percent: false, group: "email", env: "EMAIL_RECEIPT_RESERVE" },
  ai_daily_limit_per_merchant: { label: "Batas panggilan AI Studio per merchant per hari", default: 100, min: 1, max: 1_000_000, percent: false, group: "ai", env: "AI_DAILY_LIMIT_PER_MERCHANT" },
  agent_daily_limit_per_merchant: { label: "Batas pertanyaan agent per merchant per hari", default: 200, min: 1, max: 1_000_000, percent: false, group: "agent", env: "AGENT_DAILY_LIMIT_PER_MERCHANT" },
  // Kill switches (#1541): 1 runs, 0 pauses. They sit next to the PostHog flags of the same name and either one off pauses the job. Owner only, with a reason.
  kill_studio_ai: { label: "Asisten AI di Studio", default: 1, min: 0, max: 1, percent: false, group: "kill", switch: true, risky: true },
  kill_crm_jobs: { label: "Tugas latar CRM", default: 1, min: 0, max: 1, percent: false, group: "kill", switch: true, risky: true },
  kill_payment_jobs: { label: "Tugas latar pembayaran", default: 1, min: 0, max: 1, percent: false, group: "kill", switch: true, risky: true },
} as const satisfies Record<string, SettingMeta>;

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

type Env = Record<string, string | undefined>;

/** What the old environment variable says, or null when it is unset or not a value this setting accepts (a typo never changes a limit). */
function envSetting(key: PlatformSettingKey, env: Env): number | null {
  const setting: SettingMeta = PLATFORM_SETTINGS[key];
  const raw = setting.env ? env[setting.env]?.trim() : undefined;
  if (!raw) return null;
  if (key === "email_receipts_enabled") return raw.toLowerCase() === "on" ? 1 : 0;
  const value = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  return value >= setting.min && value <= setting.max ? value : null;
}

/** A row an admin set, else the old environment variable, else the default. While no row is set nothing changes from before. */
export async function getEffectiveSetting(db: Db, key: PlatformSettingKey, env: Env = process.env): Promise<number> {
  const row = await db.selectFrom("platform_settings").select("value").where("key", "=", key).executeTakeFirst();
  return row?.value ?? envSetting(key, env) ?? PLATFORM_SETTINGS[key].default;
}

export async function listSettings(db: Db, env: Env = process.env) {
  const rows = await db.selectFrom("platform_settings").select(["key", "value", "updated_at"]).execute();
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return (Object.keys(PLATFORM_SETTINGS) as PlatformSettingKey[]).map((key) => {
    const row = byKey.get(key);
    const fromEnv = row ? null : envSetting(key, env);
    const value = row?.value ?? fromEnv ?? PLATFORM_SETTINGS[key].default;
    const meta: SettingMeta = PLATFORM_SETTINGS[key];
    return {
      key,
      ...meta,
      value,
      shown: displaySetting(key, value),
      defaultShown: displaySetting(key, PLATFORM_SETTINGS[key].default),
      changed: Boolean(row),
      /** Where the value in force comes from: an admin's change, the deploy's environment, or the code's default. */
      source: (row ? "admin" : fromEnv !== null ? "deploy" : "default") as "admin" | "deploy" | "default",
      updatedAt: row?.updated_at ?? null,
    };
  });
}

/** The last changes to one setting, newest first, with who made them and why. */
export async function listSettingHistory(db: Db, key: PlatformSettingKey, limit = 5) {
  return db
    .selectFrom("platform_settings_history as h")
    .leftJoin("users as u", "u.id", "h.changed_by")
    .select(["h.old_value", "h.new_value", "h.reason", "h.changed_at", "u.full_name as changed_by"])
    .where("h.key", "=", key)
    .orderBy("h.changed_at", "desc")
    .limit(limit)
    .execute();
}

/** A kill switch is on (the job runs) unless an admin set it to 0. */
export async function killSwitchOn(db: Db, key: "kill_studio_ai" | "kill_crm_jobs" | "kill_payment_jobs"): Promise<boolean> {
  return (await getSetting(db, key)) !== 0;
}

/** The commission settings are money terms: only a role that may read the rate sees them (ADR-114). */
export const isCommissionSetting = (key: PlatformSettingKey) => key.startsWith("commission_");
export const isRiskySetting = (key: PlatformSettingKey): boolean => Boolean((PLATFORM_SETTINGS[key] as SettingMeta).risky);

export function settingsVisibleTo<T extends { key: PlatformSettingKey }>(settings: readonly T[], canSeeRate: boolean): T[] {
  return settings.filter((setting) => canSeeRate || !isCommissionSetting(setting.key));
}

/**
 * What the settings screen shows a role (ADR-114). Owner sees everything; admin the quotas only; finance only the commission
 * terms, to read. Commission is editable only with the right to approve rates, the rest with the right to manage settings.
 */
export function settingsFor<T extends { key: PlatformSettingKey }>(settings: readonly T[], can: { manage: boolean; seeRate: boolean; approve: boolean; kill?: boolean }): (T & { editable: boolean })[] {
  return settings
    .filter((setting) => (isCommissionSetting(setting.key) ? can.seeRate : can.manage))
    .map((setting) => ({ ...setting, editable: isCommissionSetting(setting.key) ? can.approve && can.manage : isRiskySetting(setting.key) ? Boolean(can.kill) && can.manage : can.manage }));
}

/** How a stored value reads on screen: a rate in basis points shows as a percent ("1,5"), the rest as the number. */
export function displaySetting(key: PlatformSettingKey, value: number): string {
  return PLATFORM_SETTINGS[key].percent ? (value / 100).toLocaleString("id-ID", { maximumFractionDigits: 2 }) : String(value);
}

/** Reads the form. A percent such as "2" or "1,5" becomes basis points; a quota is a whole number. */
export function parseSettingValue(key: PlatformSettingKey, raw: unknown): number {
  const text = (typeof raw === "string" ? raw.trim() : "").replace(",", ".");
  const { min, max, label, percent } = PLATFORM_SETTINGS[key];
  const shape = percent ? /^\d{1,3}(\.\d{1,2})?$/ : /^\d{1,9}$/;
  if (!shape.test(text)) throw new SettingError(`${label}: ${percent ? "isi dalam persen, misalnya 2 atau 1,5." : "isi dengan bilangan bulat."}`);
  const value = percent ? Math.round(Number(text) * 100) : Number(text);
  if (value < min || value > max) throw new SettingError(`${label}: harus antara ${displaySetting(key, min)} dan ${displaySetting(key, max)}.`);
  return value;
}

/** Sets a setting (`value` null resets it to the default). The commission default may not pass the cap. */
export async function changeSetting(db: Kysely<DB>, adminId: string, key: PlatformSettingKey, value: number | null, reason?: string | null): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const before = await trx.selectFrom("platform_settings").select("value").where("key", "=", key).forUpdate().executeTakeFirst();
    const effective = value ?? PLATFORM_SETTINGS[key].default;
    if (isRiskySetting(key) && !reason?.trim()) throw new SettingError("Tulis alasannya dulu: perubahan ini menghentikan atau menyalakan pekerjaan di seluruh platform.");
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
    await trx.insertInto("platform_settings_history").values({ key, old_value: old, new_value: value, changed_by: adminId, reason: reason?.trim().slice(0, 300) || null }).execute();
    await platformAudit(trx, adminId, { action: "platform_setting_changed", detail: { key, from: old, to: value, ...(reason?.trim() ? { reason: reason.trim().slice(0, 300) } : {}) } });
  });
}
