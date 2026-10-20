import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { applyMethodOrder, keepLocalOrder, offeredMethodCodes, sameMethodOrder } from "@/lib/stores/method-order";

vi.mock("server-only", () => ({}));

const payments = await import("@/server/payments/methods");
const charges = await import("@/server/charges/rules");
const config = await import("@/server/stores/config");
const { loadStorePricing } = await import("@/server/pricing/store-pricing");
const { computeOrderTotals } = await import("@/server/pricing/order-pricing");
const methodOrder = await import("@/server/stores/payment-order");
const { loadMethodOffers } = await import("@/server/order/menu");

const rule = (over: Partial<Parameters<typeof charges.checkChargeInput>[0]> = {}) => ({
  type: "tax" as const,
  code: "pb1",
  name: "PB1",
  base: "after_discount" as const,
  rate: "10",
  fixedAmount: null,
  isInclusive: false,
  channels: null,
  rounding: "round" as const,
  isActive: true,
  ...over,
});

describe("payment and charge parsing", () => {
  it("reads fee percents as text and refuses floats past two decimals", () => {
    expect(payments.parseFeePercent("0.7")).toBe("0.7");
    expect(payments.parseFeePercent("1,50")).toBe("1.5");
    expect(payments.parseFeePercent("")).toBe("0");
    expect(payments.parseFeePercent("10")).toBe("10");
    expect(() => payments.parseFeePercent("10.01")).toThrow(/paling tinggi/);
    expect(() => payments.parseFeePercent("0.705")).toThrow(/dua angka/);
    expect(() => payments.parseFeePercent("-1")).toThrow();
  });

  it("reads rupiah amounts with thousand separators", () => {
    expect(payments.parseRupiahAmount("25.000", "Batas")).toBe(25000);
    expect(payments.parseRupiahAmount("Rp 1.500.000", "Batas")).toBe(1500000);
    expect(payments.parseRupiahAmount("", "Batas")).toBeNull();
    expect(() => payments.parseRupiahAmount("12,5", "Batas")).toThrow(/tanpa koma/);
  });

  it("reads charge rates up to three decimals, 0 to 100", () => {
    expect(charges.parseRate("11")).toBe("11");
    expect(charges.parseRate("2,5")).toBe("2.5");
    expect(charges.parseRate("0.125")).toBe("0.125");
    expect(charges.parseRate("100")).toBe("100");
    expect(() => charges.parseRate("100.001")).toThrow(/100/);
    expect(() => charges.parseRate("1.2345")).toThrow(/tiga/);
  });

  it("checks a charge rule", () => {
    expect(charges.checkChargeInput(rule({ name: "  PB1   Resto " })).name).toBe("PB1 Resto");
    expect(charges.checkChargeInput(rule({ channels: ["takeaway", "dine_in"] })).channels).toBeNull();
    expect(charges.checkChargeInput(rule({ channels: ["takeaway"] })).channels).toEqual(["takeaway"]);
    expect(() => charges.checkChargeInput(rule({ rate: "5", fixedAmount: 1000 }))).toThrow(/salah satu/);
    expect(() => charges.checkChargeInput(rule({ rate: null, fixedAmount: null }))).toThrow(/salah satu/);
    expect(() => charges.checkChargeInput(rule({ type: "service", isInclusive: true }))).toThrow(/Hanya pajak/);
    expect(() => charges.checkChargeInput(rule({ rate: null, fixedAmount: 2000, isInclusive: true }))).toThrow(/persen/);
    expect(() => charges.checkChargeInput(rule({ code: "PB 1" }))).toThrow(/Kode/);
    expect(() => charges.checkChargeInput(rule({ channels: [] }))).toThrow(/cara pesan/);
    expect(() => charges.checkChargeInput(rule({ type: "delivery" as never }))).toThrow(/Jenis/);
  });

  it("sorts payment methods by a channel's order, skipping codes not offered (#122)", () => {
    const codes = ["cash_at_counter", "gopay", "qris", "va_bca", "va_bni"];
    expect(applyMethodOrder(codes, null)).toEqual(codes);
    expect(applyMethodOrder(codes, [])).toEqual(codes);
    expect(applyMethodOrder(codes, ["va_bni", "ovo", "qris", "va_bni"])).toEqual(["va_bni", "qris", "cash_at_counter", "gopay", "va_bca"]);

    const storeRows = [
      { code: "qris", isEnabled: true, channels: null },
      { code: "va_bca", isEnabled: true, channels: ["takeaway"] },
      { code: "gopay", isEnabled: false, channels: null },
      { code: "ovo", isEnabled: true, channels: null },
    ];
    // The store's own list, its channel limits, and only what the merchant still offers (ovo is off).
    expect(offeredMethodCodes({ storeRows, merchantCodes: codes, channel: "takeaway", order: ["va_bca"] })).toEqual(["va_bca", "qris"]);
    expect(offeredMethodCodes({ storeRows, merchantCodes: codes, channel: "dine_in", order: ["va_bca"] })).toEqual(["qris"]);
    // No list of its own: every method the merchant has on.
    expect(offeredMethodCodes({ storeRows: [], merchantCodes: codes, channel: "dine_in", order: ["qris"] })).toEqual([
      "qris",
      "cash_at_counter",
      "gopay",
      "va_bca",
      "va_bni",
    ]);
  });

  it("keeps an unsaved arrangement when Studio reloads the list (#134 review)", () => {
    const row = (code: string, name = code) => ({ code, name });
    const local = [row("va_bca"), row("qris"), row("gopay")];
    // gopay is gone, cash is new, qris has a new name: the merchant's order stays, new methods last.
    expect(keepLocalOrder(local, [row("cash_at_counter"), row("gopay"), row("qris", "QRIS"), row("va_bca")]).map((r) => [r.code, r.name])).toEqual([
      ["va_bca", "va_bca"],
      ["qris", "QRIS"],
      ["gopay", "gopay"],
      ["cash_at_counter", "cash_at_counter"],
    ]);
    expect(keepLocalOrder(local, [row("qris"), row("cash_at_counter")]).map((r) => r.code)).toEqual(["qris", "cash_at_counter"]);
    expect(sameMethodOrder(local, [row("va_bca"), row("qris"), row("gopay")])).toBe(true);
    expect(sameMethodOrder(local, [row("qris"), row("va_bca"), row("gopay")])).toBe(false);
    expect(sameMethodOrder(local, local.slice(1))).toBe(false);
  });

  it("merges store versions into the merchant order", () => {
    const base = { storeId: null, type: "tax", base: "subtotal", rate: "10", fixedAmount: null, isInclusive: false, channels: null, rounding: "round", isActive: true } as const;
    const rules = [
      { ...base, id: "a", code: "service", name: "Service", sequence: 10 },
      { ...base, id: "b", code: "pb1", name: "PB1", sequence: 20 },
      { ...base, id: "c", code: "pb1", name: "PB1", sequence: 20, storeId: "s1", rate: "11" },
      { ...base, id: "d", code: "service", name: "Service", sequence: 10, storeId: "s2", isActive: false },
    ];
    expect(charges.effectiveRules(rules, "s1").map((r) => [r.code, r.rate, r.isActive])).toEqual([
      ["service", "10", true],
      ["pb1", "11", true],
    ]);
    expect(charges.effectiveRules(rules, "s2").map((r) => [r.code, r.isActive])).toEqual([
      ["service", false],
      ["pb1", true],
    ]);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("payment and charge configuration against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: string | null };
  let limited: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let tebet: string;
  let kemang: string;

  const method = (code: string, over: Partial<{ isEnabled: boolean; feePercent: string; feeFixed: number; feeChargedToCustomer: boolean }> = {}) => ({
    code,
    isEnabled: true,
    feePercent: "0",
    feeFixed: 0,
    feeChargedToCustomer: false,
    ...over,
  });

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
        { name: "Nostro", slug: "nostro" },
        { name: "Lain", slug: "lain" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const input = (code: string, name: string) => config.parseStoreInput({ code, name, address: "", phone: "", timezone: "", isActive: true });
    tebet = await config.createStore(db, owner, input("TBT", "Tebet"));
    kemang = await config.createStore(db, owner, input("KMG", "Kemang"));
    await config.createStore(db, other, input("X", "Lain"));

    // These stores are paid per order, as stores added after the payment gateway is on (#159 defaults to the counter before).
    await db.updateTable("store_channels").set({ payment_timing: "pay_per_order" }).where("store_id", "in", [tebet, kemang]).execute();

    const user = await db.insertInto("users").values({ email: "manajer@nostro.test", full_name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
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

  it("offers catalog methods and saves the merchant's with fees", async () => {
    const catalog = await payments.listCatalog(db);
    expect(catalog.map((m) => m.code)).toContain("qris");
    expect(catalog.map((m) => m.code)).not.toContain("card");
    await payments.saveMerchantMethods(db, owner, [
      method("qris", { feePercent: "0,7" }),
      method("gopay", { feePercent: "2", feeChargedToCustomer: true }),
      method("va_bca", { feeFixed: 4000 }),
      method("cash_at_counter"),
      method("ovo", { isEnabled: false }),
    ]);
    const saved = await payments.getMerchantMethods(db, owner.merchantId);
    expect(saved.map((m) => [m.code, m.isEnabled, m.feePercent, m.feeFixed, m.feeChargedToCustomer])).toEqual([
      ["cash_at_counter", true, "0", 0, false],
      ["gopay", true, "2", 0, true],
      ["qris", true, "0.7", 0, false],
      ["va_bca", true, "0", 4000, false],
    ]);
    expect(await payments.getMerchantMethods(db, other.merchantId)).toEqual([]);
  });

  it("refuses unknown methods, cash fees, nothing enabled and restricted staff", async () => {
    await expect(payments.saveMerchantMethods(db, owner, [method("card")])).rejects.toThrow(/tidak dikenal/);
    await expect(payments.saveMerchantMethods(db, owner, [method("qris"), method("qris")])).rejects.toThrow(/tidak dikenal/);
    await expect(payments.saveMerchantMethods(db, owner, [method("cash_at_counter", { feeFixed: 1000 })])).rejects.toThrow("Tunai di kasir tidak punya biaya.");
    const off = { isEnabled: false };
    await expect(
      payments.saveMerchantMethods(db, owner, ["qris", "gopay", "va_bca", "cash_at_counter"].map((code) => method(code, off))),
    ).rejects.toThrow(/minimal satu/);
    await expect(payments.saveMerchantMethods(db, limited, [method("qris")])).rejects.toThrow(/toko tertentu/);
  });

  // #492: a fee typed for a method that is off is kept for when it is switched on, not dropped silently.
  it("keeps the fee of a method that is switched off", async () => {
    const current = await payments.getMerchantMethods(db, owner.merchantId);
    const keep = current.map((m) => method(m.code, { isEnabled: m.isEnabled, feePercent: m.feePercent, feeFixed: m.feeFixed, feeChargedToCustomer: m.feeChargedToCustomer }));
    await payments.saveMerchantMethods(db, owner, [...keep, method("dana", { isEnabled: false, feeFixed: 4000 })]);
    expect((await payments.getMerchantMethods(db, owner.merchantId)).find((m) => m.code === "dana")).toMatchObject({ isEnabled: false, feeFixed: 4000 });
  });

  it("refuses to leave a pay-per-order channel with only cash", async () => {
    await expect(
      payments.saveMerchantMethods(db, owner, [
        method("qris", { isEnabled: false }),
        method("gopay", { isEnabled: false }),
        method("va_bca", { isEnabled: false }),
      ]),
    ).rejects.toThrow(/(Tebet|Kemang): .*metode online/);
    expect((await payments.getMerchantMethods(db, owner.merchantId)).find((m) => m.code === "qris")?.isEnabled).toBe(true);
  });

  it("gives a store its own list per channel and clears it again", async () => {
    expect(await payments.getStoreMethods(db, owner.merchantId, tebet)).toBeNull();
    await payments.saveStoreMethods(db, owner, tebet, [
      { code: "qris", isEnabled: true, channels: null, minAmount: null, maxAmount: null },
      { code: "va_bca", isEnabled: true, channels: ["takeaway"], minAmount: 50000, maxAmount: null },
      { code: "cash_at_counter", isEnabled: true, channels: ["dine_in", "takeaway"], minAmount: null, maxAmount: null },
    ]);
    const own = await payments.getStoreMethods(db, owner.merchantId, tebet);
    expect(own?.map((m) => [m.code, m.channels, m.minAmount])).toEqual([
      ["qris", null, null],
      ["va_bca", ["takeaway"], 50000],
      ["cash_at_counter", null, null],
    ]);
    await expect(
      payments.saveStoreMethods(db, owner, tebet, [{ code: "ovo", isEnabled: true, channels: null, minAmount: null, maxAmount: null }]),
    ).rejects.toThrow(/semua toko dulu/);
    await expect(
      payments.saveStoreMethods(db, owner, tebet, [{ code: "qris", isEnabled: true, channels: null, minAmount: 5, maxAmount: 1 }]),
    ).rejects.toThrow(/Batas bawah/);
    await expect(
      payments.saveStoreMethods(db, owner, tebet, [
        { code: "qris", isEnabled: true, channels: ["takeaway"], minAmount: null, maxAmount: null },
        { code: "cash_at_counter", isEnabled: true, channels: null, minAmount: null, maxAmount: null },
      ]),
    ).rejects.toThrow(/Tebet: QR meja diatur Bayar tiap pesan/);
    await expect(payments.saveStoreMethods(db, limited, tebet, null)).rejects.toThrow();
    await payments.saveStoreMethods(db, limited, kemang, [{ code: "qris", isEnabled: true, channels: null, minAmount: null, maxAmount: null }]);
    await payments.saveStoreMethods(db, owner, tebet, null);
    expect(await payments.getStoreMethods(db, owner.merchantId, tebet)).toBeNull();
  });

  it("a merchant switch-off counts against stores with their own list", async () => {
    // Kemang offers only QRIS; switching QRIS off everywhere would leave it with nothing online.
    await expect(payments.saveMerchantMethods(db, owner, [method("qris", { isEnabled: false })])).rejects.toThrow(/Kemang/);
  });

  it("orders checkout methods per store and channel, as Servana Order reads them (#122)", async () => {
    const offers = async (store: string, channel: "dine_in" | "takeaway") => (await loadMethodOffers(db, owner.merchantId, store, channel)).map((o) => o.code);
    // Its own fixtures, so it passes alone (`-t`) and whatever the tests above leave behind: the
    // merchant's methods with ovo off, Tebet following the merchant, Kemang with QRIS only.
    await payments.saveMerchantMethods(db, owner, [method("qris"), method("gopay"), method("va_bca"), method("cash_at_counter"), method("ovo", { isEnabled: false })]);
    await payments.saveStoreMethods(db, owner, kemang, [{ code: "qris", isEnabled: true, channels: null, minAmount: null, maxAmount: null }]);
    await payments.saveStoreMethods(db, owner, tebet, null);
    const byCode = ["cash_at_counter", "gopay", "qris", "va_bca"];
    expect(await offers(tebet, "takeaway")).toEqual(byCode);

    // ovo is a known method the merchant has off: kept in the list, skipped when read.
    await methodOrder.saveChannelMethodOrder(db, owner, tebet, "takeaway", ["va_bca", "ovo", "qris"]);
    expect(await offers(tebet, "takeaway")).toEqual(["va_bca", "qris", "cash_at_counter", "gopay"]);
    expect(await offers(tebet, "dine_in")).toEqual(byCode);
    const stored = await db.selectFrom("store_channels").select("payment_method_order").where("store_id", "=", tebet).where("channel", "=", "takeaway").executeTakeFirstOrThrow();
    expect(stored.payment_method_order).toEqual(["va_bca", "ovo", "qris"]);

    // Studio lists what checkout shows, with the same rule.
    const listed = await methodOrder.listCheckoutOrders(db, owner.merchantId, [tebet, kemang]);
    expect(listed.get(tebet)).toEqual([
      { channel: "dine_in", codes: byCode, custom: false },
      { channel: "takeaway", codes: ["va_bca", "qris", "cash_at_counter", "gopay"], custom: true },
    ]);
    expect(listed.get(kemang)).toEqual([
      { channel: "dine_in", codes: ["qris"], custom: false },
      { channel: "takeaway", codes: ["qris"], custom: false },
    ]);
    // Another merchant sees nothing of this merchant's store.
    expect((await methodOrder.listCheckoutOrders(db, other.merchantId, [tebet])).get(tebet)).toEqual([]);

    const save = (actor: typeof owner, channel: string, codes: string[] | null) => methodOrder.saveChannelMethodOrder(db, actor, tebet, channel, codes);
    await expect(save(owner, "delivery", ["qris"])).rejects.toThrow(/Cara pesan tidak dikenal/);
    await expect(save(owner, "takeaway", ["qris", "qris"])).rejects.toThrow(/sekali/);
    await expect(save(owner, "takeaway", ["bitcoin"])).rejects.toThrow(/tidak dikenal/);
    await expect(save(owner, "takeaway", [])).rejects.toThrow(/tidak terbaca/);
    await expect(save(other, "takeaway", ["qris"])).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(save(limited, "takeaway", ["qris"])).rejects.toThrow(/Toko tidak ditemukan/);
    expect(await offers(tebet, "takeaway")).toEqual(["va_bca", "qris", "cash_at_counter", "gopay"]);

    const audits = await db.selectFrom("settings_audit_log").select(["new_value"]).where("table_name", "=", "store_channels").where("record_id", "=", tebet).execute();
    expect(audits.map((a) => a.new_value)).toContainEqual({ channel: "takeaway", paymentMethodOrder: ["va_bca", "ovo", "qris"] });

    // The database backs the same contract as the save: 1 to 30 codes, none empty, null or overlong.
    const raw = (order: (string | null)[]) =>
      db.updateTable("store_channels").set({ payment_method_order: order as string[] }).where("store_id", "=", tebet).where("channel", "=", "takeaway").execute();
    for (const bad of [[], ["qris", ""], ["qris", null], ["x".repeat(65)], Array.from({ length: 31 }, (_, i) => `m${i}`)]) {
      await expect(raw(bad), JSON.stringify(bad).slice(0, 40)).rejects.toThrow(/check constraint/);
    }
    await raw(["x".repeat(64), "qris"]);

    await save(owner, "takeaway", null);
    expect(await offers(tebet, "takeaway")).toEqual(byCode);
    expect((await methodOrder.listCheckoutOrders(db, owner.merchantId, [tebet])).get(tebet)?.[1]).toMatchObject({ channel: "takeaway", custom: false });
  });

  it("adds, orders, overrides per store and removes charge rules", async () => {
    const service = await charges.createChargeRule(db, owner, rule({ type: "service", code: "service", name: "Service charge", base: "subtotal", rate: "5" }));
    const pb1 = await charges.createChargeRule(db, owner, rule({ base: "running_total" }));
    const bag = await charges.createChargeRule(db, owner, rule({ type: "packaging", code: "bag", name: "Kantong", base: "subtotal", rate: null, fixedAmount: 2000, channels: ["takeaway"] }));
    await expect(charges.createChargeRule(db, owner, rule())).rejects.toThrow(/sudah dipakai/);
    await expect(charges.createChargeRule(db, limited, rule({ code: "x" }))).rejects.toThrow(/toko tertentu/);

    let rules = await charges.listChargeRules(db, owner.merchantId);
    expect(rules.map((r) => [r.code, r.sequence])).toEqual([
      ["service", 10],
      ["pb1", 20],
      ["bag", 30],
    ]);
    await charges.moveChargeRule(db, owner, pb1, "up");
    await charges.moveChargeRule(db, owner, pb1, "up"); // already first: no change
    rules = await charges.listChargeRules(db, owner.merchantId);
    expect(rules.map((r) => r.code)).toEqual(["pb1", "service", "bag"]);

    await charges.saveStoreChargeOverride(db, limited, kemang, "pb1", { ...rule(), rate: "11" });
    await charges.saveStoreChargeOverride(db, limited, kemang, "pb1", { ...rule(), rate: "11.5" }); // upsert
    await charges.saveStoreChargeOverride(db, owner, tebet, "service", { ...rule(), isActive: false });
    await expect(charges.saveStoreChargeOverride(db, limited, tebet, "pb1", null)).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(charges.saveStoreChargeOverride(db, owner, tebet, "nope", null)).rejects.toThrow(/tidak ditemukan/);

    rules = await charges.listChargeRules(db, owner.merchantId);
    expect(charges.effectiveRules(rules, kemang).map((r) => [r.code, r.rate, r.isActive])).toEqual([
      ["pb1", "11.5", true],
      ["service", "5", true],
      ["bag", null, true],
    ]);
    expect(charges.effectiveRules(rules, tebet).map((r) => [r.code, r.isActive])).toEqual([
      ["pb1", true],
      ["service", false],
      ["bag", true],
    ]);

    // Moving a merchant rule moves the store versions with it.
    await charges.moveChargeRule(db, owner, bag, "up");
    rules = await charges.listChargeRules(db, owner.merchantId);
    expect(charges.effectiveRules(rules, kemang).map((r) => r.code)).toEqual(["pb1", "bag", "service"]);

    await charges.updateChargeRule(db, owner, pb1, { ...rule(), code: "renamed", rate: "10" });
    expect((await charges.listChargeRules(db, owner.merchantId)).find((r) => r.id === pb1)?.code).toBe("pb1");

    await charges.saveStoreChargeOverride(db, owner, tebet, "service", null);
    await charges.deleteChargeRule(db, owner, pb1);
    rules = await charges.listChargeRules(db, owner.merchantId);
    expect(rules.map((r) => [r.code, r.storeId])).toEqual([
      ["bag", null],
      ["service", null],
    ]);
    await expect(charges.deleteChargeRule(db, other, service)).rejects.toThrow(/tidak ditemukan/);
  });

  it("stores the total rounding once per merchant and store", async () => {
    expect((await charges.getTotalRounding(db, owner.merchantId)).merchant).toBe("none");
    await charges.saveTotalRounding(db, owner, null, "nearest_100");
    await charges.saveTotalRounding(db, owner, null, "down_100");
    await charges.saveTotalRounding(db, limited, kemang, "up_100");
    await expect(charges.saveTotalRounding(db, limited, null, "none")).rejects.toThrow(/toko tertentu/);
    await expect(charges.saveTotalRounding(db, owner, null, null)).rejects.toThrow(/Pilih/);
    let rounding = await charges.getTotalRounding(db, owner.merchantId);
    expect(rounding.merchant).toBe("down_100");
    expect(rounding.stores.get(kemang)).toBe("up_100");
    await charges.saveTotalRounding(db, owner, kemang, null);
    rounding = await charges.getTotalRounding(db, owner.merchantId);
    expect(rounding.stores.size).toBe(0);
    const count = await db.selectFrom("merchant_rounding").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    expect(Number(count.n)).toBe(1);
    await expect(
      db.insertInto("merchant_rounding").values({ merchant_id: owner.merchantId, store_id: null, mode: "none" }).execute(),
    ).rejects.toThrow(/merchant_rounding_uq/);
  });

  it("prices an order with what Studio saved, through Counter's pricing module", async () => {
    await charges.createChargeRule(db, owner, rule({ base: "running_total" }));
    const total = async (storeId: string, channel: string) => {
      const pricing = await loadStorePricing(db, owner.merchantId, storeId, channel);
      return computeOrderTotals({ lines: [{ lineTotal: 100_000, taxCategoryId: null }], discount: 0, ...pricing });
    };
    let takeaway = await total(kemang, "takeaway");
    expect(takeaway.charges.map((c) => [c.code, c.amount])).toEqual([
      ["bag", 2000],
      ["service", 5000],
      ["pb1", 10700],
    ]);
    expect(takeaway.grandTotal).toBe(117_700);
    expect((await total(kemang, "dine_in")).grandTotal).toBe(115_500);

    await charges.saveStoreChargeOverride(db, limited, kemang, "pb1", { ...rule(), rate: "11" });
    takeaway = await total(kemang, "takeaway");
    expect(takeaway.charges.at(-1)?.amount).toBe(11_770);
    expect(takeaway.grandTotal).toBe(118_700); // 118.770 rounded down to Rp100
    expect((await total(tebet, "takeaway")).grandTotal).toBe(117_700);

    await charges.saveStoreChargeOverride(db, owner, tebet, "service", { ...rule(), rate: "5", isActive: false });
    expect((await total(tebet, "dine_in")).charges.map((c) => c.code)).toEqual(["pb1"]);
  });

  describe("a rule past orders were charged under (#138, ADR-061)", () => {
    let orderSeq = 0;
    /** A placed order at the store whose charge line points at the rule, as checkout writes it. */
    async function chargedOrder(storeId: string, ruleId: string, conn: Kysely<DB> = db) {
      const order = await conn
        .insertInto("orders")
        .values({ merchant_id: owner.merchantId, store_id: storeId, channel: "takeaway", business_date: "2026-10-01", order_no: `C138-${++orderSeq}`, status: "completed", rounding_mode: "none" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await conn
        .insertInto("order_charges")
        .values({ order_id: order.id, charge_rule_id: ruleId, type: "packaging", code: "kemasan", rounding: "round", name: "Kemasan lama", sequence: 90, base: "subtotal", base_amount: 50_000, amount: 1000 })
        .execute();
    }
    const byId = (id: string) => db.selectFrom("charge_rules").select(["id", "code", "is_active", "archived_at", "store_id"]).where("id", "=", id).executeTakeFirst();
    /** Resolves once a session of this database waits on a lock while deleting from charge_rules. */
    async function waitForBlockedDelete() {
      for (let tries = 0; tries < 500; tries++) {
        const { rows } = await sql<{ n: number }>`
          SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE 'delete from "charge_rules"%'`.execute(db);
        if (rows[0].n > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("the delete never blocked on the rule's row lock");
    }
    const live = (storeId: string | null, code: string) =>
      db
        .selectFrom("charge_rules")
        .select(["id", "is_active", "fixed_amount"])
        .where("merchant_id", "=", owner.merchantId)
        .where("code", "=", code)
        .where("archived_at", "is", null)
        .$if(storeId === null, (q) => q.where("store_id", "is", null))
        .$if(storeId !== null, (q) => q.where("store_id", "=", storeId!))
        .executeTakeFirst();
    const packaging = (code: string, fixedAmount = 1000) => rule({ type: "packaging", code, name: "Kemasan", base: "subtotal", rate: null, fixedAmount });
    const overrideOf = (fixedAmount: number, isActive = true) => ({ ...rule(), name: "Kemasan toko", rate: null, fixedAmount, isActive });
    const charged = async (storeId: string, code: string) => {
      const pricing = await loadStorePricing(db, owner.merchantId, storeId, "takeaway");
      return computeOrderTotals({ lines: [{ lineTotal: 50_000, taxCategoryId: null }], discount: 0, ...pricing }).charges.find((c) => c.code === code)?.amount ?? 0;
    };

    it("archives the used rows on delete, deletes the rest, and frees the code", async () => {
      const id = await charges.createChargeRule(db, owner, packaging("kemasan_lama"));
      await charges.saveStoreChargeOverride(db, owner, tebet, "kemasan_lama", overrideOf(1200));
      await charges.saveStoreChargeOverride(db, owner, kemang, "kemasan_lama", overrideOf(1500));
      const tebetRow = (await live(tebet, "kemasan_lama"))!.id;
      await chargedOrder(kemang, id);
      await chargedOrder(tebet, tebetRow);

      expect(await charges.deleteChargeRule(db, owner, id)).toEqual({ kept: true });
      // The used merchant row and Tebet's used row stay as archived history; Kemang's unused row goes.
      for (const archivedId of [id, tebetRow]) {
        const row = await byId(archivedId);
        expect(row).toMatchObject({ is_active: false, code: `kemasan_lama~${archivedId}` });
        expect(row!.archived_at).not.toBeNull();
      }
      expect(await db.selectFrom("charge_rules").select("id").where("code", "=", "kemasan_lama").execute()).toEqual([]);
      // Studio and pricing no longer see it anywhere.
      expect((await charges.listChargeRules(db, owner.merchantId)).some((r) => r.code.startsWith("kemasan_lama"))).toBe(false);
      expect(await charged(tebet, "kemasan_lama")).toBe(0);
      expect(await charged(kemang, "kemasan_lama")).toBe(0);
      const logged = await db
        .selectFrom("settings_audit_log")
        .select("new_value")
        .where("merchant_id", "=", owner.merchantId)
        .where("record_id", "=", id)
        .orderBy("id", "desc")
        .executeTakeFirstOrThrow();
      expect(logged.new_value).toMatchObject({ archivedForOrders: true });

      // The code can be used for a new rule straight away (review of #274, finding 2).
      const again = await charges.createChargeRule(db, owner, packaging("kemasan_lama", 2000));
      expect(again).not.toBe(id);
      expect(await charged(tebet, "kemasan_lama")).toBe(2000);
      await charges.deleteChargeRule(db, owner, again);

      const unused = await charges.createChargeRule(db, owner, packaging("kemasan_baru"));
      expect(await charges.deleteChargeRule(db, owner, unused)).toEqual({ kept: false });
      expect(await byId(unused)).toBeUndefined();
    });

    it("archives a used store version on reset, so the store follows the all-stores rule from then on", async () => {
      const id = await charges.createChargeRule(db, owner, packaging("kemasan_reset"));
      await charges.saveStoreChargeOverride(db, owner, tebet, "kemasan_reset", overrideOf(1200));
      const tebetRow = (await live(tebet, "kemasan_reset"))!.id;
      await chargedOrder(tebet, tebetRow);
      expect(await charged(tebet, "kemasan_reset")).toBe(1200);

      expect(await charges.saveStoreChargeOverride(db, owner, tebet, "kemasan_reset", null)).toEqual({ kept: true });
      expect(await byId(tebetRow)).toMatchObject({ is_active: false, code: `kemasan_reset~${tebetRow}` });
      expect(await live(tebet, "kemasan_reset")).toBeUndefined();
      expect(await charged(tebet, "kemasan_reset")).toBe(1000);
      // It follows later changes of the all-stores rule, switching it off included (review of #274, finding 1).
      await charges.updateChargeRule(db, owner, id, packaging("kemasan_reset", 1300));
      expect(await charged(tebet, "kemasan_reset")).toBe(1300);
      await charges.updateChargeRule(db, owner, id, { ...packaging("kemasan_reset", 1300), isActive: false });
      expect(await charged(tebet, "kemasan_reset")).toBe(0);
      // The store can have its own version again.
      await charges.saveStoreChargeOverride(db, owner, tebet, "kemasan_reset", overrideOf(1100));
      expect(await charged(tebet, "kemasan_reset")).toBe(1100);

      // An unused store version is still deleted, and switching a charge off at one store still works.
      await charges.saveStoreChargeOverride(db, owner, kemang, "kemasan_reset", overrideOf(0, false));
      await charges.updateChargeRule(db, owner, id, packaging("kemasan_reset", 1300));
      expect(await charged(kemang, "kemasan_reset")).toBe(0);
      expect(await charges.saveStoreChargeOverride(db, owner, kemang, "kemasan_reset", null)).toEqual({ kept: false });
      expect(await live(kemang, "kemasan_reset")).toBeUndefined();
      expect(await charged(kemang, "kemasan_reset")).toBe(1300);
    });

    it("answers a delete that loses a race with checkout with a message, not a database error", async () => {
      const id = await charges.createChargeRule(db, owner, packaging("kemasan_balap"));
      const other = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 1 }) }) });
      let outcome: Promise<unknown> = Promise.resolve(null);
      try {
        // Checkout holds the rule row while it writes its order: the delete sees no order yet and waits on the row.
        await other.transaction().execute(async (trx) => {
          await trx.selectFrom("charge_rules").select("id").where("id", "=", id).forUpdate().execute();
          outcome = charges.deleteChargeRule(db, owner, id).then(
            () => "deleted",
            (error: unknown) => error,
          );
          // Wait until the delete has reached its DELETE and is blocked on the row lock (review of #274:
          // a fixed sleep could let the order land before the delete's own check on a busy runner).
          await waitForBlockedDelete();
          await chargedOrder(tebet, id, trx as unknown as Kysely<DB>);
        });
        const result = await outcome;
        expect(result).toBeInstanceOf(charges.ChargeConfigError);
        expect((result as Error).message).toMatch(/baru saja dipakai pesanan/);
        expect(await live(null, "kemasan_balap")).toMatchObject({ id });
      } finally {
        await outcome;
        await other.destroy();
      }
    });
  });
});
