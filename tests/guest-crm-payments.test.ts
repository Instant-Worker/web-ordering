import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import type { CounterContext } from "@/server/counter/context";
import type { ProviderPaymentStatus } from "@/lib/integrations/payment-provider";
import type { MidtransHttpRequest, MidtransHttpResponse } from "@/server/payments/midtrans/transport";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer } from "@/server/crm/customers";
import { startGuestSession } from "@/server/crm/guest";
import { adjustPoints, holdPointsForOrder } from "@/server/crm/points";
import { ensureProgram, PROGRAM_DEFAULTS, saveProgram } from "@/server/crm/program";
import { issueVoucher, releaseExpiredVoucherHolds, saveVoucherProgram, type VoucherProgramInput } from "@/server/crm/vouchers";

import type { GatewayCredentials } from "@/server/payments/gateway";
type MidtransCreds = { environment: "sandbox" | "production"; serverKey: string };

/** The stamp reward is on sale everywhere: these tests are not about T-31. */
const ALWAYS_ON_SALE = async () => true;

vi.mock("server-only", () => ({}));

const { parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { saveMidtransAccount } = await import("@/server/payments/gateway");
const { voucherHoldUntil } = await import("@/server/payments/settlement");
const { MidtransPaymentProvider } = await import("@/server/payments/midtrans/adapter");
const { handleMidtransNotification } = await import("@/server/payments/midtrans/notify");
const { midtransSignature } = await import("@/server/payments/midtrans/signature");
const { markRefunded } = await import("@/server/payments/refunds");
const { applyProviderStatus, checkOverduePayment, sweepExpiredPayments, EXPIRY_GRACE_MS } = await import("@/server/payments/online");
const { takePayment } = await import("@/server/counter/payments");
const { cancelOrder } = await import("@/server/counter/orders");
const { registerCounterDevice } = await import("./counter-device");
const { scoreShifts } = await import("@/server/anomaly/shifts");
const { relayOrderEvents } = await import("@/server/crm-bridge");
const { loadPromotionUsage } = await import("@/server/promotions/runtime");

/*
 * Points and vouchers a guest used at checkout on a store paid online first follow the Midtrans payment
 * (ADR-034, ADR-035), against PostgreSQL and a fake Midtrans: committed in the transaction that marks the
 * payment paid, given back when it expires, fails or the counter ends it, never committed for a
 * settlement flagged for a refund, and points earned once on what the order was paid.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const SLUG = "nostro-cafe";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const minutes = (n: number) => new Date(NOON.getTime() + n * 60_000);
// Made-up keys with the sandbox shape. Nothing here reaches Midtrans.
const SERVER_KEY = "SB-Mid-server-TESTONLYcrmPAY1234";
const CLIENT_KEY = "SB-Mid-client-TESTONLY87654321";
const OWNER = { merchantId: MERCHANT, membershipId: null, permissions: new Set(["payment.config", "integration.manage"]) };

/** Snap hands out a token; the status API knows a transaction once the test "pays" it. */
class FakeMidtrans {
  readonly transactions = new Map<string, Record<string, unknown>>();
  snapDown = false;
  transport = async (request: MidtransHttpRequest): Promise<MidtransHttpResponse> => {
    if (request.method === "POST") {
      if (this.snapDown) return { status: 503, body: { error_messages: ["Service unavailable"] } };
      const id = (JSON.parse(request.body!) as { transaction_details: { order_id: string } }).transaction_details.order_id;
      return { status: 201, body: { token: `tok-${id}`, redirect_url: `https://app.sandbox.midtrans.com/snap/v4/redirection/tok-${id}` } };
    }
    const orderId = decodeURIComponent(request.url.split("/v2/")[1].replace("/status", ""));
    const transaction = this.transactions.get(orderId);
    if (!transaction) return { status: 200, body: { status_code: "404", status_message: "Transaction doesn't exist." } };
    return { status: 200, body: { status_code: "200", order_id: orderId, ...transaction } };
  };
  settle(orderId: string, amount: number) {
    this.transactions.set(orderId, { transaction_id: `tx-${orderId}`, transaction_status: "settlement", gross_amount: `${amount}.00`, payment_type: "qris" });
  }
}

function settlementNotification(orderId: string, amount: number) {
  const grossAmount = `${amount}.00`;
  return {
    transaction_time: "2026-09-26 12:01:00",
    transaction_status: "settlement",
    transaction_id: `tx-${orderId}`,
    status_message: "midtrans payment notification",
    status_code: "200",
    signature_key: midtransSignature(orderId, "200", grossAmount, SERVER_KEY),
    payment_type: "qris",
    order_id: orderId,
    merchant_id: "G000000000",
    gross_amount: grossAmount,
    currency: "IDR",
  };
}

describe.skipIf(!testDatabaseUrl)("guest points and vouchers on orders paid online first, against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let midtrans: FakeMidtrans;
  let kopi = "";
  let phoneSeq = 500;
  const providerFactory = (credentials: GatewayCredentials) => new MidtransPaymentProvider(credentials as MidtransCreds, midtrans.transport);
  const deps = () => ({ providerFactory });

  const voucherProgram: VoucherProgramInput = {
    name: "Potongan 10rb",
    discountType: "amount",
    value: 10_000,
    maxDiscount: null,
    minSpend: 0,
    freeDishId: null,
    storeIds: null,
    channels: null,
    sharedCode: null,
    validDays: 30,
    startsAt: null,
    endsAt: null,
    usageLimit: null,
    perCustomerLimit: 1,
    pointsCost: null,
    minTierRank: 0,
    isActive: true,
  };

  /** A member signed in on the guest page, with a personal voucher unless told otherwise. */
  async function guest(options: { voucher?: boolean } = {}) {
    const phone = `+62813000${String(phoneSeq++).padStart(4, "0")}`;
    const customerId = (await identifyCustomer(crm, MERCHANT, { phone, name: "Rani Putri" }, minutes(-60)))!.customerId;
    const { token } = await startGuestSession(crm, { merchantId: MERCHANT, phone, verified: true, now: minutes(-5), rewardOnSale: ALWAYS_ON_SALE });
    let code: string | null = null;
    if (options.voucher !== false) {
      const programId = await saveVoucherProgram(crm, MERCHANT, null, voucherProgram);
      code = (await db.transaction().execute((trx) => issueVoucher(crmDb(trx) as never, { merchantId: MERCHANT, programId, customerId, reason: "manual", now: minutes(-30) }))).code;
    }
    return { phone, customerId, token, code };
  }

  /** Places a takeaway order paid online first, with the member's voucher when given. */
  async function place(member: { token: string; code: string | null }, qty = 2, at = NOON, voucherCode: string | null = member.code) {
    const items = [{ dishId: kopi, qty, note: null, options: [] }];
    const quote = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items, voucherCode }, at, member.token);
    expect(quote.voucherError).toBeNull();
    const input = parseGuestOrderInput({
      idempotencyKey: randomUUID(),
      channel: "takeaway",
      items,
      customerName: "Rani",
      expectedGrandTotal: quote.grandTotal,
      paymentChannel: "QRIS",
      voucherCode: voucherCode ?? undefined,
    });
    const { order } = await placeGuestOrder(db, SLUG, TAKEAWAY, input, at, { providerFactory, memberToken: member.token });
    expect(order).toMatchObject({ status: "pending_payment", paymentStatus: "pending" });
    return order;
  }

  const orderRow = (id: string) => db.selectFrom("orders").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const paymentOf = async (orderId: string) =>
    db.selectFrom("payments").selectAll().where("order_id", "=", orderId).where("integration_id", "is not", null).orderBy("created_at").executeTakeFirstOrThrow();
  const redemptions = (orderId: string) =>
    db.selectFrom("crm_voucher_redemptions").select(["status", "discount_amount"]).where("source_order_id", "=", orderId).orderBy("created_at").execute();
  const doubleUsed = (orderId: string) =>
    db.selectFrom("order_discounts").select(["amount", "double_used_at"]).where("order_id", "=", orderId).where("crm_voucher_redemption_id", "is not", null).execute();
  const voucherStatus = async (code: string) => (await db.selectFrom("crm_vouchers").select("status").where("code", "=", code).executeTakeFirstOrThrow()).status;
  const pastGrace = async (orderId: string) => new Date(new Date((await paymentOf(orderId)).expires_at!).getTime() + EXPIRY_GRACE_MS);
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
  const balance = async (customerId: string) =>
    Number((await db.selectFrom("crm_customers").select("points_balance").where("id", "=", customerId).executeTakeFirstOrThrow()).points_balance);
  const ledger = (customerId: string) =>
    db.selectFrom("crm_point_transactions").select(["kind", "points", "status"]).where("customer_id", "=", customerId).orderBy("created_at").execute();

  /** A cashier with an open shift on a paired Counter device; each call runs one command in its own transaction. */
  let cashier: { userId: string; membershipId: string; deviceId: string } | null = null;
  async function atCounter<T>(now: Date, action: (ctx: CounterContext) => Promise<T>): Promise<T> {
    if (!cashier) {
      const user = await db.insertInto("users").values({ email: `kasir-${randomUUID()}@nostro.test`, full_name: "Kasir Uji" }).returning("id").executeTakeFirstOrThrow();
      const membership = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).returning("id").executeTakeFirstOrThrow();
      const { deviceId } = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-88", name: "Kasir uji" }, NOON);
      await db.insertInto("cashier_shifts").values({ store_id: STORE, device_id: deviceId, opened_by: membership.id, opened_at: NOON }).execute();
      cashier = { userId: user.id, membershipId: membership.id, deviceId };
    }
    const { userId, membershipId, deviceId } = cashier;
    return db.transaction().execute((trx) =>
      action({
        db: trx,
        device: { id: deviceId, code: "POS-88", name: "Kasir uji", storeId: STORE, storeCode: "TBT", storeName: "Nostro Cafe Tebet", timezone: "Asia/Jakarta", merchantId: MERCHANT, merchantSlug: SLUG, merchantName: "Nostro Cafe" },
        actor: { sessionId: null, membershipId, userId, fullName: "Kasir Uji", email: "kasir@nostro.test", roleName: "Owner", permissions: new Set(["payment.take", "order.void", "order.discount", "order.cancel"]) },
        now,
        at: now,
        offline: false,
        orderBaseUrl: null,
      }),
    );
  }
  const cash = (orderId: string, amount: number) => (ctx: CounterContext) => takePayment(ctx, { id: randomUUID(), orderId, method: "cash_at_counter", amount });

  beforeAll(async () => {
    process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString("base64");
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 8 }) }) });
    crm = crmDb(db);

    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    kopi = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Susu", base_price: 25_000 }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: kopi, sort_order: 0 }).execute();
    await db
      .insertInto("store_hours")
      .values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" })))
      .execute();
    // The seed's takeaway channel is paid online first; cash is taken at the counter once it takes an order over.
    await db.insertInto("merchant_payment_methods").values({ merchant_id: MERCHANT, payment_method_code: "cash_at_counter" }).execute();
    midtrans = new FakeMidtrans();
    await saveMidtransAccount(db, OWNER, { enabled: true, environment: "sandbox", clientKey: CLIENT_KEY, serverKey: SERVER_KEY, merchantCode: "" });
    await ensureProgram(crm, MERCHANT);
    // Verification is part of signing in (ADR-035); these sessions are verified already.
    await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: false });
  });

  beforeEach(() => {
    midtrans = new FakeMidtrans();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  describe("a voucher held at checkout", () => {
    it("is committed in the transaction that marks the payment paid, once, however often it is applied", async () => {
      const member = await guest();
      const order = await place(member);
      // 2 × 25.000 less the 10.000 voucher.
      expect(order.grandTotal).toBe(40_000);
      expect(await redemptions(order.id)).toEqual([{ status: "held", discount_amount: "10000" }]);

      const payment = await paymentOf(order.id);
      midtrans.settle(payment.id, order.grandTotal);
      expect(await handleMidtransNotification(db, settlementNotification(payment.id, order.grandTotal), deps(), minutes(2))).toEqual({ status: 200, outcome: "paid" });
      // Final before the CRM relay has run: the payment's own transaction committed it.
      expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
      expect(await redemptions(order.id)).toEqual([{ status: "committed", discount_amount: "10000" }]);
      expect(await voucherStatus(member.code!)).toBe("used");

      // A resent notification, another status check and the relay change nothing.
      expect(await handleMidtransNotification(db, settlementNotification(payment.id, order.grandTotal), deps(), minutes(3))).toEqual({ status: 200, outcome: "duplicate" });
      expect(await applyProviderStatus(db, MERCHANT, payment.id, settled(payment.id, order.grandTotal), "status_check", minutes(3))).toMatchObject({ outcome: "unchanged" });
      await relayOrderEvents(db, minutes(4));
      expect(await redemptions(order.id)).toEqual([{ status: "committed", discount_amount: "10000" }]);
      expect(await voucherStatus(member.code!)).toBe("used");
    });

    it("is given back when the payment runs out in the expiry sweep", async () => {
      const member = await guest();
      const order = await place(member);
      const report = await sweepExpiredPayments(db, deps(), minutes(15));
      expect(report.failed).toBe(0);
      expect(await orderRow(order.id)).toMatchObject({ status: "expired", payment_status: "unpaid" });
      expect(await redemptions(order.id)).toEqual([{ status: "released", discount_amount: "10000" }]);
      expect(await voucherStatus(member.code!)).toBe("active");
      // The guest can use it on the next order.
      const next = await place(member, 2, minutes(20));
      expect(await redemptions(next.id)).toEqual([{ status: "held", discount_amount: "10000" }]);
    });

    it("is given back when Midtrans reports the payment failed", async () => {
      const member = await guest();
      const order = await place(member);
      const payment = await paymentOf(order.id);
      const denied: ProviderPaymentStatus = { ...settled(payment.id, order.grandTotal), state: "failed", rawStatus: "deny", fraudStatus: "deny" };
      expect(await applyProviderStatus(db, MERCHANT, payment.id, denied, "status_check", minutes(2))).toMatchObject({ outcome: "ended" });
      expect(await orderRow(order.id)).toMatchObject({ status: "cancelled", cancel_reason: "payment_failed" });
      expect(await redemptions(order.id)).toEqual([{ status: "released", discount_amount: "10000" }]);
      expect(await voucherStatus(member.code!)).toBe("active");
    });

    it("is committed again when a payment that ran out settles late and brings the order back", async () => {
      const member = await guest();
      const order = await place(member);
      const payment = await paymentOf(order.id);
      await sweepExpiredPayments(db, deps(), minutes(15));
      expect(await redemptions(order.id)).toEqual([{ status: "released", discount_amount: "10000" }]);

      // The guest paid the discounted total on the Snap page they still had open.
      expect(await applyProviderStatus(db, MERCHANT, payment.id, settled(payment.id, order.grandTotal), "notification", minutes(17))).toMatchObject({ outcome: "paid" });
      expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
      expect(await redemptions(order.id)).toEqual([{ status: "committed", discount_amount: "10000" }]);
      expect(await voucherStatus(member.code!)).toBe("used");
    });

    it("stays with the order that took it after a lapse, when the late order's payment settles", async () => {
      const member = await guest();
      const first = await place(member);
      const firstPayment = await paymentOf(first.id);
      await sweepExpiredPayments(db, deps(), minutes(15));
      // The voucher came back and went on a second order before the first order's payment settled late.
      const second = await place(member, 2, minutes(16));
      expect(await applyProviderStatus(db, MERCHANT, firstPayment.id, settled(firstPayment.id, first.grandTotal), "notification", minutes(17))).toMatchObject({ outcome: "paid" });
      expect(await orderRow(first.id)).toMatchObject({ status: "placed", payment_status: "paid" });
      expect(await redemptions(first.id)).toEqual([{ status: "released", discount_amount: "10000" }]);
      expect(await redemptions(second.id)).toEqual([{ status: "held", discount_amount: "10000" }]);

      const secondPayment = await paymentOf(second.id);
      expect(await applyProviderStatus(db, MERCHANT, secondPayment.id, settled(secondPayment.id, second.grandTotal), "notification", minutes(18))).toMatchObject({ outcome: "paid" });
      expect(await redemptions(second.id)).toEqual([{ status: "committed", discount_amount: "10000" }]);
      expect(await voucherStatus(member.code!)).toBe("used");

      // The PM decision on #145: the late order stays paid at what the guest paid, and its discount is
      // recorded on it as "Voucher terpakai ganda". The order that kept the voucher is not marked.
      expect(await orderRow(first.id)).toMatchObject({ grand_total: String(first.grandTotal), payment_status: "paid" });
      expect(await doubleUsed(first.id)).toEqual([{ amount: "10000", double_used_at: minutes(17) }]);
      expect(await doubleUsed(second.id)).toEqual([{ amount: "10000", double_used_at: null }]);
      const notes = await db.selectFrom("order_status_history").select("note").where("order_id", "=", first.id).execute();
      expect(notes.map((n) => n.note).filter((n) => n?.includes("Voucher terpakai ganda"))).toHaveLength(1);
    });

    it("flags the shift it counts for when the late payment settles after that shift was scored (review of #307)", async () => {
      // A cashier's shift in the afternoon, apart from the other tests' times, that ran from before the orders
      // until after the late payment, and was closed and scored before the payment settled.
      const user = await db.insertInto("users").values({ email: `kasir-${randomUUID()}@nostro.test`, full_name: "Kasir Pagi" }).returning("id").executeTakeFirstOrThrow();
      const membership = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).returning("id").executeTakeFirstOrThrow();
      const { deviceId } = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: `POS-${phoneSeq}`, name: "Kasir sore" }, minutes(100));
      const shift = await db
        .insertInto("cashier_shifts")
        .values({ store_id: STORE, device_id: deviceId, opened_by: membership.id, opened_at: minutes(120), status: "closed", closed_by: membership.id, closed_at: minutes(230) })
        .returning("id")
        .executeTakeFirstOrThrow();
      try {
        const member = await guest();
        const first = await place(member, 2, minutes(200));
        const firstPayment = await paymentOf(first.id);
        await sweepExpiredPayments(db, deps(), minutes(215));
        await place(member, 2, minutes(216));
        // The shift closed at minutes(230) and was scored then: nothing to see yet.
        expect(await scoreShifts(db, MERCHANT, [shift.id], minutes(230))).toBe(1);
        const anomaly = () => db.selectFrom("shift_anomalies").select(["flagged", "reasons", "metrics", "computed_at"]).where("shift_id", "=", shift.id).executeTakeFirstOrThrow();
        // Earlier tests' guest orders with no shift open at their time count for the next shift to open: this one.
        const before = await anomaly();
        const count = (row: { metrics: unknown }) => (row.metrics as { voucherDoubleUseCount?: number }).voucherDoubleUseCount ?? 0;

        // The first order's payment settles late, after the shift was scored; the double use falls in the shift.
        expect(await applyProviderStatus(db, MERCHANT, firstPayment.id, settled(firstPayment.id, first.grandTotal), "notification", minutes(225))).toMatchObject({ outcome: "paid" });
        expect((await doubleUsed(first.id))[0].double_used_at).toEqual(minutes(225));
        // Scored again by the settlement, with this double use in it, and flagged.
        const after = await anomaly();
        expect(after.computed_at).toEqual(minutes(225));
        expect(count(after)).toBe(count(before) + 1);
        expect(after.flagged).toBe(true);
        expect((after.reasons as { signal: string }[]).map((r) => r.signal)).toContain("voucher_double_use");
      } finally {
        await db.deleteFrom("shift_anomalies").where("shift_id", "=", shift.id).execute();
        await db.deleteFrom("cashier_shifts").where("id", "=", shift.id).execute();
      }
    });

    it("stays held for as long as its payment waits, past the old 15 minutes (#145 decision)", async () => {
      await sql`INSERT INTO store_settings (store_id, payment_timeout_min) VALUES (${STORE}, 30) ON CONFLICT (store_id) DO UPDATE SET payment_timeout_min = 30`.execute(db);
      try {
        const member = await guest();
        const first = await place(member);
        expect((await paymentOf(first.id)).expires_at).toEqual(minutes(30));
        // The hold runs to the payment's own expiry plus the grace and margin, never a timer of its own (#387).
        const hold = await db.selectFrom("crm_voucher_redemptions").select("hold_expires_at").where("source_order_id", "=", first.id).executeTakeFirstOrThrow();
        expect(hold.hold_expires_at).toEqual(voucherHoldUntil(minutes(30)));
        await releaseExpiredVoucherHolds(crm, minutes(16));
        expect(await redemptions(first.id)).toEqual([{ status: "held", discount_amount: "10000" }]);

        // The CRM tick at 25 minutes: the payment still waits, so the voucher stays with its order.
        await releaseExpiredVoucherHolds(crm, minutes(25));
        expect(await redemptions(first.id)).toEqual([{ status: "held", discount_amount: "10000" }]);
        const items = [{ dishId: kopi, qty: 2, note: null, options: [] }];
        const quote = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items, voucherCode: member.code }, minutes(25), member.token);
        expect(quote.voucherError).toEqual({ code: "held", message: "Voucher ini sedang dipakai di pesanan lain yang belum dibayar." });

        // The payment runs out, and the voucher comes back with it.
        await sweepExpiredPayments(db, deps(), minutes(30));
        expect(await orderRow(first.id)).toMatchObject({ status: "expired" });
        expect(await redemptions(first.id)).toEqual([{ status: "released", discount_amount: "10000" }]);
        expect(await voucherStatus(member.code!)).toBe("active");
      } finally {
        await sql`UPDATE store_settings SET payment_timeout_min = NULL WHERE store_id = ${STORE}`.execute(db);
      }
    });

    it("is held for the payment a guest opens later, when the first one never opened", async () => {
      const member = await guest();
      const items = [{ dishId: kopi, qty: 2, note: null, options: [] }];
      const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items, customerName: "Rani", expectedGrandTotal: 40_000, paymentChannel: "QRIS", voucherCode: member.code });
      midtrans.snapDown = true;
      await expect(placeGuestOrder(db, SLUG, TAKEAWAY, input, NOON, { providerFactory, memberToken: member.token })).rejects.toMatchObject({ code: "payment_unavailable" });
      midtrans.snapDown = false;
      // The guest taps again ten minutes later; the payment opens then and runs for the store's timeout.
      const { order } = await placeGuestOrder(db, SLUG, TAKEAWAY, input, minutes(10), { providerFactory, memberToken: member.token });
      const opened = await db.selectFrom("payments").select("expires_at").where("order_id", "=", order.id).where("status", "=", "pending").executeTakeFirstOrThrow();
      expect(opened.expires_at).toEqual(minutes(25));

      await releaseExpiredVoucherHolds(crm, minutes(20));
      expect(await redemptions(order.id)).toEqual([{ status: "held", discount_amount: "10000" }]);
      await sweepExpiredPayments(db, deps(), minutes(25));
      expect(await redemptions(order.id)).toEqual([{ status: "released", discount_amount: "10000" }]);
    });

    it("is given back when the counter ends the payment, and committed once the counter is paid", async () => {
      const member = await guest();
      const order = await place(member);
      const later = await pastGrace(order.id);
      await checkOverduePayment(db, MERCHANT, order.id, deps(), later);

      // Part of the bill in cash: the online payment ends first, and the hold with it.
      await atCounter(later, cash(order.id, 5_000));
      expect(await orderRow(order.id)).toMatchObject({ status: "pending_payment", payment_status: "pay_at_counter" });
      expect((await paymentOf(order.id)).provider_status).toBe("servana:counter_after_expiry");
      expect(await redemptions(order.id)).toEqual([{ status: "released", discount_amount: "10000" }]);

      // The rest pays the order, still at its discounted total: the voucher is spent with that payment.
      await atCounter(later, cash(order.id, order.grandTotal - 5_000));
      expect(await orderRow(order.id)).toMatchObject({ status: "placed", payment_status: "paid" });
      expect(await redemptions(order.id)).toEqual([{ status: "committed", discount_amount: "10000" }]);
      expect(await voucherStatus(member.code!)).toBe("used");

      // A late Snap settlement is a second payment, flagged for a refund; the voucher is spent once.
      const payment = await paymentOf(order.id);
      expect(await applyProviderStatus(db, MERCHANT, payment.id, settled(payment.id, order.grandTotal), "notification", later)).toMatchObject({ outcome: "duplicate_payment" });
      expect(await redemptions(order.id)).toEqual([{ status: "committed", discount_amount: "10000" }]);
    });

    it("is not committed by a late settlement the order can no longer take (cancelled at the counter)", async () => {
      const member = await guest();
      const order = await place(member);
      const payment = await paymentOf(order.id);
      const later = await pastGrace(order.id);
      await checkOverduePayment(db, MERCHANT, order.id, deps(), later);
      await atCounter(later, (ctx) => cancelOrder(ctx, { orderId: order.id, reason: "Tamu pergi" }));
      expect(await orderRow(order.id)).toMatchObject({ status: "cancelled" });
      expect(await redemptions(order.id)).toEqual([{ status: "released", discount_amount: "10000" }]);

      expect(await applyProviderStatus(db, MERCHANT, payment.id, settled(payment.id, order.grandTotal), "notification", later)).toMatchObject({ outcome: "needs_refund" });
      await relayOrderEvents(db, later);
      expect(await orderRow(order.id)).toMatchObject({ status: "cancelled" });
      expect(await redemptions(order.id)).toEqual([{ status: "released", discount_amount: "10000" }]);
      expect(await voucherStatus(member.code!)).toBe("active");
    });

    it("is given back when the counter cancels an order whose online payment never opened", async () => {
      const member = await guest();
      const items = [{ dishId: kopi, qty: 2, note: null, options: [] }];
      const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items, customerName: "Rani", expectedGrandTotal: 40_000, paymentChannel: "QRIS", voucherCode: member.code });
      midtrans.snapDown = true;
      await expect(placeGuestOrder(db, SLUG, TAKEAWAY, input, NOON, { providerFactory, memberToken: member.token })).rejects.toMatchObject({ code: "payment_unavailable" });
      // The order is saved waiting for payment with its voucher held, and has no open payment to end.
      const order = await db.selectFrom("orders").select("id").where("idempotency_key", "=", input.idempotencyKey).executeTakeFirstOrThrow();
      expect(await redemptions(order.id)).toEqual([{ status: "held", discount_amount: "10000" }]);

      await atCounter(minutes(5), (ctx) => cancelOrder(ctx, { orderId: order.id, reason: "Tamu pergi" }));
      expect(await orderRow(order.id)).toMatchObject({ status: "cancelled" });
      expect(await redemptions(order.id)).toEqual([{ status: "released", discount_amount: "10000" }]);
      expect(await voucherStatus(member.code!)).toBe("active");
    });

    it("is not quoted or accepted on a second order while the first still waits for payment (#145)", async () => {
      const member = await guest();
      const first = await place(member);
      expect(await redemptions(first.id)).toEqual([{ status: "held", discount_amount: "10000" }]);
      expect(await voucherStatus(member.code!)).toBe("active");

      const items = [{ dishId: kopi, qty: 2, note: null, options: [] }];
      const quote = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items, voucherCode: member.code }, minutes(1), member.token);
      expect(quote.voucherError).toEqual({ code: "held", message: "Voucher ini sedang dipakai di pesanan lain yang belum dibayar." });
      expect(quote.grandTotal).toBe(50_000);

      // A guest who still sends the discounted total gets a voucher message, not a server error.
      const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items, customerName: "Rani", expectedGrandTotal: 40_000, paymentChannel: "QRIS", voucherCode: member.code });
      await expect(placeGuestOrder(db, SLUG, TAKEAWAY, input, minutes(1), { providerFactory, memberToken: member.token })).rejects.toMatchObject({
        code: "voucher_unavailable",
        message: "Voucher ini sedang dipakai di pesanan lain yang belum dibayar.",
      });
      expect(await db.selectFrom("orders").select("id").where("idempotency_key", "=", input.idempotencyKey).executeTakeFirst()).toBeUndefined();
      expect(await redemptions(first.id)).toEqual([{ status: "held", discount_amount: "10000" }]);
    });

    it("answers voucher_unavailable, not a 500, when the hold's insert hits the voucher index anyway (#271 review)", async () => {
      const member = await guest();
      const items = [{ dishId: kopi, qty: 2, note: null, options: [] }];
      const quote = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items, voucherCode: member.code }, NOON, member.token);
      expect(quote.voucherError).toBeNull();
      // The check and the hold's insert can only disagree if something writes a live redemption between
      // them. This trigger plays that writer: it slips in another order's hold just before ours is inserted.
      const decoy = randomUUID();
      await sql`
        CREATE FUNCTION test_steal_voucher() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.source_order_id <> ${sql.lit(decoy)}::uuid AND NEW.voucher_id IS NOT NULL THEN
            INSERT INTO crm_voucher_redemptions (merchant_id, program_id, voucher_id, customer_id, source_order_id, discount_amount, status)
            VALUES (NEW.merchant_id, NEW.program_id, NEW.voucher_id, NEW.customer_id, ${sql.lit(decoy)}::uuid, NEW.discount_amount, 'held');
          END IF;
          RETURN NEW;
        END $$`.execute(db);
      await sql`CREATE TRIGGER test_steal_voucher BEFORE INSERT ON crm_voucher_redemptions FOR EACH ROW EXECUTE FUNCTION test_steal_voucher()`.execute(db);
      try {
        const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items, customerName: "Rani", expectedGrandTotal: quote.grandTotal, paymentChannel: "QRIS", voucherCode: member.code });
        await expect(placeGuestOrder(db, SLUG, TAKEAWAY, input, NOON, { providerFactory, memberToken: member.token })).rejects.toMatchObject({
          code: "voucher_unavailable",
          message: "Voucher ini sedang dipakai di pesanan lain yang belum dibayar.",
          details: { reason: "held" },
        });
        // Nothing was saved, the decoy included: the placement rolled back as one transaction.
        expect(await db.selectFrom("orders").select("id").where("idempotency_key", "=", input.idempotencyKey).executeTakeFirst()).toBeUndefined();
        expect(await redemptions(decoy)).toEqual([]);
      } finally {
        await sql`DROP TRIGGER test_steal_voucher ON crm_voucher_redemptions`.execute(db);
        await sql`DROP FUNCTION test_steal_voucher()`.execute(db);
      }
    });
  });

  describe("points held for an order paid online first", () => {
    it("are posted with the payment and given back when a payment runs out", async () => {
      const member = await guest({ voucher: false });
      await adjustPoints(crm, { merchantId: MERCHANT, customerId: member.customerId, points: 300, note: "Saldo awal", membershipId: randomUUID(), now: minutes(-60) });
      const paid = await place(member, 2, NOON, null);
      const lapsed = await place(member, 2, NOON, null);
      await holdPointsForOrder(crm, { merchantId: MERCHANT, customerId: member.customerId, orderId: paid.id, points: 100, orderSubtotal: 50_000, now: minutes(1) });
      await holdPointsForOrder(crm, { merchantId: MERCHANT, customerId: member.customerId, orderId: lapsed.id, points: 100, orderSubtotal: 50_000, now: minutes(1) });
      expect(await balance(member.customerId)).toBe(100);
      const heldFor = (orderId: string) => db.selectFrom("crm_point_transactions").select("status").where("reference", "=", orderId).where("kind", "=", "redeem").execute();

      const payment = await paymentOf(paid.id);
      expect(await applyProviderStatus(db, MERCHANT, payment.id, settled(payment.id, paid.grandTotal), "notification", minutes(2))).toMatchObject({ outcome: "paid" });
      expect(await heldFor(paid.id)).toEqual([{ status: "posted" }]);

      // Paid first: the lapsed order's payment is the one the sweep ends.
      await sweepExpiredPayments(db, deps(), minutes(15));
      expect(await orderRow(lapsed.id)).toMatchObject({ status: "expired" });
      expect(await heldFor(lapsed.id)).toEqual([{ status: "released" }]);
      expect(await balance(member.customerId)).toBe(200);
    });
  });

  describe("points earned on an order paid online first", () => {
    /** The kitchen served the order; with its payment that completes it, and CRM credits it on the next relay. */
    const serve = (orderId: string, at: Date) => db.updateTable("orders").set({ status: "completed", completed_at: at }).where("id", "=", orderId).execute();

    it("are earned once on the paid total, and kept when a late second payment is refunded in full", async () => {
      const member = await guest({ voucher: false });
      const order = await place(member, 2, NOON, null);
      expect(order.grandTotal).toBe(50_000);
      const later = await pastGrace(order.id);
      await checkOverduePayment(db, MERCHANT, order.id, deps(), later);
      await relayOrderEvents(db, later);
      // Not paid yet: nothing earned.
      expect(await balance(member.customerId)).toBe(0);

      await atCounter(later, cash(order.id, order.grandTotal));
      await serve(order.id, later);
      await relayOrderEvents(db, later);
      // 50.000 at 10.000 a point.
      expect(await balance(member.customerId)).toBe(5);

      // Snap settles the abandoned payment late: the order was paid already, so the whole payment is refunded.
      const payment = await paymentOf(order.id);
      expect(await applyProviderStatus(db, MERCHANT, payment.id, settled(payment.id, order.grandTotal), "notification", minutes(40))).toMatchObject({ outcome: "duplicate_payment", refundRupiah: order.grandTotal });
      await relayOrderEvents(db, minutes(41));
      const [refund] = await db.selectFrom("refunds").select("id").where("order_id", "=", order.id).execute();
      await markRefunded(db, OWNER, { refundId: refund.id, storeId: STORE, providerRef: "RF-9" }, minutes(60));
      await relayOrderEvents(db, minutes(61));
      await relayOrderEvents(db, minutes(62));

      // The refund gave back money the order never kept: the cash still paid it, and its points stay.
      expect(await balance(member.customerId)).toBe(5);
      expect((await ledger(member.customerId)).filter((t) => t.kind !== "adjust")).toEqual([{ kind: "earn", points: 5, status: "posted" }]);
      expect(await db.selectFrom("crm_orders").select(["counted_spend", "refunded_amount", "points_earned"]).where("source_order_id", "=", order.id).executeTakeFirstOrThrow()).toEqual({
        counted_spend: "50000",
        refunded_amount: "0",
        points_earned: 5,
      });
    });

    it("are earned on the whole total when only the part over what was owed is refunded", async () => {
      const member = await guest({ voucher: false });
      const order = await place(member, 2, NOON, null);
      const later = await pastGrace(order.id);
      await checkOverduePayment(db, MERCHANT, order.id, deps(), later);
      await atCounter(later, cash(order.id, 5_000));

      // Snap settles the full total late: the order keeps 45.000 of it and 5.000 is flagged for a refund.
      const payment = await paymentOf(order.id);
      expect(await applyProviderStatus(db, MERCHANT, payment.id, settled(payment.id, order.grandTotal), "notification", later)).toMatchObject({ outcome: "paid", refundRupiah: 5_000 });
      await serve(order.id, later);
      const [refund] = await db.selectFrom("refunds").select("id").where("order_id", "=", order.id).execute();
      await markRefunded(db, OWNER, { refundId: refund.id, storeId: STORE, providerRef: "" }, minutes(60));
      await relayOrderEvents(db, minutes(61));

      expect(await balance(member.customerId)).toBe(5);
      expect((await ledger(member.customerId)).map((t) => t.kind)).toEqual(["earn"]);
    });
  });

  describe("a promo with a quota (ADR-044)", () => {
    afterEach(async () => {
      await db.deleteFrom("order_discounts").where("promotion_id", "is not", null).execute();
      await db.deleteFrom("promotions").where("merchant_id", "=", MERCHANT).execute();
    });

    it("keeps the discount on a late-paid order whose use another order took, and records it over its limit", async () => {
      const promo = await db
        .insertInto("promotions")
        .values({ merchant_id: MERCHANT, name: "Hemat, sekali saja", type: "amount", value: 5_000, kind: "bill_discount", usage_limit: 1 })
        .returning("id")
        .executeTakeFirstOrThrow();
      const usage = async () => (await loadPromotionUsage(db, MERCHANT, [promo.id], null)).get(promo.id)?.total ?? 0;
      const first = await place(await guest({ voucher: false }), 2, NOON, null);
      expect(first.discountTotal).toBe(5_000);
      const firstPayment = await paymentOf(first.id);
      await sweepExpiredPayments(db, deps(), minutes(15));
      expect(await usage()).toBe(0);
      // The freed use goes to another guest before the first guest's payment settles late.
      const second = await place(await guest({ voucher: false }), 2, minutes(16), null);
      expect(second.discountTotal).toBe(5_000);

      expect(await applyProviderStatus(db, MERCHANT, firstPayment.id, settled(firstPayment.id, first.grandTotal), "notification", minutes(17))).toMatchObject({ outcome: "paid" });
      // The guest paid the discounted total, so the order keeps it; the overrun is on its history.
      expect(await orderRow(first.id)).toMatchObject({ status: "placed", payment_status: "paid" });
      expect(await usage()).toBe(2);
      const history = await db.selectFrom("order_status_history").select("note").where("order_id", "=", first.id).where("to_status", "=", "placed").execute();
      expect(history.map((h) => h.note).join("\n")).toContain('promo over its limit after a late payment: "Hemat, sekali saja"');

      // An order paid in time over nobody's use records nothing.
      const secondPayment = await paymentOf(second.id);
      await applyProviderStatus(db, MERCHANT, secondPayment.id, settled(secondPayment.id, second.grandTotal), "notification", minutes(18));
      const notes = await db.selectFrom("order_status_history").select("note").where("order_id", "=", second.id).execute();
      expect(notes.some((h) => h.note?.includes("over its limit"))).toBe(false);
    });
  });
});
