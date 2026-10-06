import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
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

type Actor = { merchantId: string; membershipId: string | null };

describe("copy group parsing", () => {
  it("accepts known groups once each and refuses the rest", () => {
    expect(parseCopyGroups(["hours", "charges", "hours"])).toEqual(["hours", "charges"]);
    expect(() => parseCopyGroups([])).toThrow(StoreCopyError);
    expect(() => parseCopyGroups(["hours", "devices"])).toThrow(/tidak dikenal/);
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
    await config.addStoreClosure(db, owner, tebet, "2026-12-25", "Natal", "2026-10-06");
    await db.insertInto("store_closures").values({ store_id: tebet, closed_on: "2026-01-01" as unknown as Date, reason: "Tahun baru" }).execute();
    await config.saveStoreChannel(db, owner, tebet, {
      channel: "dine_in",
      isEnabled: true,
      paymentTiming: "pay_at_counter",
      dineInMode: "counter",
      minOrderAmount: 0,
    });
    await config.saveStoreChannel(db, owner, tebet, {
      channel: "takeaway",
      isEnabled: true,
      paymentTiming: "pay_per_order",
      dineInMode: null,
      minOrderAmount: 50000,
    });
    await config.saveStoreSettings(db, owner, tebet, { payment_timeout_min: 30, accept_mode: "manual", queue_prefix: "T" }, 0);
    await config.setStorePause(db, owner, tebet, true, null);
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
    await highlights.saveSchedule(db, owner, { categoryId }, tebet, [{ day: 1, open: "07:00", close: "11:00" }]);
    await highlights.saveFeatured(db, owner, tebet, [croissant, kopi]);

    // Tebet's physical data, which must never move.
    await db.insertInto("dining_tables").values({ store_id: tebet, code: "T1", qr_token: "qr-tebet-t1" }).execute();
    const device = await db
      .insertInto("ordering_devices")
      .values({ store_id: tebet, type: "console", code: "KASIR-01", name: "Kasir Tebet" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("printers")
      .values({ store_id: tebet, name: "Dapur", role: "kitchen", connection: "lan", address: "192.168.1.20:9100", device_id: device.id })
      .execute();
    await db.insertInto("store_stock").values({ store_id: tebet, dish_id: croissant, qty_on_hand: "12" }).execute();
    await db.insertInto("store_queue_counters").values({ store_id: tebet, business_date: "2026-10-06" as unknown as Date, last_number: 42 }).execute();

    // Bintaro already has a closure of its own, kept when Tebet's are added.
    await config.addStoreClosure(db, owner, bintaro, "2026-11-10", "Renovasi", "2026-10-06");
    // Bintaro had its own price for a dish Tebet does not override; replaced by Tebet's list.
    await db.insertInto("store_dish_prices").values({ store_id: bintaro, dish_id: croissant, channel: "dine_in", price: 35000, is_available: true }).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("lists only other stores of the merchant the staff member manages as sources", async () => {
    expect((await duplicate.listCopySources(db, owner, bintaro)).map((s) => s.name)).toEqual(["Nostro RSPI", "Nostro Tebet"]);
    expect((await duplicate.listCopySources(db, limited, bintaro)).map((s) => s.name)).toEqual(["Nostro RSPI"]);
    expect(await duplicate.listCopySources(db, other, bintaro)).toEqual([]);
  });

  it("previews before and after per group without writing anything", async () => {
    const auditBefore = (await auditRows(bintaro)).length;
    const preview = await duplicate.previewStoreCopy(db, owner, all, request([...COPY_GROUPS]), now);
    expect(preview.source.name).toBe("Nostro Tebet");
    expect(preview.target.name).toBe("Cafe Indy Bintaro");
    expect(preview.groups.map((g) => g.group)).toEqual([...COPY_GROUPS]);
    expect(preview.groups.every((g) => g.changed)).toBe(true);
    const hours = preview.groups.find((g) => g.group === "hours")!;
    expect(hours.before).toContain("Jam buka belum diatur (selalu buka)");
    expect(hours.after).toContain("Senin: 07:00–22:00");
    expect(hours.after).toContain("Sabtu–Minggu: 08:00–23:00");
    expect(hours.after.join(" ")).toMatch(/2 tanggal tutup mendatang/);
    const channels = preview.groups.find((g) => g.group === "channels")!;
    expect(channels.after).toContain("Bawa pulang: bayar tiap pesan, minimal Rp50.000");
    expect(preview.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect((await auditRows(bintaro)).length).toBe(auditBefore);
    expect(await config.getStoreHours(db, bintaro)).toEqual([]);
  });

  it("copies every group in one go and writes one audit row per group", async () => {
    const preview = await duplicate.previewStoreCopy(db, owner, all, request([...COPY_GROUPS]), now);
    const auditBefore = (await auditRows(bintaro)).length;
    const result = await duplicate.copyStoreConfig(db, owner, all, { ...request([...COPY_GROUPS]), fingerprint: preview.fingerprint }, now);
    expect(result.changed).toEqual([...COPY_GROUPS]);

    expect(await config.getStoreHours(db, bintaro)).toEqual(await config.getStoreHours(db, tebet));
    // Future closures merge with Bintaro's own; the past one stays behind.
    expect(await config.getStoreClosures(db, bintaro)).toEqual([
      { date: "2026-11-10", reason: "Renovasi" },
      { date: "2026-12-25", reason: "Natal" },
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

    const prices = await db.selectFrom("store_dish_prices").select(["dish_id", "channel", "price", "is_available"]).where("store_id", "=", bintaro).orderBy("dish_id").execute();
    expect(prices.map((p) => [p.dish_id, p.channel, p.price === null ? null : Number(p.price), p.is_available]).sort()).toEqual(
      [
        [kopi, "dine_in", 30000, true],
        [croissant, "takeaway", null, false],
      ].sort(),
    );
    const option = await db.selectFrom("option_price_overrides").select("price_delta").where("store_id", "=", bintaro).execute();
    expect(option.map((o) => Number(o.price_delta))).toEqual([7000]);
    expect(await highlights.getSchedule(db, owner.merchantId, { categoryId }, bintaro)).toEqual({
      ranges: [{ day: 1, open: "07:00", close: "11:00" }],
      inherited: false,
    });
    expect((await highlights.getFeatured(db, owner.merchantId, bintaro)).dishIds).toEqual([croissant, kopi]);

    const audit = (await auditRows(bintaro)).slice(auditBefore);
    expect(audit.map((row) => row.table_name)).toEqual([
      "store_hours",
      "store_channels",
      "store_settings",
      "charge_rules",
      "store_payment_methods",
      "store_dish_prices",
      "menu_schedules",
    ]);
    expect(audit.every((row) => row.merchant_id === owner.merchantId && row.record_id === bintaro && row.changed_via === "web_admin")).toBe(true);
    expect(audit[0].new_value).toMatchObject({ copiedFrom: tebet });
  });

  it("leaves identity, physical data and the source untouched", async () => {
    const target = await db.selectFrom("stores").selectAll().where("id", "=", bintaro).executeTakeFirstOrThrow();
    expect([target.name, target.code, target.address]).toEqual(["Cafe Indy Bintaro", "BTR", null]);
    for (const table of ["dining_tables", "ordering_devices", "printers", "store_stock", "store_queue_counters"] as const) {
      const rows = await db.selectFrom(table).select("store_id").where("store_id", "=", bintaro).execute();
      expect(rows, table).toEqual([]);
    }
    expect(await db.selectFrom("integrations").selectAll().execute()).toEqual([]);
    expect(await config.getStoreClosures(db, tebet)).toEqual([
      { date: "2026-01-01", reason: "Tahun baru" },
      { date: "2026-12-25", reason: "Natal" },
    ]);
    expect((await config.getStoreSettings(db, owner.merchantId, tebet)).isPaused).toBe(true);
  });

  it("changes nothing and writes no audit row when run again", async () => {
    const preview = await duplicate.previewStoreCopy(db, owner, all, request([...COPY_GROUPS]), now);
    expect(preview.groups.every((g) => !g.changed)).toBe(true);
    const auditBefore = (await auditRows(bintaro)).length;
    const settingsVersion = (await config.getStoreSettings(db, owner.merchantId, bintaro)).version;
    const result = await duplicate.copyStoreConfig(db, owner, all, request([...COPY_GROUPS]), now);
    expect(result.changed).toEqual([]);
    expect((await auditRows(bintaro)).length).toBe(auditBefore);
    expect((await config.getStoreSettings(db, owner.merchantId, bintaro)).version).toBe(settingsVersion);
  });

  it("copies only the groups asked for", async () => {
    await duplicate.copyStoreConfig(db, owner, all, request(["hours"], tebet, rspi), now);
    const rspiChannels = await config.getStoreChannels(db, rspi);
    expect(await config.getStoreHours(db, rspi)).toHaveLength(3);
    expect(rspiChannels.find((c) => c.channel === "dine_in")?.paymentTiming).toBe("pay_per_order");
    expect(await payments.getStoreMethods(db, owner.merchantId, rspi)).toBeNull();
  });

  it("refuses a source from another merchant, the same store, and a store-limited staff member's other stores", async () => {
    await expect(duplicate.previewStoreCopy(db, owner, all, request(["hours"], otherStore), now)).rejects.toThrow(/Toko sumber tidak ditemukan/);
    await expect(duplicate.copyStoreConfig(db, owner, all, request(["hours"], otherStore), now)).rejects.toThrow(StoreCopyError);
    await expect(duplicate.copyStoreConfig(db, other, all, request(["hours"], otherStore, bintaro), now)).rejects.toThrow(/tidak ditemukan/);
    await expect(duplicate.copyStoreConfig(db, owner, all, request(["hours"], bintaro, bintaro), now)).rejects.toThrow(/toko lain/);
    // Limited staff manage Bintaro but not Tebet.
    await expect(duplicate.copyStoreConfig(db, limited, all, request(["hours"], tebet, rspi), now)).rejects.toThrow(/Toko sumber tidak ditemukan/);
    await expect(duplicate.copyStoreConfig(db, limited, all, request(["hours"], rspi, tebet), now)).rejects.toThrow(/tidak ditemukan/);
    await expect(duplicate.copyStoreConfig(db, limited, all, request(["hours"], rspi, bintaro), now)).resolves.toBeTruthy();
  });

  it("refuses a group whose permission the staff member lacks, before writing anything", async () => {
    const onlyStore = (permission: string) => permission === "store.write";
    const auditBefore = (await auditRows(rspi)).length;
    await expect(duplicate.copyStoreConfig(db, owner, onlyStore, request(["channels", "charges"], tebet, rspi), now)).rejects.toThrow(
      /Pajak, biaya & pembulatan/,
    );
    await expect(duplicate.copyStoreConfig(db, owner, onlyStore, request(["payments"], tebet, rspi), now)).rejects.toThrow(/Metode bayar/);
    await expect(duplicate.copyStoreConfig(db, owner, (p) => p !== "menu.availability", request(["prices"], tebet, rspi), now)).rejects.toThrow(
      /Harga & ketersediaan menu/,
    );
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

  it("rolls the whole copy back when the copied payment methods leave a paid-first channel without an online method", async () => {
    // Tebet takes only cash at the counter; RSPI still has takeaway paid per order.
    await payments.saveStoreMethods(db, owner, tebet, null);
    await config.saveStoreChannel(db, owner, tebet, { channel: "takeaway", isEnabled: true, paymentTiming: "pay_at_counter", dineInMode: null, minOrderAmount: 0 });
    await payments.saveStoreMethods(db, owner, tebet, [{ code: "cash_at_counter", isEnabled: true, channels: null, minAmount: null, maxAmount: null }]);
    await config.saveStoreHours(db, owner, tebet, [{ day: 2, open: "10:00", close: "20:00" }]);
    const hoursBefore = await config.getStoreHours(db, rspi);
    const auditBefore = (await auditRows(rspi)).length;

    await expect(duplicate.copyStoreConfig(db, owner, all, request(["hours", "payments"], tebet, rspi), now)).rejects.toThrow(
      /Nostro RSPI: .*dibayar tiap pesan/,
    );
    expect(await config.getStoreHours(db, rspi)).toEqual(hoursBefore);
    expect(await payments.getStoreMethods(db, owner.merchantId, rspi)).toBeNull();
    expect((await auditRows(rspi)).length).toBe(auditBefore);

    // With the channels copied too, takeaway is paid at the counter and the copy goes through.
    const result = await duplicate.copyStoreConfig(db, owner, all, request(["hours", "channels", "payments"], tebet, rspi), now);
    expect(result.changed).toEqual(["hours", "channels", "payments"]);
    expect(await config.getStoreHours(db, rspi)).toEqual([{ day: 2, open: "10:00", close: "20:00" }]);
  });
});
