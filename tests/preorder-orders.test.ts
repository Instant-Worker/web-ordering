import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { GuestOrderError, getGuestOrder, parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { queueKitchenTicketsForOrder, releaseScheduledKitchenTickets } = await import("@/server/counter/printing");
const { enqueueOrderPush } = await import("@/server/pos/jobs");
const { runPosTick } = await import("@/server/pos/runner");
const { cancelOrder, createOrder, getOrder, listOrders } = await import("@/server/counter/orders");
const { listTables } = await import("@/server/counter/tables");
const { printKitchenTickets } = await import("@/server/counter/printing");
const { registerCounterDevice } = await import("@/server/counter/auth");
const { takeawayPickupSlots } = await import("@/server/order/schedule");
const { takePayment } = await import("@/server/counter/payments");
type CounterContext = import("@/server/counter/context").CounterContext;

/*
 * Scheduled takeaway orders (ADR-043) against PostgreSQL, on Nostro's Tebet store from the dev seed:
 * the slot is checked again on the server, and the kitchen ticket and POS push wait until shortly
 * before pickup.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const DINE_IN = { kind: "table", qrToken: "dev-table-1" } as const;
// Tuesday 6 October 2026, 10:05 in Jakarta. Open 07:00 to 22:00; pickup 30-minute slots, at least 30
// minutes ahead, up to two days ahead; the kitchen gets the order 30 minutes before pickup.
const NOW = new Date("2026-10-06T10:05:00+07:00");
const TOMORROW_9 = "2026-10-07T02:00:00.000Z";
const RELEASE = new Date("2026-10-07T01:30:00.000Z");
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";

describe.skipIf(!testDatabaseUrl)("scheduled takeaway orders against PostgreSQL", () => {
  let db: Kysely<DB>;
  let kopi = "";
  let beans = "";

  const items = () => [{ dishId: kopi, qty: 1, options: [] }];
  const quote = (now = NOW, channel: "takeaway" | "dine_in" = "takeaway") =>
    quoteGuestOrder(db, "nostro-cafe", channel === "takeaway" ? TAKEAWAY : DINE_IN, { channel, items: items().map((i) => ({ ...i, note: null })) }, now);
  async function place(scheduledFor: string | null, options: { now?: Date; channel?: "takeaway" | "dine_in"; key?: string } = {}) {
    const channel = options.channel ?? "takeaway";
    const priced = await quote(options.now ?? NOW, channel);
    const input = parseGuestOrderInput({
      idempotencyKey: options.key ?? randomUUID(),
      channel,
      items: items(),
      customerName: "Dewi",
      expectedGrandTotal: priced.grandTotal,
      scheduledFor,
    });
    return placeGuestOrder(db, "nostro-cafe", channel === "takeaway" ? TAKEAWAY : DINE_IN, input, options.now ?? NOW);
  }
  const errorOf = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error("expected a GuestOrderError");
      },
      (error: unknown) => {
        if (error instanceof GuestOrderError) return error;
        throw error;
      },
    );
  const orderRow = (id: string) => db.selectFrom("orders").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const printJobs = (orderId: string) => db.selectFrom("print_jobs").select(["id", "type"]).where("order_id", "=", orderId).execute();
  const jobOf = (orderId: string) => db.selectFrom("integration_jobs").selectAll().where("entity_id", "=", orderId).executeTakeFirstOrThrow();
  const ingredientsOf = (orderId: string) =>
    db.selectFrom("ingredient_movements").select(["type", "qty_milli", "value"]).where("order_id", "=", orderId).where("ingredient_id", "=", beans).execute();
  const orderCount = async () => Number((await db.selectFrom("orders").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    // The till takes cash, so orders paid at the counter can be placed (review 5566249844 of #201).
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    // These suites are about the order, not the contact form: their takeaway guests leave the phone empty (#164 covers the requirement).
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    kopi = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Susu Gula Aren", base_price: 20_000, plu: "KSGA" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: kopi, sort_order: 0 }).execute();
    // A recipe, so the release is seen taking ingredients (ADR-051).
    beans = (await db.insertInto("ingredients").values({ merchant_id: MERCHANT, name: "Biji kopi", unit: "g", pack_cost: 250_000, pack_qty_milli: 1_000_000 }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: kopi, ingredient_id: beans, qty_milli: 18_000 }).execute();
    await db.insertInto("charge_rules").values({ merchant_id: MERCHANT, type: "tax", code: "pb1", name: "PB1 10%", sequence: 1, base: "subtotal", rate: "10.000" }).execute();
    await db
      .insertInto("store_hours")
      .values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" })))
      .execute();
    await db.insertInto("printers").values({ store_id: STORE, name: "Dapur", role: "kitchen", connection: "lan", address: "192.168.1.21:9100", paper_width_mm: 80 }).execute();
    // Nostro's POS on the fixture, with the codes it needs, so a due push really goes through.
    const integration = await db.insertInto("integrations").values({ merchant_id: MERCHANT, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: integration.id, entity_type: "dish", entity_id: kopi, external_code: "ESB-KSGA" },
        { integration_id: integration.id, entity_type: "store", entity_id: STORE, external_code: "ESB-TBT" },
      ])
      .execute();
  });

  beforeEach(async () => {
    await db
      .updateTable("store_channels")
      .set({ is_enabled: true, payment_timing: "pay_at_counter", allow_scheduled: true, max_days_ahead: 2, preorder_slot_min: 30, preorder_lead_min: 30, preorder_kitchen_min: 30 })
      .where("store_id", "=", STORE)
      .where("channel", "=", "takeaway")
      .execute();
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter" }).where("store_id", "=", STORE).where("channel", "=", "dine_in").execute();
    await db.deleteFrom("store_closures").execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("offers takeaway pickup slots with the quote, and none on dine in", async () => {
    const takeaway = await quote();
    expect(takeaway.preorder?.timeZone).toBe("Asia/Jakarta");
    expect(takeaway.preorder?.slots[0]).toEqual({ at: "2026-10-06T04:00:00.000Z", date: "2026-10-06", time: "11:00" });
    expect(takeaway.preorder?.slots.some((slot) => slot.at === TOMORROW_9)).toBe(true);
    expect(takeaway.preorder?.slots.at(-1)?.date).toBe("2026-10-08");
    expect((await quote(NOW, "dine_in")).preorder).toBeNull();
    await db.updateTable("store_channels").set({ allow_scheduled: false }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();
    expect((await quote()).preorder).toBeNull();
  });

  it("saves the pickup time on the order, keeps the business date it was placed on, and shows it to the guest", async () => {
    const { order } = await place(TOMORROW_9);
    const row = await orderRow(order.id);
    expect(row.scheduled_at?.toISOString()).toBe(TOMORROW_9);
    expect(row.kitchen_release_at?.toISOString()).toBe(RELEASE.toISOString());
    expect(row.business_date).toEqual(new Date(2026, 9, 6));
    expect(row).toMatchObject({ status: "placed", payment_status: "pay_at_counter", kitchen_released_at: null });
    expect(await getGuestOrder(db, MERCHANT, order.id)).toMatchObject({ pickup: { at: new Date(TOMORROW_9), timeZone: "Asia/Jakarta" } });
    // An order for now has no pickup time.
    expect((await place(null)).order.pickup).toBeNull();
  });

  it("refuses a slot the server did not offer, and saves nothing", async () => {
    const before = await orderCount();
    const refused = async (scheduledFor: string, options: Parameters<typeof place>[1] = {}) => (await errorOf(place(scheduledFor, options))).code;
    // Off the slot grid, as a tampered request would send it.
    expect(await refused("2026-10-07T02:10:00.000Z")).toBe("slot_unavailable");
    expect((await errorOf(place("2026-10-07T02:10:00.000Z"))).details).toMatchObject({ reason: "slot_gone" });
    // In the past, and inside the 30-minute lead time.
    expect(await refused("2026-10-06T02:00:00.000Z")).toBe("slot_unavailable");
    expect(await refused("2026-10-06T03:30:00.000Z")).toBe("slot_unavailable");
    // Three days ahead when two are allowed.
    expect(await refused("2026-10-09T02:00:00.000Z")).toBe("slot_unavailable");
    // Outside opening hours (23:00 WIB).
    expect(await refused("2026-10-07T16:00:00.000Z")).toBe("slot_unavailable");
    // A closed day.
    await db.insertInto("store_closures").values({ store_id: STORE, closed_on: "2026-10-07" as unknown as Date, reason: "Renovasi" }).execute();
    expect(await refused(TOMORROW_9)).toBe("slot_unavailable");
    await db.deleteFrom("store_closures").execute();
    // Dine in never schedules; nor does takeaway once pre-order is off. Both are refused, not printed now.
    expect((await errorOf(place(TOMORROW_9, { channel: "dine_in" }))).details).toMatchObject({ reason: "not_offered" });
    await db.updateTable("store_channels").set({ allow_scheduled: false }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();
    const off = await errorOf(place(TOMORROW_9));
    expect(off).toMatchObject({ code: "slot_unavailable", details: { reason: "not_offered", scheduledFor: TOMORROW_9 } });
    expect((await errorOf(place("2026-10-07T02:10:00.000Z"))).details).toMatchObject({ reason: "not_offered" });
    expect(await orderCount()).toBe(before);
    // Not a time at all is bad input, before anything is looked up.
    expect(() => parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items: items(), expectedGrandTotal: 1, scheduledFor: "besok pagi" })).toThrow(
      expect.objectContaining({ code: "invalid_input", details: { field: "scheduledFor" } }),
    );
  });

  it("refuses scheduling at a paused store, like any order", async () => {
    await db.insertInto("store_settings").values({ store_id: STORE, is_paused: true }).onConflict((oc) => oc.column("store_id").doUpdateSet({ is_paused: true })).execute();
    try {
      expect((await errorOf(place(TOMORROW_9))).code).toBe("paused");
    } finally {
      await db.updateTable("store_settings").set({ is_paused: false }).where("store_id", "=", STORE).execute();
    }
  });

  /** The guest pays at the till, in full, at `at` (#442: a guest order paid at the counter reaches the kitchen once paid). */
  async function payAtTill(orderId: string, at: Date = NOW) {
    const ctx = await till();
    const total = Number((await orderRow(orderId)).grand_total);
    await takePayment(
      { ...ctx, now: at, at, actor: { ...ctx.actor, permissions: new Set(["order.create", "payment.take"]) } },
      { id: randomUUID(), orderId, method: "cash_at_counter", amount: total, tendered: total },
    );
  }

  it("holds the kitchen ticket and the POS push until 30 minutes before pickup, then sends each once", async () => {
    const { order } = await place(TOMORROW_9);
    await payAtTill(order.id);
    // Paid well before pickup: no tickets yet, and the POS job waits for the release time.
    expect(await printJobs(order.id)).toEqual([]);
    expect(await orderRow(order.id)).toMatchObject({ payment_status: "paid", kitchen_awaits_payment: false, kitchen_released_at: null });
    const job = await jobOf(order.id);
    expect(job.next_run_at.toISOString()).toBe(RELEASE.toISOString());

    const early = await runPosTick(db, { now: new Date(RELEASE.getTime() - 60_000) });
    expect(early.kitchen.released).toBe(0);
    expect(await jobOf(order.id)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await printJobs(order.id)).toEqual([]);
    expect(await orderRow(order.id)).toMatchObject({ status: "placed" });
    // Its ingredients wait for the release too, so they are valued the day it is cooked (ADR-051).
    expect(await ingredientsOf(order.id)).toEqual([]);

    const due = await runPosTick(db, { now: RELEASE });
    expect(due.kitchen.released).toBeGreaterThanOrEqual(1);
    expect(await jobOf(order.id)).toMatchObject({ status: "succeeded" });
    expect((await printJobs(order.id)).map((j) => j.type)).toEqual(["kitchen_ticket"]);
    expect(await orderRow(order.id)).toMatchObject({ status: "sent_to_pos" });
    expect((await orderRow(order.id)).kitchen_released_at?.toISOString()).toBe(RELEASE.toISOString());
    expect(await ingredientsOf(order.id)).toEqual([{ type: "sale", qty_milli: "-18000", value: "-4500" }]);

    // Later ticks, and parallel releases, print nothing more.
    const later = new Date(RELEASE.getTime() + 60_000);
    await Promise.all([releaseScheduledKitchenTickets(db, later), releaseScheduledKitchenTickets(db, later), runPosTick(db, { now: later })]);
    expect(await printJobs(order.id)).toHaveLength(1);
    // Queueing it again (a settle at the counter, say) is a no-op too.
    await queueKitchenTicketsForOrder(db, STORE, order.id, later);
    expect(await printJobs(order.id)).toHaveLength(1);
    expect(await ingredientsOf(order.id)).toHaveLength(1);
  });

  it("releases two orders at once in one pass, each once", async () => {
    const first = (await place("2026-10-08T05:00:00.000Z")).order;
    const second = (await place("2026-10-08T05:00:00.000Z")).order;
    await payAtTill(first.id);
    await payAtTill(second.id);
    const at = new Date("2026-10-08T04:30:00.000Z");
    const [a, b] = await Promise.all([releaseScheduledKitchenTickets(db, at), releaseScheduledKitchenTickets(db, at)]);
    const mine = [...a.released, ...b.released].filter((id) => id === first.id || id === second.id);
    expect(mine.sort()).toEqual([first.id, second.id].sort());
    expect(await printJobs(first.id)).toHaveLength(1);
    expect(await printJobs(second.id)).toHaveLength(1);
  });

  it("never releases a cancelled order, one still waiting for its online payment, or one not yet paid at the counter", async () => {
    const cancelled = (await place("2026-10-08T06:00:00.000Z")).order;
    await db.updateTable("orders").set({ status: "cancelled", cancelled_at: NOW, kitchen_awaits_payment: false }).where("id", "=", cancelled.id).execute();
    // As a paid-first order is saved: waiting for payment, nothing queued.
    const unpaid = (await place("2026-10-08T06:00:00.000Z")).order;
    await db.deleteFrom("integration_jobs").where("entity_id", "=", unpaid.id).execute();
    await db.updateTable("orders").set({ status: "pending_payment", payment_status: "pending", kitchen_awaits_payment: false }).where("id", "=", unpaid.id).execute();
    // Paid at the counter and not paid yet (#442): `pay_at_counter` alone no longer lets it through.
    const atCounter = (await place("2026-10-08T06:00:00.000Z")).order;
    expect(await orderRow(atCounter.id)).toMatchObject({ payment_status: "pay_at_counter", kitchen_awaits_payment: true });

    const at = new Date("2026-10-08T05:30:00.000Z");
    const pass = await releaseScheduledKitchenTickets(db, at);
    expect(pass.released).not.toContain(cancelled.id);
    expect(pass.released).not.toContain(unpaid.id);
    expect(pass.released).not.toContain(atCounter.id);
    expect(await printJobs(cancelled.id)).toEqual([]);
    expect(await printJobs(unpaid.id)).toEqual([]);
    expect(await printJobs(atCounter.id)).toEqual([]);
    expect(await ingredientsOf(atCounter.id)).toEqual([]);
    expect((await orderRow(atCounter.id)).kitchen_released_at).toBeNull();
    await expect(enqueueOrderPush(db, unpaid.id)).rejects.toThrow(/after payment/);
    expect(await enqueueOrderPush(db, atCounter.id)).toBeNull();

    // Paid at the till after its release time: it goes at the payment, once, and later passes add nothing.
    const later = new Date(at.getTime() + 10 * 60_000);
    await payAtTill(atCounter.id, later);
    expect(await orderRow(atCounter.id)).toMatchObject({ payment_status: "paid", kitchen_awaits_payment: false });
    expect((await orderRow(atCounter.id)).kitchen_released_at?.toISOString()).toBe(later.toISOString());
    expect(await printJobs(atCounter.id)).toHaveLength(1);
    expect(await ingredientsOf(atCounter.id)).toHaveLength(1);
    expect((await releaseScheduledKitchenTickets(db, later)).released).not.toContain(atCounter.id);
    expect(await printJobs(atCounter.id)).toHaveLength(1);

    // Paid before pickup: its push is due at the release time, and the next pass sends the ticket.
    await db.updateTable("orders").set({ status: "placed", payment_status: "paid", paid_at: at }).where("id", "=", unpaid.id).execute();
    const jobId = await enqueueOrderPush(db, unpaid.id);
    expect((await db.selectFrom("integration_jobs").select("next_run_at").where("id", "=", jobId!).executeTakeFirstOrThrow()).next_run_at.toISOString()).toBe(
      "2026-10-08T05:30:00.000Z",
    );
    expect((await releaseScheduledKitchenTickets(db, at)).released).toEqual([unpaid.id]);
    expect(await printJobs(unpaid.id)).toHaveLength(1);
  });

  /** A paired till with an open shift, as the Counter app has when it takes an order. */
  async function till(): Promise<CounterContext> {
    const tag = randomUUID().slice(0, 8);
    const user = await db.insertInto("users").values({ email: `kasir-${tag}@nostro.test`, full_name: "Rina Kasir", password_hash: "x" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const { deviceId } = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: `PRE-${tag}`, name: "Kasir depan" }, NOW);
    await db
      .insertInto("cashier_shifts")
      .values({ id: randomUUID(), store_id: STORE, device_id: deviceId, opened_by: membership.id, opening_cash: 0, business_date: "2026-10-06", opened_at: NOW })
      .execute();
    return {
      db,
      device: { id: deviceId, code: `PRE-${tag}`, name: "Kasir depan", storeId: STORE, storeCode: "TBT", storeName: "Tebet", timezone: "Asia/Jakarta", merchantId: MERCHANT } as CounterContext["device"],
      actor: { sessionId: null, membershipId: membership.id, userId: user.id, fullName: "Rina Kasir", email: `kasir-${tag}@nostro.test`, roleName: "Owner", permissions: new Set(["order.create"]) },
      now: NOW,
      at: NOW,
      offline: false,
      orderBaseUrl: null,
    };
  }
  const tillOrder = (ctx: CounterContext, scheduledFor?: string, channel: "takeaway" | "dine_in" = "takeaway") =>
    createOrder(ctx, {
      id: randomUUID(),
      channel,
      customerName: "Dewi",
      items: [{ id: randomUUID(), dishId: kopi, qty: 1, options: [] }],
      scheduledFor: scheduledFor === undefined ? undefined : new Date(scheduledFor),
    });
  const counterErrorOf = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error("expected a CounterError");
      },
      (error: { code?: string; details?: Record<string, unknown> }) => error,
    );

  it("takes a scheduled takeaway order at the till against the same slots, and holds its ticket and POS push", async () => {
    const ctx = await till();
    // The till reads the same slots the guest's quote offers.
    const offered = await takeawayPickupSlots(db, STORE, NOW);
    expect(offered).toMatchObject({ enabled: true, timeZone: "Asia/Jakarta" });
    expect(offered.slots).toEqual((await quote()).preorder?.slots);

    const order = await tillOrder(ctx, TOMORROW_9);
    const row = await orderRow(order.id);
    expect(row.scheduled_at?.toISOString()).toBe(TOMORROW_9);
    expect(row.kitchen_release_at?.toISOString()).toBe(RELEASE.toISOString());
    expect(row.business_date).toEqual(new Date(2026, 9, 6));
    // order.create asks for the tickets straight after; none print, and the POS job waits.
    expect((await printKitchenTickets(ctx, { orderId: order.id })).jobs).toEqual([]);
    expect(await printJobs(order.id)).toEqual([]);
    // Not paid yet, so nothing is queued for ESB (owner, 20 Okt); once paid, its job waits for the release time.
    expect(await db.selectFrom("integration_jobs").select("id").where("entity_id", "=", order.id).execute()).toEqual([]);
    await payAtTill(order.id);
    expect((await jobOf(order.id)).next_run_at.toISOString()).toBe(RELEASE.toISOString());
    expect((await getOrder(db, STORE, order.id)).kitchenHeldUntil?.toISOString()).toBe(RELEASE.toISOString());
    // And the scheduled list shows it.
    expect((await listOrders(ctx, { scope: "scheduled" })).map((o) => o.id)).toContain(order.id);
    // At the release time the kitchen gets it once.
    expect((await releaseScheduledKitchenTickets(db, RELEASE)).released).toContain(order.id);
    expect(await printJobs(order.id)).toHaveLength(1);
  });

  it("refuses a till pickup time the store does not offer, and never prints it now", async () => {
    const ctx = await till();
    const before = await orderCount();
    const offGrid = await counterErrorOf(tillOrder(ctx, "2026-10-07T02:10:00.000Z"));
    expect(offGrid).toMatchObject({ code: "unprocessable", details: { reason: "slot_gone" } });
    // The refusal carries the slots still open, so the cashier can pick one.
    expect((offGrid.details?.slots as { at: string }[]).some((slot) => slot.at === TOMORROW_9)).toBe(true);
    expect(await counterErrorOf(tillOrder(ctx, TOMORROW_9, "dine_in"))).toMatchObject({ code: "unprocessable", details: { reason: "not_offered" } });
    await db.updateTable("store_channels").set({ allow_scheduled: false }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();
    expect(await counterErrorOf(tillOrder(ctx, TOMORROW_9))).toMatchObject({ code: "unprocessable", details: { reason: "not_offered", slots: [] } });
    expect(await takeawayPickupSlots(db, STORE, NOW)).toMatchObject({ enabled: false, slots: [] });
    expect(await orderCount()).toBe(before);
    // Offline the sale already happened; a pickup time cannot be checked against slots then.
    expect(await counterErrorOf(tillOrder({ ...ctx, offline: true }, TOMORROW_9))).toMatchObject({ code: "invalid_input" });
    // A till order for now still goes to the kitchen at once.
    const now = await tillOrder(ctx);
    expect((await orderRow(now.id)).scheduled_at).toBeNull();
    expect((await printKitchenTickets(ctx, { orderId: now.id })).jobs).toHaveLength(1);
  });

  it("refuses an order row with a pickup time but no kitchen release time, or the other way round", async () => {
    const row = (columns: { scheduled_at?: Date; kitchen_release_at?: Date }) =>
      db
        .insertInto("orders")
        .values({ merchant_id: MERCHANT, store_id: STORE, channel: "takeaway", business_date: "2026-10-06", order_no: `X-${randomUUID().slice(0, 6)}`, rounding_mode: "none", status: "placed", payment_status: "pay_at_counter", ...columns })
        .execute();
    await expect(row({ scheduled_at: new Date(TOMORROW_9) })).rejects.toMatchObject({ code: "23514", constraint: "orders_kitchen_release_scheduled" });
    await expect(row({ kitchen_release_at: RELEASE })).rejects.toMatchObject({ code: "23514", constraint: "orders_kitchen_release_scheduled" });
    await expect(row({ scheduled_at: new Date(TOMORROW_9), kitchen_release_at: RELEASE })).resolves.toBeDefined();
  });

  it("sends an order for now paid at the counter to the kitchen as soon as it is paid (#442)", async () => {
    const { order } = await place(null);
    expect(await printJobs(order.id)).toEqual([]);
    await payAtTill(order.id);
    expect(await printJobs(order.id)).toHaveLength(1);
    expect((await jobOf(order.id)).next_run_at.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("lists scheduled orders on Counter soonest pickup first, only the store's own", async () => {
    // Another merchant's store with a scheduled order of its own.
    const other = await db.insertInto("merchants").values({ name: "Kopi Lain", slug: `kopi-lain-${randomUUID().slice(0, 8)}` }).returning("id").executeTakeFirstOrThrow();
    const otherStore = await db.insertInto("stores").values({ merchant_id: other.id, code: "LAIN", name: "Kopi Lain" }).returning("id").executeTakeFirstOrThrow();
    const foreign = await db
      .insertInto("orders")
      .values({
        merchant_id: other.id,
        store_id: otherStore.id,
        channel: "takeaway",
        business_date: "2026-10-06",
        order_no: "L-1",
        rounding_mode: "none",
        status: "placed",
        payment_status: "pay_at_counter",
        scheduled_at: new Date("2026-10-07T01:00:00Z"),
        kitchen_release_at: new Date("2026-10-07T00:30:00Z"),
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    const later = (await place("2026-10-08T07:00:00.000Z")).order;
    const sooner = (await place("2026-10-07T03:00:00.000Z")).order;
    const device = { id: randomUUID(), storeId: STORE, merchantId: MERCHANT } as Parameters<typeof listOrders>[0]["device"];
    const rows = await listOrders({ db, device, now: NOW }, { scope: "scheduled" });
    const ids = rows.map((row) => row.id);
    expect(ids).not.toContain(foreign.id);
    expect(ids.indexOf(sooner.id)).toBeLessThan(ids.indexOf(later.id));
    expect(rows.every((row, i) => i === 0 || row.scheduledAt!.getTime() >= rows[i - 1].scheduledAt!.getTime())).toBe(true);
    expect(rows.find((row) => row.id === sooner.id)?.scheduledAt?.toISOString()).toBe("2026-10-07T03:00:00.000Z");
    // A cancelled one leaves the list; one for now never was on it.
    await db.updateTable("orders").set({ status: "cancelled" }).where("id", "=", later.id).execute();
    const now = (await place(null)).order;
    const after = (await listOrders({ db, device, now: NOW }, { scope: "scheduled" })).map((row) => row.id);
    expect(after).not.toContain(later.id);
    expect(after).not.toContain(now.id);

    // The order sheet says when it goes to the kitchen; the other merchant's order is not found here.
    expect(await getOrder(db, STORE, sooner.id)).toMatchObject({ scheduledAt: new Date("2026-10-07T03:00:00.000Z"), kitchenHeldUntil: new Date("2026-10-07T02:30:00.000Z") });
    await expect(getOrder(db, STORE, foreign.id)).rejects.toThrow();
  });

  it("gives each open order its business day and the store's current one, so Counter can tell yesterday's A001 from today's (#227)", async () => {
    const order = (await place(null)).order;
    const device = { id: randomUUID(), storeId: STORE, merchantId: MERCHANT } as Parameters<typeof listOrders>[0]["device"];
    const nextDay = new Date(NOW.getTime() + 86_400_000);
    const row = (await listOrders({ db, device, now: nextDay }, { scope: "open" })).find((r) => r.id === order.id);
    expect(row).toMatchObject({ businessDate: "2026-10-06", today: "2026-10-07" });
    const sameDay = (await listOrders({ db, device, now: NOW }, { scope: "open" })).find((r) => r.id === order.id);
    expect(sameDay).toMatchObject({ businessDate: "2026-10-06", today: "2026-10-06" });
    // Asking for another day's list filters by that day; `today` stays the store's current date.
    const asked = (await listOrders({ db, device, now: nextDay }, { scope: "today", businessDate: "2026-10-06" })).find((r) => r.id === order.id);
    expect(asked).toMatchObject({ businessDate: "2026-10-06", today: "2026-10-07" });
    // The order sheet and pay sheet name it the same way.
    expect(await getOrder(db, STORE, order.id, nextDay)).toMatchObject({ businessDate: "2026-10-06", today: "2026-10-07" });
    expect(await getOrder(db, STORE, order.id, NOW)).toMatchObject({ businessDate: "2026-10-06", today: "2026-10-06" });
  });

  it("names the earlier day of a table's open order, and reads today from the command's clock (#227)", async () => {
    const order = (await place(null, { channel: "dine_in" })).order;
    const device = { id: randomUUID(), storeId: STORE, merchantId: MERCHANT } as Parameters<typeof listOrders>[0]["device"];
    const nextDay = new Date(NOW.getTime() + 86_400_000);
    // The table tile lists the loose order with its business day and the store's current one.
    const tables = await listTables({ db, device, now: nextDay });
    const loose = tables.flatMap((table) => table.openOrders).find((o) => o.id === order.id);
    expect(loose).toMatchObject({ businessDate: "2026-10-06", today: "2026-10-07" });
    // A command answers with the order as of its own clock, not the wall clock.
    await db.updateTable("orders").set({ status: "cancelled" }).where("id", "=", order.id).execute();
    const actor = { permissions: new Set(["order.cancel"]) } as unknown as CounterContext["actor"];
    const ctx = { db, device, actor, now: nextDay, at: nextDay, offline: false, orderBaseUrl: null } as CounterContext;
    expect(await cancelOrder(ctx, { orderId: order.id, reason: "Tamu pergi" })).toMatchObject({ businessDate: "2026-10-06", today: "2026-10-07" });
  });
});
