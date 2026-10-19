import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { localClock, rangesContain } from "@/server/stores/hours";

vi.mock("server-only", () => ({}));

const highlights = await import("@/server/menu/highlights");
const service = await import("@/server/menu/service");
const config = await import("@/server/stores/config");
const { loadMenuSnapshot } = await import("@/server/order/menu");
const { storeOrderingState } = await import("@/server/stores/availability");

describe("ranges", () => {
  it("contains a local minute, overnight included", () => {
    const breakfast = [{ day: 1, open: "07:00", close: "11:00" }];
    expect(rangesContain(breakfast, { day: 1, minute: 7 * 60 })).toBe(true);
    expect(rangesContain(breakfast, { day: 1, minute: 11 * 60 })).toBe(false);
    expect(rangesContain(breakfast, { day: 2, minute: 8 * 60 })).toBe(false);
    const lateSunday = [{ day: 7, open: "22:00", close: "02:00" }];
    expect(rangesContain(lateSunday, { day: 1, minute: 60 })).toBe(true);
    expect(rangesContain(lateSunday, { day: 1, minute: 60 }, 60)).toBe(false);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("featured dishes, pairings and menu schedules against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: string | null };
  let limited: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let tebet: string;
  let kemang: string;
  const cat: Record<string, string> = {};
  const dish: Record<string, string> = {};
  // Monday 2026-09-28 in Jakarta (UTC+7).
  const at = (hhmm: string) => new Date(`2026-09-28T${hhmm}:00+07:00`);

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const [a, b] = await db
      .insertInto("merchants")
      .values([
        { name: "Nostro", slug: "nostro", status: "active" },
        { name: "Lain", slug: "lain", status: "active" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const store = (code: string, name: string) => config.parseStoreInput({ code, name, address: "", phone: "", timezone: "", isActive: true });
    tebet = await config.createStore(db, owner, store("TBT", "Tebet"));
    kemang = await config.createStore(db, owner, store("KMG", "Kemang"));

    for (const name of ["Sarapan", "Makanan", "Kopi", "Kue"]) cat[name] = await service.createCategory(db, owner, name);
    const add = async (name: string, price: number, category: string, kind: "item" | "modifier" = "item") =>
      (dish[name] = await service.createDish(
        db,
        owner,
        { name, description: null, kind, basePrice: price, sku: null, plu: null, isActive: true },
        kind === "item" ? [cat[category]] : [],
      ));
    await add("Bubur Ayam", 28000, "Sarapan");
    await add("Nasi Goreng", 42000, "Makanan");
    await add("Iga Bakar", 98000, "Makanan");
    await add("Kopi Susu", 25000, "Kopi");
    await add("Croissant", 30000, "Kue");
    await add("Extra Shot", 8000, "", "modifier");
    // Nasi Goreng is also on the breakfast menu; outside breakfast it shows under Makanan.
    await db.insertInto("category_dishes").values({ category_id: cat.Sarapan, dish_id: dish["Nasi Goreng"], sort_order: 1 }).execute();

    const user = await db.insertInto("users").values({ email: "m@nostro.test", full_name: "M" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: a.id, membership_id: membership.id, store_id: kemang }).execute();
    limited = { merchantId: a.id, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("keeps a featured list for all stores and a store's own", async () => {
    await highlights.saveFeatured(db, owner, null, [dish["Iga Bakar"], dish["Kopi Susu"]]);
    expect(await highlights.getFeatured(db, owner.merchantId, null)).toEqual({ dishIds: [dish["Iga Bakar"], dish["Kopi Susu"]], inherited: false });
    expect(await highlights.getFeatured(db, owner.merchantId, kemang)).toEqual({ dishIds: [dish["Iga Bakar"], dish["Kopi Susu"]], inherited: true });
    await highlights.saveFeatured(db, limited, kemang, [dish.Croissant]);
    expect((await highlights.getFeatured(db, owner.merchantId, kemang)).dishIds).toEqual([dish.Croissant]);
    expect((await highlights.getFeatured(db, owner.merchantId, tebet)).dishIds).toEqual([dish["Iga Bakar"], dish["Kopi Susu"]]);

    await expect(highlights.saveFeatured(db, limited, null, [dish.Croissant])).rejects.toThrow(/toko tertentu/);
    await expect(highlights.saveFeatured(db, limited, tebet, [dish.Croissant])).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(highlights.saveFeatured(db, owner, null, [dish["Extra Shot"]])).rejects.toThrow(/bukan item menu/);
    await expect(highlights.saveFeatured(db, other, null, [dish.Croissant])).rejects.toThrow(/tidak ditemukan/);
    await expect(highlights.saveFeatured(db, owner, null, [dish.Croissant, dish.Croissant])).rejects.toThrow(/tidak valid/);
    await expect(highlights.saveFeatured(db, owner, null, Array.from({ length: 13 }, () => dish.Croissant))).rejects.toThrow(/12/);

    await highlights.saveFeatured(db, limited, kemang, null);
    expect((await highlights.getFeatured(db, owner.merchantId, kemang)).inherited).toBe(true);
  });

  it("pairs categories and refuses bad pairs", async () => {
    await highlights.savePairingRule(db, owner, cat.Makanan, [cat.Kopi]);
    await highlights.savePairingRule(db, owner, cat.Makanan, [cat.Kopi, cat.Kue]); // replaces
    await highlights.savePairingRule(db, owner, cat.Kopi, [cat.Kue]);
    expect((await highlights.listPairingRules(db, owner.merchantId)).map((r) => [r.whenCategoryId, r.suggestCategoryIds])).toEqual([
      [cat.Makanan, [cat.Kopi, cat.Kue]],
      [cat.Kopi, [cat.Kue]],
    ]);
    await expect(highlights.savePairingRule(db, owner, cat.Kopi, [cat.Kopi])).rejects.toThrow(/dirinya sendiri/);
    await expect(highlights.savePairingRule(db, other, cat.Kopi, [cat.Kue])).rejects.toThrow(/tidak ditemukan/);
    await expect(highlights.savePairingRule(db, limited, cat.Kopi, [cat.Kue])).rejects.toThrow(/toko tertentu/);
    await highlights.savePairingRule(db, owner, cat.Kopi, []);
    expect(await highlights.listPairingRules(db, owner.merchantId)).toHaveLength(1);
  });

  it("schedules a category for all stores and a dish for one store", async () => {
    const breakfast = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, open: "06:00", close: "11:00" }));
    await highlights.saveSchedule(db, owner, { categoryId: cat.Sarapan }, null, breakfast);
    await highlights.saveSchedule(db, limited, { dishId: dish["Iga Bakar"] }, kemang, [{ day: 1, open: "17:00", close: "22:00" }]);
    await expect(
      highlights.saveSchedule(db, owner, { categoryId: cat.Kue }, null, [
        { day: 1, open: "08:00", close: "12:00" },
        { day: 1, open: "11:00", close: "13:00" },
      ]),
    ).rejects.toThrow(/bertabrakan/);
    await expect(highlights.saveSchedule(db, other, { categoryId: cat.Kue }, null, [])).rejects.toThrow(/tidak ditemukan/);
    expect((await highlights.getSchedule(db, owner.merchantId, { dishId: dish["Iga Bakar"] }, kemang)).ranges).toHaveLength(1);
    expect(await highlights.getSchedule(db, owner.merchantId, { dishId: dish["Iga Bakar"] }, tebet)).toEqual({ ranges: [], inherited: true });
    expect((await highlights.getSchedule(db, owner.merchantId, { categoryId: cat.Sarapan }, kemang)).inherited).toBe(true);

    // A store schedule for the breakfast category replaces the merchant's there only.
    await highlights.saveSchedule(db, owner, { categoryId: cat.Sarapan }, tebet, [{ day: 1, open: "07:00", close: "10:00" }]);
    const tebetSchedules = await highlights.loadStoreSchedules(db, owner.merchantId, tebet);
    expect(tebetSchedules.categories.get(cat.Sarapan)).toEqual([{ day: 1, open: "07:00", close: "10:00" }]);
    const kemangSchedules = await highlights.loadStoreSchedules(db, owner.merchantId, kemang);
    expect(kemangSchedules.categories.get(cat.Sarapan)).toHaveLength(7);
    expect(kemangSchedules.dishes.get(dish["Iga Bakar"])).toHaveLength(1);
    expect((await highlights.loadStoreSchedules(db, other.merchantId, kemang)).categories.size).toBe(0);
  });

  it("lets one store keep a scheduled category on its menu all day, and go back to the merchant's schedule", async () => {
    const before = await highlights.getSchedule(db, owner.merchantId, { categoryId: cat.Sarapan }, tebet);
    await highlights.saveSchedule(db, owner, { categoryId: cat.Sarapan }, tebet, []);
    expect(await highlights.getSchedule(db, owner.merchantId, { categoryId: cat.Sarapan }, tebet)).toEqual({ ranges: [], inherited: false });
    expect((await highlights.loadStoreSchedules(db, owner.merchantId, tebet)).categories.get(cat.Sarapan)).toEqual([]);
    // Kemang still follows the merchant's breakfast hours.
    expect((await highlights.loadStoreSchedules(db, owner.merchantId, kemang)).categories.get(cat.Sarapan)).toHaveLength(7);

    await highlights.saveSchedule(db, owner, { categoryId: cat.Sarapan }, tebet, null);
    expect(await highlights.getSchedule(db, owner.merchantId, { categoryId: cat.Sarapan }, tebet)).toMatchObject({ inherited: true });
    expect((await highlights.loadStoreSchedules(db, owner.merchantId, tebet)).categories.get(cat.Sarapan)).toHaveLength(7);
    await highlights.saveSchedule(db, owner, { categoryId: cat.Sarapan }, tebet, before.ranges);
  });

  it("serves the guest menu with schedules, featured dishes and pairings applied", async () => {
    const names = (items: { name: string; available: boolean; section: string }[]) =>
      items.map((i) => `${i.section}:${i.name}${i.available ? "" : " (habis)"}`);

    const morning = await loadMenuSnapshot(db, owner.merchantId, kemang, "takeaway", at("08:30"));
    expect(names(morning.menuItems)).toEqual([
      "Sarapan:Bubur Ayam",
      "Sarapan:Nasi Goreng",
      "Makanan:Iga Bakar (habis)",
      "Kopi:Kopi Susu",
      "Kue:Croissant",
    ]);
    const evening = await loadMenuSnapshot(db, owner.merchantId, kemang, "takeaway", at("18:00"));
    expect(names(evening.menuItems)).toEqual(["Makanan:Nasi Goreng", "Makanan:Iga Bakar", "Kopi:Kopi Susu", "Kue:Croissant"]);
    expect(evening.categories.map((c) => c.name)).not.toContain("Sarapan");
    // Tebet's own breakfast ends at 10:00.
    const tebetLate = await loadMenuSnapshot(db, owner.merchantId, tebet, "takeaway", at("10:30"));
    expect(tebetLate.menuItems.map((i) => i.name)).not.toContain("Bubur Ayam");

    expect(evening.featuredMenuItemIds).toEqual([dish["Iga Bakar"], dish["Kopi Susu"]]);
    expect(morning.featuredMenuItemIds).toEqual([dish["Iga Bakar"], dish["Kopi Susu"]]);
    expect(evening.pairingRules).toEqual([
      { whenSection: "Makanan", suggestSections: ["Kopi", "Kue"], whenCategoryId: cat["Makanan"], suggestCategoryIds: [cat["Kopi"], cat["Kue"]] },
    ]);
  });

  it("tells guest pages whether the store takes orders now", async () => {
    expect(await storeOrderingState(db, kemang, at("12:00"))).toEqual({ mode: "order", open: true });
    await config.saveStoreHours(db, owner, kemang, [{ day: 1, open: "10:00", close: "22:00" }]);
    expect(await storeOrderingState(db, kemang, at("09:00"))).toEqual({ mode: "order", open: false, reason: "outside_hours" });
    await config.saveStoreSettings(db, owner, kemang, { last_order_before_close_min: 30 }, (await config.getStoreSettings(db, owner.merchantId, kemang)).version);
    expect((await storeOrderingState(db, kemang, at("21:45"))).open).toBe(false);
    expect((await storeOrderingState(db, kemang, at("21:15"))).open).toBe(true);
    await config.addStoreClosure(db, owner, kemang, "2026-09-28", "Renovasi", null, "2026-09-26");
    expect(await storeOrderingState(db, kemang, at("12:00"))).toEqual({ mode: "order", open: false, reason: "closed_day" });
    await config.removeStoreClosure(db, owner, kemang, "2026-09-28");
    await config.setStorePause(db, owner, kemang, true, null, null);
    expect((await storeOrderingState(db, kemang, at("12:00"))).reason).toBe("paused");
    await config.setStorePause(db, owner, kemang, false, null, null);
    await config.saveStoreSettings(db, owner, kemang, { web_ordering_mode: "view_only" }, (await config.getStoreSettings(db, owner.merchantId, kemang)).version);
    expect(await storeOrderingState(db, kemang, at("12:00"))).toEqual({ mode: "view_only", open: true });
    expect(localClock(at("12:00"), "Asia/Jakarta").day).toBe(1);
  });
});
