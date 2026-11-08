import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The Counter routes use the shared rate limiter, which is marked server-only.
vi.mock("server-only", () => ({}));
import { nostroMenuGroups } from "@/lib/catalog/fixture";
import { CounterApiError, CounterClient } from "@/lib/counter/api";
import { cartTotals, defaultPicks, indexMenu, orderItems, pickProblems, type CartLine } from "@/lib/counter/cart";
import { quickCash } from "@/lib/counter/cash";
import { spoolerApi } from "@/lib/counter/print-api";
import { LocalJournal } from "@/lib/counter/storage";
import type { Snapshot } from "@/lib/counter/types";
import { formatRupiah, layoutDocument, renderText } from "@/lib/printing/layout";
import { createPreviewBridge, type PreviewTicket } from "@/lib/printing/preview";
import { PrintSpooler } from "@/lib/printing/spooler";
import { hashPassword } from "@/server/auth/password";
import { registerCounterDevice, resetDevicePairing } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { COUNTER_COMMAND_EVENTS } from "@/lib/telemetry/events";
import { recordTelemetry, stopRecordingTelemetry, type RecordedEvent } from "@/server/telemetry/posthog";

/*
 * Servana Counter API end to end against PostgreSQL, on Nostro Cafe's real menu (the dev seed) with
 * customizations, charges, printers, stock and staff added the way Servana Studio would. The steps run
 * in order as one cashier day: pair, sign in, open a shift, sell, pay, run tables, kitchen, stock,
 * config, an offline stretch, and close the day.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const DAY = "2026-09-26";
// 12:00 in Jakarta; the business day cutoff is 04:00.
const NOON = new Date("2026-09-26T12:00:00+07:00");
const at = (time: string) => new Date(`${DAY}T${time}+07:00`);
const PASSWORD = "kasir-nostro-2026";

// JSON answers are read loosely here; the assertions are the type check.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

interface Reply {
  status: number;
  body: { data?: Loose; error?: { code: string; message: string; details: Loose } };
  replayed: boolean;
}

describe.skipIf(!testDatabaseUrl)("Servana Counter API against PostgreSQL", () => {
  let db: Kysely<DB>;
  const dish: Record<string, string> = {};
  const option: Record<string, string> = {};
  const category: Record<string, string> = {};
  const table: Record<string, string> = {};
  const user: Record<string, { membershipId: string }> = {};
  const printer: Record<string, string> = {};
  let pairingCode = "";
  let deviceToken = "";
  let rina = ""; // cashier session
  let budi = ""; // supervisor session on the same device
  let shiftId = "";
  let takeawayId = "";
  let sessionId = "";
  let round1 = "";
  let pasta = "";
  const pastaMoves = (orderId: string) =>
    db.selectFrom("ingredient_movements").select(["type", "qty_milli", "value"]).where("order_id", "=", orderId).where("ingredient_id", "=", pasta).orderBy("created_at").execute();
  let round2 = "";

  const call = async (
    method: string,
    route: string,
    opts: { body?: unknown; session?: string | null; device?: string | null; key?: string; now?: Date; via?: Kysely<DB> } = {},
  ): Promise<Reply> => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const device = opts.device === undefined ? deviceToken : opts.device;
    const session = opts.session === undefined ? rina : opts.session;
    if (device) headers["x-device-token"] = device;
    if (session) headers.authorization = `Bearer ${session}`;
    if (method !== "GET") headers["idempotency-key"] = opts.key ?? randomUUID();
    const url = `http://counter.test/api/counter/v1/${route}`;
    const request = new Request(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    // `via` runs the command on its own connection, for the tests that need two of them at once.
    const response = await handleCounterRequest(opts.via ?? db, request, route.split("?")[0].split("/"), {
      now: opts.now ?? NOON,
      orderBaseUrl: "https://order.servana.test",
    });
    return { status: response.status, body: await response.json(), replayed: response.headers.get("idempotent-replayed") === "true" };
  };
  const data = (reply: Reply) => {
    if (reply.status !== 200) throw new Error(`HTTP ${reply.status}: ${JSON.stringify(reply.body.error)}`);
    return reply.body.data;
  };

  const kopi = (qty: number, opts: { sugar?: string; oat?: boolean; extraOat?: boolean; shots?: number } = {}) => ({
    id: randomUUID(),
    dishId: dish["Kopi Susu Gula Aren"],
    qty,
    options: [
      { id: randomUUID(), optionId: option[opts.sugar ?? "Gula normal"], qty: 1 },
      ...(opts.oat
        ? [{ id: randomUUID(), optionId: option["Oat milk"], qty: 1, options: opts.extraOat ? [{ id: randomUUID(), optionId: option["Extra oat"], qty: 1 }] : [] }]
        : []),
      ...(opts.shots ? [{ id: randomUUID(), optionId: option["Extra shot"], qty: opts.shots }] : []),
    ],
  });
  const plain = (name: string, qty: number) => ({ id: randomUUID(), dishId: dish[name], qty });

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();

    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    // Nostro's menu as the dev seed loads it.
    for (const [groupIndex, group] of nostroMenuGroups.entries()) {
      const name = group.section === "Foods" || group.section === "Pastries & Cakes" ? group.category : `${group.section.replace(" Drinks", "")} · ${group.category}`;
      const cat = await db.insertInto("categories").values({ merchant_id: MERCHANT, name, sort_order: groupIndex }).returning("id").executeTakeFirstOrThrow();
      category[name] = cat.id;
      for (const [itemIndex, [plu, dishName, price, available]] of group.items.entries()) {
        const row = await db
          .insertInto("dishes")
          .values({ merchant_id: MERCHANT, name: dishName, base_price: price, plu })
          .returning("id")
          .executeTakeFirstOrThrow();
        dish[dishName] ??= row.id;
        await db.insertInto("category_dishes").values({ category_id: cat.id, dish_id: row.id, sort_order: itemIndex }).execute();
        if (!available) {
          await db
            .insertInto("store_dish_prices")
            .values([
              { store_id: STORE, dish_id: row.id, channel: "dine_in", is_available: false },
              { store_id: STORE, dish_id: row.id, channel: "takeaway", is_available: false },
            ])
            .execute();
        }
      }
    }

    // Customizations on Kopi Susu Gula Aren, two levels deep, as set up in Servana Studio.
    const modifier = async (name: string) =>
      (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, kind: "modifier" }).returning("id").executeTakeFirstOrThrow()).id;
    const group = async (parent: string, name: string, min: number, max: number, sort: number) =>
      (
        await db
          .insertInto("customization_groups")
          .values({ merchant_id: MERCHANT, parent_dish_id: parent, name, min_select: min, max_select: max, sort_order: sort })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const addOption = async (groupId: string, name: string, delta: number, maxQty = 1) => {
      dish[name] = await modifier(name);
      option[name] = (
        await db
          .insertInto("customization_options")
          .values({ merchant_id: MERCHANT, group_id: groupId, child_dish_id: dish[name], price_delta: delta, max_qty: maxQty })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    };
    const kopiId = dish["Kopi Susu Gula Aren"];
    const sugar = await group(kopiId, "Gula", 1, 1, 0);
    await addOption(sugar, "Gula normal", 0);
    await addOption(sugar, "Less sugar", 0);
    const milk = await group(kopiId, "Susu", 0, 1, 1);
    await addOption(milk, "Oat milk", 8_000);
    const oatAmount = await group(dish["Oat milk"], "Takaran oat", 0, 1, 0);
    await addOption(oatAmount, "Extra oat", 3_000);
    const extras = await group(kopiId, "Tambahan", 0, 2, 2);
    await addOption(extras, "Extra shot", 6_000, 2);

    // PB1 on everything, service charge on dine in only, totals rounded to Rp100.
    await db
      .insertInto("charge_rules")
      .values([
        { merchant_id: MERCHANT, type: "service", code: "service", name: "Service 5%", sequence: 1, base: "subtotal", rate: "5.000", channels: ["dine_in"] },
        { merchant_id: MERCHANT, type: "tax", code: "pb1", name: "PB1 10%", sequence: 2, base: "running_total", rate: "10.000" },
      ])
      .execute();
    await db.insertInto("merchant_rounding").values({ merchant_id: MERCHANT, mode: "nearest_100" }).execute();

    // Counter takes cash and debit cards on a standalone EDC.
    await db
      .insertInto("merchant_payment_methods")
      .values([
        { merchant_id: MERCHANT, payment_method_code: "cash_at_counter" },
        { merchant_id: MERCHANT, payment_method_code: "edc_debit" },
      ])
      .execute();

    await db.updateTable("dishes").set({ track_stock: true }).where("id", "=", dish["Almond Croissant"]).execute();
    // A recipe, so a placed order takes ingredients and a void gives them back (ADR-051).
    pasta = (await db.insertInto("ingredients").values({ merchant_id: MERCHANT, name: "Fettucini kering", unit: "g", pack_cost: 30_000, pack_qty_milli: 1_000_000 }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: dish["Fettucini Alfredo with Chicken"], ingredient_id: pasta, qty_milli: 120_000 }).execute();
    await db.insertInto("dining_tables").values({ store_id: STORE, code: "3", area: "Teras", qr_token: "dev-table-3" }).execute();
    for (const row of await db.selectFrom("dining_tables").select(["id", "code"]).where("store_id", "=", STORE).execute()) table[row.code] = row.id;

    // Staff: a cashier with a Kasir role, a supervisor with the Owner role, and a cook without Counter access.
    const kasirRole = (
      await db.insertInto("roles").values({ merchant_id: MERCHANT, name: "Kasir" }).returning("id").executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto("role_permissions")
      .values(
        ["counter.access", "order.create", "payment.take", "shift.manage", "table.manage", "order.kitchen", "stock.manage", "menu.availability", "report.read"].map(
          (code) => ({ role_id: kasirRole, permission_code: code }),
        ),
      )
      .execute();
    const cookRole = (await db.insertInto("roles").values({ merchant_id: MERCHANT, name: "Dapur" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("role_permissions").values({ role_id: cookRole, permission_code: "order.kitchen" }).execute();
    const passwordHash = await hashPassword(PASSWORD);
    for (const [key, email, name, role] of [
      ["rina", "rina@nostro.test", "Rina Kasir", kasirRole],
      ["budi", "budi@nostro.test", "Budi Supervisor", OWNER_ROLE],
      ["dewi", "dewi@nostro.test", "Dewi Dapur", cookRole],
    ] as const) {
      const u = await db.insertInto("users").values({ email, full_name: name, password_hash: passwordHash }).returning("id").executeTakeFirstOrThrow();
      const m = await db
        .insertInto("memberships")
        .values({ user_id: u.id, merchant_id: MERCHANT, role_id: role, status: "active" })
        .returning("id")
        .executeTakeFirstOrThrow();
      user[key] = { membershipId: m.id };
    }

    const registered = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, at("07:00:00"));
    pairingCode = registered.pairingCode;
  });

  afterAll(async () => {
    stopRecordingTelemetry();
    await db?.destroy();
  });

  // Every analytics event the day produces, checked at the end (docs/TELEMETRY.md).
  let events: RecordedEvent[] = [];
  beforeAll(() => {
    events = recordTelemetry();
  });

  // ---------------------------------------------------------------- Pairing and sign-in

  it("pairs a device once with the code from Servana Studio", async () => {
    expect((await call("POST", "devices/pair", { body: { pairingCode: "WRONG123" }, device: null, session: null })).status).toBe(401);
    const paired = data(await call("POST", "devices/pair", { body: { pairingCode: pairingCode.toLowerCase(), appVersion: "1.0.0" }, device: null, session: null }));
    expect(paired.device).toMatchObject({ code: "POS-01", storeCode: "TBT", merchantSlug: "nostro-cafe" });
    deviceToken = paired.deviceToken;
    expect((await call("POST", "devices/pair", { body: { pairingCode }, device: null, session: null })).status).toBe(401);

    const stored = await db.selectFrom("ordering_devices").selectAll().where("code", "=", "POS-01").executeTakeFirstOrThrow();
    expect(stored).toMatchObject({ status: "active", pairing_code: null, app_version: "1.0.0" });
    expect(stored.device_token_hash).not.toContain(deviceToken);
  });

  it("refuses an expired pairing code", async () => {
    const other = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-09", name: "Cadangan" }, at("07:00:00"));
    const late = await call("POST", "devices/pair", { body: { pairingCode: other.pairingCode }, device: null, session: null, now: new Date("2026-09-27T08:00:00+07:00") });
    expect(late.status).toBe(401);
  });

  // The lockout window rolls (LOCKOUT_WINDOW_MS), so the answer gives no fixed wait (#384 review 5568918238).
  it("answers a locked sign-in with the shared lockout sentence and reason 'locked'", async () => {
    const { LOCKOUT_MESSAGE } = await import("@/server/auth/policy");
    const login = () => call("POST", "auth/login", { body: { email: "terkunci@nostro.test", password: "salah-password" }, session: null, device: deviceToken });
    for (let i = 0; i < 5; i++) expect((await login()).body.error?.details).toMatchObject({ reason: "invalid" });
    const locked = (await login()).body.error;
    expect(locked).toMatchObject({ code: "unauthorized", message: LOCKOUT_MESSAGE, details: { reason: "locked" } });
  });

  it("signs a cashier in with email and password on the paired device", async () => {
    const login = (email: string, password: string, device = deviceToken) =>
      call("POST", "auth/login", { body: { email, password }, session: null, device });

    expect((await login("rina@nostro.test", "salah-password")).body.error?.code).toBe("unauthorized");
    expect((await login("rina@nostro.test", PASSWORD, "not-a-device")).status).toBe(401);
    // The cook has a membership but no Counter access.
    expect((await login("dewi@nostro.test", PASSWORD)).status).toBe(403);

    const signedIn = data(await login(" Rina@Nostro.test ", PASSWORD));
    expect(signedIn.cashier).toMatchObject({ name: "Rina Kasir", role: "Kasir" });
    expect(signedIn.cashier.permissions).not.toContain("order.void");
    rina = signedIn.sessionToken;
    budi = data(await login("budi@nostro.test", PASSWORD)).sessionToken;

    expect(data(await call("GET", "me")).cashier.email).toBe("rina@nostro.test");
    expect((await call("GET", "me", { session: null })).status).toBe(401);
    expect((await call("GET", "me", { device: null })).status).toBe(401);
    expect((await call("GET", "nothing-here")).status).toBe(404);
    expect((await call("DELETE", "orders")).status).toBe(405);
    const noKey = await handleCounterRequest(
      db,
      new Request("http://counter.test/api/counter/v1/shifts", {
        method: "POST",
        headers: { "x-device-token": deviceToken, authorization: `Bearer ${rina}` },
        body: "{}",
      }),
      ["shifts"],
      { now: NOON },
    );
    expect((await noKey.json()).error.message).toBe("Idempotency-Key: harus UUID");
  });

  it("does not accept a session on another device", async () => {
    const other = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-02", name: "Kasir belakang" }, at("07:00:00"));
    const token = data(await call("POST", "devices/pair", { body: { pairingCode: other.pairingCode }, device: null, session: null })).deviceToken;
    expect((await call("GET", "me", { device: token })).status).toBe(401);
  });

  // ---------------------------------------------------------------- Pull

  it("hands the device everything it needs to sell offline, and only live data when nothing changed", async () => {
    const snapshot = data(await call("GET", "sync/pull"));
    expect(snapshot.unchanged).toBe(false);
    expect(snapshot.channels).toEqual(["dine_in", "takeaway"]);
    // The till caps its add buttons at the store's maximum per dish (#272); the merchant's default is 20.
    expect(snapshot.menu.maxQtyPerItem).toBe(20);
    const kopiDish = snapshot.menu.dishes.find((d: { name: string }) => d.name === "Kopi Susu Gula Aren");
    expect(kopiDish.price).toEqual({ dine_in: 20_000, takeaway: 20_000 });
    expect(kopiDish.groups.map((g: { name: string }) => g.name)).toEqual(["Gula", "Susu", "Tambahan"]);
    const oat = snapshot.menu.dishes.find((d: { name: string }) => d.name === "Oat milk");
    expect(oat.groups[0].options[0]).toMatchObject({ name: "Extra oat", priceDelta: { dine_in: 3_000, takeaway: 3_000 } });
    expect(snapshot.menu.dishes.find((d: { name: string }) => d.name === "Butter Croissant").available).toEqual({ dine_in: false, takeaway: false });
    expect(snapshot.pricing.dine_in.rules.map((r: { code: string }) => r.code)).toEqual(["service", "pb1"]);
    expect(snapshot.pricing.takeaway.rules.map((r: { code: string }) => r.code)).toEqual(["pb1"]);
    expect(snapshot.pricing.takeaway.rounding).toBe("nearest_100");
    expect(snapshot.paymentMethods.map((m: { code: string }) => m.code)).toEqual(["cash_at_counter", "edc_debit"]);
    expect(snapshot.tables.map((t: { code: string }) => t.code)).toEqual(["1", "2", "3"]);
    expect(snapshot.shift).toBeNull();

    const again = data(await call("GET", `sync/pull?cursor=${snapshot.cursor}`));
    expect(again).toMatchObject({ unchanged: true, cursor: snapshot.cursor });
    expect(again.menu).toBeUndefined();
    const device = await db.selectFrom("ordering_devices").select(["sync_cursor", "last_synced_at"]).where("code", "=", "POS-01").executeTakeFirstOrThrow();
    expect(device.sync_cursor).toBe(snapshot.cursor);
  });

  // ---------------------------------------------------------------- Shift and takeaway

  it("needs an open shift before taking orders, and allows one open shift per device", async () => {
    const early = await call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [plain("Almond Croissant", 1)] } });
    expect(early.body.error).toMatchObject({ code: "invalid_state", details: { reason: "no_open_shift" } });

    shiftId = randomUUID();
    const opened = data(await call("POST", "shifts", { body: { id: shiftId, openingCash: 200_000 } }));
    expect(opened).toMatchObject({ status: "open", openingCash: 200_000, expectedCash: 200_000, businessDate: DAY });
    const second = await call("POST", "shifts", { body: { id: randomUUID(), openingCash: 0 } });
    expect(second.body.error?.details).toMatchObject({ reason: "shift_open" });
  });

  it("adds stock for a dish that tracks it", async () => {
    const moved = data(await call("POST", "stock/movements", { now: at("11:30:00"), body: { id: randomUUID(), dishId: dish["Almond Croissant"], type: "stock_in", qty: 6 } }));
    expect(moved).toMatchObject({ name: "Almond Croissant", qtyOnHand: 6, isSoldOut: false });
  });

  it("prices a takeaway order with two levels of customizations, numbers it and takes stock", async () => {
    // Kitchen printers: drinks go to the bar, everything else to the kitchen.
    printer.bar = randomUUID();
    printer.kitchen = randomUUID();
    printer.receipt = randomUUID();
    data(await call("PUT", `printers/${printer.receipt}`, {
      session: budi,
      body: { name: "Struk", role: "receipt", driver: "escpos", connection: "bluetooth", address: "66:22:B3:10:4C:01", paperWidthMm: 58, copies: 1, isActive: true, onThisDevice: true, opensDrawer: true },
    }));
    data(await call("PUT", `printers/${printer.bar}`, {
      session: budi,
      body: { name: "Bar", role: "kitchen", driver: "epson", connection: "lan", address: "192.168.1.31:9100", paperWidthMm: 80, copies: 1, isActive: true, onThisDevice: false },
    }));
    data(await call("PUT", `printers/${printer.kitchen}`, {
      session: budi,
      body: { name: "Dapur", role: "kitchen", driver: "escpos", connection: "lan", address: "192.168.1.32:9100", paperWidthMm: 80, copies: 1, isActive: true, onThisDevice: false },
    }));
    // A second active "Dapur" would make kitchen tickets ambiguous.
    const twin = await call("PUT", `printers/${randomUUID()}`, {
      session: budi,
      body: { name: " dapur ", role: "kitchen", driver: "escpos", connection: "lan", address: "192.168.1.33:9100", paperWidthMm: 80, copies: 1, isActive: true, onThisDevice: false },
    });
    expect(twin.status).toBe(409);
    expect(twin.body.error?.message).toMatch(/sudah dipakai/);
    const routed = data(await call("PUT", `printers/${printer.bar}/routes`, { session: budi, body: { categoryIds: [category["Cold · Specialties"]], dishIds: [] } }));
    expect(routed.routes.categoryIds).toEqual([category["Cold · Specialties"]]);

    // Today is a closure date in Studio (#368): guests cannot order, Counter still sells and says so.
    expect(data(await call("GET", "sync/pull")).closedToday).toBe(false);
    await db.insertInto("store_closures").values({ store_id: STORE, closed_on: DAY as unknown as Date, reason: "Acara internal" }).execute();
    expect(data(await call("GET", "sync/pull")).closedToday).toBe(true);

    takeawayId = randomUUID();
    const reply = await call("POST", "orders", {
      body: {
        id: takeawayId,
        channel: "takeaway",
        customerName: "Sari",
        customerPhone: "0812 3456 7890",
        items: [kopi(2, { sugar: "Less sugar", oat: true, extraOat: true, shots: 2 }), plain("Almond Croissant", 1)],
        expectedGrandTotal: 129_800,
      },
    });
    const { order, printJobs, unroutedItemIds } = data(reply);
    await db.deleteFrom("store_closures").where("store_id", "=", STORE).execute();
    // Kopi 2 x (20.000 + oat 8.000 + extra oat 3.000 + 2 shots x 6.000) = 86.000, croissant 32.000.
    expect(order).toMatchObject({
      orderNo: "A001",
      queueNumber: "1",
      status: "placed",
      paymentStatus: "pay_at_counter",
      businessDate: DAY,
      subtotal: 118_000,
      chargeTotal: 11_800,
      roundingAmount: 0,
      grandTotal: 129_800,
      outstanding: 129_800,
    });
    expect(order.charges).toEqual([{ type: "tax", name: "PB1 10%", rate: "10.000", baseAmount: 118_000, amount: 11_800, isInclusive: false }]);
    // Stored the way CRM looks members up, so the points reach Sari however the number was typed.
    expect((await db.selectFrom("orders").select("customer_phone").where("id", "=", takeawayId).executeTakeFirstOrThrow()).customer_phone).toBe("+6281234567890");
    const kopiLine = order.items[0];
    expect(kopiLine.options.map((o: { name: string; qty: number; lineTotal: number }) => [o.name, o.qty, o.lineTotal])).toEqual([
      ["Less sugar", 2, 0],
      ["Oat milk", 2, 16_000],
      ["Extra shot", 4, 24_000],
    ]);
    expect(kopiLine.options[1].options[0]).toMatchObject({ name: "Extra oat", qty: 2, lineTotal: 6_000 });

    expect(printJobs.map((j: { printer: { name: string } }) => j.printer.name).sort()).toEqual(["Bar", "Dapur"]);
    const bar = printJobs.find((j: { printer: { name: string } }) => j.printer.name === "Bar");
    expect(bar.document.items).toEqual([
      {
        qty: 2,
        name: "Kopi Susu Gula Aren",
        note: null,
        options: [
          { qty: 1, name: "Less sugar", note: null, options: [] },
          { qty: 1, name: "Oat milk", note: null, options: [{ qty: 1, name: "Extra oat", note: null, options: [] }] },
          { qty: 2, name: "Extra shot", note: null, options: [] },
        ],
      },
    ]);
    expect(unroutedItemIds).toEqual([]);

    const stock = data(await call("GET", "stock"));
    expect(stock.find((s: { name: string }) => s.name === "Almond Croissant").qtyOnHand).toBe(5);
    const kitchenPrinted = await db.selectFrom("order_items").select("kitchen_printed_at").where("order_id", "=", takeawayId).where("depth", "=", 0).execute();
    expect(kitchenPrinted.every((row) => row.kitchen_printed_at)).toBe(true);
  });

  it("returns the first answer when the same request is sent again", async () => {
    const key = randomUUID();
    const id = randomUUID();
    const body = { id, channel: "takeaway", items: [plain("Traditional Chicken Fried Rice", 1)], printKitchen: false };
    const first = await call("POST", "orders", { key, body });
    const again = await call("POST", "orders", { key, body });
    expect(again.replayed).toBe(true);
    expect(again.body.data.order.orderNo).toBe(first.body.data.order.orderNo);
    expect(await db.selectFrom("orders").select("id").where("id", "=", id).execute()).toHaveLength(1);

    // The same key on another kind of request is a client bug, not a replay.
    expect((await call("POST", "shifts", { key, body: { id: randomUUID(), openingCash: 0 } })).status).toBe(409);
    // A new key with an order id already used is refused too.
    expect((await call("POST", "orders", { body })).status).toBe(409);
    data(await call("POST", `orders/${id}/cancel`, { session: budi, body: { reason: "Tes kirim ulang", wasted: false } }));
  });

  it("checks customizations against the menu in the database", async () => {
    const order = (items: unknown[]) => call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items } });

    const badPhone = await call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", customerPhone: "12345", items: [kopi(1)] } });
    expect(badPhone.body.error).toMatchObject({ code: "invalid_input", details: { field: "customerPhone" } });

    const noSugar = { ...kopi(1), options: [] };
    expect((await order([noSugar])).body.error).toMatchObject({ code: "unprocessable", message: "Kopi Susu Gula Aren: pilih 1 untuk Gula." });

    const twoSugars = kopi(1);
    twoSugars.options.push({ id: randomUUID(), optionId: option["Less sugar"], qty: 1 });
    expect((await order([twoSugars])).status).toBe(422);

    expect((await order([kopi(1, { shots: 3 })])).body.error?.message).toBe("Pilihan ini paling banyak 2.");

    const foreign = { ...plain("Almond Croissant", 1), options: [{ id: randomUUID(), optionId: option["Extra shot"], qty: 1 }] };
    expect((await order([foreign])).body.error?.message).toBe("Pilihan tidak berlaku untuk Almond Croissant.");

    // Oat amount belongs under oat milk, not directly under the coffee.
    const skipped = kopi(1);
    skipped.options.push({ id: randomUUID(), optionId: option["Extra oat"], qty: 1 });
    expect((await order([skipped])).status).toBe(422);

    expect((await order([{ id: randomUUID(), dishId: dish["Extra shot"], qty: 1 }])).body.error?.message).toBe("Menu ini tidak ditemukan.");
    expect((await order([plain("Butter Croissant", 1)])).body.error?.code).toBe("unavailable");

    const duplicate = plain("Rice", 1);
    expect((await order([duplicate, duplicate])).body.error?.message).toBe("Id baris pesanan dipakai dua kali.");
    expect((await order([{ ...plain("Rice", 1), qty: 0 }])).body.error?.code).toBe("invalid_input");
  });

  it("refuses more of one dish than the store's maximum, counted across the order's lines (#272)", async () => {
    // The merchant's default is 20 ("Jumlah maksimal per item" in Studio): 12 plain + 9 with a note is 21.
    const id = randomUUID();
    const over = await call("POST", "orders", {
      body: { id, channel: "takeaway", items: [plain("Rice", 12), { ...plain("Rice", 9), note: "pisah" }], printKitchen: false },
    });
    expect(over.status).toBe(422);
    expect(over.body.error).toMatchObject({
      code: "unprocessable",
      message: "Maksimal 20 Rice per pesanan, sesuai pengaturan toko. Kurangi jumlahnya (sekarang 21).",
      details: { reason: "qty_limit", dishId: dish["Rice"], qty: 21, maxQty: 20 },
    });
    expect(await db.selectFrom("orders").select("id").where("id", "=", id).execute()).toHaveLength(0);

    // The store's own setting wins over the merchant's, as on the guest page.
    await db
      .insertInto("store_settings")
      .values({ store_id: STORE, max_qty_per_item: 3 })
      .onConflict((oc) => oc.column("store_id").doUpdateSet({ max_qty_per_item: 3 }))
      .execute();
    try {
      const small = await call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [plain("Rice", 2), plain("Rice", 2)], printKitchen: false } });
      expect(small.body.error).toMatchObject({ details: { reason: "qty_limit", qty: 4, maxQty: 3 } });
      // The till gets the same number the order was refused with.
      const pulled = data(await call("GET", "sync/pull"));
      expect([pulled.menu.maxQtyPerItem, pulled.config.maxQtyPerItem]).toEqual([3, 3]);
    } finally {
      await db.updateTable("store_settings").set({ max_qty_per_item: null }).where("store_id", "=", STORE).execute();
    }
  });

  it("refuses a total the cashier did not see, and more stock than is left", async () => {
    const changed = await call("POST", "orders", {
      body: { id: randomUUID(), channel: "takeaway", items: [plain("Chicken Mentai", 1)], expectedGrandTotal: 30_000 },
    });
    expect(changed.body.error).toMatchObject({ code: "price_changed", details: { expectedGrandTotal: 30_000, totals: { grandTotal: 33_000 } } });

    const tooMany = await call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [plain("Almond Croissant", 6)] } });
    expect(tooMany.body.error).toMatchObject({ code: "unavailable", details: { onHand: 5, needed: 6 } });
  });

  it("splits a takeaway bill across EDC and cash, with change, and marks it paid", async () => {
    const edcWithoutCode = await call("POST", "payments", { body: { id: randomUUID(), orderId: takeawayId, method: "edc_debit", amount: 50_000 } });
    expect(edcWithoutCode.status).toBe(400);
    const qris = await call("POST", "payments", { body: { id: randomUUID(), orderId: takeawayId, method: "qris", amount: 50_000 } });
    expect(qris.status).toBe(422);

    const edc = data(await call("POST", "payments", { body: { id: randomUUID(), orderId: takeawayId, method: "edc_debit", amount: 50_000, referenceNo: "104233" } }));
    expect(edc.order).toMatchObject({ paymentStatus: "pay_at_counter", paidTotal: 50_000, outstanding: 79_800 });

    const over = await call("POST", "payments", { body: { id: randomUUID(), orderId: takeawayId, method: "cash_at_counter", amount: 80_000 } });
    expect(over.body.error).toMatchObject({ code: "unprocessable", details: { outstanding: 79_800 } });
    const short = await call("POST", "payments", { body: { id: randomUUID(), orderId: takeawayId, method: "cash_at_counter", amount: 79_800, tendered: 70_000 } });
    expect(short.status).toBe(422);

    const cash = data(await call("POST", "payments", {
      body: { id: randomUUID(), orderId: takeawayId, method: "cash_at_counter", amount: 79_800, tendered: 100_000, printReceipt: true },
    }));
    expect(cash.payment).toMatchObject({ amount: 79_800, tendered: 100_000, change: 20_200 });
    expect(cash.order).toMatchObject({ paymentStatus: "paid", paidTotal: 129_800, outstanding: 0, status: "placed" });
    expect(cash.printJob.document).toMatchObject({
      kind: "receipt",
      merchantName: "Nostro Cafe",
      storeName: "Nostro Cafe Tebet",
      orderNo: "A001",
      cashier: "Rina Kasir",
      grandTotal: 129_800,
      payments: [
        { method: "Kartu debit (EDC)", amount: 50_000, referenceNo: "104233" },
        { method: "Tunai", amount: 79_800, tendered: 100_000, change: 20_200 },
      ],
    });

    const paidAgain = await call("POST", "payments", { body: { id: randomUUID(), orderId: takeawayId, method: "cash_at_counter", amount: 1 } });
    expect(paidAgain.body.error?.code).toBe("invalid_state");
    const voidPaid = await call("POST", `orders/${takeawayId}/void`, { session: budi, body: { itemIds: [cash.order.items[0].id], reason: "Salah input", wasted: false } });
    // Taking an item off a paid order gives money back, which needs a manager's PIN (#158); no one here has one.
    expect(voidPaid.status).toBe(403);
    expect(voidPaid.body.error?.details).toMatchObject({ reason: "no_manager_pin" });
    expect(data(await call("GET", `orders/${takeawayId}`)).items[0].voided).toBe(false);
  });

  it("moves each item through the kitchen and completes the paid order when all is served", async () => {
    const queue = data(await call("GET", "kitchen/items"));
    const mine = queue.filter((item: { orderId: string }) => item.orderId === takeawayId);
    expect(mine.map((item: { name: string; options: string[] }) => [item.name, item.options])).toEqual([
      ["Kopi Susu Gula Aren", ["Less sugar", "Oat milk", "  Extra oat", "2x Extra shot"]],
      ["Almond Croissant", []],
    ]);
    const ids = mine.map((item: { id: string }) => item.id);

    data(await call("POST", "kitchen/items/status", { body: { itemIds: [ids[0]], status: "preparing" } }));
    expect(data(await call("GET", `orders/${takeawayId}`)).status).toBe("preparing");
    data(await call("POST", "kitchen/items/status", { body: { itemIds: ids, status: "ready" } }));
    expect(data(await call("GET", `orders/${takeawayId}`)).status).toBe("ready");
    // A late tap for an earlier step changes nothing.
    const late = data(await call("POST", "kitchen/items/status", { body: { itemIds: [ids[0]], status: "preparing" } }));
    expect(late[0].status).toBe("ready");
    data(await call("POST", "kitchen/items/status", { body: { itemIds: ids, status: "served" } }));
    const done = data(await call("GET", `orders/${takeawayId}`));
    expect(done.status).toBe("completed");
    expect(done.completedAt).not.toBeNull();

    const history = await db.selectFrom("order_status_history").select("to_status").where("order_id", "=", takeawayId).orderBy("id").execute();
    expect(history.map((h) => h.to_status)).toEqual(["placed", "preparing", "ready", "completed"]);
  });

  // ---------------------------------------------------------------- Dine in on an open bill

  it("opens a table once", async () => {
    sessionId = randomUUID();
    const opened = data(await call("POST", "table-sessions", { body: { id: sessionId, tableId: table["1"], guestCount: 3 } }));
    expect(opened).toMatchObject({ status: "open", table: { code: "1" }, guestCount: 3, grandTotal: 0 });
    const again = await call("POST", "table-sessions", { body: { id: randomUUID(), tableId: table["1"] } });
    expect(again.body.error?.message).toBe("Meja 1 masih terpakai.");
    const tables = data(await call("GET", "tables"));
    expect(tables.find((t: { code: string }) => t.code === "1").session).toMatchObject({ id: sessionId, status: "open", guestCount: 3 });
  });

  it("adds rounds to the table's bill with service charge and PB1", async () => {
    round1 = randomUUID();
    const first = data(await call("POST", "orders", {
      body: { id: round1, channel: "dine_in", tableSessionId: sessionId, guestCount: 3, items: [plain("Chicken Sambal Matah", 2), plain("Fettucini Alfredo with Chicken", 1)] },
    }));
    // 105.000 + service 5.250 + PB1 11.025 = 121.275, rounded to 121.300.
    expect(first.order).toMatchObject({
      orderNo: "A003",
      paymentStatus: "on_bill",
      table: { code: "1" },
      subtotal: 105_000,
      chargeTotal: 16_275,
      roundingAmount: 25,
      grandTotal: 121_300,
      outstanding: 0,
    });
    expect(first.printJobs.map((j: { printer: { name: string } }) => j.printer.name)).toEqual(["Dapur"]);

    const takeawayOnTable = await call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", tableSessionId: sessionId, items: [plain("Rice", 1)] } });
    expect(takeawayOnTable.status).toBe(422);
    const payOrderOnBill = await call("POST", "payments", { body: { id: randomUUID(), orderId: round1, method: "cash_at_counter", amount: 1_000 } });
    expect(payOrderOnBill.status).toBe(422);
  });

  it("lets only staff with the permission give a discount, with a reason", async () => {
    const denied = await call("POST", `orders/${round1}/discounts`, { body: { id: randomUUID(), percent: "10", reason: "Pelanggan tetap" } });
    expect(denied.body.error).toMatchObject({ code: "forbidden", details: { permission: "order.discount" } });
    const noReason = await call("POST", `orders/${round1}/discounts`, { session: budi, body: { id: randomUUID(), percent: "10" } });
    expect(noReason.status).toBe(400);
    const both = await call("POST", `orders/${round1}/discounts`, { session: budi, body: { id: randomUUID(), percent: "10", amount: 5_000, reason: "x" } });
    expect(both.status).toBe(400);

    const discounted = data(await call("POST", `orders/${round1}/discounts`, { session: budi, body: { id: randomUUID(), percent: "10", reason: "Pelanggan tetap" } }));
    // Discount 10.500; service stays on the subtotal (5.250); PB1 on 105.000 - 10.500 + 5.250 = 9.975.
    expect(discounted).toMatchObject({ discountTotal: 10_500, chargeTotal: 15_225, roundingAmount: -25, grandTotal: 109_700 });
    expect(discounted.discounts[0]).toMatchObject({ name: "Diskon 10%", amount: 10_500, reason: "Pelanggan tetap" });
    const row = await db.selectFrom("order_discounts").select("applied_by").where("order_id", "=", round1).executeTakeFirstOrThrow();
    expect(row.applied_by).toBe(user.budi.membershipId);

    // A member's voucher from Servana Order is spent in CRM for this order (ADR-035), so the cashier
    // cannot take its discount off; cancelling the order gives the voucher back instead.
    const voucherDiscount = randomUUID();
    await db
      .insertInto("order_discounts")
      .values({ id: voucherDiscount, order_id: round1, name: "Voucher uji", code: "UJI-1234", amount: 1, reason: "Voucher member", crm_voucher_redemption_id: randomUUID() })
      .execute();
    const refused = await call("DELETE", `orders/${round1}/discounts/${voucherDiscount}`, { session: budi });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: "invalid_state" });
    await db.deleteFrom("order_discounts").where("id", "=", voucherDiscount).execute();
  });

  it("voids an item with a reason, reprices the order and tells the kitchen", async () => {
    const order = data(await call("GET", `orders/${round1}`));
    const fettucini = order.items.find((i: { name: string }) => i.name === "Fettucini Alfredo with Chicken");
    // Placing the order queued its kitchen ticket. A ticket only queued leaves the 2-minute window open
    // (#363), so a cashier could still take the pasta off without a PIN here; once the ticket has
    // printed, the kitchen has it. (The print path itself is covered in manager-pin.test.ts.)
    await db.updateTable("order_items").set({ kitchen_sent_at: new Date() }).where("id", "=", fettucini.id).execute();
    expect((await call("POST", `orders/${round1}/void`, { body: { itemIds: [fettucini.id], reason: "Tamu batal", wasted: false } })).status).toBe(403);

    // Placing the order sent it to the kitchen, so its 120 g of pasta went then (Rp3.600 at Rp30 per g).
    expect(await pastaMoves(round1)).toEqual([{ type: "sale", qty_milli: "-120000", value: "-3600" }]);
    const voided = data(await call("POST", `orders/${round1}/void`, { session: budi, body: { itemIds: [fettucini.id], reason: "Tamu batal", wasted: true } }));
    // 60.000 - 10.500 + service 3.000 + PB1 5.250 = 57.750, rounded to 57.800.
    expect(voided.order).toMatchObject({ subtotal: 60_000, discountTotal: 10_500, chargeTotal: 8_250, roundingAmount: 50, grandTotal: 57_800 });
    expect(voided.order.items.find((i: { id: string }) => i.id === fettucini.id)).toMatchObject({ voided: true, voidReason: "Tamu batal", kitchenStatus: "cancelled" });
    expect(voided.printJobs).toHaveLength(1);
    expect(voided.printJobs[0].document).toMatchObject({ kind: "void_ticket", reason: "Tamu batal", voidedBy: "Budi Supervisor", items: [{ name: "Fettucini Alfredo with Chicken", qty: 1 }] });

    // Voiding again is a no-op; voiding a customization row is refused.
    expect(data(await call("POST", `orders/${round1}/void`, { session: budi, body: { itemIds: [fettucini.id], reason: "Tamu batal", wasted: false } })).order.grandTotal).toBe(57_800);
    // The kitchen already had the pasta (its ticket printed at placement) and the cashier said it was
    // made, so the pasta stays out: the sale is undone and the same 120 g leave as waste, once,
    // however often the void is sent (#158).
    const sent = await db.selectFrom("order_items").select("kitchen_printed_at").where("id", "=", fettucini.id).executeTakeFirstOrThrow();
    expect(sent.kitchen_printed_at).not.toBeNull();
    expect(await pastaMoves(round1)).toEqual([
      { type: "sale", qty_milli: "-120000", value: "-3600" },
      { type: "sale_void", qty_milli: "120000", value: "3600" },
      { type: "waste", qty_milli: "-120000", value: "-3600" },
    ]);
  });

  it("moves the table, adds a second round and prints the bill", async () => {
    const occupied = data(await call("POST", "table-sessions", { body: { id: randomUUID(), tableId: table["2"] } }));
    expect((await call("POST", `table-sessions/${sessionId}/move`, { body: { toTableId: table["2"] } })).status).toBe(409);
    data(await call("POST", `table-sessions/${occupied.id}/close`, { body: {} }));
    expect(data(await call("GET", `table-sessions/${occupied.id}`)).status).toBe("cancelled");

    const moved = data(await call("POST", `table-sessions/${sessionId}/move`, { body: { toTableId: table["2"] } }));
    expect(moved).toMatchObject({ table: { code: "2" }, movedFromTableCode: "1" });
    expect(data(await call("GET", `orders/${round1}`)).table.code).toBe("2");

    const billed = data(await call("POST", `table-sessions/${sessionId}/bill`, { body: {} }));
    expect(billed.tableSession.status).toBe("bill_requested");

    round2 = randomUUID();
    const second = data(await call("POST", "orders", { body: { id: round2, channel: "dine_in", tableSessionId: sessionId, items: [kopi(1)] } }));
    // 20.000 + service 1.000 + PB1 2.100.
    expect(second.order.grandTotal).toBe(23_100);
    expect(second.printJobs.map((j: { printer: { name: string } }) => j.printer.name)).toEqual(["Bar"]);
    // #687, the allowed side: a bill that is not paid yet still takes a new round, and asking for
    // the bill again reopens it rather than refusing.
    expect(data(await call("GET", `table-sessions/${sessionId}`)).status).toBe("open");

    const bill = data(await call("POST", `table-sessions/${sessionId}/bill`, { body: { print: true } }));
    expect(bill.tableSession).toMatchObject({ status: "bill_requested", grandTotal: 80_900, outstanding: 80_900 });
    expect(bill.printJob.document).toMatchObject({ kind: "bill", tableCode: "2", grandTotal: 80_900 });
    expect(bill.printJob.document.orders).toHaveLength(2);
  });

  it("splits the table's bill, closes it and frees the table", async () => {
    expect((await call("POST", `table-sessions/${sessionId}/close`, { body: {} })).body.error?.details).toMatchObject({ reason: "unpaid" });

    const half = data(await call("POST", "payments", { body: { id: randomUUID(), tableSessionId: sessionId, method: "edc_debit", amount: 40_000, referenceNo: "551902" } }));
    expect(half.tableSession).toMatchObject({ paidTotal: 40_000, outstanding: 40_900, status: "bill_requested" });
    const rest = data(await call("POST", "payments", {
      body: { id: randomUUID(), tableSessionId: sessionId, method: "cash_at_counter", amount: 40_900, tendered: 50_000, printReceipt: true },
    }));
    expect(rest.payment.change).toBe(9_100);
    expect(rest.tableSession).toMatchObject({ status: "paid", outstanding: 0 });
    expect(rest.tableSession.orders.map((o: { paymentStatus: string }) => o.paymentStatus)).toEqual(["paid", "paid"]);
    expect(rest.printJob.document).toMatchObject({ kind: "bill", paidTotal: 80_900, outstanding: 0 });

    // #687, the refused side: a paid bill takes no new round, and the message must name the step
    // that frees the table ("Tutup meja") instead of only saying the bill is closed.
    const paidRound = await call("POST", "orders", { body: { id: randomUUID(), channel: "dine_in", tableSessionId: sessionId, items: [plain("Rice", 1)] } });
    expect(paidRound.status).toBe(409);
    expect(paidRound.body.error?.code).toBe("invalid_state");
    expect(paidRound.body.error?.message).toMatch(/tutup meja/i);
    // Nothing else moved: same bill, same money, no order added.
    const unchanged = data(await call("GET", `table-sessions/${sessionId}`));
    expect(unchanged).toMatchObject({ status: "paid", grandTotal: 80_900, paidTotal: 80_900, outstanding: 0 });
    expect(unchanged.orders).toHaveLength(2);
    const closed = data(await call("POST", `table-sessions/${sessionId}/close`, { body: {} }));
    expect(closed.status).toBe("closed");
    // #687, the other side of the rule: a bill that is already closed offers no "Tutup meja" step,
    // because it has been taken.
    const afterClose = await call("POST", "orders", { body: { id: randomUUID(), channel: "dine_in", tableSessionId: sessionId, items: [plain("Rice", 1)] } });
    expect(afterClose.status).toBe(409);
    expect(afterClose.body.error?.message).not.toMatch(/tutup meja/i);
    expect(data(await call("GET", "tables")).find((t: { code: string }) => t.code === "2").session).toBeNull();
  });

  // ---------------------------------------------------------------- Cash drawer

  it("records cash in and out and refuses taking out more than the drawer holds", async () => {
    const tooMuch = await call("POST", "cash-movements", { body: { id: randomUUID(), type: "cash_out", amount: 1_000_000, reason: "Setor bank" } });
    expect(tooMuch.status).toBe(422);
    data(await call("POST", "cash-movements", { body: { id: randomUUID(), type: "cash_out", amount: 25_000, reason: "Beli es batu" } }));
    const summary = data(await call("POST", "cash-movements", { body: { id: randomUUID(), type: "cash_in", amount: 50_000, reason: "Tambah uang kembalian" } }));
    // 200.000 opening + cash 79.800 + 40.900 + in 50.000 - out 25.000.
    expect(summary).toMatchObject({ cashSales: 120_700, cashIn: 50_000, cashOut: 25_000, expectedCash: 345_700 });
    expect(summary.payments).toEqual([
      { method: "cash_at_counter", name: "Tunai", type: "cash", count: 2, amount: 120_700, refunded: 0, refundPending: 0 },
      { method: "edc_debit", name: "Kartu debit (EDC)", type: "card_present", count: 2, amount: 90_000, refunded: 0, refundPending: 0 },
    ]);
  });

  // ---------------------------------------------------------------- Stock

  it("records waste and a stock count, and keeps each movement", async () => {
    const croissant = dish["Almond Croissant"];
    expect((await call("POST", "stock/movements", { body: { id: randomUUID(), dishId: croissant, type: "waste", qty: "1" } })).status).toBe(400);
    data(await call("POST", "stock/movements", { now: at("15:00:00"), body: { id: randomUUID(), dishId: croissant, type: "waste", qty: "1", reason: "Jatuh" } }));
    const counted = data(await call("POST", "stock/counts", { now: at("15:05:00"), body: { id: randomUUID(), dishId: croissant, countedQty: "3", reason: "Opname sore" } }));
    expect(counted.qtyOnHand).toBe(3);
    const settings = data(await call("PATCH", `stock/${croissant}`, { body: { lowStockAt: "3" } }));
    expect(settings).toMatchObject({ lowStockAt: 3, isLow: true });

    const movements = data(await call("GET", `stock/${croissant}/movements`));
    expect(movements.map((m: { type: string; qty: number }) => [m.type, m.qty])).toEqual([
      ["opname", -1],
      ["waste", -1],
      ["sale", -1],
      ["stock_in", 6],
    ]);
    const untracked = await call("POST", "stock/movements", { body: { id: randomUUID(), dishId: dish["Rice"], type: "stock_in", qty: 10 } });
    expect(untracked.status).toBe(422);
  });

  it("switches a channel on and off for a manager only, online only, audited and scoped to this store (KSR-07)", async () => {
    const channelOf = async (store: string, channel: string) =>
      (await db.selectFrom("store_channels").select("is_enabled").where("store_id", "=", store).where("channel", "=", channel).executeTakeFirstOrThrow()).is_enabled;
    const put = (channel: string, body: unknown, session?: string | null) => call("PUT", `store-config/channels/${channel}`, { body, session });
    // A second store of the merchant and a store of another merchant, both with a takeaway channel that must stay as it is.
    const sibling = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KS7", name: "Nostro Cafe KSR-07" }).returning("id").executeTakeFirstOrThrow()).id;
    const other = (await db.insertInto("merchants").values({ slug: "ksr07-lain", name: "Kopi KSR-07 Lain" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("merchant_settings").values({ merchant_id: other }).execute();
    const foreign = (await db.insertInto("stores").values({ merchant_id: other, code: "KS8", name: "Kopi Lain KSR-07" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("store_channels").values([sibling, foreign].map((store_id) => ({ store_id, channel: "takeaway", payment_timing: "pay_per_order" }))).execute();
    const auditRows = () =>
      db.selectFrom("settings_audit_log").selectAll().where("table_name", "=", "store_channels").where("device_id", "is not", null).orderBy("created_at").execute();
    const auditBefore = (await auditRows()).length;
    const version = data(await call("GET", "store-config")).version;

    // Permission matrix: the cashier has no store.write; no session at all is refused before the permission is read.
    expect((await put("takeaway", { isEnabled: false })).status).toBe(403);
    expect((await put("takeaway", { isEnabled: false }, null)).status).toBe(401);
    expect(await channelOf(STORE, "takeaway")).toBe(true);
    expect((await auditRows()).length).toBe(auditBefore);

    // Bad input is refused at the boundary.
    expect((await put("takeaway", {}, budi)).status).toBe(400);
    expect((await put("takeaway", { isEnabled: "ya" }, budi)).status).toBe(400);
    expect((await put("grabfood", { isEnabled: false }, budi)).status).toBe(400);
    // A channel this store does not have.
    expect((await put("delivery", { isEnabled: false }, budi)).status).toBe(422);

    // The manager switches it off: the config answers it, the version moves, one audit row names who and which device.
    const off = data(await put("takeaway", { isEnabled: false }, budi));
    expect(off.channels.find((c: { channel: string }) => c.channel === "takeaway").isEnabled).toBe(false);
    expect(off.version).toBeGreaterThan(version);
    expect(await channelOf(STORE, "takeaway")).toBe(false);
    // Guests of this store cannot order on it from the next order; the other channel is untouched.
    const refused = await call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [plain("Rice", 1)] } });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(await channelOf(STORE, "dine_in")).toBe(true);
    const rows = (await auditRows()).slice(auditBefore);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ merchant_id: MERCHANT, store_id: STORE, record_id: STORE, changed_by: user.budi.membershipId, changed_via: "console" });
    expect(rows[0].old_value).toEqual({ channel: "takeaway", isEnabled: true });
    expect(rows[0].new_value).toEqual({ channel: "takeaway", isEnabled: false });

    // Saying the same thing again changes and records nothing.
    const again = data(await put("takeaway", { isEnabled: false }, budi));
    expect(again.version).toBe(off.version);
    expect((await auditRows()).length).toBe(auditBefore + 1);

    // Other stores, of this merchant or another, are never touched.
    expect(await channelOf(sibling, "takeaway")).toBe(true);
    expect(await channelOf(foreign, "takeaway")).toBe(true);

    // Offline the device cannot switch a channel: the pushed command is rejected and nothing changes.
    const pushed = data(
      await call("POST", "sync/push", {
        now: at("14:00:00"),
        session: budi,
        body: {
          appVersion: "1.0.1",
          commands: [
            { commandId: randomUUID(), type: "store.channel", membershipId: user.budi.membershipId, deviceCreatedAt: "2026-09-26T13:55:00+07:00", payload: { channel: "takeaway", isEnabled: true } },
          ],
        },
      }),
    );
    expect(pushed.results[0].status).toBe("rejected");
    expect(await channelOf(STORE, "takeaway")).toBe(false);
    // The offline stretch below counts its own rejects and runs; this probe leaves none behind.
    await db.deleteFrom("device_sync_rejects").execute();
    await db.deleteFrom("device_sync_runs").execute();

    data(await put("takeaway", { isEnabled: true }, budi));
    expect(await channelOf(STORE, "takeaway")).toBe(true);
  });

  // ---------------------------------------------------------------- Store config and printing

  it("pauses online orders and marks a dish sold out, with an audit trail and a new config version", async () => {
    expect((await call("PATCH", "store-config", { body: { isPaused: true } })).status).toBe(403);
    const before = data(await call("GET", "store-config")).version;
    // A guest note left from a Studio pause does not come back with a Counter pause.
    await db
      .insertInto("store_settings")
      .values({ store_id: STORE, pause_message: "Catatan lama dari Studio" })
      .onConflict((oc) => oc.column("store_id").doUpdateSet({ pause_message: "Catatan lama dari Studio" }))
      .execute();
    const paused = data(await call("PATCH", "store-config", { session: budi, body: { isPaused: true, receiptFooter: "Terima kasih, sampai jumpa lagi." } }));
    expect(paused).toMatchObject({ isPaused: true, receiptFooter: "Terima kasih, sampai jumpa lagi." });
    expect(paused.version).toBeGreaterThan(before);
    expect((await db.selectFrom("store_settings").select("pause_message").where("store_id", "=", STORE).executeTakeFirstOrThrow()).pause_message).toBeNull();
    data(await call("PATCH", "store-config", { session: budi, body: { isPaused: false } }));

    const soldOut = data(await call("POST", `dishes/${dish["Chicken Mentai"]}/availability`, { body: { isAvailable: false } }));
    expect(soldOut.channels.sort()).toEqual(["dine_in", "takeaway"]);
    const refused = await call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [plain("Chicken Mentai", 1)] } });
    expect(refused.body.error?.code).toBe("unavailable");
    // Off on every channel of the store is "Habis" on the till, not "Tidak dijual" (#397).
    const menuDish = (snapshot: { menu: { dishes: { id: string; soldOut: boolean }[] } }) => snapshot.menu.dishes.find((d) => d.id === dish["Chicken Mentai"])!;
    expect(menuDish(data(await call("GET", "sync/pull"))).soldOut).toBe(true);
    data(await call("POST", `dishes/${dish["Chicken Mentai"]}/availability`, { body: { isAvailable: true } }));
    expect(menuDish(data(await call("GET", "sync/pull"))).soldOut).toBe(false);

    // The store's own "catatan per item" setting reaches the till, over the merchant's (#397).
    expect(data(await call("GET", "store-config")).allowItemNotes).toBe(true);
    await db
      .insertInto("store_settings")
      .values({ store_id: STORE, allow_item_notes: false })
      .onConflict((oc) => oc.column("store_id").doUpdateSet({ allow_item_notes: false }))
      .execute();
    expect(data(await call("GET", "store-config")).allowItemNotes).toBe(false);
    await db.updateTable("store_settings").set({ allow_item_notes: null }).where("store_id", "=", STORE).execute();

    const audit = await db.selectFrom("settings_audit_log").select(["table_name", "changed_via", "device_id"]).where("merchant_id", "=", MERCHANT).execute();
    expect(audit.filter((a) => a.table_name === "store_settings")).toHaveLength(2);
    expect(audit.filter((a) => a.table_name === "store_dish_prices")).toHaveLength(2);
    expect(audit.every((a) => a.changed_via === "console" && a.device_id)).toBe(true);
  });

  it("prints a table QR that opens Servana Order at that table, and tracks print status", async () => {
    const job = data(await call("POST", "print-jobs", { body: { kind: "table_qr", tableId: table["3"] } }));
    expect(job.document).toMatchObject({ kind: "table_qr", tableCode: "3", area: "Teras", url: "https://order.servana.test/order/nostro-cafe?t=dev-table-3" });
    expect(job.printer.name).toBe("Struk");

    const queued = data(await call("GET", "print-jobs"));
    expect(queued.find((j: { id: string }) => j.id === job.id)).toMatchObject({
      status: "queued",
      attempts: 0,
      printer: { driver: "escpos", connection: "bluetooth", opensDrawer: true },
    });

    // Paper ran out before anything printed: failed, and the next claim is attempt 2.
    const first = data(await call("POST", `print-jobs/${job.id}/claim`));
    expect(first).toMatchObject({ claimed: true, attempt: 1, job: { status: "printing" } });
    expect((await call("PATCH", `print-jobs/${job.id}`, { body: { attempt: 1, outcome: "failed" } })).status).toBe(400);
    expect(data(await call("PATCH", `print-jobs/${job.id}`, { body: { attempt: 1, outcome: "failed", errorCode: "paper_out", error: "CODE_ERR_EMPTY" } }))).toMatchObject({
      applied: true,
      job: { status: "failed", errorCode: "paper_out", error: "CODE_ERR_EMPTY" },
    });
    expect((await call("PATCH", `print-jobs/${job.id}`, { body: { attempt: 1, outcome: "failed", errorCode: "laser_jam" } })).status).toBe(400);
    const second = data(await call("POST", `print-jobs/${job.id}/claim`));
    expect(second).toMatchObject({ claimed: true, attempt: 2 });
    // A late report for attempt 1 changes nothing.
    expect(data(await call("PATCH", `print-jobs/${job.id}`, { body: { attempt: 1, outcome: "printed" } })).applied).toBe(false);
    const reportKey = randomUUID();
    const printed = data(await call("PATCH", `print-jobs/${job.id}`, { key: reportKey, body: { attempt: 2, outcome: "printed" } }));
    expect(printed).toMatchObject({ applied: true, job: { status: "printed", errorCode: null } });
    expect((await call("PATCH", `print-jobs/${job.id}`, { key: reportKey, body: { attempt: 2, outcome: "printed" } })).replayed).toBe(true);
    // Printed is final: no claim, no report, no decision changes it.
    expect(data(await call("POST", `print-jobs/${job.id}/claim`))).toMatchObject({ claimed: false, reason: "printed" });
    expect(data(await call("PATCH", `print-jobs/${job.id}`, { body: { attempt: 2, outcome: "failed", errorCode: "unknown" } })).applied).toBe(false);
    expect((await call("POST", `print-jobs/${job.id}/resolve`, { body: { outcome: "cancel" } })).status).toBe(409);
    expect(data(await call("GET", "print-jobs")).some((j: { id: string }) => j.id === job.id)).toBe(false);

    const reprint = data(await call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId, reprint: true } }));
    expect(reprint.document).toMatchObject({ reprint: true, footer: "Terima kasih, sampai jumpa lagi." });
    expect((await call("POST", "print-jobs", { body: { kind: "receipt" } })).status).toBe(400);
  });

  it("lets one device at a time print a shared printer's job and never reprints an unknown outcome by itself", async () => {
    const other = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-03", name: "Kasir bar" }, at("07:00:00"));
    const token = data(await call("POST", "devices/pair", { body: { pairingCode: other.pairingCode }, device: null, session: null })).deviceToken;
    const session = data(await call("POST", "auth/login", { device: token, session: null, body: { email: "budi@nostro.test", password: PASSWORD } })).sessionToken;
    const onOther = (method: string, route: string, opts: { body?: unknown; now?: Date } = {}) => call(method, route, { ...opts, device: token, session });

    // The bar printer is on the network, so both devices see its tickets; only one gets each.
    const tickets: { id: string; printer: { name: string } }[] = data(await call("POST", `orders/${takeawayId}/print-kitchen`, { body: { reprint: true } })).jobs;
    const ticket = tickets.find((j) => j.printer.name === "Bar")!;
    // The kitchen ticket from the same call is settled here, so no later test's spooler picks it up.
    for (const other of tickets.filter((j) => j.id !== ticket.id)) {
      data(await call("POST", `print-jobs/${other.id}/claim`));
      data(await call("PATCH", `print-jobs/${other.id}`, { body: { attempt: 1, outcome: "printed" } }));
    }
    expect(data(await onOther("GET", "print-jobs")).some((j: { id: string }) => j.id === ticket.id)).toBe(true);
    const [mine, theirs] = await Promise.all([call("POST", `print-jobs/${ticket.id}/claim`), onOther("POST", `print-jobs/${ticket.id}/claim`)]);
    const results = [data(mine), data(theirs)];
    expect(results.filter((r) => r.claimed)).toHaveLength(1);
    expect(results.find((r) => !r.claimed)).toMatchObject({ reason: "claimed_elsewhere" });
    const winner = data(mine).claimed ? call : onOther;
    const loser = data(mine).claimed ? onOther : call;
    // The other device cannot report on an attempt it does not hold.
    expect(data(await loser("PATCH", `print-jobs/${ticket.id}`, { body: { attempt: 1, outcome: "printed" } })).applied).toBe(false);

    // The winner goes quiet past the lease: nobody knows whether the ticket came out.
    const later = new Date(NOON.getTime() + 121_000);
    const listed = data(await loser("GET", "print-jobs", { now: later })).find((j: { id: string }) => j.id === ticket.id);
    expect(listed).toMatchObject({ status: "uncertain", errorCode: "timeout" });
    expect(data(await loser("POST", `print-jobs/${ticket.id}/claim`, { now: later }))).toMatchObject({ claimed: false, reason: "uncertain" });
    // Its late report still settles it, because nobody decided yet.
    expect(data(await winner("PATCH", `print-jobs/${ticket.id}`, { now: later, body: { attempt: 1, outcome: "printed" } }))).toMatchObject({
      applied: true,
      job: { status: "printed" },
    });

    // An uncertain receipt: the cashier says it did not come out, so it goes again marked as a copy.
    const receipt = data(await call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId } }));
    expect(receipt.document.reprint).toBe(false);
    data(await call("POST", `print-jobs/${receipt.id}/claim`));
    expect(data(await call("PATCH", `print-jobs/${receipt.id}`, { body: { attempt: 1, outcome: "uncertain", errorCode: "disconnected", error: "socket closed after 812 bytes" } })).job).toMatchObject({
      status: "uncertain",
      errorCode: "disconnected",
    });
    expect((await call("POST", `print-jobs/${receipt.id}/resolve`, { body: { outcome: "move", printerId: printer.kitchen } })).status).toBe(409);
    const again = data(await call("POST", `print-jobs/${receipt.id}/resolve`, { body: { outcome: "reprint" } }));
    expect(again).toMatchObject({ status: "queued", isReprint: true, attempts: 1, errorCode: null, document: { kind: "receipt", reprint: true } });
    const row = await db.selectFrom("print_jobs").select(["resolution", "resolved_by"]).where("id", "=", receipt.id).executeTakeFirstOrThrow();
    expect(row).toEqual({ resolution: "reprint", resolved_by: user.rina.membershipId });
    // The same device claiming a job it held without a report means it lost track mid-print.
    data(await call("POST", `print-jobs/${receipt.id}/claim`));
    expect(data(await call("POST", `print-jobs/${receipt.id}/claim`))).toMatchObject({ claimed: false, reason: "uncertain" });
    expect(data(await call("POST", `print-jobs/${receipt.id}/resolve`, { body: { outcome: "printed" } }))).toMatchObject({ status: "printed" });

    // A failed job can move to another printer that prints its kind; a waiting one can be cancelled.
    const both = randomUUID();
    data(await call("PUT", `printers/${both}`, {
      session: budi,
      body: { name: "Kasir + dapur", role: "receipt_kitchen", driver: "escpos", connection: "lan", address: "192.168.1.33:9100", paperWidthMm: 80, copies: 1, isActive: true, onThisDevice: false },
    }));
    const bill = data(await call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId, reprint: true } }));
    data(await call("POST", `print-jobs/${bill.id}/claim`));
    data(await call("PATCH", `print-jobs/${bill.id}`, { body: { attempt: 1, outcome: "failed", errorCode: "unsupported" } }));
    const wrong = await call("POST", `print-jobs/${bill.id}/resolve`, { body: { outcome: "move", printerId: printer.kitchen } });
    expect(wrong.body.error).toMatchObject({ code: "invalid_input", details: { reason: "role" } });
    expect(data(await call("POST", `print-jobs/${bill.id}/resolve`, { body: { outcome: "move", printerId: both } }))).toMatchObject({
      status: "queued",
      printer: { name: "Kasir + dapur" },
      isReprint: true,
    });
    expect(data(await call("POST", `print-jobs/${bill.id}/resolve`, { body: { outcome: "cancel" } })).status).toBe("cancelled");
    expect(data(await call("POST", `print-jobs/${bill.id}/claim`))).toMatchObject({ claimed: false, reason: "cancelled" });

    // A Bluetooth printer belongs to the device it is paired with.
    const held = data(await call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId, reprint: true } }));
    expect(data(await onOther("GET", "print-jobs")).some((j: { id: string }) => j.id === held.id)).toBe(false);
    const refused = await onOther("POST", `print-jobs/${held.id}/claim`);
    expect(refused.status).toBe(422);
    expect(refused.body.error?.details).toMatchObject({ reason: "printer_elsewhere" });
    data(await call("POST", `print-jobs/${held.id}/resolve`, { body: { outcome: "cancel" } }));
    await db.deleteFrom("print_jobs").where("printer_id", "=", both).execute();
    await db.deleteFrom("printers").where("id", "=", both).execute();
  });

  it("never queues the same paper twice: double taps, two tills at once and repeated kitchen requests", async () => {
    // Two requests for the same receipt copy at the same moment (a double tap, or two tills): one job.
    const [a, b] = await Promise.all([
      call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId, reprint: true } }),
      call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId, reprint: true } }),
    ]);
    expect(data(a).id).toBe(data(b).id);
    // Asked again while it is still waiting: still that one job.
    expect(data(await call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId, reprint: true } })).id).toBe(data(a).id);
    // Once it printed, a new request is a new copy.
    data(await call("POST", `print-jobs/${data(a).id}/claim`));
    data(await call("PATCH", `print-jobs/${data(a).id}`, { body: { attempt: 1, outcome: "printed" } }));
    const next = data(await call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId, reprint: true } }));
    expect(next.id).not.toBe(data(a).id);
    data(await call("POST", `print-jobs/${next.id}/resolve`, { body: { outcome: "cancel" } }));

    // The same for a table's QR and a table bill.
    const qr = await Promise.all([1, 2, 3].map(() => call("POST", "print-jobs", { body: { kind: "table_qr", tableId: table["3"] } })));
    expect(new Set(qr.map((r) => data(r).id)).size).toBe(1);
    data(await call("POST", `print-jobs/${data(qr[0]).id}/resolve`, { body: { outcome: "cancel" } }));
    const bills = await Promise.all([1, 2].map(() => call("POST", "print-jobs", { body: { kind: "bill", tableSessionId: sessionId, reprint: true } })));
    expect(data(bills[0]).id).toBe(data(bills[1]).id);
    data(await call("POST", `print-jobs/${data(bills[0]).id}/resolve`, { body: { outcome: "cancel" } }));

    // Kitchen tickets: the items of an order go to the kitchen once, however often it is asked.
    const again = await Promise.all([1, 2].map(() => call("POST", `orders/${takeawayId}/print-kitchen`, { body: {} })));
    expect(again.flatMap((r) => data(r).jobs)).toHaveLength(0);
  });

  it("prints the receipt with the merchant's own template and photo", async () => {
    // One-colour photo, 16 dots wide, as Studio's template editor stores it.
    const photo = await db
      .insertInto("receipt_images")
      .values({ merchant_id: MERCHANT, source: "upload", width: 16, height: 2, raster: Buffer.from([0xff, 0x00, 0x0f, 0xf0]) })
      .returning("id")
      .executeTakeFirstOrThrow();
    const blocks = [
      { id: "photo", type: "image", source: "upload", imageId: photo.id, width: "full" },
      { id: "hi", type: "text", text: "Terima kasih, {{customer_name}}!\nMeja {{table}}", align: "center", size: "small", bold: false },
      { id: "items", type: "items", size: "normal", showOptions: false, showNotes: true },
      { id: "totals", type: "totals", totalSize: "large" },
    ];
    await db.insertInto("receipt_templates").values({ merchant_id: MERCHANT, blocks: JSON.stringify(blocks) }).execute();
    const receipt = data(await call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId, reprint: true } }));
    expect(receipt.document.template).toEqual([
      { ...blocks[0], imageId: photo.id, raster: { width: 16, height: 2, data: Buffer.from([0xff, 0x00, 0x0f, 0xf0]).toString("base64") } },
      ...blocks.slice(1),
    ]);
    // The document carries the design, so the job prints the same on any device, and on a reprint later.
    const job = await db.selectFrom("print_jobs").select("document").where("id", "=", receipt.id).executeTakeFirstOrThrow();
    expect((job.document as { template: unknown[] }).template).toHaveLength(4);
    data(await call("POST", `print-jobs/${receipt.id}/resolve`, { body: { outcome: "cancel" } }));
    await db.deleteFrom("receipt_templates").where("merchant_id", "=", MERCHANT).execute();
    await db.deleteFrom("receipt_images").where("merchant_id", "=", MERCHANT).execute();
  });

  it("lets one printer print the customer receipt and the kitchen tickets", async () => {
    const both = randomUUID();
    const body = { name: "Kasir + dapur", role: "receipt_kitchen", driver: "epson", connection: "lan", address: "192.168.1.34:9100", paperWidthMm: 80, copies: 1, isActive: true, onThisDevice: false, opensDrawer: true };
    expect(data(await call("PUT", `printers/${both}`, { session: budi, body }))).toMatchObject({ role: "receipt_kitchen", opensDrawer: true });
    data(await call("PUT", `printers/${both}/routes`, { session: budi, body: { categoryIds: [category["Cold · Specialties"]], dishIds: [] } }));

    // Cold drinks now go to this printer instead of the bar; the receipt goes to it when named.
    const jobs = data(await call("POST", `orders/${takeawayId}/print-kitchen`, { body: { reprint: true } })).jobs as { type: string; printer: { name: string } }[];
    expect(jobs.map((j) => j.printer.name)).toContain("Kasir + dapur");
    const receipt = data(await call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId, reprint: true, printerId: both } }));
    expect(receipt).toMatchObject({ type: "receipt", printer: { name: "Kasir + dapur" } });
    // A kitchen-only printer does not take the receipt.
    expect((await call("POST", "print-jobs", { body: { kind: "receipt", orderId: takeawayId, reprint: true, printerId: printer.kitchen } })).status).toBe(422);

    // Switched to receipts only, it keeps the drawer and loses its kitchen routes.
    data(await call("PUT", `printers/${both}`, { session: budi, body: { ...body, role: "receipt" } }));
    expect(await db.selectFrom("print_routes").select("printer_id").where("printer_id", "=", both).execute()).toEqual([]);
    expect((await call("PUT", `printers/${both}/routes`, { session: budi, body: { categoryIds: [], dishIds: [] } })).status).toBe(422);
    await db.deleteFrom("print_jobs").where("printer_id", "=", both).execute();
    await db.deleteFrom("printers").where("id", "=", both).execute();
  });

  it("checks that a printer's driver can use its connection", async () => {
    let tried = 0;
    // Each try gets its own name: two active printers of a store may not share one.
    const save = (body: Record<string, unknown>) =>
      call("PUT", `printers/${randomUUID()}`, {
        session: budi,
        body: { name: `Tes ${++tried}`, role: "receipt", paperWidthMm: 58, copies: 1, isActive: true, onThisDevice: true, ...body },
      });
    expect((await save({ driver: "sunmi", connection: "lan", address: "10.0.0.2:9100" })).body.error).toMatchObject({ code: "invalid_input", details: { field: "connection" } });
    expect((await save({ driver: "escpos", connection: "sunmi_builtin" })).status).toBe(400);
    expect((await save({ driver: "star", connection: "bluetooth", address: "00:11:62:AA:BB:CC", role: "kitchen", opensDrawer: true })).body.error?.details).toMatchObject({
      field: "opensDrawer",
    });
    expect((await save({ driver: "epson", connection: "zigbee" })).status).toBe(400);
    const sunmi = data(await save({ driver: "sunmi", connection: "sunmi_builtin", opensDrawer: true }));
    expect(sunmi).toMatchObject({ driver: "sunmi", connection: "sunmi_builtin", opensDrawer: true });
    const imin = data(await save({ driver: "imin", connection: "imin_builtin" }));
    expect(imin).toMatchObject({ driver: "imin", opensDrawer: false });
    await db.deleteFrom("printers").where("id", "in", [sunmi.id, imin.id]).execute();

    // Studio and Counter share the rules, so both store the same address and drop routes the same way.
    const lower = data(await save({ driver: "escpos", connection: "bluetooth", address: "66-22-b3-10-4c-09" }));
    expect(lower.address).toBe("66:22:B3:10:4C:09");
    expect((await save({ driver: "escpos", connection: "lan", address: "http://10.0.0.2", onThisDevice: false })).body.error?.details).toMatchObject({ field: "address" });
    const kitchenId = randomUUID();
    const kitchenBody = { name: "Dapur 2", role: "kitchen", driver: "epson", connection: "lan", address: "192.168.1.40:9100", paperWidthMm: 80, copies: 1, isActive: true, onThisDevice: false };
    data(await call("PUT", `printers/${kitchenId}`, { session: budi, body: kitchenBody }));
    data(await call("PUT", `printers/${kitchenId}/routes`, { session: budi, body: { categoryIds: [category["Cold · Specialties"]], dishIds: [] } }));
    data(await call("PUT", `printers/${kitchenId}`, { session: budi, body: { ...kitchenBody, role: "label" } }));
    expect(await db.selectFrom("print_routes").select("printer_id").where("printer_id", "=", kitchenId).execute()).toEqual([]);
    expect((await call("PUT", `printers/${kitchenId}/routes`, { session: budi, body: { categoryIds: [], dishIds: [] } })).status).toBe(422);
    await db.deleteFrom("printers").where("id", "in", [lower.id, kitchenId]).execute();
  });

  // ---------------------------------------------------------------- Offline

  it("replays an offline stretch in order, once, keeping the prices the device charged", async () => {
    // While the device was offline, the takeaway price of Chicken Mentai went up.
    await db.insertInto("store_dish_prices").values({ store_id: STORE, dish_id: dish["Chicken Mentai"], channel: "takeaway", price: 32_000 })
      .onConflict((oc) => oc.columns(["store_id", "dish_id", "channel"]).doUpdateSet({ price: 32_000 })).execute();

    // Chicken Mentai has a recipe, so the replayed sale is seen taking its ingredients (ADR-051).
    await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: dish["Chicken Mentai"], ingredient_id: pasta, qty_milli: 50_000 }).execute();
    const offlineOrder = randomUUID();
    const itemId = randomUUID();
    const rinaCmd = (type: string, time: string, payload: unknown) => ({
      commandId: randomUUID(),
      type,
      membershipId: user.rina.membershipId,
      deviceCreatedAt: `${DAY}T${time}+07:00`,
      payload,
    });
    const commands = [
      rinaCmd("order.create", "13:00:00", {
        id: offlineOrder,
        channel: "takeaway",
        items: [{ id: itemId, dishId: dish["Chicken Mentai"], qty: 1, unitPrice: 30_000 }],
        offline: {
          orderSeq: 1,
          charges: [{ type: "tax", code: "pb1", name: "PB1 10%", sequence: 2, base: "running_total", rate: "10.000", baseAmount: 30_000, amount: 3_000, isInclusive: false }],
          roundingAmount: 0,
          grandTotal: 33_000,
        },
      }),
      rinaCmd("payment.create", "13:01:00", { id: randomUUID(), orderId: offlineOrder, method: "cash_at_counter", amount: 33_000, tendered: 50_000 }),
      rinaCmd("kitchen.update", "13:10:00", { itemIds: [itemId], status: "served" }),
      rinaCmd("print.record", "13:00:05", { id: randomUUID(), printerId: printer.receipt, type: "receipt", orderId: offlineOrder, isReprint: false, status: "printed" }),
      // Refused: totals that do not add up.
      rinaCmd("order.create", "13:20:00", {
        id: randomUUID(),
        channel: "takeaway",
        items: [{ id: randomUUID(), dishId: dish["Rice"], qty: 1, unitPrice: 5_000 }],
        offline: { orderSeq: 2, charges: [], roundingAmount: 0, grandTotal: 1_000 },
      }),
      // Refused: a cashier who never signed in on this device.
      { ...rinaCmd("cash_movement.create", "13:30:00", { id: randomUUID(), type: "cash_in", amount: 10_000, reason: "Tes" }), membershipId: user.dewi.membershipId },
      // Refused: the device clock is a day ahead.
      rinaCmd("cash_movement.create", "13:30:00", { id: randomUUID(), type: "cash_in", amount: 10_000, reason: "Tes" }),
      // Refused: changing store settings needs a connection.
      rinaCmd("store.update", "13:40:00", { isPaused: true }),
    ];
    commands[6].deviceCreatedAt = "2026-09-27T13:30:00+07:00";

    const pushed = data(await call("POST", "sync/push", { now: at("14:00:00"), body: { appVersion: "1.0.1", commands } }));
    expect(pushed.status).toBe("partial");
    expect(pushed.results.map((r: { status: string }) => r.status)).toEqual(["applied", "applied", "applied", "applied", "rejected", "rejected", "rejected", "rejected"]);
    expect(pushed.results[4].error.message).toContain("tidak cocok");
    expect(pushed.results[5].error.code).toBe("forbidden");
    expect(pushed.results[6].error.message).toContain("Jam perangkat");

    const order = data(await call("GET", `orders/${offlineOrder}`, { now: at("14:00:00") }));
    expect(order).toMatchObject({
      orderNo: "POS-01-0001",
      grandTotal: 33_000,
      paymentStatus: "paid",
      status: "completed",
      offline: true,
      // The server would have charged 32.000 + 3.200.
      offlinePriceDiff: 2_200,
    });
    const stored = await db.selectFrom("orders").select(["device_created_at", "synced_at", "placed_at"]).where("id", "=", offlineOrder).executeTakeFirstOrThrow();
    expect(stored.placed_at.toISOString()).toBe(at("13:00:00").toISOString());
    expect(stored.synced_at?.toISOString()).toBe(at("14:00:00").toISOString());

    // The device lost the answer and sends everything again: nothing is applied twice.
    const again = data(await call("POST", "sync/push", { now: at("14:05:00"), body: { commands: commands.slice(0, 4) } }));
    expect(again.results.map((r: { status: string }) => r.status)).toEqual(["replayed", "replayed", "replayed", "replayed"]);
    expect(await db.selectFrom("payments").select("id").where("order_id", "=", offlineOrder).execute()).toHaveLength(1);
    // The offline sale took its ingredients when it was replayed, once (50 g at Rp30 per g).
    expect(await pastaMoves(offlineOrder)).toEqual([{ type: "sale", qty_milli: "-50000", value: "-1500" }]);

    const rejects = data(await call("GET", "sync/rejects"));
    expect(rejects).toHaveLength(4);
    expect(rejects[0]).toMatchObject({ table: "orders" });
    expect(rejects[0].payload.type).toBe("order.create");
    const runs = await db.selectFrom("device_sync_runs").select(["direction", "status", "records_received", "records_applied", "records_rejected"]).where("direction", "=", "push").orderBy("started_at").execute();
    expect(runs).toEqual([
      { direction: "push", status: "partial", records_received: 8, records_applied: 4, records_rejected: 4 },
      { direction: "push", status: "succeeded", records_received: 4, records_applied: 0, records_rejected: 0 },
    ]);
  });

  it("keeps an online-only total check out of offline orders", async () => {
    const online = await call("POST", "orders", {
      body: { id: randomUUID(), channel: "takeaway", items: [plain("Rice", 1)], offline: { orderSeq: 5, charges: [], roundingAmount: 0, grandTotal: 5_000 } },
    });
    expect(online.status).toBe(400);
  });

  // ---------------------------------------------------------------- Close the shift and the day

  it("closes the shift with the counted drawer", async () => {
    const closed = data(await call("POST", `shifts/${shiftId}/close`, { now: at("22:00:00"), body: { countedCash: 378_000, print: true } }));
    // 345.700 + offline cash 33.000 = 378.700 expected.
    expect(closed.shift).toMatchObject({ status: "closed", expectedCash: 378_700, countedCash: 378_000, cashDifference: -700 });
    expect(closed.printJob.document.kind).toBe("shift_report");
    expect((await call("POST", `shifts/${shiftId}/close`, { body: { countedCash: 1 } })).status).toBe(409);
    expect(data(await call("GET", "shifts/current"))).toBeNull();
  });

  it("shows the day before closing without saving it, then closes it as a report that cannot change", async () => {
    const preview = data(await call("GET", `reports/day?date=${DAY}`, { now: at("22:05:00") }));
    expect(preview).toMatchObject({ preview: true, id: null });
    expect(await db.selectFrom("daily_closings").select("id").execute()).toHaveLength(0);

    expect((await call("POST", "day-closings", { now: at("22:10:00"), body: { businessDate: DAY } })).status).toBe(403);
    const report = data(await call("POST", "day-closings", { session: budi, now: at("22:10:00"), body: { businessDate: DAY, note: "Tutup normal" } }));
    expect(report).toMatchObject({
      version: 1,
      businessDate: DAY,
      closedBy: "Budi Supervisor",
      closedVia: "console",
      // Takeaway A001, table rounds A003 and A004, the offline order. A002 was cancelled.
      orderCount: 4,
      cancelledOrderCount: 1,
      netSales: 129_800 + 57_800 + 23_100 + 33_000,
      paidTotal: 129_800 + 80_900 + 33_000,
      discountTotal: 10_500,
      voidItemCount: 1,
      voidAmount: 45_000,
      shiftCount: 1,
      openShiftCount: 0,
      cashExpected: 378_700,
      cashCounted: 378_000,
      cashDifference: -700,
      openShiftCashExpected: 0,
    });
    expect(report.payments).toEqual([
      { method: "cash_at_counter", name: "Tunai", count: 3, amount: 153_700, feeAmount: 0, refundAmount: 0 },
      { method: "edc_debit", name: "Kartu debit (EDC)", count: 2, amount: 90_000, feeAmount: 0, refundAmount: 0 },
    ]);
    expect(report.channels).toEqual([
      { channel: "dine_in", source: "console", orderCount: 2, netSales: 80_900 },
      { channel: "takeaway", source: "console", orderCount: 2, netSales: 162_800 },
    ]);
    expect(report.cashiers.find((c: { name: string }) => c.name === "Rina Kasir")).toMatchObject({ orderCount: 4, paymentTotal: 243_700 });
    expect(preview.netSales).toBe(report.netSales);

    const latest = data(await call("GET", `day-closings/${DAY}`));
    expect(latest.id).toBe(report.id);
    await expect(sql`UPDATE daily_closings SET note = 'x'`.execute(db)).rejects.toThrow(/closed report/);
  });

  it("refuses to close a day with a shift still open unless asked, and closes again as a new version", async () => {
    data(await call("POST", "shifts", { now: at("22:30:00"), body: { id: randomUUID(), openingCash: 100_000 } }));
    const blocked = await call("POST", "day-closings", { session: budi, now: at("22:40:00"), body: {} });
    expect(blocked.body.error?.details).toMatchObject({ reason: "open_shifts", openShifts: 1 });
    const second = data(await call("POST", "day-closings", { session: budi, now: at("22:40:00"), body: { allowOpenShifts: true } }));
    // The open shift's drawer is reported on its own, so the counted difference stays -700.
    expect(second).toMatchObject({ version: 2, openShiftCount: 1, netSales: 243_700, openShiftCashExpected: 100_000, cashDifference: -700 });
    expect(data(await call("GET", `day-closings/${DAY}`)).version).toBe(2);
    expect((await call("POST", "day-closings", { session: budi, now: at("22:40:00"), body: { businessDate: "2026-09-30" } })).status).toBe(422);
  });

  // ---------------------------------------------------------------- Isolation and sign-out

  it("keeps each merchant's data to its own devices", async () => {
    const other = await db.insertInto("merchants").values({ name: "Kopi Lain", slug: "kopi-lain" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("merchant_settings").values({ merchant_id: other.id }).execute();
    const store = await db.insertInto("stores").values({ merchant_id: other.id, code: "S1", name: "Kopi Lain Pusat" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: other.id, name: "Owner", is_system: true }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("role_permissions").values({ role_id: role.id, permission_code: "counter.access" }).execute();
    const u = await db.selectFrom("users").select("id").where("email", "=", "budi@nostro.test").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: u.id, merchant_id: other.id, role_id: role.id, status: "active" }).execute();

    const device = await registerCounterDevice(db, { merchantId: other.id, storeId: store.id, code: "POS-01", name: "Kasir" }, at("07:00:00"));
    const token = data(await call("POST", "devices/pair", { body: { pairingCode: device.pairingCode }, device: null, session: null })).deviceToken;
    const session = data(await call("POST", "auth/login", { device: token, session: null, body: { email: "budi@nostro.test", password: PASSWORD } })).sessionToken;

    expect((await call("GET", `orders/${takeawayId}`, { device: token, session })).status).toBe(404);
    expect(data(await call("GET", "orders?scope=today", { device: token, session }))).toEqual([]);
    expect(data(await call("GET", "tables", { device: token, session }))).toEqual([]);
    expect((await call("GET", `table-sessions/${sessionId}`, { device: token, session })).status).toBe(404);
    expect((await call("POST", `dishes/${dish["Rice"]}/availability`, { device: token, session, body: { isAvailable: false } })).status).toBe(403);
    await expect(registerCounterDevice(db, { merchantId: other.id, storeId: STORE, code: "X", name: "X" })).rejects.toThrow("Toko tidak ditemukan.");
  });

  it("lists today's orders and signs out", async () => {
    const today = data(await call("GET", `orders?scope=today&date=${DAY}`, { now: at("23:00:00") }));
    expect(today.map((o: { orderNo: string }) => o.orderNo).sort()).toEqual(["A001", "A002", "A003", "A004", "POS-01-0001"]);
    const open = data(await call("GET", "orders", { now: at("23:00:00") }));
    // Paid table rounds are ready to serve; nothing else is waiting.
    expect(open.map((o: { orderNo: string }) => o.orderNo).sort()).toEqual(["A003", "A004"]);

    data(await call("POST", "auth/logout", { body: {} }));
    expect((await call("GET", "me")).status).toBe(401);
  });
  // ---------------------------------------------------------------- Races, cancellations, offline tables

  describe("after the day was closed (a late shift is open)", () => {
    const late = at("23:10:00");
    const as = (method: string, route: string, opts: Parameters<typeof call>[2] = {}) => call(method, route, { session: budi, now: late, ...opts });

    it("takes one of two payments for the same order sent at the same moment", async () => {
      const id = randomUUID();
      const order = data(await as("POST", "orders", { body: { id, channel: "takeaway", items: [plain("Rice", 1)], printKitchen: false } })).order;
      expect(order.grandTotal).toBe(5_500);
      const pay = () => as("POST", "payments", { body: { id: randomUUID(), orderId: id, method: "cash_at_counter", amount: 5_500 } });
      const results = await Promise.all([pay(), pay()]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await db.selectFrom("payments").select("id").where("order_id", "=", id).execute()).toHaveLength(1);
    });

    it("keeps each payment inside the range the store set for its method, except the one that clears the bill", async () => {
      const id = randomUUID();
      expect(data(await as("POST", "orders", { body: { id, channel: "takeaway", items: [plain("Rice", 2)], printKitchen: false } })).order.grandTotal).toBe(11_000);
      const methods = await db.selectFrom("merchant_payment_methods").select(["id", "payment_method_code"]).where("merchant_id", "=", MERCHANT).execute();
      await db
        .insertInto("store_payment_methods")
        .values(methods.map((m) => ({ store_id: STORE, merchant_payment_method_id: m.id, is_enabled: true, ...(m.payment_method_code === "edc_debit" ? { min_amount: 10_000 } : {}) })))
        .execute();
      try {
        const small = await as("POST", "payments", { body: { id: randomUUID(), orderId: id, method: "edc_debit", amount: 5_500, referenceNo: "APV1" } });
        expect(small.status).toBe(422);
        expect(small.body.error?.message).toBe("Pembayaran dengan metode ini minimal Rp10.000.");
        expect((await as("POST", "payments", { body: { id: randomUUID(), orderId: id, method: "cash_at_counter", amount: 5_500 } })).status).toBe(200);
        // The last 5,500 is below the card minimum but clears the bill, so the card may take it.
        const last = await as("POST", "payments", { body: { id: randomUUID(), orderId: id, method: "edc_debit", amount: 5_500, referenceNo: "APV2" } });
        expect(last.status).toBe(200);
        expect(data(last).order).toMatchObject({ outstanding: 0 });
      } finally {
        await db.deleteFrom("store_payment_methods").where("store_id", "=", STORE).execute();
      }
    });

    it("applies one of two copies of the same request sent at the same moment", async () => {
      const key = randomUUID();
      const body = { id: randomUUID(), channel: "takeaway", items: [plain("Rice", 2)], printKitchen: false };
      const results = await Promise.all([as("POST", "orders", { key, body }), as("POST", "orders", { key, body })]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(results.filter((r) => r.replayed)).toHaveLength(1);
      expect(results[0].body.data.order.orderNo).toBe(results[1].body.data.order.orderNo);
    });

    it("prints what Studio set for the store: no takeaway receipt, a shift report without sales (#122)", async () => {
      const setPrinting = (values: { print_takeaway_receipt: boolean | null; print_shift_sales: boolean | null }) =>
        db.insertInto("store_settings").values({ store_id: STORE, ...values }).onConflict((oc) => oc.column("store_id").doUpdateSet(values)).execute();
      const payFor = async (id: string, total: number) =>
        data(await as("POST", "payments", { body: { id: randomUUID(), orderId: id, method: "cash_at_counter", amount: total, tendered: total, printReceipt: true } }));
      const receiptJobs = (orderId: string) => db.selectFrom("print_jobs").select("id").where("order_id", "=", orderId).where("type", "=", "receipt").execute();

      // The merchant default (on) reaches Counter until the store sets its own value.
      expect(data(await as("GET", "store-config")).printing).toEqual({ takeawayReceipt: true, shiftSalesInfo: true, tableChecker: false, soldOutNotice: false });
      await setPrinting({ print_takeaway_receipt: false, print_shift_sales: false });
      try {
        expect(data(await as("GET", "store-config")).printing).toEqual({ takeawayReceipt: false, shiftSalesInfo: false, tableChecker: false, soldOutNotice: false });

        const takeaway = randomUUID();
        const order = data(await as("POST", "orders", { body: { id: takeaway, channel: "takeaway", items: [plain("Rice", 1)], printKitchen: false } })).order;
        const paid = await payFor(takeaway, order.grandTotal);
        expect(paid.order).toMatchObject({ paymentStatus: "paid", outstanding: 0 });
        expect(paid).toMatchObject({ printJob: null, printError: null, printSkipped: "takeaway_receipt_off" });
        expect(await receiptJobs(takeaway)).toHaveLength(0);
        // Asked for by a person, the receipt still prints.
        expect(data(await as("POST", "print-jobs", { body: { kind: "receipt", orderId: takeaway, reprint: true } })).document).toMatchObject({ kind: "receipt", orderNo: order.orderNo });

        const shift = data(await as("GET", "shifts/current"));
        const report = data(await as("POST", "print-jobs", { body: { kind: "shift_report", shiftId: shift.id } }));
        expect(report.document).toMatchObject({ kind: "shift_report", salesInfo: false, shift: { id: shift.id } });

        // Back to the merchant default: the next takeaway receipt prints with the payment.
        await setPrinting({ print_takeaway_receipt: null, print_shift_sales: null });
        const next = randomUUID();
        const nextOrder = data(await as("POST", "orders", { body: { id: next, channel: "takeaway", items: [plain("Rice", 1)], printKitchen: false } })).order;
        const printed = await payFor(next, nextOrder.grandTotal);
        expect(printed.printSkipped).toBeUndefined();
        expect(printed.printJob.document).toMatchObject({ kind: "receipt", orderNo: nextOrder.orderNo });
        expect(await receiptJobs(next)).toHaveLength(1);
        // A discounted order in the shift, so the paper always has a Diskon line to place (#512).
        const discounted = randomUUID();
        const discountedOrder = data(await as("POST", "orders", { body: { id: discounted, channel: "takeaway", items: [plain("Rice", 1)], printKitchen: false } })).order;
        await db.updateTable("orders").set({ discount_total: 1_000, grand_total: discountedOrder.grandTotal - 1_000 }).where("id", "=", discounted).execute();
        await payFor(discounted, discountedOrder.grandTotal - 1_000);
        const withSales = data(await as("POST", "print-jobs", { body: { kind: "shift_report", shiftId: shift.id } })).document;
        expect(withSales).not.toHaveProperty("salesInfo");
        // The paper is printed from the job's own document, built from the real shift summary: its sales
        // lines add up to bersih and print in the day sheet's order (#451, review 5577507920 of #499).
        const figures = withSales.shift;
        expect(figures.grossSales - figures.discountTotal + figures.chargeTotal + figures.roundingTotal).toBe(figures.salesTotal);
        const paper = renderText(layoutDocument(withSales, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
        const line = (label: string) => paper.search(new RegExp(`^${label}\\s`, "m"));
        expect(paper).toMatch(new RegExp(`Penjualan kotor\\s+${formatRupiah(figures.grossSales).replace(/\./g, "\\.")}\\n`));
        expect(paper).toMatch(new RegExp(`Penjualan bersih\\s+${formatRupiah(figures.salesTotal).replace(/\./g, "\\.")}\\n`));
        expect(line("Penjualan kotor")).toBeLessThan(line("Penjualan bersih"));
        expect(figures.discountTotal).toBeGreaterThanOrEqual(1_000);
        expect(line("Diskon")).toBeGreaterThan(line("Penjualan kotor"));
        expect(line("Diskon")).toBeLessThan(line("Penjualan bersih"));
      } finally {
        await setPrinting({ print_takeaway_receipt: null, print_shift_sales: null });
      }
    });

    it("prints one Table Checker per table order and a notice when a dish sells out, only when Studio says so (#122)", async () => {
      const setPrinting = (values: { print_table_checker: boolean | null; print_sold_out: boolean | null }) =>
        db.insertInto("store_settings").values({ store_id: STORE, ...values }).onConflict((oc) => oc.column("store_id").doUpdateSet(values)).execute();
      // Requests share one fixed clock here, so the original and its reprint can tie on created_at.
      const checkers = (orderId: string) =>
        db.selectFrom("print_jobs").select(["is_reprint"]).where("order_id", "=", orderId).where("type", "=", "table_checker").orderBy("created_at").orderBy("is_reprint").execute();
      const notices = () => db.selectFrom("print_jobs").select("id").where("store_id", "=", STORE).where("type", "=", "availability_notice").execute();
      const types = (jobs: { type: string }[]) => jobs.map((j) => j.type);
      const session = randomUUID();
      data(await as("POST", "table-sessions", { body: { id: session, tableId: table["3"] } }));
      const orders: string[] = [];
      const order = async (body: Record<string, unknown>) => {
        const id = randomUUID();
        orders.push(id);
        return { id, ...data(await as("POST", "orders", { body: { id, ...body } })) };
      };

      // Off by default: existing stores print what they printed before.
      expect(data(await as("GET", "store-config")).printing).toMatchObject({ tableChecker: false, soldOutNotice: false });
      const before = await order({ channel: "dine_in", tableSessionId: session, items: [plain("Rice", 1)] });
      expect(types(before.printJobs)).toEqual(["kitchen_ticket"]);
      expect(await checkers(before.id)).toHaveLength(0);
      expect(data(await as("POST", `dishes/${dish["Rice"]}/availability`, { body: { isAvailable: false } })).printJobs).toEqual([]);
      data(await as("POST", `dishes/${dish["Rice"]}/availability`, { body: { isAvailable: true } }));
      expect(await notices()).toHaveLength(0);

      await setPrinting({ print_table_checker: true, print_sold_out: true });
      try {
        const round = await order({ channel: "dine_in", tableSessionId: session, items: [plain("Rice", 2)], notes: "Tanpa sambal" });
        const checker = round.printJobs.find((j: { type: string }) => j.type === "table_checker");
        expect(checker.printer.name).toBe("Struk");
        expect(checker.document).toEqual({
          kind: "table_checker",
          reprint: false,
          orderNo: round.order.orderNo,
          queueNumber: round.order.queueNumber,
          tableCode: "3",
          customerName: null,
          placedAt: expect.any(String),
          orderNote: "Tanpa sambal",
          items: [{ qty: 2, name: "Rice", note: null, options: [] }],
        });
        // Sent to the kitchen again: nothing new prints, and the order keeps its one checker.
        expect(data(await as("POST", `orders/${round.id}/print-kitchen`, { body: {} })).jobs).toEqual([]);
        expect(await checkers(round.id)).toEqual([{ is_reprint: false }]);
        // A person can print it again from the Orders screen.
        const reprint = data(await as("POST", "print-jobs", { body: { kind: "table_checker", orderId: round.id, reprint: true } }));
        expect(reprint.document).toMatchObject({ kind: "table_checker", reprint: true, tableCode: "3" });
        expect(await checkers(round.id)).toEqual([{ is_reprint: false }, { is_reprint: true }]);
        // A takeaway order has no table.
        const takeaway = await order({ channel: "takeaway", items: [plain("Rice", 1)], printKitchen: false });
        expect((await as("POST", "print-jobs", { body: { kind: "table_checker", orderId: takeaway.id } })).body.error?.details).toMatchObject({ reason: "no_table" });

        // Sold out: a notice for each kitchen printer, then nothing while it stays sold out.
        const soldOut = data(await as("POST", `dishes/${dish["Rice"]}/availability`, { body: { isAvailable: false } }));
        expect(soldOut.printJobs.map((j: { printer: { name: string } }) => j.printer.name).sort()).toEqual(["Bar", "Dapur"]);
        expect(soldOut.printJobs[0].document).toEqual({
          kind: "availability_notice",
          available: false,
          dishName: "Rice",
          storeName: "Nostro Cafe Tebet",
          channels: null,
          changedAt: late.toISOString(),
          changedBy: "Budi Supervisor",
          via: "counter",
        });
        expect(data(await as("POST", `dishes/${dish["Rice"]}/availability`, { body: { isAvailable: false } })).printJobs).toEqual([]);
        // Back on one channel only: the notice names it.
        const takeawayBack = data(await as("POST", `dishes/${dish["Rice"]}/availability`, { body: { isAvailable: true, channels: ["takeaway"] } }));
        expect(takeawayBack.printJobs[0].document).toMatchObject({ available: true, channels: ["takeaway"] });
        const allBack = data(await as("POST", `dishes/${dish["Rice"]}/availability`, { body: { isAvailable: true } }));
        expect(allBack.printJobs.map((j: { document: { channels: string[] | null } }) => j.document.channels)).toEqual([["dine_in"], ["dine_in"]]);
        expect(await notices()).toHaveLength(6);

        // Two devices marking the same dish sold out at once: one change, one notice per kitchen
        // printer, naming every channel (#134 review).
        const together = await Promise.all([0, 1].map(() => as("POST", `dishes/${dish["Rice"]}/availability`, { body: { isAvailable: false } })));
        const raced = together.flatMap((r) => data(r).printJobs as { document: { channels: string[] | null } }[]);
        expect(raced.map((j) => j.document.channels)).toEqual([null, null]);
        expect(await notices()).toHaveLength(8);

        // A channel the store has switched off does not count: sold out on every live channel is "all
        // channels", as Studio says for the same store (#134 review).
        await db.insertInto("store_channels").values({ store_id: STORE, channel: "delivery", is_enabled: false }).execute();
        const back = data(await as("POST", `dishes/${dish["Rice"]}/availability`, { body: { isAvailable: true, channels: ["dine_in", "takeaway"] } }));
        expect(back.printJobs.map((j: { document: { channels: string[] | null } }) => j.document.channels)).toEqual([null, null]);
        // A change on the switched-off channel alone prints nothing.
        expect(data(await as("POST", `dishes/${dish["Rice"]}/availability`, { body: { isAvailable: false, channels: ["delivery"] } })).printJobs).toEqual([]);
      } finally {
        // The notices stay queued on the kitchen printers otherwise, and later tests drain those queues.
        await db.updateTable("print_jobs").set({ status: "cancelled" }).where("store_id", "=", STORE).where("type", "=", "availability_notice").execute();
        await db.deleteFrom("store_dish_prices").where("store_id", "=", STORE).where("channel", "=", "delivery").execute();
        await db.deleteFrom("store_channels").where("store_id", "=", STORE).where("channel", "=", "delivery").execute();
        await setPrinting({ print_table_checker: null, print_sold_out: null });
        for (const id of orders) await as("POST", `orders/${id}/cancel`, { body: { reason: "Tes cetak", wasted: false } });
        data(await as("POST", `table-sessions/${session}/close`, { body: {} }));
      }
    });

    it("gives a table to only one of two cashiers opening it at once", async () => {
      const open = () => as("POST", "table-sessions", { body: { id: randomUUID(), tableId: table["1"] } });
      const results = await Promise.all([open(), open()]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const winner = results.find((r) => r.status === 200)!.body.data;
      data(await as("POST", `table-sessions/${winner.id}/close`, { body: {} }));
    });

    it("never closes a table's bill over a round added at the same moment", async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const session = randomUUID();
        data(await as("POST", "table-sessions", { body: { id: session, tableId: table["1"] } }));
        data(await as("POST", "orders", { body: { id: randomUUID(), channel: "dine_in", tableSessionId: session, items: [plain("Rice", 1)], printKitchen: false } }));
        const bill = data(await as("GET", `table-sessions/${session}`));
        const [payment, round] = await Promise.all([
          as("POST", "payments", { body: { id: randomUUID(), tableSessionId: session, method: "cash_at_counter", amount: bill.outstanding } }),
          as("POST", "orders", { body: { id: randomUUID(), channel: "dine_in", tableSessionId: session, items: [plain("Rice", 1)], printKitchen: false } }),
        ]);
        expect(payment.status).toBeLessThan(300);
        const after = data(await as("GET", `table-sessions/${session}`));
        if (round.status < 300) {
          // The round landed first: the bill is still open and owes that round.
          expect(after).toMatchObject({ status: "open" });
          expect(after.outstanding).toBeGreaterThan(0);
          data(await as("POST", "payments", { body: { id: randomUUID(), tableSessionId: session, method: "cash_at_counter", amount: after.outstanding } }));
        } else {
          // The payment closed the bill first, so the round was refused rather than left unpaid.
          expect(round.status).toBe(409);
          expect(after).toMatchObject({ status: "paid", outstanding: 0 });
        }
        data(await as("POST", `table-sessions/${session}/close`, { body: {} }));
      }
    });

    it("never deadlocks a settlement against a discount change on the same bill (issue #71)", async () => {
      // Two connections, each running one Counter command through the real handler, held apart by an
      // ordinary row lock so the interleaving is the same on every run. Connection A is the
      // settlement path (payments.ts:75 `session:<id>`, then the bill's session row, then its order
      // rows); connection B is the discount path on one of that bill's orders (orders.ts lockOrder).
      const settleDb = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 4 }) }) });
      const changeDb = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 4 }) }) });
      const gate = new Client({ connectionString: testDatabaseUrl });
      await gate.connect();
      const inTime = <T,>(what: string, run: Promise<T>): Promise<T> => {
        let timer: ReturnType<typeof setTimeout>;
        return Promise.race([
          run,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), 20_000);
          }),
        ]).finally(() => clearTimeout(timer));
      };
      // Only this database: other vitest workers share the server, and their waiters would satisfy
      // `parked` early. The gate holds a transaction, so drop its cached pg_stat_activity snapshot first
      // or a connection opened after the first look is never seen.
      const blocked = async () => (await gate.query("SELECT pg_stat_clear_snapshot()"), Number((await gate.query<{ n: string }>("SELECT count(*)::text AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE NOT l.granted AND l.pid <> pg_backend_pid() AND a.datname = current_database()")).rows[0].n));
      const parked = async (count: number, what: string) => {
        for (let i = 0; i < 400; i++) {
          if ((await blocked()) >= count) return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        throw new Error(`timed out waiting for ${what} to wait on a lock`);
      };

      try {
        const billTable = (await db.insertInto("dining_tables").values({ store_id: STORE, code: "71", area: "Uji", qr_token: randomUUID() }).returning("id").executeTakeFirstOrThrow()).id;
        const session = randomUUID();
        data(await as("POST", "table-sessions", { body: { id: session, tableId: billTable } }));
        const orderId = randomUUID();
        const order = data(await as("POST", "orders", { body: { id: orderId, channel: "dine_in", tableSessionId: session, items: [plain("Rice", 1), plain("Chicken Sambal Matah", 1)], printKitchen: false } })).order;
        const discountId = randomUUID();
        data(await as("POST", `orders/${orderId}/discounts`, { body: { id: discountId, amount: 1_000, reason: "Uji kunci" } }));
        const bill = data(await as("GET", `table-sessions/${session}`));
        expect(bill.grandTotal).toBeLessThan(order.grandTotal);
        expect(bill.outstanding).toBe(bill.grandTotal);

        // Holding the discount row parks the discount command with the order row already locked, and
        // nothing else the two commands touch is behind that row.
        await gate.query("BEGIN");
        await gate.query("SELECT id FROM order_discounts WHERE id = $1 FOR UPDATE", [discountId]);
        const removal = as("DELETE", `orders/${orderId}/discounts/${discountId}`, { via: changeDb });
        await parked(1, "the discount command");

        // What the bill owes right now: the settlement pays it in full, so it writes the order rows.
        const settlement = as("POST", "payments", { via: settleDb, body: { id: randomUUID(), tableSessionId: session, method: "cash_at_counter", amount: bill.outstanding } });
        await parked(2, "the settlement");

        await gate.query("COMMIT");
        const [removed, paid] = await inTime("the two commands", Promise.all([removal, settlement]));
        // Without the session lock first, PostgreSQL kills one of the two with 40P01 deadlock detected.
        expect([removed.status, paid.status], JSON.stringify([removed.body, paid.body])).toEqual([200, 200]);

        // Both commands did their work: the discount is gone, the payment landed, and the bill is open
        // with the discount's money back on it.
        const after = data(await as("GET", `table-sessions/${session}`));
        expect(after).toMatchObject({
          status: "open",
          grandTotal: order.grandTotal,
          paidTotal: bill.grandTotal,
          outstanding: order.grandTotal - bill.grandTotal,
        });
        expect(after.outstanding).toBeGreaterThan(0);
        expect(await db.selectFrom("order_discounts").select("id").where("id", "=", discountId).execute()).toHaveLength(0);
        expect(await db.selectFrom("payments").select("id").where("table_session_id", "=", session).execute()).toHaveLength(1);
      } finally {
        await gate.query("ROLLBACK").catch(() => {});
        await gate.end().catch(() => {});
        await settleDb.destroy();
        await changeDb.destroy();
      }
    });

    it("puts stock back when an order is cancelled, and removes a discount", async () => {
      const onHand = async () => data(await as("GET", "stock")).find((s: { name: string }) => s.name === "Almond Croissant").qtyOnHand;
      const before = await onHand();
      // A recipe line, so the cancel is seen giving back what the unsent order took (ADR-051).
      await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: dish["Almond Croissant"], ingredient_id: pasta, qty_milli: 10_000 }).execute();
      const id = randomUUID();
      data(await as("POST", "orders", { body: { id, channel: "takeaway", items: [plain("Almond Croissant", 2)], printKitchen: false } }));
      expect(await onHand()).toBe(before - 2);

      const discountId = randomUUID();
      expect(data(await as("POST", `orders/${id}/discounts`, { body: { id: discountId, amount: 4_000, reason: "Promo karyawan" } })).discountTotal).toBe(4_000);
      const removed = data(await as("DELETE", `orders/${id}/discounts/${discountId}`));
      expect(removed).toMatchObject({ discountTotal: 0, grandTotal: 70_400 });

      const cancelled = data(await as("POST", `orders/${id}/cancel`, { body: { reason: "Pelanggan pergi", wasted: false } }));
      expect(cancelled).toMatchObject({ status: "cancelled", cancelReason: "Pelanggan pergi" });
      expect(cancelled.items.every((i: { voided: boolean; kitchenStatus: string }) => i.voided && i.kitchenStatus === "cancelled")).toBe(true);
      expect(await onHand()).toBe(before);
      expect(data(await as("POST", `orders/${id}/cancel`, { body: { reason: "Pelanggan pergi", wasted: false } })).status).toBe("cancelled");
      // Never sent to the kitchen, so its ingredients came back, once.
      expect(await pastaMoves(id)).toEqual([
        { type: "sale", qty_milli: "-20000", value: "-600" },
        { type: "sale_void", qty_milli: "20000", value: "600" },
      ]);
    });

    it("replays an offline table: open, order, void, pay and close", async () => {
      const session = randomUUID();
      const order = randomUUID();
      const sambal = randomUUID();
      const rice = randomUUID();
      const budiCmd = (type: string, time: string, payload: unknown) => ({
        commandId: randomUUID(),
        type,
        membershipId: user.budi.membershipId,
        deviceCreatedAt: `${DAY}T${time}+07:00`,
        payload,
      });
      // 30.000 + 5.000; service 1.750; PB1 3.675; 40.425 rounded to 40.400.
      const commands = [
        budiCmd("table_session.open", "23:20:00", { id: session, tableId: table["3"], guestCount: 2 }),
        budiCmd("order.create", "23:21:00", {
          id: order,
          channel: "dine_in",
          tableSessionId: session,
          items: [
            { id: sambal, dishId: dish["Chicken Sambal Matah"], qty: 1, unitPrice: 30_000 },
            { id: rice, dishId: dish["Rice"], qty: 1, unitPrice: 5_000 },
          ],
          offline: {
            orderSeq: 2,
            charges: [
              { type: "service", code: "service", name: "Service 5%", sequence: 1, base: "subtotal", rate: "5.000", baseAmount: 35_000, amount: 1_750, isInclusive: false },
              { type: "tax", code: "pb1", name: "PB1 10%", sequence: 2, base: "running_total", rate: "10.000", baseAmount: 36_750, amount: 3_675, isInclusive: false },
            ],
            roundingAmount: -25,
            grandTotal: 40_400,
          },
        }),
        budiCmd("order.void_items", "23:25:00", { orderId: order, itemIds: [rice], reason: "Nasi tidak jadi", wasted: false }),
        budiCmd("payment.create", "23:40:00", { id: randomUUID(), tableSessionId: session, method: "cash_at_counter", amount: 34_700, tendered: 50_000 }),
        budiCmd("table_session.close", "23:41:00", { tableSessionId: session }),
      ];
      const pushed = data(await as("POST", "sync/push", { now: at("23:50:00"), body: { commands } }));
      expect(pushed.results.map((r: { status: string; error?: unknown }) => r.error ?? r.status)).toEqual(["applied", "applied", "applied", "applied", "applied"]);

      const tableSession = data(await as("GET", `table-sessions/${session}`));
      // After the void the order is priced again from its own charges: 30.000 + 1.500 + 3.150 = 34.650, rounded to 34.700.
      expect(tableSession).toMatchObject({ status: "closed", grandTotal: 34_700, paidTotal: 34_700, outstanding: 0 });
      expect(tableSession.orders[0]).toMatchObject({ orderNo: "POS-01-0002", paymentStatus: "paid", offlinePriceDiff: 0 });
      const opened = await db.selectFrom("table_sessions").select(["opened_via", "device_created_at"]).where("id", "=", session).executeTakeFirstOrThrow();
      expect(opened).toMatchObject({ opened_via: "console", device_created_at: at("23:20:00") });
    });

    it("refuses offline work stamped with a clock far in the past", async () => {
      const command = {
        commandId: randomUUID(),
        type: "cash_movement.create",
        membershipId: user.budi.membershipId,
        deviceCreatedAt: "2020-01-01T08:00:00+07:00",
        payload: { id: randomUUID(), type: "cash_in", amount: 10_000, reason: "Tes" },
      };
      const pushed = data(await as("POST", "sync/push", { body: { commands: [command] } }));
      expect(pushed.results[0]).toMatchObject({ status: "rejected" });
      expect(pushed.results[0].error.message).toContain("jauh tertinggal");
    });

    it("sells from the Counter app's cart at the price the server charges, takes a split payment and prints the receipt", async () => {
      // The app's own client, talking to the real handler.
      const client = new CounterClient({
        baseUrl: "http://counter.test/api/counter/v1",
        deviceToken,
        sessionToken: budi,
        fetch: async (input, init) => {
          const request = new Request(input as string, init);
          const route = new URL(request.url).pathname.replace("/api/counter/v1/", "");
          return handleCounterRequest(db, request, route.split("/"), { now: late, orderBaseUrl: "https://order.servana.test" });
        },
      });
      const snapshot = await client.get<Snapshot>("sync/pull");
      const menu = indexMenu(snapshot);
      const kopiId = dish["Kopi Susu Gula Aren"];

      // Sugar is required: the app says so before the server has to.
      expect(defaultPicks(menu, kopiId)).toEqual([]);
      expect(pickProblems(menu, kopiId, [])).toEqual([expect.objectContaining({ groupName: "Gula", message: "Pilih satu Gula" })]);
      const picks = [
        { optionId: option["Less sugar"], qty: 1, picks: [] },
        { optionId: option["Oat milk"], qty: 1, picks: [{ optionId: option["Extra oat"], qty: 1, picks: [] }] },
        { optionId: option["Extra shot"], qty: 2, picks: [] },
      ];
      expect(pickProblems(menu, kopiId, picks)).toEqual([]);
      expect(pickProblems(menu, kopiId, [...picks.slice(0, 2), { optionId: option["Extra shot"], qty: 3, picks: [] }])).toEqual([
        expect.objectContaining({ message: "Tambahan paling banyak 2" }),
      ]);
      const lines: CartLine[] = [
        { key: "a", dishId: kopiId, qty: 2, note: "", picks },
        { key: "b", dishId: dish["Rice"], qty: 1, note: "Pisah", picks: [] },
      ];

      for (const channel of ["takeaway", "dine_in"] as const) {
        const totals = cartTotals(snapshot, menu, lines, channel, { kind: "percent", value: "10", reason: "Pelanggan tetap" });
        // (20.000 + 8.000 + 3.000 + 2 × 6.000) × 2 + 5.000, then 10% off.
        expect(totals).toMatchObject({ subtotal: 91_000, discountTotal: 9_100 });
        const id = randomUUID();
        const answer = await client.send<{ order: Loose }>("POST", "orders", {
          id,
          channel,
          items: orderItems(lines, randomUUID),
          discounts: [{ id: randomUUID(), percent: "10", reason: "Pelanggan tetap" }],
          expectedGrandTotal: totals.grandTotal,
          printKitchen: false,
        });
        expect(answer.order).toMatchObject({
          subtotal: totals.subtotal,
          discountTotal: totals.discountTotal,
          chargeTotal: totals.chargeTotal,
          roundingAmount: totals.roundingAmount,
          grandTotal: totals.grandTotal,
        });
        expect(answer.order.charges.map((c: { name: string; amount: number }) => [c.name, c.amount])).toEqual(totals.charges.map((c) => [c.name, c.amount]));
        if (channel === "takeaway") {
          // No receipt printer for this device: the payment still lands, and the answer says why nothing printed.
          await db.updateTable("printers").set({ is_active: false }).where("name", "=", "Struk").execute();
          const unprinted = await client.send<Loose>("POST", "payments", { id: randomUUID(), orderId: id, method: "cash_at_counter", amount: totals.grandTotal, printReceipt: true });
          await db.updateTable("printers").set({ is_active: true }).where("name", "=", "Struk").execute();
          expect(unprinted).toMatchObject({ order: { paymentStatus: "paid" }, printJob: null, printError: "Belum ada printer struk untuk perangkat ini." });
          continue;
        }

        // A total the cashier did not see is refused with the new totals.
        const stale = await client
          .send("POST", "orders", { id: randomUUID(), channel, items: orderItems(lines, randomUUID), expectedGrandTotal: totals.grandTotal - 100 })
          .catch((e: unknown) => e);
        expect(stale).toBeInstanceOf(CounterApiError);
        expect(stale).toMatchObject({ code: "price_changed" });

        // Split: part on the EDC, the rest in cash with change. A lost answer is sent again with the same key.
        const edc = await client.send<Loose>("POST", "payments", { id: randomUUID(), orderId: id, method: "edc_debit", amount: 50_000, referenceNo: "APV123", printReceipt: false });
        const rest = totals.grandTotal - 50_000;
        expect(edc.order).toMatchObject({ paidTotal: 50_000, outstanding: rest, paymentStatus: "pay_at_counter" });
        const tendered = quickCash(rest)[1];
        expect(tendered).toBeGreaterThan(rest);
        const cashKey = randomUUID();
        const cash = { id: randomUUID(), orderId: id, method: "cash_at_counter", amount: rest, tendered, printReceipt: true };
        const paid = await client.send<Loose>("POST", "payments", cash, cashKey);
        expect(paid.payment).toMatchObject({ amount: rest, tendered, change: tendered - rest });
        expect(paid.order).toMatchObject({ paymentStatus: "paid", outstanding: 0 });
        expect(await client.send<Loose>("POST", "payments", cash, cashKey)).toEqual(paid);
        expect(await db.selectFrom("payments").select("id").where("order_id", "=", id).execute()).toHaveLength(2);

        // The spooler prints the receipt on the preview printer and reports it; the job leaves the queue.
        const receipt = (await client.get<Loose[]>("print-jobs")).find((j) => j.type === "receipt" && j.document.orderNo === paid.order.orderNo);
        expect(receipt).toBeDefined();
        const tickets: PreviewTicket[] = [];
        const store = new Map<string, string>();
        const spooler = new PrintSpooler({
          deviceId: snapshot.device.id,
          api: spoolerApi(client),
          bridge: createPreviewBridge((t) => tickets.push(t), () => "Struk"),
          journal: new LocalJournal("journal", { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }),
          timeZone: snapshot.store.timezone,
          cashMethodNames: snapshot.paymentMethods.filter((m) => m.type === "cash").map((m) => m.name),
          newId: randomUUID,
        });
        // One job per printer at a time, as the app's sync tick does it. Older jobs still queued for this
        // device's printers may be taken first, so it runs until the receipt is out and nothing is mid-print.
        const journalEmpty = () => Object.keys(JSON.parse(store.get("journal") ?? "{}")).length === 0;
        for (let i = 0; i < 100 && (!journalEmpty() || (await client.get<Loose[]>("print-jobs")).some((j) => j.id === receipt.id)); i++) {
          await spooler.sync();
          await new Promise((r) => setTimeout(r, 5));
        }
        // Waits for a job an earlier sync started for an older ticket, so it cannot write the journal after this (#231).
        await spooler.stop();
        const row = await db.selectFrom("print_jobs").select(["status", "attempts"]).where("id", "=", receipt.id).executeTakeFirstOrThrow();
        expect(row).toEqual({ status: "printed", attempts: 1 });
        const printed = tickets.find((t) => t.text.includes(paid.order.orderNo));
        expect(printed?.text).toContain("2 x Kopi Susu Gula");
        expect(printed?.text).toMatch(new RegExp(`TOTAL +${formatRupiah(totals.grandTotal)}\n`));
        expect(printed?.text).toMatch(new RegExp(`Kembali +${formatRupiah(tendered - rest)}\n`));
        expect(printed?.openedDrawer).toBe(true);
        expect(JSON.parse(store.get("journal") ?? "{}")).toEqual({});
      }
    });

    // ---------------------------------------------------------------- Review follow-ups (PR #21)

    const budiCmd = (type: string, time: string, payload: unknown) => ({
      commandId: randomUUID(),
      type,
      membershipId: user.budi.membershipId,
      deviceCreatedAt: `${DAY}T${time}+07:00`,
      payload,
    });
    const push = async (commands: unknown[]) => data(await as("POST", "sync/push", { now: at("23:58:00"), body: { commands } }));
    const pb1 = (baseAmount: number) => ({ type: "tax", code: "pb1", name: "PB1 10%", sequence: 2, base: "running_total", rate: "10.000", baseAmount, amount: baseAmount / 10, isInclusive: false });

    it("reprices an order from the charges it was sold with, whatever the charge rules, rounding or tax categories say now", async () => {
      const id = randomUUID();
      const rice = plain("Rice", 1);
      const mentai = plain("Chicken Mentai", 1);
      // 5.000 + 32.000 = 37.000; PB1 3.700; 40.700.
      const created = data(await as("POST", "orders", { body: { id, channel: "takeaway", items: [rice, mentai], printKitchen: false } })).order;
      expect(created.grandTotal).toBe(40_700);
      const stored = await db
        .selectFrom("order_charges")
        .select(["code", "rate", "fixed_amount", "exempt_tax_category_ids", "rounding"])
        .where("order_id", "=", id)
        .execute();
      expect(stored).toEqual([{ code: "pb1", rate: "10.000", fixed_amount: null, exempt_tax_category_ids: null, rounding: "round" }]);
      expect(await db.selectFrom("orders").select("rounding_mode").where("id", "=", id).executeTakeFirstOrThrow()).toEqual({ rounding_mode: "nearest_100" });

      // Afterwards Studio changes everything the old reprice read from the live config.
      const exempt = await db.insertInto("tax_categories").values({ merchant_id: MERCHANT, code: "bebas", name: "Bebas pajak" }).returning("id").executeTakeFirstOrThrow();
      const rule = await db.selectFrom("charge_rules").selectAll().where("merchant_id", "=", MERCHANT).where("code", "=", "pb1").executeTakeFirstOrThrow();
      await db
        .updateTable("charge_rules")
        .set({ code: "pb1-baru", rate: "12.345", rounding: "ceil", exempt_tax_category_ids: [exempt.id] })
        .where("id", "=", rule.id)
        .execute();
      await db.updateTable("merchant_rounding").set({ mode: "up_100" }).where("merchant_id", "=", MERCHANT).execute();
      await db.updateTable("dishes").set({ tax_category_id: exempt.id }).where("id", "=", dish["Chicken Mentai"]).execute();
      try {
        const voided = data(await as("POST", `orders/${id}/void`, { body: { itemIds: [rice.id], reason: "Salah input", wasted: false } })).order;
        // 32.000 + PB1 10% 3.200 = 35.200, as the order was sold; the edited rule would give 32.000.
        expect(voided).toMatchObject({ subtotal: 32_000, chargeTotal: 3_200, roundingAmount: 0, grandTotal: 35_200 });
        expect(voided.charges).toEqual([{ type: "tax", name: "PB1 10%", rate: "10.000", baseAmount: 32_000, amount: 3_200, isInclusive: false }]);
        const again = await db.selectFrom("order_charges").select(["charge_rule_id", "code", "rounding"]).where("order_id", "=", id).execute();
        expect(again).toEqual([{ charge_rule_id: rule.id, code: "pb1", rounding: "round" }]);
      } finally {
        await db
          .updateTable("charge_rules")
          .set({ code: rule.code, rate: rule.rate, rounding: rule.rounding, exempt_tax_category_ids: rule.exempt_tax_category_ids })
          .where("id", "=", rule.id)
          .execute();
        await db.updateTable("merchant_rounding").set({ mode: "nearest_100" }).where("merchant_id", "=", MERCHANT).execute();
        await db.updateTable("dishes").set({ tax_category_id: null }).where("id", "=", dish["Chicken Mentai"]).execute();
      }
    });

    it("prices an offline order's charges with the store's rules, not the charges the device sent", async () => {
      const kept = randomUUID();
      const pushed = await push([
        // Refused: the device left PB1 out, so its total is not what the store charges.
        budiCmd("order.create", "23:51:00", {
          id: randomUUID(),
          channel: "takeaway",
          items: [{ id: randomUUID(), dishId: dish["Rice"], qty: 1, unitPrice: 5_000 }],
          offline: { orderSeq: 11, charges: [], roundingAmount: 0, grandTotal: 5_000 },
        }),
        // Refused: a made-up fee on top of PB1.
        budiCmd("order.create", "23:51:30", {
          id: randomUUID(),
          channel: "takeaway",
          items: [{ id: randomUUID(), dishId: dish["Rice"], qty: 1, unitPrice: 5_000 }],
          offline: {
            orderSeq: 12,
            charges: [pb1(5_000), { type: "custom", code: "fee", name: "Biaya", sequence: 3, base: "subtotal", baseAmount: 5_000, amount: 1_000, isInclusive: false }],
            roundingAmount: 0,
            grandTotal: 6_500,
          },
        }),
        // Applied, and stored with the store's PB1, whatever the device called its charge.
        budiCmd("order.create", "23:52:00", {
          id: kept,
          channel: "takeaway",
          items: [{ id: randomUUID(), dishId: dish["Rice"], qty: 1, unitPrice: 5_000 }],
          offline: {
            orderSeq: 13,
            charges: [{ type: "custom", code: "lain", name: "Lain-lain", sequence: 9, base: "subtotal", baseAmount: 5_000, amount: 500, isInclusive: false }],
            roundingAmount: 0,
            grandTotal: 5_500,
          },
        }),
      ]);
      expect(pushed.results.map((r: { status: string }) => r.status)).toEqual(["rejected", "rejected", "applied"]);
      expect(pushed.results[0].error).toMatchObject({ code: "unprocessable", message: "Total pesanan offline tidak cocok dengan item, diskon dan biaya toko." });
      const order = data(await as("GET", `orders/${kept}`));
      expect(order).toMatchObject({ orderNo: "POS-01-0013", subtotal: 5_000, chargeTotal: 500, grandTotal: 5_500 });
      expect(order.charges).toEqual([{ type: "tax", name: "PB1 10%", rate: "10.000", baseAmount: 5_000, amount: 500, isInclusive: false }]);
      const rule = await db.selectFrom("charge_rules").select("id").where("merchant_id", "=", MERCHANT).where("code", "=", "pb1").executeTakeFirstOrThrow();
      expect(await db.selectFrom("order_charges").select(["charge_rule_id", "code"]).where("order_id", "=", kept).execute()).toEqual([
        { charge_rule_id: rule.id, code: "pb1" },
      ]);
    });

    it("keeps an offline sale of more of one dish than the store's maximum: it already happened at the till (#272)", async () => {
      const id = randomUUID();
      // 21 Rice, over the default maximum of 20, that POST orders would refuse online.
      const pushed = await push([
        budiCmd("order.create", "23:52:30", {
          id,
          channel: "takeaway",
          items: [{ id: randomUUID(), dishId: dish["Rice"], qty: 21, unitPrice: 5_000 }],
          offline: { orderSeq: 18, charges: [pb1(105_000)], roundingAmount: 0, grandTotal: 115_500 },
        }),
      ]);
      expect(pushed.results.map((r: { status: string; error?: { code: string } }) => r.error?.code ?? r.status)).toEqual(["applied"]);
      const order = data(await as("GET", `orders/${id}`));
      expect(order).toMatchObject({ offline: true, subtotal: 105_000, grandTotal: 115_500 });
      expect(order.items.map((i: { qty: number }) => i.qty)).toEqual([21]);
    });

    it("marks only the items an offline kitchen ticket carried as sent to the kitchen", async () => {
      const id = randomUUID();
      const rice = randomUUID();
      const mentai = randomUUID();
      const ticket = (itemIds?: string[]) =>
        budiCmd("print.record", "23:53:05", { id: randomUUID(), printerId: printer.kitchen, type: "kitchen_ticket", orderId: id, itemIds, isReprint: false, status: "printed" });
      const pushed = await push([
        budiCmd("order.create", "23:53:00", {
          id,
          channel: "takeaway",
          items: [
            { id: rice, dishId: dish["Rice"], qty: 1, unitPrice: 5_000 },
            { id: mentai, dishId: dish["Chicken Mentai"], qty: 1, unitPrice: 32_000 },
          ],
          offline: { orderSeq: 14, charges: [pb1(37_000)], roundingAmount: 0, grandTotal: 40_700 },
        }),
        // Refused: a kitchen ticket that does not say what it carried, or names an item of another order.
        ticket(),
        ticket([randomUUID()]),
        ticket([rice]),
      ]);
      expect(pushed.results.map((r: { status: string; error?: { code: string } }) => r.error?.code ?? r.status)).toEqual(["applied", "invalid_input", "not_found", "applied"]);
      const items = await db.selectFrom("order_items").select(["id", "kitchen_printed_at"]).where("order_id", "=", id).execute();
      expect(items.find((i) => i.id === rice)?.kitchen_printed_at?.toISOString()).toBe(at("23:53:05").toISOString());
      expect(items.find((i) => i.id === mentai)?.kitchen_printed_at).toBeNull();
    });

    it("marks a void ticket that is queued again as a reprint", async () => {
      const id = randomUUID();
      const item = plain("Fettucini Alfredo with Chicken", 1);
      data(await as("POST", "orders", { body: { id, channel: "takeaway", items: [item], printKitchen: false } }));
      await db.updateTable("order_items").set({ kitchen_printed_at: late, kitchen_sent_at: late }).where("id", "=", item.id).execute();
      const [job] = data(await as("POST", `orders/${id}/void`, { body: { itemIds: [item.id], reason: "Salah input", wasted: false } })).printJobs;
      expect(job).toMatchObject({ type: "void_ticket", isReprint: false, document: { kind: "void_ticket", reprint: false } });

      // Nobody knows whether it came out; the cashier says it did not, so it goes again as a copy.
      await db.updateTable("print_jobs").set({ status: "uncertain" }).where("id", "=", job.id).execute();
      const reprinted = data(await as("POST", `print-jobs/${job.id}/resolve`, { body: { outcome: "reprint" } }));
      expect(reprinted).toMatchObject({ status: "queued", isReprint: true, document: { kind: "void_ticket", reprint: true } });

      // A void ticket queued before tickets carried the flag gets it too.
      await db.updateTable("print_jobs").set({ status: "uncertain", document: sql`document - 'reprint'` }).where("id", "=", job.id).execute();
      expect(data(await as("POST", `print-jobs/${job.id}/resolve`, { body: { outcome: "reprint" } })).document.reprint).toBe(true);
      data(await as("POST", `print-jobs/${job.id}/resolve`, { body: { outcome: "cancel" } }));
    });

    it("files offline sales and cash under the shift they were made in, even when it was closed before they arrived", async () => {
      const lateShift = data(await as("GET", "shifts/current"));
      const before = lateShift.expectedCash;
      // The drawer already holds the offline sale (5.500) and cash in (1.000) when it is counted.
      const closed = data(await as("POST", `shifts/${lateShift.id}/close`, { now: at("23:54:00"), body: { countedCash: before + 6_500 } })).shift;
      expect(closed).toMatchObject({ status: "closed", expectedCash: before, cashDifference: 6_500 });
      const nextShift = randomUUID();
      data(await as("POST", "shifts", { now: at("23:55:00"), body: { id: nextShift, openingCash: 0 } }));

      // A shift of another device at this store.
      const other = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-04", name: "Kasir teras" }, at("07:00:00"));
      const otherShift = await db
        .insertInto("cashier_shifts")
        .values({ store_id: STORE, device_id: other.deviceId, opened_by: user.budi.membershipId, business_date: DAY, opened_at: at("23:00:00") })
        .returning("id")
        .executeTakeFirstOrThrow();

      const sale = randomUUID();
      const payment = randomUUID();
      const cashIn = randomUUID();
      const rice = () => [{ id: randomUUID(), dishId: dish["Rice"], qty: 1, unitPrice: 5_000 }];
      const offline = (orderSeq: number) => ({ orderSeq, charges: [pb1(5_000)], roundingAmount: 0, grandTotal: 5_500 });
      const pushed = await push([
        budiCmd("order.create", "23:50:00", { id: sale, channel: "takeaway", items: rice(), offline: offline(15), shiftId: lateShift.id }),
        budiCmd("payment.create", "23:50:30", { id: payment, orderId: sale, method: "cash_at_counter", amount: 5_500, shiftId: lateShift.id }),
        budiCmd("cash_movement.create", "23:51:00", { id: cashIn, type: "cash_in", amount: 1_000, reason: "Uang kecil", shiftId: lateShift.id }),
        // Refused: another device's shift, and a shift that does not exist.
        budiCmd("order.create", "23:51:30", { id: randomUUID(), channel: "takeaway", items: rice(), offline: offline(16), shiftId: otherShift.id }),
        budiCmd("order.create", "23:51:40", { id: randomUUID(), channel: "takeaway", items: rice(), offline: offline(17), shiftId: randomUUID() }),
      ]);
      expect(pushed.results.map((r: { status: string; error?: { code: string } }) => r.error?.code ?? r.status)).toEqual(["applied", "applied", "applied", "not_found", "not_found"]);

      expect(await db.selectFrom("orders").select("shift_id").where("id", "=", sale).executeTakeFirstOrThrow()).toEqual({ shift_id: lateShift.id });
      expect(await db.selectFrom("payments").select("shift_id").where("id", "=", payment).executeTakeFirstOrThrow()).toEqual({ shift_id: lateShift.id });
      expect(await db.selectFrom("cash_movements").select("shift_id").where("id", "=", cashIn).executeTakeFirstOrThrow()).toEqual({ shift_id: lateShift.id });
      // The closed shift now expects the cash that was in the drawer when it was counted.
      const report = data(await as("GET", `shifts/${lateShift.id}`));
      expect(report).toMatchObject({ status: "closed", expectedCash: before + 6_500, cashDifference: 0, cashIn: lateShift.cashIn + 1_000 });
      expect(data(await as("GET", `shifts/${nextShift}`))).toMatchObject({ orderCount: 0, cashSales: 0 });

      // Online, a sale goes to the shift open now; naming a closed one is refused.
      const online = await as("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [plain("Rice", 1)], printKitchen: false, shiftId: lateShift.id } });
      expect(online.status).toBe(409);
      expect(online.body.error?.details).toMatchObject({ reason: "shift_closed" });
    });

    it("lets a cashier who takes payments move an order on the board, and refuses a role with neither permission (#157)", async () => {
      const role = async (name: string, codes: string[]) => {
        const id = (await db.insertInto("roles").values({ merchant_id: MERCHANT, name }).returning("id").executeTakeFirstOrThrow()).id;
        await db.insertInto("role_permissions").values(codes.map((code) => ({ role_id: id, permission_code: code }))).execute();
        return id;
      };
      const signIn = async (email: string, roleId: string) => {
        const u = await db.insertInto("users").values({ email, full_name: email, password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
        await db.insertInto("memberships").values({ user_id: u.id, merchant_id: MERCHANT, role_id: roleId, status: "active" }).execute();
        return data(await call("POST", "auth/login", { body: { email, password: PASSWORD }, session: null, now: late })).sessionToken as string;
      };
      const till = await signIn("tika@nostro.test", await role("Kasir warung", ["counter.access", "order.create", "payment.take"]));
      const runner = await signIn("udin@nostro.test", await role("Pelayan", ["counter.access", "order.create"]));
      const cook = await signIn("asep@nostro.test", await role("Dapur counter", ["counter.access", "order.kitchen"]));

      const id = randomUUID();
      const order = data(await as("POST", "orders", { body: { id, channel: "takeaway", items: [plain("Rice", 1)], printKitchen: false } })).order;
      const items = [order.items[0].id];
      const refused = await as("POST", "kitchen/items/status", { session: runner, body: { itemIds: items, status: "preparing" } });
      expect(refused.status).toBe(403);
      expect(refused.body.error?.details).toMatchObject({ permission: "order.kitchen" });

      data(await as("POST", "kitchen/items/status", { session: till, body: { itemIds: items, status: "preparing" } }));
      data(await as("POST", "kitchen/items/status", { session: cook, body: { itemIds: items, status: "ready" } }));
      data(await as("POST", "payments", { session: till, body: { id: randomUUID(), orderId: id, method: "cash_at_counter", amount: order.grandTotal } }));
      data(await as("POST", "kitchen/items/status", { session: till, body: { itemIds: items, status: "served" } }));
      expect(data(await as("GET", `orders/${id}`)).status).toBe("completed");
    });

    it("completes a Rp0 order once everything is served, with no payment to wait for (#439)", async () => {
      const free = await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Harga Nol", base_price: 0, plu: "QA-0" }).returning("id").executeTakeFirstOrThrow();
      await db.insertInto("category_dishes").values({ category_id: Object.values(category)[0], dish_id: free.id, sort_order: 99 }).execute();
      const id = randomUUID();
      const placed = data(await as("POST", "orders", { body: { id, channel: "takeaway", items: [{ id: randomUUID(), dishId: free.id, qty: 1 }], printKitchen: false } }));
      expect(placed.order).toMatchObject({ grandTotal: 0, paymentStatus: "pay_at_counter" });
      const itemIds = placed.order.items.map((item: { id: string }) => item.id);
      for (const status of ["preparing", "ready", "served"]) data(await as("POST", "kitchen/items/status", { body: { itemIds, status } }));
      const done = data(await as("GET", `orders/${id}`));
      expect(done.status).toBe("completed");
      expect(done.completedAt).not.toBeNull();
    });

    it("shows a guest's QR order on its table until it is completed, even without a bill (#157)", async () => {
      await db.insertInto("dining_tables").values({ store_id: STORE, code: "9", qr_token: "dev-table-9" }).execute();
      const tableId = (await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).where("code", "=", "9").executeTakeFirstOrThrow()).id;
      const free = data(await as("GET", "tables")).find((t: { code: string }) => t.code === "9");
      expect(free).toMatchObject({ session: null, openOrders: [] });

      const order = await db
        .insertInto("orders")
        .values({
          merchant_id: MERCHANT, store_id: STORE, source: "qr_table", channel: "dine_in", table_id: tableId, business_date: DAY,
          order_no: "Q901", subtotal: 32_000, grand_total: 32_000, status: "placed", payment_status: "pay_at_counter", rounding_mode: "none",
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const busy = data(await as("GET", "tables")).find((t: { code: string }) => t.code === "9");
      expect(busy.openOrders).toEqual([{ id: order.id, orderNo: "Q901", grandTotal: 32_000, businessDate: DAY, today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }]);

      await db.updateTable("orders").set({ status: "completed" }).where("id", "=", order.id).execute();
      expect(data(await as("GET", "tables")).find((t: { code: string }) => t.code === "9").openOrders).toEqual([]);
    });

    it("stops a replaced device's token and sessions when it is paired again", async () => {
      const device = await db.selectFrom("ordering_devices").select("id").where("code", "=", "POS-01").where("store_id", "=", STORE).executeTakeFirstOrThrow();
      const reset = await resetDevicePairing(db, { merchantId: MERCHANT, deviceId: device.id }, late);
      expect(reset.pairingCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
      expect((await as("GET", "me")).status).toBe(401);
      const fresh = data(await call("POST", "devices/pair", { body: { pairingCode: reset.pairingCode }, device: null, session: null, now: late })).deviceToken;
      expect((await call("GET", "me", { device: fresh, session: budi, now: late })).status).toBe(401);
    });
  });
  // ---------------------------------------------------------------- Telemetry

  it("records each applied command once in analytics, with the store and cashier but no personal details", async () => {
    const applied = await db.selectFrom("counter_commands").select(["type", "membership_id"]).execute();
    const commandEvents = events.filter((e) => Object.values(COUNTER_COMMAND_EVENTS).includes(e.event as never));
    // One event per command row: a replayed request is answered from the row and not counted again.
    const byType = (list: { type: string }[]) => list.reduce<Record<string, number>>((acc, { type }) => ({ ...acc, [type]: (acc[type] ?? 0) + 1 }), {});
    expect(byType(commandEvents.map((e) => ({ type: String(e.properties.command) })))).toEqual(byType(applied));
    for (const e of commandEvents) {
      expect(e.event).toBe(COUNTER_COMMAND_EVENTS[e.properties.command as keyof typeof COUNTER_COMMAND_EVENTS]);
      expect(e.properties).toMatchObject({ service: "counter", merchant_id: MERCHANT, store_id: STORE });
      expect(e.groups).toEqual({ merchant: MERCHANT, store: STORE });
      expect(e.distinctId).toMatch(/^[0-9a-f-]{36}$/);
    }

    const order = commandEvents.find((e) => e.event === "counter.order_created" && e.properties.channel === "takeaway");
    expect(order?.properties).toMatchObject({ offline: false, item_count: expect.any(Number) });
    const payment = commandEvents.find((e) => e.event === "counter.payment_taken");
    expect(payment?.properties).toMatchObject({ method: expect.any(String), amount_rupiah: expect.any(Number) });
    expect(commandEvents.some((e) => e.properties.offline === true)).toBe(true);

    const names = new Set(events.map((e) => e.event));
    for (const event of ["counter.device_paired", "counter.pairing_failed", "counter.cashier_signed_in", "counter.cashier_sign_in_failed", "counter.sync_pushed", "counter.command_rejected"]) {
      expect(names, event).toContain(event);
    }
    expect(events.filter((e) => e.event === "counter.command_rejected").map((e) => e.properties.error_code)).toContain("forbidden");

    // Customer names, cashier names and emails, and reasons typed at the counter never leave.
    const sent = JSON.stringify(events);
    for (const personal of ["Sari", "@nostro.test", "Budi Supervisor", "Pelanggan tetap", "Tamu batal", "Beli es batu", "Jatuh"]) {
      expect(sent).not.toContain(personal);
    }
  });
});
