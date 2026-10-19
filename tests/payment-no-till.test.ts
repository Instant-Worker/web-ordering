import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { loadOrderPage } = await import("@/server/order/menu");
const { onlinePaymentFallback } = await import("@/server/payments/fallback");
const { saveMerchantMethods, saveStoreMethods } = await import("@/server/payments/methods");
const { saveMidtransAccount } = await import("@/server/payments/gateway");
const { registerCounterDevice } = await import("@/server/counter/auth");
const { handleCounterRequest } = await import("@/server/counter/http");
const { hashPassword } = await import("@/server/auth/password");
const { orderingBlock } = await import("@/lib/ordering/availability");
const { getOrderingCopy } = await import("@/lib/ordering/copy");

/*
 * Review 5566073407 of #201: a merchant whose channels were already "bayar tiap pesan" before the counter
 * fallback, with no gateway and no Tunai, as db/seeds/dev_nostro.sql leaves it. The fallback would place
 * the order "Bayar di kasir" and send it to the kitchen, and then Counter could not take the money
 * (422 "Metode bayar ini belum aktif untuk merchant."). The rule (coordinator and PM, 19 Okt 2026): the
 * fallback applies only while the till can take money; otherwise the guest is refused, the menu stays
 * an e-menu, and nothing is switched on for the merchant. Once Tunai is on, the order goes through and
 * is paid in cash. Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const PASSWORD = "kasir-nostro-2026";
const REFUSAL = "Cabang ini belum menerima pesanan online. Silakan pesan langsung di kasir.";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

describe.skipIf(!testDatabaseUrl)("pay-first channel with no gateway and no Tunai (review 5566073407 of #201)", () => {
  let db: Kysely<DB>;
  let dishId = "";
  let deviceToken = "";
  let session = "";

  const order = () =>
    parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items: [{ dishId, qty: 2, note: null, options: [] }], customerName: "Rina", expectedGrandTotal: 40_000 });
  const call = async (method: string, route: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    if (session) headers.authorization = `Bearer ${session}`;
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: NOON, orderBaseUrl: null });
    const json = (await response.json()) as { data?: Loose; error?: Loose };
    if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${JSON.stringify(json.error)}`);
    return json.data;
  };
  const cashRow = () =>
    db.selectFrom("merchant_payment_methods").select("is_enabled").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").executeTakeFirst();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    // The merchant as it was before the fallback: both channels pay first, QRIS/GoPay/VA, no gateway, no Tunai.
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    dishId = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Susu", base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: dishId, sort_order: 0 }).execute();

    const user = await db.insertInto("users").values({ email: "budi@nostro.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).execute();
    const registered = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, NOON);
    deviceToken = (await call("POST", "devices/pair", { pairingCode: registered.pairingCode })).deviceToken;
    session = (await call("POST", "auth/login", { email: "budi@nostro.test", password: PASSWORD })).sessionToken;
    await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("refuses the guest order instead of placing one the till cannot settle, and switches nothing on", async () => {
    expect(await cashRow()).toBeUndefined();
    const refused = placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON);
    await expect(refused).rejects.toMatchObject({ code: "no_payment", message: REFUSAL });
    await expect(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: order().items }, NOON)).rejects.toMatchObject({ code: "no_payment" });
    expect(await db.selectFrom("orders").select("id").where("store_id", "=", STORE).execute()).toEqual([]);
    expect(await cashRow()).toBeUndefined();
  });

  it("opens the menu as an e-menu, with ordering off and the reason said", async () => {
    const page = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
    expect(page?.ordering).toMatchObject({ mode: "order", open: false, reason: "no_payment" });
    expect(orderingBlock(page!.ordering)).toBe("no_payment");
    expect(page?.menu.menuItems.map((item) => item.name)).toContain("Kopi Susu");
    const notice = getOrderingCopy("id").storeNotice.no_payment;
    expect(`${notice.title}. ${notice.body}`).toBe(REFUSAL);
    expect(getOrderingCopy("id").orderError.no_payment).toBe(REFUSAL);
  });

  it("tells Studio that QR orders cannot come in, for every channel", async () => {
    expect(await onlinePaymentFallback(db, MERCHANT)).toEqual({
      state: "blocked",
      reason: "none",
      all: true,
      gatewayHelps: true,
      channels: [
        { storeName: "Nostro Cafe Tebet", channel: "dine_in", dineInMode: "table_qr" },
        { storeName: "Nostro Cafe Tebet", channel: "takeaway", dineInMode: null },
      ],
    });
  });

  it("once Tunai is on, places the order at the counter and Counter takes the cash", async () => {
    await db.insertInto("merchant_payment_methods").values({ merchant_id: MERCHANT, payment_method_code: "cash_at_counter", is_enabled: true }).execute();
    expect((await onlinePaymentFallback(db, MERCHANT))?.state).toBe("counter");
    expect((await loadOrderPage(db, "nostro-cafe", TAKEAWAY))?.ordering.reason).not.toBe("no_payment");
    const placed = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON);
    const row = await db.selectFrom("orders").select(["status", "payment_status"]).where("id", "=", placed.order.id).executeTakeFirstOrThrow();
    expect(row).toEqual({ status: "placed", payment_status: "pay_at_counter" });
    await call("POST", "payments", { id: randomUUID(), orderId: placed.order.id, method: "cash_at_counter", amount: 40_000, tendered: 50_000 });
    const payment = await db.selectFrom("payments").select("status").where("order_id", "=", placed.order.id).executeTakeFirstOrThrow();
    expect(payment.status).toBe("paid");
  });

  it("a store with its own method list needs Tunai on that list too", async () => {
    const cash = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").executeTakeFirstOrThrow();
    const qris = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow();
    // The store keeps its own list with only QRIS on it: Counter would refuse Tunai there (counter/payments.ts).
    await db.insertInto("store_payment_methods").values({ store_id: STORE, merchant_payment_method_id: qris.id, is_enabled: true, sort_order: 0 }).execute();
    await expect(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON)).rejects.toMatchObject({ code: "no_payment" });
    await db.insertInto("store_payment_methods").values({ store_id: STORE, merchant_payment_method_id: cash.id, is_enabled: true, sort_order: 1 }).execute();
    await expect(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON)).resolves.toBeDefined();
  });
});

/*
 * Review 5566249844 of #201: the other door. A channel the owner set to "bayar di kasir" or open bill needs
 * the till just as much, and Pembayaran let Tunai be switched off under it. Both are closed: the guest is
 * refused the same way, and Pembayaran refuses to switch off the last till method such a channel needs,
 * for the merchant's list and for a store's own list.
 */
describe.skipIf(!testDatabaseUrl)("counter channels need a till that can take money (review 5566249844 of #201)", () => {
  let db: Kysely<DB>;
  let dishId = "";
  const OWNER = { merchantId: MERCHANT, membershipId: null, permissions: new Set(["payment.config"]) };
  const TABLE = { kind: "table", qrToken: "dev-table-1" } as const;
  const takeaway = () =>
    parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items: [{ dishId, qty: 1, note: null, options: [] }], customerName: "Rina", expectedGrandTotal: 20_000 });
  const methods = (cash: boolean) =>
    ["cash_at_counter", "qris"].map((code) => ({ code, isEnabled: code === "qris" || cash, feePercent: "0", feeFixed: 0, feeChargedToCustomer: false }));
  const setChannel = (channel: "dine_in" | "takeaway", payment_timing: string) =>
    db.updateTable("store_channels").set({ payment_timing }).where("store_id", "=", STORE).where("channel", "=", channel).execute();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    dishId = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Susu", base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: dishId, sort_order: 0 }).execute();
    // As Hermes probed it: the owner chose "bayar di kasir" on takeaway and open bill on dine in; no Tunai.
    await setChannel("takeaway", "pay_at_counter");
    await setChannel("dine_in", "open_bill");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("refuses a pay-at-counter or open-bill order while the till cannot take money, and the page is an e-menu", async () => {
    await expect(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, takeaway(), NOON)).rejects.toMatchObject({ code: "no_payment", message: REFUSAL });
    const atTable = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "dine_in", items: [{ dishId, qty: 1, note: null, options: [] }], customerName: "Rina", expectedGrandTotal: 20_000 });
    await expect(placeGuestOrder(db, "nostro-cafe", TABLE, atTable, NOON)).rejects.toMatchObject({ code: "no_payment" });
    expect(await db.selectFrom("orders").select("id").where("store_id", "=", STORE).execute()).toEqual([]);
    expect((await loadOrderPage(db, "nostro-cafe", TAKEAWAY))?.ordering).toMatchObject({ open: false, reason: "no_payment" });
    expect((await loadOrderPage(db, "nostro-cafe", TABLE))?.ordering).toMatchObject({ open: false, reason: "no_payment" });
    expect(await onlinePaymentFallback(db, MERCHANT)).toMatchObject({ state: "blocked", all: true, gatewayHelps: false });
    // A channel only the cashier takes (#355) is not a guest QR, so the banner does not name it.
    await db.updateTable("store_channels").set({ guest_ordering: false }).where("store_id", "=", STORE).where("channel", "=", "dine_in").execute();
    expect((await onlinePaymentFallback(db, MERCHANT))?.channels.map((c) => c.channel)).toEqual(["takeaway"]);
    await db.updateTable("store_channels").set({ guest_ordering: true }).where("store_id", "=", STORE).where("channel", "=", "dine_in").execute();
  });

  it("will not switch off the last till method a counter channel needs, and says which store and channel", async () => {
    await saveMerchantMethods(db, OWNER, methods(true));
    expect(await onlinePaymentFallback(db, MERCHANT)).toBeNull();
    await expect(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, takeaway(), NOON)).resolves.toBeDefined();
    await expect(saveMerchantMethods(db, OWNER, methods(false))).rejects.toThrow(
      "Nostro Cafe Tebet: QR meja diatur Open bill, jadi butuh Tunai atau EDC yang aktif untuk menerima bayar di kasir.",
    );
    const cash = await db.selectFrom("merchant_payment_methods").select("is_enabled").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").executeTakeFirstOrThrow();
    expect(cash.is_enabled).toBe(true);
  });

  it("will not save a store's own list without a till method while a counter channel needs it", async () => {
    const qrisOnly = [{ code: "qris", isEnabled: true, channels: null, minAmount: null, maxAmount: null }];
    await expect(saveStoreMethods(db, OWNER, STORE, qrisOnly)).rejects.toThrow("Nostro Cafe Tebet: QR meja diatur Open bill");
    await setChannel("dine_in", "pay_per_order");
    await expect(saveStoreMethods(db, OWNER, STORE, qrisOnly)).rejects.toThrow("Nostro Cafe Tebet: QR bawa pulang diatur Bayar di kasir");
    await expect(saveStoreMethods(db, OWNER, STORE, [...qrisOnly, { code: "cash_at_counter", isEnabled: true, channels: null, minAmount: null, maxAmount: null }])).resolves.toBeUndefined();
  });

  it("keeps a store method's sources when Pembayaran saves the list without them (#411)", async () => {
    // "Salin dari cabang" can leave a row limited to some sources; Pembayaran's editor does not carry them.
    const sourcesOf = async (code: string) =>
      (
        await db
          .selectFrom("store_payment_methods as sp")
          .innerJoin("merchant_payment_methods as m", "m.id", "sp.merchant_payment_method_id")
          .select("sp.sources")
          .where("sp.store_id", "=", STORE)
          .where("m.merchant_id", "=", MERCHANT)
          .where("m.payment_method_code", "=", code)
          .executeTakeFirstOrThrow()
      ).sources;
    const list = [
      { code: "qris", isEnabled: true, channels: null, minAmount: null, maxAmount: null },
      { code: "cash_at_counter", isEnabled: true, channels: null, minAmount: null, maxAmount: null },
    ];
    await saveStoreMethods(db, OWNER, STORE, list);
    const qris = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow();
    await db.updateTable("store_payment_methods").set({ sources: ["kiosk"] }).where("store_id", "=", STORE).where("merchant_payment_method_id", "=", qris.id).execute();
    await saveStoreMethods(db, OWNER, STORE, list);
    expect(await sourcesOf("qris")).toEqual(["kiosk"]);
    expect(await sourcesOf("cash_at_counter")).toBeNull();
    // A till row kept off Counter is not widened: a counter channel needs it, so the save is refused and
    // names the fix Pembayaran cannot make itself (review 5573832242 of #425).
    const cash = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").executeTakeFirstOrThrow();
    await db.updateTable("store_payment_methods").set({ sources: ["kiosk"] }).where("store_id", "=", STORE).where("merchant_payment_method_id", "=", cash.id).execute();
    await expect(saveStoreMethods(db, OWNER, STORE, list)).rejects.toThrow(
      "Nostro Cafe Tebet: QR bawa pulang diatur Bayar di kasir, jadi butuh Tunai atau EDC yang aktif untuk menerima bayar di kasir. Tunai atau EDC toko ini tidak dipakai di Kasir: pilih “Ikut semua toko” di Pembayaran toko ini, atau salin ulang dari cabang.",
    );
    expect(await sourcesOf("cash_at_counter")).toEqual(["kiosk"]);
  });
});

/*
 * After #355: `guest_ordering` and the till rule narrow the same list of channels (Hermes's note on #201,
 * comment 6259592120). A channel hidden from guests is never offered, a till-blocked one is refused, and
 * what the page ships (first menu, payment methods) follows the channel the guest can order on (nit of
 * review 5566869963).
 */
describe.skipIf(!testDatabaseUrl)("guest-hidden and till-blocked channels compose on the guest page (#201, #355)", () => {
  let db: Kysely<DB>;
  let dishId = "";
  const CHOSEN = { kind: "chosen", storeCode: "TBT" } as const;
  const TABLE = { kind: "table", qrToken: "dev-table-1" } as const;
  const OWNER = { merchantId: MERCHANT, membershipId: null, permissions: new Set(["payment.config", "integration.manage"]) };
  const line = (channel: "dine_in" | "takeaway") =>
    parseGuestOrderInput({ idempotencyKey: randomUUID(), channel, items: [{ dishId, qty: 1, note: null, options: [] }], customerName: "Rina", expectedGrandTotal: 20_000 });
  const setChannel = (channel: "dine_in" | "takeaway", values: Record<string, unknown>) =>
    db.updateTable("store_channels").set(values).where("store_id", "=", STORE).where("channel", "=", channel).execute();

  beforeAll(async () => {
    process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString("base64");
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    dishId = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Susu", base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: dishId, sort_order: 0 }).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("never offers a channel hidden from guests, and still refuses a till-blocked one", async () => {
    // Dine in is the cashier's alone; takeaway is paid at the till, and the till takes nothing yet.
    await setChannel("dine_in", { guest_ordering: false, payment_timing: "pay_at_counter" });
    await setChannel("takeaway", { payment_timing: "pay_at_counter" });
    const page = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
    expect(page?.ordering).toMatchObject({ open: false, reason: "no_payment" });
    expect(page?.tenant.serviceModes).toEqual(["TAKEAWAY"]);
    await expect(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, line("takeaway"), NOON)).rejects.toMatchObject({ code: "no_payment" });
    await expect(placeGuestOrder(db, "nostro-cafe", TABLE, line("dine_in"), NOON)).rejects.toMatchObject({ code: "table_unavailable" });

    await db.insertInto("merchant_payment_methods").values({ merchant_id: MERCHANT, payment_method_code: "cash_at_counter" }).execute();
    const open = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
    expect(open?.ordering.reason).not.toBe("no_payment");
    expect(open?.tenant.serviceModes).toEqual(["TAKEAWAY"]);
    await expect(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, line("takeaway"), NOON)).resolves.toBeDefined();
    // Hidden from guests whatever the till holds.
    await expect(placeGuestOrder(db, "nostro-cafe", TABLE, line("dine_in"), NOON)).rejects.toMatchObject({ code: "table_unavailable" });
    expect(await db.selectFrom("orders").select("channel").where("store_id", "=", STORE).execute()).toEqual([{ channel: "takeaway" }]);
  });

  it("ships the payment methods of the channel the guest can order on, not of a blocked first one", async () => {
    // Saved while the till is still on: the save checks every channel's coverage, and the blocked state is set after.
    await saveMidtransAccount(db, OWNER, { enabled: true, environment: "sandbox", clientKey: "SB-Mid-client-TESTONLY12345678", serverKey: "SB-Mid-server-TESTONLYabcdWXYZ", merchantCode: "" });
    await db.deleteFrom("merchant_payment_methods").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").execute();
    // The store link offers dine in (counter QR, paid at the till: blocked) first, then takeaway paid online.
    await setChannel("dine_in", { guest_ordering: true, dine_in_mode: "counter", payment_timing: "pay_at_counter" });
    await setChannel("takeaway", { payment_timing: "pay_per_order" });
    const qris = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow();
    // QRIS is offered on takeaway only, so dine in would ship no method at all.
    await db.insertInto("store_payment_methods").values({ store_id: STORE, merchant_payment_method_id: qris.id, is_enabled: true, channels: ["takeaway"], sort_order: 0 }).execute();
    const page = await loadOrderPage(db, "nostro-cafe", CHOSEN);
    expect(page?.tenant.serviceModes).toEqual(["TAKEAWAY"]);
    expect(page?.tenant.guestPayment).toEqual({ TAKEAWAY: "online" });
    expect(page?.tenant.paymentChannels).toContain("QRIS");
  });
});
