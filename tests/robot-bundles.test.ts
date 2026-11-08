import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { armFor, SPLIT_PRESETS } = await import("@/server/robot/arms");
const { MAX_BUNDLES, deleteBundle, listBundles, saveBundle } = await import("@/server/robot/bundles");
const { offerForWeb, subjectHash } = await import("@/server/robot/offer-service");
const { saveOfferRules, saveWebSwitches } = await import("@/server/robot/settings");

/* The merchant's package, "paket hemat" (ROB-05b, ADR-107). Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test */
describe.skipIf(!testDatabaseUrl)("paket hemat against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  let pkg: string;
  const now = new Date("2026-11-07T03:00:00Z");
  const nasi = () => a.dishes["Nasi Ayam Sambal Matah"]!.id; // Rp48.000
  const matcha = () => a.dishes["Matcha Latte"]!.id; // Rp35.000
  const croissant = () => a.dishes["Croissant"]!.id;
  const plain = (dishId: string, quantity = 1) => ({ dishId, options: [] as { id: string; parents: string[]; qty: number }[], quantity, noted: false });
  const ask = (lines: ReturnType<typeof plain>[], over: Partial<Parameters<typeof offerForWeb>[1]> = {}) =>
    offerForWeb(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, channel: "dine_in", sessionId: randomUUID(), cartDishIds: lines.map((l) => l.dishId), cartLines: lines, shown: [], stopped: false, notFit: [], lang: "id", now, ...over });
  /** Only the package runs unless a test says otherwise, so the headcount question does not stand in for "nothing". */
  const active = (ways: string[] = ["bundle"], split?: string) => saveOfferRules(db, a.merchantId, "active", [], ways, split);
  const setPackagePrice = (price: number) => db.updateTable("dishes").set({ base_price: price }).where("id", "=", pkg).execute();

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "bundle-a");
    b = await seedMerchant(db, "bundle-b");
    for (const m of [a, b]) await saveWebSwitches(db, m.merchantId, new Set(m.storeIds), new Set());
    pkg = (await db.insertInto("dishes").values({ merchant_id: a.merchantId, name: "Paket Nasi Matcha", base_price: 75_000 }).returning("id").executeTakeFirstOrThrow()).id;
    // Every menu item sits in a category; the offer needs one on schedule.
    await db.insertInto("category_dishes").values({ category_id: a.dishes["Nasi Ayam Sambal Matah"]!.categoryId, dish_id: pkg }).execute();
  });
  afterAll(async () => {
    await db.destroy();
  });

  describe("the package in Studio", () => {
    it("saves a package of 2 to 4 other menu items, and saving it again replaces its parts", async () => {
      await saveBundle(db, a.merchantId, pkg, [nasi(), matcha()]);
      expect(await listBundles(db, a.merchantId)).toMatchObject([{ bundleDishId: pkg, componentDishIds: expect.arrayContaining([nasi(), matcha()]) }]);
      await saveBundle(db, a.merchantId, pkg, [nasi(), matcha(), croissant()]);
      const [only] = await listBundles(db, a.merchantId);
      expect(only!.componentDishIds).toHaveLength(3);
      expect(await listBundles(db, a.merchantId)).toHaveLength(1);
      await saveBundle(db, a.merchantId, pkg, [nasi(), matcha()]);
    });

    it("refuses fewer than 2 or more than 4 different parts, the package among its parts, and an item that is not a menu item of this merchant", async () => {
      await expect(saveBundle(db, a.merchantId, pkg, [nasi()])).rejects.toThrow(/2 sampai 4/);
      await expect(saveBundle(db, a.merchantId, pkg, [nasi(), nasi()])).rejects.toThrow(/2 sampai 4/);
      const five = ["Kopi Susu", "Americano", "Cappuccino", "Es Teh Lemon", "Banana Bread"].map((n) => a.dishes[n]!.id);
      await expect(saveBundle(db, a.merchantId, pkg, five)).rejects.toThrow(/2 sampai 4/);
      await expect(saveBundle(db, a.merchantId, pkg, [pkg, nasi()])).rejects.toThrow(/tidak boleh sekaligus/);
      await expect(saveBundle(db, a.merchantId, "not-a-uuid", [nasi(), matcha()])).rejects.toThrow(/Pilih item/);
      await expect(saveBundle(db, a.merchantId, pkg, [nasi(), b.dishes["Matcha Latte"]!.id])).rejects.toThrow(/tidak ditemukan/);
      await expect(saveBundle(db, b.merchantId, pkg, [b.dishes["Matcha Latte"]!.id, b.dishes["Croissant"]!.id])).rejects.toThrow(/tidak ditemukan/);
      await db.updateTable("dishes").set({ is_active: false }).where("id", "=", croissant()).execute();
      await expect(saveBundle(db, a.merchantId, pkg, [nasi(), croissant()])).rejects.toThrow(/tidak ditemukan/);
      await db.updateTable("dishes").set({ is_active: true }).where("id", "=", croissant()).execute();
      expect(await listBundles(db, b.merchantId)).toEqual([]);
    });

    it("keeps at most 20 packages per merchant", async () => {
      const m = await seedMerchant(db, "bundle-cap");
      const parts = [m.dishes["Matcha Latte"]!.id, m.dishes["Croissant"]!.id];
      for (let i = 0; i < MAX_BUNDLES; i += 1) {
        const id = (await db.insertInto("dishes").values({ merchant_id: m.merchantId, name: `Paket ${i}`, base_price: 1_000 }).returning("id").executeTakeFirstOrThrow()).id;
        await saveBundle(db, m.merchantId, id, parts);
      }
      const extra = (await db.insertInto("dishes").values({ merchant_id: m.merchantId, name: "Paket extra", base_price: 1_000 }).returning("id").executeTakeFirstOrThrow()).id;
      await expect(saveBundle(db, m.merchantId, extra, parts)).rejects.toThrow(/Paling banyak/);
    });

    it("removes only the merchant's own package", async () => {
      await deleteBundle(db, b.merchantId, (await listBundles(db, a.merchantId))[0]!.id);
      expect(await listBundles(db, a.merchantId)).toHaveLength(1);
      await expect(deleteBundle(db, a.merchantId, "nope")).rejects.toThrow(/tidak ditemukan/);
    });
  });

  describe("the offer", () => {
    it("offers the package when the cart holds every part, with the saving from the database, a template line, and a log row for the package item", async () => {
      await active();
      const offer = await ask([plain(nasi()), plain(matcha())]);
      expect(offer).toMatchObject({ dishId: pkg, way: "bundle", name: "Paket Nasi Matcha", priceRupiah: 8_000, reason: null, action: { kind: "bundle" } });
      expect(offer!.action).toMatchObject({ componentDishIds: expect.arrayContaining([nasi(), matcha()]) });
      expect(offer!.text).toMatch(/^Ganti .+ dan .+ jadi Paket Nasi Matcha, Kak\? Hemat Rp8\.000\. Kalau tidak, lanjut saja\.$/);
      const [row] = await db.selectFrom("robot_offer_log").selectAll().where("offer_id", "=", offer!.offerId).execute();
      expect(row).toMatchObject({ merchant_id: a.merchantId, store_id: a.storeIds[0], way: "bundle", dish_id: pkg, channel: "web", event: "shown", price_rupiah: 8_000 });
    });

    it("reads the saving from the menu each time, and offers nothing once the package saves nothing", async () => {
      await setPackagePrice(70_000);
      expect((await ask([plain(nasi()), plain(matcha())]))?.priceRupiah).toBe(13_000);
      await setPackagePrice(83_000);
      expect(await ask([plain(nasi()), plain(matcha())])).toBeNull();
      await setPackagePrice(75_000);
    });

    it("waits for every part, a part with a choice picked leaves it out, and a package already in the cart is not offered again", async () => {
      expect(await ask([plain(nasi())])).toBeNull();
      expect(await ask([plain(nasi()), { dishId: matcha(), options: [{ id: a.sizeOptions.large, parents: [], qty: 1 }], quantity: 1, noted: false }])).toBeNull();
      expect(await ask([plain(nasi()), { ...plain(matcha()), noted: true }])).toBeNull();
      expect(await ask([plain(nasi()), plain(matcha()), plain(pkg)])).toBeNull();
      expect(await ask([plain(nasi()), plain(matcha())], { cartLines: [] })).toBeNull();
    });

    it("never offers a package that is sold out or unsold here, or in an excluded category, and respects the cap and the stop", async () => {
      const cart = [plain(nasi()), plain(matcha())];
      await db.insertInto("store_dish_not_sold").values({ store_id: a.storeIds[0]!, dish_id: pkg }).execute();
      expect(await ask(cart)).toBeNull();
      await db.deleteFrom("store_dish_not_sold").where("dish_id", "=", pkg).execute();
      const category = a.dishes["Nasi Ayam Sambal Matah"]!.categoryId;
      await saveOfferRules(db, a.merchantId, "active", [category], ["bundle"]);
      expect(await ask(cart)).toBeNull();
      await active();
      expect(await ask(cart)).not.toBeNull();
      expect(await ask(cart, { stopped: true })).toBeNull();
      expect(await ask(cart, { shown: [croissant(), matcha()] })).toBeNull();
      expect(await ask(cart, { shown: [pkg] })).toBeNull();
      const session = randomUUID();
      expect(await ask(cart, { sessionId: session })).not.toBeNull();
      expect(await ask(cart, { sessionId: session })).toBeNull();
    });

    it("runs only at the active level and only while its switch is on", async () => {
      const cart = [plain(nasi()), plain(matcha())];
      await saveOfferRules(db, a.merchantId, "soft", [], ["bundle"]);
      expect(await ask(cart)).toBeNull();
      await active(["complement", "together", "context", "upsize", "threshold"]);
      expect(await ask(cart)).toBeNull();
      await active(["bundle"]);
      expect(await ask(cart)).toMatchObject({ way: "bundle" });
    });

    it("is not offered to the core arm, and is to the full arm", async () => {
      await active(["bundle", "complement", "together", "context"], "proof");
      const sessionIn = (arm: "core" | "full") => {
        for (;;) {
          const id = randomUUID();
          if (armFor(subjectHash("web", a.merchantId, id)!, SPLIT_PRESETS.proof) === arm) return id;
        }
      };
      const cart = [plain(nasi()), plain(matcha())];
      expect(await ask(cart, { sessionId: sessionIn("core") })).toBeNull();
      expect(await ask(cart, { sessionId: sessionIn("full") })).toMatchObject({ way: "bundle" });
      await active(["bundle"], "none");
    });

    it("uses only the merchant's own packages, and stops once the package is removed", async () => {
      const cart = [plain(nasi()), plain(matcha())];
      expect(await offerForWeb(db, { merchantId: b.merchantId, storeId: b.storeIds[0]!, channel: "dine_in", sessionId: randomUUID(), cartDishIds: cart.map((l) => l.dishId), cartLines: cart, shown: [], stopped: false, notFit: [], lang: "id", now })).toBeNull();
      await deleteBundle(db, a.merchantId, (await listBundles(db, a.merchantId))[0]!.id);
      expect(await ask(cart)).toBeNull();
    });
  });
});
