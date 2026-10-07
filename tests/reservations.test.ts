import { randomUUID } from "node:crypto";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import type { CounterContext } from "@/server/counter/context";
import type { CounterDevice } from "@/server/counter/auth";
import { FakeMessageSender } from "@/server/crm/messaging";
import { rateRule } from "@/server/limits";

vi.mock("server-only", () => ({}));

const { parseReservationSettings, saveReservationSettings, saveReservationHours, getReservationConfig, ReservationConfigError } = await import(
  "@/server/reservations/settings"
);
const { bookReservation, cancelReservation, parseBookingInput, reservationByToken, reservationPage, ReservationError } = await import(
  "@/server/reservations/book"
);
const { listCounterReservations, markReservation } = await import("@/server/reservations/counter");
const { StoreAccessError } = await import("@/server/stores/access");

/*
 * Reservations against PostgreSQL with two merchants: settings from Studio, bookings and cancel links
 * from Servana Order, Counter's list and marks, concurrent bookings for the last seats, and the live
 * topic. Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

// Tuesday 6 October 2026, 10:00 in Jakarta.
const NOW = new Date("2026-10-06T10:00:00+07:00");
const at = (local: string) => new Date(`${local}+07:00`);
const DAY = "2026-10-06";
const PHONE = "0812-3456-7890";
const PHONE_DIGITS = "81234567890";
const EVERY_EVENING = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, open: "17:00", close: "21:00" }));

const form = (overrides: Partial<Record<string, string | boolean>> = {}) =>
  parseReservationSettings({
    enabled: true,
    slotMinutes: "30",
    durationMinutes: "90",
    capacityMode: "per_slot",
    guestsPerSlot: "8",
    maxPartySize: "6",
    maxDaysAhead: "14",
    cancelBeforeMinutes: "120",
    ...overrides,
  } as Parameters<typeof parseReservationSettings>[0]);

describe("reservation settings form", () => {
  it("reads a valid form and refuses each bad field by name", () => {
    expect(form()).toMatchObject({ enabled: true, slotMinutes: 30, capacityMode: "per_slot", guestsPerSlot: 8, maxPartySize: 6 });
    expect(form({ capacityMode: "per_table", guestsPerSlot: "" }).guestsPerSlot).toBeNull();
    expect(() => form({ slotMinutes: "20" })).toThrow("Interval slot");
    expect(() => form({ durationMinutes: "10" })).toThrow("Durasi");
    expect(() => form({ guestsPerSlot: "" })).toThrow("Kapasitas per slot");
    expect(() => form({ maxPartySize: "9" })).toThrow("tidak boleh lebih dari kapasitas");
    expect(() => form({ cancelBeforeMinutes: "-5" })).toThrow("Batas pembatalan");
    expect(() => form({ capacityMode: "bebas" })).toThrow(ReservationConfigError);
  });

  it("reads a booking request and refuses bad fields", () => {
    const body = { storeCode: "UTAMA", date: DAY, time: "18:00", partySize: 2, name: "  Rani   Putri ", phone: PHONE, idempotencyKey: randomUUID() };
    expect(parseBookingInput(body)).toMatchObject({ name: "Rani Putri", phone: "+6281234567890" });
    expect(() => parseBookingInput({ ...body, phone: "123" })).toThrow(expect.objectContaining({ field: "phone" }));
    expect(() => parseBookingInput({ ...body, partySize: "2" })).toThrow(expect.objectContaining({ field: "partySize" }));
    expect(() => parseBookingInput({ ...body, time: "25:00" })).toThrow(expect.objectContaining({ field: "time" }));
    expect(() => parseBookingInput({ ...body, name: "" })).toThrow(expect.objectContaining({ field: "name" }));
    expect(() => parseBookingInput({ ...body, idempotencyKey: "x" })).toThrow(expect.objectContaining({ field: "idempotencyKey" }));
    expect(() => parseBookingInput(null)).toThrow(ReservationError);
  });

  it("limits bookings and cancels per address and per store", () => {
    expect(rateRule("reservation_ip").limit).toBeLessThanOrEqual(30);
    expect(rateRule("reservation_store").limit).toBeGreaterThan(rateRule("reservation_ip").limit);
    expect(rateRule("reservation_cancel_ip").limit).toBeGreaterThan(0);
  });
});

describe.skipIf(!testDatabaseUrl)("reservations against PostgreSQL", () => {
  let db: Kysely<DB>;
  let pool: Pool;
  const a = { merchantId: "", membershipId: null as string | null };
  const b = { merchantId: "", membershipId: null as string | null };
  let storeA = ""; // per slot, 8 seats
  let tableStoreA = ""; // per table: tables of 2 and 4
  let storeB = ""; // merchant B, same store code
  let membershipA = "";
  let deviceA: CounterDevice;
  let deviceB: CounterDevice;
  const tokens: Record<string, string> = {};

  const book = (slug: string, overrides: Partial<{ storeCode: string; date: string; time: string; partySize: number; name: string; phone: string; idempotencyKey: string }> = {}, now = NOW) =>
    bookReservation(
      db,
      slug,
      parseBookingInput({ storeCode: "UTAMA", date: DAY, time: "18:00", partySize: 2, name: "Rani", phone: PHONE, idempotencyKey: randomUUID(), ...overrides }),
      now,
    );

  const counterCtx = (device: CounterDevice, now: Date, permissions = ["table.manage"]): CounterContext => ({
    db,
    device,
    actor: { sessionId: null, membershipId: membershipA, userId: "u", fullName: "Budi", email: "budi@example.com", roleName: "Kasir", permissions: new Set(permissions) },
    now,
    at: now,
    offline: false,
    orderBaseUrl: null,
  });

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    pool = new Pool({ connectionString: testDatabaseUrl, max: 20 });
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });

    const [ma, mb] = await db
      .insertInto("merchants")
      .values([
        { name: "Nostro Cafe", slug: "nostro" },
        { name: "Kopi Senja", slug: "kopi-senja" },
      ])
      .returning("id")
      .execute();
    a.merchantId = ma.id;
    b.merchantId = mb.id;
    const stores = await db
      .insertInto("stores")
      .values([
        { merchant_id: ma.id, code: "UTAMA", name: "Nostro Tebet" },
        { merchant_id: ma.id, code: "BINTARO", name: "Nostro Bintaro" },
        { merchant_id: mb.id, code: "UTAMA", name: "Kopi Senja Utama" },
      ])
      .returning("id")
      .execute();
    [storeA, tableStoreA, storeB] = stores.map((s) => s.id);
    await db
      .insertInto("dining_tables")
      .values([
        { store_id: tableStoreA, code: "1", capacity: 2, qr_token: "qr-1" },
        { store_id: tableStoreA, code: "2", capacity: 4, qr_token: "qr-2" },
        { store_id: tableStoreA, code: "3", capacity: null, qr_token: "qr-3" },
        { store_id: tableStoreA, code: "4", capacity: 8, qr_token: "qr-4", is_active: false },
      ])
      .execute();
    const user = await db.insertInto("users").values({ email: "budi@example.com", full_name: "Budi" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: ma.id, name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: ma.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    membershipA = membership.id;
    const device = await db
      .insertInto("ordering_devices")
      .values({ store_id: storeA, type: "console", code: "POS-01", name: "Kasir depan", status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const base = { code: "POS-01", name: "Kasir depan", timezone: "Asia/Jakarta" };
    deviceA = { ...base, id: device.id, storeId: storeA, storeCode: "UTAMA", storeName: "Nostro Tebet", merchantId: ma.id, merchantSlug: "nostro", merchantName: "Nostro Cafe" };
    deviceB = { ...base, id: device.id, storeId: storeB, storeCode: "UTAMA", storeName: "Kopi Senja Utama", merchantId: mb.id, merchantSlug: "kopi-senja", merchantName: "Kopi Senja" };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("keeps a store switched off until Studio turns it on, and only for its own merchant", async () => {
    await expect(book("nostro")).rejects.toMatchObject({ code: "disabled" });
    expect(await reservationPage(db, "nostro", "UTAMA", {}, NOW)).toMatchObject({ enabled: false, times: [] });

    await expect(saveReservationSettings(db, b, storeA, form())).rejects.toThrow(StoreAccessError);
    await expect(saveReservationHours(db, b, storeA, EVERY_EVENING)).rejects.toThrow(StoreAccessError);
    await expect(saveReservationHours(db, a, storeA, [{ day: 1, open: "17:00", close: "17:00" }])).rejects.toThrow(ReservationConfigError);

    await saveReservationHours(db, a, storeA, EVERY_EVENING);
    // Hours first creates the settings, still switched off.
    expect((await getReservationConfig(db, a.merchantId, storeA)).settings.enabled).toBe(false);
    await saveReservationSettings(db, a, storeA, form());
    await saveReservationSettings(db, a, tableStoreA, form({ capacityMode: "per_table", guestsPerSlot: "", maxPartySize: "8" }));
    await saveReservationHours(db, a, tableStoreA, EVERY_EVENING);
    await saveReservationSettings(db, b, storeB, form({ guestsPerSlot: "20" }));
    await saveReservationHours(db, b, storeB, EVERY_EVENING);

    const config = await getReservationConfig(db, a.merchantId, storeA);
    expect(config.settings).toMatchObject({ enabled: true, guestsPerSlot: 8, maxPartySize: 6 });
    expect(config.hours).toHaveLength(7);
    expect((await getReservationConfig(db, a.merchantId, tableStoreA)).seatedTables).toBe(2);
    // Merchant B reading A's store gets nothing of A's.
    expect((await getReservationConfig(db, b.merchantId, storeA)).hours).toEqual([]);
    const audit = await db.selectFrom("settings_audit_log").select("table_name").where("merchant_id", "=", a.merchantId).execute();
    expect(audit.map((r) => r.table_name)).toContain("store_reservation_settings");
  });

  it("shows the dates and times the booking will accept", async () => {
    const page = await reservationPage(db, "nostro", "UTAMA", {}, NOW);
    expect(page).toMatchObject({ enabled: true, date: DAY, party: 2, refused: null, maxPartySize: 6, cancelBeforeMinutes: 120 });
    expect(page?.dates).toHaveLength(15);
    expect(page?.times.map((t) => t.time)).toEqual(["17:00", "17:30", "18:00", "18:30", "19:00", "19:30", "20:00", "20:30"]);
    expect(page?.times.every((t) => t.available)).toBe(true);
    expect((await reservationPage(db, "nostro", "UTAMA", { date: "2026-10-30" }, NOW))?.refused).toBe("date");
    expect((await reservationPage(db, "nostro", "UTAMA", { party: "7" }, NOW))).toMatchObject({ refused: "party", times: [] });
    expect(await reservationPage(db, "nostro", "TIDAKADA", {}, NOW)).toBeNull();
    // After 20:30 today nothing is left today; tomorrow is the first date offered.
    expect((await reservationPage(db, "nostro", "UTAMA", {}, at("2026-10-06T20:45:00")))?.date).toBe("2026-10-07");
  });

  it("books, stores only the token's hash, and never returns the full phone", async () => {
    const sender = new FakeMessageSender();
    const result = await bookReservation(
      db,
      "nostro",
      parseBookingInput({ storeCode: "UTAMA", date: DAY, time: "18:00", partySize: 4, name: "Rani", phone: PHONE, idempotencyKey: randomUUID() }),
      NOW,
      { sender, link: (token) => `https://order.example/order/nostro/reservation/${token}` },
    );
    tokens.rani = result.token;
    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result).toMatchObject({ created: true });
    expect(result.reservation).toMatchObject({
      storeName: "Nostro Tebet",
      date: DAY,
      time: "18:00",
      endTime: "19:30",
      partySize: 4,
      guestName: "Rani",
      phoneMasked: "+62 812-****-7890",
      status: "booked",
      canCancel: true,
      cancelUntil: at("2026-10-06T16:00:00").toISOString(),
    });
    expect(JSON.stringify(result)).not.toContain(PHONE_DIGITS);
    const row = await db.selectFrom("reservations").selectAll().where("merchant_id", "=", a.merchantId).executeTakeFirstOrThrow();
    expect(row.cancel_token_hash).not.toContain(result.token);
    expect(row.cancel_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.guest_phone).toBe("+6281234567890");

    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({ channel: "whatsapp", to: "+6281234567890" });
    expect(sender.sent[0].body).toContain("Nostro Tebet");
    expect(sender.sent[0].body).toContain("4 orang");
    expect(sender.sent[0].body).toContain(`/order/nostro/reservation/${result.token}`);

    const page = await reservationPage(db, "nostro", "UTAMA", { party: "6" }, NOW);
    // 8 seats: with 4 seated 18:00–19:30, a party of 6 cannot start from 16:30 to 19:00.
    expect(page?.times.filter((t) => !t.available).map((t) => t.time)).toEqual(["17:00", "17:30", "18:00", "18:30", "19:00"]);
    await expect(book("nostro", { time: "17:30", partySize: 6 })).rejects.toMatchObject({ code: "unavailable", field: "time" });
    await expect(book("nostro", { time: "17:15" })).rejects.toMatchObject({ code: "unavailable" });
    await expect(book("nostro", { time: "09:00", date: "2026-10-06" })).rejects.toMatchObject({ code: "unavailable" });
    await expect(book("nostro", { partySize: 7 })).rejects.toMatchObject({ code: "invalid_input", field: "partySize" });
    await expect(book("nostro", { storeCode: "BELUM" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("gives a repeated submit the same booking with a new link", async () => {
    const key = randomUUID();
    const first = await book("nostro", { idempotencyKey: key, time: "20:30", partySize: 1, name: "Dimas" });
    const again = await book("nostro", { idempotencyKey: key, time: "20:30", partySize: 1, name: "Dimas" });
    expect(again.created).toBe(false);
    expect(again.token).not.toBe(first.token);
    expect(again.reservation).toMatchObject({ time: "20:30", guestName: "Dimas" });
    expect(await reservationByToken(db, "nostro", first.token, NOW)).toBeNull();
    expect(await reservationByToken(db, "nostro", again.token, NOW)).toMatchObject({ guestName: "Dimas" });
    const count = await db.selectFrom("reservations").select((eb) => eb.fn.countAll<string>().as("n")).where("idempotency_key", "=", key).executeTakeFirstOrThrow();
    expect(Number(count.n)).toBe(1);
  });

  it("never seats more than the slot holds when guests book at the same time", async () => {
    // 19:30–21:00 holds 8; the 18:00 booking has left by then. Ten parties of two race for it.
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => book("nostro", { time: "20:00", name: `Tamu ${i}`, phone: `08123400${String(i).padStart(4, "0")}` })));
    const booked = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    // Dimas (1 person, 20:30) is already seated during 20:00–21:30.
    expect(booked).toHaveLength(3);
    expect(refused.every((r) => r.reason instanceof ReservationError && r.reason.code === "unavailable")).toBe(true);
    const seated = await db
      .selectFrom("reservations")
      .select((eb) => eb.fn.sum<string>("party_size").as("guests"))
      .where("store_id", "=", storeA)
      .where("starts_at", "<", at("2026-10-06T21:30:00"))
      .where("ends_at", ">", at("2026-10-06T20:30:00"))
      .where("status", "=", "booked")
      .executeTakeFirstOrThrow();
    expect(Number(seated.guests)).toBe(7);
  });

  it("gives each per-table booking its own table, also under concurrency", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) => book("nostro", { storeCode: "BINTARO", time: "19:00", partySize: 2, name: `Meja ${i}`, phone: `08123500${String(i).padStart(4, "0")}` })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const rows = await db.selectFrom("reservations as r").innerJoin("dining_tables as t", "t.id", "r.table_id").select("t.code").where("r.store_id", "=", tableStoreA).execute();
    expect(rows.map((r) => r.code).sort()).toEqual(["1", "2"]);
    // Too big for any active table with a seat count.
    await expect(book("nostro", { storeCode: "BINTARO", time: "17:00", partySize: 5 })).rejects.toMatchObject({ code: "unavailable" });
    const page = await reservationPage(db, "nostro", "BINTARO", { party: "2" }, NOW);
    expect(page?.times.find((t) => t.time === "19:00")?.available).toBe(false);
    expect(page?.times.find((t) => t.time === "17:00")?.available).toBe(true);
  });

  it("keeps each merchant's bookings and links to itself", async () => {
    const other = await book("kopi-senja", { time: "18:00", partySize: 4, name: "Sari" });
    expect(other.reservation.storeName).toBe("Kopi Senja Utama");
    expect(await reservationByToken(db, "kopi-senja", tokens.rani, NOW)).toBeNull();
    expect(await reservationByToken(db, "nostro", other.token, NOW)).toBeNull();
    await expect(cancelReservation(db, "kopi-senja", tokens.rani, NOW)).rejects.toMatchObject({ code: "not_found" });
    await expect(cancelReservation(db, "nostro", "x".repeat(43), NOW)).rejects.toMatchObject({ code: "not_found" });

    const listA = await listCounterReservations({ db, device: deviceA, now: NOW });
    const listB = await listCounterReservations({ db, device: deviceB, now: NOW });
    expect(listA.today.every((r) => r.guestName !== "Sari")).toBe(true);
    expect(listB.today.map((r) => r.guestName)).toEqual(["Sari"]);
    await expect(markReservation(counterCtx(deviceB, at("2026-10-06T18:10:00")), { reservationId: listA.today[0].id, outcome: "arrived" })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("lets the guest cancel until the deadline promised at booking", async () => {
    const lia = await book("nostro", { time: "17:00", partySize: 1, name: "Lia" });
    tokens.lia = lia.token;
    // Booked with 120 minutes: the deadline is 15:00. Studio dropping the rule to 0 later does not move it.
    await saveReservationSettings(db, a, storeA, form({ cancelBeforeMinutes: "0" }));
    await expect(cancelReservation(db, "nostro", lia.token, at("2026-10-06T15:30:00"))).rejects.toMatchObject({ code: "too_late" });
    expect((await reservationByToken(db, "nostro", lia.token, at("2026-10-06T15:30:00")))?.canCancel).toBe(false);
    await saveReservationSettings(db, a, storeA, form());

    const cancelled = await cancelReservation(db, "nostro", tokens.rani, at("2026-10-06T15:59:00"));
    expect(cancelled).toMatchObject({ status: "cancelled", canCancel: false });
    expect(await cancelReservation(db, "nostro", tokens.rani, at("2026-10-06T16:30:00"))).toMatchObject({ status: "cancelled" });
    const row = await db
      .selectFrom("reservations")
      .select(["cancelled_by"])
      .where("merchant_id", "=", a.merchantId)
      .where("guest_name", "=", "Rani")
      .executeTakeFirstOrThrow();
    expect(row.cancelled_by).toBe("guest");
    // Rani's seats are free again: a party of 6 fits at 18:00 beside Lia.
    const page = await reservationPage(db, "nostro", "UTAMA", { party: "6" }, NOW);
    expect(page?.times.find((t) => t.time === "18:00")?.available).toBe(true);
  });

  it("lists today and the coming days on Counter, and marks arrivals and no-shows", async () => {
    await book("nostro", { date: "2026-10-08", time: "19:00", name: "Besok Lusa" });
    const list = await listCounterReservations({ db, device: deviceA, now: NOW });
    expect(list).toMatchObject({ enabled: true, date: DAY });
    expect(list.today.map((r) => [r.time, r.status])).toEqual([
      ["17:00", "booked"],
      ["18:00", "cancelled"],
      ["20:00", "booked"],
      ["20:00", "booked"],
      ["20:00", "booked"],
      ["20:30", "booked"],
    ]);
    expect(list.today[1]).toMatchObject({ guestName: "Rani", partySize: 4, endTime: "19:30", cancelledBy: "guest", table: null });
    expect(list.upcoming.map((r) => [r.date, r.guestName])).toEqual([["2026-10-08", "Besok Lusa"]]);
    expect(JSON.stringify(list)).not.toContain(PHONE_DIGITS);
    expect(list.today[0].phoneMasked).toBe("+62 812-****-7890");

    const lia = list.today[0];
    await expect(markReservation(counterCtx(deviceA, at("2026-10-06T16:00:00"), []), { reservationId: lia.id, outcome: "arrived" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(markReservation(counterCtx(deviceA, at("2026-10-06T16:30:00")), { reservationId: lia.id, outcome: "no_show" })).rejects.toMatchObject({
      code: "unprocessable",
    });
    const noShow = await markReservation(counterCtx(deviceA, at("2026-10-06T17:20:00")), { reservationId: lia.id, outcome: "no_show" });
    expect(noShow).toMatchObject({ status: "no_show", guestName: "Lia" });
    // Two tills, or a replay: the same mark again answers with the booking as it is.
    expect((await markReservation(counterCtx(deviceA, at("2026-10-06T17:21:00")), { reservationId: lia.id, outcome: "no_show" })).status).toBe("no_show");
    await expect(markReservation(counterCtx(deviceA, at("2026-10-06T17:22:00")), { reservationId: lia.id, outcome: "arrived" })).rejects.toMatchObject({
      code: "invalid_state",
    });
    // A booking staff marked is no longer the guest's to cancel.
    await expect(cancelReservation(db, "nostro", tokens.lia, at("2026-10-06T14:00:00"))).rejects.toMatchObject({ code: "not_cancellable" });
    await expect(markReservation(counterCtx(deviceA, NOW), { reservationId: list.today[1].id, outcome: "arrived" })).rejects.toMatchObject({
      code: "invalid_state",
    });

    const guest = list.today[2];
    expect((await markReservation(counterCtx(deviceA, at("2026-10-06T19:55:00")), { reservationId: guest.id, outcome: "arrived" })).status).toBe("arrived");
    const marked = await db
      .selectFrom("reservations")
      .select(["status", "marked_by", "marked_device_id", "marked_at"])
      .where("id", "=", guest.id)
      .executeTakeFirstOrThrow();
    expect(marked).toEqual({ status: "arrived", marked_by: membershipA, marked_device_id: deviceA.id, marked_at: at("2026-10-06T19:55:00") });
  });

  it("tells Counter devices of the store at once", async () => {
    const listener = new Client({ connectionString: testDatabaseUrl });
    await listener.connect();
    const heard: string[] = [];
    listener.on("notification", (message) => heard.push(message.payload ?? ""));
    await listener.query("LISTEN counter_events");
    await book("nostro", { time: "17:30", partySize: 1, name: "Live" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await listener.end();
    expect(heard.map((p) => JSON.parse(p))).toContainEqual({ storeId: storeA, topic: "reservations" });
  });
});
