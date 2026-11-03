import "server-only";
import type { Kysely, Transaction } from "kysely";
import { normalizePhone } from "@/lib/contact";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";
import { maskPhone } from "@/server/crm/contact";
import type { MessageSender } from "@/server/crm/messaging";
import type { DB } from "@/server/db/types";
import { getStoreClosures } from "@/server/stores/config";
import { localClock } from "@/server/stores/hours";
import { captureServerError } from "@/server/telemetry/posthog";
import { reservationConfirmation } from "./messages";
import { fromRow, readReservationHours, SETTINGS_COLUMNS, type ReservationSettings } from "./settings";
import { bookingDates, cancelUntil, freeTimes, slotTimes, type SeatTable } from "./slots";
import { chooseSender } from "@/server/whatsapp/choose-sender";

/*
 * Guests booking a table from Servana Order (ADR-046). The page and the booking ask `timesFor` the same
 * question, so a time the page offers is one the server accepts. Booking locks the store's settings
 * row first: two guests after the last seats queue behind each other and the second is refused.
 */

type Db = Kysely<DB> | Transaction<DB>;

export type ReservationErrorCode = "not_found" | "disabled" | "invalid_input" | "unavailable" | "too_late" | "not_cancellable" | "rate_limited";

const STATUS: Record<ReservationErrorCode, number> = {
  not_found: 404,
  disabled: 409,
  invalid_input: 400,
  unavailable: 409,
  too_late: 409,
  not_cancellable: 409,
  rate_limited: 429,
};

export class ReservationError extends Error {
  constructor(
    readonly code: ReservationErrorCode,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "ReservationError";
  }

  get status(): number {
    return STATUS[this.code];
  }
}

export type ReservationStatus = "booked" | "arrived" | "no_show" | "cancelled";

interface GuestStore {
  id: string;
  merchantId: string;
  code: string;
  name: string;
  timeZone: string;
}

/** An active store of an active merchant, by the merchant's slug and the store's code. */
async function findStore(db: Db, merchantSlug: string, storeCode: string): Promise<GuestStore | null> {
  const row = await db
    .selectFrom("stores as s")
    .innerJoin("merchants as m", "m.id", "s.merchant_id")
    .select(["s.id", "s.merchant_id", "s.code", "s.name", "s.timezone"])
    .where("m.slug", "=", merchantSlug)
    .where("m.status", "=", "active")
    .where("m.deleted_at", "is", null)
    .where("s.code", "=", storeCode)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .executeTakeFirst();
  return row ? { id: row.id, merchantId: row.merchant_id, code: row.code, name: row.name, timeZone: row.timezone } : null;
}

interface BookingContext {
  store: GuestStore;
  rules: ReservationSettings;
  ranges: Awaited<ReturnType<typeof readReservationHours>>;
  closedDates: Set<string>;
  tables: SeatTable[];
}

async function loadContext(db: Db, store: GuestStore, rules: ReservationSettings, now: Date): Promise<BookingContext> {
  const today = localClock(now, store.timeZone).date;
  const [ranges, closures, tables] = await Promise.all([
    readReservationHours(db, store.id),
    getStoreClosures(db, store.id, today),
    rules.capacityMode === "per_table"
      ? db
          .selectFrom("dining_tables")
          .select(["id", "code", "capacity"])
          .where("store_id", "=", store.id)
          .where("is_active", "=", true)
          .where("capacity", ">", 0)
          .execute()
      : Promise.resolve([]),
  ]);
  return {
    store,
    rules,
    ranges,
    closedDates: new Set(closures.map((c) => c.date)),
    tables: tables.map((t) => ({ id: t.id, code: t.code, capacity: t.capacity ?? 0 })),
  };
}

const slotsOn = (ctx: BookingContext, date: string, now: Date) =>
  slotTimes({ rules: ctx.rules, ranges: ctx.ranges, closedDates: ctx.closedDates, timeZone: ctx.store.timeZone, date, now });

/** Every start time on a date with whether this party fits: the one rule for the page and the booking. */
async function timesFor(db: Db, ctx: BookingContext, date: string, partySize: number, now: Date) {
  const times = slotsOn(ctx, date, now);
  if (!times.length) return [];
  const from = times[0].at;
  const to = new Date(times[times.length - 1].at.getTime() + ctx.rules.durationMinutes * 60_000);
  const rows = await db
    .selectFrom("reservations")
    .select(["starts_at", "ends_at", "party_size", "table_id"])
    .where("merchant_id", "=", ctx.store.merchantId)
    .where("store_id", "=", ctx.store.id)
    .where("status", "in", ["booked", "arrived"])
    .where("starts_at", "<", to)
    .where("ends_at", ">", from)
    .execute();
  const bookings = rows.map((r) => ({ startsAt: r.starts_at, endsAt: r.ends_at, partySize: r.party_size, tableId: r.table_id }));
  return freeTimes({ rules: ctx.rules, times, bookings, tables: ctx.tables, partySize });
}

async function readSettings(db: Db, store: GuestStore, lock: boolean): Promise<ReservationSettings | null> {
  let query = db
    .selectFrom("store_reservation_settings")
    .select(SETTINGS_COLUMNS)
    .where("merchant_id", "=", store.merchantId)
    .where("store_id", "=", store.id);
  if (lock) query = query.forUpdate();
  const row = await query.executeTakeFirst();
  return row ? fromRow(row) : null;
}

// ---------------------------------------------------------------- the page

export interface ReservationPage {
  store: { code: string; name: string };
  enabled: boolean;
  maxPartySize: number;
  durationMinutes: number;
  cancelBeforeMinutes: number;
  /** The dates a guest may pick; `open` when at least one time on it is still ahead. */
  dates: { date: string; open: boolean }[];
  /** The date shown, or null when the one asked for cannot be booked. */
  date: string | null;
  party: number;
  /** What the guest asked for that cannot be used, so the page can say so. */
  refused: "date" | "party" | null;
  times: { time: string; available: boolean }[];
}

/**
 * What the reservation page shows for a store: its dates, and the times on one date for one party.
 * Without a date the first date with a time ahead is shown. A date or party the store does not take is
 * reported, not replaced.
 */
export async function reservationPage(
  db: Kysely<DB>,
  merchantSlug: string,
  storeCode: string,
  ask: { date?: string | null; party?: string | null },
  now = new Date(),
): Promise<ReservationPage | null> {
  const store = await findStore(db, merchantSlug, storeCode);
  if (!store) return null;
  const rules = await readSettings(db, store, false);
  const base = { store: { code: store.code, name: store.name } };
  if (!rules?.enabled) {
    return { ...base, enabled: false, maxPartySize: 0, durationMinutes: 0, cancelBeforeMinutes: 0, dates: [], date: null, party: 0, refused: null, times: [] };
  }
  const ctx = await loadContext(db, store, rules, now);
  const dates = bookingDates(localClock(now, store.timeZone).date, rules.maxDaysAhead).map((date) => ({ date, open: slotsOn(ctx, date, now).length > 0 }));
  let refused: ReservationPage["refused"] = null;

  const askedParty = ask.party ? Number(ask.party) : null;
  let party = Math.min(2, rules.maxPartySize);
  if (askedParty !== null) {
    if (Number.isInteger(askedParty) && askedParty >= 1 && askedParty <= rules.maxPartySize) party = askedParty;
    else refused = "party";
  }

  let date: string | null;
  if (ask.date) {
    date = dates.some((d) => d.date === ask.date && d.open) ? ask.date : null;
    if (!date) refused = "date";
  } else {
    date = dates.find((d) => d.open)?.date ?? null;
  }
  const times = date && refused !== "party" ? await timesFor(db, ctx, date, party, now) : [];
  return {
    ...base,
    enabled: true,
    maxPartySize: rules.maxPartySize,
    durationMinutes: rules.durationMinutes,
    cancelBeforeMinutes: rules.cancelBeforeMinutes,
    dates,
    date,
    party,
    refused,
    times: times.map((t) => ({ time: t.time, available: t.available })),
  };
}

// ---------------------------------------------------------------- booking

export interface BookingInput {
  storeCode: string;
  date: string;
  time: string;
  partySize: number;
  name: string;
  /** E.164. */
  phone: string;
  idempotencyKey: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STORE_CODE = /^[A-Za-z0-9_-]{1,40}$/;

/** Checks a booking request from the browser. Each refusal names its field. */
export function parseBookingInput(body: unknown): BookingInput {
  const raw = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const text = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string).trim() : "");
  const storeCode = text("storeCode");
  if (!STORE_CODE.test(storeCode)) throw new ReservationError("invalid_input", "Toko tidak dikenal.", "storeCode");
  const date = text("date");
  if (!DATE.test(date)) throw new ReservationError("invalid_input", "Pilih tanggal.", "date");
  const time = text("time");
  if (!TIME.test(time)) throw new ReservationError("invalid_input", "Pilih jam.", "time");
  const partySize = raw.partySize;
  if (typeof partySize !== "number" || !Number.isInteger(partySize) || partySize < 1 || partySize > 100) {
    throw new ReservationError("invalid_input", "Jumlah orang tidak valid.", "partySize");
  }
  const name = text("name").replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 80) throw new ReservationError("invalid_input", "Isi nama, paling banyak 80 huruf.", "name");
  const phone = normalizePhone(text("phone"));
  if (!phone) throw new ReservationError("invalid_input", "Nomor HP tidak valid.", "phone");
  const idempotencyKey = text("idempotencyKey");
  if (!UUID.test(idempotencyKey)) throw new ReservationError("invalid_input", "Muat ulang halaman, lalu coba lagi.", "idempotencyKey");
  return { storeCode, date, time, partySize, name, phone, idempotencyKey: idempotencyKey.toLowerCase() };
}

/** A booking as the guest sees it on the confirmation page. The phone is masked. */
export interface GuestReservation {
  storeName: string;
  storeCode: string;
  timeZone: string;
  /** Local date and times at the store. */
  date: string;
  time: string;
  endTime: string;
  partySize: number;
  guestName: string;
  phoneMasked: string;
  tableCode: string | null;
  status: ReservationStatus;
  cancelUntil: string;
  canCancel: boolean;
}

const pad = (value: number) => String(value).padStart(2, "0");
const hhmm = (minute: number) => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;

const GUEST_COLUMNS = [
  "r.id",
  "r.status",
  "r.starts_at",
  "r.ends_at",
  "r.party_size",
  "r.guest_name",
  "r.guest_phone",
  "r.cancel_until",
  "t.code as table_code",
  "s.name as store_name",
  "s.code as store_code",
  "s.timezone",
] as const;

type GuestRow = {
  status: string;
  starts_at: Date;
  ends_at: Date;
  party_size: number;
  guest_name: string;
  guest_phone: string;
  cancel_until: Date;
  table_code: string | null;
  store_name: string;
  store_code: string;
  timezone: string;
};

function toGuest(row: GuestRow, now: Date): GuestReservation {
  const start = localClock(row.starts_at, row.timezone);
  const status = row.status as ReservationStatus;
  return {
    storeName: row.store_name,
    storeCode: row.store_code,
    timeZone: row.timezone,
    date: start.date,
    time: hhmm(start.minute),
    endTime: hhmm(localClock(row.ends_at, row.timezone).minute),
    partySize: row.party_size,
    guestName: row.guest_name,
    phoneMasked: maskPhone(row.guest_phone),
    tableCode: row.table_code,
    status,
    cancelUntil: row.cancel_until.toISOString(),
    canCancel: status === "booked" && now.getTime() < row.cancel_until.getTime(),
  };
}

function guestQuery(db: Db, merchantId: string) {
  return db
    .selectFrom("reservations as r")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "r.store_id").onRef("s.merchant_id", "=", "r.merchant_id"))
    .leftJoin("dining_tables as t", "t.id", "r.table_id")
    .select(GUEST_COLUMNS)
    .where("r.merchant_id", "=", merchantId);
}

export interface BookOptions {
  /** Sends the guest a confirmation when a messaging provider is configured; none means none is sent. */
  sender?: MessageSender | null;
  /** The guest's cancel page for a token, for the message. */
  link?: (token: string) => string | null;
  /** Where the OpenWA config is read from; the process environment when the caller says nothing. */
  env?: Record<string, string | undefined>;
}

export interface BookResult {
  /** Shown once: only its hash is stored. */
  token: string;
  created: boolean;
  reservation: GuestReservation;
}

/**
 * Books a time. Refuses a store that does not take reservations, a party above its largest, and a time
 * `timesFor` does not mark free. The same idempotency key returns the same booking with a new token,
 * because the first token cannot be read back.
 */
export async function bookReservation(db: Kysely<DB>, merchantSlug: string, input: BookingInput, now = new Date(), options: BookOptions = {}): Promise<BookResult> {
  const token = newSessionToken();
  const tokenHash = hashSessionToken(token);
  const result = await db.transaction().execute(async (trx) => {
    const store = await findStore(trx, merchantSlug, input.storeCode);
    if (!store) throw new ReservationError("not_found", "Toko tidak ditemukan.");
    const rules = await readSettings(trx, store, true);
    if (!rules?.enabled) throw new ReservationError("disabled", "Toko ini belum menerima reservasi.");

    const replay = await trx
      .updateTable("reservations")
      .set({ cancel_token_hash: tokenHash })
      .where("merchant_id", "=", store.merchantId)
      .where("store_id", "=", store.id)
      .where("idempotency_key", "=", input.idempotencyKey)
      .returning("id")
      .executeTakeFirst();
    if (replay) return { id: replay.id, merchantId: store.merchantId, created: false };

    if (input.partySize > rules.maxPartySize) {
      throw new ReservationError("invalid_input", `Reservasi online paling banyak ${rules.maxPartySize} orang.`, "partySize");
    }
    const ctx = await loadContext(trx, store, rules, now);
    const slot = (await timesFor(trx, ctx, input.date, input.partySize, now)).find((t) => t.time === input.time);
    if (!slot?.available) throw new ReservationError("unavailable", "Jam itu sudah penuh atau tidak tersedia. Pilih jam lain.", "time");

    const inserted = await trx
      .insertInto("reservations")
      .values({
        merchant_id: store.merchantId,
        store_id: store.id,
        table_id: slot.tableId,
        starts_at: slot.at,
        ends_at: new Date(slot.at.getTime() + rules.durationMinutes * 60_000),
        local_date: input.date as unknown as Date,
        party_size: input.partySize,
        guest_name: input.name,
        guest_phone: input.phone,
        cancel_token_hash: tokenHash,
        cancel_until: cancelUntil(slot.at, rules.cancelBeforeMinutes),
        idempotency_key: input.idempotencyKey,
        created_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { id: inserted.id, merchantId: store.merchantId, created: true };
  });

  const row = await guestQuery(db, result.merchantId).where("r.id", "=", result.id).executeTakeFirstOrThrow();
  const reservation = toGuest(row, now);
  if (result.created && options.sender) {
    const link = options.link?.(token) ?? null;
    try {
      const chosen = await chooseSender(db, { merchantId: result.merchantId, purpose: "transactional", kind: "reservation", now }, { shared: { sender: options.sender, guard: null }, env: options.env ?? process.env });
      if (!chosen.ok) throw new Error("no connected WhatsApp number");
      await chosen.sender.send({
        id: result.id,
        channel: "whatsapp",
        to: row.guest_phone,
        subject: null,
        body: reservationConfirmation(reservation, link),
        providerTemplateName: null,
      });
    } catch (error) {
      // The booking stands; the guest still has the link on the confirmation page.
      captureServerError(error, { service: "order", tags: { area: "reservations", step: "confirmation_message" } });
    }
  }
  return { token, created: result.created, reservation };
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

async function merchantIdOf(db: Db, merchantSlug: string): Promise<string | null> {
  const row = await db
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", merchantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  return row?.id ?? null;
}

/** A booking by its cancel link, only within the merchant the link names. */
export async function reservationByToken(db: Kysely<DB>, merchantSlug: string, token: string, now = new Date()): Promise<GuestReservation | null> {
  if (!TOKEN.test(token)) return null;
  const merchantId = await merchantIdOf(db, merchantSlug);
  if (!merchantId) return null;
  const row = await guestQuery(db, merchantId).where("r.cancel_token_hash", "=", hashSessionToken(token)).executeTakeFirst();
  return row ? toGuest(row, now) : null;
}

/** Cancels from the guest's link, until the deadline promised at booking. Cancelling twice is a no-op. */
export async function cancelReservation(db: Kysely<DB>, merchantSlug: string, token: string, now = new Date()): Promise<GuestReservation> {
  if (!TOKEN.test(token)) throw new ReservationError("not_found", "Reservasi tidak ditemukan.");
  return db.transaction().execute(async (trx) => {
    const merchantId = await merchantIdOf(trx, merchantSlug);
    if (!merchantId) throw new ReservationError("not_found", "Reservasi tidak ditemukan.");
    const row = await guestQuery(trx, merchantId)
      .where("r.cancel_token_hash", "=", hashSessionToken(token))
      .forUpdate(["r"])
      .executeTakeFirst();
    if (!row) throw new ReservationError("not_found", "Reservasi tidak ditemukan.");
    if (row.status === "cancelled") return toGuest(row, now);
    if (row.status !== "booked") throw new ReservationError("not_cancellable", "Reservasi ini sudah dicatat oleh toko dan tidak bisa dibatalkan.");
    if (now.getTime() >= row.cancel_until.getTime()) {
      throw new ReservationError("too_late", "Batas pembatalan sudah lewat. Hubungi toko langsung.");
    }
    await trx
      .updateTable("reservations")
      .set({ status: "cancelled", cancelled_at: now, cancelled_by: "guest" })
      .where("id", "=", row.id)
      .where("merchant_id", "=", merchantId)
      .execute();
    return toGuest({ ...row, status: "cancelled" }, now);
  });
}

/** Whether a store takes reservations now, for the link on the menu. */
export async function storeTakesReservations(db: Kysely<DB>, merchantId: string, storeId: string): Promise<boolean> {
  const row = await db
    .selectFrom("store_reservation_settings")
    .select("enabled")
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .executeTakeFirst();
  return row?.enabled === true;
}
