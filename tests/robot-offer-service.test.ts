import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { offerForWeb, recordOfferEvent, subjectHash } = await import("@/server/robot/offer-service");
const { saveOfferRules, saveWebSwitches } = await import("@/server/robot/settings");

/* Kak Servi offer engine v1 (ROB-05a, ADR-107). Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test */
describe("the key of the offer log", () => {
  const long = "k".repeat(32);
  it("needs CRM_UNSUBSCRIBE_SECRET of 32 characters or more, except in the automated tests", () => {
    expect(subjectHash("web", "m1", "s1", { CRM_UNSUBSCRIBE_SECRET: long, NODE_ENV: "production" })).toMatch(/^[0-9a-f]{64}$/);
    for (const CRM_UNSUBSCRIBE_SECRET of [undefined, "", "   ", "k".repeat(31)]) {
      expect(subjectHash("web", "m1", "s1", { CRM_UNSUBSCRIBE_SECRET, NODE_ENV: "production" })).toBeNull();
      expect(subjectHash("web", "m1", "s1", { CRM_UNSUBSCRIBE_SECRET })).toBeNull();
    }
    expect(subjectHash("web", "m1", "s1", { NODE_ENV: "test" })).toMatch(/^[0-9a-f]{64}$/);
    // A real secret wins over the test key.
    expect(subjectHash("web", "m1", "s1", { CRM_UNSUBSCRIBE_SECRET: long, NODE_ENV: "test" })).not.toBe(subjectHash("web", "m1", "s1", { NODE_ENV: "test" }));
  });
});

describe.skipIf(!testDatabaseUrl)("Kak Servi offers against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const now = new Date("2026-11-07T03:00:00Z"); // 10:00 in Jakarta
  const session = "0a1b2c3d-0000-4000-8000-00000000aaaa";
  const cat = (m: Menu, name: string) => m.dishes[name]!.categoryId;
  const ask = (m: Menu, over: Partial<Parameters<typeof offerForWeb>[1]> = {}) =>
    offerForWeb(db, { merchantId: m.merchantId, storeId: m.storeIds[0]!, channel: "dine_in", sessionId: randomUUID(), cartDishIds: [m.dishes["Nasi Ayam Sambal Matah"]!.id], shown: [], stopped: false, notFit: [], lang: "id", now, ...over });

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "offers-a");
    b = await seedMerchant(db, "offers-b");
    await db.insertInto("pairing_rules").values({ merchant_id: a.merchantId, when_category_id: cat(a, "Nasi Ayam Sambal Matah"), suggest_category_ids: [cat(a, "Matcha Latte")] }).execute();
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("offers nothing while the level is off, and nothing on a branch whose chat is off", async () => {
    expect(await ask(a)).toBeNull();
    await saveOfferRules(db, a.merchantId, "soft", []);
    expect(await ask(a)).toBeNull();
    await saveWebSwitches(db, a.merchantId, new Set(a.storeIds), new Set());
    expect(await ask(a)).not.toBeNull();
    await saveWebSwitches(db, a.merchantId, new Set([a.storeIds[1]!]), new Set());
    expect(await ask(a)).toBeNull();
    await saveWebSwitches(db, a.merchantId, new Set(a.storeIds), new Set());
  });

  it("offers a pairing dish with its price from the database, text from the template, and logs it as shown with a hashed session", async () => {
    const offer = await ask(a, { sessionId: session });
    expect(offer).toMatchObject({ dishId: a.dishes["Matcha Latte"]!.id, way: "complement", name: "Matcha Latte", priceRupiah: 35_000, reason: null });
    expect(offer!.text).toBe("Sekalian Matcha Latte (Rp35.000), Kak? Kalau tidak, lanjut saja.");
    const rows = await db.selectFrom("robot_offer_log").selectAll().where("offer_id", "=", offer!.offerId).execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ merchant_id: a.merchantId, store_id: a.storeIds[0], way: "complement", channel: "web", event: "shown", price_rupiah: 35_000 });
    expect(rows[0]!.subject_hash).toBe(subjectHash("web", a.merchantId, session));
    expect(JSON.stringify(rows[0])).not.toContain(session);
  });

  it("follows the tone and language", async () => {
    expect((await ask(a, { lang: "en" }))!.text).toBe("Want to add Matcha Latte (Rp35.000)? If not, just carry on.");
    await db.insertInto("wa_order_settings").values({ merchant_id: a.merchantId, tone: "formal" }).onConflict((oc) => oc.column("merchant_id").doUpdateSet({ tone: "formal" })).execute();
    expect((await ask(a))!.text).toContain("Apakah Anda ingin menambahkan");
  });

  it("stops at two per conversation, after a stop, and for a way marked «tidak pas»", async () => {
    expect(await ask(a, { shown: [a.dishes["Matcha Latte"]!.id, a.dishes["Americano"]!.id] })).toBeNull();
    expect(await ask(a, { stopped: true })).toBeNull();
    expect(await ask(a, { notFit: ["complement"] })).toBeNull();
    expect((await ask(a, { shown: [a.dishes["Matcha Latte"]!.id] }))?.dishId).toBe(a.dishes["Es Teh Lemon"]!.id);
  });

  it("never offers a sold-out dish, a dish not sold at the branch, a dish in an excluded category or one already in the cart", async () => {
    const tea = a.dishes["Matcha Latte"]!.id;
    const teas = [tea, a.dishes["Es Teh Lemon"]!.id];
    await db.insertInto("store_dish_not_sold").values(teas.map((dish_id) => ({ store_id: a.storeIds[0]!, dish_id }))).execute();
    expect(await ask(a)).toBeNull();
    await db.deleteFrom("store_dish_not_sold").where("dish_id", "in", teas).execute();
    await saveOfferRules(db, a.merchantId, "soft", [cat(a, "Matcha Latte")]);
    expect(await ask(a)).toBeNull();
    await saveOfferRules(db, a.merchantId, "soft", []);
    expect(await ask(a, { cartDishIds: [a.dishes["Nasi Ayam Sambal Matah"]!.id, tea] })).toBeNull();
    expect(await ask(a)).not.toBeNull();
  });

  it("turns one way off without touching the others", async () => {
    await saveOfferRules(db, a.merchantId, "soft", [], ["together", "context"]);
    expect(await ask(a)).toBeNull();
    await saveOfferRules(db, a.merchantId, "soft", []);
    expect(await ask(a)).not.toBeNull();
  });

  it("offers «sering dipesan bareng» from the counted pairs of the merchant, only above a lift of 1, never another merchant's", async () => {
    await saveOfferRules(db, a.merchantId, "soft", [], ["together"]);
    expect(await ask(a)).toBeNull();
    const food = a.dishes["Nasi Ayam Sambal Matah"]!.id;
    const fries = a.dishes["Kentang Goreng"]!.id;
    const bread = a.dishes["Banana Bread"]!.id;
    await db
      .insertInto("crm_item_affinities")
      .values([
        { merchant_id: a.merchantId, dish_id: food, related_dish_id: fries, pair_count: 9, confidence: "0.6", lift: "1.8" },
        { merchant_id: a.merchantId, dish_id: food, related_dish_id: bread, pair_count: 30, confidence: "0.9", lift: "0.9" },
      ])
      .execute();
    // Only the dish with a lift above 1 counts, and the line under it says why.
    expect(await ask(a)).toMatchObject({ dishId: fries, way: "together", reason: "together" });
    // Merchant B has no pairs and no rule: the same ids from A's menu give it nothing.
    await saveOfferRules(db, b.merchantId, "soft", []);
    await saveWebSwitches(db, b.merchantId, new Set(b.storeIds), new Set());
    expect(await ask(b, { cartDishIds: [food] })).toBeNull();
  });

  it("offers the dish ordered most at this hour on this order type, from paid, non-test, not cancelled orders of this branch only", async () => {
    await saveOfferRules(db, a.merchantId, "active", [], ["context"]);
    const cart = [a.dishes["Americano"]!.id];
    expect(await ask(a, { cartDishIds: cart })).toBeNull();
    const target = a.dishes["Croissant"]!.id;
    const sell = async (m: Menu, over: { store?: number; channel?: string; test?: boolean; cancelled?: boolean; hourOffset?: number; dish?: string; i: number }) => {
      const order = await db
        .insertInto("orders")
        .values({
          merchant_id: m.merchantId,
          store_id: m.storeIds[over.store ?? 0]!,
          order_no: `X-${over.i}-${Math.random()}`,
          channel: over.channel ?? "dine_in",
          business_date: "2026-11-01",
          rounding_mode: "none",
          payment_status: "paid",
          is_test: over.test ?? false,
          test_expires_at: over.test ? new Date(now.getTime() + 86_400_000) : null,
          cancelled_at: over.cancelled ? now : null,
          paid_at: new Date(now.getTime() - 3 * 86_400_000 + (over.hourOffset ?? 0) * 3_600_000),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const dish = over.dish ?? target;
      await db.insertInto("order_items").values({ order_id: order.id, dish_id: dish, name_snapshot: "x", qty: 1, unit_price: 1, line_total: 1 }).execute();
    };
    // Four valid orders are below the floor of five.
    for (let i = 0; i < 4; i++) await sell(a, { i });
    // Noise that must not count: another branch, another order type, a test order, a cancelled order, another hour.
    for (const over of [{ store: 1 }, { channel: "takeaway" }, { test: true }, { cancelled: true }, { hourOffset: 5 }]) await sell(a, { i: 10, ...over });
    expect(await ask(a, { cartDishIds: cart })).toBeNull();
    await sell(a, { i: 20, hourOffset: 1 });
    const offer = await ask(a, { cartDishIds: cart });
    expect(offer).toMatchObject({ dishId: target, way: "context", reason: null, priceRupiah: 27_000 });
    // The same history gives the other order type nothing.
    expect(await ask(a, { cartDishIds: cart, channel: "takeaway" })).toBeNull();
  });

  it("logs «accepted», «declined» and «tidak pas» once each, only for the session that was shown the offer", async () => {
    await saveOfferRules(db, a.merchantId, "soft", []);
    const offer = (await ask(a, { sessionId: session }))!;
    const base = { merchantId: a.merchantId, storeId: a.storeIds[0]!, sessionId: session, offerId: offer.offerId };
    expect(await recordOfferEvent(db, { ...base, event: "accepted" })).toBe(true);
    expect(await recordOfferEvent(db, { ...base, event: "accepted" })).toBe(true);
    expect(await recordOfferEvent(db, { ...base, event: "not_fit" })).toBe(true);
    expect(await recordOfferEvent(db, { ...base, sessionId: "0a1b2c3d-0000-4000-8000-00000000bbbb", event: "declined" })).toBe(false);
    expect(await recordOfferEvent(db, { ...base, merchantId: b.merchantId, storeId: b.storeIds[0]!, event: "declined" })).toBe(false);
    expect(await recordOfferEvent(db, { ...base, offerId: "0a1b2c3d-0000-4000-8000-00000000cccc", event: "declined" })).toBe(false);
    const events = await db.selectFrom("robot_offer_log").select("event").where("offer_id", "=", offer.offerId).orderBy("event").execute();
    expect(events.map((e) => e.event)).toEqual(["accepted", "not_fit", "shown"]);
  });

  it("counts the two per conversation and the «tidak pas» from its own log, so a browser that sends nothing gets nothing more", async () => {
    await saveOfferRules(db, a.merchantId, "soft", [], ["complement"]);
    const mine = randomUUID();
    const first = (await ask(a, { sessionId: mine }))!;
    const second = (await ask(a, { sessionId: mine, shown: [] }))!;
    expect(second.dishId).not.toBe(first.dishId);
    expect(await ask(a, { sessionId: mine, shown: [], notFit: [] })).toBeNull();
    // Another session of the same branch starts again: the log of one never counts for the other.
    expect(await ask(a, { sessionId: randomUUID(), shown: [] })).not.toBeNull();
    // A way marked «tidak pas» stays off for the session, whatever the browser says afterwards.
    const other = randomUUID();
    const offer = (await ask(a, { sessionId: other }))!;
    expect(await recordOfferEvent(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, sessionId: other, offerId: offer.offerId, event: "not_fit" })).toBe(true);
    expect(await ask(a, { sessionId: other, shown: [], notFit: [] })).toBeNull();
    // A log older than the cookie's day is another conversation.
    const later = new Date(now.getTime() + 25 * 3_600_000);
    expect(await ask(a, { sessionId: mine, shown: [], now: later })).not.toBeNull();
  });

  it("offers nothing and logs nothing without a secret of 32 characters or more, outside the tests", async () => {
    await saveOfferRules(db, a.merchantId, "soft", []);
    const rows = () => db.selectFrom("robot_offer_log").select("id").where("merchant_id", "=", a.merchantId).execute();
    const before = (await rows()).length;
    vi.stubEnv("NODE_ENV", "production");
    try {
      for (const secret of ["", "k".repeat(31)]) {
        vi.stubEnv("CRM_UNSUBSCRIBE_SECRET", secret);
        expect(await ask(a)).toBeNull();
        expect(await recordOfferEvent(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, sessionId: session, offerId: randomUUID(), event: "declined" })).toBe(false);
      }
      expect(await rows()).toHaveLength(before);
      vi.stubEnv("CRM_UNSUBSCRIBE_SECRET", "k".repeat(32));
      expect(await ask(a)).not.toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
