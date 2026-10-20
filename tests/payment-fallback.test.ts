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
const { saveMidtransAccount } = await import("@/server/payments/gateway");
const { onlinePaymentFallback } = await import("@/server/payments/fallback");
const { pushBlocker } = await import("@/server/pos/jobs");
const { registerCounterDevice } = await import("@/server/counter/auth");
const { handleCounterRequest } = await import("@/server/counter/http");
const { hashPassword } = await import("@/server/auth/password");
const { salesReport } = await import("@/server/reports/sales");
const { parseReportFilter } = await import("@/server/reports/filters");
const { checkoutMode } = await import("@/lib/ordering/checkout-mode");
const { getOrderingCopy } = await import("@/lib/ordering/copy");

/*
 * A channel set to "bayar tiap pesan" while the merchant has no payment gateway is paid at the counter
 * for now (ADR-034, #162, PM decision option b). One test per condition the PM set:
 *   1. the order is saved as a pay-at-counter order: Counter sees it, the POS gets it as such;
 *   2. the guest is offered "Bayar di kasir", never online payment;
 *   3. Studio says so until a gateway is on, and then the same channel is paid online with no change;
 *   4. the money is recorded with the method really used at the till.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const DAY = "2026-09-26";
const NOON = new Date(`${DAY}T12:00:00+07:00`);
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const OWNER = { merchantId: MERCHANT, membershipId: null, permissions: new Set(["payment.config", "integration.manage"]) };
const PASSWORD = "kasir-nostro-2026";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

describe.skipIf(!testDatabaseUrl)("pay-first channel without a gateway is paid at the counter (ADR-034)", () => {
  let db: Kysely<DB>;
  let dishId = "";
  let orderId = "";
  let deviceToken = "";
  let session = "";

  const order = () =>
    parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items: [{ dishId, qty: 2, note: null, options: [] }], customerName: "Rina", expectedGrandTotal: 40_000 });
  const storedTiming = async () =>
    (await db.selectFrom("store_channels").select("payment_timing").where("store_id", "=", STORE).where("channel", "=", "takeaway").executeTakeFirstOrThrow()).payment_timing;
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
    await db.insertInto("merchant_payment_methods").values({ merchant_id: MERCHANT, payment_method_code: "cash_at_counter" }).onConflict((oc) => oc.doNothing()).execute();
    // Nostro's POS, so a counter order gets a push job.
    const integration = await db.insertInto("integrations").values({ merchant_id: MERCHANT, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: integration.id, entity_type: "store", entity_id: STORE, external_code: "NOSTRO-TEBET" },
        { integration_id: integration.id, entity_type: "dish", entity_id: dishId, external_code: "KS-01" },
      ])
      .execute();
    // The owner chose "bayar tiap pesan", and no gateway is connected yet.
    await db.updateTable("store_channels").set({ payment_timing: "pay_per_order" }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();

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

  it("1. saves the order as a pay-at-counter order and shows it on Counter, without changing the channel; the POS waits for the payment (#442)", async () => {
    const placed = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON);
    orderId = placed.order.id;
    expect(placed.order.payment).toBeFalsy();
    const row = await db.selectFrom("orders").select(["status", "payment_status"]).where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(row).toEqual({ status: "placed", payment_status: "pay_at_counter" });
    // Owed at the counter, so not for ESB yet (owner, 20 Okt: "harus lunas baru kirim").
    expect(pushBlocker(row)).toMatch(/payment pay_at_counter before push/);
    // Paid per order at the counter: it reaches the kitchen and the POS once it is paid (R-ORD-5-04).
    expect(pushBlocker({ ...row, kitchen_awaits_payment: true })).toMatch(/awaits payment/);
    const jobs = await db.selectFrom("integration_jobs").select("id").where("entity_id", "=", orderId).execute();
    expect(jobs).toEqual([]);
    expect(await db.selectFrom("payments").select("id").where("order_id", "=", orderId).execute()).toEqual([]);
    expect((await call("GET", "orders?scope=open")).map((o: Loose) => o.id)).toContain(orderId);
    // Counter is told what guests get now; the stored choice is kept.
    expect((await call("GET", "store-config")).channels.find((c: Loose) => c.channel === "takeaway").paymentTiming).toBe("pay_at_counter");
    expect(await storedTiming()).toBe("pay_per_order");
  });

  it("2. offers the guest 'Bayar di kasir' and no online payment", async () => {
    const page = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
    expect(page?.tenant.guestPayment).toMatchObject({ TAKEAWAY: "counter" });
    expect(page?.tenant.onlinePayment).toBeUndefined();
    expect(checkoutMode(page!.tenant, "TAKEAWAY", "production")).toEqual({ kind: "server", payment: "counter" });
    // A page opened while a gateway was still on sends the guest to the counter too.
    expect(checkoutMode({ guestPayment: { TAKEAWAY: "online" } }, "TAKEAWAY", "production")).toEqual({ kind: "server", payment: "counter" });
    expect((await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: order().items }, NOON)).payment).toBe("counter");
    expect(getOrderingCopy("id").payAtCounterTitle).toBe("Bayar di kasir");
  });

  it("4. records the method really used at the till, never 'online'", async () => {
    await call("POST", "payments", { id: randomUUID(), orderId, method: "cash_at_counter", amount: 40_000, tendered: 50_000 });
    const payments = await db
      .selectFrom("payments as p")
      .innerJoin("merchant_payment_methods as m", "m.id", "p.merchant_payment_method_id")
      .select(["m.payment_method_code", "p.status"])
      .where("p.order_id", "=", orderId)
      .execute();
    expect(payments).toEqual([{ payment_method_code: "cash_at_counter", status: "paid" }]);
    // Paid in full, so it goes to the POS now (#442).
    expect(await db.selectFrom("integration_jobs").select("id").where("entity_id", "=", orderId).execute()).toHaveLength(1);
    const report = await salesReport(db, { merchantId: MERCHANT, storeIds: null }, parseReportFilter({ from: DAY, to: DAY }, DAY));
    expect(report.payments).toEqual([expect.objectContaining({ method: "cash_at_counter", amount: 40_000 })]);
  });

  it("3. tells Studio until a gateway is on, then pays the same channel online with no change to it", async () => {
    // Tunai is on (beforeAll), so guests pay at the counter on both of the seed's pay-first channels.
    expect(await onlinePaymentFallback(db, MERCHANT)).toMatchObject({ state: "counter", reason: "none", all: true });
    // Another merchant's state is its own.
    expect(await onlinePaymentFallback(db, randomUUID())).toBeNull();

    await db.insertInto("merchant_payment_methods").values({ merchant_id: MERCHANT, payment_method_code: "qris" }).onConflict((oc) => oc.doNothing()).execute();
    await db.updateTable("merchant_payment_methods").set({ is_enabled: true }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").execute();
    await saveMidtransAccount(db, OWNER, { enabled: true, environment: "sandbox", clientKey: "SB-Mid-client-TESTONLY12345678", serverKey: "SB-Mid-server-TESTONLYabcdWXYZ", merchantCode: "" });

    expect(await onlinePaymentFallback(db, MERCHANT)).toBeNull();
    // A production build does not take payment on sandbox keys (#336): Studio says why, not "belum tersambung" (review of #338).
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(await onlinePaymentFallback(db, MERCHANT)).toMatchObject({ state: "counter", reason: "sandbox" });
    } finally {
      vi.unstubAllEnvs();
    }
    const page = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
    expect(page?.tenant.guestPayment).toMatchObject({ TAKEAWAY: "online" });
    expect(page?.tenant.onlinePayment).toBeDefined();
    expect((await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: order().items }, NOON)).payment).toBe("online");
    expect((await call("GET", "store-config")).channels.find((c: Loose) => c.channel === "takeaway").paymentTiming).toBe("pay_per_order");
    expect(await storedTiming()).toBe("pay_per_order");

    // Switched off again: back to the counter, still without touching the channel.
    await saveMidtransAccount(db, OWNER, { enabled: false, environment: "sandbox", clientKey: "SB-Mid-client-TESTONLY12345678", serverKey: "", merchantCode: "" });
    expect(await onlinePaymentFallback(db, MERCHANT)).toMatchObject({ state: "counter", reason: "none" });
    expect((await loadOrderPage(db, "nostro-cafe", TAKEAWAY))?.tenant.guestPayment).toMatchObject({ TAKEAWAY: "counter" });
  });
});
