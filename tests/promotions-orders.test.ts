import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, type Insertable } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nostroMenuGroups } from "@/lib/catalog/fixture";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { GuestOrderError, parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { loadLivePromotions, loadPromotionRules, loadPromotionUsage } = await import("@/server/promotions/runtime");
const { loadMenuSnapshot } = await import("@/server/order/menu");
type GuestItemInput = import("@/server/order/place").GuestItemInput;

/*
 * Promotions in Servana Order against PostgreSQL (ADR-044), on Nostro's menu from the dev seed with
 * PB1 10% on the running total, service 5% on dine in and totals rounded to Rp100.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OTHER_MERCHANT = "4e0d0000-0000-4000-8000-0000000000b2";
const OTHER_STORE = "4e0d0000-0000-4000-8000-0000000001b2";
// Saturday 12:00 in Jakarta.
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const OTHER_TAKEAWAY = { kind: "store", storeCode: "KMG", channel: "takeaway" } as const;

describe.skipIf(!testDatabaseUrl)("promotions on guest orders against PostgreSQL", () => {
  let db: Kysely<DB>;
  const dish: Record<string, string> = {};
  const category: Record<string, string> = {};
  let otherDish = "";

  const item = (name: string, qty = 1): GuestItemInput => ({ dishId: dish[name], qty, note: null, options: [] });
  const quote = (items: GuestItemInput[], at = NOON, customerPhone: string | null = null) =>
    quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items, customerPhone }, at);
  const place = (items: GuestItemInput[], expectedGrandTotal: number, at = NOON, customerPhone?: string) =>
    placeGuestOrder(
      db,
      "nostro-cafe",
      TAKEAWAY,
      parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items, expectedGrandTotal, customerPhone }),
      at,
    );
  const errorOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof GuestOrderError) return error;
      throw error;
    }
    throw new Error("expected a GuestOrderError");
  };

  async function promo(
    values: Partial<Insertable<DB["promotions"]>>,
    targets: { dishes?: string[]; categories?: string[] } = {},
    merchantId = MERCHANT,
  ): Promise<string> {
    const row = await db
      .insertInto("promotions")
      .values({ merchant_id: merchantId, name: "Promo", type: "percent", value: 10, kind: "bill_discount", ...values })
      .returning("id")
      .executeTakeFirstOrThrow();
    const rows = [
      ...(targets.dishes ?? []).map((id) => ({ promotion_id: row.id, merchant_id: merchantId, dish_id: id, category_id: null })),
      ...(targets.categories ?? []).map((id) => ({ promotion_id: row.id, merchant_id: merchantId, dish_id: null, category_id: id })),
    ];
    if (rows.length) await db.insertInto("promotion_targets").values(rows).execute();
    return row.id;
  }

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    for (const [groupIndex, group] of nostroMenuGroups.entries()) {
      const name = group.section === "Foods" || group.section === "Pastries & Cakes" ? group.category : `${group.section.replace(" Drinks", "")} · ${group.category}`;
      const cat = await db.insertInto("categories").values({ merchant_id: MERCHANT, name, sort_order: groupIndex }).returning("id").executeTakeFirstOrThrow();
      category[name] = cat.id;
      for (const [itemIndex, [plu, dishName, price]] of group.items.entries()) {
        const row = await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: dishName, base_price: price, plu }).returning("id").executeTakeFirstOrThrow();
        dish[dishName] ??= row.id;
        await db.insertInto("category_dishes").values({ category_id: cat.id, dish_id: row.id, sort_order: itemIndex }).execute();
      }
    }
    await db
      .insertInto("charge_rules")
      .values([
        { merchant_id: MERCHANT, type: "service", code: "service", name: "Service 5%", sequence: 1, base: "subtotal", rate: "5.000", channels: ["dine_in"] },
        { merchant_id: MERCHANT, type: "tax", code: "pb1", name: "PB1 10%", sequence: 2, base: "running_total", rate: "10.000" },
      ])
      .execute();
    await db.insertInto("merchant_rounding").values({ merchant_id: MERCHANT, mode: "nearest_100" }).execute();
    await db
      .insertInto("store_hours")
      .values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" })))
      .execute();

    // A second merchant with its own store and dish, to prove promos never cross merchants.
    await db.insertInto("merchants").values({ id: OTHER_MERCHANT, name: "Kopi Lain", slug: "kopi-lain" }).execute();
    await db.insertInto("merchant_settings").values({ merchant_id: OTHER_MERCHANT }).execute();
    await db.insertInto("stores").values({ id: OTHER_STORE, merchant_id: OTHER_MERCHANT, code: "KMG", name: "Kopi Lain Kemang" }).execute();
    await db.insertInto("store_channels").values({ store_id: OTHER_STORE, channel: "takeaway", payment_timing: "pay_at_counter" }).execute();
    await db
      .insertInto("store_hours")
      .values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: OTHER_STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" })))
      .execute();
    const otherCategory = await db.insertInto("categories").values({ merchant_id: OTHER_MERCHANT, name: "Kopi" }).returning("id").executeTakeFirstOrThrow();
    otherDish = (await db.insertInto("dishes").values({ merchant_id: OTHER_MERCHANT, name: "Kopi Tubruk", base_price: 15_000 }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("category_dishes").values({ category_id: otherCategory.id, dish_id: otherDish }).execute();
  });

  beforeEach(async () => {
    await db.deleteFrom("order_discounts").execute();
    await db.deleteFrom("promotion_targets").execute();
    await db.deleteFrom("promotion_stores").execute();
    await db.deleteFrom("promotions").execute();
    await db.updateTable("stores").set({ timezone: "Asia/Jakarta" }).where("id", "=", STORE).execute();
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter", min_order_amount: 0, is_enabled: true }).where("store_id", "=", STORE).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("prices a special price and a bill discount before PB1, and records them on the order", async () => {
    const special = await promo(
      { name: "Kopi Susu 15rb", kind: "special_price", type: "fixed_price", value: 15_000 },
      { dishes: [dish["Kopi Susu Gula Aren"]] },
    );
    const bill = await promo({ name: "Hemat 10%", value: 10, max_discount: 5_000, min_spend: 70_000 });
    const items = [item("Kopi Susu Gula Aren", 2), item("Almond Chocolate Croissant")];

    const priced = await quote(items);
    // 2 × 20.000 + 34.000 = 74.000; special price saves 10.000; 10% of the remaining 64.000 = 6.400, capped at 5.000.
    expect(priced).toMatchObject({
      subtotal: 74_000,
      discounts: [
        { name: "Kopi Susu 15rb", amount: 10_000 },
        { name: "Hemat 10%", amount: 5_000 },
      ],
      discountTotal: 15_000,
      // PB1 10% on 59.000.
      charges: [{ name: "PB1 10%", amount: 5_900, isInclusive: false }],
      grandTotal: 64_900,
    });

    const { order } = await place(items, priced.grandTotal);
    expect(order).toMatchObject({ subtotal: 74_000, discountTotal: 15_000, grandTotal: 64_900 });
    expect(order.discounts).toEqual(
      expect.arrayContaining([
        { name: "Kopi Susu 15rb", amount: 10_000 },
        { name: "Hemat 10%", amount: 5_000 },
      ]),
    );
    const rows = await db
      .selectFrom("order_discounts as d")
      .innerJoin("order_items as i", "i.id", "d.order_item_id")
      .select(["d.promotion_id", "d.amount", "i.name_snapshot", "d.promotion_snapshot"])
      .where("d.order_id", "=", order.id)
      .execute();
    expect(rows).toEqual([expect.objectContaining({ promotion_id: special, amount: "10000", name_snapshot: "Kopi Susu Gula Aren" })]);
    expect(rows[0].promotion_snapshot).toMatchObject({ kind: "special_price", value: 15_000, name: "Kopi Susu 15rb" });
    const billRow = await db.selectFrom("order_discounts").selectAll().where("order_id", "=", order.id).where("promotion_id", "=", bill).executeTakeFirstOrThrow();
    expect(billRow).toMatchObject({ order_item_id: null, amount: "5000" });
  });

  it("badges on the menu only what checkout charges: a special price, a named promo, nothing for a used-up quota", async () => {
    await promo({ name: "Kopi Susu 15rb", kind: "special_price", type: "fixed_price", value: 15_000 }, { dishes: [dish["Kopi Susu Gula Aren"]] });
    // A dish discount behind a minimum spend has no fixed price per portion: named, without a price.
    await promo({ name: "Croissant 20%", kind: "dish_discount", value: 20, min_spend: 100_000 }, { dishes: [dish["Almond Chocolate Croissant"]] });
    const used = await promo({ name: "Habis", kind: "special_price", type: "fixed_price", value: 1_000, usage_limit: 1 }, { dishes: [dish["Hot Americano"]] });
    await promo({ name: "Mati", kind: "special_price", type: "fixed_price", value: 1_000, is_active: false }, { dishes: [dish["Hot Americano"]] });
    // A bill discount is not a dish's promo.
    await promo({ name: "Hemat 10%", value: 10 });
    const americano = [item("Hot Americano")];
    const { order } = await place(americano, (await quote(americano)).grandTotal);
    expect(await db.selectFrom("order_discounts").select("promotion_id").where("order_id", "=", order.id).where("promotion_id", "=", used).execute()).toHaveLength(1);

    const menu = await loadMenuSnapshot(db, MERCHANT, STORE, "takeaway", NOON, await loadLivePromotions(db, MERCHANT));
    const promoOf = (name: string) => menu.menuItems.find((menuItem) => menuItem.id === dish[name])?.promo;
    expect(promoOf("Kopi Susu Gula Aren")).toEqual({ name: "Kopi Susu 15rb", priceRupiah: 15_000 });
    expect(promoOf("Almond Chocolate Croissant")).toEqual({ name: "Croissant 20%", priceRupiah: null });
    expect(promoOf("Hot Americano")).toBeUndefined();
    // The badge's price is what a guest pays for one portion, before the bill discount.
    const kopi = await quote([item("Kopi Susu Gula Aren")]);
    expect(kopi.discounts[0]).toEqual({ name: "Kopi Susu 15rb", amount: kopi.subtotal - 15_000 });
    // Another merchant's menu never sees them.
    const other = await loadMenuSnapshot(db, OTHER_MERCHANT, OTHER_STORE, "takeaway", NOON, await loadLivePromotions(db, OTHER_MERCHANT));
    expect(other.menuItems.map((menuItem) => menuItem.promo)).toEqual([undefined]);
  });

  it("refuses the order with the new total when the promo ended between quote and placement", async () => {
    await promo({ name: "Makan siang", type: "amount", value: 10_000, time_start: "11:00", time_end: "14:00" });
    const items = [item("Chicken Sambal Matah", 2)];
    const before = await quote(items, new Date("2026-09-26T13:59:00+07:00"));
    expect(before.discountTotal).toBe(10_000);

    const ordersBefore = await db.selectFrom("orders").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    const error = await errorOf(place(items, before.grandTotal, new Date("2026-09-26T14:00:00+07:00")));
    expect(error.code).toBe("price_changed");
    expect(error.details).toMatchObject({ discounts: [], discountTotal: 0, grandTotal: 66_000 });
    const ordersAfter = await db.selectFrom("orders").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    expect(ordersAfter.n).toBe(ordersBefore.n);
  });

  it("gives the last use of a quota to one of two guests checking out together", async () => {
    const id = await promo({ name: "50 pertama", type: "amount", value: 5_000, usage_limit: 1 });
    const items = [item("Chicken Sambal Matah")];
    const priced = await quote(items);
    expect(priced.discountTotal).toBe(5_000);

    const results = await Promise.allSettled([place(items, priced.grandTotal), place(items, priced.grandTotal)]);
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0].reason).toBeInstanceOf(GuestOrderError);
    expect(lost[0].reason.code).toBe("price_changed");
    expect(lost[0].reason.details).toMatchObject({ discountTotal: 0, grandTotal: 33_000 });
    expect((await loadPromotionUsage(db, MERCHANT, [id], null)).get(id)).toEqual({ total: 1, guest: 0 });

    // The second guest orders at the new total, without the promo.
    const { order } = await place(items, 33_000);
    expect(order.discounts).toEqual([]);
  });

  it("frees a use again when its order is cancelled or its payment expires", async () => {
    const id = await promo({ name: "Sekali", type: "amount", value: 5_000, usage_limit: 1 });
    const items = [item("Chicken Sambal Matah")];
    const { order } = await place(items, 27_500);
    expect((await quote(items)).discountTotal).toBe(0);
    for (const status of ["cancelled", "expired"]) {
      await db.updateTable("orders").set({ status }).where("id", "=", order.id).execute();
      expect((await quote(items)).discountTotal).toBe(5_000);
    }
    // An order priced again (a new payment for the same order) does not count its own use.
    await db.updateTable("orders").set({ status: "pending_payment" }).where("id", "=", order.id).execute();
    expect((await loadPromotionUsage(db, MERCHANT, [id], null, order.id)).get(id)).toBeUndefined();
    expect((await loadPromotionUsage(db, MERCHANT, [id], null)).get(id)).toEqual({ total: 1, guest: 0 });
  });

  it("limits a promo per guest by phone, also when the same guest checks out twice at once", async () => {
    await promo({ name: "Sekali per tamu", type: "amount", value: 5_000, per_customer_limit: 1 });
    const items = [item("Chicken Sambal Matah")];
    // Without a phone the limit cannot be counted, so the promo is not offered.
    expect((await quote(items)).discountTotal).toBe(0);
    expect((await quote(items, NOON, "+6281234567001")).discountTotal).toBe(5_000);

    const twice = await Promise.allSettled([place(items, 27_500, NOON, "081234567001"), place(items, 27_500, NOON, "081234567001")]);
    expect(twice.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await quote(items, NOON, "+6281234567001")).discountTotal).toBe(0);
    // Another guest still gets it.
    expect((await quote(items, NOON, "+6281234567002")).discountTotal).toBe(5_000);
  });

  it("gives a member-only promo only to a phone that belongs to an active member", async () => {
    await promo({ name: "Member 20%", value: 20, member_only: true });
    const member = await db.insertInto("crm_customers").values({ merchant_id: MERCHANT, full_name: "Rina" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("crm_identities").values({ merchant_id: MERCHANT, customer_id: member.id, kind: "phone", value: "+6281234567890" }).execute();
    const items = [item("Chicken Sambal Matah")];
    // A quote is the same for a member, a stranger and no phone: it names the member promo and leaves it
    // out of the total, so asking for prices never tells whether a phone is a member's.
    const asMember = await quote(items, NOON, "+6281234567890");
    const asStranger = await quote(items, NOON, "+6281234567891");
    expect(asMember).toEqual(asStranger);
    expect(asMember).toEqual(await quote(items));
    expect(asMember).toMatchObject({ discountTotal: 0, memberPromotions: ["Member 20%"] });

    // Placement checks the phone: the member pays 6.000 less than the total they were shown.
    const { order: memberOrder } = await place(items, asMember.grandTotal, NOON, "+6281234567890");
    expect(memberOrder).toMatchObject({ discountTotal: 6_000, grandTotal: asMember.grandTotal - 6_600, discounts: [{ name: "Member 20%", amount: 6_000 }] });
    const { order: strangerOrder } = await place(items, asStranger.grandTotal, NOON, "+6281234567891");
    expect(strangerOrder).toMatchObject({ discountTotal: 0, grandTotal: asStranger.grandTotal });

    // A wrong total is refused with the total any guest sees, not the member's.
    const refused = await errorOf(place(items, 1, NOON, "+6281234567890"));
    expect(refused).toMatchObject({ code: "price_changed", details: { grandTotal: asMember.grandTotal, discountTotal: 0 } });

    // A member of another merchant is not this merchant's member.
    const elsewhere = await db.insertInto("crm_customers").values({ merchant_id: OTHER_MERCHANT, full_name: "Dewi" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("crm_identities").values({ merchant_id: OTHER_MERCHANT, customer_id: elsewhere.id, kind: "phone", value: "+6281234567892" }).execute();
    const { order: foreign } = await place(items, asMember.grandTotal, NOON, "+6281234567892");
    expect(foreign.discountTotal).toBe(0);
  });

  it("prices one phone only so often", async () => {
    const items = [item("Chicken Sambal Matah")];
    for (let i = 0; i < 20; i += 1) await quote(items, NOON, "+6281299990000");
    expect(await errorOf(quote(items, NOON, "+6281299990000"))).toMatchObject({ code: "rate_limited" });
    // Another phone, and no phone at all, are not held up by it.
    await expect(quote(items, NOON, "+6281299990001")).resolves.toMatchObject({ discountTotal: 0 });
    await expect(quote(items, NOON)).resolves.toMatchObject({ discountTotal: 0 });
  });

  it("applies buy X get Y and a free dish on Nostro's menu, at the minimum exactly", async () => {
    await promo(
      { name: "Beli 2 gratis 1", kind: "buy_x_get_y", type: "percent", value: 100, buy_qty: 2, get_qty: 1 },
      { categories: [category["Cold · Specialties"]] },
    );
    await promo({ name: "Gratis croissant", kind: "free_item", type: "free_item", value: 1, reward_dish_id: dish["Almond Chocolate Croissant"], min_spend: 60_000 });
    // Three Kopi Susu (20.000 each, one free) and 60.000 of Chicken Sambal Matah: the croissant is free too.
    const priced = await quote([item("Kopi Susu Gula Aren", 3), item("Chicken Sambal Matah", 2), item("Almond Chocolate Croissant")]);
    expect(priced.discounts).toEqual([
      { name: "Gratis croissant", amount: 34_000 },
      { name: "Beli 2 gratis 1", amount: 20_000 },
    ]);
    // Without the coffees the rest is 60.000: still exactly the minimum.
    expect((await quote([item("Chicken Sambal Matah", 2), item("Almond Chocolate Croissant")])).discountTotal).toBe(34_000);
    expect((await quote([item("Chicken Sambal Matah"), item("Kopi Susu Gula Aren", 1), item("Almond Chocolate Croissant")])).discountTotal).toBe(0);
  });

  it("reads days and times in the store's own timezone", async () => {
    await promo({ name: "Pagi", type: "amount", value: 3_000, time_start: "07:00", time_end: "10:00", days_of_week: [6] });
    const items = [item("Chicken Sambal Matah")];
    // 09:30 WIB on Saturday is 10:30 WITA.
    const at = new Date("2026-09-26T09:30:00+07:00");
    expect((await quote(items, at)).discountTotal).toBe(3_000);
    await db.updateTable("stores").set({ timezone: "Asia/Makassar" }).where("id", "=", STORE).execute();
    expect((await quote(items, at)).discountTotal).toBe(0);
    // 06:30 WIB is 07:30 WITA: on in the WITA store only.
    expect((await quote(items, new Date("2026-09-26T06:30:00+07:00"))).discountTotal).toBe(3_000);
  });

  it("runs a promo only at its stores and never across merchants", async () => {
    const elsewhere = await promo({ name: "Hanya Kemang", value: 50 }, {}, OTHER_MERCHANT);
    await db.insertInto("promotion_stores").values({ promotion_id: elsewhere, store_id: OTHER_STORE }).execute();
    const items = [item("Chicken Sambal Matah")];
    expect((await quote(items)).discountTotal).toBe(0);
    expect((await loadPromotionRules(db, MERCHANT, { activeOnly: true })).map((r) => r.id)).toEqual([]);

    const other = await quoteGuestOrder(db, "kopi-lain", OTHER_TAKEAWAY, { channel: "takeaway", items: [{ dishId: otherDish, qty: 2, note: null, options: [] }] }, NOON);
    expect(other).toMatchObject({ subtotal: 30_000, discountTotal: 15_000 });

    // A Nostro promo limited to a store it does not have is not applied at Tebet.
    const tebetOnly = await promo({ name: "Bukan Tebet", type: "amount", value: 2_000 });
    await db.insertInto("promotion_stores").values({ promotion_id: tebetOnly, store_id: OTHER_STORE }).execute();
    expect((await quote(items)).discountTotal).toBe(0);
  });

  it("keeps a promo's discount on its line when Counter voids another line, and drops it with its own line", async () => {
    const { repriceOrder } = await import("@/server/counter/orders");
    await promo({ name: "Kopi Susu 15rb", kind: "special_price", type: "fixed_price", value: 15_000 }, { dishes: [dish["Kopi Susu Gula Aren"]] });
    const items = [item("Kopi Susu Gula Aren", 2), item("Chicken Sambal Matah")];
    const priced = await quote(items);
    const { order } = await place(items, priced.grandTotal);
    const lines = await db.selectFrom("order_items").select(["id", "name_snapshot"]).where("order_id", "=", order.id).execute();
    const cashier = await db.insertInto("users").values({ email: `kasir-${randomUUID()}@nostro.test`, full_name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: cashier.id, merchant_id: MERCHANT, role_id: "4e0d0000-0000-4000-8000-000000000201", status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const void_ = async (name: string) => {
      await db.updateTable("order_items").set({ voided_at: new Date(), voided_by: membership.id, void_reason: "Salah input" }).where("id", "=", lines.find((l) => l.name_snapshot === name)!.id).execute();
      await repriceOrder(db, order.id);
      return db.selectFrom("orders").select(["discount_total", "grand_total"]).where("id", "=", order.id).executeTakeFirstOrThrow();
    };
    expect(await void_("Chicken Sambal Matah")).toEqual({ discount_total: "10000", grand_total: "33000" });
    expect(await void_("Kopi Susu Gula Aren")).toEqual({ discount_total: "0", grand_total: "0" });
  });
});
