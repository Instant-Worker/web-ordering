import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { refreshMenuBook } = await import("@/server/order/wa/menu-book-store");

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
});
