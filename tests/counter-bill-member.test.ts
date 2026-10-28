import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { registerCounterDevice } = await import("@/server/counter/auth");
const { handleCounterRequest } = await import("@/server/counter/http");
const { ON_BILL_REFUSAL, ONE_BILL_VOUCHER_REFUSAL } = await import("@/server/counter/member");
const { hashPassword } = await import("@/server/auth/password");
const { crmDb } = await import("@/server/crm/db");
const { maskPhone } = await import("@/server/crm/contact");
const { identifyCustomer } = await import("@/server/crm/customers");
const { ensureProgram, saveProgram, PROGRAM_DEFAULTS } = await import("@/server/crm/program");
const { FakeMessageSender } = await import("@/server/crm/sender");
const { issueVoucher, saveVoucherProgram } = await import("@/server/crm/vouchers");
const { runCrmTick } = await import("@/server/crm-bridge");
type VoucherProgramInput = import("@/server/crm/vouchers").VoucherProgramInput;

/*
 * Pelanggan on a table bill (#611, ADR-081), the PM CRM's rules on the issue and the guard rows it asked
 * for: a bill of three rounds, one with its own number; one stamp; one voucher; the bill's number rules.
 * The CRM side (rounds applied in any order, refunds) is in tests/crm-bill-earning.test.ts.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const START = new Date("2026-10-28T08:00:00+07:00");
const PASSWORD = "kasir-uji-2026";

let phoneSeq = 1000;
const nextPhone = () => `+62813611${String(phoneSeq++).padStart(4, "0")}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

describe.skipIf(!testDatabaseUrl)("Counter: Pelanggan on a table bill (#611)", () => {
  let db: Kysely<DB>;
  let crm: ReturnType<typeof crmDb>;
  let kopi = "";
  let deviceToken = "";
  let session = "";
  let clock = START;
  const tables: string[] = [];
  const whatsapp = new FakeMessageSender({ channels: ["whatsapp"] });

  const base: VoucherProgramInput = {
    name: "Potongan 10%",
    discountType: "percent",
    value: 10,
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

  const request = async (method: string, route: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    if (session) headers.authorization = `Bearer ${session}`;
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const req = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await handleCounterRequest(db, req, route.split("?")[0].split("/"), { now: clock, orderBaseUrl: null, otpSender: whatsapp, otpGuard: null });
    return { status: response.status, json: (await response.json()) as { data?: Loose; error?: Loose } };
  };
  const call = async (method: string, route: string, body?: unknown) => {
    const { status, json } = await request(method, route, body);
    if (status !== 200) throw new Error(`HTTP ${status}: ${JSON.stringify(json.error)}`);
    return json.data;
  };
  const refusal = async (method: string, route: string, body?: unknown) => {
    const { status, json } = await request(method, route, body);
    return status === 200 ? "ok" : `${status}:${json.error.code}${json.error.details?.reason ? `:${json.error.details.reason}` : ""}`;
  };

  /** A bill on a free table with rounds of Kopi; `own` gives that round its own number. */
  const bill = async (rounds: { qty: number; own?: string }[]) => {
    const id = randomUUID();
    await call("POST", "table-sessions", { id, tableId: tables.shift()! });
    const orders: string[] = [];
    for (const r of rounds) {
      const orderId = randomUUID();
      await call("POST", "orders", { id: orderId, channel: "dine_in", tableSessionId: id, printKitchen: false, customerPhone: r.own, items: [{ id: randomUUID(), dishId: kopi, qty: r.qty }] });
      orders.push(orderId);
    }
    return { id, orders };
  };
  const totals = async (ids: string[]) =>
    (await db.selectFrom("orders").select(["id", "grand_total", "subtotal"]).where("id", "in", ids).execute()).reduce((sum, o) => sum + Number(o.grand_total), 0);
  /** Served and paid in one cash payment, then CRM applies it. */
  const serveAndPay = async (sessionId: string, orders: string[]) => {
    await db.updateTable("order_items").set({ kitchen_status: "served" }).where("order_id", "in", orders).execute();
    const { outstanding } = await call("GET", `table-sessions/${sessionId}`);
    await call("POST", "payments", { id: randomUUID(), tableSessionId: sessionId, method: "cash_at_counter", amount: outstanding, tendered: outstanding });
    await runCrmTick(db, clock);
  };
  const balanceOf = async (phone: string) => {
    const id = (await identifyCustomer(crm, MERCHANT, { phone }, clock))!.customerId;
    return Number((await db.selectFrom("crm_customers").select("points_balance").where("id", "=", id).executeTakeFirstOrThrow()).points_balance);
  };
  const member = async (phone: string) => (await identifyCustomer(crm, MERCHANT, { phone, name: "Rani Putri" }, new Date(clock.getTime() - 3_600_000)))!.customerId;
  const voucherFor = async (customerId: string, input: Partial<VoucherProgramInput> = {}) => {
    const programId = await saveVoucherProgram(crm, MERCHANT, null, { ...base, ...input });
    return (await db.transaction().execute((trx) => issueVoucher(crmDb(trx) as never, { merchantId: MERCHANT, programId, customerId, reason: "manual", now: clock }))).code;
  };
  const proveBill = async (sessionId: string, phone: string) => {
    await call("POST", `table-sessions/${sessionId}/member/code`, { phone });
    return call("POST", `table-sessions/${sessionId}/member/verify`, { phone, code: whatsapp.sent.at(-1)!.otp!.code });
  };

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 8 }) }) });
    crm = crmDb(db);

    kopi = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Bill", base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Bill", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: kopi, sort_order: 0 }).execute();
    for (let i = 0; i < 12; i++) {
      tables.push((await db.insertInto("dining_tables").values({ store_id: STORE, code: `B${i}`, area: "Uji", qr_token: `bill-uji-${i}` }).returning("id").executeTakeFirstOrThrow()).id);
    }
    await ensureProgram(crm, MERCHANT);
    await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: true });

    const owner = await db.insertInto("users").values({ email: "budi@bill.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: owner.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).execute();
    const registered = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, START);
    deviceToken = (await call("POST", "devices/pair", { pairingCode: registered.pairingCode })).deviceToken;
    session = (await call("POST", "auth/login", { email: "budi@bill.test", password: PASSWORD })).sessionToken;
    await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
  });

  // Each row 20 minutes after the last, so device limits and proofs start over.
  beforeEach(async () => {
    clock = new Date(clock.getTime() + 20 * 60_000);
    session = (await call("POST", "auth/login", { email: "budi@bill.test", password: PASSWORD })).sessionToken;
    whatsapp.sent.length = 0;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("B1 a bill of three rounds, one with its own number: Cari on the bill earns on the other two, the third keeps its number", async () => {
    const [cashier, own] = [nextPhone(), nextPhone()];
    const { id, orders } = await bill([{ qty: 2 }, { qty: 1, own }, { qty: 3 }]);
    await call("POST", `table-sessions/${id}/customer-phone`, { phone: cashier });
    const onNumber = await totals([orders[0], orders[2]]);
    const view = await call("GET", `table-sessions/${id}/member`);
    expect(view).toEqual({ verified: false, phone: maskPhone(cashier), applied: null, bill: { amount: onNumber, ownNumber: 1 } });
    // Nothing is written to the orders before the bill is paid.
    expect((await db.selectFrom("orders").select("customer_phone").where("id", "=", orders[0]).executeTakeFirstOrThrow()).customer_phone).toBeNull();

    await serveAndPay(id, orders);
    const after = await db.selectFrom("orders").select(["id", "customer_phone", "customer_phone_origin"]).where("id", "in", orders).execute();
    const byId = new Map(after.map((o) => [o.id, o]));
    expect(byId.get(orders[0])).toMatchObject({ customer_phone: cashier, customer_phone_origin: "cashier" });
    expect(byId.get(orders[1])).toMatchObject({ customer_phone: own });
    expect(byId.get(orders[2])).toMatchObject({ customer_phone: cashier, customer_phone_origin: "cashier" });
    // Points on the payment's sum, not rounded down per round (spend per point Rp10.000).
    expect(await balanceOf(cashier)).toBe(Math.floor(onNumber / 10_000));
    expect(await balanceOf(own)).toBe(Math.floor((await totals([orders[1]])) / 10_000));
    // One number event for the bill's Cari: the shift counts one payment (PM rule 7). The third round's own
    // number has its own event from when its order was made.
    expect(await db.selectFrom("counter_customer_number_events").select("order_id").where("order_id", "in", orders).where("source", "=", "lookup").execute()).toEqual([{ order_id: expect.toBeOneOf([orders[0], orders[2]]) }]);
  });

  it("B3 one voucher per bill: worked out on the whole bill, refused a second time and on a round alone", async () => {
    const phone = nextPhone();
    const customerId = await member(phone);
    const { id, orders } = await bill([{ qty: 2 }, { qty: 3 }]);
    // A round alone is under the minimum; the bill is over it.
    const code = await voucherFor(customerId, { name: "Bill 10%", minSpend: 90_000 });
    const second = await voucherFor(customerId, { name: "Bill kedua", discountType: "amount", value: 5_000 });
    const proved = await proveBill(id, phone);
    expect(proved).toMatchObject({ verified: true, member: { name: "Ran***" }, bill: { ownNumber: 0 } });
    expect(proved.member.vouchers.find((v: Loose) => v.name === "Bill 10%")).toMatchObject({ usable: true });
    // Over the bill's Rp100.000: the till names the bill's amount, not one order's (QA #656).
    const tooBig = await voucherFor(customerId, { name: "Bill besar", minSpend: 200_000 });
    const big = (await call("GET", `table-sessions/${id}/member`)).member.vouchers.find((v: Loose) => v.code === tooBig);
    expect(big).toMatchObject({ usable: false });
    expect(big.why).toMatch(/^Minimal belanja Rp\s?200\.000 untuk voucher ini\. Bill ini Rp\s?100\.000\.$/);

    const answer = await call("POST", `table-sessions/${id}/member-voucher`, { code });
    // 10% of the bill's Rp100.000, on the round with the most left (the second).
    const discounts = await db.selectFrom("order_discounts").select(["order_id", "amount"]).where("order_id", "in", orders).where("crm_voucher_redemption_id", "is not", null).execute();
    expect(discounts).toEqual([{ order_id: orders[1], amount: "10000" }]);
    expect(answer.outstanding).toBe(answer.grandTotal);
    expect(await refusal("POST", `table-sessions/${id}/member-voucher`, { code: second })).toBe("409:invalid_state:one_voucher");
    expect((await request("POST", `table-sessions/${id}/member-voucher`, { code: second })).json.error.message).toBe(ONE_BILL_VOUCHER_REFUSAL);
    // Proved on the bill, a round of it never takes its own voucher (one per payment).
    const round = await refusal("POST", `orders/${orders[0]}/member-voucher`, { code: second });
    expect(round).toBe("409:invalid_state:on_bill");
    const { json } = await request("POST", `orders/${orders[0]}/member/code`, { phone });
    expect(json.error.message).toBe(ON_BILL_REFUSAL);

    const view = await call("GET", `table-sessions/${id}/member`);
    expect(view.applied).toMatchObject({ orderId: orders[1], amount: 10_000, removable: true });
    await serveAndPay(id, orders);
    const used = await db.selectFrom("crm_voucher_redemptions").select("status").where("source_order_id", "=", orders[1]).execute();
    expect(used.map((r) => r.status)).toEqual(["committed"]);
    expect(await db.selectFrom("counter_member_voucher_events").select("id").where("order_id", "in", orders).execute()).toHaveLength(1);
  });

  it("B5 the bill's number: an unproven one is replaced only after the confirm, a proven one only by a proof", async () => {
    const [first, second, third] = [nextPhone(), nextPhone(), nextPhone()];
    await member(third);
    const { id } = await bill([{ qty: 1 }]);
    await call("POST", `table-sessions/${id}/customer-phone`, { phone: first });
    expect(await refusal("POST", `table-sessions/${id}/customer-phone`, { phone: second })).toBe("409:invalid_state:replace_confirm");
    await call("POST", `table-sessions/${id}/customer-phone`, { phone: second, replace: true });
    await proveBill(id, third);
    expect(await refusal("POST", `table-sessions/${id}/customer-phone`, { phone: first, replace: true })).toBe("409:invalid_state:proven_number");
    const row = await db.selectFrom("table_sessions").select(["customer_phone", "customer_phone_origin"]).where("id", "=", id).executeTakeFirstOrThrow();
    expect(row).toEqual({ customer_phone: third, customer_phone_origin: "counter_proven" });
  });

  it("B7 a proven bill stays proven on its orders after payment, and a cancelled round takes no number (Hermes on #652)", async () => {
    const phone = nextPhone();
    await member(phone);
    const { id, orders } = await bill([{ qty: 1 }, { qty: 1 }, { qty: 1 }]);
    await call("POST", `orders/${orders[2]}/cancel`, { reason: "Tamu batal", wasted: false });
    await proveBill(id, phone);
    await serveAndPay(id, orders.slice(0, 2));
    const rows = await db.selectFrom("orders").select(["id", "customer_phone", "customer_phone_origin"]).where("id", "in", orders).execute();
    const of = (orderId: string) => rows.find((r) => r.id === orderId);
    // Proven by the guest's own code: the receipt and CRM read it as proven, not as one the cashier typed.
    expect(of(orders[0])).toMatchObject({ customer_phone: phone, customer_phone_origin: "counter_proven" });
    expect(of(orders[1])).toMatchObject({ customer_phone: phone, customer_phone_origin: "counter_proven" });
    expect(of(orders[2])).toMatchObject({ customer_phone: null, customer_phone_origin: null });
    expect(await balanceOf(phone)).toBeGreaterThan(0);
  });

  it("B6 refusals: every round numbered, an empty bill, a closed bill, another store's bill; no full number in any answer", async () => {
    const own = nextPhone();
    const numbered = await bill([{ qty: 1, own }]);
    expect(await refusal("POST", `table-sessions/${numbered.id}/customer-phone`, { phone: nextPhone() })).toBe("409:invalid_state:all_numbered");
    const empty = await bill([]);
    expect(await refusal("POST", `table-sessions/${empty.id}/customer-phone`, { phone: nextPhone() })).toBe("409:invalid_state:empty_bill");
    const paid = await bill([{ qty: 1 }]);
    await serveAndPay(paid.id, paid.orders);
    expect(await refusal("POST", `table-sessions/${paid.id}/customer-phone`, { phone: nextPhone() })).toMatch(/^409:invalid_state/);
    expect(await refusal("GET", `table-sessions/${randomUUID()}/member`)).toBe("404:not_found");
    const view = await call("GET", `table-sessions/${numbered.id}/member`);
    expect(JSON.stringify(view)).not.toContain(own.slice(3));
  });

  // Last: switching the programme to stamps is locked once anyone holds points, so it is set directly.
  it("B2 a bill of three rounds, each under the stamp minimum and together over it, gives one stamp", async () => {
    await db.updateTable("crm_programs").set({ mode: "stamps", stamp_min_spend: 50_000 }).where("merchant_id", "=", MERCHANT).execute();
    const phone = nextPhone();
    const { id, orders } = await bill([{ qty: 1 }, { qty: 1 }, { qty: 1 }]);
    const each = await totals([orders[0]]);
    expect(each).toBeLessThan(50_000);
    expect(await totals(orders)).toBeGreaterThanOrEqual(50_000);
    await call("POST", `table-sessions/${id}/customer-phone`, { phone });
    // The panel learns the minimum, so it never promises a stamp under it (QA #655).
    expect((await call("GET", `table-sessions/${id}/member`)).bill).toMatchObject({ stampMinSpend: 50_000 });
    await serveAndPay(id, orders);
    expect(await balanceOf(phone)).toBe(1);
  });
});
