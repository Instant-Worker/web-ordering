import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { hashPassword } from "@/server/auth/password";
import { registerCounterDevice } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { saveStoreChannel } from "@/server/stores/config";

/*
 * Shift totals and cash at the till (#154, persona and QA findings): a guest's QR order paid at the
 * counter counts in the shift's orders and sales, not only in its cash; cash is named "Tunai" and is
 * switched on with a channel paid at the till by staff who may configure payments.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const DAY = "2026-09-26";
const NOON = new Date(`${DAY}T12:00:00+07:00`);
const PASSWORD = "kasir-nostro-2026";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

describe.skipIf(!testDatabaseUrl)("shift totals and cash at the till against PostgreSQL", () => {
  let db: Kysely<DB>;
  let deviceToken = "";
  let session = "";
  let membershipId = "";
  let shiftId = "";
  let secondStore = "";
  let orderNo = 0;

  const call = async (method: string, route: string, opts: { body?: unknown; key?: string } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    if (session) headers.authorization = `Bearer ${session}`;
    if (method !== "GET") headers["idempotency-key"] = opts.key ?? randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: NOON, orderBaseUrl: null });
    return { status: response.status, body: (await response.json()) as { data?: Loose; error?: { code: string; message: string; details: Loose } } };
  };
  const data = async (reply: Promise<Awaited<ReturnType<typeof call>>>) => {
    const r = await reply;
    if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body.error)}`);
    return r.body.data;
  };
  // A guest order from the table QR: placed without a shift, to be paid at the counter.
  const guestOrder = async (storeId: string, total: number) =>
    (
      await db
        .insertInto("orders")
        .values({
          merchant_id: MERCHANT, store_id: storeId, source: "qr_table", channel: "dine_in", business_date: DAY, order_no: `A${String(++orderNo).padStart(3, "0")}`,
          subtotal: total, grand_total: total, rounding_mode: "none", status: "placed", payment_status: "pay_at_counter",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    await db.insertInto("merchant_payment_methods").values({ merchant_id: MERCHANT, payment_method_code: "cash_at_counter" }).execute();
    const user = await db.insertInto("users").values({ email: "budi@nostro.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    membershipId = (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    secondStore = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KMG", name: "Nostro Kemang" }).returning("id").executeTakeFirstOrThrow()).id;

    const registered = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, NOON);
    deviceToken = (await data(call("POST", "devices/pair", { body: { pairingCode: registered.pairingCode } }))).deviceToken;
    session = (await data(call("POST", "auth/login", { body: { email: "budi@nostro.test", password: PASSWORD } }))).sessionToken;
    shiftId = randomUUID();
    await data(call("POST", "shifts", { body: { id: shiftId, openingCash: 100_000 } }));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("counts a guest's QR order paid at the till in the shift's orders and sales, not only in its cash", async () => {
    const before = await data(call("GET", `shifts/${shiftId}`));
    const qr = await guestOrder(STORE, 32_000);
    await data(call("POST", "payments", { body: { id: randomUUID(), orderId: qr, method: "cash_at_counter", amount: 32_000, tendered: 50_000 } }));
    const after = await data(call("GET", `shifts/${shiftId}`));
    expect(after.cashSales - before.cashSales).toBe(32_000);
    expect(after.orderCount - before.orderCount).toBe(1);
    expect(after.salesTotal - before.salesTotal).toBe(32_000);
    expect(after.otherShiftPayments).toEqual(before.otherShiftPayments);
  });

  it("counts an order split across two payments once, and leaves out unpaid guest orders and other stores", async () => {
    const before = await data(call("GET", `shifts/${shiftId}`));
    const split = await guestOrder(STORE, 60_000);
    await data(call("POST", "payments", { body: { id: randomUUID(), orderId: split, method: "cash_at_counter", amount: 20_000 } }));
    await data(call("POST", "payments", { body: { id: randomUUID(), orderId: split, method: "cash_at_counter", amount: 40_000 } }));
    await guestOrder(STORE, 45_000); // still waiting at the till
    await guestOrder(secondStore, 70_000); // another store's guest
    const after = await data(call("GET", `shifts/${shiftId}`));
    expect(after.orderCount - before.orderCount).toBe(1);
    expect(after.salesTotal - before.salesTotal).toBe(60_000);
    expect(after.cashSales - before.cashSales).toBe(60_000);
  });

  it("does not call a second payment in the same shift 'from another shift's order', for a guest order or a table bill (QA round 2, CTR-4)", async () => {
    // QA saw "Pembayaran dari pesanan shift lain: 1 (Rp 31.000)" on the shift that took table 1's whole
    // bill, both orders rung up during that shift. A shiftless order (a guest's QR order, or a bill of
    // them) counts in the shift of its first till payment; a later payment in that same shift was read
    // as money for another shift's order because it was not itself the first.
    const before = await data(call("GET", `shifts/${shiftId}`));
    const split = await guestOrder(STORE, 60_000);
    await data(call("POST", "payments", { body: { id: randomUUID(), orderId: split, method: "cash_at_counter", amount: 20_000 } }));
    await data(call("POST", "payments", { body: { id: randomUUID(), orderId: split, method: "cash_at_counter", amount: 40_000 } }));

    const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).where("qr_token", "=", "dev-table-1").executeTakeFirstOrThrow();
    const bill = await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id, opened_via: "qr", grand_total: 31_000, subtotal: 31_000 }).returning("id").executeTakeFirstOrThrow();
    for (const total of [12_500, 18_500]) {
      const id = await guestOrder(STORE, total);
      await db.updateTable("orders").set({ table_session_id: bill.id, payment_status: "on_bill" }).where("id", "=", id).execute();
    }
    await data(call("POST", "payments", { body: { id: randomUUID(), tableSessionId: bill.id, method: "cash_at_counter", amount: 11_000 } }));
    await data(call("POST", "payments", { body: { id: randomUUID(), tableSessionId: bill.id, method: "cash_at_counter", amount: 20_000 } }));

    const after = await data(call("GET", `shifts/${shiftId}`));
    expect(after.orderCount - before.orderCount).toBe(3);
    expect(after.salesTotal - before.salesTotal).toBe(91_000);
    expect(after.cashSales - before.cashSales).toBe(91_000);
    expect(after.otherShiftPayments).toEqual(before.otherShiftPayments);
  });

  it("takes no money for a test order's table bill, through the API or straight into payments (ADR-058, #512)", async () => {
    const before = await data(call("GET", `shifts/${shiftId}`));
    const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).where("qr_token", "=", "dev-table-2").executeTakeFirstOrThrow();
    const bill = await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id, opened_via: "qr", grand_total: 7_000, subtotal: 7_000 }).returning("id").executeTakeFirstOrThrow();
    // A test order is one from its insert (is_test cannot change afterwards).
    await db
      .insertInto("orders")
      .values({
        merchant_id: MERCHANT, store_id: STORE, source: "qr_table", channel: "dine_in", business_date: DAY, order_no: `A${String(++orderNo).padStart(3, "0")}`,
        subtotal: 7_000, grand_total: 7_000, rounding_mode: "none", status: "placed", payment_status: "on_bill", table_session_id: bill.id,
        is_test: true, test_expires_at: new Date(NOON.getTime() + 3_600_000),
      })
      .execute();

    // Counter refuses it as it refuses paying a test order on its own.
    const refused = await call("POST", "payments", { body: { id: randomUUID(), tableSessionId: bill.id, method: "cash_at_counter", amount: 7_000 } });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: "invalid_state", message: "Pesanan uji tidak dibayar. Hapus pesanan ini setelah selesai mencoba.", details: { reason: "test_order" } });

    // The same answer, reason included, for a test order paid on its own (#521).
    const alone = await db
      .insertInto("orders")
      .values({
        merchant_id: MERCHANT, store_id: STORE, source: "qr_table", channel: "dine_in", business_date: DAY, order_no: `A${String(++orderNo).padStart(3, "0")}`,
        subtotal: 7_000, grand_total: 7_000, rounding_mode: "none", status: "placed", payment_status: "pay_at_counter",
        is_test: true, test_expires_at: new Date(NOON.getTime() + 3_600_000),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const aloneRefused = await call("POST", "payments", { body: { id: randomUUID(), orderId: alone.id, method: "cash_at_counter", amount: 7_000 } });
    expect(aloneRefused.status).toBe(409);
    expect(aloneRefused.body.error).toMatchObject({ code: "invalid_state", details: { reason: "test_order" } });

    // The database refuses the row too (0087), whoever writes it.
    const cash = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").executeTakeFirstOrThrow();
    await expect(
      db
        .insertInto("payments")
        .values({ table_session_id: bill.id, shift_id: shiftId, merchant_payment_method_id: cash.id, amount: 7_000, status: "paid", idempotency_key: randomUUID(), paid_at: NOON })
        .execute(),
    ).rejects.toThrow(/test order/);

    const after = await data(call("GET", `shifts/${shiftId}`));
    expect([after.orderCount - before.orderCount, after.salesTotal - before.salesTotal, after.cashSales - before.cashSales]).toEqual([0, 0, 0]);
    expect(after.otherShiftPayments).toEqual(before.otherShiftPayments);
    expect(await db.selectFrom("payments").select("id").where("table_session_id", "=", bill.id).execute()).toEqual([]);
  });

  it("breaks the shift's net sales into gross, discount, charges and rounding that add up, as the day close does (#451)", async () => {
    const before = await data(call("GET", `shifts/${shiftId}`));
    // 50.000 - 5.000 + 4.950 + 50 = 50.000.
    const qr = await guestOrder(STORE, 50_000);
    await db.updateTable("orders").set({ discount_total: 5_000, charge_total: 4_950, rounding_amount: 50 }).where("id", "=", qr).execute();
    await data(call("POST", "payments", { body: { id: randomUUID(), orderId: qr, method: "cash_at_counter", amount: 50_000 } }));
    const after = await data(call("GET", `shifts/${shiftId}`));
    const delta = (key: string) => after[key] - before[key];
    expect(["grossSales", "discountTotal", "chargeTotal", "roundingTotal", "salesTotal"].map(delta)).toEqual([50_000, 5_000, 4_950, 50, 50_000]);
    expect(after.grossSales - after.discountTotal + after.chargeTotal + after.roundingTotal).toBe(after.salesTotal);
  });

  it("counts an order taken in one shift and paid in the next only in the shift that took it", async () => {
    const earlier = await db
      .insertInto("cashier_shifts")
      .values({ store_id: STORE, opened_by: membershipId, closed_by: membershipId, opening_cash: 0, counted_cash: 0, expected_cash: 0, business_date: DAY, status: "closed", opened_at: new Date(NOON.getTime() - 3_600_000), closed_at: new Date(NOON.getTime() - 1_800_000) })
      .returning("id")
      .executeTakeFirstOrThrow();
    const beforeA = await data(call("GET", `shifts/${earlier.id}`));
    const beforeB = await data(call("GET", `shifts/${shiftId}`));
    const order = await guestOrder(STORE, 50_000);
    const till = await db.selectFrom("ordering_devices").select("id").where("store_id", "=", STORE).where("code", "=", "POS-01").executeTakeFirstOrThrow();
    await db.updateTable("orders").set({ shift_id: earlier.id, source: "console", device_id: till.id, created_by: membershipId }).where("id", "=", order).execute();
    await data(call("POST", "payments", { body: { id: randomUUID(), orderId: order, method: "cash_at_counter", amount: 50_000 } }));
    const afterA = await data(call("GET", `shifts/${earlier.id}`));
    const afterB = await data(call("GET", `shifts/${shiftId}`));
    expect(afterA.orderCount - beforeA.orderCount).toBe(1);
    expect(afterA.salesTotal - beforeA.salesTotal).toBe(50_000);
    expect(afterB.orderCount - beforeB.orderCount).toBe(0);
    expect(afterB.salesTotal - beforeB.salesTotal).toBe(0);
    // The drawer that took the cash still expects it, and the shift says the money is for another shift's order.
    expect(afterB.cashSales - beforeB.cashSales).toBe(50_000);
    expect(afterB.otherShiftPayments.amount - beforeB.otherShiftPayments.amount).toBe(50_000);
    expect(afterA.otherShiftPayments.amount - beforeA.otherShiftPayments.amount).toBe(0);
  });

  it("counts a guest's QR order paid across two shifts only in the shift of its first payment, so shift sales add up", async () => {
    const earlier = await db
      .insertInto("cashier_shifts")
      .values({ store_id: STORE, opened_by: membershipId, closed_by: membershipId, opening_cash: 0, counted_cash: 40_000, expected_cash: 40_000, business_date: DAY, status: "closed", opened_at: new Date(NOON.getTime() - 7_200_000), closed_at: new Date(NOON.getTime() - 5_400_000) })
      .returning("id")
      .executeTakeFirstOrThrow();
    const cash = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").executeTakeFirstOrThrow();
    const beforeA = await data(call("GET", `shifts/${earlier.id}`));
    const beforeB = await data(call("GET", `shifts/${shiftId}`));
    const split = await guestOrder(STORE, 90_000);
    // 40.000 taken in shift A before the handover, the other 50.000 in shift B.
    await db
      .insertInto("payments")
      .values({ order_id: split, shift_id: earlier.id, merchant_payment_method_id: cash.id, amount: 40_000, status: "paid", idempotency_key: randomUUID(), paid_at: new Date(NOON.getTime() - 6_000_000) })
      .execute();
    await data(call("POST", "payments", { body: { id: randomUUID(), orderId: split, method: "cash_at_counter", amount: 50_000 } }));
    const afterA = await data(call("GET", `shifts/${earlier.id}`));
    const afterB = await data(call("GET", `shifts/${shiftId}`));
    expect([afterA.orderCount - beforeA.orderCount, afterA.salesTotal - beforeA.salesTotal, afterA.cashSales - beforeA.cashSales]).toEqual([1, 90_000, 40_000]);
    expect([afterB.orderCount - beforeB.orderCount, afterB.salesTotal - beforeB.salesTotal, afterB.cashSales - beforeB.cashSales]).toEqual([0, 0, 50_000]);
    // The invariant: the order's total is counted once across the shifts.
    expect(afterA.salesTotal - beforeA.salesTotal + (afterB.salesTotal - beforeB.salesTotal)).toBe(90_000);
    // Shift B shows its 50.000 as money for an order counted in shift A; shift A's own first payment is not.
    expect([afterB.otherShiftPayments.count - beforeB.otherShiftPayments.count, afterB.otherShiftPayments.amount - beforeB.otherShiftPayments.amount]).toEqual([1, 50_000]);
    expect(afterA.otherShiftPayments.amount - beforeA.otherShiftPayments.amount).toBe(0);
  });

  it("lets two channel saves at once switch Tunai on without one failing", async () => {
    const channel = { channel: "takeaway" as const, isEnabled: true, paymentTiming: "pay_at_counter" as const, dineInMode: null, minOrderAmount: 0, callWaiter: false, requestBill: false, formTemplateId: null };
    // The race is timing-bound, so it runs a few rounds, each on a merchant without a cash row yet.
    for (let round = 0; round < 10; round++) {
      const merchant = (await db.insertInto("merchants").values({ name: `Kopi ${round}`, slug: `kopi-race-${round}` }).returning("id").executeTakeFirstOrThrow()).id;
      const stores = await db.insertInto("stores").values([{ merchant_id: merchant, code: "S1", name: "Satu" }, { merchant_id: merchant, code: "S2", name: "Dua" }]).returning("id").execute();
      const admin = { merchantId: merchant, membershipId: null };
      const saves = await Promise.allSettled(stores.map((store) => saveStoreChannel(db, admin, store.id, channel, { mayConfigurePayments: true })));
      expect(saves.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
      const rows = await db.selectFrom("merchant_payment_methods").select("is_enabled").where("merchant_id", "=", merchant).where("payment_method_code", "=", "cash_at_counter").execute();
      expect(rows).toEqual([{ is_enabled: true }]);
      // One switch-on, one audit row.
      const audits = await db.selectFrom("settings_audit_log").select("id").where("merchant_id", "=", merchant).where("table_name", "=", "merchant_payment_methods").execute();
      expect(audits).toHaveLength(1);
    }
  });

  it("switches Tunai on with a channel paid at the till, so the owner sets it in one place", async () => {
    const cash = () => db.selectFrom("merchant_payment_methods").select("is_enabled").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").executeTakeFirstOrThrow();
    await db.updateTable("merchant_payment_methods").set({ is_enabled: false }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").execute();
    const owner = { merchantId: MERCHANT, membershipId };
    const channel = { channel: "takeaway" as const, isEnabled: true, dineInMode: null, minOrderAmount: 0, callWaiter: false, requestBill: false, formTemplateId: null };
    await saveStoreChannel(db, owner, secondStore, { ...channel, paymentTiming: "pay_per_order" }, { mayConfigurePayments: true });
    expect((await cash()).is_enabled).toBe(false);
    // Without payment.config the save is refused while the till could take no money, and the attempt is logged.
    await expect(saveStoreChannel(db, owner, secondStore, { ...channel, paymentTiming: "pay_at_counter" })).rejects.toThrow(/Minta Owner mengaktifkan Tunai/);
    expect((await cash()).is_enabled).toBe(false);
    const refused = await db.selectFrom("settings_audit_log").select("new_value").where("merchant_id", "=", MERCHANT).where("table_name", "=", "store_channels").where("record_id", "=", secondStore).execute();
    expect(refused.some((r) => JSON.stringify(r.new_value).includes("counter_cash_needs_payment_config"))).toBe(true);
    // A manager limited to some stores cannot switch on the merchant's methods either.
    const managerUser = await db.insertInto("users").values({ email: "rina@nostro.test", full_name: "Rina" }).returning("id").executeTakeFirstOrThrow();
    const manager = (await db.insertInto("memberships").values({ user_id: managerUser.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("membership_stores").values({ merchant_id: MERCHANT, membership_id: manager, store_id: secondStore }).execute();
    await expect(saveStoreChannel(db, { merchantId: MERCHANT, membershipId: manager }, secondStore, { ...channel, paymentTiming: "pay_at_counter" }, { mayConfigurePayments: true })).rejects.toThrow(/Minta Owner/);
    expect((await cash()).is_enabled).toBe(false);
    await saveStoreChannel(db, owner, secondStore, { ...channel, paymentTiming: "pay_at_counter" }, { mayConfigurePayments: true });
    expect((await cash()).is_enabled).toBe(true);
    // Once the till takes cash, a save without payment.config goes through and changes no method.
    await saveStoreChannel(db, owner, secondStore, { ...channel, paymentTiming: "pay_at_counter" });
    // The owner turns Tunai off on Pembayaran; the store manager can still edit the channel's minimum order,
    // because that save does not turn paying at the till on.
    await db.updateTable("merchant_payment_methods").set({ is_enabled: false }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").execute();
    await saveStoreChannel(db, { merchantId: MERCHANT, membershipId: manager }, secondStore, { ...channel, paymentTiming: "pay_at_counter", minOrderAmount: 30_000 });
    expect((await db.selectFrom("store_channels").select("min_order_amount").where("store_id", "=", secondStore).where("channel", "=", "takeaway").executeTakeFirstOrThrow()).min_order_amount).toBe("30000");
    expect((await cash()).is_enabled).toBe(false);
    // The owner, who may configure payments, gets the same answer: an edit to a channel that already pays
    // at the till leaves a Tunai they switched off alone, and writes no audit row saying it was switched on.
    const methodAudits = () => db.selectFrom("settings_audit_log").select("id").where("merchant_id", "=", MERCHANT).where("table_name", "=", "merchant_payment_methods").execute();
    const auditsBefore = (await methodAudits()).length;
    await saveStoreChannel(db, owner, secondStore, { ...channel, paymentTiming: "pay_at_counter", minOrderAmount: 40_000 }, { mayConfigurePayments: true });
    expect((await cash()).is_enabled).toBe(false);
    expect(await methodAudits()).toHaveLength(auditsBefore);
    await db.updateTable("merchant_payment_methods").set({ is_enabled: true }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").execute();
    const methods = await data(call("GET", "payment-methods"));
    expect(methods.map((m: Loose) => m.name)).toContain("Tunai");
  });
});
