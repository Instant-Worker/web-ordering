import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const config = await import("@/server/stores/config");
const charges = await import("@/server/charges/rules");
const payments = await import("@/server/payments/methods");
const highlights = await import("@/server/menu/highlights");
const menu = await import("@/server/menu/service");
const duplicate = await import("@/server/stores/duplicate");
const { StoreCopyError, COPY_GROUPS, parseCopyGroups } = duplicate;
const { copiesToTarget } = await import("@/lib/stores/store-copy");

type Actor = { merchantId: string; membershipId: string | null };

describe("copy group parsing", () => {
  it("accepts known groups once each and refuses the rest", () => {
    expect(parseCopyGroups(["hours", "charges", "hours"])).toEqual(["hours", "charges"]);
    expect(() => parseCopyGroups([])).toThrow(StoreCopyError);
    expect(() => parseCopyGroups(["hours", "devices"])).toThrow(/tidak dikenal/);
  });
});

describe("store page after a copy", () => {
  it("copies to a store only when something changes there and no group has a problem, as the server does (review of #214)", () => {
    const hours = { group: "hours", changed: true, problem: null };
    const settings = { group: "settings", changed: true, problem: "Nomor WhatsApp wajib." };
    const menu = { group: "menu", changed: false, problem: null };
    expect(copiesToTarget([hours, menu])).toBe(true);
    // One problem refuses the whole store on the server, so the button does not count it.
    expect(copiesToTarget([hours, settings, menu])).toBe(false);
    expect(copiesToTarget([menu])).toBe(false);
    // The server checks every planned group, changed or not.
    expect(copiesToTarget([hours, { ...menu, problem: "x" }])).toBe(false);
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("copying a store's setup against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: Actor;
  let other: Actor;
  let limited: Actor;
  let tebet: string;
  let bintaro: string;
  let rspi: string;
  let otherStore: string;
  let kopi: string;
  let croissant: string;
  let optionId: string;
  let categoryId: string;
  const all = () => true;
  // 2026-10-06 10:00 in Jakarta.
  const now = new Date("2026-10-06T03:00:00Z");

  const auditRows = async (storeId: string) =>
    db.selectFrom("settings_audit_log").selectAll().where("store_id", "=", storeId).orderBy("id").execute();

  const request = (groups: string[], source = tebet, target = bintaro) => ({
    sourceStoreId: source,
    targetStoreId: target,
    groups: parseCopyGroups(groups),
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
    tebet = await config.createStore(db, owner, { ...input("TBT", "Nostro Tebet"), address: "Jl. Tebet Raya 1" });
    bintaro = await config.createStore(db, owner, input("BTR", "Cafe Indy Bintaro"));
    rspi = await config.createStore(db, owner, input("RSPI", "Nostro RSPI"));
    otherStore = await config.createStore(db, other, input("X", "Toko Lain"));

    // These stores are paid per order, as stores added after the payment gateway is on (#159 defaults to the counter before).
    await db.updateTable("store_channels").set({ payment_timing: "pay_per_order" }).where("store_id", "in", [tebet, bintaro, rspi, otherStore]).execute();

    const user = await db.insertInto("users").values({ email: "manajer@nostro.test", full_name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    // Manages Bintaro and RSPI, not Tebet.
    await db
      .insertInto("membership_stores")
      .values([
        { merchant_id: a.id, membership_id: membership.id, store_id: bintaro },
        { merchant_id: a.id, membership_id: membership.id, store_id: rspi },
      ])
      .execute();
    limited = { merchantId: a.id, membershipId: membership.id };

    // Menu: two dishes, an option with a store price, a category with a store schedule.
    const dish = (name: string, basePrice: number) =>
      menu.createDish(db, owner, { name, description: null, kind: "item", basePrice, sku: null, plu: null, isActive: true }, []);
    kopi = await dish("Kopi Susu Nostro", 28000);
    croissant = await dish("Butter Croissant", 32000);
    const shot = await menu.createDish(
      db,
      owner,
      { name: "Extra shot", description: null, kind: "modifier", basePrice: 0, sku: null, plu: null, isActive: true },
      [],
    );
    const group = await db
      .insertInto("customization_groups")
      .values({ merchant_id: a.id, parent_dish_id: kopi, name: "Tambahan" })
      .returning("id")
      .executeTakeFirstOrThrow();
    optionId = (
      await db
        .insertInto("customization_options")
        .values({ merchant_id: a.id, group_id: group.id, child_dish_id: shot, price_delta: 6000 })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    categoryId = (await db.insertInto("categories").values({ merchant_id: a.id, name: "Sarapan" }).returning("id").executeTakeFirstOrThrow()).id;

    // Merchant-wide config the stores share.
    await payments.saveMerchantMethods(db, owner, [
      { code: "qris", isEnabled: true, feePercent: "0,7", feeFixed: 0, feeChargedToCustomer: false },
      { code: "gopay", isEnabled: true, feePercent: "2", feeFixed: 0, feeChargedToCustomer: false },
      { code: "cash_at_counter", isEnabled: true, feePercent: "0", feeFixed: 0, feeChargedToCustomer: false },
    ]);
    const pb1 = await charges.createChargeRule(db, owner, {
      type: "tax",
      code: "pb1",
      name: "PB1",
      base: "subtotal",
      rate: "10",
      fixedAmount: null,
      isInclusive: false,
      channels: null,
      rounding: "round",
      isActive: true,
    });
    expect(pb1).toBeTruthy();
    await charges.createChargeRule(db, owner, {
      type: "service",
      code: "service",
      name: "Service",
      base: "subtotal",
      rate: "5",
      fixedAmount: null,
      isInclusive: false,
      channels: null,
      rounding: "round",
      isActive: true,
    });

    // Tebet: the configured store.
    await config.saveStoreHours(db, owner, tebet, [
      { day: 1, open: "07:00", close: "22:00" },
      { day: 6, open: "08:00", close: "23:00" },
      { day: 7, open: "08:00", close: "23:00" },
    ]);
    await config.addStoreClosure(db, owner, tebet, "2026-12-25", "Natal", "Buka lagi 26 Desember", "2026-10-06");
    await db.insertInto("store_closures").values({ store_id: tebet, closed_on: "2026-01-01" as unknown as Date, reason: "Tahun baru" }).execute();
    await config.saveStoreChannel(db, owner, tebet, {
      channel: "dine_in",
      isEnabled: true,
      paymentTiming: "pay_at_counter",
      dineInMode: "counter",
      minOrderAmount: 0,
      callWaiter: false,
      requestBill: false,
      formTemplateId: null,
    });
    await config.saveStoreChannel(db, owner, tebet, {
      channel: "takeaway",
      isEnabled: true,
      paymentTiming: "pay_per_order",
      dineInMode: null,
      minOrderAmount: 50000,
      callWaiter: false,
      requestBill: false,
      formTemplateId: null,
    });
    await config.saveStoreSettings(db, owner, tebet, { payment_timeout_min: 30, accept_mode: "manual", queue_prefix: "T" }, 0);
    await config.setStorePause(db, owner, tebet, true, null, null);
    await charges.saveStoreChargeOverride(db, owner, tebet, "service", {
      name: "Service Tebet",
      rate: "7,5",
      fixedAmount: null,
      isInclusive: false,
      channels: ["dine_in"],
      rounding: "round",
      isActive: true,
    });
    await charges.saveTotalRounding(db, owner, tebet, "nearest_100");
    await payments.saveStoreMethods(db, owner, tebet, [
      { code: "qris", isEnabled: true, channels: null, minAmount: null, maxAmount: 5_000_000 },
      { code: "cash_at_counter", isEnabled: true, channels: ["dine_in"], minAmount: null, maxAmount: null },
    ]);
    await db
      .insertInto("store_dish_prices")
      .values([
        { store_id: tebet, dish_id: kopi, channel: "dine_in", price: 30000, is_available: true },
        { store_id: tebet, dish_id: croissant, channel: "takeaway", price: null, is_available: false },
      ])
      .execute();
    await db.insertInto("option_price_overrides").values({ option_id: optionId, store_id: tebet, channel: null, price_delta: 7000 }).execute();
    // #421: Tebet does not sell the croissant at all; which items a store sells is copied with prices.
    await db.insertInto("store_dish_not_sold").values({ store_id: tebet, dish_id: croissant }).execute();
    await highlights.saveSchedule(db, owner, { categoryId }, tebet, [{ day: 1, open: "07:00", close: "11:00" }]);
    await highlights.saveFeatured(db, owner, tebet, [croissant, kopi]);

    // Tebet's physical data, which must never move.
    await db.insertInto("dining_tables").values({ store_id: tebet, code: "T1", qr_token: "qr-tebet-t1" }).execute();
    const device = await db
      .insertInto("ordering_devices")
      .values({ store_id: tebet, type: "console", code: "KASIR-01", name: "Kasir Tebet" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const tebetKasir = await db.selectFrom("print_stations").select("id").where("store_id", "=", tebet).where("is_cashier", "=", true).executeTakeFirstOrThrow();
    await db.insertInto("device_print_stations").values({ merchant_id: owner.merchantId, store_id: tebet, device_id: device.id, station_id: tebetKasir.id }).execute();
    await db.insertInto("store_stock").values({ store_id: tebet, dish_id: croissant, qty_on_hand: "12" }).execute();
    await db.insertInto("store_queue_counters").values({ store_id: tebet, business_date: "2026-10-06" as unknown as Date, last_number: 42 }).execute();

    // Bintaro already has a closure of its own, kept when Tebet's are added.
    await config.addStoreClosure(db, owner, bintaro, "2026-11-10", "Renovasi", null, "2026-10-06");
    // Bintaro had its own price for a dish Tebet does not override; replaced by Tebet's list.
    await db.insertInto("store_dish_prices").values({ store_id: bintaro, dish_id: croissant, channel: "dine_in", price: 35000, is_available: true }).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const FAKE_FINGERPRINT = "0".repeat(64);
  const group = (preview: Awaited<ReturnType<typeof duplicate.previewStoreCopy>>, id: string) => preview.groups.find((g) => g.group === id)!;

  /** Previews, then copies what was previewed, as the dialog does. */
  const copy = async (actor: Actor, can: (p: string) => boolean, req: ReturnType<typeof request>) => {
    const preview = await duplicate.previewStoreCopy(db, actor, can, req, now);
    return duplicate.copyStoreConfig(db, actor, can, { ...req, fingerprint: preview.fingerprint }, now);
  };

  it("lists only other stores of the merchant the staff member manages as sources", async () => {
    expect((await duplicate.listCopySources(db, owner, bintaro)).map((s) => s.name)).toEqual(["Nostro RSPI", "Nostro Tebet"]);
    expect((await duplicate.listCopySources(db, limited, bintaro)).map((s) => s.name)).toEqual(["Nostro RSPI"]);
    expect(await duplicate.listCopySources(db, other, bintaro)).toEqual([]);
  });

  it("previews every differing row by name and value, including rows the copy removes, without writing anything", async () => {
    const auditBefore = (await auditRows(bintaro)).length;
    const preview = await duplicate.previewStoreCopy(db, owner, all, request([...COPY_GROUPS]), now);
    expect(preview.source.name).toBe("Nostro Tebet");
    expect(preview.target.name).toBe("Cafe Indy Bintaro");
    expect(preview.groups.map((g) => g.group)).toEqual([...COPY_GROUPS]);
    expect(preview.groups.every((g) => g.changed && g.problem === null)).toBe(true);

    const hours = group(preview, "hours");
    expect(hours.before).toContain("Senin: selalu buka (jam belum diatur)");
    expect(hours.after).toContain("Senin: 07:00–22:00");
    expect(hours.after).toContain("Selasa: tutup");
    expect(hours.after).toContain("Tutup 2026-12-25: Natal");
    expect(hours.after.join(" ")).not.toMatch(/2026-01-01/);
    // Bintaro's own closure stays and reads as unchanged.
    expect(hours.after.at(-1)).toBe("1 lainnya tetap sama");
    expect(group(preview, "channels").after).toContain("Bawa pulang: aktif, bayar tiap pesan, minimal Rp50.000");

    const prices = group(preview, "prices");
    expect(prices.before).toContain("Kopi Susu Nostro (makan di tempat): harga dasar Rp28.000, tersedia");
    expect(prices.after).toContain("Kopi Susu Nostro (makan di tempat): Rp30.000, tersedia");
    // PM, #421: Habis is not copied. Tebet's croissant is Habis for takeaway; at Bintaro it starts Tersedia.
    expect([...prices.before, ...prices.after].join("\n")).not.toMatch(/tidak tersedia/);
    expect(prices.before).toContain("Butter Croissant: dijual");
    expect(prices.after).toContain("Butter Croissant: tidak dijual di cabang ini");
    // Bintaro's own price for a croissant Tebet does not override is removed: named, with the price it falls back to.
    expect(prices.before).toContain("Butter Croissant (makan di tempat): Rp35.000, tersedia");
    expect(prices.after).toContain("Butter Croissant (makan di tempat): harga dasar Rp32.000, tersedia (harga khusus cabang ini dihapus)");
    expect(prices.before).toContain("Kopi Susu Nostro – Extra shot (semua cara pesan): +Rp6.000 (harga semua toko)");
    expect(prices.after).toContain("Kopi Susu Nostro – Extra shot (semua cara pesan): +Rp7.000");

    const chargeText = group(preview, "charges").after.join("\n");
    expect(chargeText).toMatch(/Service Tebet \(service\): 7,5%, dari subtotal, makan di tempat, pembulatan biasa, urutan 20/);
    expect(chargeText).toMatch(/Pembulatan total: ke Rp100 terdekat/);
    expect(group(preview, "payments").after).toContain("QRIS: aktif, semua cara pesan, maks Rp5.000.000, urutan 1");
    expect(group(preview, "payments").after).toContain("Tunai: aktif, makan di tempat, urutan 2");
    expect(group(preview, "menu").after).toContain("Jadwal kategori Sarapan: Senin 07:00–11:00");
    expect(group(preview, "menu").after).toContain("Item unggulan: Butter Croissant, Kopi Susu Nostro");

    // A changed money group never reads the same before and after.
    for (const g of preview.groups.filter((g) => g.money && g.changed)) expect(g.after.join("\n"), g.group).not.toBe(g.before.join("\n"));
    expect(preview.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect((await auditRows(bintaro)).length).toBe(auditBefore);
    expect(await config.getStoreHours(db, bintaro)).toEqual([]);
  });

  it("copies every group in one go and writes one audit row per group", async () => {
    const auditBefore = (await auditRows(bintaro)).length;
    const result = await copy(owner, all, request([...COPY_GROUPS]));
    expect(result.changed).toEqual([...COPY_GROUPS]);

    expect(await config.getStoreHours(db, bintaro)).toEqual(await config.getStoreHours(db, tebet));
    // Future closures merge with Bintaro's own; the past one stays behind.
    expect(await config.getStoreClosures(db, bintaro)).toEqual([
      { date: "2026-11-10", reason: "Renovasi", guestMessage: null },
      { date: "2026-12-25", reason: "Natal", guestMessage: "Buka lagi 26 Desember" },
    ]);
    expect(await config.getStoreChannels(db, bintaro)).toEqual(await config.getStoreChannels(db, tebet));
    const settings = await config.getStoreSettings(db, owner.merchantId, bintaro);
    expect(settings.overrides).toEqual({ payment_timeout_min: 30, accept_mode: "manual", queue_prefix: "T" });
    // Pause is live state of Tebet, not setup.
    expect(settings.isPaused).toBe(false);

    const rules = await charges.listChargeRules(db, owner.merchantId);
    const own = rules.filter((r) => r.storeId === bintaro);
    expect(own.map((r) => [r.code, r.name, r.rate, r.channels])).toEqual([["service", "Service Tebet", "7.5", ["dine_in"]]]);
    expect(rules.filter((r) => r.storeId === tebet)).toHaveLength(1);
    expect((await charges.getTotalRounding(db, owner.merchantId)).stores.get(bintaro)).toBe("nearest_100");
    expect(await payments.getStoreMethods(db, owner.merchantId, bintaro)).toEqual(await payments.getStoreMethods(db, owner.merchantId, tebet));

    const prices = await db.selectFrom("store_dish_prices").select(["dish_id", "channel", "price", "is_available"]).where("store_id", "=", bintaro).execute();
    expect(prices.map((p) => [p.dish_id, p.channel, p.price === null ? null : Number(p.price), p.is_available]).sort()).toEqual(
      [
        [kopi, "dine_in", 30000, true],
        // Habis at Tebet; Bintaro starts Tersedia (PM, #421).
        [croissant, "takeaway", null, true],
      ].sort(),
    );
    const option = await db.selectFrom("option_price_overrides").select("price_delta").where("store_id", "=", bintaro).execute();
    expect(option.map((o) => Number(o.price_delta))).toEqual([7000]);
    expect(await db.selectFrom("store_dish_not_sold").select("dish_id").where("store_id", "=", bintaro).execute()).toEqual([{ dish_id: croissant }]);
    expect(await highlights.getSchedule(db, owner.merchantId, { categoryId }, bintaro)).toEqual({
      ranges: [{ day: 1, open: "07:00", close: "11:00" }],
      inherited: false,
    });
    expect((await highlights.getFeatured(db, owner.merchantId, bintaro)).dishIds).toEqual([croissant, kopi]);

    // One audit row per row the copy added, changed or removed, with its real table and row key.
    const audit = (await auditRows(bintaro)).slice(auditBefore);
    const methodId = async (code: string) =>
      (
        await db
          .selectFrom("merchant_payment_methods")
          .select("id")
          .where("merchant_id", "=", owner.merchantId)
          .where("payment_method_code", "=", code)
          .executeTakeFirstOrThrow()
      ).id;
    expect(audit.map((row) => [row.table_name, row.record_id])).toEqual([
      ["store_hours", bintaro],
      ["store_closures", "2026-12-25"],
      ["store_channels", "dine_in"],
      ["store_channels", "takeaway"],
      ["store_settings", bintaro],
      ["charge_rules", "service"],
      ["merchant_rounding", bintaro],
      ["store_payment_methods", await methodId("qris")],
      ["store_payment_methods", await methodId("cash_at_counter")],
      ["store_dish_prices", `${croissant}:takeaway`],
      ["store_dish_prices", `${kopi}:dine_in`],
      ["option_price_overrides", `${optionId}:all`],
      ["store_dish_not_sold", croissant],
      ["store_dish_prices", `${croissant}:dine_in`],
      ["menu_schedules", `category:${categoryId}`],
      ["featured_dishes", bintaro],
    ]);
    expect(audit.every((row) => row.merchant_id === owner.merchantId && row.changed_via === "web_admin")).toBe(true);
    expect(audit.every((row) => (row.new_value as { copiedFrom?: string }).copiedFrom === tebet)).toBe(true);
    // The removed store price: its old value, and nothing after.
    const removed = audit.find((row) => row.record_id === `${croissant}:dine_in`)!;
    expect(removed.old_value).toEqual({ price: "35000", isAvailable: true });
    expect(removed.new_value).toEqual({ copiedFrom: tebet, value: null });
  });

  it("leaves identity, physical data and the source untouched", async () => {
    const target = await db.selectFrom("stores").selectAll().where("id", "=", bintaro).executeTakeFirstOrThrow();
    expect([target.name, target.code, target.address]).toEqual(["Cafe Indy Bintaro", "BTR", null]);
    for (const table of ["dining_tables", "ordering_devices", "device_print_stations", "store_stock", "store_queue_counters"] as const) {
      const rows = await db.selectFrom(table).select("store_id").where("store_id", "=", bintaro).execute();
      expect(rows, table).toEqual([]);
    }
    expect(await db.selectFrom("integrations").selectAll().execute()).toEqual([]);
    expect(await config.getStoreClosures(db, tebet)).toEqual([
      { date: "2026-01-01", reason: "Tahun baru", guestMessage: null },
      { date: "2026-12-25", reason: "Natal", guestMessage: "Buka lagi 26 Desember" },
    ]);
    expect((await config.getStoreSettings(db, owner.merchantId, tebet)).isPaused).toBe(true);
  });

  it("changes nothing and writes no audit row when run again", async () => {
    const preview = await duplicate.previewStoreCopy(db, owner, all, request([...COPY_GROUPS]), now);
    expect(preview.groups.every((g) => !g.changed)).toBe(true);
    const auditBefore = (await auditRows(bintaro)).length;
    const settingsVersion = (await config.getStoreSettings(db, owner.merchantId, bintaro)).version;
    const result = await duplicate.copyStoreConfig(db, owner, all, { ...request([...COPY_GROUPS]), fingerprint: preview.fingerprint }, now);
    expect(result.changed).toEqual([]);
    expect((await auditRows(bintaro)).length).toBe(auditBefore);
    expect((await config.getStoreSettings(db, owner.merchantId, bintaro)).version).toBe(settingsVersion);
  });

  it("refuses a copy without a preview fingerprint", async () => {
    await expect(duplicate.copyStoreConfig(db, owner, all, { ...request(["hours"], tebet, rspi), fingerprint: "" }, now)).rejects.toThrow(
      /Lihat perubahan dulu/,
    );
    expect(await config.getStoreHours(db, rspi)).toEqual([]);
  });

  it("copies only the groups asked for", async () => {
    await copy(owner, all, request(["hours"], tebet, rspi));
    const rspiChannels = await config.getStoreChannels(db, rspi);
    expect(await config.getStoreHours(db, rspi)).toHaveLength(3);
    expect(rspiChannels.find((c) => c.channel === "dine_in")?.paymentTiming).toBe("pay_per_order");
    expect(await payments.getStoreMethods(db, owner.merchantId, rspi)).toBeNull();
  });

  it("refuses a source from another merchant, the same store, and a store-limited staff member's other stores", async () => {
    const withFake = (req: ReturnType<typeof request>) => ({ ...req, fingerprint: FAKE_FINGERPRINT });
    await expect(duplicate.previewStoreCopy(db, owner, all, request(["hours"], otherStore), now)).rejects.toThrow(/Toko sumber tidak ditemukan/);
    await expect(duplicate.copyStoreConfig(db, owner, all, withFake(request(["hours"], otherStore)), now)).rejects.toThrow(StoreCopyError);
    await expect(duplicate.copyStoreConfig(db, other, all, withFake(request(["hours"], otherStore, bintaro)), now)).rejects.toThrow(/tidak ditemukan/);
    await expect(duplicate.copyStoreConfig(db, owner, all, withFake(request(["hours"], bintaro, bintaro)), now)).rejects.toThrow(/toko lain/);
    // Limited staff manage Bintaro but not Tebet.
    await expect(duplicate.previewStoreCopy(db, limited, all, request(["hours"], tebet, rspi), now)).rejects.toThrow(/Toko sumber tidak ditemukan/);
    await expect(duplicate.copyStoreConfig(db, limited, all, withFake(request(["hours"], tebet, rspi)), now)).rejects.toThrow(/Toko sumber tidak ditemukan/);
    await expect(duplicate.copyStoreConfig(db, limited, all, withFake(request(["hours"], rspi, tebet)), now)).rejects.toThrow(/tidak ditemukan/);
    await expect(copy(limited, all, request(["hours"], rspi, bintaro))).resolves.toBeTruthy();
  });

  it("refuses each group without each of its permissions, before writing anything", async () => {
    const auditBefore = (await auditRows(rspi)).length;
    const cases = COPY_GROUPS.flatMap((g) => duplicate.COPY_GROUP_INFO[g].permissions.map((permission) => [g, permission] as const));
    // menu.price, menu.availability and menu.write (which items the store sells, PM #421) are refused one at a time.
    expect(cases.filter(([g]) => g === "prices").map(([, p]) => p)).toEqual(["menu.price", "menu.availability", "menu.write"]);
    for (const [g, permission] of cases) {
      const can = (p: string) => p !== permission;
      const label = duplicate.COPY_GROUP_INFO[g].label.replace(/[&]/g, "\\&");
      await expect(duplicate.previewStoreCopy(db, owner, can, request([g], tebet, rspi), now), `${g} ${permission}`).rejects.toThrow(new RegExp(label));
      await expect(
        duplicate.copyStoreConfig(db, owner, can, { ...request([g], tebet, rspi), fingerprint: FAKE_FINGERPRINT }, now),
        `${g} ${permission}`,
      ).rejects.toThrow(new RegExp(label));
    }
    expect((await config.getStoreChannels(db, rspi)).find((c) => c.channel === "dine_in")?.paymentTiming).toBe("pay_per_order");
    expect((await auditRows(rspi)).length).toBe(auditBefore);
  });

  it("refuses a copy whose preview is out of date", async () => {
    const preview = await duplicate.previewStoreCopy(db, owner, all, request(["settings"], tebet, rspi), now);
    await config.saveStoreSettings(db, owner, tebet, { payment_timeout_min: 45 }, (await config.getStoreSettings(db, owner.merchantId, tebet)).version);
    await expect(
      duplicate.copyStoreConfig(db, owner, all, { ...request(["settings"], tebet, rspi), fingerprint: preview.fingerprint }, now),
    ).rejects.toThrow(/berubah/);
    expect((await config.getStoreSettings(db, owner.merchantId, rspi)).overrides).toEqual({});
  });

  it("names the target's own settings that the copy clears", async () => {
    await config.saveStoreSettings(db, owner, rspi, { max_qty_per_item: 5 }, (await config.getStoreSettings(db, owner.merchantId, rspi)).version);
    const preview = await duplicate.previewStoreCopy(db, owner, all, request(["settings"], tebet, rspi), now);
    const settings = group(preview, "settings");
    expect(settings.before).toContain("Jumlah maksimal per item: 5");
    expect(settings.after).toContain("Jumlah maksimal per item: ikut semua toko (20) (aturan khusus cabang ini dihapus)");
    expect(settings.after).toContain("Batas waktu bayar: 45 menit");
    await duplicate.copyStoreConfig(db, owner, all, { ...request(["settings"], tebet, rspi), fingerprint: preview.fingerprint }, now);
    expect((await config.getStoreSettings(db, owner.merchantId, rspi)).overrides).not.toHaveProperty("max_qty_per_item");
  });

  it("shows a settings combination the copy would break in the preview and refuses the copy", async () => {
    // Saved before a rule existed: Tebet no longer asks for a phone number but still verifies it by OTP.
    // (The WhatsApp-receipt rule this used is off while "Kirim struk digital lewat" is hidden, #368.)
    await db.updateTable("store_settings").set({ require_phone: false, require_otp: true }).where("store_id", "=", tebet).execute();
    try {
      const preview = await duplicate.previewStoreCopy(db, owner, all, request(["settings"], tebet, rspi), now);
      expect(group(preview, "settings").problem).toMatch(/OTP/);
      await expect(
        duplicate.copyStoreConfig(db, owner, all, { ...request(["settings"], tebet, rspi), fingerprint: preview.fingerprint }, now),
      ).rejects.toThrow(/OTP/);
      expect((await config.getStoreSettings(db, owner.merchantId, rspi)).overrides).not.toHaveProperty("require_phone");
    } finally {
      await db.updateTable("store_settings").set({ require_phone: null, require_otp: null }).where("store_id", "=", tebet).execute();
    }
  });

  it("refuses menu rows that point at another merchant's menu instead of skipping them", async () => {
    const foreign = await db.insertInto("categories").values({ merchant_id: other.merchantId, name: "Menu lain" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("menu_schedules").values({ category_id: foreign.id, store_id: tebet, day_of_week: 3, start_time: "08:00", end_time: "10:00" }).execute();
    try {
      await expect(duplicate.previewStoreCopy(db, owner, all, request(["menu"], tebet, rspi), now)).rejects.toThrow(/tidak menunjuk ke data merchant ini/);
    } finally {
      await db.deleteFrom("menu_schedules").where("category_id", "=", foreign.id).execute();
    }
  });

  it("refuses payment rows that point at another merchant's methods instead of skipping them", async () => {
    await payments.saveMerchantMethods(db, other, [{ code: "qris", isEnabled: true, feePercent: "0,7", feeFixed: 0, feeChargedToCustomer: false }]);
    const foreign = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", other.merchantId).executeTakeFirstOrThrow();
    await db.insertInto("store_payment_methods").values({ store_id: rspi, merchant_payment_method_id: foreign.id }).execute();
    try {
      await expect(duplicate.previewStoreCopy(db, owner, all, request(["payments"], tebet, rspi), now)).rejects.toThrow(
        /Metode bayar toko Nostro RSPI berisi 1 baris yang tidak menunjuk ke data merchant ini/,
      );
    } finally {
      await db.deleteFrom("store_payment_methods").where("merchant_payment_method_id", "=", foreign.id).execute();
    }
  });

  it("refuses a payment row it cannot name instead of dropping it from the preview", async () => {
    // A row whose method no longer resolves (the foreign key is bypassed to make one): before, the inner
    // join dropped it from the preview while the copy still deleted it.
    const orphan = "00000000-0000-4000-8000-0000000000aa";
    await sql`ALTER TABLE store_payment_methods DISABLE TRIGGER ALL`.execute(db);
    try {
      await sql`INSERT INTO store_payment_methods (store_id, merchant_payment_method_id) VALUES (${rspi}, ${orphan})`.execute(db);
      await expect(duplicate.previewStoreCopy(db, owner, all, request(["payments"], tebet, rspi), now)).rejects.toThrow(
        /Metode bayar toko Nostro RSPI berisi 1 baris yang tidak menunjuk ke data merchant ini/,
      );
    } finally {
      await sql`DELETE FROM store_payment_methods WHERE merchant_payment_method_id = ${orphan}`.execute(db);
      await sql`ALTER TABLE store_payment_methods ENABLE TRIGGER ALL`.execute(db);
    }
  });

  it("leaves a deleted item out of the prices preview (#572)", async () => {
    await db.updateTable("dishes").set({ deleted_at: new Date() }).where("id", "=", croissant).execute();
    try {
      const preview = await duplicate.previewStoreCopy(db, owner, all, request(["prices"]), now);
      const lines = [...group(preview, "prices").before, ...group(preview, "prices").after].join("\n");
      expect(lines).not.toContain("Butter Croissant");
      expect(lines).toContain("Kopi Susu Nostro");
    } finally {
      await db.updateTable("dishes").set({ deleted_at: null }).where("id", "=", croissant).execute();
    }
  });

  it("marks a group changed exactly when it writes a row, so every changed group has audit rows", async () => {
    // Names are shown, not written: renaming a tax category, a dish or a payment method changes no row.
    const source = await config.createStore(db, owner, config.parseStoreInput({ code: "SAMA1", name: "Sama 1", address: "", phone: "", timezone: "", isActive: true }));
    const target = await config.createStore(db, owner, config.parseStoreInput({ code: "SAMA2", name: "Sama 2", address: "", phone: "", timezone: "", isActive: true }));
    await copy(owner, all, request([...COPY_GROUPS], tebet, source));
    await copy(owner, all, request([...COPY_GROUPS], tebet, target));
    await db.updateTable("dishes").set({ name: "Kopi Susu Nostro (baru)" }).where("id", "=", kopi).execute();
    try {
      const preview = await duplicate.previewStoreCopy(db, owner, all, request([...COPY_GROUPS], source, target), now);
      expect(preview.groups.filter((g) => g.changed).map((g) => g.group)).toEqual([]);
    } finally {
      await db.updateTable("dishes").set({ name: "Kopi Susu Nostro" }).where("id", "=", kopi).execute();
    }
    // And the other way round: each group a copy changes leaves at least one audit row of its own.
    await db.updateTable("store_dish_prices").set({ price: 31000 }).where("store_id", "=", source).where("dish_id", "=", kopi).execute();
    const auditBefore = (await auditRows(target)).length;
    const result = await copy(owner, all, request([...COPY_GROUPS], source, target));
    expect(result.changed).toEqual(["prices"]);
    const audit = (await auditRows(target)).slice(auditBefore);
    expect(audit.map((row) => [row.table_name, row.record_id])).toEqual([["store_dish_prices", `${kopi}:dine_in`]]);
  });

  describe("a single money value that differs is named in the preview", () => {
    let a: string;
    let b: string;
    let taxCategory: string;

    beforeAll(async () => {
      const input = (code: string, name: string) => config.parseStoreInput({ code, name, address: "", phone: "", timezone: "", isActive: true });
      a = await config.createStore(db, owner, input("UJIA", "Uji A"));
      b = await config.createStore(db, owner, input("UJIB", "Uji B"));
      taxCategory = (
        await db.insertInto("tax_categories").values({ merchant_id: owner.merchantId, code: "bebas", name: "Bebas pajak" }).returning("id").executeTakeFirstOrThrow()
      ).id;
    });

    const preview = async (g: string) => {
      const result = group(await duplicate.previewStoreCopy(db, owner, all, request([g], a, b), now), g);
      expect(result.changed).toBe(true);
      expect(result.after.join("\n")).not.toBe(result.before.join("\n"));
      return result;
    };

    const setCharge = async (store: string, over: Record<string, unknown> = {}) => {
      await db.deleteFrom("charge_rules").where("store_id", "=", store).execute();
      await db
        .insertInto("charge_rules")
        .values({
          merchant_id: owner.merchantId,
          store_id: store,
          type: "service",
          code: "service",
          name: "Service",
          sequence: 20,
          base: "subtotal",
          rate: "5",
          rounding: "round",
          ...over,
        })
        .execute();
    };

    it.each([
      ["rounding", { rounding: "ceil" }, "pembulatan ke atas"],
      ["base", { base: "after_discount" }, "dari subtotal setelah diskon"],
      ["sequence", { sequence: 30 }, "urutan 30"],
      ["inclusive", { type: "tax", is_inclusive: true }, "5% termasuk harga"],
      ["fixed amount", { rate: null, fixed_amount: 2500 }, "Rp2.500"],
      ["type", { type: "custom" }, "urutan 20, jenis lainnya"],
      // Whole percents keep their zeros: 10 reads 10%, not 1%.
      ["rate 10", { rate: "10" }, "Service (service): 10%, dari subtotal"],
      ["rate 100", { rate: "100" }, "Service (service): 100%, dari subtotal"],
      ["rate 2,5", { rate: "2.5" }, "Service (service): 2,5%, dari subtotal"],
    ])("charges: %s", async (_name, over, text) => {
      await setCharge(b);
      await setCharge(a, over);
      expect((await preview("charges")).after.join("\n")).toContain(text);
    });

    it("charges: whole percents keep their zeros", () => {
      // 10 reads 10%, not 1%, whether the rate comes as "10" or as numeric(6,3) text "10.000".
      expect(["10", "100", "10.000", "100.000", "7.500", "2.5", "0.125"].map(duplicate.percentText)).toEqual([
        "10%",
        "100%",
        "10%",
        "100%",
        "7,5%",
        "2,5%",
        "0,125%",
      ]);
    });

    it("charges: tax-exempt categories by name", async () => {
      await setCharge(b);
      await setCharge(a, { exempt_tax_category_ids: [taxCategory] });
      expect((await preview("charges")).after.join("\n")).toContain("bebas untuk Bebas pajak");
    });

    /** A paid order at `store` whose charge points at `ruleId`, as checkout writes it. */
    const orderUsing = async (store: string, ruleId: string) => {
      const order = await db
        .insertInto("orders")
        .values({
          merchant_id: owner.merchantId,
          store_id: store,
          channel: "takeaway",
          business_date: "2026-10-01",
          rounding_mode: "none",
          order_no: `UJI-${ruleId.slice(0, 8)}`,
          subtotal: 100000,
          grand_total: 105000,
          status: "placed",
          payment_status: "paid",
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("order_charges")
        .values({ order_id: order.id, charge_rule_id: ruleId, type: "service", code: "service", name: "Service", sequence: 20, rounding: "round", base: "subtotal", rate: "5", base_amount: 100000, amount: 5000 })
        .execute();
      return order.id;
    };
    const ruleOf = (store: string, code: string) =>
      db.selectFrom("charge_rules").selectAll().where("store_id", "=", store).where("code", "=", code).executeTakeFirst();

    it("charges: keeps a rule an old order points at, updates it in place, and deletes the unused ones", async () => {
      await db.deleteFrom("charge_rules").where("store_id", "in", [a, b]).execute();
      // B: its own service (used by an order), its own pb1 (unused), a store-only bag fee (used).
      // A: its own pb1 only. Service and pb1 are merchant rules; "kantong" exists only at B.
      await setCharge(b, { rate: "8" });
      const usedService = (await ruleOf(b, "service"))!.id;
      await db
        .insertInto("charge_rules")
        .values([
          { merchant_id: owner.merchantId, store_id: b, type: "tax", code: "pb1", name: "PB1 B", sequence: 10, base: "subtotal", rate: "11" },
          { merchant_id: owner.merchantId, store_id: b, type: "packaging", code: "kantong", name: "Kantong", sequence: 40, base: "subtotal", fixed_amount: 2000 },
          { merchant_id: owner.merchantId, store_id: a, type: "tax", code: "pb1", name: "PB1 A", sequence: 10, base: "subtotal", rate: "12" },
        ])
        .execute();
      const pb1B = (await ruleOf(b, "pb1"))!.id;
      const usedBag = (await ruleOf(b, "kantong"))!.id;
      const serviceOrder = await orderUsing(b, usedService);
      const pb1Order = await orderUsing(b, pb1B);
      await orderUsing(b, usedBag);

      const shown = await duplicate.previewStoreCopy(db, owner, all, request(["charges"], a, b), now);
      await expect(duplicate.copyStoreConfig(db, owner, all, { ...request(["charges"], a, b), fingerprint: shown.fingerprint }, now)).resolves.toMatchObject({
        changed: ["charges"],
      });
      // The preview said what each kept rule charges and why it stays.
      const after = group(shown, "charges").after;
      expect(after).toContain("PB1 A (pb1): 12%, dari subtotal, semua cara pesan, pembulatan biasa, urutan 10, jenis pajak");
      expect(after).toContain(
        "Service (service): 5%, dari subtotal, semua cara pesan, pembulatan biasa, urutan 20, jenis biaya layanan, sama dengan semua toko (tetap tersimpan karena sudah dipakai pesanan)",
      );
      expect(after).toContain(
        "Kantong (kantong): tidak berlaku di toko ini, Rp2.000, dari subtotal, semua cara pesan, pembulatan biasa, urutan 40, jenis kemasan (tetap tersimpan karena sudah dipakai pesanan)",
      );

      // The rows the orders point at are the same rows, now charging what A charges.
      const service = (await ruleOf(b, "service"))!;
      expect([service.id, String(service.rate), service.is_active]).toEqual([usedService, "5.000", true]);
      const pb1 = (await ruleOf(b, "pb1"))!;
      expect([pb1.id, pb1.name, String(pb1.rate)]).toEqual([pb1B, "PB1 A", "12.000"]);
      expect((await ruleOf(b, "kantong"))!.is_active).toBe(false);
      const pointers = await db.selectFrom("order_charges").select(["order_id", "charge_rule_id"]).where("order_id", "in", [serviceOrder, pb1Order]).execute();
      expect(new Map(pointers.map((p) => [p.order_id, p.charge_rule_id]))).toEqual(new Map([[serviceOrder, usedService], [pb1Order, pb1B]]));
      // B now applies what A applies.
      const rules = await charges.listChargeRules(db, owner.merchantId);
      const applied = (store: string) => charges.effectiveRules(rules, store).filter((r) => r.isActive).map((r) => [r.code, r.rate, r.fixedAmount]);
      expect(applied(b)).toEqual(applied(a));
      // And a second run changes nothing.
      expect(group(await duplicate.previewStoreCopy(db, owner, all, request(["charges"], a, b), now), "charges").changed).toBe(false);

      // An unused rule only B has is still deleted.
      await setCharge(a);
      await db.insertInto("charge_rules").values({ merchant_id: owner.merchantId, store_id: b, type: "tax", code: "lain", name: "Lain", sequence: 50, base: "subtotal", rate: "1" }).execute();
      const replaced = await preview("charges");
      expect(replaced.after).toContain("Lain (lain): ikut aturan semua toko (aturan khusus cabang ini dihapus)");
      await copy(owner, all, request(["charges"], a, b));
      expect(await ruleOf(b, "lain")).toBeUndefined();
    });

    it("payments: a row something still points at is refused by name, not with a database error", async () => {
      const qris = await db
        .selectFrom("merchant_payment_methods")
        .select("id")
        .where("merchant_id", "=", owner.merchantId)
        .where("payment_method_code", "=", "qris")
        .executeTakeFirstOrThrow();
      await db.deleteFrom("store_payment_methods").where("store_id", "in", [a, b]).execute();
      await db.insertInto("store_payment_methods").values({ store_id: b, merchant_payment_method_id: qris.id }).execute();
      // Stands in for any table whose rows point at the target's setup with a NO ACTION foreign key.
      await sql`CREATE TABLE copy_test_ref (store_id uuid, method_id uuid, FOREIGN KEY (store_id, method_id) REFERENCES store_payment_methods (store_id, merchant_payment_method_id))`.execute(db);
      try {
        await sql`INSERT INTO copy_test_ref VALUES (${b}, ${qris.id})`.execute(db);
        await expect(copy(owner, all, request(["payments"], a, b))).rejects.toThrow(
          "Salinan Metode bayar gagal: data toko ini masih dipakai oleh transaksi lama.",
        );
        expect(await payments.getStoreMethods(db, owner.merchantId, b)).toHaveLength(1);
      } finally {
        await sql`DROP TABLE copy_test_ref`.execute(db);
      }
    });

    it("menu: a store without its own featured list shows the merchant's, by name", async () => {
      await highlights.saveFeatured(db, owner, null, [kopi]);
      try {
        await highlights.saveFeatured(db, owner, a, [croissant]);
        await highlights.saveFeatured(db, owner, b, null);
        let shown = await preview("menu");
        expect(shown.before).toEqual(["Item unggulan: Kopi Susu Nostro (ikut semua toko)"]);
        expect(shown.after).toEqual(["Item unggulan: Butter Croissant"]);

        // The other way: B's own list goes, and B shows the merchant's again.
        await highlights.saveFeatured(db, owner, a, null);
        await highlights.saveFeatured(db, owner, b, [croissant]);
        shown = await preview("menu");
        expect(shown.before).toEqual(["Item unggulan: Butter Croissant"]);
        expect(shown.after).toEqual(["Item unggulan: Kopi Susu Nostro (ikut semua toko)"]);
        await copy(owner, all, request(["menu"], a, b));
        expect(await highlights.getFeatured(db, owner.merchantId, b)).toEqual({ dishIds: [kopi], inherited: true });
        expect(group(await duplicate.previewStoreCopy(db, owner, all, request(["menu"], a, b), now), "menu").changed).toBe(false);
      } finally {
        await db.deleteFrom("featured_dishes").where("store_id", "is", null).execute();
      }
    });

    it("payments: sources", async () => {
      const qris = await db
        .selectFrom("merchant_payment_methods")
        .select("id")
        .where("merchant_id", "=", owner.merchantId)
        .where("payment_method_code", "=", "qris")
        .executeTakeFirstOrThrow();
      for (const [store, sources] of [[b, null], [a, ["kiosk"]]] as const) {
        await db.deleteFrom("store_payment_methods").where("store_id", "=", store).execute();
        await db.insertInto("store_payment_methods").values({ store_id: store, merchant_payment_method_id: qris.id, sources: sources ? [...sources] : null }).execute();
      }
      const result = await preview("payments");
      expect(result.before).toContain("QRIS: aktif, semua cara pesan, urutan 1");
      expect(result.after).toContain("QRIS: aktif, semua cara pesan, hanya kiosk, urutan 1");
    });

    const setPrices = async (store: string, price: number, available: boolean, delta: number) => {
      await db.deleteFrom("store_dish_prices").where("store_id", "=", store).execute();
      await db.deleteFrom("option_price_overrides").where("store_id", "=", store).execute();
      await db.insertInto("store_dish_prices").values({ store_id: store, dish_id: kopi, channel: "dine_in", price, is_available: available }).execute();
      await db.insertInto("option_price_overrides").values({ option_id: optionId, store_id: store, channel: "takeaway", price_delta: delta }).execute();
    };

    it("prices: one dish price", async () => {
      await setPrices(b, 30000, true, 7000);
      await setPrices(a, 31000, true, 7000);
      const result = await preview("prices");
      expect(result.before).toEqual(["Kopi Susu Nostro (makan di tempat): Rp30.000, tersedia", "1 lainnya tetap sama"]);
      expect(result.after).toEqual(["Kopi Susu Nostro (makan di tempat): Rp31.000, tersedia", "1 lainnya tetap sama"]);
    });

    // PM, #421: Habis is not copied; every item the new branch sells starts Tersedia.
    it("prices: Habis at the source is not copied", async () => {
      await setPrices(b, 30000, true, 7000);
      await setPrices(a, 31000, false, 7000);
      const result = await preview("prices");
      expect(result.after).toContain("Kopi Susu Nostro (makan di tempat): Rp31.000, tersedia");
      expect(result.after.join("\n")).not.toMatch(/tidak tersedia/);
    });

    // PM on #533: Habis is the target branch's own stock, not part of the copied menu. An item the target
    // already sold keeps its Habis; an item it starts selling because of the copy starts Tersedia.
    it("prices: the target keeps its own Habis, and an item it starts selling starts Tersedia", async () => {
      await setPrices(b, 30000, false, 7000);
      await setPrices(a, 31000, true, 7000);
      const result = await preview("prices");
      expect(result.after).toContain("Kopi Susu Nostro (makan di tempat): Rp31.000, tidak tersedia");

      // B does not sell the croissant and has an old Habis row for it; A sells it.
      await db.insertInto("store_dish_not_sold").values({ store_id: b, dish_id: croissant }).execute();
      await db.insertInto("store_dish_prices").values({ store_id: b, dish_id: croissant, channel: "takeaway", price: null, is_available: false }).execute();
      try {
        // #552 and #561: the preview names the kept Habis, and says the croissant starts selling.
        const shown = await duplicate.previewStoreCopy(db, owner, all, request(["prices"], a, b), now);
        expect(shown.kept).toEqual(["Kopi Susu Nostro (makan di tempat) Habis dipertahankan"]);
        const lines = group(shown, "prices");
        expect(lines.before).toContain("Butter Croissant: tidak dijual di cabang ini");
        expect(lines.after).toContain("Butter Croissant: mulai dijual, Tersedia");
        expect(lines.after.join("\n")).not.toMatch(/Butter Croissant: dijual \(dihapus/);
        for (const keepTargetPrices of [false, true]) {
          const req = { ...request(["prices"], a, b), keepTargetPrices };
          await copy(owner, all, req);
          const rows = await db.selectFrom("store_dish_prices").select(["dish_id", "channel", "price", "is_available"]).where("store_id", "=", b).execute();
          expect(rows.find((r) => r.dish_id === kopi && r.channel === "dine_in"), `keep ${keepTargetPrices}`).toMatchObject({ is_available: false });
          expect(rows.filter((r) => r.dish_id === croissant).every((r) => r.is_available), `keep ${keepTargetPrices}`).toBe(true);
          expect(await db.selectFrom("store_dish_not_sold").select("dish_id").where("store_id", "=", b).execute()).toEqual([]);
          // Back to the starting point for the other mode.
          await db.deleteFrom("store_dish_prices").where("store_id", "=", b).where("dish_id", "=", croissant).execute();
          await db.insertInto("store_dish_prices").values({ store_id: b, dish_id: croissant, channel: "takeaway", price: null, is_available: false }).execute();
          await db.insertInto("store_dish_not_sold").values({ store_id: b, dish_id: croissant }).onConflict((oc) => oc.doNothing()).execute();
        }
      } finally {
        await db.deleteFrom("store_dish_not_sold").where("store_id", "in", [a, b]).execute();
        await db.deleteFrom("store_dish_prices").where("store_id", "in", [a, b]).where("dish_id", "=", croissant).execute();
      }
    });

    it("prices: one option price", async () => {
      await setPrices(b, 30000, true, 7000);
      await setPrices(a, 30000, true, 8000);
      const result = await preview("prices");
      expect(result.before).toContain("Kopi Susu Nostro – Extra shot (bawa pulang): +Rp7.000");
      expect(result.after).toContain("Kopi Susu Nostro – Extra shot (bawa pulang): +Rp8.000");
    });
  });

  it("rolls the whole copy back when the copied payment methods leave a paid-first channel without an online method", async () => {
    // Tebet takes only cash at the counter; RSPI still has takeaway paid per order.
    await payments.saveStoreMethods(db, owner, tebet, null);
    await config.saveStoreChannel(db, owner, tebet, { channel: "takeaway", isEnabled: true, paymentTiming: "pay_at_counter", dineInMode: null, minOrderAmount: 0, callWaiter: false, requestBill: false, formTemplateId: null });
    await payments.saveStoreMethods(db, owner, tebet, [{ code: "cash_at_counter", isEnabled: true, channels: null, minAmount: null, maxAmount: null }]);
    await config.saveStoreHours(db, owner, tebet, [{ day: 2, open: "10:00", close: "20:00" }]);
    const hoursBefore = await config.getStoreHours(db, rspi);
    const channelsBefore = await config.getStoreChannels(db, rspi);
    const auditBefore = (await auditRows(rspi)).length;

    await expect(copy(owner, all, request(["hours", "payments"], tebet, rspi))).rejects.toThrow(/Nostro RSPI: QR (meja|di kasir|bawa pulang) diatur Bayar tiap pesan/);
    expect(await config.getStoreHours(db, rspi)).toEqual(hoursBefore);
    expect(await config.getStoreChannels(db, rspi)).toEqual(channelsBefore);
    expect(await payments.getStoreMethods(db, owner.merchantId, rspi)).toBeNull();
    expect((await auditRows(rspi)).length).toBe(auditBefore);

    // With the channels copied too, takeaway is paid at the counter and the copy goes through.
    const result = await copy(owner, all, request(["hours", "channels", "payments"], tebet, rspi));
    expect(result.changed).toEqual(["hours", "channels", "payments"]);
    expect(await config.getStoreHours(db, rspi)).toEqual([{ day: 2, open: "10:00", close: "20:00" }]);
  });
});
