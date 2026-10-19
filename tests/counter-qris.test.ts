import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { hashPassword } from "@/server/auth/password";
import { registerCounterDevice } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import { COUNTER_QRIS_MINUTES, sweepCounterQris } from "@/server/counter/qris";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { saveMidtransAccount } from "@/server/payments/gateway";
import { MidtransPaymentProvider } from "@/server/payments/midtrans/adapter";
import { handleMidtransNotification } from "@/server/payments/midtrans/notify";
import { midtransSignature } from "@/server/payments/midtrans/signature";
import type { MidtransHttpRequest, MidtransHttpResponse } from "@/server/payments/midtrans/transport";
import { checkOrderPayment, EXPIRY_GRACE_MS } from "@/server/payments/online";

/*
 * QRIS shown on the counter (#154), against PostgreSQL and a fake Midtrans Core API: the QR is made
 * once per payment id, paid only from a status check or a signed notification with the right amount
 * and an unused transaction, closes the bill like any counter payment, and money that arrives after a
 * cancel is flagged for a refund. Nothing here reaches Midtrans or uses a real key.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const DAY = "2026-09-26";
const NOON = new Date(`${DAY}T12:00:00+07:00`);
const PASSWORD = "kasir-nostro-2026";
// Made-up keys with the sandbox shape.
const SERVER_KEY = "SB-Mid-server-TESTONLYabcdWXYZ";
const CLIENT_KEY = "SB-Mid-client-TESTONLY12345678";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

/** Answers like the Midtrans Core API: charge, status and cancel. */
class FakeCoreApi {
  readonly charges: Record<string, Loose>[] = [];
  readonly cancels: string[] = [];
  readonly failures: MidtransHttpResponse[] = [];
  readonly transactions = new Map<string, Record<string, unknown>>();

  transport = async (request: MidtransHttpRequest): Promise<MidtransHttpResponse> => {
    const auth = Buffer.from((request.headers.authorization ?? "").replace("Basic ", ""), "base64").toString();
    if (auth !== `${SERVER_KEY}:`) return { status: 401, body: { error_messages: ["Access denied"] } };
    if (request.method === "POST" && request.url.endsWith("/v2/charge")) {
      const body = JSON.parse(request.body!) as Loose;
      this.charges.push(body);
      const failure = this.failures.shift();
      if (failure) return failure;
      const id = body.transaction_details.order_id as string;
      if (this.transactions.has(id)) return { status: 200, body: { status_code: "406", status_message: "Duplicate order ID" } };
      this.transactions.set(id, { transaction_id: `tx-${id}`, transaction_status: "pending", gross_amount: `${body.transaction_details.gross_amount}.00`, payment_type: "qris" });
      return { status: 200, body: { status_code: "201", order_id: id, transaction_id: `tx-${id}`, transaction_status: "pending", qr_string: `00020101021226QRIS-${id}` } };
    }
    const id = decodeURIComponent(request.url.split("/v2/")[1].split("/")[0]);
    if (request.url.endsWith("/cancel")) {
      this.cancels.push(id);
      const transaction = this.transactions.get(id);
      if (!transaction) return { status: 200, body: { status_code: "404", status_message: "Transaction doesn't exist." } };
      if (transaction.transaction_status !== "pending") return { status: 200, body: { status_code: "412", status_message: "Transaction status cannot be updated." } };
      transaction.transaction_status = "cancel";
    }
    const transaction = this.transactions.get(id);
    if (!transaction) return { status: 200, body: { status_code: "404", status_message: "Transaction doesn't exist." } };
    return { status: 200, body: { status_code: "200", order_id: id, ...transaction } };
  };

  /** The guest scanned and paid (or the gateway moved the transaction on). */
  set(id: string, status: string, extra: Record<string, unknown> = {}) {
    this.transactions.set(id, { ...this.transactions.get(id), transaction_status: status, ...extra });
  }
}

describe.skipIf(!testDatabaseUrl)("QRIS shown on the counter against PostgreSQL", () => {
  let db: Kysely<DB>;
  let midtrans: FakeCoreApi;
  let deviceToken = "";
  let otherDeviceToken = "";
  let session = "";
  let otherSession = "";
  let dish = "";
  let tableId = "";
  let shiftId = "";
  let secondStore = "";
  const deps = () => ({ providerFactory: (credentials: { environment: "sandbox" | "production"; serverKey: string }) => new MidtransPaymentProvider(credentials, midtrans.transport) });

  const call = async (method: string, route: string, opts: { body?: unknown; key?: string; now?: Date; other?: boolean } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": opts.other ? otherDeviceToken : deviceToken };
    const bearer = opts.other ? otherSession : session;
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    if (method !== "GET") headers["idempotency-key"] = opts.key ?? randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: opts.now ?? NOON, orderBaseUrl: null, paymentDeps: deps() });
    return { status: response.status, body: (await response.json()) as { data?: Loose; error?: { code: string; message: string; details: Loose } } };
  };
  const data = async (reply: Promise<Awaited<ReturnType<typeof call>>>) => {
    const r = await reply;
    if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body.error)}`);
    return r.body.data;
  };
  const newOrder = async () => {
    const created = await data(call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [{ id: randomUUID(), dishId: dish, qty: 1 }], printKitchen: false } }));
    return created.order.id as string;
  };
  const qris = (target: Record<string, string>, amount: number, id = randomUUID(), now?: Date) => call("POST", "payments/qris", { body: { id, ...target, amount }, now });
  const paymentRow = (id: string) => db.selectFrom("payments").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const notification = (id: string, amount: number, status: string, transactionId = `tx-${id}`) => {
    const grossAmount = `${amount}.00`;
    const statusCode = status === "settlement" ? "200" : "201";
    return {
      transaction_status: status,
      transaction_id: transactionId,
      status_code: statusCode,
      signature_key: midtransSignature(id, statusCode, grossAmount, SERVER_KEY),
      payment_type: "qris",
      order_id: id,
      gross_amount: grossAmount,
      currency: "IDR",
    };
  };

  beforeAll(async () => {
    process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString("base64");
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    dish = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Nasi Goreng Kampung", base_price: 50_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Makanan" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: dish }).execute();
    await saveMidtransAccount(db, { merchantId: MERCHANT, membershipId: null, permissions: new Set(["payment.config", "integration.manage"]) }, {
      enabled: true, environment: "sandbox", clientKey: CLIENT_KEY, serverKey: SERVER_KEY, merchantCode: "",
    });
    // Saving the account links the methods Midtrans takes; QRIS and cash are switched on here.
    await db
      .insertInto("merchant_payment_methods")
      .values([{ merchant_id: MERCHANT, payment_method_code: "cash_at_counter" }, { merchant_id: MERCHANT, payment_method_code: "qris" }])
      .onConflict((oc) => oc.columns(["merchant_id", "payment_method_code"]).doUpdateSet({ is_enabled: true }))
      .execute();
    const user = await db.insertInto("users").values({ email: "budi@nostro.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).execute();
    secondStore = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KMG", name: "Nostro Kemang" }).returning("id").executeTakeFirstOrThrow()).id;
    tableId = (await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).orderBy("code").executeTakeFirstOrThrow()).id;

    const pair = async (storeId: string, code: string) => {
      const registered = await registerCounterDevice(db, { merchantId: MERCHANT, storeId, code, name: code }, NOON);
      return registered.pairingCode;
    };
    deviceToken = (await data(call("POST", "devices/pair", { body: { pairingCode: await pair(STORE, "POS-01") } }))).deviceToken;
    session = (await data(call("POST", "auth/login", { body: { email: "budi@nostro.test", password: PASSWORD } }))).sessionToken;
    otherDeviceToken = (await data(call("POST", "devices/pair", { body: { pairingCode: await pair(secondStore, "KMG-01") }, other: true }))).deviceToken;
    otherSession = (await data(call("POST", "auth/login", { body: { email: "budi@nostro.test", password: PASSWORD }, other: true }))).sessionToken;
    shiftId = randomUUID();
    await data(call("POST", "shifts", { body: { id: shiftId, openingCash: 100_000 } }));
    await data(call("POST", "shifts", { body: { id: randomUUID(), openingCash: 0 }, other: true }));
  });

  beforeEach(() => {
    midtrans = new FakeCoreApi();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("offers QRIS at the counter only while the merchant's gateway and QRIS method are on", async () => {
    expect((await data(call("GET", "sync/pull"))).counterQris).toEqual({ available: true, minAmount: null, maxAmount: null });
    await db.updateTable("merchant_payment_methods").set({ is_enabled: false }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").execute();
    expect((await data(call("GET", "sync/pull"))).counterQris).toEqual({ available: false, minAmount: null, maxAmount: null });
    const orderId = await newOrder();
    const refused = await qris({ orderId }, 50_000);
    expect(refused.status).toBe(422);
    expect(refused.body.error?.details).toMatchObject({ reason: "qris_unavailable" });
    expect(midtrans.charges).toHaveLength(0);
    await db.updateTable("merchant_payment_methods").set({ is_enabled: true }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").execute();
  });

  it("makes one QR per payment id for the exact amount, and asking again answers the same QR", async () => {
    const orderId = await newOrder();
    const id = randomUUID();
    const first = await data(qris({ orderId }, 50_000, id));
    const again = await data(qris({ orderId }, 50_000, id));
    expect(first.payment).toMatchObject({ id, status: "pending", amount: 50_000, qrString: `00020101021226QRIS-${id}` });
    expect(again.payment.qrString).toBe(first.payment.qrString);
    expect(midtrans.charges).toHaveLength(1);
    expect(midtrans.charges[0]).toMatchObject({
      payment_type: "qris",
      transaction_details: { order_id: id, gross_amount: 50_000 },
      custom_expiry: { expiry_duration: COUNTER_QRIS_MINUTES, unit: "minute" },
    });
    const row = await paymentRow(id);
    expect(row).toMatchObject({ status: "pending", idempotency_key: `counter:${id}`, shift_id: shiftId, provider_ref: id });
    expect(row.device_id).not.toBeNull();
    // The same id for another amount is not the same payment.
    expect((await qris({ orderId }, 40_000, id)).status).toBe(409);

    // While the QR waits, the bill takes nothing else and does not change.
    const cash = await call("POST", "payments", { body: { id: randomUUID(), orderId, method: "cash_at_counter", amount: 50_000 } });
    expect(cash.status).toBe(409);
    expect(cash.body.error?.details).toMatchObject({ reason: "counter_qris_open" });
    expect((await qris({ orderId }, 50_000)).body.error?.details).toMatchObject({ reason: "counter_qris_open" });
    // The guest's online payment paths leave it alone.
    expect(await checkOrderPayment(db, MERCHANT, orderId, deps(), NOON)).toBeNull();
    await data(call("POST", `payments/${id}/cancel`));
  });

  it("is paid only from the gateway's status, with its amount, and closes the order; the browser cannot mark it paid", async () => {
    const orderId = await newOrder();
    const id = randomUUID();
    await data(qris({ orderId }, 50_000, id));
    // A counter payment can never claim QRIS itself.
    const claimed = await call("POST", "payments", { body: { id: randomUUID(), orderId, method: "qris", amount: 50_000 } });
    expect(claimed.status).toBe(422);
    expect((await data(call("GET", `payments/${id}`))).payment.status).toBe("pending");

    // Paid at the gateway for another amount: not this payment's money.
    midtrans.set(id, "settlement", { gross_amount: "45000.00" });
    const later = new Date(NOON.getTime() + 10_000);
    expect((await data(call("GET", `payments/${id}`, { now: later }))).payment.status).toBe("pending");

    midtrans.set(id, "settlement", { gross_amount: "50000.00" });
    const paid = await data(call("GET", `payments/${id}`, { now: new Date(later.getTime() + 10_000) }));
    expect(paid.payment).toMatchObject({ status: "paid", qrString: null });
    expect(paid.order).toMatchObject({ paymentStatus: "paid", outstanding: 0 });
    // This store has no receipt printer: the counter is told why nothing printed.
    expect(paid.printError).toBe("Belum ada printer struk untuk perangkat ini.");
    expect(await paymentRow(id)).toMatchObject({ verified_via: "status_check", provider_transaction_id: `tx-${id}` });
    const shift = await data(call("GET", `shifts/${shiftId}`));
    expect(shift.payments.find((p: Loose) => p.method === "qris")).toMatchObject({ type: "qris", count: 1, amount: 50_000 });
  });

  it("refuses a gateway transaction already settled on another payment", async () => {
    const [a, b] = [await newOrder(), await newOrder()];
    const [idA, idB] = [randomUUID(), randomUUID()];
    await data(qris({ orderId: a }, 50_000, idA));
    await data(qris({ orderId: b }, 50_000, idB));
    midtrans.set(idA, "settlement");
    await data(call("GET", `payments/${idA}`, { now: new Date(NOON.getTime() + 60_000) }));
    midtrans.set(idB, "settlement", { transaction_id: `tx-${idA}` });
    const answer = await data(call("GET", `payments/${idB}`, { now: new Date(NOON.getTime() + 60_000) }));
    expect(answer.payment.status).toBe("pending");
    expect(answer.order.paymentStatus).not.toBe("paid");
    await data(call("POST", `payments/${idB}/cancel`));
  });

  it("splits a table's bill between cash and a QRIS paid through a signed notification", async () => {
    const sessionId = randomUUID();
    await data(call("POST", "table-sessions", { body: { id: sessionId, tableId, guestCount: 2 } }));
    await data(call("POST", "orders", { body: { id: randomUUID(), channel: "dine_in", tableSessionId: sessionId, items: [{ id: randomUUID(), dishId: dish, qty: 2 }], printKitchen: false } }));
    await data(call("POST", "payments", { body: { id: randomUUID(), tableSessionId: sessionId, method: "cash_at_counter", amount: 30_000 } }));
    const id = randomUUID();
    const started = await data(qris({ tableSessionId: sessionId }, 70_000, id));
    expect(started.tableSession.outstanding).toBe(70_000);

    // An unsigned notification changes nothing.
    const forged = { ...notification(id, 70_000, "settlement"), signature_key: "0".repeat(128) };
    expect((await handleMidtransNotification(db, forged, deps(), NOON)).status).toBe(401);
    midtrans.set(id, "settlement");
    expect(await handleMidtransNotification(db, notification(id, 70_000, "settlement"), deps(), NOON)).toEqual({ status: 200, outcome: "paid" });
    expect(await paymentRow(id)).toMatchObject({ status: "paid", verified_via: "notification" });
    const table = await db.selectFrom("table_sessions").select("status").where("id", "=", sessionId).executeTakeFirstOrThrow();
    expect(table.status).toBe("paid");
  });

  it("cancels an unpaid QR, and flags a settlement that still arrives for a refund", async () => {
    const orderId = await newOrder();
    const id = randomUUID();
    await data(qris({ orderId }, 50_000, id));
    const cancelled = await data(call("POST", `payments/${id}/cancel`));
    expect(cancelled.payment).toMatchObject({ status: "cancelled", qrString: null });
    expect(midtrans.cancels).toEqual([id]);
    // The bill is free again: a new QR (a new id) or cash.
    await data(call("POST", "payments", { body: { id: randomUUID(), orderId, method: "cash_at_counter", amount: 50_000 } }));

    // The guest's app paid the old QR anyway.
    midtrans.set(id, "settlement");
    expect((await handleMidtransNotification(db, notification(id, 50_000, "settlement"), deps(), NOON)).status).toBe(200);
    const refunds = await db.selectFrom("refunds").selectAll().where("payment_id", "=", id).execute();
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ status: "pending", order_id: orderId });
    expect(Number(refunds[0].amount)).toBe(50_000);
  });

  it("records a QR paid just before the cashier cancels it as paid", async () => {
    const orderId = await newOrder();
    const id = randomUUID();
    await data(qris({ orderId }, 50_000, id));
    midtrans.set(id, "settlement");
    const answer = await data(call("POST", `payments/${id}/cancel`));
    expect(answer.payment.status).toBe("paid");
    expect(answer.order.paymentStatus).toBe("paid");
  });

  it("ends an expired QR after asking the gateway, so a new one can be made", async () => {
    const orderId = await newOrder();
    const id = randomUUID();
    await data(qris({ orderId }, 50_000, id));
    midtrans.set(id, "expire");
    const expiry = new Date(NOON.getTime() + COUNTER_QRIS_MINUTES * 60_000 + EXPIRY_GRACE_MS);
    const report = await sweepCounterQris(db, deps(), expiry);
    expect(report).toMatchObject({ checked: 1, ended: 1 });
    expect((await paymentRow(id)).status).toBe("expired");
    expect((await data(qris({ orderId }, 50_000, randomUUID(), expiry))).payment.status).toBe("pending");
  });

  it("asks about a QR past its time before making a new one for the same bill", async () => {
    const orderId = await newOrder();
    const id = randomUUID();
    await data(qris({ orderId }, 50_000, id));
    midtrans.set(id, "expire");
    const later = new Date(NOON.getTime() + (COUNTER_QRIS_MINUTES + 1) * 60_000);
    expect((await data(qris({ orderId }, 50_000, randomUUID(), later))).payment.status).toBe("pending");
    expect((await paymentRow(id)).status).toBe("expired");
  });

  it("retries a charge Midtrans did not answer with the same id, and ends one Midtrans refused", async () => {
    const orderId = await newOrder();
    const id = randomUUID();
    midtrans.failures.push({ status: 503, body: null });
    const lost = await qris({ orderId }, 50_000, id);
    expect(lost.status).toBe(409);
    expect(lost.body.error?.details).toMatchObject({ reason: "qris_retry" });
    expect((await data(qris({ orderId }, 50_000, id))).payment.qrString).toContain(id);
    await data(call("POST", `payments/${id}/cancel`));

    const refusedId = randomUUID();
    midtrans.failures.push({ status: 200, body: { status_code: "402", status_message: "QRIS is not activated" } });
    const refused = await qris({ orderId }, 50_000, refusedId);
    expect(refused.status).toBe(422);
    expect(refused.body.error?.details).toMatchObject({ reason: "qris_charge_failed" });
    expect((await paymentRow(refusedId)).status).toBe("failed");
  });

  it("refuses a QRIS on a test order with the answer Counter shows, not a server error (review of #194)", async () => {
    const order = await db
      .insertInto("orders")
      .values({
        merchant_id: MERCHANT, store_id: STORE, channel: "takeaway", order_no: "UJI-QRIS-1", business_date: DAY, rounding_mode: "none",
        status: "placed", payment_status: "pay_at_counter", subtotal: 50_000, discount_total: 0, charge_total: 0, grand_total: 50_000,
        is_test: true, test_expires_at: new Date(NOON.getTime() + 86_400_000),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const id = randomUUID();
    const refused = await qris({ orderId: order.id }, 50_000, id);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: "invalid_state", details: { reason: "test_order" } });
    expect(await db.selectFrom("payments").select("id").where("id", "=", id).executeTakeFirst()).toBeUndefined();
    expect(midtrans.charges).toHaveLength(0);
  });

  it("keeps QRIS inside the store's range for it, as cash and card are (review of #194)", async () => {
    const methods = await db.selectFrom("merchant_payment_methods").select(["id", "payment_method_code"]).where("merchant_id", "=", MERCHANT).where("payment_method_code", "in", ["cash_at_counter", "qris"]).execute();
    const qrisMethod = methods.find((m) => m.payment_method_code === "qris")!.id;
    const cashMethod = methods.find((m) => m.payment_method_code === "cash_at_counter")!.id;
    await db
      .insertInto("store_payment_methods")
      .values([
        { store_id: STORE, merchant_payment_method_id: cashMethod, is_enabled: true },
        { store_id: STORE, merchant_payment_method_id: qrisMethod, is_enabled: true, min_amount: 60_000, max_amount: 120_000 },
      ])
      .execute();
    try {
      // The pay sheet gets the range too, to warn before it asks for a code.
      expect((await data(call("GET", "sync/pull"))).counterQris).toEqual({ available: true, minAmount: 60_000, maxAmount: 120_000 });
      const created = await data(call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [{ id: randomUUID(), dishId: dish, qty: 3 }], printKitchen: false } }));
      const orderId = created.order.id as string;
      const below = await qris({ orderId }, 50_000);
      expect(below.status).toBe(422);
      expect(below.body.error).toMatchObject({ code: "unprocessable", message: "Pembayaran dengan metode ini minimal Rp60.000.", details: { min: 60_000 } });
      const above = await qris({ orderId }, 150_000);
      expect(above.status).toBe(422);
      expect(above.body.error).toMatchObject({ code: "unprocessable", message: "Pembayaran dengan metode ini maksimal Rp120.000.", details: { max: 120_000 } });
      expect(midtrans.charges).toHaveLength(0);
      // The last part of a bill may be below the minimum, or it could never be paid with QRIS.
      await data(call("POST", "payments", { body: { id: randomUUID(), orderId, method: "cash_at_counter", amount: 100_000 } }));
      const last = await data(qris({ orderId }, 50_000));
      expect(last.payment).toMatchObject({ status: "pending", amount: 50_000 });
      await data(call("POST", `payments/${last.payment.id}/cancel`));
    } finally {
      await db.deleteFrom("store_payment_methods").where("store_id", "=", STORE).execute();
    }
  });

  it("keeps a table bill as its open QRIS shows it: no void and no new round meanwhile (review of #194)", async () => {
    const sessionId = randomUUID();
    // Another table: the first one's bill was paid in an earlier case and is still taken.
    const freeTable = (await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).where("id", "<>", tableId).orderBy("code").executeTakeFirstOrThrow()).id;
    await data(call("POST", "table-sessions", { body: { id: sessionId, tableId: freeTable, guestCount: 2 } }));
    const round = await data(call("POST", "orders", { body: { id: randomUUID(), channel: "dine_in", tableSessionId: sessionId, items: [{ id: randomUUID(), dishId: dish, qty: 2 }], printKitchen: false } }));
    await data(call("POST", `table-sessions/${sessionId}/bill`, { body: {} }));
    const id = randomUUID();
    await data(qris({ tableSessionId: sessionId }, 100_000, id));

    const voided = await call("POST", `orders/${round.order.id}/void`, { body: { itemIds: [round.order.items[0].id], reason: "Tamu batal", wasted: false } });
    expect(voided.status).toBe(409);
    expect(voided.body.error).toMatchObject({ code: "invalid_state", details: { reason: "counter_qris_open", paymentId: id } });
    const another = await call("POST", "orders", { body: { id: randomUUID(), channel: "dine_in", tableSessionId: sessionId, items: [{ id: randomUUID(), dishId: dish, qty: 1 }], printKitchen: false } });
    expect(another.status).toBe(409);
    expect(another.body.error).toMatchObject({ code: "invalid_state", details: { reason: "counter_qris_open" } });
    const bill = await db.selectFrom("table_sessions").select(["status", "grand_total"]).where("id", "=", sessionId).executeTakeFirstOrThrow();
    expect(bill).toMatchObject({ status: "bill_requested" });
    expect(Number(bill.grand_total)).toBe(100_000);

    // Once the QR is cancelled, the bill changes again.
    await data(call("POST", `payments/${id}/cancel`));
    await data(call("POST", "orders", { body: { id: randomUUID(), channel: "dine_in", tableSessionId: sessionId, items: [{ id: randomUUID(), dishId: dish, qty: 1 }], printKitchen: false } }));
  });

  it("queues the receipt once when a QRIS clears the bill, on the counter that made it (review of #194)", async () => {
    const printer = await db.insertInto("printers").values({ store_id: STORE, name: "Struk QRIS", role: "receipt", connection: "lan" }).returning("id").executeTakeFirstOrThrow();
    const receipts = (orderId: string) => db.selectFrom("print_jobs").select(["printer_id", "device_id", "type"]).where("order_id", "=", orderId).where("type", "=", "receipt").execute();
    try {
      // A part of the bill prints nothing; the QRIS that clears it prints the receipt, once.
      const created = await data(call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [{ id: randomUUID(), dishId: dish, qty: 2 }], printKitchen: false } }));
      const orderId = created.order.id as string;
      const part = randomUUID();
      await data(qris({ orderId }, 40_000, part));
      midtrans.set(part, "settlement");
      expect((await handleMidtransNotification(db, notification(part, 40_000, "settlement"), deps(), NOON)).outcome).toBe("paid");
      expect(await receipts(orderId)).toHaveLength(0);
      expect((await data(call("GET", `payments/${part}`))).printError).toBeNull();

      const last = randomUUID();
      await data(qris({ orderId }, 60_000, last));
      midtrans.set(last, "settlement");
      expect((await handleMidtransNotification(db, notification(last, 60_000, "settlement"), deps(), NOON)).outcome).toBe("paid");
      // The same notification again, and the counter's own check, queue nothing more.
      await handleMidtransNotification(db, notification(last, 60_000, "settlement"), deps(), NOON);
      const answer = await data(call("GET", `payments/${last}`, { now: new Date(NOON.getTime() + 10_000) }));
      expect(answer).toMatchObject({ payment: { status: "paid" }, order: { paymentStatus: "paid" }, printError: null });
      const device = await paymentRow(last);
      expect(await receipts(orderId)).toEqual([{ printer_id: printer.id, device_id: device.device_id, type: "receipt" }]);

      // The job is written just after the payment commits. A poll in between, with a printer in place,
      // answers "not known yet" (printPending), neither sent nor failed; after the window, the error (reviews of #358).
      await db.deleteFrom("print_jobs").where("order_id", "=", orderId).where("type", "=", "receipt").execute();
      const paidAt = new Date(device.paid_at!).getTime();
      // With the moment the server decides, so the counter asks again just after it (review 5566940276).
      expect(await data(call("GET", `payments/${last}`, { now: new Date(paidAt + 1_000) }))).toMatchObject({ printError: null, printPending: true, printPendingUntil: new Date(paidAt + 5_000).toISOString() });
      const late = await data(call("GET", `payments/${last}`, { now: new Date(paidAt + 6_000) }));
      expect(late.printError).toBe("Struk belum masuk antrean cetak.");
      expect(late.printPending).toBeUndefined();
      expect(late.printPendingUntil).toBeUndefined();
      // The window runs from settlement, not from the request: settled 10 s ago, the first read already says so.
      const tenBack = new Date(NOON.getTime() - 10_000);
      await db.updateTable("payments").set({ paid_at: tenBack }).where("id", "=", last).execute();
      await db.updateTable("orders").set({ paid_at: tenBack }).where("id", "=", orderId).execute();
      const settledEarlier = await data(call("GET", `payments/${last}`, { now: NOON }));
      expect(settledEarlier.printError).toBe("Struk belum masuk antrean cetak.");
      expect(settledEarlier.printPending).toBeUndefined();

      // A store that prints no takeaway receipt: nothing queued, and the answer says why.
      await db.updateTable("merchant_settings").set({ print_takeaway_receipt: false }).where("merchant_id", "=", MERCHANT).execute();
      const skippedOrder = await newOrder();
      const skipped = randomUUID();
      await data(qris({ orderId: skippedOrder }, 50_000, skipped));
      midtrans.set(skipped, "settlement");
      await handleMidtransNotification(db, notification(skipped, 50_000, "settlement"), deps(), NOON);
      expect(await receipts(skippedOrder)).toHaveLength(0);
      expect(await data(call("GET", `payments/${skipped}`))).toMatchObject({ printError: null, printSkipped: "takeaway_receipt_off" });

      // A table's bill: cash for a part, QRIS for the rest; the bill (not a receipt) is queued, once.
      const bills = (sessionId: string) => db.selectFrom("print_jobs").select(["printer_id", "device_id", "type"]).where("table_session_id", "=", sessionId).where("type", "=", "bill").execute();
      // A table of its own: the seed has two, and earlier cases keep both taken.
      const freeTable = (await db.insertInto("dining_tables").values({ store_id: STORE, code: "Q3", area: "Indoor", qr_token: `qris-receipt-${randomUUID()}` }).returning("id").executeTakeFirstOrThrow()).id;
      const sessionId = randomUUID();
      await data(call("POST", "table-sessions", { body: { id: sessionId, tableId: freeTable, guestCount: 2 } }));
      await data(call("POST", "orders", { body: { id: randomUUID(), channel: "dine_in", tableSessionId: sessionId, items: [{ id: randomUUID(), dishId: dish, qty: 2 }], printKitchen: false } }));
      await data(call("POST", "payments", { body: { id: randomUUID(), tableSessionId: sessionId, method: "cash_at_counter", amount: 30_000 } }));
      expect(await bills(sessionId)).toHaveLength(0);
      const rest = randomUUID();
      await data(qris({ tableSessionId: sessionId }, 70_000, rest));
      midtrans.set(rest, "settlement");
      expect((await handleMidtransNotification(db, notification(rest, 70_000, "settlement"), deps(), NOON)).outcome).toBe("paid");
      await handleMidtransNotification(db, notification(rest, 70_000, "settlement"), deps(), NOON);
      expect(await data(call("GET", `payments/${rest}`, { now: new Date(NOON.getTime() + 10_000) }))).toMatchObject({ payment: { status: "paid" }, tableSession: { status: "paid" }, printError: null });
      expect(await bills(sessionId)).toEqual([{ printer_id: printer.id, device_id: (await paymentRow(rest)).device_id, type: "bill" }]);
    } finally {
      await db.updateTable("merchant_settings").set({ print_takeaway_receipt: true }).where("merchant_id", "=", MERCHANT).execute();
      await db.updateTable("printers").set({ is_active: false }).where("id", "=", printer.id).execute();
    }
  });

  it("never shows one store's QRIS to another store's counter", async () => {
    const orderId = await newOrder();
    const id = randomUUID();
    await data(qris({ orderId }, 50_000, id));
    expect((await call("GET", `payments/${id}`, { other: true })).status).toBe(404);
    expect((await call("POST", `payments/${id}/cancel`, { other: true })).status).toBe(404);
    // Nor take QRIS for another store's order.
    expect((await call("POST", "payments/qris", { body: { id: randomUUID(), orderId, amount: 50_000 }, other: true })).status).toBe(404);
    await data(call("POST", `payments/${id}/cancel`));
  });

  it("is never taken offline", async () => {
    const orderId = await newOrder();
    const pushed = await data(call("POST", "sync/push", {
      body: { commands: [{ commandId: randomUUID(), type: "payment.create", membershipId: (await db.selectFrom("memberships").select("id").executeTakeFirstOrThrow()).id, deviceCreatedAt: NOON.toISOString(), payload: { id: randomUUID(), orderId, method: "qris", amount: 50_000 } }] },
    }));
    expect(pushed.results[0].status).toBe("rejected");
  });
});
