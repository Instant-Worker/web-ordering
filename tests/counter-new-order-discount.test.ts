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
import { setOwnPin } from "@/server/staff/pin";

/*
 * A discount over the store's PIN limit typed into a new order at Counter (#281, ADR-070). The manager
 * types their PIN in the same step: the approval names the order id the app made for the order, before
 * the order exists, and `createOrder` spends it in the transaction that writes the order. It keeps what
 * ADR-057 guarantees: used once, by the same cashier on the same device, for exactly the amount or
 * percent it was given for, and only online.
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
  headers: Headers;
  body: { data?: Loose; error?: { code: string; message: string; details: Loose } };
}

describe.skipIf(!testDatabaseUrl)("an over-limit discount on a new Counter order, against PostgreSQL", () => {
  let db: Kysely<DB>;
  const member: Record<string, string> = {};
  let croissant = "";
  let deviceToken = "";
  let budi = "";
  let sari = "";
  let rina = "";

  const call = async (method: string, route: string, opts: { body?: unknown; session?: string; now?: Date; key?: string } = {}): Promise<Reply> => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken, authorization: `Bearer ${opts.session ?? budi}` };
    if (method !== "GET") headers["idempotency-key"] = opts.key ?? randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: opts.now ?? NOON });
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
  const data = (reply: Reply) => {
    if (reply.status !== 200) throw new Error(`HTTP ${reply.status}: ${JSON.stringify(reply.body.error)}`);
    return reply.body.data;
  };

  /** Two croissants (40.000) with one manual discount. */
  const orderBody = (id: string, discount: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    id,
    channel: "takeaway",
    printKitchen: false,
    items: [{ id: randomUUID(), dishId: croissant, qty: 2 }],
    discounts: [{ id: randomUUID(), reason: "Teman pemilik", ...discount }],
    ...extra,
  });
  /** The manager is shown the two-croissant cart: Rp40.000. */
  const approveNew = (orderId: string, value: Record<string, unknown>, opts: { session?: string; now?: Date } = {}) =>
    call("POST", "approvals", { ...opts, body: { action: "discount", orderId, newOrder: true, subtotal: 40_000, managerId: member.budi, pin: PIN, reason: "Teman pemilik", ...value } });
  const approvalRow = (id: string) => db.selectFrom("manager_approvals").selectAll().where("id", "=", id).executeTakeFirstOrThrow();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    croissant = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Croissant", base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const role = async (name: string, codes: string[]) => {
      const id = (await db.insertInto("roles").values({ merchant_id: MERCHANT, name }).returning("id").executeTakeFirstOrThrow()).id;
      await db.insertInto("role_permissions").values(codes.map((code) => ({ role_id: id, permission_code: code }))).execute();
      return id;
    };
    const kasir = await role("Kasir", ["counter.access", "order.create", "shift.manage"]);
    const manajer = await role("Manajer toko", ["counter.access", "order.create", "shift.manage", "order.void", "order.cancel", "order.discount"]);
    const hash = await hashPassword(PASSWORD);
    for (const [key, roleId] of [["rina", kasir], ["budi", manajer], ["sari", manajer]] as const) {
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
    budi = await login("budi@nostro.test");
    sari = await login("sari@nostro.test");
    rina = await login("rina@nostro.test");
    data(await call("POST", "shifts", { body: { id: randomUUID(), openingCash: 0 }, now: later(-180) }));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("without an approval, refuses an over-limit discount on a new order with approval_required", async () => {
    const refused = await call("POST", "orders", { body: orderBody(randomUUID(), { percent: "50" }) });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({
      message: "Diskon di atas 20% dari subtotal perlu PIN manajer.",
      details: { reason: "approval_required", action: "discount", limitPercent: 20 },
    });
  });

  it("takes the discount with a manager's PIN in the same step, and spends the approval on the order it was given for", async () => {
    const id = randomUUID();
    const approval = data(await approveNew(id, { percent: "50" }));
    // Before the order exists, the approval names the order id the app made, not an order row.
    expect(await approvalRow(approval.approvalId)).toMatchObject({ action: "discount", order_id: null, new_order_id: id, used_at: null, requested_by: member.budi });

    // Exactly the percent it was given for.
    const other = await call("POST", "orders", { body: orderBody(id, { percent: "60" }, { approvalId: approval.approvalId }) });
    expect(other.body.error?.details).toMatchObject({ reason: "approval_mismatch" });
    // Only for the order id it was given for.
    const elsewhere = await call("POST", "orders", { body: orderBody(randomUUID(), { percent: "50" }, { approvalId: approval.approvalId }) });
    expect(elsewhere.body.error?.details).toMatchObject({ reason: "approval_invalid" });
    // Only by the cashier who asked, on this device.
    const bySari = await call("POST", "orders", { session: sari, body: orderBody(id, { percent: "50" }, { approvalId: approval.approvalId }) });
    expect(bySari.body.error?.details).toMatchObject({ reason: "approval_invalid" });

    const key = randomUUID();
    const body = orderBody(id, { percent: "50" }, { approvalId: approval.approvalId });
    const created = data(await call("POST", "orders", { body, key }));
    expect(created.order).toMatchObject({ id, subtotal: 40_000, discountTotal: 20_000 });

    const discount = await db.selectFrom("order_discounts").select(["approval_id", "applied_by", "amount"]).where("order_id", "=", id).execute();
    expect(discount.map((d) => ({ ...d, amount: Number(d.amount) }))).toEqual([{ approval_id: approval.approvalId, applied_by: member.budi, amount: 20_000 }]);
    const spent = await approvalRow(approval.approvalId);
    expect(spent).toMatchObject({ order_id: id, new_order_id: id, approved_by: member.budi });
    expect(spent.used_at).not.toBeNull();
    // The log gets the rupiah and the share of the subtotal once the order is priced.
    expect(spent.payload).toMatchObject({ match: { percent: "50" }, newOrder: true, amount: 20_000, percentOfSubtotal: 50, subtotal: 40_000 });

    // A replay of the same command answers the stored order and does not use the approval again.
    const replay = await call("POST", "orders", { body, key });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect((await approvalRow(approval.approvalId)).used_at).toEqual(spent.used_at);
    expect(await db.selectFrom("order_discounts").select("id").where("order_id", "=", id).execute()).toHaveLength(1);
    // The same order under a new command id is refused before the approval is read.
    const copy = await call("POST", "orders", { body });
    expect(copy.status).toBe(409);
  });

  // Review 5568534972 of #371: a PIN for 50% of Rp40.000 must not pay 50% of Rp400.000.
  it("refuses the approval for a bigger basket than the manager saw, and leaves it unused", async () => {
    const id = randomUUID();
    const approval = data(await approveNew(id, { percent: "50" }));
    const bigger = await call("POST", "orders", {
      body: orderBody(id, { percent: "50" }, { approvalId: approval.approvalId, items: [{ id: randomUUID(), dishId: croissant, qty: 20 }] }),
    });
    expect(bigger.status).toBe(403);
    expect(bigger.body.error).toMatchObject({ message: "Isi pesanan berubah. Minta PIN lagi.", details: { reason: "approval_basket_changed" } });
    expect(await db.selectFrom("orders").select("id").where("id", "=", id).executeTakeFirst()).toBeUndefined();
    expect(await approvalRow(approval.approvalId)).toMatchObject({ order_id: null, used_at: null });
    // An amount approval is bound to the basket too.
    const amountId = randomUUID();
    const amount = data(await approveNew(amountId, { amount: 15_000 }));
    const moreDishes = await call("POST", "orders", {
      body: orderBody(amountId, { amount: 15_000 }, { approvalId: amount.approvalId, items: [{ id: randomUUID(), dishId: croissant, qty: 3 }] }),
    });
    expect(moreDishes.body.error?.details).toMatchObject({ reason: "approval_basket_changed" });
  });

  // #401: a price that moves between the PIN and the send is a price change, not a basket change, so
  // the till reprices its cart instead of asking the manager again for the same stale cart.
  it("answers price_changed, not approval_basket_changed, when a price moves after the PIN, and leaves the approval unused", async () => {
    const id = randomUUID();
    const approval = data(await approveNew(id, { percent: "50" }));
    // The total the till showed for the two croissants at 20.000: a wrong guess answers it, spending nothing.
    const probe = await call("POST", "orders", { body: orderBody(id, { percent: "50" }, { approvalId: approval.approvalId, expectedGrandTotal: 1 }) });
    expect(probe.body.error).toMatchObject({ code: "price_changed" });
    const shown = probe.body.error!.details.totals.grandTotal as number;
    expect((await approvalRow(approval.approvalId)).used_at).toBeNull();

    await db.updateTable("dishes").set({ base_price: 22_000 }).where("id", "=", croissant).execute();
    try {
      const stale = await call("POST", "orders", { body: orderBody(id, { percent: "50" }, { approvalId: approval.approvalId, expectedGrandTotal: shown }) });
      expect(stale.status).toBe(409);
      expect(stale.body.error).toMatchObject({ code: "price_changed", details: { expectedGrandTotal: shown } });
      expect(stale.body.error!.details.totals.grandTotal).not.toBe(shown);
      expect(await db.selectFrom("orders").select("id").where("id", "=", id).executeTakeFirst()).toBeUndefined();
      expect(await approvalRow(approval.approvalId)).toMatchObject({ order_id: null, used_at: null });
    } finally {
      await db.updateTable("dishes").set({ base_price: 20_000 }).where("id", "=", croissant).execute();
    }
  });

  it("refuses an over-limit order with two manual discounts, and says to add the second after", async () => {
    const id = randomUUID();
    const refused = await call("POST", "orders", {
      body: orderBody(id, { percent: "30" }, { discounts: [{ id: randomUUID(), percent: "30", reason: "Teman" }, { id: randomUUID(), amount: 1_000, reason: "Koreksi" }] }),
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error).toMatchObject({
      message: "Diskon di atas 20% perlu PIN manajer per diskon. Kirim pesanan dengan satu diskon, lalu tambahkan diskon lain dari menu Pesanan.",
      details: { reason: "one_discount_per_approval", limitPercent: 20 },
    });
  });

  it("matches an amount discount to the rupiah, and refuses an expired approval", async () => {
    const id = randomUUID();
    const approval = data(await approveNew(id, { amount: 15_000 }));
    const late = await call("POST", "orders", { body: orderBody(id, { amount: 15_000 }, { approvalId: approval.approvalId }), now: later(6) });
    expect(late.body.error?.details).toMatchObject({ reason: "approval_expired" });

    const again = data(await approveNew(id, { amount: 15_000 }, { now: later(6) }));
    const created = data(await call("POST", "orders", { body: orderBody(id, { amount: 15_000 }, { approvalId: again.approvalId }), now: later(7) }));
    expect(created.order.discountTotal).toBe(15_000);
    // The first, expired one stays unused and still names no order.
    expect(await approvalRow(approval.approvalId)).toMatchObject({ order_id: null, used_at: null });
  });

  it("refuses a new-order approval for an order id already in use, for an action other than a discount, or for a cashier who cannot discount", async () => {
    const existing = data(await call("POST", "orders", { body: { ...orderBody(randomUUID(), { percent: "10" }) } })).order.id as string;
    const taken = await approveNew(existing, { percent: "50" });
    expect(taken.status).toBe(409);

    const cancel = await call("POST", "approvals", { body: { action: "cancel", orderId: randomUUID(), newOrder: true, managerId: member.budi, pin: PIN, reason: "x" } });
    expect(cancel.status).toBe(400);
    // Without the basket the manager saw, there is nothing to bind the percent to.
    const noSubtotal = await approveNew(randomUUID(), { percent: "50", subtotal: undefined });
    expect(noSubtotal.body.error?.details).toMatchObject({ field: "subtotal" });

    // Rina may not discount at all on a new order; no PIN is asked or used for it.
    const before = await db.selectFrom("manager_pin_attempts").select("id").execute();
    const byRina = await approveNew(randomUUID(), { percent: "50" }, { session: rina });
    expect(byRina.status).toBe(403);
    expect(byRina.body.error?.details).toMatchObject({ permission: "order.discount" });
    expect(await db.selectFrom("manager_pin_attempts").select("id").execute()).toHaveLength(before.length);
  });

  it("takes a discount up to the limit with no PIN, and leaves an approval sent with it unused", async () => {
    const id = randomUUID();
    const approval = data(await approveNew(id, { percent: "20" }));
    data(await call("POST", "orders", { body: orderBody(id, { percent: "20" }, { approvalId: approval.approvalId }) }));
    expect(await approvalRow(approval.approvalId)).toMatchObject({ order_id: null, used_at: null });
    expect(await db.selectFrom("order_discounts").select("approval_id").where("order_id", "=", id).executeTakeFirstOrThrow()).toEqual({ approval_id: null });
  });

  it("offline, a holder still acts in their own name and no approval is spent", async () => {
    const id = randomUUID();
    const approval = data(await approveNew(id, { percent: "50" }));
    const pushed = data(
      await call("POST", "sync/push", {
        body: {
          commands: [
            {
              commandId: randomUUID(),
              type: "order.create",
              membershipId: member.budi,
              deviceCreatedAt: later(-1).toISOString(),
              payload: {
                ...orderBody(id, { percent: "50" }, { approvalId: approval.approvalId, items: [{ id: randomUUID(), dishId: croissant, qty: 2, unitPrice: 20_000 }] }),
                offline: { orderSeq: 7, charges: [], roundingAmount: 0, grandTotal: 20_000 },
              },
            },
          ],
        },
      }),
    );
    expect(pushed.results[0]).toMatchObject({ status: "applied" });
    expect(await approvalRow(approval.approvalId)).toMatchObject({ order_id: null, used_at: null });
    expect(await db.selectFrom("order_discounts").select("approval_id").where("order_id", "=", id).executeTakeFirstOrThrow()).toEqual({ approval_id: null });
  });
});
