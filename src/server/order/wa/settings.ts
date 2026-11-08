import "server-only";
import type { Kysely } from "kysely";
import { normalizePhone } from "@/lib/contact";
import { openWaConfig } from "@/server/crm/providers/openwa";
import type { DB } from "@/server/db/types";

/**
 * What a merchant sets for order by WhatsApp in Studio (ADR-090, part d1): the two switches, the tone, the
 * store code prefix, and who is told per branch when a guest asks for staff. Every query is scoped by
 * `merchant_id`; the page and the actions check the `wa_order.manage` permission before calling these.
 */

export class WaOrderError extends Error {
  constructor(
    message: string,
    readonly field?: string,
    /** What telemetry records: bad input (a typo) or a business rule (a limit, a taken prefix, a missing branch). */
    readonly kind: "input" | "rule" = "rule",
  ) {
    super(message);
  }
}

export const TONES = ["santai", "formal", "english"] as const;
export type Tone = (typeof TONES)[number];
export const MAX_STAFF_PER_STORE = 5;

export interface WaOrderSettings {
  enabled: boolean;
  aiEnabled: boolean;
  tone: Tone;
  codePrefix: string | null;
}

/** A merchant with no row has everything off, as the conversation reads it. */
export async function getWaOrderSettings(db: Kysely<DB>, merchantId: string): Promise<WaOrderSettings> {
  const row = await db
    .selectFrom("wa_order_settings")
    .select(["enabled", "ai_enabled", "tone", "code_prefix"])
    .where("merchant_id", "=", merchantId)
    .executeTakeFirst();
  return {
    enabled: row?.enabled ?? false,
    aiEnabled: row?.ai_enabled ?? true,
    tone: TONES.find((t) => t === row?.tone) ?? "santai",
    codePrefix: row?.code_prefix ?? null,
  };
}

export function parsePrefix(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!text) return null;
  if (!/^[A-Z0-9]{2,20}$/.test(text)) throw new WaOrderError("Awalan kode: 2 sampai 20 huruf atau angka, tanpa spasi.", "codePrefix", "input");
  return text;
}

export interface SettingsInput {
  enabled: boolean;
  aiEnabled: boolean;
  tone: unknown;
  codePrefix: unknown;
}

export async function saveWaOrderSettings(db: Kysely<DB>, merchantId: string, input: SettingsInput, now = new Date()): Promise<void> {
  const tone = TONES.find((t) => t === input.tone);
  if (!tone) throw new WaOrderError("Pilih gaya bahasa.", "tone", "input");
  const prefix = parsePrefix(input.codePrefix);
  // The shared number finds the merchant by this prefix, so switching on without one would reach no store.
  if (input.enabled && !prefix) throw new WaOrderError("Isi awalan kode toko dulu, tamu memakainya untuk memilih toko.", "codePrefix");
  try {
    await db
      .insertInto("wa_order_settings")
      .values({ merchant_id: merchantId, enabled: input.enabled, ai_enabled: input.aiEnabled, tone, code_prefix: prefix, updated_at: now })
      .onConflict((oc) => oc.column("merchant_id").doUpdateSet({ enabled: input.enabled, ai_enabled: input.aiEnabled, tone, code_prefix: prefix, updated_at: now }))
      .execute();
  } catch (error) {
    // wa_order_settings_prefix: the prefix is unique across merchants because the shared number reads it.
    if ((error as { code?: string }).code === "23505") throw new WaOrderError("Awalan kode ini sudah dipakai merchant lain. Pilih yang lain.", "codePrefix");
    throw error;
  }
}

export interface StoreStaff {
  storeId: string;
  storeName: string;
  storeCode: string | null;
  phones: string[];
}

/** Every active branch of the merchant with the numbers told for it; none listed means the daily-summary recipients are told. */
export async function listStaffContacts(db: Kysely<DB>, merchantId: string): Promise<StoreStaff[]> {
  const [stores, contacts] = await Promise.all([
    db
      .selectFrom("stores")
      .select(["id", "name", "code"])
      .where("merchant_id", "=", merchantId)
      .where("is_active", "=", true)
      .where("deleted_at", "is", null)
      .orderBy("name")
      .execute(),
    db.selectFrom("wa_staff_contacts").select(["store_id", "phone"]).where("merchant_id", "=", merchantId).orderBy("created_at").execute(),
  ]);
  return stores.map((s) => ({
    storeId: s.id,
    storeName: s.name,
    storeCode: s.code,
    phones: contacts.filter((c) => c.store_id === s.id).map((c) => c.phone),
  }));
}

async function ownStore(db: Kysely<DB>, merchantId: string, storeId: string): Promise<void> {
  const store = await db
    .selectFrom("stores")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("id", "=", storeId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!store) throw new WaOrderError("Cabang tidak ditemukan.");
}

export async function addStaffContact(db: Kysely<DB>, merchantId: string, storeId: string, rawPhone: unknown): Promise<void> {
  const phone = normalizePhone(typeof rawPhone === "string" ? rawPhone : null);
  if (!phone || !/^\+[1-9][0-9]{7,14}$/.test(phone)) throw new WaOrderError("Nomor WhatsApp tidak valid. Contoh: 0812 3456 7890.", "phone", "input");
  await ownStore(db, merchantId, storeId);
  await db.transaction().execute(async (trx) => {
    // One writer per merchant at a time, so two adds cannot both see room for the last number.
    await trx.selectFrom("merchants").select("id").where("id", "=", merchantId).forUpdate().executeTakeFirst();
    const { count } = await trx
      .selectFrom("wa_staff_contacts")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("merchant_id", "=", merchantId)
      .where("store_id", "=", storeId)
      .executeTakeFirstOrThrow();
    if (Number(count) >= MAX_STAFF_PER_STORE) throw new WaOrderError(`Satu cabang paling banyak ${MAX_STAFF_PER_STORE} nomor staf.`, "phone");
    await trx.insertInto("wa_staff_contacts").values({ merchant_id: merchantId, store_id: storeId, phone }).onConflict((oc) => oc.doNothing()).execute();
  });
}

export async function removeStaffContact(db: Kysely<DB>, merchantId: string, storeId: string, phone: string): Promise<void> {
  await db.deleteFrom("wa_staff_contacts").where("merchant_id", "=", merchantId).where("store_id", "=", storeId).where("phone", "=", phone).execute();
}

/**
 * The shared Servana number a guest writes to (no number yet: null, and the page says so). No code writes
 * `whatsapp_channels.phone`, so the row's phone is read when it has one and otherwise the deployment's
 * `WHATSAPP_SENDER_NUMBER` stands for it, as it already does for the activation link (#1158). It counts only
 * while OpenWA is configured and the shared row is not marked down.
 */
export async function sharedNumber(db: Kysely<DB>, env: Record<string, string | undefined> = process.env): Promise<string | null> {
  const row = await db.selectFrom("whatsapp_channels").select(["phone", "state"]).where("merchant_id", "is", null).orderBy("created_at", "desc").executeTakeFirst();
  if (row && row.state !== "connected") return null;
  if (row?.phone) return row.phone;
  return openWaConfig(env) ? normalizePhone(env.WHATSAPP_SENDER_NUMBER?.trim()) : null;
}

/** `https://wa.me/<number>?text=PESAN PREFIX-CODE`: the link a guest taps to start an order at one branch. */
export function orderLink(phone: string | null, prefix: string | null, storeCode: string | null): string | null {
  if (!phone || !prefix || !storeCode) return null;
  // The same cleaning the conversation applies to what a guest types, so the link names the store it was made for.
  const code = storeCode.toUpperCase().replace(/[\s_]+/g, "-").replace(/[^A-Z0-9-]/g, "").replace(/^-+|-+$/g, "");
  if (!code) return null;
  return `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(`PESAN ${prefix}-${code}`)}`;
}
