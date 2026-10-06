import { sql, type Kysely } from "kysely";
import { requirePermission, type CounterDevice } from "@/server/counter/auth";
import type { CounterContext } from "@/server/counter/context";
import { CounterError, notFound } from "@/server/counter/errors";
import { maskPhone } from "@/server/crm/contact";
import type { DB } from "@/server/db/types";
import { addDays, localClock } from "@/server/stores/hours";
import type { ReservationStatus } from "./book";

/*
 * Reservations on Servana Counter (ADR-046): the store's bookings for today and the next days, heard
 * on the live topic `reservations`, and staff marking a guest arrived or no-show. Every read and write
 * is scoped to the device's merchant and store. The guest's phone leaves the server masked.
 */

/** Bookings after today that Counter lists, so a booking for later in the week is seen when it arrives. */
export const UPCOMING_DAYS = 7;

export interface CounterReservation {
  id: string;
  /** The store's local date and time. */
  date: string;
  time: string;
  endTime: string;
  startsAt: Date;
  partySize: number;
  guestName: string;
  phoneMasked: string;
  table: { id: string; code: string } | null;
  status: ReservationStatus;
  cancelledBy: "guest" | "staff" | null;
  createdAt: Date;
}

export interface CounterReservations {
  /** Whether the store takes new bookings; earlier ones are listed either way. */
  enabled: boolean;
  date: string;
  today: CounterReservation[];
  /** Still booked, after today. */
  upcoming: CounterReservation[];
}

const pad = (value: number) => String(value).padStart(2, "0");
const hhmm = (minute: number) => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;

const select = (db: Kysely<DB>, device: CounterDevice) =>
  db
    .selectFrom("reservations as r")
    .leftJoin("dining_tables as t", (join) => join.onRef("t.id", "=", "r.table_id").onRef("t.store_id", "=", "r.store_id"))
    .select([
      "r.id",
      "r.starts_at",
      "r.ends_at",
      sql<string>`r.local_date::text`.as("local_date"),
      "r.party_size",
      "r.guest_name",
      "r.guest_phone",
      "r.status",
      "r.cancelled_by",
      "r.created_at",
      "t.id as table_id",
      "t.code as table_code",
    ])
    .where("r.merchant_id", "=", device.merchantId)
    .where("r.store_id", "=", device.storeId);

type Row = Awaited<ReturnType<ReturnType<typeof select>["executeTakeFirstOrThrow"]>>;

function view(row: Row, timeZone: string): CounterReservation {
  return {
    id: row.id,
    date: row.local_date,
    time: hhmm(localClock(row.starts_at, timeZone).minute),
    endTime: hhmm(localClock(row.ends_at, timeZone).minute),
    startsAt: row.starts_at,
    partySize: row.party_size,
    guestName: row.guest_name,
    phoneMasked: maskPhone(row.guest_phone),
    table: row.table_id && row.table_code ? { id: row.table_id, code: row.table_code } : null,
    status: row.status as ReservationStatus,
    cancelledBy: row.cancelled_by as CounterReservation["cancelledBy"],
    createdAt: row.created_at,
  };
}

/** Today's bookings in every state, by time, and the booked ones of the next days. */
export async function listCounterReservations(ctx: Pick<CounterContext, "db" | "device" | "now">): Promise<CounterReservations> {
  const { db, device } = ctx;
  const today = localClock(ctx.now, device.timezone).date;
  const last = addDays(today, UPCOMING_DAYS);
  const [settings, rows] = await Promise.all([
    db
      .selectFrom("store_reservation_settings")
      .select("enabled")
      .where("merchant_id", "=", device.merchantId)
      .where("store_id", "=", device.storeId)
      .executeTakeFirst(),
    select(db, device)
      .where("r.local_date", ">=", today as unknown as Date)
      .where("r.local_date", "<=", last as unknown as Date)
      .orderBy("r.starts_at")
      .orderBy("r.created_at")
      .limit(500)
      .execute(),
  ]);
  const views = rows.map((row) => view(row, device.timezone));
  return {
    enabled: settings?.enabled === true,
    date: today,
    today: views.filter((r) => r.date === today),
    upcoming: views.filter((r) => r.date !== today && r.status === "booked"),
  };
}

/**
 * Marks a guest arrived or no-show. A no-show only once the booking has started; marking the same
 * outcome again (two tills, a replay) answers with the booking as it is.
 */
export async function markReservation(ctx: CounterContext, input: { reservationId: string; outcome: "arrived" | "no_show" }): Promise<CounterReservation> {
  requirePermission(ctx.actor, "table.manage");
  const current = await select(ctx.db, ctx.device).where("r.id", "=", input.reservationId).forUpdate(["r"]).executeTakeFirst();
  if (!current) throw notFound("Reservasi");
  if (current.status === input.outcome) return view(current, ctx.device.timezone);
  if (current.status === "cancelled") throw new CounterError("invalid_state", "Reservasi ini sudah dibatalkan.");
  if (current.status !== "booked") throw new CounterError("invalid_state", "Reservasi ini sudah ditandai.");
  if (input.outcome === "no_show" && ctx.at.getTime() < current.starts_at.getTime()) {
    throw new CounterError("unprocessable", "Tamu baru bisa ditandai tidak datang setelah jam reservasinya.");
  }
  await ctx.db
    .updateTable("reservations")
    .set({ status: input.outcome, marked_at: ctx.at, marked_by: ctx.actor.membershipId, marked_device_id: ctx.device.id })
    .where("id", "=", current.id)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .execute();
  return view({ ...current, status: input.outcome }, ctx.device.timezone);
}
