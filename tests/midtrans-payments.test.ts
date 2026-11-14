import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import type { CounterContext } from "@/server/counter/context";
import type { CounterDevice } from "@/server/counter/auth";
import type { MidtransHttpRequest, MidtransHttpResponse } from "@/server/payments/midtrans/transport";
import type { ProviderPaymentStatus } from "@/lib/integrations/payment-provider";

import type { GatewayCredentials } from "@/server/payments/gateway";
type MidtransCreds = { environment: "sandbox" | "production"; serverKey: string };

vi.mock("server-only", () => ({}));
// Kitchen tickets belong to Servana Counter; here they are counted, to show a paid order prints once and an unpaid one never.
const kitchen = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@/server/counter/printing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/counter/printing")>();
  return {
    ...actual,
    queueKitchenTicketsForOrder: async (...args: Parameters<typeof actual.queueKitchenTicketsForOrder>) => {
      kitchen.calls.push(args[2]);
      return actual.queueKitchenTicketsForOrder(...args);
    },
  };
});

const { getGuestOrder, parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
type GuestOrderError = import("@/server/order/place").GuestOrderError;
const { loadOrderPage } = await import("@/server/order/menu");
const { getGatewayAccount, saveMidtransAccount } = await import("@/server/payments/gateway");
const { MidtransPaymentProvider } = await import("@/server/payments/midtrans/adapter");
const { handleMidtransNotification } = await import("@/server/payments/midtrans/notify");
const { midtransSignature } = await import("@/server/payments/midtrans/signature");
const { countPendingRefunds, listPendingRefunds, markRefunded } = await import("@/server/payments/refunds");
const { applyProviderStatus, cancelGuestPayment, checkOrderPayment, checkPaymentNow, checkOverduePayment, sweepExpiredPayments, EXPIRY_GRACE_MS } = await import("@/server/payments/online");
const { guestLeftPayments } = await import("@/server/payments/pay/history");
const { guestStatusView } = await import("@/lib/ordering/status-view");
const { payFirstRule } = await import("@/server/payments/methods");
const { getPublicGateway, publicGatewayState } = await import("@/server/payments/gateway");
const { recordTelemetry, stopRecordingTelemetry } = await import("@/server/telemetry/posthog");
const { PaymentConfigError, saveMerchantMethods, saveStoreMethods } = await import("@/server/payments/methods");
const { listCounterPaymentMethods, takePayment } = await import("@/server/counter/payments");
const { applyDiscount, cancelOrder, voidItems } = await import("@/server/counter/orders");
const { CounterError } = await import("@/server/counter/errors");
const { registerCounterDevice } = await import("./counter-device");

/*
 * Stores paid online first, end to end against PostgreSQL and a fake Midtrans (ADR-034): the order is
 * saved waiting for payment, one Snap payment is opened, a signed notification is confirmed with a
 * status check, and only then does the order reach the kitchen.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
// Made-up keys with the sandbox shape. Nothing here reaches Midtrans.
const SERVER_KEY = "SB-Mid-server-TESTONLYabcdWXYZ";
const CLIENT_KEY = "SB-Mid-client-TESTONLY12345678";
// The merchant's owner holds every permission, among them payment.config and integration.manage.
const OWNER = { merchantId: MERCHANT, membershipId: null, permissions: new Set(["payment.config", "integration.manage"]) };
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";

/** Answers like Midtrans: Snap hands out a token; the status API knows a transaction once the test "pays" it. */
class FakeMidtrans {
  readonly snapBodies: Record<string, unknown>[] = [];
  readonly statusCalls: string[] = [];
  readonly transactions = new Map<string, Record<string, unknown>>();
  readonly snapFailures: MidtransHttpResponse[] = [];
  readonly keysSeen = new Set<string>();
  /** Refund and cancel calls, in order, with the body Midtrans received (#489). */
  readonly refundCalls: { url: string; idempotencyKey: string | undefined; body: Record<string, unknown> | null }[] = [];
  /** What the refund call answers; a success unless a test says otherwise. */
  refundAnswer: ((orderId: string) => MidtransHttpResponse) | null = null;

  transport = async (request: MidtransHttpRequest): Promise<MidtransHttpResponse> => {
    const auth = Buffer.from((request.headers.authorization ?? "").replace("Basic ", ""), "base64").toString();
    this.keysSeen.add(auth);
    if (auth !== `${SERVER_KEY}:`) return { status: 401, body: { error_messages: ["Access denied"] } };
    const action = /\/v2\/([^/]+)\/(refund|cancel)$/.exec(request.url);
    if (request.method === "POST" && action) {
      const orderId = decodeURIComponent(action[1]);
      this.refundCalls.push({ url: request.url, idempotencyKey: request.headers["idempotency-key"], body: request.body ? (JSON.parse(request.body) as Record<string, unknown>) : null });
      if (action[2] === "cancel") {
        this.transactions.set(orderId, { ...this.transactions.get(orderId), transaction_status: "cancel" });
        return { status: 200, body: { status_code: "200", order_id: orderId, transaction_id: `tx-${orderId}`, transaction_status: "cancel" } };
      }
      if (this.refundAnswer) return this.refundAnswer(orderId);
      return { status: 200, body: { status_code: "200", status_message: "Success, refund request is approved", order_id: orderId, transaction_status: "refund", refund_chargeback_id: 4321 } };
    }
    if (request.method === "POST") {
      const body = JSON.parse(request.body!) as { transaction_details: { order_id: string } };
      this.snapBodies.push(body);
      const failure = this.snapFailures.shift();
      if (failure) return failure;
      const id = body.transaction_details.order_id;
      return { status: 201, body: { token: `tok-${id}`, redirect_url: `https://app.sandbox.midtrans.com/snap/v4/redirection/tok-${id}` } };
    }
    const orderId = decodeURIComponent(request.url.split("/v2/")[1].replace("/status", ""));
    this.statusCalls.push(orderId);
    const transaction = this.transactions.get(orderId);
    if (!transaction) return { status: 200, body: { status_code: "404", status_message: "Transaction doesn't exist." } };
    return { status: 200, body: { status_code: "200", order_id: orderId, ...transaction } };
  };

  /** The guest paid (or the gateway moved the transaction on). */
  set(orderId: string, amount: number, status: string, extra: Record<string, unknown> = {}) {
    this.transactions.set(orderId, {
      transaction_id: `tx-${orderId}`,
      transaction_status: status,
      gross_amount: `${amount}.00`,
      payment_type: "qris",
      ...extra,
    });
  }
}

/** A notification as Midtrans would send it, signed with the merchant's server key unless told otherwise. */
function notification(orderId: string, amount: number, status: string, extra: Record<string, string> = {}, key = SERVER_KEY) {
  const grossAmount = `${amount}.00`;
  const statusCode = status === "settlement" || status === "capture" ? "200" : status === "pending" ? "201" : status === "expire" ? "407" : "202";
  return {
    transaction_time: "2026-09-26 12:01:00",
    transaction_status: status,
    transaction_id: `tx-${orderId}`,
    status_message: "midtrans payment notification",
    status_code: statusCode,
    signature_key: midtransSignature(orderId, statusCode, grossAmount, key),
    payment_type: "qris",
    order_id: orderId,
    merchant_id: "G000000000",
    gross_amount: grossAmount,
    currency: "IDR",
    ...extra,
  };
}

describe.skipIf(!testDatabaseUrl)("Midtrans payments for stores paid online first, against PostgreSQL", () => {
  let db: Kysely<DB>;
  let midtrans: FakeMidtrans;
  let kopi = "";
  const options = () => ({ providerFactory: (credentials: GatewayCredentials) => new MidtransPaymentProvider(credentials as MidtransCreds, midtrans.transport), finishUrl: (id: string) => `https://order.example.test/order/nostro-cafe/status/${id}` });
  const deps = () => ({ providerFactory: options().providerFactory });

  const cart = (qty = 1): { dishId: string; qty: number; note: string | null; options: never[] }[] => [{ dishId: kopi, qty, note: null, options: [] }];
  async function place(input: { key?: string; qty?: number; paymentChannel?: string; expected?: number; items?: ReturnType<typeof cart> } = {}, at = NOON) {
    const items = input.items ?? cart(input.qty);
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items }, at);
    const parsed = parseGuestOrderInput({
      idempotencyKey: input.key ?? randomUUID(),
      channel: "takeaway",
      items,
      customerName: "Sari",
      expectedGrandTotal: input.expected ?? quote.grandTotal,
      paymentChannel: input.paymentChannel ?? "QRIS",
    });
    return { quote, input: parsed, result: await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, parsed, at, options()) };
  }

  const orderRow = (id: string) => db.selectFrom("orders").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const paymentsOf = (orderId: string) => db.selectFrom("payments").selectAll().where("order_id", "=", orderId).orderBy("created_at").execute();
  const refundsOf = (orderId: string) => db.selectFrom("refunds").selectAll().where("order_id", "=", orderId).execute();
  const stockOnHand = async () =>
    Number((await db.selectFrom("store_stock").select("qty_on_hand").where("store_id", "=", STORE).where("dish_id", "=", kopi).executeTakeFirstOrThrow()).qty_on_hand);
  // Kopi's recipe takes 18 g of beans (ADR-051); the store's beans on hand, in thousandths of a gram.
  let beans = "";
  const beansOnHand = async () =>
    Number(
      (await db.selectFrom("ingredient_stock").select("qty_on_hand_milli").where("store_id", "=", STORE).where("ingredient_id", "=", beans).executeTakeFirst())?.qty_on_hand_milli ?? 0,
    );

  /** A cashier with an open shift on a paired Counter device, made once; `counter(trx, now)` is a command's context. */
  let cashier: { userId: string; membershipId: string; deviceId: string } | null = null;
  async function counterFor() {
    if (!cashier) {
      const user = await db.insertInto("users").values({ email: `kasir-${randomUUID()}@nostro.test`, full_name: "Kasir Uji" }).returning("id").executeTakeFirstOrThrow();
      const membership = await db
        .insertInto("memberships")
        .values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" })
        .returning("id")
        .executeTakeFirstOrThrow();
      const { deviceId } = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-77", name: "Kasir uji" }, NOON);
      await db.insertInto("cashier_shifts").values({ store_id: STORE, device_id: deviceId, opened_by: membership.id, opened_at: NOON }).execute();
      cashier = { userId: user.id, membershipId: membership.id, deviceId };
    }
    const { userId, membershipId, deviceId } = cashier;
    return (trx: Kysely<DB>, now: Date = NOON): CounterContext => ({
      db: trx,
      device: { id: deviceId, code: "POS-77", name: "Kasir uji", storeId: STORE, storeCode: "TBT", storeName: "Nostro Cafe Tebet", timezone: "Asia/Jakarta", merchantId: MERCHANT, merchantSlug: "nostro-cafe", merchantName: "Nostro Cafe" },
      actor: { sessionId: null, membershipId, userId, fullName: "Kasir Uji", email: "kasir@nostro.test", roleName: "Owner", permissions: new Set(["payment.take", "order.void", "order.discount", "order.cancel"]) },
      now,
      at: now,
      offline: false,
      orderBaseUrl: null,
    });
  }
  /** Runs a Counter action in its own transaction, as a command does, and returns its result or error. */
  const atCounter = async <T,>(now: Date, action: (ctx: CounterContext) => Promise<T>): Promise<T | Error> => {
    const counter = await counterFor();
    return db.transaction().execute((trx) => action(counter(trx, now))).catch((e: Error) => e);
  };
  /** Just past a payment's time and the grace the sweep gives it. */
  const pastGrace = async (orderId: string) => new Date(new Date((await paymentsOf(orderId))[0].expires_at!).getTime() + EXPIRY_GRACE_MS);
  /** What the status API answers once the guest paid, as the provider adapter maps it. */
  const settled = (paymentId: string, amount: number): ProviderPaymentStatus => ({
    providerPaymentId: paymentId,
    state: "paid",
    transactionId: `tx-${paymentId}`,
    grossAmountRupiah: amount,
    methodCode: "qris",
    paymentType: "qris",
    rawStatus: "settlement",
    fraudStatus: null,
  });
  /** A gate one side of a race opens for the other. */
  const gate = () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { opened, open };
  };
  /** Waits until another connection to this database is blocked on a lock (other vitest workers share the server), and says which kinds of lock it waits for. */
  async function blockedOn(): Promise<string[]> {
    for (let i = 0; i < 200; i++) {
      const { rows } = await sql<{ locktype: string }>`SELECT l.locktype FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE NOT l.granted AND l.pid <> pg_backend_pid() AND a.datname = current_database()`.execute(db);
      if (rows.length) return rows.map((r) => r.locktype);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("no connection was blocked");
  }

  beforeAll(async () => {
    process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString("base64");
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    // These suites are about the order, not the contact form: their takeaway guests leave the phone empty (#164 covers the requirement).
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    kopi = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Susu Gula Aren", base_price: 20_000, track_stock: true }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: kopi, sort_order: 0 }).execute();
    await db.insertInto("stock_movements").values({ store_id: STORE, dish_id: kopi, type: "stock_in", qty: "50" }).execute();
    beans = (await db.insertInto("ingredients").values({ merchant_id: MERCHANT, name: "Biji kopi", unit: "g", pack_cost: 250_000, pack_qty_milli: 1_000_000 }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: kopi, ingredient_id: beans, qty_milli: 18_000 }).execute();
    await db.insertInto("charge_rules").values({ merchant_id: MERCHANT, type: "tax", code: "pb1", name: "PB1 10%", sequence: 1, base: "subtotal", rate: "10.000" }).execute();
    await db
      .insertInto("store_hours")
      .values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" })))
      .execute();
    // DANA is on for the merchant, but has no confirmed Snap rail. Cash and EDC cards are taken at the counter.
    await db
      .insertInto("merchant_payment_methods")
      .values(["dana", "cash_at_counter", "edc_debit"].map((code) => ({ merchant_id: MERCHANT, payment_method_code: code })))
      .execute();
  });

  beforeEach(() => {
    midtrans = new FakeMidtrans();
    kitchen.calls.length = 0;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("takes payment at the counter until the merchant connects Midtrans (ADR-034)", async () => {
    const page = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
    expect(page?.tenant).toMatchObject({ preview: true, guestPayment: { TAKEAWAY: "counter" } });
    expect(page?.tenant.onlinePayment).toBeUndefined();
    expect((await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: cart() }, NOON)).payment).toBe("counter");
  });

  it("stores the merchant's server key encrypted, shows only its last four characters, and refuses mistakes", async () => {
    const save = (input: Partial<Parameters<typeof saveMidtransAccount>[2]>) =>
      saveMidtransAccount(db, OWNER, { enabled: true, environment: "sandbox", clientKey: CLIENT_KEY, serverKey: SERVER_KEY, merchantCode: "", ...input });

    await expect(save({ serverKey: "" })).rejects.toThrow("Isi server key");
    await expect(save({ serverKey: "Mid-server-TESTONLYabcdWXYZ" })).rejects.toBeInstanceOf(PaymentConfigError);
    await expect(save({ clientKey: SERVER_KEY })).rejects.toThrow("SB-Mid-client-");
    await save({});

    const secret = await db.selectFrom("integration_secrets").selectAll().executeTakeFirstOrThrow();
    expect(secret.ciphertext).not.toContain(SERVER_KEY);
    expect(secret.ciphertext).not.toContain("TESTONLY");
    // The hint is the key's last four characters and nothing more.
    expect(secret).toMatchObject({ merchant_id: MERCHANT, hint: SERVER_KEY.slice(-4) });
    expect(secret.hint).toBe("WXYZ");
    const account = await getGatewayAccount(db, MERCHANT);
    expect(account).toMatchObject({ enabled: true, environment: "sandbox", clientKey: CLIENT_KEY, serverKeyHint: "WXYZ" });
    expect(JSON.stringify(account)).not.toContain(SERVER_KEY);
    // The audit log records which key, never the key.
    const audit = await db.selectFrom("settings_audit_log").select(["new_value"]).where("table_name", "=", "integrations").execute();
    expect(JSON.stringify(audit)).not.toContain(SERVER_KEY);

    // A blank key keeps the stored one; switching mode needs a new key.
    await save({ serverKey: "", merchantCode: "G123456789" });
    expect((await db.selectFrom("integration_secrets").select("ciphertext").executeTakeFirstOrThrow()).ciphertext).toBe(secret.ciphertext);
    await expect(save({ serverKey: "", environment: "production", clientKey: "Mid-client-TESTONLY12345678" })).rejects.toThrow("Mode berubah");

    // Methods Midtrans can take are now linked to it; cash, EDC cards and DANA are not.
    const methods = await db.selectFrom("merchant_payment_methods").select(["payment_method_code", "integration_id"]).where("merchant_id", "=", MERCHANT).execute();
    const linked = Object.fromEntries(methods.map((m) => [m.payment_method_code, m.integration_id]));
    expect(linked).toEqual({
      qris: account!.integrationId,
      gopay: account!.integrationId,
      va_bca: account!.integrationId,
      dana: null,
      cash_at_counter: null,
      edc_debit: null,
    });
  });

  it("keeps cash and EDC cards on Counter after the merchant connects Midtrans", async () => {
    const methods = await listCounterPaymentMethods({ db, device: { merchantId: MERCHANT, storeId: STORE } as CounterDevice });
    expect(methods.map((m) => m.code)).toEqual(["cash_at_counter", "edc_debit"]);
  });

  it("gives the guest page the client key and Snap script, never the server key, and hides methods Midtrans cannot take", async () => {
    const page = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
    expect(page?.tenant.onlinePayment).toEqual({ provider: "midtrans", clientKey: CLIENT_KEY, scriptUrl: "https://app.sandbox.midtrans.com/snap/snap.js" });
    expect(page?.tenant.preview).toBe(false);
    expect(JSON.stringify(page)).not.toContain(SERVER_KEY);
    expect(page?.tenant.paymentChannels).toEqual(expect.arrayContaining(["QRIS", "GOPAY", "VIRTUAL_ACCOUNT"]));
    expect(page?.tenant.paymentChannels).not.toContain("DANA");
    expect((await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: cart() }, NOON)).payment).toBe("online");
  });

  it("saves the order waiting for payment and opens one Snap payment for the exact total; nothing reaches the kitchen", async () => {
    const stockBefore = await stockOnHand();
    const { quote, result } = await place({ qty: 2 });
    const order = result.order;
    // 2 × 20.000 + PB1 10%.
    expect(quote.grandTotal).toBe(44_000);
    expect(order).toMatchObject({ status: "pending_payment", paymentStatus: "pending", grandTotal: 44_000 });
    expect(order.payment).toMatchObject({ status: "pending", token: `tok-${order.payment!.paymentId}` });
    expect(order.payment!.redirectUrl).toMatch(/^https:\/\/app\.sandbox\.midtrans\.com\//);

    const [payment] = await paymentsOf(order.id);
    expect(payment).toMatchObject({ status: "pending", amount: "44000", provider_ref: payment.id, idempotency_key: `order:${order.id}:payment:1` });
    expect(new Date(payment.expires_at!).getTime() - NOON.getTime()).toBe(15 * 60_000);
    expect(midtrans.snapBodies).toHaveLength(1);
    expect(midtrans.snapBodies[0]).toMatchObject({
      transaction_details: { order_id: payment.id, gross_amount: 44_000 },
      enabled_payments: ["other_qris"],
      expiry: { unit: "minutes", duration: 15 },
      callbacks: { finish: `https://order.example.test/order/nostro-cafe/status/${order.id}` },
      item_details: [
        { id: kopi, name: "Kopi Susu Gula Aren", price: 20_000, quantity: 2 },
        { id: "charge-1", name: "PB1 10%", price: 4_000, quantity: 1 },
      ],
    });
    expect(kitchen.calls).toEqual([]);
    expect(await stockOnHand()).toBe(stockBefore);
  });

  it("places an Rp0 cart with no payment: no Snap, no pending_payment order, and on to the kitchen (#547)", async () => {
    const category = await db.selectFrom("categories").select("id").where("merchant_id", "=", MERCHANT).where("name", "=", "Kopi").executeTakeFirstOrThrow();
    const air = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Air Mineral Gratis", base_price: 0 }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: air, sort_order: 1 }).execute();
    const items = [{ dishId: air, qty: 1, note: null, options: [] as never[] }];
    const key = randomUUID();
    const { quote, result } = await place({ key, items });
    // The channel is still paid online first; the total says there is nothing to pay.
    expect(quote).toMatchObject({ grandTotal: 0, payment: "online", nothingDue: true });
    expect(result).toMatchObject({ created: true, order: { status: "placed", paymentStatus: "pay_at_counter", grandTotal: 0, payment: null, nothingDue: true } });
    expect(await paymentsOf(result.order.id)).toEqual([]);
    expect(midtrans.snapBodies).toEqual([]);
    expect(await orderRow(result.order.id)).toMatchObject({ status: "placed", kitchen_awaits_payment: false });
    expect(kitchen.calls).toEqual([result.order.id]);
    // Nothing to pay is paid in full, so it is paid now.
    // A retried checkout returns the same order, still with no payment.
    const again = await place({ key, items });
    expect(again.result).toMatchObject({ created: false, order: { id: result.order.id, status: "placed", payment: null } });
    expect(await paymentsOf(result.order.id)).toEqual([]);
    expect(midtrans.snapBodies).toEqual([]);
    expect(await db.selectFrom("orders").select("id").where("idempotency_key", "=", key).where("status", "=", "pending_payment").execute()).toEqual([]);
  });

  it("returns the same order and the same Snap token for a repeated or double-tapped checkout", async () => {
    const key = randomUUID();
    const [first, second] = await Promise.all([place({ key }), place({ key })]);
    expect(first.result.order.id).toBe(second.result.order.id);
    expect(first.result.order.payment?.token).toBeTruthy();
    const again = await place({ key });
    expect(again.result).toMatchObject({ created: false, order: { id: first.result.order.id, payment: { token: first.result.order.payment!.token } } });
    expect(await paymentsOf(first.result.order.id)).toHaveLength(1);
    expect(midtrans.snapBodies).toHaveLength(1);
  });

  it("refuses a payment method the store cannot take through Midtrans, and saves nothing", async () => {
    const key = randomUUID();
    const error = await place({ key, paymentChannel: "DANA" }).catch((e) => e);
    expect(error).toMatchObject({ code: "payment_method_unavailable" });
    expect(await db.selectFrom("orders").select("id").where("idempotency_key", "=", key).execute()).toEqual([]);
  });

  it("offers Bayar di kasir (CASHAC) beside QRIS, last for a store with no saved list and where Studio put it otherwise, and takes the order at the counter (PAY-10c)", async () => {
    const saved = (order: ["qris" | "pay_at_counter", ...("qris" | "pay_at_counter")[]]) =>
      db.insertInto("store_pay_channels").values([...order, ...(["virtual_account", "ewallet", "card"] as const)].map((channel, sort_order) => ({ store_id: STORE, channel, is_enabled: channel === "qris" || channel === "pay_at_counter", sort_order }))).execute();
    try {
      // Nothing saved: guests get what they got before, and Bayar di kasir (always on) comes last, so the first card stays the default.
      const before = (await loadOrderPage(db, "nostro-cafe", TAKEAWAY))!.tenant.paymentChannels;
      expect(before.at(-1)).toBe("CASHAC");
      expect(before.slice(0, -1)).not.toContain("CASHAC");

      await saved(["pay_at_counter", "qris"]);
      const channels = (await loadOrderPage(db, "nostro-cafe", TAKEAWAY))!.tenant.paymentChannels;
      expect(channels.slice(0, 2)).toEqual(["CASHAC", "QRIS"]);

      const { result } = await place({ paymentChannel: "CASHAC" });
      const order = await orderRow(result.order.id);
      expect(order.status).toBe("placed");
      expect(order.payment_status).toBe("pay_at_counter");
      expect(await paymentsOf(order.id)).toEqual([]);
    } finally {
      await db.deleteFrom("store_pay_channels").where("store_id", "=", STORE).execute();
    }
  });

  it("refuses Bayar di kasir at checkout, and hides it, when the till cannot take money any more (review of #1294)", async () => {
    await db.updateTable("merchant_payment_methods").set({ is_enabled: false }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "in", ["cash_at_counter", "edc_debit"]).execute();
    try {
      expect((await loadOrderPage(db, "nostro-cafe", TAKEAWAY))?.tenant.paymentChannels).not.toContain("CASHAC");
      const key = randomUUID();
      expect(await place({ key, paymentChannel: "CASHAC" }).catch((e) => e)).toMatchObject({ code: "payment_method_unavailable" });
      expect(await db.selectFrom("orders").select("id").where("idempotency_key", "=", key).execute()).toEqual([]);
    } finally {
      await db.updateTable("merchant_payment_methods").set({ is_enabled: true }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "in", ["cash_at_counter", "edc_debit"]).execute();
    }
  });

  it("hides a channel Studio switched off and refuses it at checkout (R-PCG-05)", async () => {
    await db.insertInto("store_pay_channels").values([["pay_at_counter", true], ["qris", false], ["virtual_account", false], ["ewallet", false], ["card", false]].map(([channel, is_enabled], sort_order) => ({ store_id: STORE, channel: channel as string, is_enabled: is_enabled as boolean, sort_order }))).execute();
    try {
      expect((await loadOrderPage(db, "nostro-cafe", TAKEAWAY))?.tenant.paymentChannels).toEqual(["CASHAC"]);
      expect(await place({ paymentChannel: "QRIS" }).catch((e) => e)).toMatchObject({ code: "payment_method_unavailable" });
    } finally {
      await db.deleteFrom("store_pay_channels").where("store_id", "=", STORE).execute();
    }
  });

  it("marks the order paid only after a signed notification is confirmed by the status API, then queues the kitchen once", async () => {
    const stockBefore = await stockOnHand();
    const beansBefore = await beansOnHand();
    const { result } = await place();
    const order = result.order;
    const paymentId = order.payment!.paymentId;

    // Midtrans says the guest paid.
    midtrans.set(paymentId, order.grandTotal, "settlement");
    const body = notification(paymentId, order.grandTotal, "settlement");
    expect(await handleMidtransNotification(db, body, deps(), NOON)).toEqual({ status: 200, outcome: "paid" });
    expect(midtrans.statusCalls).toEqual([paymentId]);

    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    const [payment] = await paymentsOf(order.id);
    expect(payment).toMatchObject({
      status: "paid",
      provider_transaction_id: `tx-${paymentId}`,
      provider_status: "settlement",
      provider_payment_type: "qris",
      verified_via: "notification",
    });
    expect(kitchen.calls).toEqual([order.id]);
    expect(await stockOnHand()).toBe(stockBefore - 1);
    // Its ingredients go with it, valued at the purchase price: 18 g at Rp250 per g.
    expect(await beansOnHand()).toBe(beansBefore - 18_000);
    expect(await db.selectFrom("ingredient_movements").select(["type", "value"]).where("order_id", "=", order.id).execute()).toEqual([{ type: "sale", value: "-4500" }]);

    // The event is kept for audit, without its signature.
    const events = await db.selectFrom("webhook_events").selectAll().where("external_event_id", "like", `tx-${paymentId}%`).execute();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ signature_valid: true, event_type: "settlement", error: null });
    expect(JSON.stringify(events[0].payload)).not.toContain(body.signature_key);

    // Midtrans resends it: nothing happens twice.
    expect(await handleMidtransNotification(db, body, deps(), NOON)).toEqual({ status: 200, outcome: "duplicate" });
    expect(kitchen.calls).toEqual([order.id]);
    expect(await stockOnHand()).toBe(stockBefore - 1);
    expect(await beansOnHand()).toBe(beansBefore - 18_000);
    expect(midtrans.statusCalls).toHaveLength(1);

    // The guest's status page shows it paid.
    const guest = await getGuestOrder(db, MERCHANT, order.id);
    expect(guest).toMatchObject({ status: "placed", paymentStatus: "paid", payment: { status: "paid", token: null } });

    // Midtrans was only ever called with the merchant's own server key (Snap and the status API both
    // authenticate with it), and it went nowhere else: not to the guest, the Studio account view or the audit log.
    expect([...midtrans.keysSeen]).toEqual([`${SERVER_KEY}:`]);
    expect(JSON.stringify(guest)).not.toContain(SERVER_KEY);
    expect(JSON.stringify(await loadOrderPage(db, "nostro-cafe", TAKEAWAY))).not.toContain(SERVER_KEY);
    const account = await getGatewayAccount(db, MERCHANT);
    expect(account?.serverKeyHint).toBe("WXYZ");
    expect(JSON.stringify(account)).not.toContain(SERVER_KEY);
    expect(JSON.stringify(await db.selectFrom("settings_audit_log").selectAll().execute())).not.toContain(SERVER_KEY);
  });

  it("refuses an unsigned notification, and the real one still counts afterwards", async () => {
    const { result } = await place();
    const paymentId = result.order.payment!.paymentId;
    midtrans.set(paymentId, result.order.grandTotal, "settlement");

    const events = async () => Number((await db.selectFrom("webhook_events").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);
    const stored = await events();
    const forged = notification(paymentId, result.order.grandTotal, "settlement", {}, "SB-Mid-server-SOMEONEELSE00000");
    expect(await handleMidtransNotification(db, forged, deps(), NOON)).toEqual({ status: 401, outcome: "bad_signature" });
    expect(await handleMidtransNotification(db, { ...forged, signature_key: "0".repeat(128) }, deps(), NOON)).toEqual({ status: 401, outcome: "bad_signature" });
    // Nothing unsigned is stored, however often it is sent.
    expect(await events()).toBe(stored);
    expect(midtrans.statusCalls).toEqual([]);
    expect(await orderRow(result.order.id)).toMatchObject({ status: "pending_payment", payment_status: "pending" });

    expect(await handleMidtransNotification(db, notification(paymentId, result.order.grandTotal, "settlement"), deps(), NOON)).toMatchObject({ outcome: "paid" });
  });

  it("never applies a notification's own claim: a different amount, or a status API that disagrees, changes nothing", async () => {
    const { result } = await place();
    const order = result.order;
    const paymentId = order.payment!.paymentId;

    // Signed, but for another amount.
    expect(await handleMidtransNotification(db, notification(paymentId, order.grandTotal - 1_000, "settlement"), deps(), NOON)).toEqual({ status: 200, outcome: "amount_mismatch" });
    expect(midtrans.statusCalls).toEqual([]);

    // The notification says settled, but the status API has another amount.
    // It is answered 500 so Midtrans resends it, the event stays unprocessed with its reason, and a
    // resend runs again on the same row instead of being dropped as a duplicate. It is reported once.
    midtrans.set(paymentId, order.grandTotal + 5_000, "settlement");
    const mismatched = notification(paymentId, order.grandTotal, "settlement");
    const telemetry = recordTelemetry();
    try {
      expect(await handleMidtransNotification(db, mismatched, deps(), NOON)).toEqual({ status: 500, outcome: "rejected_mismatch" });
      expect(await handleMidtransNotification(db, mismatched, deps(), NOON)).toEqual({ status: 500, outcome: "rejected_mismatch" });
      expect(telemetry.filter((e) => e.event === "order.payment_notification_rejected")).toHaveLength(1);
    } finally {
      stopRecordingTelemetry();
    }
    const mismatchRows = await db.selectFrom("webhook_events").selectAll().where("external_event_id", "=", `tx-${paymentId}:settlement::200:${order.grandTotal}.00`).execute();
    expect(mismatchRows).toHaveLength(1);
    expect(mismatchRows[0]).toMatchObject({ processed_at: null, error: "status_mismatch" });

    // The notification says settled, but Midtrans still has it pending.
    midtrans.set(paymentId, order.grandTotal, "pending");
    expect(await handleMidtransNotification(db, notification(paymentId, order.grandTotal, "settlement", { transaction_id: "tx-other" }), deps(), NOON)).toEqual({ status: 200, outcome: "pending" });

    expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment", payment_status: "pending" });
    expect(kitchen.calls).toEqual([]);
    const errors = await db.selectFrom("webhook_events").select("error").where("external_event_id", "like", `tx-%`).where("error", "is not", null).execute();
    expect(errors.map((e) => e.error)).toEqual(expect.arrayContaining(["amount_mismatch", "status_mismatch"]));

    // Midtrans's answer is right again and the status page settles the payment: the open event is done.
    midtrans.set(paymentId, order.grandTotal, "settlement");
    expect(await checkOrderPayment(db, MERCHANT, order.id, deps(), new Date(NOON.getTime() + 60_000))).toMatchObject({ status: "paid" });
    const closed = await db.selectFrom("webhook_events").select(["processed_at", "error"]).where("external_event_id", "=", `tx-${paymentId}:settlement::200:${order.grandTotal}.00`).executeTakeFirstOrThrow();
    expect(closed.error).toBe("status_mismatch");
    expect(closed.processed_at).not.toBeNull();
  });

  it("holds a card capture under fraud review, and cancels the order when Midtrans denies it", async () => {
    const { result } = await place();
    const order = result.order;
    const paymentId = order.payment!.paymentId;

    midtrans.set(paymentId, order.grandTotal, "capture", { fraud_status: "challenge", payment_type: "credit_card" });
    expect(await handleMidtransNotification(db, notification(paymentId, order.grandTotal, "capture", { fraud_status: "challenge" }), deps(), NOON)).toMatchObject({ outcome: "needs_review" });
    expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment", payment_status: "pending" });

    midtrans.set(paymentId, order.grandTotal, "deny", { fraud_status: "deny", payment_type: "credit_card" });
    expect(await handleMidtransNotification(db, notification(paymentId, order.grandTotal, "deny", { fraud_status: "deny" }), deps(), NOON)).toMatchObject({ outcome: "ended" });
    expect(await orderRow(order.id)).toMatchObject({ status: "cancelled", payment_status: "unpaid", cancel_reason: "payment_failed" });
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "failed", provider_fraud_status: "deny" });
    expect(kitchen.calls).toEqual([]);
  });

  it("confirms with Midtrans when the status page asks, without trusting the browser", async () => {
    const { result } = await place();
    const order = result.order;
    const paymentId = order.payment!.paymentId;

    // The guest came back from Snap, but has not paid: nothing changes.
    expect(await checkOrderPayment(db, MERCHANT, order.id, deps(), new Date(NOON.getTime() + 60_000))).toMatchObject({ status: "pending" });
    expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment" });

    // Asked again at once, Midtrans is not asked twice.
    await checkOrderPayment(db, MERCHANT, order.id, deps(), new Date(NOON.getTime() + 61_000));
    expect(midtrans.statusCalls).toEqual([paymentId]);

    midtrans.set(paymentId, order.grandTotal, "settlement");
    expect(await checkOrderPayment(db, MERCHANT, order.id, deps(), new Date(NOON.getTime() + 70_000))).toMatchObject({ status: "paid" });
    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    expect((await paymentsOf(order.id))[0]).toMatchObject({ verified_via: "status_check" });
    // Another merchant cannot check it.
    expect(await checkOrderPayment(db, randomUUID(), order.id, deps())).toBeNull();
  });

  // "Saya sudah bayar" (PAY-15): the server asks the gateway now; only the gateway's answer can mark the order paid.
  describe("the guest's manual check", () => {
    const refreshed: string[] = [];
    class Refreshing extends MidtransPaymentProvider {
      async refreshStatus(providerPaymentId: string) {
        refreshed.push(providerPaymentId);
        return this.getStatus(providerPaymentId);
      }
    }
    const refreshing = () => ({ providerFactory: (credentials: GatewayCredentials) => new Refreshing(credentials as MidtransCreds, midtrans.transport) });
    beforeEach(() => {
      refreshed.length = 0;
    });

    it("asks the gateway each time, says pending until it settles, then paid", async () => {
      const { result } = await place();
      const order = result.order;
      const paymentId = order.payment!.paymentId;

      expect(await checkPaymentNow(db, MERCHANT, order.id, refreshing(), new Date(NOON.getTime() + 60_000))).toMatchObject({ outcome: "pending", session: { status: "pending" } });
      expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment", payment_status: "pending" });
      // Unlike the status page's poll, a second press a moment later asks again.
      await checkPaymentNow(db, MERCHANT, order.id, refreshing(), new Date(NOON.getTime() + 61_000));
      expect(refreshed).toEqual([paymentId, paymentId]);

      midtrans.set(paymentId, order.grandTotal, "settlement");
      expect(await checkPaymentNow(db, MERCHANT, order.id, refreshing(), new Date(NOON.getTime() + 70_000))).toMatchObject({ outcome: "paid", session: { status: "paid" } });
      expect(await orderRow(order.id)).toMatchObject({ payment_status: "paid" });
      expect(kitchen.calls.filter((id) => id === order.id)).toHaveLength(1);
    });

    it("does not mark the order paid when the gateway reports a different amount", async () => {
      const { result } = await place();
      const order = result.order;
      midtrans.set(order.payment!.paymentId, order.grandTotal + 1000, "settlement");
      const answer = await checkPaymentNow(db, MERCHANT, order.id, refreshing(), new Date(NOON.getTime() + 60_000));
      expect(answer.outcome).not.toBe("paid");
      expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment", payment_status: "pending" });
      expect(kitchen.calls).toEqual([]);
    });

    it("answers ended when the gateway ended the payment", async () => {
      const { result } = await place();
      const order = result.order;
      midtrans.set(order.payment!.paymentId, order.grandTotal, "expire");
      expect(await checkPaymentNow(db, MERCHANT, order.id, refreshing(), new Date(NOON.getTime() + 60_000))).toMatchObject({ outcome: "ended" });
      expect(await orderRow(order.id)).toMatchObject({ payment_status: "unpaid" });
    });

    it("falls back to the stored status for a gateway that cannot refresh", async () => {
      const { result } = await place();
      const order = result.order;
      expect(await checkPaymentNow(db, MERCHANT, order.id, deps(), new Date(NOON.getTime() + 60_000))).toMatchObject({ outcome: "pending" });
      expect(midtrans.statusCalls).toEqual([order.payment!.paymentId]);
    });

    it("says unavailable, and changes nothing, when the gateway does not answer", async () => {
      const { result } = await place();
      const order = result.order;
      const offline = { providerFactory: (credentials: GatewayCredentials) => new MidtransPaymentProvider(credentials as MidtransCreds, async () => { throw new Error("connect ETIMEDOUT"); }) };
      expect(await checkPaymentNow(db, MERCHANT, order.id, offline, new Date(NOON.getTime() + 60_000))).toMatchObject({ outcome: "unavailable" });
      expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment", payment_status: "pending" });
    });

    it("asks about nothing for another merchant's order or an order with no open payment", async () => {
      const { result } = await place();
      const order = result.order;
      expect(await checkPaymentNow(db, randomUUID(), order.id, refreshing(), NOON)).toMatchObject({ outcome: "nothing_pending", session: null });
      expect(refreshed).toEqual([]);
      midtrans.set(order.payment!.paymentId, order.grandTotal, "settlement");
      await checkPaymentNow(db, MERCHANT, order.id, refreshing(), new Date(NOON.getTime() + 60_000));
      refreshed.length = 0;
      // Paid already: nothing is open any more, so the gateway is not asked again.
      expect(await checkPaymentNow(db, MERCHANT, order.id, refreshing(), new Date(NOON.getTime() + 90_000))).toMatchObject({ outcome: "nothing_pending" });
      expect(refreshed).toEqual([]);
    });
  });

  it("finds a payment whose notification was lost while the guest has left the page, before it expires", async () => {
    const order = (await place()).result.order;
    const paymentId = order.payment!.paymentId;
    midtrans.set(paymentId, order.grandTotal, "settlement");
    // Too soon: the payment was just opened, and the status page may be asking.
    await sweepExpiredPayments(db, deps(), new Date(NOON.getTime() + 20_000));
    expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment" });
    // A minute on, nobody asked: the sweep does, long before the 15 minutes are up.
    expect(await sweepExpiredPayments(db, deps(), new Date(NOON.getTime() + 2 * 60_000))).toMatchObject({ failed: 0 });
    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "paid", verified_via: "status_check" });
    expect(kitchen.calls).toContain(order.id);
    // Asked once: a second sweep in the same minute does not call the gateway again.
    const calls = midtrans.statusCalls.length;
    await sweepExpiredPayments(db, deps(), new Date(NOON.getTime() + 2 * 60_000 + 1000));
    expect(midtrans.statusCalls.length).toBe(calls);
  });

  it("cancels the open payment when the guest confirms leaving the payment page", async () => {
    const { result } = await place();
    const order = result.order;
    const paymentId = order.payment!.paymentId;

    expect(await cancelGuestPayment(db, MERCHANT, order.id, deps(), NOON)).toMatchObject({ outcome: "cancelled" });
    expect(await orderRow(order.id)).toMatchObject({ status: "cancelled", payment_status: "unpaid" });
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "cancelled", provider_status: "servana:left_payment_page" });
    // Studio can tell it from a timeout.
    expect([...(await guestLeftPayments(db, MERCHANT, [paymentId]))]).toEqual([paymentId]);
    expect((await guestLeftPayments(db, randomUUID(), [paymentId])).size).toBe(0);
    expect(midtrans.statusCalls).not.toContain(paymentId);
    // Nothing is open any more: a second tap, or a second tab, is a no-op.
    expect(await cancelGuestPayment(db, MERCHANT, order.id, deps(), NOON)).toMatchObject({ outcome: "nothing_pending" });
    // Another merchant cannot cancel it.
    expect(await cancelGuestPayment(db, randomUUID(), order.id, deps(), NOON)).toMatchObject({ outcome: "nothing_pending" });
    expect(kitchen.calls).toEqual([]);
  });

  it("expires an unpaid order after the payment time, and still accepts a payment that arrives late", async () => {
    const telemetry = recordTelemetry();
    try {
    const { result } = await place();
    const order = result.order;
    const paymentId = order.payment!.paymentId;

    // Before its time, the sweep only asks the gateway and ends nothing.
    expect(await sweepExpiredPayments(db, deps(), new Date(NOON.getTime() + 14 * 60_000))).toMatchObject({ expired: 0, failed: 0 });
    expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment" });
    // The guest never opened a method: past its time, Midtrans has no transaction, so it ends.
    // (Payments left open by earlier tests end in the same sweep; only this order is looked at.)
    const report = await sweepExpiredPayments(db, deps(), new Date(NOON.getTime() + 15 * 60_000));
    expect(report).toMatchObject({ failed: 0 });
    expect(report.expired).toBeGreaterThanOrEqual(1);
    expect(await orderRow(order.id)).toMatchObject({ status: "expired", payment_status: "unpaid" });
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "expired" });

    // A payment Midtrans still settles later is the guest's money: the order comes back and goes to the kitchen.
    midtrans.set(paymentId, order.grandTotal, "settlement");
    expect(await handleMidtransNotification(db, notification(paymentId, order.grandTotal, "settlement"), deps(), new Date(NOON.getTime() + 16 * 60_000))).toMatchObject({ outcome: "paid" });
    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    expect(kitchen.calls).toEqual([order.id]);
    const paymentEvents = telemetry.filter((event) => event.properties.payment_id === paymentId && ["order.payment_started", "order.payment_ended", "order.payment_verified"].includes(event.event));
    expect(paymentEvents.map((event) => event.event)).toEqual(["order.payment_started", "order.payment_ended", "order.payment_verified"]);
    expect(new Set(paymentEvents.map((event) => event.distinctId))).toEqual(new Set([`anonymous:payment:${paymentId}`]));
    expect(paymentEvents[0]).toMatchObject({ groups: { merchant: MERCHANT, store: STORE } });
    // The signed settlement was stored once and counted once, with the store; Midtrans sending it again adds no event.
    const received = () => telemetry.filter((event) => event.event === "order.payment_notification_received" && event.properties.payment_id === paymentId);
    expect(received()).toHaveLength(1);
    expect(received()[0]).toMatchObject({ properties: { provider: "midtrans", status: "settlement" }, groups: { merchant: MERCHANT, store: STORE } });
    expect(await handleMidtransNotification(db, notification(paymentId, order.grandTotal, "settlement"), deps(), new Date(NOON.getTime() + 17 * 60_000))).toMatchObject({ outcome: "duplicate" });
    expect(received()).toHaveLength(1);
    } finally {
      stopRecordingTelemetry();
    }
  });

  it("reads Midtrans's status code 407 as an expired transaction, from a status check or a notification", async () => {
    // The status page asks: Midtrans answers 407 "expire" for the transaction.
    const first = (await place()).result.order;
    midtrans.set(first.payment!.paymentId, first.grandTotal, "expire", { status_code: "407", status_message: "Success, transaction is found" });
    expect(await checkOrderPayment(db, MERCHANT, first.id, deps(), new Date(NOON.getTime() + 60_000))).toMatchObject({ status: "expired" });
    expect(await orderRow(first.id)).toMatchObject({ status: "expired", payment_status: "unpaid" });
    expect((await paymentsOf(first.id))[0]).toMatchObject({ status: "expired", provider_status: "expire" });

    // Midtrans sends the expiry notification; its status check answers 407 too, and the event is done.
    const second = (await place()).result.order;
    const paymentId = second.payment!.paymentId;
    midtrans.set(paymentId, second.grandTotal, "expire", { status_code: "407" });
    expect(await handleMidtransNotification(db, notification(paymentId, second.grandTotal, "expire"), deps(), NOON)).toEqual({ status: 200, outcome: "expired" });
    expect(await orderRow(second.id)).toMatchObject({ status: "expired", payment_status: "unpaid" });
    const [event] = await db.selectFrom("webhook_events").selectAll().where("external_event_id", "like", `tx-${paymentId}%`).execute();
    expect(event).toMatchObject({ event_type: "expire", error: null, signature_valid: true });
    expect(event.processed_at).not.toBeNull();
    expect(kitchen.calls).toEqual([]);
  });

  it("refuses cash and order changes at the counter while the guest has an online payment open, and the guest can still pay", async () => {
    const order = (await place()).result.order;
    // Online orders are never on a table bill, so the counter only has to look at the order itself.
    expect((await orderRow(order.id)).table_session_id).toBeNull();
    const error = await atCounter(NOON, (ctx) => takePayment(ctx, { id: randomUUID(), orderId: order.id, method: "cash_at_counter", amount: order.grandTotal }));
    expect(error).toBeInstanceOf(CounterError);
    expect(error).toMatchObject({ code: "invalid_state", details: { reason: "online_payment_open" } });
    expect((error as Error).message).toContain("membayar pesanan ini secara online");
    const counterRefuses = async (action: (ctx: CounterContext) => Promise<unknown>, now = NOON) => {
      expect(await atCounter(now, action)).toMatchObject({ code: "invalid_state", details: { reason: "online_payment_open" } });
    };
    // Nothing that reprices the order either: Snap was asked for this total.
    const [item] = await db.selectFrom("order_items").select("id").where("order_id", "=", order.id).where("depth", "=", 0).execute();
    await counterRefuses((ctx) => voidItems(ctx, { orderId: order.id, itemIds: [item.id], reason: "Salah input" }));
    await counterRefuses((ctx) => applyDiscount(ctx, { orderId: order.id, id: randomUUID(), amount: 1_000, reason: "Pelanggan tetap" }));
    await counterRefuses((ctx) => cancelOrder(ctx, { orderId: order.id, reason: "Batal" }));
    // Still inside the payment's time and grace: still refused.
    const justBefore = new Date((await pastGrace(order.id)).getTime() - 1_000);
    await counterRefuses((ctx) => takePayment(ctx, { id: randomUUID(), orderId: order.id, method: "cash_at_counter", amount: order.grandTotal }), justBefore);

    // Nothing was taken or changed: the guest's online payment is the only one, still open and payable.
    const [payment] = await paymentsOf(order.id);
    expect((await paymentsOf(order.id)).map((p) => [p.status, p.integration_id !== null])).toEqual([["pending", true]]);
    expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment", payment_status: "pending", grand_total: String(order.grandTotal) });
    expect(await getGuestOrder(db, MERCHANT, order.id)).toMatchObject({ payment: { status: "pending", token: payment.provider_token } });
    expect(payment.provider_token).toBeTruthy();
    // The guest finishes paying: it counts once, with no duplicate.
    midtrans.set(payment.id, order.grandTotal, "settlement");
    expect(await handleMidtransNotification(db, notification(payment.id, order.grandTotal, "settlement"), deps(), NOON)).toEqual({ status: 200, outcome: "paid" });
    expect((await paymentsOf(order.id)).map((p) => p.status)).toEqual(["paid"]);
    // Paid online, so the counter neither takes money for it nor changes it.
    expect(await atCounter(NOON, (ctx) => takePayment(ctx, { id: randomUUID(), orderId: order.id, method: "cash_at_counter", amount: 1 }))).toMatchObject({
      code: "invalid_state",
      details: { reason: "online_payment_paid" },
    });
  });

  it("lets the counter take cash for an order whose online payment was abandoned past its time and grace", async () => {
    const stockBefore = await stockOnHand();
    const beansBefore = await beansOnHand();
    const order = (await place()).result.order;
    const [payment] = await paymentsOf(order.id);
    const later = await pastGrace(order.id);

    // The command asks Midtrans first; it has no transaction (the guest never paid), so nothing is applied.
    await checkOverduePayment(db, MERCHANT, order.id, deps(), later);
    expect(midtrans.statusCalls).toEqual([payment.id]);
    expect((await paymentsOf(order.id))[0].status).toBe("pending");

    const paid = await atCounter(later, (ctx) => takePayment(ctx, { id: randomUUID(), orderId: order.id, method: "cash_at_counter", amount: order.grandTotal }));
    expect(paid).not.toBeInstanceOf(Error);
    // The online payment ended; the cash paid the order, which now goes to the kitchen.
    const payments = await paymentsOf(order.id);
    expect(payments.find((p) => p.id === payment.id)).toMatchObject({ status: "expired", provider_status: "servana:counter_after_expiry" });
    expect(payments.filter((p) => p.integration_id === null).map((p) => [p.status, p.amount])).toEqual([["paid", String(order.grandTotal)]]);
    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    expect(await stockOnHand()).toBe(stockBefore - 1);
    expect(await beansOnHand()).toBe(beansBefore - 18_000);

    // Should Midtrans still settle the abandoned payment, it is recorded as the order's second payment, to refund.
    midtrans.set(payment.id, order.grandTotal, "settlement");
    expect(await handleMidtransNotification(db, notification(payment.id, order.grandTotal, "settlement"), deps(), later)).toMatchObject({ outcome: "duplicate_payment" });
    expect(await refundsOf(order.id)).toEqual([expect.objectContaining({ payment_id: payment.id, amount: String(order.grandTotal), status: "pending" })]);
    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    // The late settlement is a second payment for the same order: no second helping of ingredients.
    expect(await beansOnHand()).toBe(beansBefore - 18_000);
  });

  it("lets the counter void or cancel such an order even when Midtrans cannot be reached", async () => {
    const offline = { providerFactory: (credentials: GatewayCredentials) => new MidtransPaymentProvider(credentials as MidtransCreds, async () => { throw new Error("connect ETIMEDOUT"); }) };
    const voided = (await place({ qty: 2 })).result.order;
    const cancelled = (await place()).result.order;
    const later = await pastGrace(cancelled.id);

    await checkOverduePayment(db, MERCHANT, voided.id, offline, later);
    const [item] = await db.selectFrom("order_items").select("id").where("order_id", "=", voided.id).where("depth", "=", 0).execute();
    expect(await atCounter(later, (ctx) => voidItems(ctx, { orderId: voided.id, itemIds: [item.id], reason: "Salah input" }))).not.toBeInstanceOf(Error);
    expect((await paymentsOf(voided.id))[0]).toMatchObject({ status: "expired", provider_status: "servana:counter_after_expiry" });

    await checkOverduePayment(db, MERCHANT, cancelled.id, offline, later);
    expect(await atCounter(later, (ctx) => cancelOrder(ctx, { orderId: cancelled.id, reason: "Tamu pergi" }))).not.toBeInstanceOf(Error);
    expect((await paymentsOf(cancelled.id))[0]).toMatchObject({ status: "expired" });
    expect(await orderRow(cancelled.id)).toMatchObject({ status: "cancelled" });
    // Neither order was paid, so neither took ingredients, and the void and cancel gave nothing back.
    expect(await db.selectFrom("ingredient_movements").select("id").where("order_id", "in", [voided.id, cancelled.id]).execute()).toEqual([]);
  });

  it("finds a payment the guest completed at Midtrans before its notification, when the cashier tries to take it", async () => {
    const order = (await place()).result.order;
    const [payment] = await paymentsOf(order.id);
    const later = await pastGrace(order.id);
    midtrans.set(payment.id, order.grandTotal, "settlement");

    await checkOverduePayment(db, MERCHANT, order.id, deps(), later);
    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    expect(kitchen.calls).toEqual([order.id]);
    expect(await atCounter(later, (ctx) => takePayment(ctx, { id: randomUUID(), orderId: order.id, method: "cash_at_counter", amount: order.grandTotal }))).toMatchObject({
      code: "invalid_state",
      details: { reason: "online_payment_paid" },
    });
    expect((await paymentsOf(order.id)).map((p) => [p.status, p.integration_id !== null])).toEqual([["paid", true]]);
  });

  it("counts only methods Midtrans can take when a store paid first is checked, and links only those", async () => {
    const method = (code: string, isEnabled: boolean) => ({ code, isEnabled, feePercent: "0", feeFixed: 0, feeChargedToCustomer: false });
    const linkedIds = async () =>
      Object.fromEntries(
        (await db.selectFrom("merchant_payment_methods").select(["payment_method_code", "integration_id"]).where("merchant_id", "=", MERCHANT).execute()).map((m) => [
          m.payment_method_code,
          m.integration_id,
        ]),
      );
    const before = await linkedIds();
    const gatewayId = before.qris;
    expect(gatewayId).toBeTruthy();

    // DANA alone cannot pay a takeaway order through Midtrans, so the change is refused and nothing is saved.
    const refused = await saveMerchantMethods(db, OWNER, [method("qris", false), method("gopay", false), method("va_bca", false), method("dana", true)]).catch((e) => e);
    expect(refused).toBeInstanceOf(PaymentConfigError);
    expect(refused.message).toContain("bisa diproses Midtrans Snap");
    expect(await linkedIds()).toEqual(before);
    // The same for a store's own list.
    await expect(saveStoreMethods(db, OWNER, STORE, [{ code: "dana", isEnabled: true, channels: null, minAmount: null, maxAmount: null }])).rejects.toThrow("bisa diproses Midtrans Snap");

    // Switched on after the account was connected: ShopeePay is linked, OVO and EDC cards are not, and
    // saving a method again never leaves it with the wrong link.
    await db.updateTable("merchant_payment_methods").set({ integration_id: gatewayId }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "edc_debit").execute();
    await saveMerchantMethods(db, OWNER, [method("shopeepay", true), method("ovo", true), method("edc_debit", true), method("qris", true)]);
    expect(await linkedIds()).toMatchObject({ shopeepay: gatewayId, ovo: null, edc_debit: null, qris: gatewayId, dana: null, cash_at_counter: null });
    expect((await listCounterPaymentMethods({ db, device: { merchantId: MERCHANT, storeId: STORE } as CounterDevice })).map((m) => m.code)).toEqual(["cash_at_counter", "edc_debit"]);
    await saveMerchantMethods(db, OWNER, [method("shopeepay", false), method("ovo", false)]);
  });

  it("keeps a payment Midtrans still has pending until the grace period, then expires it", async () => {
    const { result } = await place();
    const order = result.order;
    midtrans.set(order.payment!.paymentId, order.grandTotal, "pending", { payment_type: "bank_transfer", va_numbers: [{ bank: "bca", va_number: "1" }] });
    const due = new Date(NOON.getTime() + 15 * 60_000);
    expect(await sweepExpiredPayments(db, deps(), due)).toMatchObject({ failed: 0 });
    expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment" });
    expect(midtrans.statusCalls).toContain(order.payment!.paymentId);
    expect(await sweepExpiredPayments(db, deps(), new Date(due.getTime() + EXPIRY_GRACE_MS))).toMatchObject({ failed: 0 });
    expect(await orderRow(order.id)).toMatchObject({ status: "expired" });
  });

  it("opens a new payment after Snap failed, once the cart is priced again", async () => {
    midtrans.snapFailures.push({ status: 503, body: { error_messages: ["Service unavailable"] } });
    const key = randomUUID();
    const error = await place({ key }).catch((e) => e);
    expect(error).toMatchObject({ code: "payment_unavailable", status: 502 });
    const orderId = (error as GuestOrderError).details!.orderId as string;
    expect(await orderRow(orderId)).toMatchObject({ status: "pending_payment" });
    expect((await paymentsOf(orderId)).map((p) => p.status)).toEqual(["failed"]);

    // The guest taps again with the same checkout: priced again, then a second payment.
    const retry = await place({ key });
    expect(retry.result).toMatchObject({ created: false, order: { id: orderId, payment: { status: "pending" } } });
    const payments = await paymentsOf(orderId);
    expect(payments.map((p) => [p.status, p.idempotency_key]).sort((a, b) => a[1].localeCompare(b[1]))).toEqual([
      ["failed", `order:${orderId}:payment:1`],
      ["pending", `order:${orderId}:payment:2`],
    ]);

    // A price change since is refused before a new payment opens.
    const key2 = randomUUID();
    midtrans.snapFailures.push({ status: 500, body: null });
    const failed = (await place({ key: key2 }).catch((e) => e)) as GuestOrderError;
    await db.updateTable("dishes").set({ base_price: 21_000 }).where("id", "=", kopi).execute();
    try {
      // The guest still expects the Rp22.000 they saw; the menu now says Rp23.100.
      const changed = await place({ key: key2, expected: 22_000 }).catch((e) => e);
      expect(changed).toMatchObject({ code: "price_changed" });
      expect((await paymentsOf(failed.details!.orderId as string)).map((p) => p.status)).toEqual(["failed"]);
    } finally {
      await db.updateTable("dishes").set({ base_price: 20_000 }).where("id", "=", kopi).execute();
    }
  });

  it("takes payment for a scheduled order at checkout, holds its kitchen ticket until pickup, and re-checks the slot before a new payment (ADR-043)", async () => {
    await db
      .updateTable("store_channels")
      .set({ allow_scheduled: true, max_days_ahead: 1, preorder_slot_min: 30, preorder_lead_min: 30, preorder_kitchen_min: 30 })
      .where("store_id", "=", STORE)
      .where("channel", "=", "takeaway")
      .execute();
    try {
      // Saturday noon; pickup at 14:00, so the kitchen gets it at 13:30.
      const pickup = "2026-09-26T07:00:00.000Z";
      const release = new Date("2026-09-26T06:30:00.000Z");
      const scheduled = async (key: string, at: Date) => {
        const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: cart() }, at);
        expect(quote.preorder?.slots.some((slot) => slot.at === pickup)).toBe(true);
        const input = parseGuestOrderInput({ idempotencyKey: key, channel: "takeaway", items: cart(), expectedGrandTotal: quote.grandTotal, paymentChannel: "QRIS", scheduledFor: pickup });
        return placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, at, options());
      };

      const { order } = await scheduled(randomUUID(), NOON);
      expect(order).toMatchObject({ status: "pending_payment", paymentStatus: "pending", pickup: { at: new Date(pickup) } });
      midtrans.set(order.payment!.paymentId, order.grandTotal, "settlement");
      await handleMidtransNotification(db, notification(order.payment!.paymentId, order.grandTotal, "settlement"), deps(), NOON);
      expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
      // Paid now; the kitchen ticket is held until the release time.
      expect((await orderRow(order.id)).kitchen_release_at?.toISOString()).toBe(release.toISOString());

      // Snap failed at checkout; by the time the guest taps again, 14:00 is inside the 30-minute lead.
      midtrans.snapFailures.push({ status: 503, body: { error_messages: ["Service unavailable"] } });
      const key = randomUUID();
      const failed = (await scheduled(key, NOON).catch((e) => e)) as GuestOrderError;
      expect(failed.code).toBe("payment_unavailable");
      const late = new Date("2026-09-26T13:45:00+07:00");
      const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: cart() }, late);
      const retry = parseGuestOrderInput({ idempotencyKey: key, channel: "takeaway", items: cart(), expectedGrandTotal: quote.grandTotal, paymentChannel: "QRIS", scheduledFor: pickup });
      const refused = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, retry, late, options()).catch((e) => e);
      expect(refused).toMatchObject({ code: "slot_unavailable" });
      expect((await paymentsOf(failed.details!.orderId as string)).map((p) => p.status)).toEqual(["failed"]);
    } finally {
      await db.updateTable("store_channels").set({ allow_scheduled: false }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();
    }
  });

  it("answers a notification for a payment it does not know without touching anything", async () => {
    expect(await handleMidtransNotification(db, notification("payment_notif_test_G000_1", 10_000, "settlement"), deps(), NOON)).toEqual({ status: 200, outcome: "unknown_payment" });
    expect(await handleMidtransNotification(db, notification(randomUUID(), 10_000, "settlement"), deps(), NOON)).toEqual({ status: 200, outcome: "unknown_payment" });
    expect(await handleMidtransNotification(db, { order_id: "x" }, deps(), NOON)).toEqual({ status: 400, outcome: "invalid" });
  });

  it("falls back to the counter when the merchant switches the account off, while open payments can still be verified", async () => {
    const { result } = await place();
    await saveMidtransAccount(db, OWNER, { enabled: false, environment: "sandbox", clientKey: CLIENT_KEY, serverKey: "", merchantCode: "" });
    try {
      expect((await loadOrderPage(db, "nostro-cafe", TAKEAWAY))?.tenant.onlinePayment).toBeUndefined();
      expect((await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: cart() }, NOON)).payment).toBe("counter");
      midtrans.set(result.order.payment!.paymentId, result.order.grandTotal, "settlement");
      expect(await handleMidtransNotification(db, notification(result.order.payment!.paymentId, result.order.grandTotal, "settlement"), deps(), NOON)).toMatchObject({ outcome: "paid" });
    } finally {
      await saveMidtransAccount(db, OWNER, { enabled: true, environment: "sandbox", clientKey: CLIENT_KEY, serverKey: "", merchantCode: "" });
    }
  });

  it("asks for a method Midtrans can take on the methods section before the account can be saved", async () => {
    const snap = ["qris", "gopay", "va_bca"];
    await db.updateTable("merchant_payment_methods").set({ is_enabled: false }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "in", snap).execute();
    try {
      const error = await saveMidtransAccount(db, OWNER, { enabled: true, environment: "sandbox", clientKey: CLIENT_KEY, serverKey: "", merchantCode: "" }).catch((e) => e);
      expect(error).toBeInstanceOf(PaymentConfigError);
      expect(error.message).toContain("Aktifkan minimal satu metode yang bisa diproses Midtrans (misalnya QRIS) di bagian Metode untuk semua toko");
    } finally {
      await db.updateTable("merchant_payment_methods").set({ is_enabled: true }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "in", snap).execute();
    }
  });

  it("offers on the guest page exactly the methods placement takes, with the gateway on or off", async () => {
    // On: every channel the page offers can be placed; DANA is neither offered nor placed.
    const page = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
    expect(page?.tenant.onlinePayment).toBeDefined();
    for (const channel of page!.tenant.paymentChannels) {
      // Bayar di kasir opens no online payment: the order waits at the cashier.
      if (channel === "CASHAC") expect((await place({ paymentChannel: channel })).result.order.payment).toBeNull();
      else expect((await place({ paymentChannel: channel })).result.order.payment?.status).toBe("pending");
    }
    expect(page!.tenant.paymentChannels).not.toContain("DANA");
    expect(await place({ paymentChannel: "DANA" }).catch((e) => e.code)).toBe("payment_method_unavailable");

    // Off because this server cannot decrypt the key: the guest page, checkout and the Studio checks all
    // see no gateway, so the guest pays at the counter and placement saves a pay-at-counter order.
    const key = process.env.PAYMENT_SECRETS_KEY;
    delete process.env.PAYMENT_SECRETS_KEY;
    try {
      expect(await getPublicGateway(db, MERCHANT)).toBeNull();
      expect((await payFirstRule(db, MERCHANT)).gatewayName).toBeNull();
      const demo = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
      expect(demo?.tenant).toMatchObject({ preview: true });
      expect(demo?.tenant.onlinePayment).toBeUndefined();
      expect(demo?.tenant.guestPayment).toMatchObject({ TAKEAWAY: "counter" });
      expect((await place()).result.order.payment).toBeFalsy();
    } finally {
      process.env.PAYMENT_SECRETS_KEY = key;
    }
    expect((await payFirstRule(db, MERCHANT)).gatewayName).toBe("Midtrans Snap");
  });

  it("in a production build, treats a sandbox account as no gateway: guests pay at the counter (#336)", async () => {
    // The suite's account is sandbox. In development and tests it serves the guest page as before.
    expect(await getPublicGateway(db, MERCHANT)).not.toBeNull();
    vi.stubEnv("NODE_ENV", "production");
    try {
      // A sandbox gateway takes no money; a guest sent to it would believe they paid.
      expect(await getPublicGateway(db, MERCHANT)).toBeNull();
      // The store page's note and Studio's banner read the reason from the same answer (review of #345).
      expect(await publicGatewayState(db, MERCHANT)).toEqual({ gateway: null, reason: "sandbox" });
      expect((await place()).result.order.payment).toBeFalsy();
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await getPublicGateway(db, MERCHANT)).not.toBeNull();
  });

  it("ends an overdue payment whose gateway can no longer be loaded instead of skipping it", async () => {
    const order = (await place()).result.order;
    const [payment] = await paymentsOf(order.id);
    const later = await pastGrace(order.id);
    // The account's provider no longer matches, so its credentials cannot be loaded.
    await db.updateTable("integrations").set({ provider_code: "xendit" }).where("id", "=", payment.integration_id!).execute();
    try {
      const report = await sweepExpiredPayments(db, deps(), later);
      expect(report.failed).toBe(0);
      expect(report.expired).toBeGreaterThanOrEqual(1);
    } finally {
      await db.updateTable("integrations").set({ provider_code: "midtrans" }).where("id", "=", payment.integration_id!).execute();
    }
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "expired", provider_status: "servana:gateway_unavailable" });
    expect(await orderRow(order.id)).toMatchObject({ status: "expired", payment_status: "unpaid" });
    const history = await db.selectFrom("order_status_history").select("note").where("order_id", "=", order.id).where("to_status", "=", "expired").executeTakeFirstOrThrow();
    expect(history.note).toContain("gateway_unavailable");
  });

  it("leaves an order the cashier cancelled cancelled when Snap settles late, and flags the payment for a refund (R7)", async () => {
    const order = (await place()).result.order;
    const [payment] = await paymentsOf(order.id);
    const later = await pastGrace(order.id);
    // Midtrans has no transaction yet, so the command's check changes nothing and the cashier cancels.
    await checkOverduePayment(db, MERCHANT, order.id, deps(), later);
    expect(await atCounter(later, (ctx) => cancelOrder(ctx, { orderId: order.id, reason: "Tamu pergi" }))).not.toBeInstanceOf(Error);
    expect(await orderRow(order.id)).toMatchObject({ status: "cancelled", payment_status: "unpaid", cancel_reason: "Tamu pergi" });
    const stockBefore = await stockOnHand();

    // The guest finishes paying on the Snap page they still had open.
    midtrans.set(payment.id, order.grandTotal, "settlement");
    const telemetry = recordTelemetry();
    try {
      expect(await handleMidtransNotification(db, notification(payment.id, order.grandTotal, "settlement"), deps(), later)).toEqual({ status: 200, outcome: "needs_refund" });
      expect(telemetry.filter((e) => e.event === "order.payment_needs_refund").map((e) => e.properties)).toEqual([
        expect.objectContaining({ order_id: order.id, payment_id: payment.id, reason: "needs_refund" }),
      ]);
    } finally {
      stopRecordingTelemetry();
    }

    // The order stays as the cashier left it; the money is on the payment, with a refund waiting for staff.
    const row = await orderRow(order.id);
    expect(row).toMatchObject({ status: "cancelled", payment_status: "unpaid", cancel_reason: "Tamu pergi", paid_at: null });
    expect(await paymentsOf(order.id)).toEqual([expect.objectContaining({ id: payment.id, status: "paid", provider_transaction_id: `tx-${payment.id}`, verified_via: "notification" })]);
    expect(await refundsOf(order.id)).toEqual([expect.objectContaining({ payment_id: payment.id, amount: String(order.grandTotal), status: "pending" })]);
    expect(await stockOnHand()).toBe(stockBefore);
    expect(kitchen.calls).toEqual([]);

    // Midtrans resending it changes nothing more, and the guest's page says the order was cancelled after they paid.
    expect(await handleMidtransNotification(db, notification(payment.id, order.grandTotal, "settlement"), deps(), later)).toEqual({ status: 200, outcome: "duplicate" });
    expect(await refundsOf(order.id)).toHaveLength(1);
    const guest = await getGuestOrder(db, MERCHANT, order.id);
    expect(guest).toMatchObject({ status: "cancelled", paymentStatus: "unpaid", payment: { status: "paid" } });
    expect(guestStatusView(guest!)).toBe("paid_after_cancel");
  });

  it("makes a gateway status wait while the counter holds the order, instead of deadlocking (R5)", async () => {
    const order = (await place()).result.order;
    const [payment] = await paymentsOf(order.id);
    const later = await pastGrace(order.id);
    const counter = await counterFor();
    const locked = gate();
    const proceed = gate();

    // The counter is mid-command: it holds the order's lock and row, as lockOrder and takePayment do.
    const cash = db
      .transaction()
      .execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`order:${order.id}`}, 0))`.execute(trx);
        await trx.selectFrom("orders").select("id").where("id", "=", order.id).forUpdate().execute();
        locked.open();
        await proceed.opened;
        return takePayment(counter(trx, later), { id: randomUUID(), orderId: order.id, method: "cash_at_counter", amount: order.grandTotal });
      })
      .catch((e: Error) => e);
    await locked.opened;
    // Midtrans settles the payment at the same moment. Its status waits for the order's lock.
    const online = applyProviderStatus(db, MERCHANT, payment.id, settled(payment.id, order.grandTotal), "notification", later).catch((e: Error) => e);
    expect(await blockedOn()).toContain("advisory");
    proceed.open();

    const [cashResult, onlineResult] = await Promise.all([cash, online]);
    expect(cashResult).not.toBeInstanceOf(Error);
    expect(onlineResult).toMatchObject({ outcome: "duplicate_payment" });
    // One consistent end: paid in cash, and the online payment recorded as a second payment to refund.
    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    const payments = await paymentsOf(order.id);
    expect(payments.map((p) => [p.integration_id === null ? "cash" : "online", p.status]).sort()).toEqual([
      ["cash", "paid"],
      ["online", "paid"],
    ]);
    expect(await refundsOf(order.id)).toEqual([expect.objectContaining({ payment_id: payment.id, status: "pending" })]);
  });

  it("makes the counter wait on the order's lock while a gateway status is applied, then refuses a second payment (R9)", async () => {
    const order = (await place()).result.order;
    const [payment] = await paymentsOf(order.id);
    const later = await pastGrace(order.id);
    await counterFor();
    const applied = gate();
    const commit = gate();

    // The gateway's status is applied first; its transaction has not committed yet.
    const online = db.transaction().execute(async (trx) => {
      const result = await applyProviderStatus(trx, MERCHANT, payment.id, settled(payment.id, order.grandTotal), "notification", later);
      applied.open();
      await commit.opened;
      return result;
    });
    await applied.opened;
    const cash = atCounter(later, (ctx) => takePayment(ctx, { id: randomUUID(), orderId: order.id, method: "cash_at_counter", amount: order.grandTotal }));
    // The cashier's command queues on the order's lock before it touches the order or its payments.
    expect(await blockedOn()).toEqual(["advisory"]);
    commit.open();

    expect(await online).toMatchObject({ outcome: "paid" });
    expect(await cash).toMatchObject({ code: "invalid_state", details: { reason: "online_payment_paid" } });
    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    expect((await paymentsOf(order.id)).map((p) => [p.status, p.integration_id !== null])).toEqual([["paid", true]]);
  });

  it("shows the guest what happened after the counter ends an abandoned payment to void an item (R6)", async () => {
    // Two lines, so voiding one leaves an order to pay.
    const order = (await place({ items: [...cart(1), { dishId: kopi, qty: 1, note: "Tanpa gula", options: [] }] })).result.order;
    const [payment] = await paymentsOf(order.id);
    const later = await pastGrace(order.id);
    const [item] = await db.selectFrom("order_items").select("id").where("order_id", "=", order.id).where("depth", "=", 0).execute();
    expect(await atCounter(later, (ctx) => voidItems(ctx, { orderId: order.id, itemIds: [item.id], reason: "Salah input" }))).not.toBeInstanceOf(Error);

    // The order now waits for the cashier, not for a payment page that can no longer be paid.
    const handedOver = await getGuestOrder(db, MERCHANT, order.id);
    expect(handedOver).toMatchObject({ status: "pending_payment", paymentStatus: "pay_at_counter", payment: { status: "expired", token: null, redirectUrl: null } });
    expect(guestStatusView(handedOver!)).toBe("order");

    // Snap then settles the old, larger total: it pays what the order now owes, and the rest is flagged for a refund.
    const newTotal = Number((await orderRow(order.id)).grand_total);
    expect(newTotal).toBe(order.grandTotal / 2);
    midtrans.set(payment.id, order.grandTotal, "settlement");
    expect(await handleMidtransNotification(db, notification(payment.id, order.grandTotal, "settlement"), deps(), later)).toEqual({ status: 200, outcome: "paid" });
    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    expect(await refundsOf(order.id)).toEqual([expect.objectContaining({ payment_id: payment.id, amount: String(order.grandTotal - newTotal), status: "pending" })]);

    // The guest's page shows the order paid, and the counter cannot take it again.
    const paid = await getGuestOrder(db, MERCHANT, order.id);
    expect(paid).toMatchObject({ status: "placed", paymentStatus: "paid" });
    expect(guestStatusView(paid!)).toBe("order");
    expect(await atCounter(later, (ctx) => takePayment(ctx, { id: randomUUID(), orderId: order.id, method: "cash_at_counter", amount: newTotal }))).toMatchObject({
      details: { reason: "online_payment_paid" },
    });
  });

  it("keeps only what an order still owed when Snap settles after partial cash at the counter, and flags the rest (R4B)", async () => {
    const order = (await place()).result.order;
    const [payment] = await paymentsOf(order.id);
    const later = await pastGrace(order.id);
    // Past its time the cashier takes part of the bill in cash; the order still waits for the rest.
    await checkOverduePayment(db, MERCHANT, order.id, deps(), later);
    expect(await atCounter(later, (ctx) => takePayment(ctx, { id: randomUUID(), orderId: order.id, method: "cash_at_counter", amount: 5_000 }))).not.toBeInstanceOf(Error);
    expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment", payment_status: "pay_at_counter" });

    // The guest's Snap payment for the full total settles late.
    midtrans.set(payment.id, order.grandTotal, "settlement");
    const telemetry = recordTelemetry();
    try {
      expect(await handleMidtransNotification(db, notification(payment.id, order.grandTotal, "settlement"), deps(), later)).toEqual({ status: 200, outcome: "paid" });
      expect(telemetry.filter((e) => e.event === "order.payment_needs_refund").map((e) => e.properties)).toEqual([
        expect.objectContaining({ order_id: order.id, payment_id: payment.id, reason: "overpaid", refund_rupiah: 5_000 }),
      ]);
    } finally {
      stopRecordingTelemetry();
    }
    // Paid once: the cash plus what Snap keeps is the order's total, and the 5.000 over it waits for a refund.
    expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
    expect(await refundsOf(order.id)).toEqual([expect.objectContaining({ payment_id: payment.id, amount: "5000", status: "pending" })]);
    const taken = (await paymentsOf(order.id)).filter((p) => p.status === "paid").reduce((sum, p) => sum + Number(p.amount), 0);
    const refunded = (await refundsOf(order.id)).reduce((sum, r) => sum + Number(r.amount), 0);
    expect(taken - refunded).toBe(order.grandTotal);
  });

  it("counts a payment's notification limit only for new signed notifications, so forged ones and resends cannot block the real one", async () => {
    const order = (await place()).result.order;
    const paymentId = order.payment!.paymentId;
    midtrans.set(paymentId, order.grandTotal, "settlement");
    const forged = notification(paymentId, order.grandTotal, "settlement", {}, "SB-Mid-server-SOMEONEELSE00000");
    for (let i = 0; i < 30; i++) expect(await handleMidtransNotification(db, forged, deps(), NOON)).toEqual({ status: 401, outcome: "bad_signature" });

    const genuine = notification(paymentId, order.grandTotal, "settlement");
    expect(await handleMidtransNotification(db, genuine, deps(), NOON)).toEqual({ status: 200, outcome: "paid" });
    // Resends of one stored notification are not counted.
    for (let i = 0; i < 40; i++) expect(await handleMidtransNotification(db, genuine, deps(), NOON)).toEqual({ status: 200, outcome: "duplicate" });
    // New signed notifications are: 30 a minute for one payment.
    const fresh = (i: number) => notification(paymentId, order.grandTotal, "settlement", { transaction_id: `tx-${paymentId}-${i}` });
    for (let i = 0; i < 29; i++) expect(await handleMidtransNotification(db, fresh(i), deps(), NOON)).toMatchObject({ status: 200 });
    expect(await handleMidtransNotification(db, fresh(29), deps(), NOON)).toEqual({ status: 429, outcome: "rate_limited" });
  });

  it("lets Midtrans resend a mismatched notification as often as it likes without spending the payment's limit", async () => {
    const order = (await place()).result.order;
    const paymentId = order.payment!.paymentId;
    // Midtrans's status API disagrees with the notification, so it is answered 500 and left for Midtrans to resend.
    midtrans.set(paymentId, order.grandTotal + 5_000, "settlement");
    const mismatched = notification(paymentId, order.grandTotal, "settlement");
    for (let i = 0; i < 35; i++) expect(await handleMidtransNotification(db, mismatched, deps(), NOON)).toEqual({ status: 500, outcome: "rejected_mismatch" });
    // Once Midtrans answers right, the next resend settles it.
    midtrans.set(paymentId, order.grandTotal, "settlement");
    expect(await handleMidtransNotification(db, mismatched, deps(), NOON)).toEqual({ status: 200, outcome: "paid" });
  });

  it("lets only staff with integration.manage change the Midtrans account", async () => {
    const before = await getGatewayAccount(db, MERCHANT);
    const secret = await db.selectFrom("integration_secrets").select("ciphertext").executeTakeFirstOrThrow();
    const staff = { merchantId: MERCHANT, membershipId: null, permissions: new Set(["payment.config"]) };
    const error = await saveMidtransAccount(db, staff, { enabled: false, environment: "sandbox", clientKey: CLIENT_KEY, serverKey: "SB-Mid-server-TESTONLYotherQRST", merchantCode: "" }).catch((e) => e);
    expect(error).toBeInstanceOf(PaymentConfigError);
    expect(error.message).toContain("tidak punya izin mengubah akun Midtrans");
    expect(await getGatewayAccount(db, MERCHANT)).toEqual(before);
    expect((await db.selectFrom("integration_secrets").select("ciphertext").executeTakeFirstOrThrow()).ciphertext).toBe(secret.ciphertext);
    // Payment methods stay under payment.config alone.
    const method = { code: "qris", isEnabled: true, feePercent: "0", feeFixed: 0, feeChargedToCustomer: false };
    await expect(saveMerchantMethods(db, staff, [method])).resolves.not.toThrow();
  });

  describe("a settlement after the order expired is checked again before it revives the order (#366)", () => {
    /** A dish of its own on the menu, so changing it leaves the other tests' Kopi alone. */
    async function ownDish(name: string, price: number) {
      const category = await db.selectFrom("category_dishes").select("category_id").where("dish_id", "=", kopi).executeTakeFirstOrThrow();
      const dish = await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, base_price: price }).returning("id").executeTakeFirstOrThrow();
      await db.insertInto("category_dishes").values({ category_id: category.category_id, dish_id: dish.id, sort_order: 1 }).execute();
      return dish.id;
    }
    const line = (dishId: string) => [{ dishId, qty: 1, note: null, options: [] as never[] }];
    /** Places the order at `at` and lets its payment time run out ("Waktu bayar habis"). */
    async function expiredOrder(items: ReturnType<typeof cart>, at = NOON) {
      const order = (await place({ items }, at)).result.order;
      const paymentId = order.payment!.paymentId;
      const expiredAt = await pastGrace(order.id);
      expect(await checkOrderPayment(db, MERCHANT, order.id, deps(), expiredAt)).toMatchObject({ status: "expired" });
      expect(await orderRow(order.id)).toMatchObject({ status: "expired", payment_status: "unpaid" });
      return { order, paymentId, expiredAt };
    }
    /** The guest's late money, through a signed notification confirmed by the status API. */
    async function settleLate(paymentId: string, amount: number, at: Date) {
      midtrans.set(paymentId, amount, "settlement");
      return handleMidtransNotification(db, notification(paymentId, amount, "settlement"), deps(), at);
    }
    /** The order is left expired, the money is on the payment, and its whole amount waits in Refund menunggu. */
    async function expectQueuedForRefund(orderId: string, paymentId: string, amount: number, stockBefore: number, reason: RegExp) {
      expect(await orderRow(orderId)).toMatchObject({ status: "expired", payment_status: "unpaid", paid_at: null });
      expect(await paymentsOf(orderId)).toEqual([expect.objectContaining({ id: paymentId, status: "paid", verified_via: "notification" })]);
      const refunds = await refundsOf(orderId);
      expect(refunds).toEqual([expect.objectContaining({ payment_id: paymentId, amount: String(amount), status: "pending" })]);
      expect(refunds[0].reason).toMatch(reason);
      expect(refunds[0].reason).toMatch(/^Pembayaran online masuk setelah waktu bayar habis, /);
      expect(kitchen.calls).toEqual([]);
      expect(await stockOnHand()).toBe(stockBefore);
      // The guest is told the money comes back, never asked to pay again.
      const guest = await getGuestOrder(db, MERCHANT, orderId);
      expect(guestStatusView(guest!)).toBe("paid_after_expiry");
    }

    it("revives the order when the store is open and every item is still available at its price", async () => {
      const { order, paymentId, expiredAt } = await expiredOrder(cart());
      const stockBefore = await stockOnHand();
      expect(await settleLate(paymentId, order.grandTotal, new Date(expiredAt.getTime() + 60_000))).toEqual({ status: 200, outcome: "paid" });
      expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
      expect(await refundsOf(order.id)).toEqual([]);
      expect(kitchen.calls).toEqual([order.id]);
      expect(await stockOnHand()).toBe(stockBefore - 1);
    });

    it("queues the payment for a refund when the store has closed since", async () => {
      // Placed at 21:15, before the last order 30 minutes ahead of the 22:00 close; the money arrives after closing.
      const { order, paymentId } = await expiredOrder(cart(), new Date("2026-09-26T21:15:00+07:00"));
      const stockBefore = await stockOnHand();
      expect(await settleLate(paymentId, order.grandTotal, new Date("2026-09-26T22:10:00+07:00"))).toEqual({ status: 200, outcome: "needs_refund" });
      await expectQueuedForRefund(order.id, paymentId, order.grandTotal, stockBefore, /toko sudah tutup/);
    });

    it("queues the payment for a refund when an item is no longer available", async () => {
      const teh = await ownDish("Teh Tarik", 15_000);
      const { order, paymentId, expiredAt } = await expiredOrder(line(teh));
      await db.updateTable("dishes").set({ is_active: false }).where("id", "=", teh).execute();
      const stockBefore = await stockOnHand();
      expect(await settleLate(paymentId, order.grandTotal, new Date(expiredAt.getTime() + 60_000))).toEqual({ status: 200, outcome: "needs_refund" });
      await expectQueuedForRefund(order.id, paymentId, order.grandTotal, stockBefore, /Teh Tarik sudah tidak tersedia/);
    });

    it("queues the payment for a refund when an item's price changed", async () => {
      const roti = await ownDish("Roti Bakar", 18_000);
      const { order, paymentId, expiredAt } = await expiredOrder(line(roti));
      await db.updateTable("dishes").set({ base_price: 21_000 }).where("id", "=", roti).execute();
      const stockBefore = await stockOnHand();
      expect(await settleLate(paymentId, order.grandTotal, new Date(expiredAt.getTime() + 60_000))).toEqual({ status: 200, outcome: "needs_refund" });
      await expectQueuedForRefund(order.id, paymentId, order.grandTotal, stockBefore, /harga Roti Bakar sudah berubah/);
    });

    it("does nothing more for a repeated notification or status check, revived or refunded", async () => {
      // Revived: Midtrans sends the same notification again, and a status check reports it once more.
      const revived = await expiredOrder(cart());
      const later = new Date(revived.expiredAt.getTime() + 60_000);
      expect(await settleLate(revived.paymentId, revived.order.grandTotal, later)).toMatchObject({ outcome: "paid" });
      const stockAfter = await stockOnHand();
      expect(await settleLate(revived.paymentId, revived.order.grandTotal, later)).toEqual({ status: 200, outcome: "duplicate" });
      expect(await applyProviderStatus(db, MERCHANT, revived.paymentId, settled(revived.paymentId, revived.order.grandTotal), "status_check", later)).toMatchObject({ outcome: "unchanged" });
      expect(kitchen.calls).toEqual([revived.order.id]);
      expect(await stockOnHand()).toBe(stockAfter);
      expect(await db.selectFrom("order_status_history").select("to_status").where("order_id", "=", revived.order.id).where("to_status", "=", "placed").execute()).toHaveLength(1);

      // Refunded: the dish went away; repeats leave one refund row and the order expired.
      const kue = await ownDish("Kue Lumpur", 12_000);
      const refunded = await expiredOrder(line(kue));
      await db.updateTable("dishes").set({ is_active: false }).where("id", "=", kue).execute();
      const at = new Date(refunded.expiredAt.getTime() + 60_000);
      expect(await settleLate(refunded.paymentId, refunded.order.grandTotal, at)).toMatchObject({ outcome: "needs_refund" });
      // Even once the dish is back, a repeat does not revive what was already queued for a refund.
      await db.updateTable("dishes").set({ is_active: true }).where("id", "=", kue).execute();
      expect(await settleLate(refunded.paymentId, refunded.order.grandTotal, at)).toEqual({ status: 200, outcome: "duplicate" });
      expect(await applyProviderStatus(db, MERCHANT, refunded.paymentId, settled(refunded.paymentId, refunded.order.grandTotal), "status_check", at)).toMatchObject({ outcome: "unchanged" });
      expect(await refundsOf(refunded.order.id)).toHaveLength(1);
      expect(await orderRow(refunded.order.id)).toMatchObject({ status: "expired", payment_status: "unpaid" });
    });

    it("refuses a late settlement whose gross amount does not match the payment, and changes nothing", async () => {
      const { order, paymentId, expiredAt } = await expiredOrder(cart());
      const at = new Date(expiredAt.getTime() + 60_000);
      // The status API reports another amount than the payment asked for: answered 500 so Midtrans resends.
      midtrans.set(paymentId, order.grandTotal - 1_000, "settlement");
      expect(await handleMidtransNotification(db, notification(paymentId, order.grandTotal, "settlement"), deps(), at)).toEqual({ status: 500, outcome: "rejected_mismatch" });
      // Applied straight from a status check with the wrong amount: refused as well.
      expect(await applyProviderStatus(db, MERCHANT, paymentId, settled(paymentId, order.grandTotal + 1_000), "status_check", at)).toMatchObject({ outcome: "rejected_mismatch" });
      expect(await orderRow(order.id)).toMatchObject({ status: "expired", payment_status: "unpaid" });
      expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "expired", paid_at: null, provider_transaction_id: null });
      expect(await refundsOf(order.id)).toEqual([]);
      expect(kitchen.calls).toEqual([]);
    });

    it("still revives an expired order without any refund call (#366 keeps for expired orders, #489)", async () => {
      const { order, paymentId, expiredAt } = await expiredOrder(cart());
      expect(await settleLate(paymentId, order.grandTotal, new Date(expiredAt.getTime() + 60_000))).toEqual({ status: 200, outcome: "paid" });
      expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
      expect(midtrans.refundCalls).toEqual([]);
      expect(await refundsOf(order.id)).toEqual([]);
    });
  });

  describe("a settlement after the order's own payment ended is never revived and goes back through the gateway (#489 option B, ADR-074)", () => {
    /** Places an order and lets Midtrans report its payment failed (a denied card, say): the order ends with it. */
    async function endedOrder() {
      const order = (await place()).result.order;
      const paymentId = order.payment!.paymentId;
      const failed: ProviderPaymentStatus = { providerPaymentId: paymentId, state: "failed", transactionId: null, grossAmountRupiah: null, methodCode: null, paymentType: "credit_card", rawStatus: "deny", fraudStatus: "deny" };
      expect(await applyProviderStatus(db, MERCHANT, paymentId, failed, "status_check", NOON)).toMatchObject({ outcome: "ended" });
      expect(await orderRow(order.id)).toMatchObject({ status: "cancelled", cancel_reason: "payment_failed" });
      return { order, paymentId };
    }
    const settleLate = (paymentId: string, amount: number, at: Date, status = "settlement", extra: Record<string, string> = {}) => {
      midtrans.set(paymentId, amount, status, extra);
      return handleMidtransNotification(db, notification(paymentId, amount, status, extra), deps(), at);
    };
    const LATER = new Date(NOON.getTime() + 2 * 60_000);
    const ENDED = "Pembayaran online masuk setelah pesanan ini berakhir karena pembayarannya gagal, jadi pesanan tidak diteruskan ke dapur.";

    it("refunds a late settlement once through the gateway, with the store open and every item on sale, and sends nothing to the kitchen", async () => {
      const { order, paymentId } = await endedOrder();
      const stockBefore = await stockOnHand();
      expect(await settleLate(paymentId, order.grandTotal, LATER)).toEqual({ status: 200, outcome: "needs_refund" });
      expect(await orderRow(order.id)).toMatchObject({ status: "cancelled", payment_status: "unpaid", paid_at: null });
      expect((await paymentsOf(order.id))[0]).toMatchObject({ id: paymentId, status: "paid" });
      const [refund] = await refundsOf(order.id);
      expect(midtrans.refundCalls).toEqual([
        { url: `https://api.sandbox.midtrans.com/v2/${paymentId}/refund`, idempotencyKey: refund.id, body: { refund_key: refund.id, amount: order.grandTotal, reason: expect.any(String) } },
      ]);
      expect(refund).toMatchObject({ payment_id: paymentId, amount: String(order.grandTotal), status: "succeeded", provider_ref: "4321", reason: ENDED });
      expect(refund.completed_at).not.toBeNull();
      expect(refund.auto_attempted_at).not.toBeNull();
      expect(refund.provider_response).toMatchObject({ status_code: "200", transaction_status: "refund" });
      expect(JSON.stringify(refund.provider_response)).not.toContain(SERVER_KEY);
      expect(kitchen.calls).toEqual([]);
      expect(await stockOnHand()).toBe(stockBefore);
      // Nothing waits in Studio's Refund menunggu, and the guest is told the money is on its way back.
      const guest = (await getGuestOrder(db, MERCHANT, order.id))!;
      expect(guestStatusView(guest)).toBe("paid_after_payment_end");
      expect(guest.refundPending).toBe(0);
    });

    it("refunds once when Midtrans sends the settlement twice or a status check reports it again", async () => {
      const { order, paymentId } = await endedOrder();
      expect(await settleLate(paymentId, order.grandTotal, LATER)).toMatchObject({ outcome: "needs_refund" });
      expect(await settleLate(paymentId, order.grandTotal, LATER)).toEqual({ status: 200, outcome: "duplicate" });
      expect(await applyProviderStatus(db, MERCHANT, paymentId, settled(paymentId, order.grandTotal), "status_check", LATER)).toMatchObject({ outcome: "unchanged" });
      expect(await checkOrderPayment(db, MERCHANT, order.id, deps(), new Date(LATER.getTime() + 60_000))).toMatchObject({ status: "paid" });
      expect(midtrans.refundCalls).toHaveLength(1);
      expect(await refundsOf(order.id)).toHaveLength(1);
    });

    it("cancels a late card capture instead of refunding it", async () => {
      const { order, paymentId } = await endedOrder();
      expect(await settleLate(paymentId, order.grandTotal, LATER, "capture", { fraud_status: "accept" })).toMatchObject({ outcome: "needs_refund" });
      expect(midtrans.refundCalls.map((call) => call.url)).toEqual([`https://api.sandbox.midtrans.com/v2/${paymentId}/cancel`]);
      expect(await refundsOf(order.id)).toEqual([expect.objectContaining({ status: "succeeded", provider_ref: `tx-${paymentId}` })]);
    });

    it("leaves the refund in Refund menunggu with Midtrans's reason when the gateway refuses it", async () => {
      midtrans.refundAnswer = (orderId) => ({ status: 200, body: { status_code: "412", status_message: "Merchant cannot modify the status of the transaction", order_id: orderId } });
      const { order, paymentId } = await endedOrder();
      expect(await settleLate(paymentId, order.grandTotal, LATER)).toMatchObject({ outcome: "needs_refund" });
      const [refund] = await refundsOf(order.id);
      expect(refund).toMatchObject({ status: "pending", completed_at: null });
      expect(refund.reason).toBe(`${ENDED} Refund otomatis ditolak gateway (Merchant cannot modify the status of the transaction). Kembalikan lewat dashboard gateway.`);
      expect(refund.auto_attempted_at).not.toBeNull();
      expect(refund.provider_response).toMatchObject({ status_code: "412" });
      expect(midtrans.refundCalls).toHaveLength(1);
      // A resend does not try the gateway again: staff return it by hand.
      expect(await settleLate(paymentId, order.grandTotal, LATER)).toEqual({ status: 200, outcome: "duplicate" });
      expect(midtrans.refundCalls).toHaveLength(1);
      expect((await getGuestOrder(db, MERCHANT, order.id))!.refundPending).toBe(order.grandTotal);
      expect(await orderRow(order.id)).toMatchObject({ status: "cancelled", payment_status: "unpaid" });
    });

    it("tells staff to check the dashboard first when the gateway does not answer the refund", async () => {
      midtrans.refundAnswer = () => ({ status: 503, body: null });
      const { order, paymentId } = await endedOrder();
      expect(await settleLate(paymentId, order.grandTotal, LATER)).toMatchObject({ outcome: "needs_refund" });
      const [refund] = await refundsOf(order.id);
      expect(refund).toMatchObject({ status: "pending" });
      expect(refund.reason).toBe(`${ENDED} Refund otomatis tidak dijawab gateway. Cek dulu di dashboard gateway apakah dananya sudah kembali sebelum mengembalikan manual.`);
    });

    it("asks again for a refund the gateway did not answer, with the same key, once and only for an hour", async () => {
      midtrans.refundAnswer = () => ({ status: 503, body: null });
      const { order, paymentId } = await endedOrder();
      expect(await settleLate(paymentId, order.grandTotal, LATER)).toMatchObject({ outcome: "needs_refund" });
      const [first] = await refundsOf(order.id);
      expect(first.reason).toContain("tidak dijawab gateway");
      const calls = midtrans.refundCalls.length;
      // Too soon: left alone.
      await sweepExpiredPayments(db, deps(), new Date(LATER.getTime() + 60_000));
      expect(midtrans.refundCalls.length).toBe(calls);
      // The gateway answers now: the same refund row is the key, and it succeeds.
      midtrans.refundAnswer = null;
      await sweepExpiredPayments(db, deps(), new Date(LATER.getTime() + 6 * 60_000));
      const [after] = await refundsOf(order.id);
      expect(after).toMatchObject({ status: "succeeded" });
      expect(midtrans.refundCalls.length).toBeGreaterThan(calls);
      // (Other refunds left unanswered by earlier tests are asked for too; this one is asked once, under its own id.)
      expect(midtrans.refundCalls.slice(calls).filter((call) => call.idempotencyKey === first.id)).toHaveLength(1);
      // Done: a later sweep asks for nothing.
      const done = midtrans.refundCalls.length;
      await sweepExpiredPayments(db, deps(), new Date(LATER.getTime() + 20 * 60_000));
      expect(midtrans.refundCalls.length).toBe(done);
    });

    it("leaves a refund still unanswered an hour after it was written to staff, with the note", async () => {
      midtrans.refundAnswer = () => ({ status: 503, body: null });
      const { order, paymentId } = await endedOrder();
      await settleLate(paymentId, order.grandTotal, LATER);
      const calls = midtrans.refundCalls.length;
      await sweepExpiredPayments(db, deps(), new Date(LATER.getTime() + 61 * 60_000));
      expect(midtrans.refundCalls.length).toBe(calls);
      expect((await refundsOf(order.id))[0]).toMatchObject({ status: "pending" });
      expect((await refundsOf(order.id))[0].reason).toContain("Cek dulu di dashboard gateway");
    });

    it("sends only the replacement order to the kitchen when the guest ordered again and the first payment settles late", async () => {
      const { order: first, paymentId } = await endedOrder();
      // "Bayar lagi": the same cart, a new order, paid at once.
      const second = (await place({}, new Date(NOON.getTime() + 60_000))).result.order;
      const secondPayment = second.payment!.paymentId;
      midtrans.set(secondPayment, second.grandTotal, "settlement");
      expect(await handleMidtransNotification(db, notification(secondPayment, second.grandTotal, "settlement"), deps(), new Date(NOON.getTime() + 90_000))).toMatchObject({ outcome: "paid" });
      // The first payment settles after all.
      expect(await settleLate(paymentId, first.grandTotal, LATER)).toMatchObject({ outcome: "needs_refund" });
      expect(kitchen.calls).toEqual([second.id]);
      expect(await orderRow(first.id)).toMatchObject({ status: "cancelled", payment_status: "unpaid" });
      expect(await orderRow(second.id)).toMatchObject({ status: "placed", payment_status: "paid" });
      expect(await refundsOf(first.id)).toEqual([expect.objectContaining({ status: "succeeded", amount: String(first.grandTotal) })]);
    });
  });

  it("counts pending refunds for Studio's Hari ini badge, only in the stores the staff member can access (#366)", async () => {
    const pending = await listPendingRefunds(db, OWNER);
    expect(pending.length).toBeGreaterThan(0);
    expect(await countPendingRefunds(db, OWNER)).toBe(pending.length);
    // Another merchant, or staff without payment.config, count none.
    expect(await countPendingRefunds(db, { merchantId: randomUUID(), membershipId: null, permissions: new Set(["payment.config"]) })).toBe(0);
    expect(await countPendingRefunds(db, { merchantId: MERCHANT, membershipId: null, permissions: new Set(["report.read"]) })).toBe(0);
    // A manager limited to another store of the same merchant counts none of Tebet's.
    const kemang = await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KMG", name: "Nostro Cafe Kemang" }).returning("id").executeTakeFirstOrThrow();
    const user = await db.insertInto("users").values({ email: `manajer-${randomUUID()}@nostro.test`, full_name: "Manajer Kemang" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ membership_id: membership.id, merchant_id: MERCHANT, store_id: kemang.id }).execute();
    const manager = { merchantId: MERCHANT, membershipId: membership.id, permissions: new Set(["payment.config"]) };
    expect(await countPendingRefunds(db, manager)).toBe(0);
    // Given Tebet as well, they count all of it.
    await db.insertInto("membership_stores").values({ membership_id: membership.id, merchant_id: MERCHANT, store_id: STORE }).execute();
    expect(await countPendingRefunds(db, manager)).toBe(pending.length);
  });

  it("lists pending refunds in Studio and records one staff returned in the Midtrans dashboard", async () => {
    // Refunds flagged by the tests above: R7 (cancelled), R5 (paid twice), R6 and R4B (paid over what was owed).
    const pending = await listPendingRefunds(db, OWNER);
    expect(pending.length).toBeGreaterThanOrEqual(4);
    const rows = await db.selectFrom("refunds").select(["id", "amount"]).where("status", "=", "pending").execute();
    expect(pending.map((r) => r.id).sort()).toEqual(rows.map((r) => r.id).sort());
    const first = pending[0];
    expect(first).toMatchObject({ storeId: STORE, storeName: expect.any(String), reason: expect.any(String), paymentRef: expect.any(String) });
    expect(first.orderNo).toBeTruthy();
    expect(first.amount).toBeGreaterThan(0);

    // Another merchant sees none of them, and cannot mark one.
    const other = { merchantId: randomUUID(), membershipId: null, permissions: new Set(["payment.config"]) };
    expect(await listPendingRefunds(db, other)).toEqual([]);
    await expect(markRefunded(db, other, { refundId: first.id, storeId: STORE, providerRef: "" })).rejects.toThrow("Refund tidak ditemukan");
    // Nor can staff without payment.config, or the wrong store.
    const noConfig = { merchantId: MERCHANT, membershipId: null, permissions: new Set(["payment.take"]) };
    await expect(listPendingRefunds(db, noConfig)).rejects.toBeInstanceOf(PaymentConfigError);
    await expect(markRefunded(db, noConfig, { refundId: first.id, storeId: STORE, providerRef: "" })).rejects.toThrow("izin mengurus refund");
    await expect(markRefunded(db, OWNER, { refundId: first.id, storeId: randomUUID(), providerRef: "" })).rejects.toThrow("Refund tidak ditemukan");
    expect((await db.selectFrom("refunds").select("status").where("id", "=", first.id).executeTakeFirstOrThrow()).status).toBe("pending");

    // Staff returned it in Midtrans and mark it: done, with when, the reference and an audit entry.
    const at = new Date(NOON.getTime() + 60 * 60_000);
    await markRefunded(db, OWNER, { refundId: first.id, storeId: STORE, providerRef: " RF-1234 " }, at);
    expect(await db.selectFrom("refunds").selectAll().where("id", "=", first.id).executeTakeFirstOrThrow()).toMatchObject({ status: "succeeded", provider_ref: "RF-1234", completed_at: at });
    const logged = await db.selectFrom("settings_audit_log").selectAll().where("table_name", "=", "refunds").where("record_id", "=", first.id).execute();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ merchant_id: MERCHANT, old_value: expect.objectContaining({ status: "pending" }), new_value: expect.objectContaining({ status: "succeeded", provider_ref: "RF-1234" }) });
    expect((await listPendingRefunds(db, OWNER)).map((r) => r.id)).not.toContain(first.id);
    // Marking it twice is refused.
    await expect(markRefunded(db, OWNER, { refundId: first.id, storeId: STORE, providerRef: "" })).rejects.toThrow("sudah ditandai");
  });
});
