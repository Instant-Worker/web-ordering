import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { PromotionConfigError, checkPromotionInput, createPromotion, getPromotion, listPromotions, promotionStatus, setPromotionActive, updatePromotion } =
  await import("@/server/promotions/admin");
type PromotionInput = import("@/server/promotions/admin").PromotionInput;

const DISH = "0d000000-0000-4000-8000-000000000001";

const base: PromotionInput = {
  name: "Hemat 10%",
  kind: "bill_discount",
  valueType: "percent",
  value: 10,
  maxDiscount: 20_000,
  minSpend: 100_000,
  channels: null,
  storeIds: null,
  startsOn: "2026-10-01",
  endsOn: "2026-10-31",
  daysOfWeek: null,
  timeStart: null,
  timeEnd: null,
  memberOnly: false,
  usageLimit: null,
  perCustomerLimit: null,
  buyQty: null,
  getQty: null,
  rewardDishId: null,
  targetDishIds: [],
  targetCategoryIds: [],
  isActive: true,
};

const problem = (input: Partial<PromotionInput>) => {
  try {
    checkPromotionInput({ ...base, ...input });
  } catch (error) {
    if (error instanceof PromotionConfigError) return error.message;
    throw error;
  }
  return null;
};

describe("checking a promo from Studio", () => {
  it("accepts each kind with what it needs, and tidies days, channels and ids", () => {
    expect(problem({})).toBeNull();
    const tidy = checkPromotionInput({ ...base, name: "  Hemat   10% ", daysOfWeek: [1, 2, 3, 4, 5, 6, 7], channels: ["takeaway", "dine_in"] });
    expect(tidy).toMatchObject({ name: "Hemat 10%", daysOfWeek: null, channels: null });
    expect(checkPromotionInput({ ...base, daysOfWeek: [5, 1, 5] }).daysOfWeek).toEqual([1, 5]);
    expect(problem({ kind: "special_price", valueType: "fixed_price", value: 15_000, maxDiscount: null, targetDishIds: [DISH] })).toBeNull();
    expect(problem({ kind: "buy_x_get_y", value: 100, buyQty: 2, getQty: 1, maxDiscount: null, targetDishIds: [DISH] })).toBeNull();
    expect(problem({ kind: "free_item", valueType: "free_item", value: 1, maxDiscount: null, rewardDishId: DISH })).toBeNull();
    // Fields a kind does not use are dropped, not kept silently.
    expect(checkPromotionInput({ ...base, buyQty: 2, getQty: 1, rewardDishId: DISH })).toMatchObject({ buyQty: null, getQty: null, rewardDishId: null });
  });

  it("refuses values that do not fit the kind or are out of range", () => {
    expect(problem({ value: 0 })).toBe("Persen antara 1 dan 100.");
    expect(problem({ value: 101 })).toBe("Persen antara 1 dan 100.");
    expect(problem({ valueType: "amount", value: 5_000 })).toBe("Maksimal potongan hanya untuk potongan persen.");
    expect(problem({ valueType: "fixed_price" })).toBe("Bentuk potongan tidak cocok dengan jenis promo.");
    expect(problem({ kind: "dish_discount", targetDishIds: [] })).toBe("Pilih minimal satu item atau kategori.");
    expect(problem({ targetDishIds: [DISH] })).toBe("Promo ini tidak memakai pilihan item atau kategori.");
    expect(problem({ kind: "free_item", valueType: "free_item", value: 1, maxDiscount: null })).toBe("Pilih item yang digratiskan.");
    expect(problem({ kind: "buy_x_get_y", value: 100, buyQty: 0, getQty: 1, maxDiscount: null, targetDishIds: [DISH] })).toBe("Jumlah beli antara 1 dan 20.");
    expect(problem({ minSpend: 1.5 })).toBe("Minimal belanja harus angka rupiah bulat.");
  });

  it("refuses a period, day or time window that cannot run", () => {
    expect(problem({ startsOn: "2026-11-01", endsOn: "2026-10-31" })).toBe("Tanggal selesai harus sama atau setelah tanggal mulai.");
    expect(problem({ startsOn: "2026-02-30" })).toBe("Tanggal mulai tidak valid.");
    expect(problem({ daysOfWeek: [] })).toBe("Pilih minimal satu hari.");
    expect(problem({ daysOfWeek: [8] })).toBe("Hari tidak dikenal.");
    expect(problem({ timeStart: "10:00", timeEnd: null })).toBe("Isi jam mulai dan jam selesai, atau kosongkan keduanya.");
    expect(problem({ timeStart: "22:00", timeEnd: "02:00" })).toBe("Jam selesai harus setelah jam mulai, di hari yang sama.");
    expect(problem({ channels: [] })).toBe("Pilih minimal satu cara pesan.");
    expect(problem({ channels: ["gofood"] })).toBe("Cara pesan tidak dikenal.");
    // #484: the message names the upper limit too, so 1.000.001 is not refused with "1 atau lebih".
    expect(problem({ usageLimit: 0 })).toBe("Kuota harus angka bulat 1 sampai 1.000.000.");
    expect(problem({ usageLimit: 1_000_001 })).toBe("Kuota harus angka bulat 1 sampai 1.000.000.");
    expect(problem({ perCustomerLimit: 1_000_001 })).toBe("Batas per tamu harus angka bulat 1 sampai 1.000.000.");
  });

  it("calls a promo active when today is in its period at one of its stores", () => {
    const rule = { isActive: true, startsOn: "2026-10-01", endsOn: "2026-10-31" };
    expect(promotionStatus(rule, ["2026-10-01"])).toBe("active");
    expect(promotionStatus(rule, ["2026-09-30"])).toBe("scheduled");
    expect(promotionStatus(rule, ["2026-11-01"])).toBe("ended");
    // A WITA store already in October while the WIB store is not.
    expect(promotionStatus(rule, ["2026-09-30", "2026-10-01"])).toBe("active");
    expect(promotionStatus({ ...rule, isActive: false }, ["2026-10-05"])).toBe("off");
    expect(promotionStatus(rule, [])).toBe("no_store");
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("promos in Studio against PostgreSQL", () => {
  let db: Kysely<DB>;
  const ids = { a: "", b: "", storeA: "", storeB: "", dishA: "", dishB: "", categoryA: "", limited: "" };

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    for (const [key, slug] of [["a", "nostro"], ["b", "kopi-lain"]] as const) {
      ids[key] = (await db.insertInto("merchants").values({ name: slug, slug }).returning("id").executeTakeFirstOrThrow()).id;
    }
    ids.storeA = (await db.insertInto("stores").values({ merchant_id: ids.a, code: "TBT", name: "Tebet" }).returning("id").executeTakeFirstOrThrow()).id;
    ids.storeB = (await db.insertInto("stores").values({ merchant_id: ids.b, code: "KMG", name: "Kemang", timezone: "Asia/Makassar" }).returning("id").executeTakeFirstOrThrow()).id;
    ids.dishA = (await db.insertInto("dishes").values({ merchant_id: ids.a, name: "Kopi Susu Gula Aren", base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
    ids.dishB = (await db.insertInto("dishes").values({ merchant_id: ids.b, name: "Kopi Tubruk", base_price: 15_000 }).returning("id").executeTakeFirstOrThrow()).id;
    ids.categoryA = (await db.insertInto("categories").values({ merchant_id: ids.a, name: "Specialties" }).returning("id").executeTakeFirstOrThrow()).id;

    // A store manager who manages Tebet only.
    const role = await db.insertInto("roles").values({ merchant_id: ids.a, name: "Manajer toko" }).returning("id").executeTakeFirstOrThrow();
    const user = await db.insertInto("users").values({ email: "manajer@nostro.test", full_name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    ids.limited = (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: ids.a, role_id: role.id, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("membership_stores").values({ merchant_id: ids.a, membership_id: ids.limited, store_id: ids.storeA }).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const owner = () => ({ merchantId: ids.a, membershipId: null });

  it("saves a special price with its dishes, categories and stores, and reads back exactly what was saved", async () => {
    const id = await createPromotion(db, owner(), {
      ...base,
      name: "Kopi 15rb",
      kind: "special_price",
      valueType: "fixed_price",
      value: 15_000,
      maxDiscount: null,
      minSpend: 0,
      storeIds: [ids.storeA],
      channels: ["takeaway"],
      daysOfWeek: [1],
      timeStart: "07:00",
      timeEnd: "10:00",
      targetDishIds: [ids.dishA],
      targetCategoryIds: [ids.categoryA],
      perCustomerLimit: 1,
    });
    expect(await getPromotion(db, ids.a, id)).toMatchObject({
      name: "Kopi 15rb",
      kind: "special_price",
      valueType: "fixed_price",
      value: 15_000,
      storeIds: [ids.storeA],
      channels: ["takeaway"],
      startsOn: "2026-10-01",
      endsOn: "2026-10-31",
      daysOfWeek: [1],
      timeStart: "07:00",
      timeEnd: "10:00",
      targetDishIds: [ids.dishA],
      targetCategoryIds: [ids.categoryA],
      perCustomerLimit: 1,
      isActive: true,
    });

    await updatePromotion(db, owner(), id, { ...base, name: "Hemat 10%", storeIds: null });
    expect(await getPromotion(db, ids.a, id)).toMatchObject({ kind: "bill_discount", storeIds: null, targetDishIds: [], targetCategoryIds: [], timeStart: null });
    await setPromotionActive(db, owner(), id, false);
    expect((await getPromotion(db, ids.a, id))?.isActive).toBe(false);
    const audit = await db.selectFrom("settings_audit_log").select("table_name").where("record_id", "=", id).execute();
    expect(audit).toHaveLength(3);
  });

  it("never reads, changes or names another merchant's promo, store or dish", async () => {
    const theirs = await createPromotion(db, { merchantId: ids.b, membershipId: null }, { ...base, name: "Punya Kopi Lain" });
    expect(await getPromotion(db, ids.a, theirs)).toBeNull();
    expect((await listPromotions(db, ids.a, new Date())).map((p) => p.rule.name)).not.toContain("Punya Kopi Lain");
    await expect(updatePromotion(db, owner(), theirs, base)).rejects.toThrow("Promo tidak ditemukan.");
    await expect(setPromotionActive(db, owner(), theirs, false)).rejects.toThrow("Promo tidak ditemukan.");
    expect((await getPromotion(db, ids.b, theirs))?.isActive).toBe(true);

    await expect(createPromotion(db, owner(), { ...base, storeIds: [ids.storeB] })).rejects.toThrow("Toko tidak ditemukan.");
    await expect(
      createPromotion(db, owner(), { ...base, kind: "dish_discount", maxDiscount: null, targetDishIds: [ids.dishB] }),
    ).rejects.toThrow("Item menu tidak ditemukan.");
    await expect(
      createPromotion(db, owner(), { ...base, kind: "free_item", valueType: "free_item", value: 1, maxDiscount: null, rewardDishId: ids.dishB }),
    ).rejects.toThrow("Item menu tidak ditemukan.");
  });

  it("refuses staff who manage only some stores", async () => {
    await expect(createPromotion(db, { merchantId: ids.a, membershipId: ids.limited }, base)).rejects.toThrow(/hanya mengelola toko tertentu/);
  });

  it("lists promos with their status in each store's timezone and their uses", async () => {
    const id = await createPromotion(db, { merchantId: ids.b, membershipId: null }, { ...base, name: "Oktober", startsOn: "2026-10-01" });
    // 23:30 WIB on 30 September is already 1 October at the WITA store.
    const items = await listPromotions(db, ids.b, new Date("2026-09-30T23:30:00+07:00"));
    const item = items.find((p) => p.rule.id === id)!;
    expect(item).toMatchObject({ status: "active", uses: 0, discounted: 0 });

    const order = await db
      .insertInto("orders")
      .values({ merchant_id: ids.b, store_id: ids.storeB, channel: "takeaway", business_date: "2026-10-01", order_no: "W-1", rounding_mode: "none", status: "placed" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("order_discounts").values({ order_id: order.id, promotion_id: id, name: "Oktober", amount: 4_500 }).execute();
    const after = (await listPromotions(db, ids.b, new Date("2026-10-02T12:00:00+07:00"))).find((p) => p.rule.id === id)!;
    expect(after).toMatchObject({ uses: 1, discounted: 4_500 });
    await db.updateTable("orders").set({ status: "cancelled" }).where("id", "=", order.id).execute();
    expect((await listPromotions(db, ids.b, new Date("2026-10-02T12:00:00+07:00"))).find((p) => p.rule.id === id)).toMatchObject({ uses: 0, discounted: 0 });
  });
});
