import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import type { MidtransHttpRequest, MidtransHttpResponse } from "@/server/payments/midtrans/transport";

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

const { GuestOrderError, getGuestOrder, parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { loadOrderPage } = await import("@/server/order/menu");
const { getGatewayAccount, saveMidtransAccount } = await import("@/server/payments/gateway");
const { MidtransPaymentProvider } = await import("@/server/payments/midtrans/adapter");
const { handleMidtransNotification } = await import("@/server/payments/midtrans/notify");
const { midtransSignature } = await import("@/server/payments/midtrans/signature");
const { checkOrderPayment, sweepExpiredPayments, EXPIRY_GRACE_MS } = await import("@/server/payments/online");
const { runOrderPushJob } = await import("@/server/pos/jobs");
const { EsbPosAdapter } = await import("@/server/pos/esb/adapter");
const { FixtureEsbTransport } = await import("@/server/pos/esb/fixture-transport");
const { PaymentConfigError } = await import("@/server/payments/methods");

/*
 * Stores paid online first, end to end against PostgreSQL and a fake Midtrans (ADR-034): the order is
 * saved waiting for payment, one Snap payment is opened, a signed notification is confirmed with a
 * status check, and only then does the order reach the kitchen and the POS queue.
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
const OWNER = { merchantId: MERCHANT, membershipId: null };

/** Answers like Midtrans: Snap hands out a token; the status API knows a transaction once the test "pays" it. */
class FakeMidtrans {
  readonly snapBodies: Record<string, unknown>[] = [];
  readonly statusCalls: string[] = [];
  readonly transactions = new Map<string, Record<string, unknown>>();
  readonly snapFailures: MidtransHttpResponse[] = [];
  readonly keysSeen = new Set<string>();

  transport = async (request: MidtransHttpRequest): Promise<MidtransHttpResponse> => {
    const auth = Buffer.from((request.headers.authorization ?? "").replace("Basic ", ""), "base64").toString();
    this.keysSeen.add(auth);
    if (auth !== `${SERVER_KEY}:`) return { status: 401, body: { error_messages: ["Access denied"] } };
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
  const statusCode = status === "settlement" || status === "capture" ? "200" : status === "pending" ? "201" : "202";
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
  const options = () => ({ providerFactory: (credentials: { environment: "sandbox" | "production"; serverKey: string }) => new MidtransPaymentProvider(credentials, midtrans.transport), finishUrl: (id: string) => `https://order.example.test/order/nostro-cafe/status/${id}` });
  const deps = () => ({ providerFactory: options().providerFactory });

  const cart = (qty = 1) => [{ dishId: kopi, qty, note: null, options: [] }];
  async function place(input: { key?: string; qty?: number; paymentChannel?: string; expected?: number } = {}, at = NOON) {
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: cart(input.qty) }, at);
    const parsed = parseGuestOrderInput({
      idempotencyKey: input.key ?? randomUUID(),
      channel: "takeaway",
      items: cart(input.qty),
      customerName: "Sari",
      expectedGrandTotal: input.expected ?? quote.grandTotal,
      paymentChannel: input.paymentChannel ?? "QRIS",
    });
    return { quote, input: parsed, result: await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, parsed, at, options()) };
  }

  const orderRow = (id: string) => db.selectFrom("orders").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const paymentsOf = (orderId: string) => db.selectFrom("payments").selectAll().where("order_id", "=", orderId).orderBy("created_at").execute();
  const jobsOf = (orderId: string) => db.selectFrom("integration_jobs").selectAll().where("entity_id", "=", orderId).execute();
  const stockOnHand = async () =>
    Number((await db.selectFrom("store_stock").select("qty_on_hand").where("store_id", "=", STORE).where("dish_id", "=", kopi).executeTakeFirstOrThrow()).qty_on_hand);

  beforeAll(async () => {
    process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString("base64");
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    kopi = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Susu Gula Aren", base_price: 20_000, track_stock: true }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: kopi, sort_order: 0 }).execute();
    await db.insertInto("stock_movements").values({ store_id: STORE, dish_id: kopi, type: "stock_in", qty: "50" }).execute();
    await db.insertInto("charge_rules").values({ merchant_id: MERCHANT, type: "tax", code: "pb1", name: "PB1 10%", sequence: 1, base: "subtotal", rate: "10.000" }).execute();
    await db
      .insertInto("store_hours")
      .values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" })))
      .execute();
    // DANA is on for the merchant, but has no confirmed Snap rail.
    await db.insertInto("merchant_payment_methods").values({ merchant_id: MERCHANT, payment_method_code: "dana" }).execute();
    // Nostro's POS, so a paid order gets a push job.
    await db.insertInto("integrations").values({ merchant_id: MERCHANT, provider_code: "esb" }).execute();
  });

  beforeEach(() => {
    midtrans = new FakeMidtrans();
    kitchen.calls.length = 0;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("keeps the demo checkout until the merchant connects Midtrans", async () => {
    const page = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
    expect(page?.tenant).toMatchObject({ preview: true, guestPayment: { TAKEAWAY: "online" } });
    expect(page?.tenant.onlinePayment).toBeUndefined();
    const error = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: cart() }, NOON).catch((e) => e);
    expect(error).toBeInstanceOf(GuestOrderError);
    expect(error.code).toBe("online_payment_unavailable");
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
    expect(secret).toMatchObject({ merchant_id: MERCHANT, hint: "WXYZ" });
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

    // Online methods are now taken by this gateway.
    const methods = await db.selectFrom("merchant_payment_methods").select(["payment_method_code", "integration_id"]).where("merchant_id", "=", MERCHANT).execute();
    expect(methods.every((m) => m.integration_id === account!.integrationId)).toBe(true);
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
    expect(await jobsOf(order.id)).toEqual([]);
    expect(await stockOnHand()).toBe(stockBefore);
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

  it("marks the order paid only after a signed notification is confirmed by the status API, then queues the POS push and the kitchen once", async () => {
    const stockBefore = await stockOnHand();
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
    const jobs = await jobsOf(order.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ action: "push_order", status: "queued" });
    expect(kitchen.calls).toEqual([order.id]);
    expect(await stockOnHand()).toBe(stockBefore - 1);

    // The event is kept for audit, without its signature.
    const events = await db.selectFrom("webhook_events").selectAll().where("external_event_id", "like", `tx-${paymentId}%`).execute();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ signature_valid: true, event_type: "settlement", error: null });
    expect(JSON.stringify(events[0].payload)).not.toContain(body.signature_key);

    // Midtrans resends it: nothing happens twice.
    expect(await handleMidtransNotification(db, body, deps(), NOON)).toEqual({ status: 200, outcome: "duplicate" });
    expect(await jobsOf(order.id)).toHaveLength(1);
    expect(kitchen.calls).toEqual([order.id]);
    expect(await stockOnHand()).toBe(stockBefore - 1);
    expect(midtrans.statusCalls).toHaveLength(1);

    // The guest's status page shows it paid.
    expect(await getGuestOrder(db, MERCHANT, order.id)).toMatchObject({ status: "placed", paymentStatus: "paid", payment: { status: "paid", token: null } });
  });

  it("refuses an unsigned notification, and the real one still counts afterwards", async () => {
    const { result } = await place();
    const paymentId = result.order.payment!.paymentId;
    midtrans.set(paymentId, result.order.grandTotal, "settlement");

    const forged = notification(paymentId, result.order.grandTotal, "settlement", {}, "SB-Mid-server-SOMEONEELSE00000");
    expect(await handleMidtransNotification(db, forged, deps(), NOON)).toEqual({ status: 401, outcome: "bad_signature" });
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
    midtrans.set(paymentId, order.grandTotal + 5_000, "settlement");
    expect(await handleMidtransNotification(db, notification(paymentId, order.grandTotal, "settlement"), deps(), NOON)).toEqual({ status: 200, outcome: "rejected_mismatch" });

    // The notification says settled, but Midtrans still has it pending.
    midtrans.set(paymentId, order.grandTotal, "pending");
    expect(await handleMidtransNotification(db, notification(paymentId, order.grandTotal, "settlement", { transaction_id: "tx-other" }), deps(), NOON)).toEqual({ status: 200, outcome: "pending" });

    expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment", payment_status: "pending" });
    expect(await jobsOf(order.id)).toEqual([]);
    expect(kitchen.calls).toEqual([]);
    const errors = await db.selectFrom("webhook_events").select("error").where("external_event_id", "like", `tx-%`).where("error", "is not", null).execute();
    expect(errors.map((e) => e.error)).toEqual(expect.arrayContaining(["amount_mismatch", "status_mismatch"]));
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

  it("expires an unpaid order after the payment time, and still accepts a payment that arrives late", async () => {
    const { result } = await place();
    const order = result.order;
    const paymentId = order.payment!.paymentId;

    // Before its time, the sweep leaves it alone.
    expect(await sweepExpiredPayments(db, deps(), new Date(NOON.getTime() + 14 * 60_000))).toMatchObject({ checked: 0 });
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
    expect(await jobsOf(order.id)).toHaveLength(1);
    expect(kitchen.calls).toEqual([order.id]);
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
    const orderId = (error as InstanceType<typeof GuestOrderError>).details!.orderId as string;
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
    const failed = (await place({ key: key2 }).catch((e) => e)) as InstanceType<typeof GuestOrderError>;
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

  it("keeps the order paid when the POS push fails, and never asks for another payment", async () => {
    const { result } = await place();
    const order = result.order;
    midtrans.set(order.payment!.paymentId, order.grandTotal, "settlement");
    await handleMidtransNotification(db, notification(order.payment!.paymentId, order.grandTotal, "settlement"), deps(), NOON);
    const [job] = await jobsOf(order.id);

    // Nostro's dishes have no ESB codes yet, so the POS push cannot succeed and stops.
    expect(await runOrderPushJob(db, job.id, new EsbPosAdapter(new FixtureEsbTransport()))).toBe("dead");
    expect(await orderRow(order.id)).toMatchObject({ status: "pos_failed", payment_status: "paid" });
    expect((await paymentsOf(order.id)).map((p) => p.status)).toEqual(["paid"]);
    expect(await getGuestOrder(db, MERCHANT, order.id)).toMatchObject({ paymentStatus: "paid", payment: { status: "paid", token: null } });
  });

  it("answers a notification for a payment it does not know without touching anything", async () => {
    expect(await handleMidtransNotification(db, notification("payment_notif_test_G000_1", 10_000, "settlement"), deps(), NOON)).toEqual({ status: 200, outcome: "unknown_payment" });
    expect(await handleMidtransNotification(db, notification(randomUUID(), 10_000, "settlement"), deps(), NOON)).toEqual({ status: 200, outcome: "unknown_payment" });
    expect(await handleMidtransNotification(db, { order_id: "x" }, deps(), NOON)).toEqual({ status: 400, outcome: "invalid" });
  });

  it("falls back to the demo when the merchant switches the account off, while open payments can still be verified", async () => {
    const { result } = await place();
    await saveMidtransAccount(db, OWNER, { enabled: false, environment: "sandbox", clientKey: CLIENT_KEY, serverKey: "", merchantCode: "" });
    try {
      expect((await loadOrderPage(db, "nostro-cafe", TAKEAWAY))?.tenant.onlinePayment).toBeUndefined();
      expect(await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: cart() }, NOON).catch((e) => e.code)).toBe("online_payment_unavailable");
      midtrans.set(result.order.payment!.paymentId, result.order.grandTotal, "settlement");
      expect(await handleMidtransNotification(db, notification(result.order.payment!.paymentId, result.order.grandTotal, "settlement"), deps(), NOON)).toMatchObject({ outcome: "paid" });
    } finally {
      await saveMidtransAccount(db, OWNER, { enabled: true, environment: "sandbox", clientKey: CLIENT_KEY, serverKey: "", merchantCode: "" });
    }
  });
});
