import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { hashPassword } from "@/server/auth/password";
import { DISCOUNT_NO_PERMISSION_MESSAGE } from "@/server/counter/approvals";
import { registerCounterDevice } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import { repriceOrder } from "@/server/counter/orders";
import { eventShare } from "@/server/counter/voids";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { setOwnPin } from "@/server/staff/pin";

/*
 * Void events (#158): a partial void ("1 dari 3") done twice on one line, waste or return by the
 * cashier's answer after the kitchen ticket (QA round 0b risks 1 and 2), and the per-store discount
 * limit above which a manager's PIN is needed.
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

describe("eventShare", () => {
  it("cuts a total so that the events of one line add up to it exactly", () => {
    const parts = [eventShare(-100, 0, 1, 3), eventShare(-100, 1, 1, 3), eventShare(-100, 2, 1, 3)];
    expect(parts).toEqual([-33, -34, -33]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(-100);
    expect(eventShare(-100, 1, 2, 3)).toBe(-67);
    expect(eventShare(-120_000, 0, 3, 3)).toBe(-120_000);
  });
});

describe.skipIf(!testDatabaseUrl)("void events against PostgreSQL", () => {
  let db: Kysely<DB>;
  const member: Record<string, string> = {};
  const dish: Record<string, string> = {};
  let shot = "";
  let rice = "";
  let deviceToken = "";
  let rina = "";
  let budi = "";

  const call = async (method: string, route: string, opts: { body?: unknown; session?: string; now?: Date } = {}): Promise<Reply> => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken, authorization: `Bearer ${opts.session ?? budi}` };
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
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
  const riceMoves = (orderId: string) =>
    db
      .selectFrom("ingredient_movements")
      .select(["type", "qty_milli", "value", "order_item_id", "void_id"])
      .where("order_id", "=", orderId)
      .where("ingredient_id", "=", rice)
      .orderBy("type")
      .orderBy("order_item_id")
      .execute();
  const sumRice = async (orderId: string) => {
    const rows = await riceMoves(orderId);
    return rows.reduce((acc, row) => ({ qty: acc.qty + Number(row.qty_milli), value: acc.value + Number(row.value) }), { qty: 0, value: 0 });
  };
  const croissantStock = async () =>
    Number((await db.selectFrom("store_stock").select("qty_on_hand").where("store_id", "=", STORE).where("dish_id", "=", dish.croissant).executeTakeFirstOrThrow()).qty_on_hand);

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
    const kasir = await role("Kasir", ["counter.access", "order.create", "shift.manage", "stock.manage"]);
    const manajer = await role("Manajer toko", ["counter.access", "order.create", "shift.manage", "stock.manage", "order.void", "order.cancel", "order.discount"]);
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
    data(await call("POST", "shifts", { body: { id: randomUUID(), openingCash: 0 }, now: later(-180) }));
    data(await call("POST", "stock/movements", { body: { id: randomUUID(), dishId: dish.croissant, type: "stock_in", qty: 50 }, now: later(-170) }));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("voids one of three twice on one line, each its own event, and the shares add up to the sale", async () => {
    const order = await newOrder(true);
    // 3 × (30.000 + 2 × 2.000) + 2 × 20.000 = 142.000
    expect(order.order.subtotal).toBe(142_000);
    expect(await sumRice(order.id)).toEqual({ qty: -300_000, value: -100 });

    const first = data(await call("POST", `orders/${order.id}/void`, { body: { lines: [{ itemId: order.nasi, qty: 1 }], reason: "Tamu batal", wasted: false } }));
    expect(first.order.subtotal).toBe(108_000);
    const second = data(await call("POST", `orders/${order.id}/void`, { body: { lines: [{ itemId: order.nasi, qty: 1 }], reason: "Tamu batal", wasted: false } }));
    expect(second.order.subtotal).toBe(74_000);

    const items = await db.selectFrom("order_items").select(["id", "parent_order_item_id", "depth", "qty", "line_total", "voided_at"]).where("order_id", "=", order.id).execute();
    const kept = items.find((i) => i.id === order.nasi)!;
    expect(kept).toMatchObject({ qty: 1, line_total: "30000", voided_at: null });
    // Each split-off plate is a voided line with its two shots of sambal.
    const copies = items.filter((i) => i.depth === 0 && i.voided_at && i.id !== order.croissant);
    expect(copies.map((c) => c.qty)).toEqual([1, 1]);
    for (const copy of copies) expect(items.find((i) => i.parent_order_item_id === copy.id)).toMatchObject({ qty: 2, line_total: "4000" });
    expect(items.find((i) => i.parent_order_item_id === order.nasi)).toMatchObject({ qty: 2, line_total: "4000", voided_at: null });

    const events = await db.selectFrom("order_item_voids").selectAll().where("order_id", "=", order.id).orderBy("created_at").execute();
    expect(events).toHaveLength(2);
    expect(events.map((e) => [e.source_item_id, e.qty, e.wasted, e.after_kitchen])).toEqual([[order.nasi, 1, false, true], [order.nasi, 1, false, true]]);
    // Each event gave back its own plate: 33 then 34 of Rp100.
    const back = (await riceMoves(order.id)).filter((m) => m.type === "sale_void");
    expect(back.map((m) => [m.qty_milli, m.value]).sort()).toEqual([["100000", "33"], ["100000", "34"]]);
    expect(new Set(back.map((m) => m.void_id))).toEqual(new Set(events.map((e) => e.id)));

    // The last plate, voided whole, takes what is left, so the three add up to the sale exactly.
    data(await call("POST", `orders/${order.id}/void`, { body: { itemIds: [order.nasi], reason: "Tamu batal", wasted: false } }));
    expect(await sumRice(order.id)).toEqual({ qty: 0, value: 0 });
  });

  it("keeps made food out as waste only for 'bahan terbuang', and gives any other reason's stock back", async () => {
    const stock = await croissantStock();
    const wasted = await newOrder(true);
    expect(await croissantStock()).toBe(stock - 2);
    data(await call("POST", `orders/${wasted.id}/void`, { body: { lines: [{ itemId: wasted.nasi, qty: 2 }, { itemId: wasted.croissant, qty: 1 }], reason: "Sudah dibuat", wasted: true } }));
    const moves = await riceMoves(wasted.id);
    expect(moves.filter((m) => m.type === "waste").map((m) => [m.qty_milli, m.value])).toEqual([["-200000", "-67"]]);
    expect(moves.filter((m) => m.type === "sale_void").map((m) => [m.qty_milli, m.value])).toEqual([["200000", "67"]]);
    // Net: the plates are still out, now as waste instead of sale.
    expect(await sumRice(wasted.id)).toEqual({ qty: -300_000, value: -100 });
    // The croissant stays out too, recorded as waste.
    expect(await croissantStock()).toBe(stock - 2);
    const croissantMoves = await db.selectFrom("stock_movements").select(["type", "qty"]).where("dish_id", "=", dish.croissant).where("order_item_id", "is not", null).orderBy("created_at").execute();
    expect(croissantMoves.slice(-2).map((m) => [m.type, Number(m.qty)])).toEqual([["sale_void", 1], ["waste", -1]]);

    const returned = await newOrder(true);
    data(await call("POST", `orders/${returned.id}/cancel`, { body: { reason: "Salah input", wasted: false } }));
    expect(await sumRice(returned.id)).toEqual({ qty: 0, value: 0 });
    expect((await riceMoves(returned.id)).some((m) => m.type === "waste")).toBe(false);
    expect(await croissantStock()).toBe(stock - 2);
  });

  it("cuts a dish promo with the plates voided from its line, and drops it with the line (ADR-044, review of #222)", async () => {
    const order = await newOrder(false);
    const promo = (
      await db
        .insertInto("order_discounts")
        .values({ order_id: order.id, order_item_id: order.nasi, name: "Promo Nasi Goreng", amount: 30_000, applied_by: member.budi })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await repriceOrder(db, order.id);
    const promoAmount = async () => (await db.selectFrom("order_discounts").select("amount").where("id", "=", promo).executeTakeFirst())?.amount;
    const nasiLine = async () => Number((await db.selectFrom("order_items").select("line_total").where("id", "=", order.nasi).executeTakeFirstOrThrow()).line_total);
    const discountTotal = async () => Number((await db.selectFrom("orders").select("discount_total").where("id", "=", order.id).executeTakeFirstOrThrow()).discount_total);

    // One plate of three voided: the promo keeps two thirds, for the two plates that stay.
    data(await call("POST", `orders/${order.id}/void`, { body: { lines: [{ itemId: order.nasi, qty: 1 }], reason: "Tamu batal" } }));
    expect(await promoAmount()).toBe("20000");
    expect(await discountTotal()).toBe(Math.min(20_000, await nasiLine()));
    // A second plate: one plate stays, with a third of the promo.
    data(await call("POST", `orders/${order.id}/void`, { body: { lines: [{ itemId: order.nasi, qty: 1 }], reason: "Tamu batal" } }));
    expect(await promoAmount()).toBe("10000");
    expect(await discountTotal()).toBe(Math.min(10_000, await nasiLine()));
    // The last plate, voided whole, takes the promo with it.
    data(await call("POST", `orders/${order.id}/void`, { body: { itemIds: [order.nasi], reason: "Tamu batal" } }));
    expect(await promoAmount()).toBeUndefined();
    expect(await discountTotal()).toBe(0);
  });

  it("keeps a dish promo on an order that a void of every item or a cancel ends, so its kept totals add up on the reprint (review 5565726091)", async () => {
    const addsUp = (o: { subtotal: number; discountTotal: number; grandTotal: number; discounts: { amount: number }[]; charges: { amount: number; isInclusive: boolean }[] }) => {
      expect(o.discounts.reduce((sum, d) => sum + d.amount, 0)).toBe(o.discountTotal);
      const onTop = o.charges.filter((c) => !c.isInclusive).reduce((sum, c) => sum + c.amount, 0);
      expect(o.subtotal - o.discountTotal + onTop).toBe(o.grandTotal);
    };
    for (const end of ["void", "cancel"] as const) {
      const order = await newOrder(false);
      await db.insertInto("order_discounts").values({ order_id: order.id, order_item_id: order.nasi, name: "Promo Nasi Goreng", amount: 30_000, applied_by: member.budi }).execute();
      await repriceOrder(db, order.id);
      // A plate goes first: the promo is cut to two thirds and the order repriced with it.
      data(await call("POST", `orders/${order.id}/void`, { body: { lines: [{ itemId: order.nasi, qty: 1 }], reason: "Tamu batal" } }));
      const ended =
        end === "void"
          ? data(await call("POST", `orders/${order.id}/void`, { body: { lines: [{ itemId: order.nasi, qty: 2 }, { itemId: order.croissant, qty: 2 }], reason: "Tamu batal" } })).order
          : data(await call("POST", `orders/${order.id}/cancel`, { body: { reason: "Tamu pergi" } }));
      expect(ended).toMatchObject({ status: "cancelled", discountTotal: 20_000 });
      expect(ended.discounts).toEqual([expect.objectContaining({ name: "Promo Nasi Goreng", amount: 20_000 })]);
      addsUp(ended);
    }
  });

  it("asks 'sudah dibuat?' per line on a cancel: made food goes to waste, queued food comes back (review of #222)", async () => {
    const stock = await croissantStock();
    const order = await newOrder(true);
    expect(await croissantStock()).toBe(stock - 2);
    // The nasi goreng was cooked; the croissants were still waiting.
    data(await call("POST", `orders/${order.id}/cancel`, { body: { reason: "Tamu pergi", lines: [{ itemId: order.nasi, wasted: true }, { itemId: order.croissant, wasted: false }] } }));
    const events = await db.selectFrom("order_item_voids").select(["order_item_id", "wasted"]).where("order_id", "=", order.id).execute();
    expect(new Map(events.map((e) => [e.order_item_id, e.wasted]))).toEqual(new Map([[order.nasi, true], [order.croissant, false]]));
    // The rice stays out as waste; the croissants are back on the shelf.
    expect((await riceMoves(order.id)).filter((m) => m.type === "waste").map((m) => m.qty_milli)).toEqual(["-300000"]);
    expect(await croissantStock()).toBe(stock);
  });

  it("gives the food back when an older app sends no answer after the kitchen ticket (review of #222)", async () => {
    // The body Counter sent before #158: { itemIds, reason }, on a line whose ticket printed.
    const stock = await croissantStock();
    const sent = await newOrder(true);
    data(await call("POST", `orders/${sent.id}/void`, { body: { itemIds: [sent.croissant], reason: "Tamu batal" } }));
    expect(await croissantStock()).toBe(stock);
    data(await call("POST", `orders/${sent.id}/cancel`, { body: { reason: "Tamu batal" } }));
    expect(await sumRice(sent.id)).toEqual({ qty: 0, value: 0 });
    const answered = await db.selectFrom("order_item_voids").select(["wasted", "after_kitchen"]).where("order_id", "=", sent.id).execute();
    expect(answered).toEqual([{ wasted: false, after_kitchen: true }, { wasted: false, after_kitchen: true }]);
    // A cancel with an answer for one line only: the rest come back.
    const mixed = await newOrder(true);
    data(await call("POST", `orders/${mixed.id}/cancel`, { body: { reason: "Tamu pergi", lines: [{ itemId: mixed.nasi, wasted: true }] } }));
    const mixedEvents = await db.selectFrom("order_item_voids").select(["order_item_id", "wasted"]).where("order_id", "=", mixed.id).execute();
    expect(new Map(mixedEvents.map((e) => [e.order_item_id, e.wasted]))).toEqual(new Map([[mixed.nasi, true], [mixed.croissant, false]]));

    // Before the kitchen the food was not made, whatever is sent: everything comes back.
    const fresh = await newOrder(false);
    data(await call("POST", `orders/${fresh.id}/cancel`, { body: { reason: "Tamu batal", wasted: true } }));
    expect(await sumRice(fresh.id)).toEqual({ qty: 0, value: 0 });
    const events = await db.selectFrom("order_item_voids").select(["wasted", "after_kitchen"]).where("order_id", "=", fresh.id).execute();
    expect(events).toEqual([{ wasted: false, after_kitchen: false }, { wasted: false, after_kitchen: false }]);
  });

  it("records when nobody answered 'sudah dibuat?', apart from a real 'not made' (0060, review of #222)", async () => {
    const answers = async (orderId: string) =>
      new Map(
        (await db.selectFrom("order_item_voids").select(["order_item_id", "wasted", "answer_defaulted"]).where("order_id", "=", orderId).execute()).map((e) => [
          e.order_item_id,
          { wasted: e.wasted, defaulted: e.answer_defaulted },
        ]),
      );
    // An older app's body after the ticket: defaulted to "not made", and the row says so.
    const old = await newOrder(true);
    data(await call("POST", `orders/${old.id}/void`, { body: { itemIds: [old.croissant], reason: "Tamu batal" } }));
    expect((await answers(old.id)).get(old.croissant)).toEqual({ wasted: false, defaulted: true });
    // The cashier said "not made" in the body: a real answer.
    const said = await newOrder(true);
    data(await call("POST", `orders/${said.id}/void`, { body: { itemIds: [said.croissant], reason: "Tamu batal", wasted: false } }));
    expect((await answers(said.id)).get(said.croissant)).toEqual({ wasted: false, defaulted: false });
    // A cancel answering one line only: that line is answered, the other was defaulted.
    const mixed = await newOrder(true);
    data(await call("POST", `orders/${mixed.id}/cancel`, { body: { reason: "Tamu pergi", lines: [{ itemId: mixed.nasi, wasted: false }] } }));
    expect(await answers(mixed.id)).toEqual(
      new Map([
        [mixed.nasi, { wasted: false, defaulted: false }],
        [mixed.croissant, { wasted: false, defaulted: true }],
      ]),
    );
    // The body's answer covers every line.
    const body = await newOrder(true);
    data(await call("POST", `orders/${body.id}/cancel`, { body: { reason: "Tamu pergi", wasted: true } }));
    expect([...(await answers(body.id)).values()]).toEqual([{ wasted: true, defaulted: false }, { wasted: true, defaulted: false }]);
    // Before the kitchen ticket there is no question to answer.
    const fresh = await newOrder(false);
    data(await call("POST", `orders/${fresh.id}/cancel`, { body: { reason: "Tamu batal" } }));
    expect([...(await answers(fresh.id)).values()]).toEqual([{ wasted: false, defaulted: false }, { wasted: false, defaulted: false }]);
  });

  it("refuses to void more than the line has, a customization, or the same line twice in one go", async () => {
    const order = await newOrder(false);
    expect((await call("POST", `orders/${order.id}/void`, { body: { lines: [{ itemId: order.nasi, qty: 4 }], reason: "x" } })).body.error?.message).toContain("tinggal 3");
    const option = order.order.items[0].options[0].id;
    expect((await call("POST", `orders/${order.id}/void`, { body: { lines: [{ itemId: option, qty: 1 }], reason: "x" } })).status).toBe(422);
    const twice = await call("POST", `orders/${order.id}/void`, { body: { lines: [{ itemId: order.nasi, qty: 1 }], itemIds: [order.nasi], reason: "x" } });
    expect(twice.status).toBe(400);
  });

  it("binds a partial-void approval to its quantity", async () => {
    const order = await newOrder(true);
    const approval = data(
      await call("POST", "approvals", { session: rina, body: { action: "void", orderId: order.id, managerId: member.budi, pin: PIN, reason: "Tamu batal", lines: [{ itemId: order.nasi, qty: 1 }] } }),
    );
    const two = await call("POST", `orders/${order.id}/void`, { session: rina, body: { lines: [{ itemId: order.nasi, qty: 2 }], reason: "Tamu batal", wasted: false, approvalId: approval.approvalId } });
    expect(two.body.error?.details).toMatchObject({ reason: "approval_mismatch" });
    const one = data(await call("POST", `orders/${order.id}/void`, { session: rina, body: { lines: [{ itemId: order.nasi, qty: 1 }], reason: "Tamu batal", wasted: false, approvalId: approval.approvalId } }));
    expect(one.order.items.find((i: { id: string }) => i.id === order.nasi).qty).toBe(2);
    const event = await db.selectFrom("order_item_voids").select(["approval_id", "voided_by"]).where("order_id", "=", order.id).executeTakeFirstOrThrow();
    expect(event).toEqual({ approval_id: approval.approvalId, voided_by: member.rina });
  });

  describe("manual discount limit", () => {
    const discount = (orderId: string, body: Record<string, unknown>, now?: Date) =>
      call("POST", `orders/${orderId}/discounts`, { body: { id: randomUUID(), reason: "Pelanggan tetap", ...body }, now });

    it("asks a holder of order.discount for a PIN above 20% of the subtotal, counting every manual discount", async () => {
      const order = await newOrder(false);
      // 20% of 142.000 is 28.400: up to that, no PIN.
      data(await discount(order.id, { amount: 20_000 }));
      const over = await discount(order.id, { amount: 10_000 });
      expect(over.status).toBe(403);
      expect(over.body.error).toMatchObject({ message: "Diskon di atas 20% dari subtotal perlu PIN manajer.", details: { reason: "approval_required", limitPercent: 20 } });
      const approval = data(await call("POST", "approvals", { body: { action: "discount", orderId: order.id, managerId: member.budi, pin: PIN, reason: "Pelanggan tetap", amount: 10_000 } }));
      data(await discount(order.id, { amount: 10_000, approvalId: approval.approvalId }));
    });

    it("tells a cashier without order.discount that every discount needs a PIN, not only one above the limit (QA round 1)", async () => {
      const order = await newOrder(false);
      for (const body of [{ amount: 1_000 }, { percent: "20" }, { percent: "25" }]) {
        const asked = await call("POST", `orders/${order.id}/discounts`, { session: rina, body: { id: randomUUID(), reason: "Pelanggan tetap", ...body } });
        expect(asked.status).toBe(403);
        expect(asked.body.error).toMatchObject({ message: DISCOUNT_NO_PERMISSION_MESSAGE, details: { reason: "approval_required", action: "discount" } });
      }
    });

    it("follows the store's own setting: 'selalu' asks for every discount, 'tidak pernah' for none", async () => {
      await db.insertInto("store_settings").values({ store_id: STORE, discount_pin_over_percent: 0 }).onConflict((oc) => oc.column("store_id").doUpdateSet({ discount_pin_over_percent: 0 })).execute();
      const always = await newOrder(false);
      expect((await discount(always.id, { amount: 1_000 })).body.error?.message).toBe("Setiap diskon manual di cabang ini perlu PIN manajer.");

      await db.updateTable("store_settings").set({ discount_pin_over_percent: 100 }).where("store_id", "=", STORE).execute();
      const never = await newOrder(false);
      data(await discount(never.id, { percent: "90" }));
      await db.updateTable("store_settings").set({ discount_pin_over_percent: null }).where("store_id", "=", STORE).execute();
    });

    it("refuses an over-limit discount typed into a new order, and lets a holder act offline in their own name", async () => {
      const refused = await call("POST", "orders", {
        body: { id: randomUUID(), channel: "takeaway", items: [{ id: randomUUID(), dishId: dish.croissant, qty: 1 }], discounts: [{ id: randomUUID(), percent: "50", reason: "Teman" }] },
      });
      expect(refused.status).toBe(403);
      expect(refused.body.error?.details).toMatchObject({ reason: "approval_required", limitPercent: 20 });

      const order = await newOrder(false);
      const pushed = data(
        await call("POST", "sync/push", {
          body: {
            commands: [
              {
                commandId: randomUUID(),
                type: "order.discount",
                membershipId: member.budi,
                deviceCreatedAt: later(-1).toISOString(),
                payload: { orderId: order.id, id: randomUUID(), percent: "50", reason: "Teman" },
              },
            ],
          },
        }),
      );
      expect(pushed.results[0].status).toBe("applied");
    });
  });
});
