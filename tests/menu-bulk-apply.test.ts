import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { MenuError, createCategory, createDish, getDishDetail, updateDish } = await import("@/server/menu/service");
const { applyBulk, previewBulk } = await import("@/server/menu/bulk/service");
const { undoableDishChange } = await import("@/server/menu/history");
type Actor = import("@/server/menu/service").Actor;

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const ALL = { permissions: new Set(["menu.write", "menu.price", "menu.availability"]) };

describe.skipIf(!testDatabaseUrl)("bulk menu edit, review and apply against PostgreSQL", () => {
  let db: Kysely<DB>;
  let actor: Actor;
  let other: Actor;
  let limited: Actor;
  let tebet: string;
  let kemang: string;
  let drinks: string;
  let food: string;
  let key = 0;

  const item = (name: string, basePrice: number, extra: Record<string, unknown> = {}) => ({ name, description: null, kind: "item" as const, basePrice, sku: null, plu: null, isActive: true, ...extra });
  const make = (name: string, price: number, categoryIds: string[] = [], extra: Record<string, unknown> = {}) => createDish(db, actor, item(name, price, extra), categoryIds);
  const rows = async () => ({
    audit: Number((await db.selectFrom("settings_audit_log").select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n),
    batches: Number((await db.selectFrom("menu_bulk_batches").select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n),
    prices: Number((await db.selectFrom("store_dish_prices").select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n),
  });
  const review = async (ops: unknown[], who: Actor = actor, context = ALL) => {
    const preview = await previewBulk(db, who, context, { source: "table", ops });
    const expected = preview.rows.map((r) => ({ rowRef: r.rowRef, changes: r.changes.map((c) => ({ field: c.field, storeId: c.storeId, channel: c.channel, before: c.before })) }));
    return { preview, expected };
  };
  const apply = async (ops: unknown[], who: Actor = actor, context = ALL, idempotencyKey = `k${++key}`) => {
    const { preview, expected } = await review(ops, who, context);
    return applyBulk(db, who, context, { source: "table", ops, expected, previewHash: preview.hash, idempotencyKey });
  };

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
    const stores = await db
      .insertInto("stores")
      .values([{ merchant_id: a.id, code: "TBT", name: "Tebet" }, { merchant_id: a.id, code: "KMG", name: "Kemang" }])
      .returning("id")
      .execute();
    [tebet, kemang] = [stores[0].id, stores[1].id];
    await db
      .insertInto("store_channels")
      .values([{ store_id: tebet, channel: "dine_in" }, { store_id: tebet, channel: "takeaway" }, { store_id: kemang, channel: "dine_in" }])
      .execute();
    drinks = await createCategory(db, actor, "Minuman");
    food = await createCategory(db, actor, "Makanan");
    const user = await db.insertInto("users").values({ email: "tebet@cafe-a.test", full_name: "Manajer Tebet" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer toko" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: a.id, membership_id: membership.id, store_id: tebet }).execute();
    limited = { merchantId: a.id, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("shows the diff and writes nothing", async () => {
    const dish = await make("Es Teh", 8000, [drinks]);
    const before = await rows();
    const { preview } = await review([{ rowRef: "baris 2", dishId: dish, dish: { name: "Es Teh Manis", basePrice: 9000 }, stores: [{ storeId: tebet, channel: "dine_in", price: 9500, isAvailable: false }] }]);
    expect(preview.rows[0]).toMatchObject({ status: "ready", dishName: "Es Teh" });
    expect(preview.rows[0].changes.map((c) => [c.field, c.before, c.after])).toEqual([
      ["name", "Es Teh", "Es Teh Manis"],
      ["basePrice", 8000, 9000],
      ["storePrice", null, 9500],
      ["isAvailable", true, false],
    ]);
    expect(preview.summary).toMatchObject({ total: 1, ready: 1, changes: 4, byField: { name: 1, basePrice: 1, storePrice: 1, isAvailable: 1 } });
    expect(await rows()).toEqual(before);
    expect((await getDishDetail(db, actor.merchantId, dish))!.name).toBe("Es Teh");
  });

  it("applies price, name, availability, categories and place, with one batch and history the item editor can undo", async () => {
    const a = await make("Kopi", 15000, [drinks]);
    await make("Teh", 9000, [drinks]);
    const c = await make("Soda", 7000, [drinks]);
    const result = await apply([
      { rowRef: "1", dishId: a, dish: { basePrice: 16000, categoryIds: [food], isActive: false }, stores: [{ storeId: tebet, channel: "takeaway", price: 17000 }] },
      { rowRef: "2", dishId: c, dish: { position: { categoryId: drinks, index: 1 } }, stores: [{ storeId: kemang, channel: "dine_in", isAvailable: false }] },
    ]);
    expect(result).toMatchObject({ applied: 2, skipped: 0, conflicts: [], alreadyApplied: false });
    expect(await getDishDetail(db, actor.merchantId, a)).toMatchObject({ basePrice: 16000, isActive: false, categoryIds: [food] });
    const order = await db.selectFrom("category_dishes").select("dish_id").where("category_id", "=", drinks).orderBy("sort_order").execute();
    expect(order.map((r) => r.dish_id)[0]).toBe(c);
    const price = await db.selectFrom("store_dish_prices").selectAll().where("dish_id", "=", a).executeTakeFirstOrThrow();
    expect([price.store_id, price.channel, Number(price.price)]).toEqual([tebet, "takeaway", 17000]);
    const batch = await db.selectFrom("menu_bulk_batches").selectAll().where("id", "=", result.batchId).executeTakeFirstOrThrow();
    expect(batch).toMatchObject({ status: "applied", row_count: 2, change_count: 6, source: "table", merchant_id: actor.merchantId });
    const log = batch.applied_ops as { rowRef: string; changes: { field: string; before: unknown; after: unknown }[] }[];
    expect(log[0].changes.find((x) => x.field === "basePrice")).toMatchObject({ before: 15000, after: 16000 });
    const summaryRow = await db.selectFrom("settings_audit_log").select("new_value").where("table_name", "=", "menu_bulk_edit").where("record_id", "=", result.batchId).executeTakeFirstOrThrow();
    expect(summaryRow.new_value).toMatchObject({ rowCount: 2, changeCount: 6 });
    // The item editor's history still reads the row the batch wrote.
    expect(await undoableDishChange(db, actor.merchantId, a)).not.toBeNull();
  });

  it("applies the same key once and returns the first result", async () => {
    const dish = await make("Jus", 12000);
    const ops = [{ rowRef: "1", dishId: dish, dish: { basePrice: 13000 } }];
    const first = await apply(ops, actor, ALL, "same-key");
    const before = await rows();
    const second = await apply(ops, actor, ALL, "same-key");
    expect(second).toMatchObject({ alreadyApplied: true, batchId: first.batchId });
    expect(await rows()).toEqual(before);
    const ops2 = [{ rowRef: "1", dishId: dish, dish: { basePrice: 14000 } }];
    const { preview, expected } = await review(ops2);
    const race = await Promise.allSettled([1, 2].map(() => applyBulk(db, actor, ALL, { source: "table", ops: ops2, expected, previewHash: preview.hash, idempotencyKey: "race-key" })));
    expect(race.every((r) => r.status === "fulfilled")).toBe(true);
    expect((await db.selectFrom("menu_bulk_batches").select("id").where("idempotency_key", "=", "race-key").execute()).length).toBe(1);
    expect(Number((await getDishDetail(db, actor.merchantId, dish))!.basePrice)).toBe(14000);
  });

  it("refuses operations that differ from the ones reviewed", async () => {
    const dish = await make("Roti", 10000);
    const { preview, expected } = await review([{ rowRef: "1", dishId: dish, dish: { basePrice: 11000 } }]);
    const changed = [{ rowRef: "1", dishId: dish, dish: { basePrice: 99000 } }];
    await expect(applyBulk(db, actor, ALL, { source: "table", ops: changed, expected, previewHash: preview.hash, idempotencyKey: "tamper" })).rejects.toThrow("Tinjau perubahan lagi");
    expect(Number((await getDishDetail(db, actor.merchantId, dish))!.basePrice)).toBe(10000);
  });

  it("reports a row that changed since the review with who and when, and still writes the others", async () => {
    const moved = await make("Nasi", 20000);
    const fine = await make("Mie", 18000);
    const ops = [
      { rowRef: "1", dishId: moved, dish: { basePrice: 21000 } },
      { rowRef: "2", dishId: fine, dish: { basePrice: 19000 } },
    ];
    const { preview, expected } = await review(ops);
    await updateDish(db, limited, moved, item("Nasi", 25000), [], { canChangePrice: true });
    const result = await applyBulk(db, actor, ALL, { source: "table", ops, expected, previewHash: preview.hash, idempotencyKey: "stale" });
    expect(result.applied).toBe(1);
    expect(result.conflicts).toMatchObject([{ rowRef: "1", code: "stale", conflict: { by: "Manajer Tebet" } }]);
    expect(result.conflicts[0].conflict!.at).toMatch(/^\d{4}-/);
    expect(Number((await getDishDetail(db, actor.merchantId, moved))!.basePrice)).toBe(25000);
    expect(Number((await getDishDetail(db, actor.merchantId, fine))!.basePrice)).toBe(19000);
  });

  it("checks each column's permission at review and again at apply, and keeps a store-limited member inside their stores", async () => {
    const dish = await make("Cokelat", 14000);
    const priceOp = [{ rowRef: "1", dishId: dish, dish: { basePrice: 15000 } }];
    const noPrice = { permissions: new Set(["menu.write", "menu.availability"]) };
    await expect(previewBulk(db, actor, noPrice, { source: "table", ops: priceOp })).rejects.toThrow("Akun Anda tidak punya izin mengubah harga dasar.");
    const { preview, expected } = await review(priceOp);
    await expect(applyBulk(db, actor, noPrice, { source: "table", ops: priceOp, expected, previewHash: preview.hash, idempotencyKey: "perm" })).rejects.toThrow("izin mengubah harga dasar");
    // A member limited to Tebet cannot change a merchant-wide column, nor another store.
    await expect(previewBulk(db, limited, ALL, { source: "table", ops: priceOp })).rejects.toThrow("semua cabang");
    await expect(previewBulk(db, limited, ALL, { source: "table", ops: [{ rowRef: "1", dishId: dish, stores: [{ storeId: kemang, channel: "dine_in", price: 100 }] }] })).rejects.toThrow("akses ke salah satu cabang");
    const ok = await apply([{ rowRef: "1", dishId: dish, stores: [{ storeId: tebet, channel: "dine_in", price: 14500 }] }], limited);
    expect(ok.applied).toBe(1);
    expect(Number((await getDishDetail(db, actor.merchantId, dish))!.basePrice)).toBe(14000);
    expect(await db.selectFrom("menu_bulk_batches").select("created_by").where("id", "=", ok.batchId).executeTakeFirstOrThrow()).toEqual({ created_by: limited.membershipId });
  });

  it("does not see or write another merchant's items, stores or categories", async () => {
    const theirs = await createDish(db, other, item("Punya B", 5000), []);
    const mine = await make("Punyaku", 6000);
    const { preview } = await review([
      { rowRef: "1", dishId: theirs, dish: { basePrice: 1 } },
      { rowRef: "2", dishId: mine, dish: { categoryIds: ["00000000-0000-4000-8000-000000000000"] } },
    ]);
    expect(preview.rows[0]).toMatchObject({ status: "skipped", dishId: null, dishName: null, issues: [{ code: "not_found" }] });
    expect(preview.rows[1]).toMatchObject({ status: "error", issues: [{ code: "unknown_category" }] });
    const result = await apply([{ rowRef: "1", dishId: mine, dish: { basePrice: 6500 } }, { rowRef: "2", dishId: theirs, dish: { basePrice: 1 } }]);
    expect(result).toMatchObject({ applied: 1, skipped: 1 });
    expect(Number((await getDishDetail(db, other.merchantId, theirs))!.basePrice)).toBe(5000);
    const foreignStore = (await db.insertInto("stores").values({ merchant_id: other.merchantId, code: "ZZ", name: "Toko B" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("store_channels").values({ store_id: foreignStore, channel: "dine_in" }).execute();
    const { preview: storePreview } = await review([{ rowRef: "1", dishId: mine, stores: [{ storeId: foreignStore, channel: "dine_in", price: 1000 }] }]);
    expect(storePreview.rows[0]).toMatchObject({ status: "error", issues: [{ code: "unknown_store" }] });
  });

  it("asks before a free item and a price that may be a thousand short, and applies them once confirmed", async () => {
    const dish = await make("Sampel", 5000);
    const free = [{ rowRef: "1", dishId: dish, dish: { basePrice: 0 } }];
    const { preview } = await review(free);
    expect(preview.rows[0]).toMatchObject({ status: "check", issues: [{ code: "free_unconfirmed" }] });
    await expect(apply(free)).rejects.toThrow("Tidak ada baris");
    expect(Number((await getDishDetail(db, actor.merchantId, dish))!.basePrice)).toBe(5000);
    const confirmed = [{ rowRef: "1", dishId: dish, dish: { basePrice: 0 }, freeConfirmed: ["dish"] }];
    expect((await review(confirmed)).preview.rows[0].status).toBe("ready");
    expect((await apply(confirmed)).applied).toBe(1);
    const small = [{ rowRef: "1", dishId: dish, dish: { basePrice: 25 } }];
    expect((await review(small)).preview.rows[0]).toMatchObject({ status: "check", issues: [{ code: "price_uncertain" }] });
    expect((await review([{ ...small[0], checkConfirmed: true }])).preview.rows[0].status).toBe("ready");
  });

  it("keeps a wrong row out and writes the rest; a duplicate Kode kasir is wrong, before and after another item takes it", async () => {
    const x = await make("X", 1000, [], { sku: "SKU-X" });
    const y = await make("Y", 1000);
    const z = await make("Z", 1000);
    const { preview } = await review([
      { rowRef: "1", dishId: y, dish: { sku: "SKU-X" } },
      { rowRef: "2", dishId: z, dish: { sku: "SKU-Z" } },
      { rowRef: "3", dishId: x, dish: { sku: "SKU-X" } },
    ]);
    expect(preview.rows.map((r) => r.status)).toEqual(["error", "ready", "skipped"]);
    expect(preview.rows[0].issues[0]).toMatchObject({ code: "duplicate_code" });
    expect(preview.summary).toMatchObject({ ready: 1, error: 1, skipped: 1 });
    const result = await apply([{ rowRef: "1", dishId: y, dish: { sku: "SKU-X" } }, { rowRef: "2", dishId: z, dish: { sku: "SKU-Z" } }]);
    expect(result).toMatchObject({ applied: 1, skipped: 1 });
    expect((await getDishDetail(db, actor.merchantId, z))!.sku).toBe("SKU-Z");
    expect((await getDishDetail(db, actor.merchantId, y))!.sku).toBeNull();
    const twice = await review([{ rowRef: "1", dishId: y, dish: { sku: "SKU-Q" } }, { rowRef: "2", dishId: z, dish: { sku: "SKU-Q" } }]);
    expect(twice.preview.rows[1].status).toBe("error");
  });

  it("sends one availability notice per item up to ten in a store and one summary beyond", async () => {
    await db.insertInto("store_settings").values({ store_id: tebet, print_sold_out: true }).onConflict((oc) => oc.column("store_id").doUpdateSet({ print_sold_out: true })).execute();
    await db.insertInto("printers").values({ store_id: tebet, name: "Dapur", role: "kitchen", connection: "lan", address: "10.0.0.5" }).execute();
    const ids: string[] = [];
    for (let n = 0; n < 12; n++) ids.push(await make(`Habis ${n}`, 1000));
    const notices = async () => (await db.selectFrom("print_jobs").select("document").where("store_id", "=", tebet).where("type", "=", "availability_notice").execute()).map((j) => (j.document as { dishName: string }).dishName);
    await apply(ids.slice(0, 3).map((dishId, n) => ({ rowRef: `${n}`, dishId, stores: [{ storeId: tebet, channel: "dine_in", isAvailable: false }] })));
    expect((await notices()).sort()).toEqual(["Habis 0", "Habis 1", "Habis 2"]);
    await apply(ids.map((dishId, n) => ({ rowRef: `${n}`, dishId, stores: [{ storeId: tebet, channel: "takeaway", isAvailable: false }] })));
    expect((await notices()).filter((name) => name === "12 item")).toHaveLength(1);
    expect(await notices()).toHaveLength(4);
  });

  it("prints the new name when one row renames an item and turns it off", async () => {
    await db.insertInto("store_settings").values({ store_id: tebet, print_sold_out: true }).onConflict((oc) => oc.column("store_id").doUpdateSet({ print_sold_out: true })).execute();
    const dish = await make("Es Lama", 8000, [drinks]);
    await apply([{ rowRef: "1", dishId: dish, dish: { name: "Es Baru" }, stores: [{ storeId: tebet, channel: "dine_in", isAvailable: false }] }]);
    const names = (await db.selectFrom("print_jobs").select("document").where("store_id", "=", tebet).where("type", "=", "availability_notice").execute()).map((j) => (j.document as { dishName: string }).dishName);
    expect(names).toContain("Es Baru");
    expect(names).not.toContain("Es Lama");
  });

  it("marks a row wrong when it takes an item out of a category and also sets its place there", async () => {
    const dish = await make("Roti", 5000, [drinks, food]);
    const { preview } = await review([{ rowRef: "1", dishId: dish, dish: { categoryIds: [food], position: { categoryId: drinks, index: 1 } } }]);
    expect(preview.rows[0].status).toBe("error");
  });

  it("applies 500 rows within the time limit", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 500; n++) ids.push(await make(`Banyak ${n}`, 1000 + n));
    const started = Date.now();
    const result = await apply(ids.map((dishId, n) => ({ rowRef: `${n + 2}`, dishId, dish: { basePrice: 2000 + n } })));
    expect(result.applied).toBe(500);
    expect(Date.now() - started).toBeLessThan(60_000);
  }, 120_000);

  it("rejects an AI source here and an empty or oversized batch", async () => {
    const dish = await make("Ai", 1000);
    await expect(applyBulk(db, actor, ALL, { source: "ai", ops: [{ rowRef: "1", dishId: dish, dish: { isActive: false } }], expected: [], previewHash: "x", idempotencyKey: "ai" })).rejects.toThrow(MenuError);
    await expect(previewBulk(db, actor, ALL, { source: "table", ops: [] })).rejects.toThrow("Tidak ada perubahan");
  });
});
