import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { lockStore } from "@/server/stores/access";
import { hoursProblem, type HoursRange } from "@/server/stores/hours";
import { CAPACITY_MODES, SLOT_MINUTES, type CapacityMode, type ReservationRules } from "./slots";

/*
 * A store's reservation settings and hours, edited in Servana Studio (ADR-046). Every read and write
 * is scoped to the actor's merchant and the stores the actor may manage (`lockStore`).
 */

type Db = Kysely<DB> | Transaction<DB>;

export class ReservationConfigError extends Error {}

export interface ReservationSettings extends ReservationRules {
  enabled: boolean;
}

/** What a store has before anyone opens its reservation settings: switched off. */
export const DEFAULT_RESERVATION_SETTINGS: ReservationSettings = {
  enabled: false,
  slotMinutes: 30,
  durationMinutes: 90,
  capacityMode: "per_slot",
  guestsPerSlot: 20,
  maxPartySize: 8,
  maxDaysAhead: 30,
  cancelBeforeMinutes: 120,
};

const LIMITS = {
  durationMinutes: [15, 480],
  guestsPerSlot: [1, 1000],
  maxPartySize: [1, 100],
  maxDaysAhead: [0, 90],
  cancelBeforeMinutes: [0, 10080],
} as const;

function wholeNumber(raw: string, label: string, [min, max]: readonly [number, number]): number {
  const text = raw.trim();
  if (!/^\d+$/.test(text) || Number(text) < min || Number(text) > max) {
    throw new ReservationConfigError(`${label} harus bilangan bulat ${min}–${max.toLocaleString("id-ID")}.`);
  }
  return Number(text);
}

/** Reads the Studio form. Every refusal names the field so staff can fix it. */
export function parseReservationSettings(raw: {
  enabled: boolean;
  slotMinutes: string;
  durationMinutes: string;
  capacityMode: string;
  guestsPerSlot: string;
  maxPartySize: string;
  maxDaysAhead: string;
  cancelBeforeMinutes: string;
}): ReservationSettings {
  const slotMinutes = Number(raw.slotMinutes);
  if (!(SLOT_MINUTES as readonly number[]).includes(slotMinutes)) throw new ReservationConfigError("Interval slot harus 15, 30 atau 60 menit.");
  if (!(CAPACITY_MODES as readonly string[]).includes(raw.capacityMode)) throw new ReservationConfigError("Pilih kapasitas per slot atau per meja.");
  const capacityMode = raw.capacityMode as CapacityMode;
  const settings: ReservationSettings = {
    enabled: raw.enabled,
    slotMinutes,
    durationMinutes: wholeNumber(raw.durationMinutes, "Durasi", LIMITS.durationMinutes),
    capacityMode,
    guestsPerSlot: capacityMode === "per_slot" ? wholeNumber(raw.guestsPerSlot, "Kapasitas per slot", LIMITS.guestsPerSlot) : null,
    maxPartySize: wholeNumber(raw.maxPartySize, "Jumlah orang terbanyak", LIMITS.maxPartySize),
    maxDaysAhead: wholeNumber(raw.maxDaysAhead, "Batas hari ke depan", LIMITS.maxDaysAhead),
    cancelBeforeMinutes: wholeNumber(raw.cancelBeforeMinutes, "Batas pembatalan", LIMITS.cancelBeforeMinutes),
  };
  if (settings.guestsPerSlot !== null && settings.maxPartySize > settings.guestsPerSlot) {
    throw new ReservationConfigError("Jumlah orang terbanyak tidak boleh lebih dari kapasitas per slot.");
  }
  return settings;
}

type SettingsRow = {
  enabled: boolean;
  slot_minutes: number;
  duration_minutes: number;
  capacity_mode: string;
  guests_per_slot: number | null;
  max_party_size: number;
  max_days_ahead: number;
  cancel_before_minutes: number;
};

export const SETTINGS_COLUMNS = [
  "enabled",
  "slot_minutes",
  "duration_minutes",
  "capacity_mode",
  "guests_per_slot",
  "max_party_size",
  "max_days_ahead",
  "cancel_before_minutes",
] as const;

export function fromRow(row: SettingsRow): ReservationSettings {
  return {
    enabled: row.enabled,
    slotMinutes: row.slot_minutes,
    durationMinutes: row.duration_minutes,
    capacityMode: row.capacity_mode as CapacityMode,
    guestsPerSlot: row.guests_per_slot,
    maxPartySize: row.max_party_size,
    maxDaysAhead: row.max_days_ahead,
    cancelBeforeMinutes: row.cancel_before_minutes,
  };
}

export async function readReservationHours(db: Db, storeId: string): Promise<HoursRange[]> {
  const rows = await db
    .selectFrom("store_reservation_hours")
    .select(["day_of_week", "open_time", "close_time"])
    .where("store_id", "=", storeId)
    .orderBy("day_of_week")
    .orderBy("open_time")
    .execute();
  return rows.map((row) => ({ day: row.day_of_week, open: row.open_time.slice(0, 5), close: row.close_time.slice(0, 5) }));
}

export interface StoreReservationConfig {
  settings: ReservationSettings;
  hours: HoursRange[];
  /** Active tables with a seat count: what a per-table store can give out. */
  seatedTables: number;
}

/**
 * A store's settings for Studio. The caller has already loaded the store through `getStore`, which
 * checks the merchant and the actor's stores; the queries here still name the merchant.
 */
export async function getReservationConfig(db: Kysely<DB>, merchantId: string, storeId: string): Promise<StoreReservationConfig> {
  const [row, hours, tables] = await Promise.all([
    db
      .selectFrom("store_reservation_settings")
      .select(SETTINGS_COLUMNS)
      .where("merchant_id", "=", merchantId)
      .where("store_id", "=", storeId)
      .executeTakeFirst(),
    readReservationHours(db, storeId),
    db
      .selectFrom("dining_tables as t")
      .innerJoin("stores as s", "s.id", "t.store_id")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("s.merchant_id", "=", merchantId)
      .where("t.store_id", "=", storeId)
      .where("t.is_active", "=", true)
      .where("t.capacity", ">", 0)
      .executeTakeFirstOrThrow(),
  ]);
  return { settings: row ? fromRow(row) : DEFAULT_RESERVATION_SETTINGS, hours: row ? hours : [], seatedTables: Number(tables.count) };
}

async function currentRow(trx: Transaction<DB>, merchantId: string, storeId: string) {
  return trx
    .selectFrom("store_reservation_settings")
    .select(SETTINGS_COLUMNS)
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .forUpdate()
    .executeTakeFirst();
}

function toRow(settings: ReservationSettings) {
  return {
    enabled: settings.enabled,
    slot_minutes: settings.slotMinutes,
    duration_minutes: settings.durationMinutes,
    capacity_mode: settings.capacityMode,
    guests_per_slot: settings.guestsPerSlot,
    max_party_size: settings.maxPartySize,
    max_days_ahead: settings.maxDaysAhead,
    cancel_before_minutes: settings.cancelBeforeMinutes,
  };
}

/** Saves a store's settings. Bookings already made keep their time, table and cancel deadline. */
export async function saveReservationSettings(db: Kysely<DB>, actor: Actor, storeId: string, settings: ReservationSettings, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const store = await lockStore(trx, actor, storeId);
    const before = await currentRow(trx, actor.merchantId, store.id);
    const values = { ...toRow(settings), updated_at: now };
    if (before) {
      await trx
        .updateTable("store_reservation_settings")
        .set(values)
        .where("merchant_id", "=", actor.merchantId)
        .where("store_id", "=", store.id)
        .execute();
    } else {
      await trx.insertInto("store_reservation_settings").values({ ...values, store_id: store.id, merchant_id: actor.merchantId }).execute();
    }
    await audit(trx, actor, "store_reservation_settings", store.id, before ? fromRow(before) : undefined, settings);
  });
}

/** Replaces the hours bookings may start in. Saving hours first creates the settings, switched off. */
export async function saveReservationHours(db: Kysely<DB>, actor: Actor, storeId: string, ranges: HoursRange[], now = new Date()): Promise<void> {
  const problem = hoursProblem(ranges);
  if (problem) throw new ReservationConfigError(problem);
  await db.transaction().execute(async (trx) => {
    const store = await lockStore(trx, actor, storeId);
    if (!(await currentRow(trx, actor.merchantId, store.id))) {
      await trx
        .insertInto("store_reservation_settings")
        .values({ ...toRow(DEFAULT_RESERVATION_SETTINGS), store_id: store.id, merchant_id: actor.merchantId, updated_at: now })
        .execute();
    }
    const before = await readReservationHours(trx, store.id);
    await trx.deleteFrom("store_reservation_hours").where("store_id", "=", store.id).execute();
    if (ranges.length) {
      await trx
        .insertInto("store_reservation_hours")
        .values(ranges.map((r) => ({ store_id: store.id, day_of_week: r.day, open_time: r.open, close_time: r.close })))
        .execute();
    }
    await audit(trx, actor, "store_reservation_hours", store.id, before, ranges);
  });
}
