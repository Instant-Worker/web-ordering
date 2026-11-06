import "server-only";
import { parseFormFields } from "@/lib/ordering/forms";
import { channelComboProblem, dineInModeOf } from "@/lib/stores/channel-rules";
import { isPausedNow } from "@/lib/stores/pause";
import { normalizeGuestMessage } from "@/lib/stores/guest-message";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { PRICE_MAX_RUPIAH } from "@/server/menu/validation";
import {
  FIELD_BY_KEY,
  SETTING_FIELDS,
  STORE_FIELDS,
  crossCheck,
  fromDb,
  lockedSettingMessage,
  mergeSettings,
  parseSetting,
  type SettingKey,
  type SettingValue,
  type SettingValues,
} from "@/server/settings/fields";
import { CounterCashError, ensureCounterCash } from "@/server/payments/counter-cash";
import { StoreAccessError, accessibleStoreIds, lockStore } from "./access";
import { starterChannels, starterTiming } from "./starter-channels";
import {
  PREORDER_KITCHEN_MAX,
  PREORDER_LEAD_MAX,
  PREORDER_MAX_DAYS,
  PREORDER_SLOT_MINUTES,
  type PreorderSettings,
} from "@/server/order/preorder";
import { hoursProblem, isValidTimeZone, type HoursRange } from "./hours";

export class StoreConfigError extends Error {}

type Db = Kysely<DB> | Transaction<DB>;

// ---------------------------------------------------------------- stores

export interface StoreSummary {
  id: string;
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  timezone: string;
  isActive: boolean;
  isPaused: boolean;
  /** Only the channels switched on (`store_channels.is_enabled`), so an empty list means no way to order. */
  channels: string[];
  tableCount: number;
  /** The store's own cover photo on the guest menu (ADR-023). */
  coverUrl: string | null;
}

export async function listStores(db: Kysely<DB>, merchantId: string, membershipId: string | null): Promise<StoreSummary[]> {
  const allowed = await accessibleStoreIds(db, merchantId, membershipId);
  const rows = await db
    .selectFrom("stores as s")
    .leftJoin("store_settings as ss", "ss.store_id", "s.id")
    .select((eb) => [
      "s.id",
      "s.code",
      "s.name",
      "s.address",
      "s.phone",
      "s.timezone",
      "s.is_active",
      "s.cover_url",
      "ss.is_paused",
      "ss.paused_until",
      eb
        .selectFrom("store_channels as c")
        .select((inner) => inner.fn.agg<string[]>("array_agg", ["c.channel"]).as("channels"))
        .whereRef("c.store_id", "=", "s.id")
        .where("c.is_enabled", "=", true)
        .as("channels"),
      eb
        .selectFrom("dining_tables as t")
        .select((inner) => inner.fn.countAll<string>().as("n"))
        .whereRef("t.store_id", "=", "s.id")
        .where("t.is_active", "=", true)
        .as("tables"),
    ])
    .where("s.merchant_id", "=", merchantId)
    .where("s.deleted_at", "is", null)
    .orderBy("s.is_active", "desc")
    .orderBy("s.name")
    .execute();
  return rows
    .filter((row) => !allowed || allowed.has(row.id))
    .map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      address: row.address,
      phone: row.phone,
      timezone: row.timezone,
      isActive: row.is_active,
      // A pause with an end time is over once that time passes, even before anyone unpauses.
      isPaused: isPausedNow(row.is_paused ?? false, row.paused_until ? new Date(row.paused_until) : null),
      channels: [...(row.channels ?? [])].sort(),
      tableCount: Number(row.tables ?? 0),
      coverUrl: row.cover_url,
    }));
}

export interface StoreInput {
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  timezone: string;
  isActive: boolean;
}

const STORE_CODE = /^[A-Za-z0-9_-]{1,32}$/;
const PHONE = /^\+?[0-9 ()-]{6,20}$/;

/** Checks and tidies store details; throws StoreConfigError with the first problem. */
export function parseStoreInput(raw: {
  code: string;
  name: string;
  address: string;
  phone: string;
  timezone: string;
  isActive: boolean;
}): StoreInput {
  const code = raw.code.trim().toUpperCase();
  const name = raw.name.trim().replace(/\s+/g, " ");
  const address = raw.address.trim();
  const phone = raw.phone.trim();
  const timezone = raw.timezone.trim() || "Asia/Jakarta";
  if (!name) throw new StoreConfigError("Nama toko wajib diisi.");
  if (name.length > 120) throw new StoreConfigError("Nama toko maksimal 120 karakter.");
  if (!STORE_CODE.test(code)) throw new StoreConfigError("Kode toko 1–32 huruf, angka, - atau _. Kode ini ada di link takeaway.");
  if (address.length > 300) throw new StoreConfigError("Alamat maksimal 300 karakter.");
  if (phone && !PHONE.test(phone)) throw new StoreConfigError("Nomor telepon toko belum benar.");
  if (!isValidTimeZone(timezone)) throw new StoreConfigError("Zona waktu tidak dikenal.");
  return { code, name, address: address || null, phone: phone || null, timezone, isActive: raw.isActive };
}

function friendlyStoreError(error: unknown): never {
  const pg = error as { code?: string; constraint?: string };
  if (pg.code === "23505" && pg.constraint === "stores_merchant_id_code_key") {
    throw new StoreConfigError("Kode toko sudah dipakai toko lain.");
  }
  throw error;
}

/** Adds a store with takeaway and table-QR dine in (starterChannels: paid at the counter until the gateway is on). Only staff for every store may add one. */
export async function createStore(db: Kysely<DB>, actor: Actor, input: StoreInput): Promise<string> {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new StoreConfigError("Akun Anda hanya mengelola toko tertentu, jadi tidak bisa menambah toko.");
  }
  try {
    return await db.transaction().execute((trx) => insertStore(trx, actor, input));
  } catch (error) {
    friendlyStoreError(error);
  }
}

/**
 * The store row, its two channels and the audit row, inside the caller's transaction (the one-screen
 * new store adds tables and a copy in the same one, ADR-059). The caller checks the actor may add stores.
 */
export async function insertStore(trx: Transaction<DB>, actor: Actor, input: StoreInput, creationKey: string | null = null): Promise<string> {
  const store = await trx
    .insertInto("stores")
    .values({
      merchant_id: actor.merchantId,
      code: input.code,
      name: input.name,
      address: input.address,
      phone: input.phone,
      timezone: input.timezone,
      is_active: input.isActive,
      creation_key: creationKey,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await trx
    .insertInto("store_channels")
    // Paid at the counter until the merchant's gateway is on (ADR-034, starter-channels.ts).
    .values(starterChannels(store.id, await starterTiming(trx, actor.merchantId)))
    .execute();
  await audit(trx, actor, "stores", store.id, undefined, input);
  return store.id;
}

export async function updateStore(db: Kysely<DB>, actor: Actor, storeId: string, input: StoreInput): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      const before = await lockStore(trx, actor, storeId);
      if (before.is_active && !input.isActive) {
        const others = await trx
          .selectFrom("stores")
          .select("id")
          .where("merchant_id", "=", actor.merchantId)
          .where("id", "!=", storeId)
          .where("is_active", "=", true)
          .where("deleted_at", "is", null)
          .executeTakeFirst();
        if (!others) throw new StoreConfigError("Ini toko aktif terakhir. Aktifkan toko lain dulu sebelum menonaktifkan yang ini.");
      }
      await trx
        .updateTable("stores")
        .set({
          code: input.code,
          name: input.name,
          address: input.address,
          phone: input.phone,
          timezone: input.timezone,
          is_active: input.isActive,
          updated_at: new Date(),
        })
        .where("id", "=", storeId)
        .execute();
      await audit(
        trx,
        actor,
        "stores",
        storeId,
        { code: before.code, name: before.name, address: before.address, phone: before.phone, timezone: before.timezone, isActive: before.is_active },
        input,
      );
    });
  } catch (error) {
    if (error instanceof StoreConfigError || error instanceof StoreAccessError) throw error;
    friendlyStoreError(error);
  }
}

export async function getStore(db: Kysely<DB>, actor: Actor, storeId: string) {
  const allowed = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (allowed && !allowed.has(storeId)) return null;
  return (
    (await db
      .selectFrom("stores")
      .selectAll()
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", storeId)
      .where("deleted_at", "is", null)
      .executeTakeFirst()) ?? null
  );
}

// ---------------------------------------------------------------- settings

const SETTING_COLUMNS = SETTING_FIELDS.map((field) => field.key);
type StoreColumn = Exclude<SettingKey, "max_modifier_depth" | "tracking_consent_required" | "order_ui_version" | "email_receipts_enabled">;
const STORE_COLUMNS = STORE_FIELDS.map((field) => field.key) as StoreColumn[];

export async function getMerchantSettings(db: Db, merchantId: string): Promise<SettingValues> {
  const row = await db.selectFrom("merchant_settings").select(SETTING_COLUMNS).where("merchant_id", "=", merchantId).executeTakeFirst();
  if (!row) throw new StoreConfigError("Pengaturan merchant tidak ditemukan.");
  const values = {} as SettingValues;
  for (const key of SETTING_COLUMNS) values[key] = fromDb(key, row[key]);
  return values;
}

export interface StoreSettings {
  merchant: SettingValues;
  overrides: Partial<Record<SettingKey, SettingValue>>;
  effective: SettingValues;
  isPaused: boolean;
  pausedUntil: Date | null;
  /** The note guests see while the store is paused. */
  pauseMessage: string | null;
  version: number;
}

export async function getStoreSettings(db: Db, merchantId: string, storeId: string): Promise<StoreSettings> {
  const merchant = await getMerchantSettings(db, merchantId);
  const row = await db
    .selectFrom("store_settings")
    .select([...STORE_COLUMNS, "is_paused", "paused_until", "pause_message", "version"])
    .where("store_id", "=", storeId)
    .executeTakeFirst();
  const overrides: Partial<Record<SettingKey, SettingValue>> = {};
  if (row) {
    for (const key of STORE_COLUMNS) {
      const value = fromDb(key, row[key as keyof typeof row]);
      if (value !== null) overrides[key] = value;
    }
  }
  return {
    merchant,
    overrides,
    effective: mergeSettings(merchant, overrides),
    isPaused: row?.is_paused ?? false,
    pausedUntil: row?.paused_until ?? null,
    pauseMessage: row?.pause_message ?? null,
    version: row?.version ?? 0,
  };
}

/**
 * A value the code accepted but a database check refused (a rule the two disagree on) becomes a message
 * on the form, naming the setting when the constraint says which, instead of a failed server action.
 */
export function friendlySettingsError(table: "merchant_settings" | "store_settings") {
  return (error: unknown): never => {
    const pg = error as { code?: string; constraint?: string };
    if (pg.code !== "23514") throw error;
    // PostgreSQL names a column check `<table>_<column>_check`. Matched exactly, so a key that ends
    // another key's name cannot lend that setting its label.
    const field = SETTING_FIELDS.find((f) => pg.constraint === `${table}_${f.key}_check`);
    throw new StoreConfigError(field ? `${field.label}: nilai ini tidak bisa disimpan. Periksa lagi isinya.` : "Ada pengaturan yang tidak bisa disimpan. Periksa lagi isinya.");
  };
}

/** A link reaches guests as a clickable address, so it is checked here too, not only in the form action. */
function refuseBadLink(key: SettingKey, value: SettingValue) {
  const field = FIELD_BY_KEY.get(key);
  if (field?.kind.type !== "url" || value === null) return;
  const parsed = parseSetting(field, String(value));
  if (!parsed.ok) throw new StoreConfigError(parsed.error);
}

export interface SaveOptions {
  /**
   * Settings the saver may not change (`lockedSettingKeys` of their permissions). A form that sends
   * such a setting with the value it already has, or not at all, still saves the rest.
   */
  locked?: readonly SettingKey[];
}

/** Refuses a save that changes a setting the saver may not change, naming it. */
function refuseLocked(changedKeys: readonly SettingKey[], locked: readonly SettingKey[]) {
  const key = changedKeys.find((k) => locked.includes(k));
  if (key) throw new StoreConfigError(lockedSettingMessage(FIELD_BY_KEY.get(key)!));
}

/** Validates and applies merchant defaults. A change that breaks a store's own combination is refused by name. */
export async function saveMerchantSettings(
  db: Kysely<DB>,
  actor: Actor,
  changes: Partial<Record<SettingKey, SettingValue>>,
  { locked = [] }: SaveOptions = {},
): Promise<void> {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new StoreConfigError("Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah pengaturan semua toko.");
  }
  for (const [key, value] of Object.entries(changes)) {
    const field = FIELD_BY_KEY.get(key as SettingKey);
    if (!field) throw new StoreConfigError("Pengaturan tidak dikenal.");
    const optional = ((field.kind.type === "int" || field.kind.type === "text") && field.kind.optional) || field.kind.type === "url";
    if (value === null && !optional) throw new StoreConfigError(`${field.label} wajib diisi.`);
    refuseBadLink(key as SettingKey, value);
  }
  await db.transaction().execute(async (trx) => {
    await trx.selectFrom("merchant_settings").select("merchant_id").where("merchant_id", "=", actor.merchantId).forUpdate().execute();
    const before = await getMerchantSettings(trx, actor.merchantId);
    const after = { ...before, ...changes } as SettingValues;
    const problem = crossCheck(after);
    if (problem) throw new StoreConfigError(problem);
    const stores = await trx
      .selectFrom("stores")
      .select(["id", "name"])
      .where("merchant_id", "=", actor.merchantId)
      .where("deleted_at", "is", null)
      .execute();
    for (const store of stores) {
      const settings = await getStoreSettings(trx, actor.merchantId, store.id);
      const storeProblem = crossCheck(mergeSettings(after, settings.overrides));
      if (storeProblem) throw new StoreConfigError(`${store.name}: ${storeProblem}`);
    }
    const changed = Object.fromEntries(Object.entries(changes).filter(([key, value]) => before[key as SettingKey] !== value));
    refuseLocked(Object.keys(changed) as SettingKey[], locked);
    if (Object.keys(changed).length === 0) return;
    await trx.updateTable("merchant_settings").set(changed).where("merchant_id", "=", actor.merchantId).execute().catch(friendlySettingsError("merchant_settings"));
    await audit(
      trx,
      actor,
      "merchant_settings",
      actor.merchantId,
      Object.fromEntries(Object.keys(changed).map((key) => [key, before[key as SettingKey]])),
      changed,
    );
  });
}

/**
 * Replaces a store's overrides: a key set to null follows the merchant again. `expectedVersion` is the
 * version the form was loaded with; a save over someone else's newer change is refused, not merged.
 */
export async function saveStoreSettings(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  overrides: Partial<Record<SettingKey, SettingValue>>,
  expectedVersion: number,
  { locked = [] }: SaveOptions = {},
): Promise<void> {
  for (const key of Object.keys(overrides)) {
    const field = FIELD_BY_KEY.get(key as SettingKey);
    if (!field || field.merchantOnly) throw new StoreConfigError("Pengaturan ini hanya bisa diubah untuk semua toko.");
    refuseBadLink(key as SettingKey, overrides[key as SettingKey] ?? null);
  }
  await db.transaction().execute(async (trx) => {
    await lockStore(trx, actor, storeId);
    const current = await getStoreSettings(trx, actor.merchantId, storeId);
    if (current.version !== expectedVersion) {
      throw new StoreConfigError("Pengaturan toko ini baru diubah orang lain. Muat ulang halaman lalu simpan lagi.");
    }
    const next = { ...current.overrides };
    for (const [key, value] of Object.entries(overrides)) {
      if (value === null) delete next[key as SettingKey];
      else next[key as SettingKey] = value;
    }
    refuseLocked(
      locked.filter((key) => (next[key] ?? null) !== (current.overrides[key] ?? null)),
      locked,
    );
    const problem = crossCheck(mergeSettings(current.merchant, next));
    if (problem) throw new StoreConfigError(problem);
    const columns = Object.fromEntries(STORE_COLUMNS.map((key) => [key, next[key] ?? null]));
    await writeStoreSettings(trx, actor, storeId, columns, current.version).catch(friendlySettingsError("store_settings"));
    await audit(trx, actor, "store_settings", storeId, current.overrides, next);
  });
}

/** Writes a store's settings row and bumps its version, which Servana Counter reads to resync. */
export async function writeStoreSettings(
  trx: Transaction<DB>,
  actor: Actor,
  storeId: string,
  columns: Record<string, unknown>,
  version: number,
) {
  const meta = { version: version + 1, updated_at: new Date(), updated_by: actor.membershipId, updated_via: "web_admin" };
  await trx
    .insertInto("store_settings")
    .values({ store_id: storeId, ...columns, ...meta })
    .onConflict((oc) => oc.column("store_id").doUpdateSet({ ...columns, ...meta }))
    .execute();
}

/** Checks the note for guests; throws StoreConfigError when it is too long or unreadable. */
function guestMessage(raw: string | null): string | null {
  const parsed = normalizeGuestMessage(raw);
  if (!parsed.ok) throw new StoreConfigError(parsed.error);
  return parsed.value;
}

/**
 * Stops or resumes guest orders at one store. `until` resumes it automatically. `message` is shown to
 * guests while paused; resuming clears it so it never returns with a later pause.
 */
export async function setStorePause(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  paused: boolean,
  until: Date | null,
  message: string | null,
  now: Date = new Date(),
): Promise<void> {
  if (paused && until && until <= now) throw new StoreConfigError("Waktu buka lagi harus di masa depan.");
  if (paused && until && until.getTime() - now.getTime() > 7 * 24 * 3600 * 1000) {
    throw new StoreConfigError("Jeda paling lama 7 hari. Untuk libur panjang, pakai tanggal tutup.");
  }
  const after = { is_paused: paused, paused_until: paused ? until : null, pause_message: paused ? guestMessage(message) : null };
  await db.transaction().execute(async (trx) => {
    await lockStore(trx, actor, storeId);
    const current = await getStoreSettings(trx, actor.merchantId, storeId);
    await writeStoreSettings(trx, actor, storeId, after, current.version);
    await audit(
      trx,
      actor,
      "store_settings",
      storeId,
      { is_paused: current.isPaused, paused_until: current.pausedUntil, pause_message: current.pauseMessage },
      after,
    );
  });
}

export { isPausedNow } from "@/lib/stores/pause";

// ---------------------------------------------------------------- channels

/** Channels Servana runs itself. Aggregators come through their integrations, not this form. */
export const OWN_CHANNELS = ["dine_in", "takeaway"] as const;
export type OwnChannel = (typeof OWN_CHANNELS)[number];

export type PaymentTiming = "pay_per_order" | "pay_at_counter" | "open_bill";
export type DineInMode = "table_qr" | "counter";

export interface ChannelConfig {
  channel: OwnChannel;
  isEnabled: boolean;
  /**
   * False when only the cashier takes this channel ("Hanya di kasir", `guest_ordering`, PM decision on
   * #355): guests see it on no link. Read back only when false, so a copy's record of a channel guests
   * order stays the same as before the column existed. Left out when saving keeps what is stored.
   */
  guestOrdering?: boolean;
  paymentTiming: PaymentTiming;
  dineInMode: DineInMode | null;
  minOrderAmount: number;
  /** Table-QR guests may call a waiter (dine in only). */
  callWaiter: boolean;
  /** Table-QR guests may ask for the bill (dine in only). */
  requestBill: boolean;
  /** The order form guests fill in at checkout on this channel (ADR-038), or null for none. */
  formTemplateId: string | null;
  /**
   * Scheduled pickup (ADR-043), takeaway only; null on dine in. Left out when saving keeps what is
   * stored, so a caller that does not edit it cannot switch it off by accident.
   */
  preorder?: PreorderSettings | null;
}

export async function getStoreChannels(db: Db, storeId: string): Promise<ChannelConfig[]> {
  const rows = await db
    .selectFrom("store_channels")
    .select([
      "channel",
      "is_enabled",
      "guest_ordering",
      "payment_timing",
      "dine_in_mode",
      "min_order_amount",
      "call_waiter_enabled",
      "request_bill_enabled",
      "allow_scheduled",
      "max_days_ahead",
      "preorder_slot_min",
      "preorder_lead_min",
      "preorder_kitchen_min",
      "form_template_id",
    ])
    .where("store_id", "=", storeId)
    .where("channel", "in", [...OWN_CHANNELS])
    .execute();
  return OWN_CHANNELS.map((channel) => {
    const row = rows.find((r) => r.channel === channel);
    return {
      channel,
      isEnabled: row?.is_enabled ?? false,
      ...(row?.guest_ordering === false ? { guestOrdering: false } : {}),
      paymentTiming: (row?.payment_timing as PaymentTiming | null) ?? "pay_per_order",
      dineInMode: channel === "dine_in" ? dineInModeOf(row?.dine_in_mode) : null,
      minOrderAmount: Number(row?.min_order_amount ?? 0),
      callWaiter: row?.call_waiter_enabled ?? false,
      requestBill: row?.request_bill_enabled ?? false,
      formTemplateId: row?.form_template_id ?? null,
      preorder:
        channel === "takeaway"
          ? {
              enabled: row?.allow_scheduled ?? false,
              maxDaysAhead: row?.max_days_ahead ?? 0,
              slotMinutes: row?.preorder_slot_min ?? 15,
              leadMinutes: row?.preorder_lead_min ?? 30,
              kitchenMinutes: row?.preorder_kitchen_min ?? 30,
            }
          : null,
    };
  });
}

const wholeIn = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

/** Checks pre-order settings; throws StoreConfigError with the first problem. */
export function checkPreorder(channel: OwnChannel, preorder: PreorderSettings | null): void {
  if (!preorder) return;
  if (channel !== "takeaway") throw new StoreConfigError("Pesan untuk nanti hanya untuk dibawa pulang.");
  if (!wholeIn(preorder.maxDaysAhead, 0, PREORDER_MAX_DAYS)) throw new StoreConfigError(`Pesan untuk nanti paling jauh ${PREORDER_MAX_DAYS} hari ke depan.`);
  if (!PREORDER_SLOT_MINUTES.includes(preorder.slotMinutes as 15)) throw new StoreConfigError("Jarak slot pilih 15, 30 atau 60 menit.");
  if (!wholeIn(preorder.leadMinutes, 0, PREORDER_LEAD_MAX)) throw new StoreConfigError(`Waktu siap minimal 0 sampai ${PREORDER_LEAD_MAX} menit.`);
  if (!wholeIn(preorder.kitchenMinutes, 0, PREORDER_KITCHEN_MAX)) {
    throw new StoreConfigError(`Kirim ke dapur 0 sampai ${PREORDER_KITCHEN_MAX} menit sebelum jam ambil.`);
  }
}

/** Checks a channel's settings; throws StoreConfigError with the first problem. */
export function checkChannel(config: ChannelConfig): void {
  if (!OWN_CHANNELS.includes(config.channel)) throw new StoreConfigError("Cara pesan tidak dikenal.");
  // The pay-mode and dine-in-mode rules are shared with the Studio store preview.
  const combo = channelComboProblem(config);
  if (combo) throw new StoreConfigError(combo);
  if (!Number.isInteger(config.minOrderAmount) || config.minOrderAmount < 0 || config.minOrderAmount > PRICE_MAX_RUPIAH) {
    throw new StoreConfigError("Minimal pesanan tidak valid.");
  }
  if ((config.callWaiter || config.requestBill) && config.dineInMode !== "table_qr") {
    throw new StoreConfigError("Panggil pelayan dan minta bill butuh QR di meja, supaya staf tahu meja mana yang memanggil.");
  }
  checkPreorder(config.channel, config.preorder ?? null);
}

/**
 * Saves one channel of a store. A channel paid at the till also switches Tunai on (ensureCounterCash),
 * which needs `options.mayConfigurePayments` (the actor's `payment.config`); without it a save that turns
 * paying at the till on is refused when the till could take no money, and the refusal is audited.
 */
export async function saveStoreChannel(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  config: ChannelConfig,
  options: { mayConfigurePayments?: boolean } = {},
): Promise<void> {
  checkChannel(config);
  try {
    await saveChannelIn(db, actor, storeId, config, options.mayConfigurePayments ?? false);
  } catch (error) {
    if (!(error instanceof CounterCashError)) throw error;
    // The save rolled back; the attempt stays in the log so the owner sees who asked for it.
    await audit(db, actor, "store_channels", storeId, null, { channel: config.channel, paymentTiming: config.paymentTiming, refused: "counter_cash_needs_payment_config" });
    throw new StoreConfigError(error.message);
  }
}

async function saveChannelIn(db: Kysely<DB>, actor: Actor, storeId: string, config: ChannelConfig, mayConfigurePayments: boolean): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStore(trx, actor, storeId);
    // store_channels has no merchant_id, so the template is checked against the store's merchant here.
    if (config.formTemplateId) {
      const template = await trx
        .selectFrom("form_templates")
        .select("fields")
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", config.formTemplateId)
        .executeTakeFirst();
      if (!template) throw new StoreConfigError("Form tidak ditemukan. Muat ulang halaman.");
      // A form whose stored questions no longer pass the rules is not attached (checkout would refuse every order).
      try {
        parseFormFields(template.fields);
      } catch {
        throw new StoreConfigError("Form ini tidak terbaca. Buka Form pesanan dan simpan ulang.");
      }
    }
    const before = (await getStoreChannels(trx, storeId)).find((c) => c.channel === config.channel);
    // "Bayar tiap pesan" can be chosen before a gateway is on: guests pay at the counter until it is
    // (effectiveTiming, ADR-034; PM 18 Okt 2026). The channel form says so under the choice.
    const values = {
      is_enabled: config.isEnabled,
      ...(config.guestOrdering === undefined ? {} : { guest_ordering: config.guestOrdering }),
      payment_timing: config.paymentTiming,
      dine_in_mode: config.dineInMode,
      min_order_amount: config.minOrderAmount,
      call_waiter_enabled: config.callWaiter,
      request_bill_enabled: config.requestBill,
      form_template_id: config.formTemplateId,
      ...(config.preorder
        ? {
            allow_scheduled: config.preorder.enabled,
            max_days_ahead: config.preorder.maxDaysAhead,
            preorder_slot_min: config.preorder.slotMinutes,
            preorder_lead_min: config.preorder.leadMinutes,
            preorder_kitchen_min: config.preorder.kitchenMinutes,
          }
        : {}),
    };
    await trx
      .insertInto("store_channels")
      .values({ store_id: storeId, channel: config.channel, ...values })
      .onConflict((oc) => oc.columns(["store_id", "channel"]).doUpdateSet(values))
      .execute();
    await audit(trx, actor, "store_channels", storeId, before, config);
    // Guests paying at the till pay cash there: Tunai is switched on when the save turns paying at the
    // till on. An edit to a channel that already pays there (its minimum order, say) leaves the methods
    // alone, for the owner as for anyone else, so a Tunai switched off on Pembayaran stays off.
    const paysAtTill = (c: { isEnabled: boolean; paymentTiming: string } | null | undefined) =>
      Boolean(c?.isEnabled && (c.paymentTiming === "pay_at_counter" || c.paymentTiming === "open_bill"));
    if (paysAtTill(config) && !paysAtTill(before)) await ensureCounterCash(trx, actor, storeId, mayConfigurePayments);
  });
}

// ---------------------------------------------------------------- hours and closures

export async function getStoreHours(db: Db, storeId: string): Promise<HoursRange[]> {
  const rows = await db
    .selectFrom("store_hours")
    .select(["day_of_week", "open_time", "close_time"])
    .where("store_id", "=", storeId)
    .where("channel", "is", null)
    .orderBy("day_of_week")
    .orderBy("open_time")
    .execute();
  return rows.map((row) => ({ day: row.day_of_week, open: row.open_time.slice(0, 5), close: row.close_time.slice(0, 5) }));
}

/** Replaces a store's opening hours. An empty list means the store has not set hours and is always open. */
export async function saveStoreHours(db: Kysely<DB>, actor: Actor, storeId: string, ranges: HoursRange[]): Promise<void> {
  const problem = hoursProblem(ranges);
  if (problem) throw new StoreConfigError(problem);
  await db.transaction().execute(async (trx) => {
    await lockStore(trx, actor, storeId);
    const before = await getStoreHours(trx, storeId);
    await trx.deleteFrom("store_hours").where("store_id", "=", storeId).where("channel", "is", null).execute();
    if (ranges.length) {
      await trx
        .insertInto("store_hours")
        .values(ranges.map((r) => ({ store_id: storeId, channel: null, day_of_week: r.day, open_time: r.open, close_time: r.close })))
        .execute();
    }
    await audit(trx, actor, "store_hours", storeId, before, ranges);
  });
}

export interface Closure {
  date: string;
  /** A note for staff; guests never see it. */
  reason: string | null;
  /** The note guests see on that day. */
  guestMessage: string | null;
}

export async function getStoreClosures(db: Db, storeId: string, fromDate?: string): Promise<Closure[]> {
  let query = db.selectFrom("store_closures").select(["closed_on", "reason", "guest_message"]).where("store_id", "=", storeId);
  if (fromDate) query = query.where("closed_on", ">=", fromDate as unknown as Date);
  const rows = await query.orderBy("closed_on").execute();
  return rows.map((row) => ({ date: toDateString(row.closed_on), reason: row.reason, guestMessage: row.guest_message }));
}

export function toDateString(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  // pg returns DATE as a local-midnight Date; format it back without shifting the day.
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, "0");
  const d = String(value.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function addStoreClosure(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  date: string,
  reason: string | null,
  message: string | null,
  today: string,
): Promise<void> {
  if (!DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new StoreConfigError("Tanggal tidak valid.");
  if (date < today) throw new StoreConfigError("Tanggal tutup tidak boleh di masa lalu.");
  if (reason && reason.length > 120) throw new StoreConfigError("Alasan maksimal 120 karakter.");
  const guest = guestMessage(message);
  await db.transaction().execute(async (trx) => {
    await lockStore(trx, actor, storeId);
    const inserted = await trx
      .insertInto("store_closures")
      .values({ store_id: storeId, closed_on: date as unknown as Date, reason, guest_message: guest })
      .onConflict((oc) => oc.columns(["store_id", "closed_on"]).doNothing())
      .returning("closed_on")
      .executeTakeFirst();
    if (!inserted) throw new StoreConfigError("Tanggal itu sudah ditandai tutup.");
    await audit(trx, actor, "store_closures", storeId, undefined, { date, reason, guestMessage: guest });
  });
}

export async function removeStoreClosure(db: Kysely<DB>, actor: Actor, storeId: string, date: string): Promise<void> {
  if (!DATE.test(date)) throw new StoreConfigError("Tanggal tidak valid.");
  await db.transaction().execute(async (trx) => {
    await lockStore(trx, actor, storeId);
    const removed = await trx
      .deleteFrom("store_closures")
      .where("store_id", "=", storeId)
      .where("closed_on", "=", date as unknown as Date)
      .returning(["reason", "guest_message"])
      .executeTakeFirst();
    if (!removed) throw new StoreConfigError("Tanggal tutup tidak ditemukan.");
    await audit(trx, actor, "store_closures", storeId, { date, reason: removed.reason, guestMessage: removed.guest_message }, undefined);
  });
}
