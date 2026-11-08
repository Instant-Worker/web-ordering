import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const randomId = () => "00000000-0000-4000-8000-00000000dead";
const { listMenuBooks, loadMenuBookChoices, refreshDueMenuBooks, refreshMenuBook, saveMenuBookSetting } = await import("@/server/order/wa/menu-book-store");

/* The WhatsApp menu book of a store (ROB-14, #1169). Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test */
describe.skipIf(!testDatabaseUrl)("menu book against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const files = new Map<string, Uint8Array>();
  const storage: ObjectStorage = {
    put: async (key, body) => void files.set(key, body),
    delete: async (key) => void files.delete(key),
    read: async () => null,
    publicUrl: (key) => `https://img.example.com/${key}`,
    keyFromUrl: () => null,
  };
  const rows = (menu: Menu) => db.selectFrom("menu_books").selectAll().where("merchant_id", "=", menu.merchantId).execute();

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "book-a");
    b = await seedMerchant(db, "book-b");
    for (const menu of [a, b]) {
      await db.insertInto("store_channels").values({ store_id: menu.storeIds[0]!, channel: "takeaway", is_enabled: true, guest_ordering: true }).execute();
    }
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("draws every page, stores the pictures and keeps one row per store", async () => {
    const result = await refreshMenuBook(db, storage, { merchantId: a.merchantId, storeId: a.storeIds[0]! });
    expect(result.outcome).toBe("rendered");
    const [row] = await rows(a);
    const pages = row.pages as { key: string; url: string; kind: string }[];
    expect(row.status).toBe("ok");
    expect(row.error).toBeNull();
    expect(pages.map((page) => page.kind)).toEqual(["cover", "menu", "custom", "last"]);
    for (const page of pages) expect(files.get(page.key)?.length).toBeGreaterThan(1000);
    expect(pages[0].key).toContain(`menu-books/${a.merchantId}/${a.storeIds[0]}/`);
    expect(await rows(b)).toEqual([]);
  });

  it("draws nothing again when the menu has not changed, and again when asked or when a price changes", async () => {
    const before = files.size;
    expect((await refreshMenuBook(db, storage, { merchantId: a.merchantId, storeId: a.storeIds[0]! })).outcome).toBe("unchanged");
    expect(files.size).toBe(before);
    expect((await refreshMenuBook(db, storage, { merchantId: a.merchantId, storeId: a.storeIds[0]!, force: true })).outcome).toBe("rendered");
    expect(files.size).toBe(before);

    const oldKeys = ((await rows(a))[0].pages as { key: string }[]).map((page) => page.key);
    await db.updateTable("dishes").set({ base_price: 29000 }).where("id", "=", a.dishes["Kopi Susu"]!.id).execute();
    expect((await refreshMenuBook(db, storage, { merchantId: a.merchantId, storeId: a.storeIds[0]! })).outcome).toBe("rendered");
    const newKeys = ((await rows(a))[0].pages as { key: string }[]).map((page) => page.key);
    expect(newKeys).not.toEqual(oldKeys);
    for (const key of oldKeys) expect(files.has(key)).toBe(false);
    for (const key of newKeys) expect(files.has(key)).toBe(true);
  });

  it("skips a store that guests cannot order from, and another merchant's store", async () => {
    expect((await refreshMenuBook(db, storage, { merchantId: a.merchantId, storeId: a.storeIds[1]! })).outcome).toBe("skipped");
    expect((await refreshMenuBook(db, storage, { merchantId: a.merchantId, storeId: b.storeIds[0]! })).outcome).toBe("skipped");
    expect((await rows(a)).length).toBe(1);
  });

  it("saves a branch's style, refuses what is not its own, and draws the book again in the new style", async () => {
    const c = await seedMerchant(db, "book-style");
    const storeId = c.storeIds[0]!;
    await db.insertInto("store_channels").values({ store_id: storeId, channel: "takeaway", is_enabled: true, guest_ordering: true }).execute();
    const dishId = c.dishes["Kopi Susu"]!.id;
    const png = await (await import("sharp")).default({ create: { width: 40, height: 30, channels: 3, background: "#b07a4a" } }).png().toBuffer();
    const photoStorage: ObjectStorage = { ...storage, read: async () => new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } }), keyFromUrl: (url) => (url.startsWith("https://img.example.com/") ? url.slice(24) : null) };
    await db.insertInto("dish_images").values({ dish_id: dishId, url: "https://img.example.com/dishes/kopi.png", is_primary: true }).execute();

    expect((await listMenuBooks(db, c.merchantId))[0].style).toBe("a");
    const choices = await loadMenuBookChoices(db, c.merchantId);
    expect(choices.photoCount).toBe(1);
    expect(choices.dishCount).toBeGreaterThan(1);
    expect(choices.featured).toEqual([{ id: dishId, name: "Kopi Susu" }]);

    expect((await saveMenuBookSetting(db, c.merchantId, storeId, { style: "z", featuredDishId: null })).ok).toBe(false);
    expect((await saveMenuBookSetting(db, c.merchantId, a.storeIds[0]!, { style: "b", featuredDishId: null })).ok).toBe(false);
    // A dish of another merchant, or one with no photo, cannot be the large dish.
    expect((await saveMenuBookSetting(db, c.merchantId, storeId, { style: "d", featuredDishId: a.dishes["Kopi Susu"]!.id })).ok).toBe(false);
    expect((await saveMenuBookSetting(db, c.merchantId, storeId, { style: "d", featuredDishId: c.dishes["Teh"]?.id ?? randomId() })).ok).toBe(false);

    expect((await refreshMenuBook(db, photoStorage, { merchantId: c.merchantId, storeId })).outcome).toBe("rendered");
    const first = (await db.selectFrom("menu_books").select("fingerprint").where("store_id", "=", storeId).executeTakeFirstOrThrow()).fingerprint;
    expect((await saveMenuBookSetting(db, c.merchantId, storeId, { style: "d", featuredDishId: dishId })).ok).toBe(true);
    expect(await listMenuBooks(db, c.merchantId)).toMatchObject([{ style: "d", featuredDishId: dishId }]);
    expect((await refreshMenuBook(db, photoStorage, { merchantId: c.merchantId, storeId })).outcome).toBe("rendered");
    expect((await db.selectFrom("menu_books").select("fingerprint").where("store_id", "=", storeId).executeTakeFirstOrThrow()).fingerprint).not.toBe(first);
    // Style A again leaves no large dish behind.
    await saveMenuBookSetting(db, c.merchantId, storeId, { style: "a", featuredDishId: dishId });
    expect((await listMenuBooks(db, c.merchantId))[0]).toMatchObject({ style: "a", featuredDishId: null });
  });

  it("keeps the old pages and says why when storage is missing or breaks", async () => {
    await db.updateTable("dishes").set({ base_price: 30000 }).where("id", "=", a.dishes["Kopi Susu"]!.id).execute();
    const good = (await rows(a))[0];
    const noStorage = await refreshMenuBook(db, null, { merchantId: a.merchantId, storeId: a.storeIds[0]! });
    expect(noStorage).toMatchObject({ outcome: "failed", error: "Penyimpanan gambar belum diatur." });
    const broken: ObjectStorage = { ...storage, put: async () => { throw new Error("Storage unreachable"); } };
    expect((await refreshMenuBook(db, broken, { merchantId: a.merchantId, storeId: a.storeIds[0]! })).outcome).toBe("failed");
    const after = (await rows(a))[0];
    expect(after.status).toBe("failed");
    expect(after.error).toBe("Storage unreachable");
    expect(after.pages).toEqual(good.pages);
    expect(after.fingerprint).toBe(good.fingerprint);
    // The next try with working storage recovers.
    expect((await refreshMenuBook(db, storage, { merchantId: a.merchantId, storeId: a.storeIds[0]! })).outcome).toBe("rendered");
    expect((await rows(a))[0].status).toBe("ok");
  });
  it("lists the stores guests can order from with their book, and nothing of another merchant", async () => {
    const listed = await listMenuBooks(db, a.merchantId);
    expect(listed.map((book) => book.storeId)).toEqual([a.storeIds[0]]);
    expect(listed[0]).toMatchObject({ status: "ok", unchanged: false, error: null });
    expect(listed[0].pages.map((page) => page.kind)).toEqual(["cover", "menu", "custom", "last"]);
    expect((await listMenuBooks(db, b.merchantId))[0]).toMatchObject({ status: "none", pages: [], renderedAt: null });
    expect((await refreshMenuBook(db, storage, { merchantId: a.merchantId, storeId: a.storeIds[0]!, now: new Date(Date.now() + 60_000) })).outcome).toBe("unchanged");
    expect((await listMenuBooks(db, a.merchantId))[0].unchanged).toBe(true);
  });

  describe("daily job", () => {
    let c: Menu;
    const at = (iso: string) => new Date(iso);
    beforeAll(async () => {
      c = await seedMerchant(db, "book-c");
      await db.insertInto("store_channels").values({ store_id: c.storeIds[0]!, channel: "takeaway", is_enabled: true, guest_ordering: true }).execute();
    });

    it("leaves a merchant that does not take orders by WhatsApp alone", async () => {
      expect(await refreshDueMenuBooks(db, storage, at("2026-11-09T02:00:00Z"))).toEqual({ checked: 0, rendered: 0, failed: 0 });
      await db.insertInto("wa_order_settings").values({ merchant_id: c.merchantId, enabled: true }).execute();
    });

    it("waits for 06:00 in the store's time zone, then draws once a day", async () => {
      // 05:30 WIB is 22:30 UTC the day before: too early.
      expect((await refreshDueMenuBooks(db, storage, at("2026-11-08T22:30:00Z"))).checked).toBe(0);
      // 06:01 WIB.
      expect(await refreshDueMenuBooks(db, storage, at("2026-11-08T23:01:00Z"))).toEqual({ checked: 1, rendered: 1, failed: 0 });
      // The same day, later: nothing to do.
      expect((await refreshDueMenuBooks(db, storage, at("2026-11-09T05:00:00Z"))).checked).toBe(0);
      // The next day: one check, and the menu did not change, so nothing is drawn.
      expect(await refreshDueMenuBooks(db, storage, at("2026-11-09T23:01:00Z"))).toEqual({ checked: 1, rendered: 0, failed: 0 });
    });

    it("retries a failed store only after 30 minutes", async () => {
      await db.updateTable("dishes").set({ base_price: 31000 }).where("id", "=", c.dishes["Kopi Susu"]!.id).execute();
      const broken: ObjectStorage = { ...storage, put: async () => { throw new Error("Storage unreachable"); } };
      expect(await refreshDueMenuBooks(db, broken, at("2026-11-10T23:01:00Z"))).toEqual({ checked: 1, rendered: 0, failed: 1 });
      expect((await refreshDueMenuBooks(db, storage, at("2026-11-10T23:20:00Z"))).checked).toBe(0);
      expect(await refreshDueMenuBooks(db, storage, at("2026-11-10T23:40:00Z"))).toEqual({ checked: 1, rendered: 1, failed: 0 });
    });
  });
});
