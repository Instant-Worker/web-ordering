import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { approvalAmount, refundRow } from "@/app/admin/(app)/m/[merchant]/_reports/approval-amount";
import { formatIdr } from "@/lib/ordering/cart";
import { hashPassword } from "@/server/auth/password";
import { registerCounterDevice } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { canSeeApprovals, listOrderApprovals, listShiftApprovals, refundParts } from "@/server/reports/approvals";
import { getStudioOrder } from "@/server/reports/orders";
import { setOwnPin } from "@/server/staff/pin";
import { STARTER_ROLES } from "@/server/staff/roles";

/*
 * The manager approval log in Studio (#299): every PIN a manager gave at Counter, read-only, on the
 * order and on the cashier's shift, scoped to the merchant and the viewer's stores, for the owner and
 * the store's manager but never a cashier.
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

const perms = (name: string) => new Set(STARTER_ROLES.find((role) => role.name === name)!.permissions);

describe("who sees the approval log", () => {
  it("shows it to the owner and the store's manager, never to a cashier, even one given report.read", () => {
    const owner = { permissions: new Set(["staff.manage", "report.read"]) };
    const manager = { permissions: perms("Manajer toko") };
    const cashier = { permissions: new Set([...perms("Kasir"), "report.read"]) };
    expect(canSeeApprovals(owner, { storeIds: [STORE] }, "other")).toBe(true);
    expect(canSeeApprovals(manager, { storeIds: [STORE] }, STORE)).toBe(true);
    expect(canSeeApprovals(manager, { storeIds: null }, STORE)).toBe(true);
    expect(canSeeApprovals(manager, { storeIds: ["other"] }, STORE)).toBe(false);
    expect(canSeeApprovals(cashier, { storeIds: null }, STORE)).toBe(false);
  });

  it("writes what each approval let through", () => {
    expect(approvalAmount({ action: "discount", amount: 10_000, percent: 26.3, lines: [], refund: null })).toBe(`${formatIdr(10_000)} (26,3%)`);
    expect(approvalAmount({ action: "discount", amount: null, percent: 20, lines: [], refund: null })).toBe("20%");
    const none = { amount: 0, methods: [] };
    expect(approvalAmount({ action: "void", amount: null, percent: null, lines: ["1× Nasi Goreng"], refund: { amount: 30_000, methods: ["Tunai"], pending: none } })).toBe(
      `1× Nasi Goreng; dikembalikan ${formatIdr(30_000)} · Tunai`,
    );
    // Not paid out yet (EDC, QRIS waiting in Studio), and a mix of both on one approval (review of #306).
    expect(approvalAmount({ action: "cancel", amount: null, percent: null, lines: [], refund: { ...none, pending: { amount: 30_000, methods: ["Kartu debit (EDC)"] } } })).toBe(
      `menunggu dikembalikan ${formatIdr(30_000)} · Kartu debit (EDC)`,
    );
    expect(
      approvalAmount({ action: "cancel", amount: null, percent: null, lines: [], refund: { amount: 10_000, methods: ["Tunai"], pending: { amount: 20_000, methods: ["QRIS"] } } }),
    ).toBe(`dikembalikan ${formatIdr(10_000)} · Tunai; menunggu dikembalikan ${formatIdr(20_000)} · QRIS`);
    expect(approvalAmount({ action: "cancel", amount: null, percent: null, lines: [], refund: null })).toBe("-");
  });

  it("words the order's refund rows as the log does: waiting is not subtracted (review of #306)", () => {
    expect(refundRow({ status: "succeeded", amount: 6_000, methodName: "Tunai" })).toEqual({ label: "Uang dikembalikan · Tunai", amount: `−${formatIdr(6_000)}` });
    expect(refundRow({ status: "pending", amount: 30_000, methodName: "Kartu debit (EDC)" })).toEqual({
      label: "Menunggu dikembalikan · Kartu debit (EDC)",
      amount: formatIdr(30_000),
    });
  });

  it("splits an approval's refunds into paid out and still waiting", () => {
    expect(refundParts([])).toBeNull();
    expect(
      refundParts([
        { status: "succeeded", amount: "10000", method: "Tunai" },
        { status: "pending", amount: 20_000, method: "QRIS" },
        { status: "pending", amount: 5_000, method: "QRIS" },
      ]),
    ).toEqual({ amount: 10_000, methods: ["Tunai"], pending: { amount: 25_000, methods: ["QRIS"] } });
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
interface Reply {
  status: number;
  body: { data?: Loose; error?: { code: string; message: string; details: Loose } };
}

describe.skipIf(!testDatabaseUrl)("manager approval log against PostgreSQL", () => {
  let db: Kysely<DB>;
  const member: Record<string, string> = {};
  const dish: Record<string, string> = {};
  let deviceToken = "";
  let deviceId = "";
  let rina = "";
  let kemang = "";
  const scope = { merchantId: MERCHANT, storeIds: null };

  const call = async (method: string, route: string, opts: { body?: unknown; session?: string; now?: Date } = {}): Promise<Reply> => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken, authorization: `Bearer ${opts.session ?? rina}` };
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: opts.now ?? NOON });
    return { status: response.status, body: await response.json() };
  };
  const data = (reply: Reply) => {
    if (reply.status !== 200) throw new Error(`HTTP ${reply.status}: ${JSON.stringify(reply.body.error)}`);
    return reply.body.data;
  };
  const newOrder = async (now: Date) => {
    const id = randomUUID();
    const order = data(
      await call("POST", "orders", {
        body: { id, channel: "takeaway", printKitchen: false, items: [{ id: randomUUID(), dishId: dish.nasi, qty: 1 }, { id: randomUUID(), dishId: dish.teh, qty: 1 }] },
        now,
      }),
    ).order;
    return { id, items: order.items.map((item: { id: string }) => item.id) as string[], order };
  };
  const approve = async (body: Record<string, unknown>, now: Date) => data(await call("POST", "approvals", { body: { managerId: member.budi, pin: PIN, ...body }, now }));

  let voidOrder = { id: "", items: [] as string[] };
  let discountOrder = { id: "" };
  let cancelOrder = { id: "", total: 0 };

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    for (const [key, name, price] of [["nasi", "Nasi Goreng", 30_000], ["teh", "Es Teh", 8_000]] as const) {
      dish[key] = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, base_price: price }).returning("id").executeTakeFirstOrThrow()).id;
    }
    kemang = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KMG", name: "Nostro Cafe Kemang" }).returning("id").executeTakeFirstOrThrow()).id;
    const role = async (name: string, codes: string[]) => {
      const id = (await db.insertInto("roles").values({ merchant_id: MERCHANT, name }).returning("id").executeTakeFirstOrThrow()).id;
      await db.insertInto("role_permissions").values(codes.map((code) => ({ role_id: id, permission_code: code }))).execute();
      return id;
    };
    const kasir = await role("Kasir uji", ["counter.access", "order.create", "shift.manage", "payment.take"]);
    const manajer = await role("Manajer uji", ["counter.access", "order.create", "shift.manage", "payment.take", "order.void", "order.cancel", "order.discount"]);
    const hash = await hashPassword(PASSWORD);
    for (const [key, name, roleId] of [["rina", "Rina Kasir", kasir], ["budi", "Budi Manajer", manajer]] as const) {
      const user = await db.insertInto("users").values({ email: `${key}@nostro.test`, full_name: name, password_hash: hash }).returning("id").executeTakeFirstOrThrow();
      member[key] = (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: roleId, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    }
    await setOwnPin(db, { merchantId: MERCHANT, membershipId: member.budi }, PIN, PIN);
    await db
      .insertInto("merchant_payment_methods")
      .values([
        { merchant_id: MERCHANT, payment_method_code: "cash_at_counter" },
        { merchant_id: MERCHANT, payment_method_code: "edc_debit" },
      ])
      .onConflict((oc) => oc.doNothing())
      .execute();

    const device = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, later(-300));
    deviceId = device.deviceId;
    const pair = await handleCounterRequest(
      db,
      new Request("http://counter.test/api/counter/v1/devices/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pairingCode: device.pairingCode }) }),
      ["devices", "pair"],
      { now: later(-240) },
    );
    deviceToken = (await pair.json()).data.deviceToken;
    const login = await handleCounterRequest(
      db,
      new Request("http://counter.test/api/counter/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-device-token": deviceToken },
        body: JSON.stringify({ email: "rina@nostro.test", password: PASSWORD }),
      }),
      ["auth", "login"],
      { now: later(-200) },
    );
    rina = (await login.json()).data.sessionToken;
    data(await call("POST", "shifts", { body: { id: randomUUID(), openingCash: 100_000 }, now: later(-180) }));

    // 1. Nasi Goreng voided after its kitchen ticket printed.
    voidOrder = await newOrder(later(1));
    await db.updateTable("order_items").set({ kitchen_printed_at: later(1), kitchen_sent_at: later(1) }).where("order_id", "=", voidOrder.id).execute();
    const voidApproval = await approve({ action: "void", orderId: voidOrder.id, itemIds: [voidOrder.items[0]], reason: "Tamu tidak jadi" }, later(2));
    data(await call("POST", `orders/${voidOrder.id}/void`, { body: { itemIds: [voidOrder.items[0]], reason: "Tamu tidak jadi", wasted: false, approvalId: voidApproval.approvalId }, now: later(2) }));

    // 2. A Rp10.000 discount on a Rp38.000 order.
    discountOrder = await newOrder(later(3));
    const discountApproval = await approve({ action: "discount", orderId: discountOrder.id, amount: 10_000, reason: "Pelanggan tetap" }, later(4));
    data(await call("POST", `orders/${discountOrder.id}/discounts`, { body: { id: randomUUID(), amount: 10_000, reason: "Pelanggan tetap", approvalId: discountApproval.approvalId }, now: later(4) }));

    // 3. A cash-paid order cancelled: the money goes back from the drawer.
    const paid = await newOrder(later(5));
    cancelOrder = { id: paid.id, total: paid.order.grandTotal };
    data(await call("POST", "payments", { body: { id: randomUUID(), orderId: paid.id, method: "cash_at_counter", amount: paid.order.grandTotal }, now: later(5) }));
    const cancelApproval = await approve({ action: "cancel", orderId: paid.id, reason: "Salah pesan" }, later(6));
    data(await call("POST", `orders/${paid.id}/cancel`, { body: { reason: "Salah pesan", wasted: false, approvalId: cancelApproval.approvalId }, now: later(6) }));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("lists an order's approvals with who asked, who approved, the reason and what it let through", async () => {
    const [voided] = await listOrderApprovals(db, scope, voidOrder.id);
    expect(voided).toMatchObject({
      action: "void",
      label: "Batalkan item",
      used: true,
      lines: ["1× Nasi Goreng"],
      reason: "Tamu tidak jadi",
      cashier: "Rina Kasir",
      manager: "Budi Manajer",
      managerId: member.budi,
      refund: null,
    });
    const [discount] = await listOrderApprovals(db, scope, discountOrder.id);
    expect(discount).toMatchObject({ action: "discount", label: "Diskon", amount: 10_000, percent: 26.3, reason: "Pelanggan tetap" });
  });

  it("names the money given back with the approval, and how", async () => {
    const [cancelled] = await listOrderApprovals(db, scope, cancelOrder.id);
    expect(cancelled).toMatchObject({
      action: "cancel",
      label: "Batalkan pesanan · kembalikan uang",
      refund: { amount: cancelOrder.total, methods: ["Tunai"], pending: { amount: 0, methods: [] } },
    });
  });

  it("keeps voided items on the Studio order, marks those voided after the kitchen ticket, and shows refunds with their method", async () => {
    const order = (await getStudioOrder(db, scope, voidOrder.id))!;
    expect(order.storeId).toBe(STORE);
    expect(order.items.find((item) => item.id === voidOrder.items[0])).toMatchObject({ voided: true, voidReason: "Tamu tidak jadi" });
    expect(order.voidedAfterKitchen).toEqual([voidOrder.items[0]]);
    // A void event carrying another store is not read for this order (review of #306).
    const stray = await db
      .insertInto("order_item_voids")
      .values({ merchant_id: MERCHANT, store_id: kemang, order_id: voidOrder.id, order_item_id: voidOrder.items[1], qty: 1, reason: "x", after_kitchen: true })
      .returning("id")
      .executeTakeFirstOrThrow();
    try {
      expect((await getStudioOrder(db, scope, voidOrder.id))!.voidedAfterKitchen).toEqual([voidOrder.items[0]]);
    } finally {
      await db.deleteFrom("order_item_voids").where("id", "=", stray.id).execute();
    }
    const cancelled = (await getStudioOrder(db, scope, cancelOrder.id))!;
    expect(cancelled.refunds).toEqual([expect.objectContaining({ amount: cancelOrder.total, methodName: "Tunai", status: "succeeded" })]);
  });

  it("tags a void past the 2 minutes with no ticket \"Lewat 2 menit\", not \"Setelah ke dapur\" (review of #305)", async () => {
    // A store without a kitchen printer: nothing printed. One dish voided 3 minutes in, untouched by the
    // kitchen; the other after the kitchen started it. The gate stored both as after the kitchen.
    const order = await newOrder(later(40));
    const [late, started] = order.items;
    await db.updateTable("order_items").set({ preparing_at: later(41) }).where("id", "=", started).execute();
    await db.updateTable("order_items").set({ voided_at: later(43), voided_by: member.rina, void_reason: "Salah input" }).where("id", "in", [late, started]).execute();
    await db
      .insertInto("order_item_voids")
      .values([late, started].map((id) => ({ merchant_id: MERCHANT, store_id: STORE, order_id: order.id, order_item_id: id, qty: 1, reason: "Salah input", after_kitchen: true, created_at: later(43) })))
      .execute();
    const studio = (await getStudioOrder(db, scope, order.id))!;
    expect(studio.voidedAfterKitchen).toEqual([started]);
    expect(studio.voidedAfterWindow).toEqual([late]);
  });

  it("reads only the merchant's and the viewer's stores", async () => {
    expect(await listOrderApprovals(db, { merchantId: MERCHANT, storeIds: [STORE] }, voidOrder.id)).toHaveLength(1);
    expect(await listOrderApprovals(db, { merchantId: MERCHANT, storeIds: [kemang] }, voidOrder.id)).toEqual([]);
    expect(await listOrderApprovals(db, { merchantId: MERCHANT, storeIds: [] }, voidOrder.id)).toEqual([]);
    expect(await listOrderApprovals(db, { merchantId: randomUUID(), storeIds: null }, voidOrder.id)).toEqual([]);
    expect(await listOrderApprovals(db, scope, "not-a-uuid")).toEqual([]);
  });

  it("lists the shift's approvals on its till while it was open, with a count per manager", async () => {
    const shift = { deviceId, cashierId: member.rina, storeId: STORE, openedAt: later(-180), closedAt: null };
    const all = await listShiftApprovals(db, scope, shift);
    expect(all.entries.map((e) => [e.action, e.orderId])).toEqual([
      ["void", voidOrder.id],
      ["discount", discountOrder.id],
      ["cancel", cancelOrder.id],
    ]);
    expect(all.entries.every((e) => (e.orderNo ?? "").length > 0)).toBe(true);
    expect(all.byManager).toEqual([{ managerId: member.budi, name: "Budi Manajer", count: 3 }]);

    // Closed before the cancel: only what was asked while it was open.
    expect((await listShiftApprovals(db, scope, { ...shift, closedAt: later(5) })).entries).toHaveLength(2);
    // Another till, another store or a store outside the viewer's reach: nothing.
    expect((await listShiftApprovals(db, scope, { ...shift, deviceId: randomUUID() })).entries).toEqual([]);
    expect((await listShiftApprovals(db, scope, { ...shift, storeId: kemang })).entries).toEqual([]);
    expect((await listShiftApprovals(db, { merchantId: MERCHANT, storeIds: [kemang] }, shift)).entries).toEqual([]);
    // A shift without a recorded till falls back to its cashier.
    expect((await listShiftApprovals(db, scope, { ...shift, deviceId: null })).entries).toHaveLength(3);
    expect((await listShiftApprovals(db, scope, { ...shift, deviceId: null, cashierId: member.budi })).entries).toEqual([]);
    // Each row's time is when it was asked, the column the window filters on (review of #306).
    expect(all.entries.map((e) => e.at.getTime())).toEqual([later(2), later(4), later(6)].map((d) => d.getTime()));
  });

  it("is read-only: reading the log changes no approval", async () => {
    const before = await db.selectFrom("manager_approvals").selectAll().orderBy("id").execute();
    await listOrderApprovals(db, scope, voidOrder.id);
    await listShiftApprovals(db, scope, { deviceId, cashierId: member.rina, storeId: STORE, openedAt: later(-180), closedAt: null });
    expect(await db.selectFrom("manager_approvals").selectAll().orderBy("id").execute()).toEqual(before);
  });

  it("says a refund still waiting in Studio is waiting, not given back (review of #306)", async () => {
    const order = await newOrder(later(20));
    data(await call("POST", "payments", { body: { id: randomUUID(), orderId: order.id, method: "edc_debit", amount: order.order.grandTotal, referenceNo: "APV7781" }, now: later(20) }));
    const approval = await approve({ action: "cancel", orderId: order.id, reason: "Salah pesan" }, later(21));
    data(await call("POST", `orders/${order.id}/cancel`, { body: { reason: "Salah pesan", wasted: false, approvalId: approval.approvalId }, now: later(21) }));
    const [entry] = await listOrderApprovals(db, scope, order.id);
    expect(entry).toMatchObject({
      label: "Batalkan pesanan · pengembalian menunggu",
      refund: { amount: 0, methods: [], pending: { amount: order.order.grandTotal, methods: ["Kartu debit (EDC)"] } },
    });
    expect(approvalAmount(entry)).toBe(`menunggu dikembalikan ${formatIdr(order.order.grandTotal)} · Kartu debit (EDC)`);

    // Marked returned in Studio: now it reads as given back.
    await db.updateTable("refunds").set({ status: "succeeded", completed_at: later(30) }).where("approval_id", "=", approval.approvalId).execute();
    const [done] = await listOrderApprovals(db, scope, order.id);
    expect(done).toMatchObject({ label: "Batalkan pesanan · kembalikan uang", refund: { amount: order.order.grandTotal, pending: { amount: 0 } } });
  });

  it("lists a discount approved for a new order that was never sent, with no order (#281)", async () => {
    const id = randomUUID();
    await db
      .insertInto("manager_approvals")
      .values({
        merchant_id: MERCHANT,
        store_id: STORE,
        device_id: deviceId,
        action: "discount",
        order_id: null,
        new_order_id: id,
        payload: JSON.stringify({ match: { percent: "50" }, newOrder: true }),
        reason: "Teman pemilik",
        requested_by: member.rina,
        approved_by: member.budi,
        created_at: later(50),
        expires_at: later(55),
      })
      .execute();
    const { entries } = await listShiftApprovals(db, scope, { deviceId, cashierId: member.rina, storeId: STORE, openedAt: later(49), closedAt: later(51) });
    expect(entries).toEqual([expect.objectContaining({ action: "discount", used: false, orderId: null, orderNo: null, percent: 50, reason: "Teman pemilik" })]);
  });

  it("reads an approval's refunds through an index", async () => {
    const { rows } = await sql<{ indexdef: string }>`SELECT indexdef FROM pg_indexes WHERE tablename = 'refunds' AND indexname = 'refunds_approval'`.execute(db);
    expect(rows[0]?.indexdef).toContain("(approval_id)");
  });
});
