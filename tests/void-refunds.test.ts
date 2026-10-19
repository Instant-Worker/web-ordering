import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { hashPassword } from "@/server/auth/password";
import { registerCounterDevice } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import { REFUND_OFFLINE_MESSAGE, REFUND_PIN_MESSAGE, attributeRefunds, splitByWeight } from "@/server/counter/refunds";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { listPendingRefunds } from "@/server/payments/refunds";
import { profitAndLoss } from "@/server/pnl/report";
import { listPosFollowups, markPosFollowupDone } from "@/server/pos/followups";
import { shiftSummary } from "@/server/counter/shifts";
import { addDays } from "@/server/reports/filters";
import { salesReport } from "@/server/reports/sales";
import { setOwnPin } from "@/server/staff/pin";

/*
 * Void and cancel after payment (#158 unit 3): the difference goes back to the guest, newest payment
 * first. Cash leaves the open shift's drawer at once; EDC and QRIS wait in Studio "Refund menunggu".
 * A manager's PIN is always needed, and never offline. Refunds never go over what was paid, a replay
 * never refunds twice, and the shift and the day close agree on the cash a drawer should hold.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const NOON = new Date("2026-10-17T12:00:00+07:00");
const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);
const PASSWORD = "kasir-nostro-2026";
const PIN = "246813";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
interface Reply {
  status: number;
  body: { data?: Loose; error?: { code: string; message: string; details: Loose } };
}

describe("attributeRefunds (review of #235)", () => {
  it("names only what the change released on the lines, cut once over the refunds, newest first", () => {
    // A bill gives back Rp30.000 while the voided line released Rp22.000: Rp8.000 names no line.
    expect(attributeRefunds([30_000], [20_000], 22_000)).toEqual([[22_000]]);
    // Two payments refund one release: the lines are not named twice.
    expect(attributeRefunds([15_000, 10_000], [10_000, 10_000], 25_000)).toEqual([
      [12_500, 2_500],
      [0, 10_000],
    ]);
    expect(attributeRefunds([5_000], [], 5_000)).toEqual([[]]);
    expect(attributeRefunds([5_000], [10_000], 0)).toEqual([[0]]);
  });
});

describe("splitByWeight", () => {
  it("cuts a refund over its lines by value, adding up exactly", () => {
    expect(splitByWeight(10_000, [1, 1, 1])).toEqual([3_333, 3_333, 3_334]);
    expect(splitByWeight(7, [20_000, 0])).toEqual([7, 0]);
    expect(splitByWeight(5, [])).toEqual([]);
  });
});

describe.skipIf(!testDatabaseUrl)("void and cancel after payment against PostgreSQL", () => {
  let db: Kysely<DB>;
  const member: Record<string, string> = {};
  const dish: Record<string, string> = {};
  let shot = "";
  let rice = "";
  let deviceToken = "";
  let rina = "";
  let budi = "";

  const call = async (method: string, route: string, opts: { body?: unknown; session?: string; now?: Date; key?: string } = {}): Promise<Reply> => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken, authorization: `Bearer ${opts.session ?? budi}` };
    if (method !== "GET") headers["idempotency-key"] = opts.key ?? randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: opts.now ?? NOON });
    return { status: response.status, body: await response.json() };
  };
  const data = (reply: Reply) => {
    if (reply.status !== 200) throw new Error(`HTTP ${reply.status}: ${JSON.stringify(reply.body.error)}`);
    return reply.body.data;
  };

  /** Three Nasi Goreng, each with two extra shots of sambal, and a croissant; `sent` marks the kitchen ticket. */
  const newOrder = async (sent: boolean, extra: Record<string, unknown> = {}) => {
    const id = randomUUID();
    const nasi = randomUUID();
    const order = data(
      await call("POST", "orders", {
        body: {
          id,
          channel: "takeaway",
          printKitchen: false,
          items: [
            { id: nasi, dishId: dish.nasi, qty: 3, options: [{ id: randomUUID(), optionId: shot, qty: 2 }] },
            { id: randomUUID(), dishId: dish.croissant, qty: 2 },
          ],
          ...extra,
        },
      }),
    ).order;
    if (sent) await db.updateTable("order_items").set({ kitchen_printed_at: NOON, kitchen_sent_at: NOON }).where("order_id", "=", id).execute();
    return { id, nasi, croissant: order.items[1].id as string, order };
  };
  // An EDC payment needs an approval code of 4 to 8 letters or digits, and one code twice in a day on the
  // same machine is questioned (ADR-055), so each card payment here gets its own.
  let approval = 7780;
  const pay = async (orderId: string, amount: number, method = "cash_at_counter", now?: Date) =>
    data(
      await call("POST", "payments", {
        body: { id: randomUUID(), orderId, method, amount, ...(method === "edc_debit" ? { referenceNo: `APV${++approval}` } : {}) },
        now,
      }),
    );
  /** A QRIS payment as the gateway would have recorded it (the guest paid online). */
  const payQris = async (orderId: string, amount: number, at: Date) => {
    const method = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow();
    await db
      .insertInto("payments")
      .values({ order_id: orderId, merchant_payment_method_id: method.id, amount, status: "paid", idempotency_key: `test:${randomUUID()}`, provider_ref: `SRV-${orderId.slice(0, 8)}`, paid_at: at, created_at: at })
      .execute();
  };
  const approve = (body: Record<string, unknown>, now?: Date) =>
    call("POST", "approvals", { session: rina, body: { managerId: member.budi, pin: PIN, reason: "Tamu batal", ...body }, now });
  const shift = async () => data(await call("GET", "shifts/current"));
  const refundsOf = (orderId: string) =>
    db.selectFrom("refunds").select(["amount", "status", "shift_id", "payment_id", "approval_id"]).where("order_id", "=", orderId).orderBy("amount").execute();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    for (const [key, name, price, kind] of [["nasi", "Nasi Goreng", 30_000, "item"], ["croissant", "Croissant", 20_000, "item"], ["sambal", "Extra sambal", 0, "modifier"]] as const) {
      dish[key] = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, base_price: price, kind }).returning("id").executeTakeFirstOrThrow()).id;
    }
    const group = await db
      .insertInto("customization_groups")
      .values({ merchant_id: MERCHANT, parent_dish_id: dish.nasi, name: "Tambahan", min_select: 0, max_select: 2, sort_order: 0 })
      .returning("id")
      .executeTakeFirstOrThrow();
    shot = (
      await db.insertInto("customization_options").values({ merchant_id: MERCHANT, group_id: group.id, child_dish_id: dish.sambal, price_delta: 2_000, max_qty: 2 }).returning("id").executeTakeFirstOrThrow()
    ).id;
    // 100 g of rice a plate at Rp1.000 per 3 kg: Rp33,33 a plate, so three plates do not divide evenly.
    rice = (await db.insertInto("ingredients").values({ merchant_id: MERCHANT, name: "Beras", unit: "g", pack_cost: 1_000, pack_qty_milli: 3_000_000 }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("recipe_lines").values({ merchant_id: MERCHANT, dish_id: dish.nasi, ingredient_id: rice, qty_milli: 100_000 }).execute();
    await db.updateTable("dishes").set({ track_stock: true }).where("id", "=", dish.croissant).execute();

    const role = async (name: string, codes: string[]) => {
      const id = (await db.insertInto("roles").values({ merchant_id: MERCHANT, name }).returning("id").executeTakeFirstOrThrow()).id;
      await db.insertInto("role_permissions").values(codes.map((code) => ({ role_id: id, permission_code: code }))).execute();
      return id;
    };
    const kasir = await role("Kasir", ["counter.access", "order.create", "shift.manage", "stock.manage", "payment.take"]);
    const manajer = await role("Manajer toko", ["counter.access", "order.create", "shift.manage", "stock.manage", "payment.take", "order.void", "order.cancel", "order.discount", "table.manage"]);
    const hash = await hashPassword(PASSWORD);
    for (const [key, roleId] of [["rina", kasir], ["budi", manajer]] as const) {
      const user = await db.insertInto("users").values({ email: `${key}@nostro.test`, full_name: key, password_hash: hash }).returning("id").executeTakeFirstOrThrow();
      member[key] = (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: roleId, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    }
    await setOwnPin(db, { merchantId: MERCHANT, membershipId: member.budi }, PIN, PIN);

    const device = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, later(-300));
    const pair = await handleCounterRequest(
      db,
      new Request("http://counter.test/api/counter/v1/devices/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pairingCode: device.pairingCode }) }),
      ["devices", "pair"],
      { now: later(-240) },
    );
    deviceToken = (await pair.json()).data.deviceToken;
    const login = async (email: string) => {
      const response = await handleCounterRequest(
        db,
        new Request("http://counter.test/api/counter/v1/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json", "x-device-token": deviceToken },
          body: JSON.stringify({ email, password: PASSWORD }),
        }),
        ["auth", "login"],
        { now: later(-200) },
      );
      return (await response.json()).data.sessionToken as string;
    };
    rina = await login("rina@nostro.test");
    budi = await login("budi@nostro.test");
    await db
      .insertInto("merchant_payment_methods")
      .values([
        { merchant_id: MERCHANT, payment_method_code: "cash_at_counter" },
        { merchant_id: MERCHANT, payment_method_code: "edc_debit" },
      ])
      .onConflict((oc) => oc.doNothing())
      .execute();
    data(await call("POST", "shifts", { body: { id: randomUUID(), openingCash: 100_000 }, now: later(-180) }));
    data(await call("POST", "stock/movements", { body: { id: randomUUID(), dishId: dish.croissant, type: "stock_in", qty: 50 }, now: later(-170) }));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("gives a voided item's money back in cash from the open drawer, only with a manager's PIN", async () => {
    const order = await newOrder(false);
    await pay(order.id, order.order.grandTotal);
    const before = await shift();

    // Budi holds order.void, and still needs the PIN to give money back.
    const refused = await call("POST", `orders/${order.id}/void`, { body: { lines: [{ itemId: order.croissant, qty: 1 }], reason: "Tamu batal" } });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({ message: REFUND_PIN_MESSAGE, details: { reason: "approval_required", refund: true } });
    expect(await refundsOf(order.id)).toEqual([]);
    expect(await db.selectFrom("order_item_voids").select("id").where("order_id", "=", order.id).execute()).toEqual([]);

    const approval = data(await approve({ action: "void", orderId: order.id, lines: [{ itemId: order.croissant, qty: 1 }] }));
    const done = data(
      await call("POST", `orders/${order.id}/void`, {
        session: rina,
        body: { lines: [{ itemId: order.croissant, qty: 1 }], reason: "Tamu batal", approvalId: approval.approvalId },
      }),
    );
    const back = order.order.grandTotal - done.order.grandTotal;
    expect(back).toBeGreaterThanOrEqual(20_000);
    expect(done.refunds).toEqual([expect.objectContaining({ amount: back, status: "succeeded", cash: true })]);
    expect(done.order).toMatchObject({ paymentStatus: "partially_refunded", refundTotal: back, status: "placed" });
    expect(done.order.refunds).toEqual([expect.objectContaining({ amount: back, method: "cash_at_counter", status: "succeeded" })]);

    const [refund] = await refundsOf(order.id);
    expect(refund).toMatchObject({ amount: String(back), status: "succeeded", shift_id: before.id, approval_id: approval.approvalId });
    const items = await db.selectFrom("refund_items").select(["qty", "amount"]).execute();
    expect(items.filter((i) => Number(i.amount) === back)).toEqual([{ qty: 1, amount: String(back) }]);
    const event = await db.selectFrom("order_item_voids").select("approval_id").where("order_id", "=", order.id).executeTakeFirstOrThrow();
    expect(event.approval_id).toBe(approval.approvalId);

    const after = await shift();
    expect(after.cashRefunds - before.cashRefunds).toBe(back);
    expect(after.expectedCash).toBe(before.expectedCash - back);
  });

  it("shows the shift's cash gross and net apart, so they add up: QA's 3 orders at Rp90.000 beside Tunai (4) Rp122.000 (QA round 1)", async () => {
    const before = await shift();
    const cash = (s: Loose) => s.payments.find((p: { method: string }) => p.method === "cash_at_counter") ?? { count: 0, amount: 0, refunded: 0 };
    // Two orders paid in cash. One then loses an item and is cancelled, each with money back.
    const kept = await newOrder(false);
    await pay(kept.id, kept.order.grandTotal);
    const gone = await newOrder(false);
    await pay(gone.id, gone.order.grandTotal);
    const voidApproval = data(await approve({ action: "void", orderId: gone.id, lines: [{ itemId: gone.croissant, qty: 1 }] }));
    const voided = data(await call("POST", `orders/${gone.id}/void`, { session: rina, body: { lines: [{ itemId: gone.croissant, qty: 1 }], reason: "Tamu batal", approvalId: voidApproval.approvalId } }));
    const firstBack = gone.order.grandTotal - voided.order.grandTotal;
    const cancelApproval = data(await approve({ action: "cancel", orderId: gone.id }));
    const cancelled = data(await call("POST", `orders/${gone.id}/cancel`, { session: rina, body: { reason: "Tamu pergi", approvalId: cancelApproval.approvalId } }));
    const after = await shift();

    // The cancel names only what it gave back itself, not the void's earlier refund (#426, QA round 2:
    // the notice said Rp60.000 where Rp40.000 left the drawer). The order still lists both.
    const given = (cancelled.refundsGiven as { amount: number; status: string }[]).reduce((sum, r) => sum + r.amount, 0);
    expect(given).toBe(voided.order.grandTotal);
    expect(cancelled.refunds.reduce((sum: number, r: { amount: number }) => sum + r.amount, 0)).toBe(firstBack + voided.order.grandTotal);

    // The cash payments taken stay gross: both orders' payments, the cancelled one's too ("Tunai (4)").
    expect(cash(after).count - cash(before).count).toBe(2);
    expect(cash(after).amount - cash(before).amount).toBe(kept.order.grandTotal + gone.order.grandTotal);
    expect(after.cashSales - before.cashSales).toBe(kept.order.grandTotal + gone.order.grandTotal);
    // What went back on them, in two refunds, is the whole of the cancelled order.
    expect(cash(after).refunded - cash(before).refunded).toBe(gone.order.grandTotal);
    expect(after.cashRefunds - before.cashRefunds).toBe(gone.order.grandTotal);
    expect(firstBack).toBeGreaterThan(0);
    // Sales are net: the cancelled order is out. Net cash equals them, and the drawer adds up.
    expect(after.orderCount - before.orderCount).toBe(1);
    expect(after.cancelledOrderCount - before.cancelledOrderCount).toBe(1);
    expect(after.salesTotal - before.salesTotal).toBe(kept.order.grandTotal);
    expect(cash(after).amount - cash(after).refunded - (cash(before).amount - cash(before).refunded)).toBe(after.salesTotal - before.salesTotal);
    expect(after.expectedCash - before.expectedCash).toBe(kept.order.grandTotal);
  });

  it("keeps a paid order cancelled at the Counter, discount and all, in the P&L as its sale and its refund (review of #312)", async () => {
    const date = String((await shift()).businessDate).slice(0, 10);
    const pnl = async () =>
      (await profitAndLoss(db, { merchantId: MERCHANT, storeIds: null }, { storeId: STORE, from: date, to: date, channel: null })).stores.find((s) => s.storeId === STORE)!;
    const p0 = await pnl();
    const order = await newOrder(false);
    expect(order.order.businessDate).toBe(date);
    // Budi holds order.discount: Rp10.000 off, under the store's 20% limit, so no PIN.
    const discounted = data(await call("POST", `orders/${order.id}/discounts`, { body: { id: randomUUID(), amount: 10_000, reason: "Pelanggan tetap" } }));
    await pay(order.id, discounted.grandTotal);
    const p1 = await pnl();
    const approval = data(await approve({ action: "cancel", orderId: order.id }));
    const cancelled = data(await call("POST", `orders/${order.id}/cancel`, { session: rina, body: { reason: "Salah pesan", approvalId: approval.approvalId } }));
    // The cancel keeps the totals it was sold for: they are the record of the sale; it owes nothing.
    expect(cancelled).toMatchObject({ status: "cancelled", grandTotal: discounted.grandTotal, discountTotal: 10_000, outstanding: 0, refundTotal: discounted.grandTotal });
    const p2 = await pnl();
    // The sale and its discount stay as they were; the cancel adds the order's sales as its refund.
    expect(p2.gross).toBe(p1.gross);
    expect(p2.discounts).toBe(p1.discounts);
    expect(p1.discounts - p0.discounts).toBe(10_000);
    expect(p2.refunds - p1.refunds).toBe(p1.net - p0.net);
    expect(p2.net).toBe(p0.net);
  });

  it("keeps the totals when the last item of a paid order is voided, so it prices in the P&L as a cancel does (review of #312)", async () => {
    const date = String((await shift()).businessDate).slice(0, 10);
    const pnl = async () =>
      (await profitAndLoss(db, { merchantId: MERCHANT, storeIds: null }, { storeId: STORE, from: date, to: date, channel: null })).stores.find((s) => s.storeId === STORE)!;
    const order = await newOrder(false);
    await pay(order.id, order.order.grandTotal);
    const p1 = await pnl();
    const lines = [
      { itemId: order.nasi, qty: 3 },
      { itemId: order.croissant, qty: 2 },
    ];
    const approval = data(await approve({ action: "void", orderId: order.id, lines }));
    const done = data(await call("POST", `orders/${order.id}/void`, { session: rina, body: { lines, reason: "Tamu batal", approvalId: approval.approvalId } }));
    expect(done.order).toMatchObject({ status: "cancelled", grandTotal: order.order.grandTotal, subtotal: order.order.subtotal, outstanding: 0, refundTotal: order.order.grandTotal });
    const p2 = await pnl();
    expect(p2.gross).toBe(p1.gross);
    expect(p2.refunds - p1.refunds).toBe(order.order.subtotal);
  });

  it("brings the P&L back to where it was when every item of a half-paid order is voided (review 5565726091)", async () => {
    const date = String((await shift()).businessDate).slice(0, 10);
    const pnl = async () =>
      (await profitAndLoss(db, { merchantId: MERCHANT, storeIds: null }, { storeId: STORE, from: date, to: date, channel: null })).stores.find((s) => s.storeId === STORE)!;
    const p0 = await pnl();
    const order = await newOrder(false);
    const half = Math.round(order.order.grandTotal / 2);
    await pay(order.id, half);
    const lines = [
      { itemId: order.nasi, qty: 3 },
      { itemId: order.croissant, qty: 2 },
    ];
    const approval = data(await approve({ action: "void", orderId: order.id, lines }));
    const done = data(await call("POST", `orders/${order.id}/void`, { session: rina, body: { lines, reason: "Tamu batal", approvalId: approval.approvalId } }));
    // The guest gets back the half they paid; the order keeps its totals and owes nothing.
    expect(done.order).toMatchObject({ status: "cancelled", grandTotal: order.order.grandTotal, outstanding: 0, refundTotal: half });
    const p2 = await pnl();
    // The sale is in gross and wholly back out as its refund: no profit from money never taken.
    expect(p2.gross - p0.gross).toBe(order.order.subtotal);
    expect(p2.refunds - p0.refunds).toBe(order.order.subtotal);
    expect(p2.net).toBe(p0.net);
  });

  it("puts a cash refund on the shift that gave it back, not on the one that took the payment (review 5566116602)", async () => {
    const cash = (s: Loose) => s.payments.find((p: { method: string }) => p.method === "cash_at_counter") ?? { count: 0, amount: 0, refunded: 0 };
    const b0 = await shift();
    // Shift A took the payment and closed; shift B is open on the device when the money goes back.
    const order = await newOrder(false);
    await pay(order.id, order.order.grandTotal);
    const a = (
      await db
        .insertInto("cashier_shifts")
        .values({ store_id: STORE, opened_by: member.budi, closed_by: member.budi, status: "closed", opening_cash: 0, expected_cash: order.order.grandTotal, business_date: b0.businessDate, opened_at: later(-120), closed_at: later(-60) })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await db.updateTable("payments").set({ shift_id: a }).where("order_id", "=", order.id).execute();
    await db.updateTable("orders").set({ shift_id: a }).where("id", "=", order.id).execute();
    const a0 = await shiftSummary(db, STORE, a);

    const lines = [{ itemId: order.croissant, qty: 1 }];
    const approval = data(await approve({ action: "void", orderId: order.id, lines }));
    const done = data(await call("POST", `orders/${order.id}/void`, { session: rina, body: { lines, reason: "Tamu batal", approvalId: approval.approvalId } }));
    const back = done.refunds[0].amount as number;
    expect(back).toBeGreaterThan(0);
    expect((await refundsOf(order.id))[0]).toMatchObject({ status: "succeeded", shift_id: b0.id });

    // A's sheet is as it closed: its cash row is the payment, nothing given back, and it adds up to its expected cash.
    const a1 = await shiftSummary(db, STORE, a);
    expect(cash(a1)).toMatchObject({ count: 1, amount: order.order.grandTotal, refunded: 0 });
    expect(a1.cashRefunds).toBe(0);
    expect(cash(a1).amount - cash(a1).refunded).toBe(a1.expectedCash - a1.openingCash);
    expect(cash(a1)).toEqual(cash(a0));
    // B carries the refund, once: in the drawer, not on a method row for a payment it never took.
    const b1 = await shift();
    expect(b1.cashRefunds - b0.cashRefunds).toBe(back);
    expect(b1.expectedCash - b0.expectedCash).toBe(-back);
    expect(cash(b1)).toEqual(cash(b0));
  });

  it("shows a pending card refund on the shift apart from money given back, and keeps it in bersih (review of #312)", async () => {
    const before = await shift();
    const card = (s: Loose) => s.payments.find((p: { method: string }) => p.method === "edc_debit") ?? { amount: 0, refunded: 0, refundPending: 0 };
    const order = await newOrder(true);
    await pay(order.id, order.order.grandTotal, "edc_debit");
    const approval = data(await approve({ action: "cancel", orderId: order.id }));
    data(await call("POST", `orders/${order.id}/cancel`, { session: rina, body: { reason: "Salah pesan", wasted: false, approvalId: approval.approvalId } }));
    const after = await shift();
    expect(card(after).amount - card(before).amount).toBe(order.order.grandTotal);
    // Not given back yet: Studio still has to return it on the terminal (ADR-057).
    expect(card(after).refunded - card(before).refunded).toBe(0);
    expect(card(after).refundPending - card(before).refundPending).toBe(order.order.grandTotal);
    expect(after.cashRefunds).toBe(before.cashRefunds);
    expect(after.expectedCash).toBe(before.expectedCash);

    // Marked returned in Studio: now it is money given back.
    await db.updateTable("refunds").set({ status: "succeeded", completed_at: NOON }).where("order_id", "=", order.id).execute();
    const done = await shift();
    expect(card(done).refunded - card(before).refunded).toBe(order.order.grandTotal);
    expect(card(done).refundPending - card(before).refundPending).toBe(0);
  });

  it("cancels an EDC-paid order with a pending refund for Studio, and keeps the drawer as it was", async () => {
    const order = await newOrder(true);
    await pay(order.id, order.order.grandTotal, "edc_debit");
    const before = await shift();
    const approval = data(await approve({ action: "cancel", orderId: order.id }));
    const cancelled = data(await call("POST", `orders/${order.id}/cancel`, { session: rina, body: { reason: "Salah pesan", wasted: false, approvalId: approval.approvalId } }));
    expect(cancelled).toMatchObject({ status: "cancelled", paymentStatus: "refunded", refundTotal: order.order.grandTotal });
    // It keeps the totals it was sold for and owes nothing; the lines stay, voided (review of #312).
    expect(cancelled).toMatchObject({ grandTotal: order.order.grandTotal, subtotal: order.order.subtotal, outstanding: 0 });
    expect(cancelled.items.every((item: { voided: boolean }) => item.voided)).toBe(true);
    expect(await refundsOf(order.id)).toEqual([expect.objectContaining({ amount: String(order.order.grandTotal), status: "pending", shift_id: null })]);
    expect((await shift()).expectedCash).toBe(before.expectedCash);

    const studio = await listPendingRefunds(db, { merchantId: MERCHANT, membershipId: member.budi, permissions: new Set(["payment.config"]) });
    expect(studio.find((r) => r.orderId === order.id)).toMatchObject({
      amount: order.order.grandTotal,
      reason: "Salah pesan",
      method: "Kartu debit (EDC)",
      viaGateway: false,
      referenceNo: expect.stringMatching(/^APV\d{4}$/),
    });
  });

  it("splits the refund over the payments newest first: QRIS waits in Studio, cash leaves the drawer", async () => {
    const order = await newOrder(false);
    await pay(order.id, 50_000);
    await payQris(order.id, order.order.grandTotal - 50_000, later(5));
    const approval = data(await approve({ action: "cancel", orderId: order.id }, later(10)));
    data(await call("POST", `orders/${order.id}/cancel`, { session: rina, body: { reason: "Tamu pergi", approvalId: approval.approvalId }, now: later(10) }));
    const rows = await refundsOf(order.id);
    expect(rows.map((r) => [Number(r.amount), r.status])).toEqual(
      [
        [50_000, "succeeded"],
        [order.order.grandTotal - 50_000, "pending"],
      ].sort((a, b) => Number(a[0]) - Number(b[0])),
    );
    // One approval covers both refunds.
    expect(new Set(rows.map((r) => r.approval_id))).toEqual(new Set([approval.approvalId]));
  });

  it("never refunds twice: a replay returns the stored answer, a second cancel or void changes nothing, and the database caps a refund at the payment", async () => {
    const order = await newOrder(false);
    await pay(order.id, order.order.grandTotal);
    const approval = data(await approve({ action: "cancel", orderId: order.id }));
    const key = randomUUID();
    const send = async () => {
      const request = new Request(`http://counter.test/api/counter/v1/orders/${order.id}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-device-token": deviceToken, authorization: `Bearer ${rina}`, "idempotency-key": key },
        body: JSON.stringify({ reason: "Dobel", approvalId: approval.approvalId }),
      });
      const response = await handleCounterRequest(db, request, ["orders", order.id, "cancel"], { now: NOON });
      return { status: response.status, body: await response.json() } as Reply;
    };
    data(await send());
    data(await send());
    expect(await refundsOf(order.id)).toHaveLength(1);

    const again = await call("POST", `orders/${order.id}/cancel`, { body: { reason: "Dobel" } });
    expect(again.status).toBe(200);
    expect(await refundsOf(order.id)).toHaveLength(1);
    // The lines are voided already, so a late void changes nothing.
    data(await call("POST", `orders/${order.id}/void`, { body: { itemIds: [order.croissant], reason: "Dobel" } }));
    expect(await refundsOf(order.id)).toHaveLength(1);

    const [refund] = await refundsOf(order.id);
    await expect(db.insertInto("refunds").values({ order_id: order.id, payment_id: refund.payment_id, amount: 1, reason: "Lebih" }).execute()).rejects.toThrow(/melebihi/);
  });

  it("asks nothing and gives nothing back while a part-paid order still owes more than was paid", async () => {
    const order = await newOrder(false);
    await pay(order.id, 20_000);
    // Rina has no order.void; the croissant never went to the kitchen.
    const voided = data(await call("POST", `orders/${order.id}/void`, { session: rina, body: { lines: [{ itemId: order.croissant, qty: 1 }], reason: "Salah input" } }));
    expect(voided.refunds).toEqual([]);
    expect(voided.order.paymentStatus).toBe("pay_at_counter");
    expect(await refundsOf(order.id)).toEqual([]);
  });

  it("refuses to give money back offline, even to a holder of the permission", async () => {
    const order = await newOrder(false);
    await pay(order.id, order.order.grandTotal);
    const pushed = data(
      await call("POST", "sync/push", {
        body: {
          commands: [
            {
              commandId: randomUUID(),
              type: "order.void_items",
              membershipId: member.budi,
              deviceCreatedAt: later(-1).toISOString(),
              payload: { orderId: order.id, lines: [{ itemId: order.croissant, qty: 1 }], reason: "Tamu batal" },
            },
          ],
        },
      }),
    );
    expect(pushed.results[0]).toMatchObject({ status: "rejected", error: { message: REFUND_OFFLINE_MESSAGE } });
    expect(await refundsOf(order.id)).toEqual([]);
  });

  it("adds an 'ubah di POS' row when the POS already has the order, which a manager ticks once in Studio", async () => {
    const order = await newOrder(false);
    await pay(order.id, order.order.grandTotal);
    const integration = await db.insertInto("integrations").values({ merchant_id: MERCHANT, provider_code: "esb", status: "paused" }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("integration_jobs")
      .values({ integration_id: integration.id, entity_type: "order", entity_id: order.id, action: "push_order", status: "succeeded", external_ref: "ESB-1" })
      .execute();
    const approval = data(await approve({ action: "void", orderId: order.id, lines: [{ itemId: order.croissant, qty: 1 }] }));
    const voidOnce = { session: rina, key: randomUUID(), body: { lines: [{ itemId: order.croissant, qty: 1 }], reason: "Tamu batal", approvalId: approval.approvalId } };
    data(await call("POST", `orders/${order.id}/void`, voidOnce));
    // A retried command replays its stored answer and writes no second row (review of #222).
    data(await call("POST", `orders/${order.id}/void`, voidOnce));
    const rows = await db.selectFrom("pos_followups").select(["kind", "detail", "store_id", "done_at"]).where("order_id", "=", order.id).execute();
    expect(rows).toEqual([{ kind: "void", detail: "Void 1× Croissant. Alasan: Tamu batal", store_id: STORE, done_at: null }]);

    // Studio: a manager sees it and ticks it once; a cashier without void or cancel sees nothing and cannot tick it.
    const manager = { merchantId: MERCHANT, membershipId: member.budi, permissions: new Set(["order.void"]) };
    const cashier = { merchantId: MERCHANT, membershipId: member.rina, permissions: new Set(["order.create"]) };
    const [listed] = (await listPosFollowups(db, manager)).filter((f) => f.orderNo === order.order.orderNo);
    expect(listed).toMatchObject({ kind: "void", storeId: STORE, detail: "Void 1× Croissant. Alasan: Tamu batal" });
    expect(await listPosFollowups(db, cashier)).toEqual([]);
    await expect(markPosFollowupDone(db, cashier, { id: listed.id, storeId: STORE })).rejects.toThrow("tidak punya izin");
    await expect(markPosFollowupDone(db, { ...manager, merchantId: randomUUID() }, { id: listed.id, storeId: STORE })).rejects.toThrow("sudah ditandai atau tidak ditemukan");
    await markPosFollowupDone(db, manager, { id: listed.id, storeId: STORE });
    await expect(markPosFollowupDone(db, manager, { id: listed.id, storeId: STORE })).rejects.toThrow("sudah ditandai");
    expect((await listPosFollowups(db, manager)).some((f) => f.id === listed.id)).toBe(false);
  });

  it("refunds one order of a paid bill and leaves its paid sibling as it was (review of #235)", async () => {
    const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).where("code", "=", "1").executeTakeFirstOrThrow();
    const sessionId = randomUUID();
    data(await call("POST", "table-sessions", { body: { id: sessionId, tableId: table.id, guestCount: 2 } }));
    const a = await newOrder(false, { channel: "dine_in", tableSessionId: sessionId });
    const b = await newOrder(false, { channel: "dine_in", tableSessionId: sessionId });
    const bill = await db.selectFrom("table_sessions").select("grand_total").where("id", "=", sessionId).executeTakeFirstOrThrow();
    expect(Number(bill.grand_total)).toBe(a.order.grandTotal + b.order.grandTotal);
    data(await call("POST", "payments", { body: { id: randomUUID(), tableSessionId: sessionId, method: "cash_at_counter", amount: Number(bill.grand_total) } }));
    const before = await shift();

    // Counter sees the bill's payment on each of its orders, so the sheet knows money goes back (review of #236).
    const viewB = data(await call("GET", `orders/${b.id}`));
    expect(viewB.payments).toEqual([expect.objectContaining({ method: "cash_at_counter", amount: Number(bill.grand_total), kept: Number(bill.grand_total), status: "paid" })]);
    expect(viewB).toMatchObject({ keptTotal: Number(bill.grand_total), owedTotal: Number(bill.grand_total), paidTotal: 0 });
    expect(viewB.payments[0].orderId).toBeNull();
    // A receipt for one order of the bill lists only that order's own money, not the bill's (review of #236).
    const printer = await db.insertInto("printers").values({ store_id: STORE, name: "Struk uji", role: "receipt", connection: "lan" }).returning("id").executeTakeFirstOrThrow();
    try {
      const receipt = data(await call("POST", "print-jobs", { body: { kind: "receipt", orderId: b.id, printerId: printer.id, reprint: true } }));
      expect(receipt.document).toMatchObject({ kind: "receipt", grandTotal: b.order.grandTotal, payments: [] });
    } finally {
      await db.deleteFrom("print_jobs").where("printer_id", "=", printer.id).execute();
      await db.deleteFrom("printers").where("id", "=", printer.id).execute();
    }

    const approval = data(await approve({ action: "void", orderId: a.id, lines: [{ itemId: a.croissant, qty: 1 }] }));
    const done = data(
      await call("POST", `orders/${a.id}/void`, { session: rina, body: { lines: [{ itemId: a.croissant, qty: 1 }], reason: "Tamu batal", approvalId: approval.approvalId } }),
    );
    const back = a.order.grandTotal - done.order.grandTotal;
    expect(back).toBeGreaterThanOrEqual(20_000);
    expect(done.refunds).toEqual([expect.objectContaining({ amount: back, status: "succeeded", cash: true })]);

    const [refund] = await db.selectFrom("refunds").select(["id", "amount", "table_session_id"]).where("order_id", "=", a.id).execute();
    expect(refund).toMatchObject({ amount: String(back), table_session_id: sessionId });
    const items = await db.selectFrom("refund_items").select(["qty", "amount"]).where("refund_id", "=", refund.id).execute();
    expect(items).toEqual([{ qty: 1, amount: String(back) }]);

    // Only the order changed reads "Refund sebagian"; B was paid in full and is untouched.
    const statuses = await db.selectFrom("orders").select(["id", "payment_status"]).where("table_session_id", "=", sessionId).execute();
    expect(new Map(statuses.map((o) => [o.id, o.payment_status]))).toEqual(
      new Map([
        [a.id, "partially_refunded"],
        [b.id, "paid"],
      ]),
    );
    const after = await shift();
    expect(after.expectedCash).toBe(before.expectedCash - back);
    // B's view counts the refund A took from the shared payment: nothing more is kept than is owed.
    const viewAfter = data(await call("GET", `orders/${b.id}`));
    expect(viewAfter.payments[0].kept).toBe(Number(bill.grand_total) - back);
    expect(viewAfter.keptTotal - viewAfter.owedTotal).toBe(0);
  });

  it("closes the day with the open drawer's expected cash less its cash refunds, as the shift shows", async () => {
    const current = await shift();
    expect(current.cashRefunds).toBeGreaterThan(0);
    const closing = await sql<{ id: string }>`SELECT close_business_day(${STORE}::uuid, ${current.businessDate}::date, ${member.budi}::uuid, 'console') AS id`.execute(db);
    const row = await db.selectFrom("daily_closings").select(["open_shift_cash_expected", "open_shift_count"]).where("id", "=", closing.rows[0].id).executeTakeFirstOrThrow();
    expect(row.open_shift_count).toBe(1);
    expect(Number(row.open_shift_cash_expected)).toBe(current.expectedCash);
  });
  it("closes the day with one body whether or not 0048 and 0050 have landed (0058, review of #235)", async () => {
    const trial = await newOrder(false);
    const card = await newOrder(false);
    await pay(card.id, card.order.grandTotal, "edc_debit");
    const current = await shift();
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    try {
      await client.query("BEGIN");
      const close = async () => {
        const { id } = (await client.query("SELECT close_business_day($1::uuid, $2::date, $3::uuid, 'console') AS id", [STORE, current.businessDate, member.budi])).rows[0];
        return (await client.query("SELECT id, order_count, net_sales, open_shift_cash_expected FROM daily_closings WHERE id = $1", [id])).rows[0];
      };
      // Before 0048 and 0050: every order is real and no EDC row is written; cash refunds still come off.
      const plain = await close();
      expect(Number(plain.open_shift_cash_expected)).toBe(current.expectedCash);

      // 0048 adds orders.is_test: a test order drops out of the close. Once 0048 is on main the column is
      // there already, and its trigger keeps the marker fixed, so the trial order is marked with the
      // trigger off inside this rolled-back transaction.
      const has048 = (await client.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'is_test'")).rowCount;
      if (has048) {
        await client.query("ALTER TABLE orders DISABLE TRIGGER orders_keep_test_marker");
        await client.query("UPDATE orders SET is_test = true, test_expires_at = now() + interval '1 day' WHERE id = $1", [trial.id]);
      } else {
        await client.query("ALTER TABLE orders ADD COLUMN is_test boolean NOT NULL DEFAULT false");
        await client.query("UPDATE orders SET is_test = true WHERE id = $1", [trial.id]);
      }
      const tested = await close();
      expect(tested.order_count).toBe(plain.order_count - 1);
      expect(Number(tested.net_sales)).toBe(Number(plain.net_sales) - trial.order.grandTotal);

      // 0050 adds the terminals: the card payment is written per terminal. With 0050 on the branch the
      // tables are there already, so the stand-ins are made only when they are missing.
      const has050 = (await client.query("SELECT to_regclass('daily_closing_edc_terminals') IS NOT NULL AS ok")).rows[0].ok;
      if (!has050) {
        await client.query("CREATE TABLE store_edc_terminals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bank text NOT NULL, name text NOT NULL)");
        await client.query("ALTER TABLE payments ADD COLUMN edc_terminal_id uuid REFERENCES store_edc_terminals(id)");
        await client.query(
          "CREATE TABLE daily_closing_edc_terminals (closing_id uuid NOT NULL, edc_terminal_id uuid, bank text, terminal_name text, payment_count int NOT NULL, amount bigint NOT NULL, refund_amount bigint NOT NULL)",
        );
      }
      const { id: terminal } = (
        await client.query(
          has050
            ? "INSERT INTO store_edc_terminals (merchant_id, store_id, bank, name) VALUES ($1, $2, 'BCA', 'EDC BCA') RETURNING id"
            : "INSERT INTO store_edc_terminals (bank, name) VALUES ('BCA', 'EDC BCA') RETURNING id",
          has050 ? [MERCHANT, STORE] : [],
        )
      ).rows[0];
      await client.query("UPDATE payments SET edc_terminal_id = $1 WHERE order_id = $2", [terminal, card.id]);
      const full = await close();
      const rows = (await client.query("SELECT edc_terminal_id, bank, terminal_name, payment_count, amount FROM daily_closing_edc_terminals WHERE closing_id = $1", [full.id])).rows;
      expect(rows).toContainEqual({ edc_terminal_id: terminal, bank: "BCA", terminal_name: "EDC BCA", payment_count: 1, amount: String(card.order.grandTotal) });
      expect(full.order_count).toBe(tested.order_count);
      expect(Number(full.open_shift_cash_expected)).toBe(current.expectedCash);
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  });

  it("closes a cash refund on the day whose drawer gave it, not on the day that took the payment (review 5566191809)", async () => {
    const b0 = await shift();
    const today = String(b0.businessDate).slice(0, 10);
    const yesterday = addDays(today, -1);
    // Day 1: shift A took a cash payment and closed. Day 2: shift B is open on the device when the money goes back.
    const order = await newOrder(false);
    await pay(order.id, order.order.grandTotal);
    const a = (
      await db
        .insertInto("cashier_shifts")
        .values({ store_id: STORE, opened_by: member.budi, closed_by: member.budi, status: "closed", opening_cash: 0, expected_cash: order.order.grandTotal, business_date: yesterday, opened_at: later(-1500), closed_at: later(-1440) })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await db.updateTable("payments").set({ shift_id: a }).where("order_id", "=", order.id).execute();
    await db.updateTable("orders").set({ shift_id: a, business_date: yesterday }).where("id", "=", order.id).execute();

    const lines = [{ itemId: order.croissant, qty: 1 }];
    const approval = data(await approve({ action: "void", orderId: order.id, lines }));
    const done = data(await call("POST", `orders/${order.id}/void`, { session: rina, body: { lines, reason: "Tamu batal", approvalId: approval.approvalId } }));
    const back = done.refunds[0].amount as number;
    expect(back).toBeGreaterThan(0);
    expect((await refundsOf(order.id))[0]).toMatchObject({ status: "succeeded", shift_id: b0.id });

    const close = async (date: string) => {
      const { id } = (await sql<{ id: string }>`SELECT close_business_day(${STORE}::uuid, ${date}::date, ${member.budi}::uuid, 'console') AS id`.execute(db)).rows[0];
      const day = await db.selectFrom("daily_closings").select(["refund_total", "refund_count", "paid_total"]).where("id", "=", id).executeTakeFirstOrThrow();
      const methods = await db.selectFrom("daily_closing_payments").selectAll().where("closing_id", "=", id).execute();
      return { refundTotal: Number(day.refund_total), paid: Number(day.paid_total), methods };
    };
    /**
     * What a day's refund total should be, read from the shift sheets: the cash its drawers gave back
     * (less what went back on cancelled orders, whose payments the close leaves out of the day's money),
     * plus the refunds no drawer gave (EDC, QRIS) on the day's own orders.
     */
    const expected = async (date: string) => {
      const shifts = await db.selectFrom("cashier_shifts").select("id").where("store_id", "=", STORE).where(sql<boolean>`business_date = ${date}::date`).execute();
      let drawers = 0;
      for (const s of shifts) drawers += (await shiftSummary(db, STORE, s.id)).cashRefunds;
      const rest = await sql<{ cancelled: string; noDrawer: string }>`
        SELECT coalesce(sum(r.amount) FILTER (WHERE r.shift_id IS NOT NULL AND o.status = 'cancelled'), 0) AS "cancelled",
               coalesce(sum(r.amount) FILTER (WHERE r.shift_id IS NULL AND o.business_date = ${date}::date AND o.status <> 'cancelled'), 0) AS "noDrawer"
          FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
         WHERE r.status = 'succeeded' AND o.store_id = ${STORE}::uuid
           AND (r.shift_id IS NULL OR r.shift_id IN (SELECT id FROM cashier_shifts WHERE store_id = ${STORE}::uuid AND business_date = ${date}::date))`.execute(db);
      return drawers - Number(rest.rows[0].cancelled) + Number(rest.rows[0].noDrawer);
    };
    const refunded = (day: Awaited<ReturnType<typeof close>>) => day.methods.reduce((sum, m) => sum + Number(m.refund_amount), 0);
    const cashRow = (day: Awaited<ReturnType<typeof close>>) => day.methods.find((m) => m.payment_method_code === "cash_at_counter");

    // Day 1 keeps the sale and its payment, and gave nothing back: no drawer of that day paid the refund.
    const day1 = await close(yesterday);
    expect(day1.paid).toBe(order.order.grandTotal);
    expect(day1.refundTotal).toBe(0);
    expect(cashRow(day1)).toMatchObject({ payment_count: 1, amount: String(order.order.grandTotal), refund_amount: "0" });
    expect(day1.refundTotal).toBe(await expected(yesterday));
    // Day 2 carries it, once, on the cash row, and its refunds add up to its drawers'.
    const day2 = await close(today);
    expect(day2.refundTotal).toBe(await expected(today));
    expect(day2.refundTotal).toBeGreaterThanOrEqual(back);
    expect(refunded(day2)).toBe(day2.refundTotal);
    expect(refunded(day1)).toBe(day1.refundTotal);
    const refundsOfOtherDays = await sql<{ amount: string }>`
      SELECT coalesce(sum(r.amount), 0) AS amount FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
       WHERE r.status = 'succeeded' AND r.shift_id = ${b0.id}::uuid AND o.business_date <> ${today}::date`.execute(db);
    expect(Number(refundsOfOtherDays.rows[0].amount)).toBe(back);

    // Studio's sales report reads each day as its close does, method by method.
    for (const [date, day] of [[yesterday, day1], [today, day2]] as const) {
      const report = await salesReport(db, { merchantId: MERCHANT, storeIds: null }, { storeId: STORE, from: date, to: date, channel: null });
      expect([report.summary.paid, report.summary.refunds]).toEqual([day.paid, day.refundTotal]);
      expect(report.payments.map((p) => [p.method, p.count, p.amount, p.refunded]).sort()).toEqual(
        day.methods.map((m) => [m.payment_method_code, m.payment_count, Number(m.amount), Number(m.refund_amount)]).sort(),
      );
    }
  });
});
