import path from "node:path";
import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { branchCode, timezoneFromAddress } from "@/lib/stores/branch";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const config = await import("@/server/stores/config");
const { STARTER_ROLES } = await import("@/server/staff/roles");
const { createBranch, getBranchCopyRecord, parseBranchInput } = await import("@/server/stores/create-branch");

describe("new store helpers", () => {
  it("makes the code from the words that are not the merchant's name", () => {
    expect(branchCode("Nostro Cafe Kemang", "Nostro Cafe", [])).toBe("KEMANG");
    expect(branchCode("Bogor Tajur", "Kopi Sari", ["PAJAJARAN"])).toBe("BOGORTAJUR");
    expect(branchCode("Nostro Cafe Kemang", "Nostro Cafe", ["kemang", "KEMANG-2"])).toBe("KEMANG-3");
    expect(branchCode("Nostro Cafe Indy Bintaro Jaya", "Nostro Cafe", [])).toBe("INDYBINTAROJ");
    expect(branchCode("Nostro Cafe", "Nostro Cafe", [])).toBe("NOSTROCAFE");
    expect(branchCode("Kafé Ümbul", "X", [])).toBe("KAFEUMBUL");
    expect(branchCode("<script>", "X", [])).toBe("SCRIPT");
    expect(branchCode("!!!", "X", [])).toBe("CABANG");
    expect(branchCode("Nostro Cafe Indy Bintaro Jaya", "Nostro Cafe", ["INDYBINTAROJ"])).toBe("INDYBINTAR-2");
  });

  it("reads WITA and WIT from the address, else keeps the fallback", () => {
    expect(timezoneFromAddress("Jl. Sunset Road 8, Kuta, Badung, Bali")).toBe("Asia/Makassar");
    expect(timezoneFromAddress("Jl. Pettarani, Makassar")).toBe("Asia/Makassar");
    expect(timezoneFromAddress("Jl. Raya Abepura, Jayapura, Papua")).toBe("Asia/Jayapura");
    expect(timezoneFromAddress("Jl. Pajajaran 10, Bogor")).toBe("Asia/Jakarta");
    expect(timezoneFromAddress("", "Asia/Makassar")).toBe("Asia/Makassar");
    // A word that only contains a name does not count.
    expect(timezoneFromAddress("Jl. Kebalian 3, Jakarta")).toBe("Asia/Jakarta");
    // A street named after an island does not move the store (review 5564628400 of #202).
    expect(timezoneFromAddress("Jl. Bali 8, Bandung")).toBe("Asia/Jakarta");
    expect(timezoneFromAddress("Jl. Lombok 5, Bandung")).toBe("Asia/Jakarta");
    expect(timezoneFromAddress("Jl. Sulawesi 12, Jakarta Pusat")).toBe("Asia/Jakarta");
    expect(timezoneFromAddress("Jl. Ambon 7, Jakarta")).toBe("Asia/Jakarta");
    expect(timezoneFromAddress("Jl. Kemang Raya 5, Jakarta Selatan")).toBe("Asia/Jakarta");
    // The city and province still count, also with a postcode glued on or a country after them, or no comma.
    expect(timezoneFromAddress("Jl. Gatot Subroto 1, Denpasar, Bali")).toBe("Asia/Makassar");
    expect(timezoneFromAddress("Jl. Raya 2, Makassar, Sulawesi Selatan 90111")).toBe("Asia/Makassar");
    expect(timezoneFromAddress("Jl. Sudirman, Jakarta, Indonesia")).toBe("Asia/Jakarta");
    expect(timezoneFromAddress("Jayapura")).toBe("Asia/Jayapura");
    // A pasted Maps address: the postcode and the country are their own parts (review 5564817177).
    expect(timezoneFromAddress("Jl. Pantai Kuta No. 8, Kuta, Kabupaten Badung, Bali, 80361, Indonesia")).toBe("Asia/Makassar");
    expect(timezoneFromAddress("Jl. Danau Tamblingan 12, Denpasar Selatan, Denpasar, Bali, 80226, Indonesia")).toBe("Asia/Makassar");
    expect(timezoneFromAddress("Jl. Sultan Hasanuddin 5, Makassar, Sulawesi Selatan, 90111, Indonesia")).toBe("Asia/Makassar");
    expect(timezoneFromAddress("Jl. Teuku Umar 9, Denpasar, Bali, 80113, Indonesia")).toBe("Asia/Makassar");
    expect(timezoneFromAddress("Jl. Bali 8, Bandung, 40115, Indonesia")).toBe("Asia/Jakarta");
    // Only a street and a postcode: the street is still not read.
    expect(timezoneFromAddress("Jl. Bali 8, 40115")).toBe("Asia/Jakarta");
  });

  it("refuses a form without a way to order, a bad table count or key", () => {
    const raw = { name: "Kemang", address: "", source: "", tables: "12", creationKey: randomUUID(), dineIn: true, takeaway: true };
    expect(parseBranchInput(raw).tableCount).toBe(12);
    expect(parseBranchInput({ ...raw, dineIn: false }).tableCount).toBe(0);
    expect(() => parseBranchInput({ ...raw, dineIn: false, takeaway: false })).toThrow(/cara pesan/);
    expect(() => parseBranchInput({ ...raw, tables: "101" })).toThrow(/Jumlah meja/);
    expect(() => parseBranchInput({ ...raw, tables: "-1" })).toThrow(/Jumlah meja/);
    expect(() => parseBranchInput({ ...raw, creationKey: "x" })).toThrow();
    expect(() => parseBranchInput({ ...raw, source: "1 OR 1=1" })).toThrow(/sumber/);
  });

  it("reads 'Toko ini tidak melayani bawa pulang sama sekali', which cannot go with Bawa pulang (PM decision on #355)", () => {
    const raw = { name: "Kemang", address: "", source: "", tables: "", creationKey: randomUUID(), dineIn: true, takeaway: false };
    expect(parseBranchInput(raw).noTakeaway).toBe(false);
    expect(parseBranchInput({ ...raw, noTakeaway: true }).noTakeaway).toBe(true);
    expect(() => parseBranchInput({ ...raw, takeaway: true, noTakeaway: true })).toThrow(/tidak melayani bawa pulang/);
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("making a store in one screen against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let limited: { merchantId: string; membershipId: string | null };
  let tebet: string;
  let otherStore: string;
  const all = () => true;
  const form = (extra: Partial<Parameters<typeof parseBranchInput>[0]> = {}) =>
    parseBranchInput({ name: "Nostro Cafe Kemang", address: "Jl. Kemang Raya 5", source: "", tables: "12", creationKey: randomUUID(), dineIn: true, takeaway: true, ...extra });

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
        { name: "Nostro Cafe", slug: "nostro" },
        { name: "Lain", slug: "lain" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    // Sign-up turns Tunai on (starterChannels); a store paid at the counter needs it (review 5566249844 of #201).
    await db.insertInto("merchant_payment_methods").values({ merchant_id: a.id, payment_method_code: "cash_at_counter" }).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const input = (code: string, name: string, timezone = "") => config.parseStoreInput({ code, name, address: "", phone: "", timezone, isActive: true });
    tebet = await config.createStore(db, owner, input("TBT", "Nostro Cafe Tebet", "Asia/Makassar"));
    otherStore = await config.createStore(db, other, input("X", "Toko Lain"));
    await config.saveStoreHours(db, owner, tebet, [{ day: 1, open: "08:00", close: "22:00" }]);
    // Paid at the counter, so the copy needs no online payment method.
    await config.saveStoreChannel(db, owner, tebet, {
      channel: "dine_in",
      isEnabled: true,
      paymentTiming: "pay_at_counter",
      dineInMode: "table_qr",
      minOrderAmount: 0,
      callWaiter: true,
      requestBill: false,
      formTemplateId: null,
    }, { mayConfigurePayments: true });
    await config.saveStoreChannel(db, owner, tebet, {
      channel: "takeaway",
      isEnabled: true,
      paymentTiming: "pay_at_counter",
      dineInMode: null,
      minOrderAmount: 25000,
      callWaiter: false,
      requestBill: false,
      formTemplateId: null,
    }, { mayConfigurePayments: true });

    const user = await db.insertInto("users").values({ email: "m@nostro.test", full_name: "M" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: a.id, membership_id: membership.id, store_id: tebet }).execute();
    limited = { merchantId: a.id, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const tablesOf = (storeId: string) => db.selectFrom("dining_tables").select(["code", "qr_token"]).where("store_id", "=", storeId).orderBy("code").execute();
  const channelsOf = (storeId: string) =>
    db
      .selectFrom("store_channels")
      .select(["channel", "is_enabled", "guest_ordering", "payment_timing", "min_order_amount"])
      .where("store_id", "=", storeId)
      .orderBy("channel")
      .execute();
  /** Per channel: [on at the store (Counter), guests may order it]. */
  const switches = async (storeId: string) => (await channelsOf(storeId)).map((c) => [c.channel, c.is_enabled, c.guest_ordering]);

  it("makes an empty store with its code, zone, channels and table QR at once", async () => {
    const result = await createBranch(db, owner, all, "Nostro Cafe", form({ address: "Jl. Sunset Road, Kuta, Bali", takeaway: false }));
    expect(result.created).toBe(true);
    expect(result.copied).toEqual([]);
    const store = await db.selectFrom("stores").selectAll().where("id", "=", result.storeId).executeTakeFirstOrThrow();
    expect(store).toMatchObject({ code: "KEMANG", name: "Nostro Cafe Kemang", timezone: "Asia/Makassar", merchant_id: owner.merchantId });
    const tables = await tablesOf(result.storeId);
    expect(tables).toHaveLength(12);
    expect(new Set(tables.map((t) => t.qr_token)).size).toBe(12);
    // "Bawa pulang" left out: guests cannot order takeaway, the cashier still can (PM decision on #355).
    expect(await switches(result.storeId)).toEqual([
      ["dine_in", true, true],
      ["takeaway", true, false],
    ]);
  });

  it("switches takeaway off at the till only for a store that does no takeaway at all, and hides dine in from guests when not picked", async () => {
    const none = await createBranch(db, owner, all, "Nostro Cafe", form({ name: "Nostro Cafe Bintaro", takeaway: false, noTakeaway: true }));
    expect(await switches(none.storeId)).toEqual([
      ["dine_in", true, true],
      ["takeaway", false, false],
    ]);
    const takeawayOnly = await createBranch(db, owner, all, "Nostro Cafe", form({ name: "Nostro Cafe Pondok Indah", dineIn: false, tables: "" }));
    expect(await switches(takeawayOnly.storeId)).toEqual([
      ["dine_in", true, false],
      ["takeaway", true, true],
    ]);
  });

  it("returns the first store when the same form is submitted twice, also at once", async () => {
    const once = form({ name: "Nostro Cafe Cipete" });
    const [first, second] = await Promise.all([createBranch(db, owner, all, "Nostro Cafe", once), createBranch(db, owner, all, "Nostro Cafe", once)]);
    expect(first.storeId).toBe(second.storeId);
    expect([first.created, second.created].sort()).toEqual([false, true]);
    const again = await createBranch(db, owner, all, "Nostro Cafe", once);
    expect(again).toMatchObject({ storeId: first.storeId, created: false });
    const rows = await db.selectFrom("stores").select("id").where("name", "=", "Nostro Cafe Cipete").execute();
    expect(rows).toHaveLength(1);
    expect(await tablesOf(first.storeId)).toHaveLength(12);
  });

  it("copies the source's setup with the same price rules, and never its tables", async () => {
    await db.insertInto("dining_tables").values({ store_id: tebet, code: "1", qr_token: randomUUID() }).execute();
    const result = await createBranch(db, owner, all, "Nostro Cafe", form({ name: "Nostro Cafe Serpong", address: "Serpong", source: tebet, tables: "" }));
    expect(result.copied).toEqual(expect.arrayContaining(["hours", "channels"]));
    const store = await db.selectFrom("stores").select(["code", "timezone"]).where("id", "=", result.storeId).executeTakeFirstOrThrow();
    // No zone in the address: the source's.
    expect(store).toEqual({ code: "SERPONG", timezone: "Asia/Makassar" });
    expect(await config.getStoreHours(db, result.storeId)).toEqual([{ day: 1, open: "08:00", close: "22:00" }]);
    const takeaway = (await channelsOf(result.storeId)).find((c) => c.channel === "takeaway");
    expect(takeaway).toMatchObject({ is_enabled: true, payment_timing: "pay_at_counter", min_order_amount: "25000" });
    expect(await tablesOf(result.storeId)).toEqual([]);
    // Changing the new store leaves the source as it was.
    await config.saveStoreHours(db, owner, result.storeId, []);
    expect(await config.getStoreHours(db, tebet)).toHaveLength(1);
  });

  it("says which groups a manager without the money permissions could not copy, and leaves them out (review of #202)", async () => {
    const dish = await db.insertInto("dishes").values({ merchant_id: owner.merchantId, name: "Kopi Susu", base_price: 20000 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("store_dish_prices").values({ store_id: tebet, dish_id: dish.id, channel: "takeaway", price: 18000 }).execute();
    // Tebet's own tax, so a copy of "charges" would show at the new store.
    await db
      .insertInto("charge_rules")
      .values({ merchant_id: owner.merchantId, store_id: tebet, type: "tax", code: "pb1", name: "PB1 10%", sequence: 1, base: "subtotal", rate: "10.000" })
      .execute();
    // And its own payment list: cash at the counter.
    // Made here unless the merchant already has it (main's counter-cash may create it, or not yet).
    await db
      .insertInto("merchant_payment_methods")
      .values({ merchant_id: owner.merchantId, payment_method_code: "cash_at_counter" })
      .onConflict((oc) => oc.doNothing())
      .execute();
    const cash = await db
      .selectFrom("merchant_payment_methods")
      .select("id")
      .where("merchant_id", "=", owner.merchantId)
      .where("payment_method_code", "=", "cash_at_counter")
      .executeTakeFirstOrThrow();
    await db.insertInto("store_payment_methods").values({ store_id: tebet, merchant_payment_method_id: cash.id }).onConflict((oc) => oc.doNothing()).execute();
    const rulesAt = (storeId: string) => db.selectFrom("charge_rules").select("code").where("store_id", "=", storeId).where("archived_at", "is", null).execute();
    const methodsAt = (storeId: string) => db.selectFrom("store_payment_methods").select("merchant_payment_method_id").where("store_id", "=", storeId).execute();
    // The real starter "Manajer toko" role (roles.ts): store.write and availability, no money permissions
    // and no menu.write, so this test changes when the role does.
    const role = STARTER_ROLES.find((r) => r.name === "Manajer toko")!;
    const manager = (code: string) => role.permissions.includes(code);
    const result = await createBranch(db, owner, manager, "Nostro Cafe", form({ name: "Nostro Cafe Pajajaran", source: tebet, tables: "" }));
    expect(result.skipped).toEqual(["charges", "payments", "prices", "menu"]);
    expect(result.copied).toEqual(["hours", "channels", "settings"]);
    expect(await db.selectFrom("store_dish_prices").select("price").where("store_id", "=", result.storeId).execute()).toEqual([]);
    expect(await rulesAt(result.storeId)).toEqual([]);
    expect(await methodsAt(result.storeId)).toEqual([]);
    expect(await config.getStoreHours(db, result.storeId)).toEqual([{ day: 1, open: "08:00", close: "22:00" }]);
    // The store's page reads this record, with the creator's reasons, whoever opens it (review 5564360424).
    const record = await getBranchCopyRecord(db, owner.merchantId, result.storeId);
    expect(record).toMatchObject({ sourceName: "Nostro Cafe Tebet", copied: ["hours", "channels", "settings"] });
    expect(record?.skipped.map((s) => s.group)).toEqual(["charges", "payments", "prices", "menu"]);
    expect(record?.skipped[0].reason).toMatch(/pajak dan biaya/);
    expect(await getBranchCopyRecord(db, other.merchantId, result.storeId)).toBeNull();

    // The owner's copy brings the special price along.
    const full = await createBranch(db, owner, all, "Nostro Cafe", form({ name: "Nostro Cafe Bintaro", source: tebet, tables: "" }));
    expect(full.skipped).toEqual([]);
    expect(full.copied).toContain("prices");
    expect(await db.selectFrom("store_dish_prices").select("price").where("store_id", "=", full.storeId).execute()).toEqual([{ price: "18000" }]);
    expect(await rulesAt(full.storeId)).toEqual([{ code: "pb1" }]);
    expect(await methodsAt(full.storeId)).toEqual(await methodsAt(tebet));
    expect(await methodsAt(full.storeId)).toContainEqual({ merchant_payment_method_id: cash.id });
    expect((await getBranchCopyRecord(db, owner.merchantId, full.storeId))?.skipped).toEqual([]);
  });

  it("refuses store-limited staff and a source of another merchant, leaving nothing", async () => {
    await expect(createBranch(db, limited, all, "Nostro Cafe", form({ name: "Nostro Cafe Depok" }))).rejects.toThrow(/cabang tertentu/);
    await expect(createBranch(db, owner, all, "Nostro Cafe", form({ name: "Nostro Cafe Depok", source: otherStore }))).rejects.toThrow(/sumber/);
    expect(await db.selectFrom("stores").select("id").where("name", "=", "Nostro Cafe Depok").execute()).toEqual([]);
  });

  it("rolls back the store when the tables are refused", async () => {
    await expect(createBranch(db, owner, all, "Nostro Cafe", { ...form({ name: "Nostro Cafe Bekasi" }), tableCount: 101 })).rejects.toThrow(/Jumlah meja/);
    expect(await db.selectFrom("stores").select("id").where("name", "=", "Nostro Cafe Bekasi").execute()).toEqual([]);
  });
});
