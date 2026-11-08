import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { describeHistoryRow } from "@/lib/menu/history";

vi.mock("server-only", () => ({}));

const { createCategory, createDish, getDishDetail, updateDish } = await import("@/server/menu/service");
const { applyBulk, previewBulk } = await import("@/server/menu/bulk/service");
const { listBulkBatches, undoBulkBatch } = await import("@/server/menu/bulk/undo");
const { createAiSuggestion, discardAiSuggestion, listAiSuggestions } = await import("@/server/menu/bulk/suggestions");
const { openAiSuggestion } = await import("@/server/menu/bulk/suggestion-review");
const { undoLastDishChange, undoableDishChange } = await import("@/server/menu/history");
type Actor = import("@/server/menu/service").Actor;

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const ALL = { permissions: new Set(["menu.write", "menu.price", "menu.availability"]) };

describe.skipIf(!testDatabaseUrl)("undo, history and AI suggestions of bulk menu edit against PostgreSQL", () => {
  let db: Kysely<DB>;
  let actor: Actor;
  let other: Actor;
  let tebet: string;
  let drinks: string;
  let food: string;
  let key = 0;

  const item = (name: string, basePrice: number, extra: Record<string, unknown> = {}) => ({ name, description: null, kind: "item" as const, basePrice, sku: null, plu: null, isActive: true, ...extra });
  const make = (name: string, price: number, categoryIds: string[] = [], extra: Record<string, unknown> = {}) => createDish(db, actor, item(name, price, extra), categoryIds);
  const apply = async (ops: unknown[], source: "table" | "paste" = "table") => {
    const preview = await previewBulk(db, actor, ALL, { source, ops });
    const expected = preview.rows.map((r) => ({ rowRef: r.rowRef, changes: r.changes.map((c) => ({ field: c.field, storeId: c.storeId, channel: c.channel, before: c.before })) }));
    return applyBulk(db, actor, ALL, { source, ops, expected, previewHash: preview.hash, idempotencyKey: `k${++key}` });
  };
  const price = async (id: string) => Number((await getDishDetail(db, actor.merchantId, id))!.basePrice);

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 8 }) }) });
    const [a, b] = await db.insertInto("merchants").values([{ name: "Cafe A", slug: "cafe-a" }, { name: "Cafe B", slug: "cafe-b" }]).returning("id").execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    actor = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const [store] = await db.insertInto("stores").values({ merchant_id: a.id, code: "TBT", name: "Tebet" }).returning("id").execute();
    tebet = store.id;
    await db.insertInto("store_channels").values([{ store_id: tebet, channel: "dine_in" }, { store_id: tebet, channel: "takeaway" }]).execute();
    drinks = await createCategory(db, actor, "Minuman");
    food = await createCategory(db, actor, "Makanan");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("puts every change of a batch back, as a batch of its own that can be undone again", async () => {
    const a = await make("Kopi", 15000, [drinks], { sku: "KP" });
    const b = await make("Teh", 9000, [drinks]);
    const first = await apply([
      { rowRef: "1", dishId: a, dish: { name: "Kopi Susu", basePrice: 18000, sku: null, isActive: false }, stores: [{ storeId: tebet, channel: "dine_in", price: 19000, isAvailable: false }] },
      { rowRef: "2", dishId: b, dish: { position: { categoryId: drinks, index: 1 } } },
    ]);
    const undone = await undoBulkBatch(db, actor, ALL, { batchId: first.batchId, idempotencyKey: "u1" });
    expect(undone).toMatchObject({ undoneRows: 2, skippedRows: [], alreadyApplied: false });
    expect(await getDishDetail(db, actor.merchantId, a)).toMatchObject({ name: "Kopi", basePrice: 15000, sku: "KP", isActive: true, categoryIds: [drinks] });
    expect(await db.selectFrom("store_dish_prices").selectAll().where("dish_id", "=", a).execute()).toEqual([]);
    const order = await db.selectFrom("category_dishes").select("dish_id").where("category_id", "=", drinks).orderBy("sort_order").execute();
    expect(order.map((r) => r.dish_id)).toEqual([a, b]);
    const original = await db.selectFrom("menu_bulk_batches").select(["status", "undone_at"]).where("id", "=", first.batchId).executeTakeFirstOrThrow();
    expect(original.status).toBe("undone");
    expect(original.undone_at).not.toBeNull();
    const record = await db.selectFrom("menu_bulk_batches").selectAll().where("id", "=", undone.batchId).executeTakeFirstOrThrow();
    expect(record).toMatchObject({ source: "undo", undoes_batch_id: first.batchId, status: "applied", row_count: 2 });
    // A category change is undone too, in a batch of its own (the place in a category depends on which items are in it).
    const moved = await apply([{ rowRef: "1", dishId: a, dish: { categoryIds: [food] } }]);
    expect((await undoBulkBatch(db, actor, ALL, { batchId: moved.batchId, idempotencyKey: "u-cat" })).undoneRows).toBe(1);
    expect(await getDishDetail(db, actor.merchantId, a)).toMatchObject({ categoryIds: [drinks] });
    // The undo is itself undoable: it brings the bulk change back.
    const redo = await undoBulkBatch(db, actor, ALL, { batchId: undone.batchId, idempotencyKey: "u2" });
    // The place of Teh moved again meanwhile (Kopi left and came back), so that row is left alone.
    expect(redo).toMatchObject({ undoneRows: 1, skippedRows: [{ rowRef: "2", code: "stale" }] });
    expect(await price(a)).toBe(18000);
  });

  it("undoes once: the same key or a second try returns the first undo and writes nothing more", async () => {
    const a = await make("Jus", 12000);
    const batch = await apply([{ rowRef: "1", dishId: a, dish: { basePrice: 13000 } }]);
    const first = await undoBulkBatch(db, actor, ALL, { batchId: batch.batchId, idempotencyKey: "same" });
    const again = await undoBulkBatch(db, actor, ALL, { batchId: batch.batchId, idempotencyKey: "same" });
    const other2 = await undoBulkBatch(db, actor, ALL, { batchId: batch.batchId, idempotencyKey: "different" });
    expect([again.batchId, other2.batchId]).toEqual([first.batchId, first.batchId]);
    expect([again.alreadyApplied, other2.alreadyApplied]).toEqual([true, true]);
    const racing = await apply([{ rowRef: "1", dishId: a, dish: { basePrice: 14000 } }]);
    const both = await Promise.all([1, 2].map((n) => undoBulkBatch(db, actor, ALL, { batchId: racing.batchId, idempotencyKey: `race${n}` })));
    expect(both[0].batchId).toBe(both[1].batchId);
    expect((await db.selectFrom("menu_bulk_batches").select("id").where("undoes_batch_id", "=", racing.batchId).execute()).length).toBe(1);
  });

  it("leaves a row alone that changed again since, says who and when, and puts the others back", async () => {
    const moved = await make("Nasi", 20000);
    const fine = await make("Mie", 18000);
    const batch = await apply([{ rowRef: "1", dishId: moved, dish: { basePrice: 21000 } }, { rowRef: "2", dishId: fine, dish: { basePrice: 19000 } }]);
    await updateDish(db, actor, moved, item("Nasi", 25000), [], { canChangePrice: true });
    const result = await undoBulkBatch(db, actor, ALL, { batchId: batch.batchId, idempotencyKey: "partial" });
    expect(result.undoneRows).toBe(1);
    expect(result.skippedRows).toMatchObject([{ rowRef: "1", code: "stale" }]);
    expect(await price(moved)).toBe(25000);
    expect(await price(fine)).toBe(18000);
  });

  it("makes no batch and says so when nothing can be put back", async () => {
    const a = await make("Soda", 7000);
    const batch = await apply([{ rowRef: "1", dishId: a, dish: { basePrice: 8000 } }]);
    await updateDish(db, actor, a, item("Soda", 9000), [], { canChangePrice: true });
    const before = await db.selectFrom("menu_bulk_batches").select("id").execute();
    await expect(undoBulkBatch(db, actor, ALL, { batchId: batch.batchId, idempotencyKey: "none" })).rejects.toThrow("Tidak ada yang bisa dibalik");
    expect((await db.selectFrom("menu_bulk_batches").select("id").execute()).length).toBe(before.length);
    expect((await db.selectFrom("menu_bulk_batches").select("status").where("id", "=", batch.batchId).executeTakeFirstOrThrow()).status).toBe("applied");
  });

  it("checks the permission of each column again at undo, and refuses another merchant's batch", async () => {
    const a = await make("Cokelat", 14000);
    const batch = await apply([{ rowRef: "1", dishId: a, dish: { basePrice: 15000 } }]);
    await expect(undoBulkBatch(db, actor, { permissions: new Set(["menu.write"]) }, { batchId: batch.batchId, idempotencyKey: "perm" })).rejects.toThrow("izin mengubah harga dasar");
    await expect(undoBulkBatch(db, other, ALL, { batchId: batch.batchId, idempotencyKey: "foreign" })).rejects.toThrow("tidak ditemukan");
    await expect(undoBulkBatch(db, actor, ALL, { batchId: "bukan-uuid", idempotencyKey: "x" })).rejects.toThrow("tidak ditemukan");
    expect(await price(a)).toBe(15000);
  });

  it("keeps the item editor's history and Batalkan working on rows a batch wrote, and words the batch for the log", async () => {
    const a = await make("Susu", 10000);
    const batch = await apply([{ rowRef: "1", dishId: a, dish: { basePrice: 11000 } }]);
    const last = (await undoableDishChange(db, actor.merchantId, a))!;
    expect(last.summary).toBe("Harga Rp10.000 jadi Rp11.000");
    await undoLastDishChange(db, actor, a, last.id, { canChangePrice: true });
    expect(await price(a)).toBe(10000);
    expect(describeHistoryRow({ id: "1", tableName: "menu_bulk_edit", oldValue: null, newValue: { source: "table", rowCount: 3 } })).toBe("Diubah massal (3 item)");
    expect(describeHistoryRow({ id: "1", tableName: "menu_bulk_edit", oldValue: null, newValue: { source: "undo", rowCount: 3 } })).toBe("Perubahan massal dibatalkan (3 item)");
    expect(batch.applied).toBe(1);
  });

  it("lists applied batches newest first with who and whether they can be undone, for this merchant only", async () => {
    expect((await listBulkBatches(db, actor, { limit: 50 })).entries.find((e) => e.status === "undone")?.undoable).toBe(false);
    const { entries, next } = await listBulkBatches(db, actor, { limit: 3 });
    expect(entries).toHaveLength(3);
    expect(next).not.toBeNull();
    expect(entries[0].at >= entries[1].at).toBe(true);
    expect(entries.every((e) => ["applied", "undone"].includes(e.status))).toBe(true);
    expect((await listBulkBatches(db, actor, { limit: 3, before: next! })).entries[0].id).not.toBe(entries[0].id);
    expect((await listBulkBatches(db, other)).entries).toEqual([]);
  });

  describe("AI suggestions", () => {
    it("saves only availability and categories as a labelled draft that expires in 7 days, and refuses a price, name, order or code", async () => {
      const a = await make("Es Jeruk", 9000, [drinks]);
      const saved = await createAiSuggestion(db, actor, { ops: [{ rowRef: "ai 1", dishId: a, dish: { categoryIds: [food] }, stores: [{ storeId: tebet, channel: "dine_in", isAvailable: false }] }] });
      const days = (new Date(saved.expiresAt).getTime() - new Date(saved.createdAt).getTime()) / 864e5;
      expect(Math.round(days)).toBe(7);
      const row = await db.selectFrom("menu_bulk_batches").selectAll().where("id", "=", saved.id).executeTakeFirstOrThrow();
      expect(row).toMatchObject({ source: "ai", status: "draft", change_count: 2 });
      // Nothing of the menu changed.
      expect(await getDishDetail(db, actor.merchantId, a)).toMatchObject({ categoryIds: [drinks] });
      for (const dish of [{ basePrice: 1 }, { name: "Baru" }, { position: { categoryId: drinks, index: 1 } }, { sku: "X" }, { isActive: false }]) {
        await expect(createAiSuggestion(db, actor, { ops: [{ rowRef: "x", dishId: a, dish }] })).rejects.toThrow("saran AI hanya boleh");
      }
      expect((await listAiSuggestions(db, actor)).map((s) => s.id)).toContain(saved.id);
      expect(await listAiSuggestions(db, other)).toEqual([]);
    });

    it("is applied by a person through applyBulk, once, from its saved operations", async () => {
      const a = await make("Es Lemon", 9000, [drinks]);
      const saved = await createAiSuggestion(db, actor, { ops: [{ rowRef: "ai 1", dishId: a, dish: { categoryIds: [food] } }] });
      const opened = await openAiSuggestion(db, actor, ALL, saved.id);
      expect(opened.preview.rows[0]).toMatchObject({ status: "ready" });
      const expected = opened.preview.rows.map((r) => ({ rowRef: r.rowRef, changes: r.changes.map((c) => ({ field: c.field, storeId: c.storeId, channel: c.channel, before: c.before })) }));
      // The operations sent by the browser are ignored: the saved ones are applied.
      const tampered = [{ rowRef: "ai 1", dishId: a, dish: { categoryIds: [drinks, food] } }];
      const done = await applyBulk(db, actor, ALL, { source: "ai", ops: tampered, expected, previewHash: opened.preview.hash, idempotencyKey: "ignored", suggestionId: saved.id });
      expect(done).toMatchObject({ applied: 1, batchId: saved.id, alreadyApplied: false });
      expect(await getDishDetail(db, actor.merchantId, a)).toMatchObject({ categoryIds: [food] });
      expect(await db.selectFrom("menu_bulk_batches").select(["status", "source", "applied_by"]).where("id", "=", saved.id).executeTakeFirstOrThrow()).toMatchObject({ status: "applied", source: "ai" });
      const again = await applyBulk(db, actor, ALL, { source: "ai", ops: tampered, expected, previewHash: opened.preview.hash, idempotencyKey: "ignored", suggestionId: saved.id });
      expect(again).toMatchObject({ alreadyApplied: true, batchId: saved.id });
      await expect(discardAiSuggestion(db, actor, saved.id)).rejects.toThrow("sudah diputuskan");
      // And a person can undo it like any batch.
      expect((await undoBulkBatch(db, actor, ALL, { batchId: saved.id, idempotencyKey: "ai-undo" })).undoneRows).toBe(1);
    });

    it("can be discarded once, cannot be applied after, and an expired one is gone", async () => {
      const a = await make("Es Kopyor", 12000, [drinks]);
      const gone = await createAiSuggestion(db, actor, { ops: [{ rowRef: "1", dishId: a, dish: { categoryIds: [food] } }] });
      await discardAiSuggestion(db, actor, gone.id);
      await expect(openAiSuggestion(db, actor, ALL, gone.id)).rejects.toThrow("tidak ditemukan");
      await expect(applyBulk(db, actor, ALL, { source: "ai", ops: [], expected: [], previewHash: "x", idempotencyKey: "k", suggestionId: gone.id })).rejects.toThrow("sudah dibuang");
      const old = await createAiSuggestion(db, actor, { ops: [{ rowRef: "1", dishId: a, dish: { categoryIds: [food] } }] });
      await db.updateTable("menu_bulk_batches").set({ expires_at: new Date(Date.now() - 1000) }).where("id", "=", old.id).execute();
      expect((await listAiSuggestions(db, actor)).map((s) => s.id)).not.toContain(old.id);
      await expect(applyBulk(db, actor, ALL, { source: "ai", ops: [], expected: [], previewHash: "x", idempotencyKey: "k", suggestionId: old.id })).rejects.toThrow("kedaluwarsa");
      await expect(applyBulk(db, actor, ALL, { source: "ai", ops: [], expected: [], previewHash: "x", idempotencyKey: "k" })).rejects.toThrow("Saran AI tidak ditemukan");
    });

    it("keeps at most 20 open suggestions per merchant", async () => {
      const a = await make("Es Banyak", 5000, [drinks]);
      const open = (await listAiSuggestions(db, actor)).length;
      for (let n = open; n < 20; n++) await createAiSuggestion(db, actor, { ops: [{ rowRef: `${n}`, dishId: a, dish: { categoryIds: [food] } }] });
      await expect(createAiSuggestion(db, actor, { ops: [{ rowRef: "21", dishId: a, dish: { categoryIds: [food] } }] })).rejects.toThrow("20 saran AI");
    });
  });
});
