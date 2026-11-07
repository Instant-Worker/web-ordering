import { amountInRange } from "@/lib/ordering/cart";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { decodeEntryRequest, defaultTheme, encodeEntryRequest, loadMenuSnapshot, loadOrderPage, offeredModes, parseEntryRequest, readTheme } = await import(
  "@/server/order/menu"
);
const { listGuestStores } = await import("@/server/order/stores");
const { localizeMenu } = await import("@/lib/ordering/menu-locale");
const { loadModifierRows } = await import("@/server/order/modifier-rows");
const { buildModifierTree } = await import("@/server/order/menu-tree");
const { findEntry, quoteGuestOrder } = await import("@/server/order/place");

describe("guest entry links", () => {
  it("reads a table QR and a takeaway link", () => {
    expect(parseEntryRequest(new URLSearchParams("t=abc_-1"))).toEqual({ kind: "table", qrToken: "abc_-1" });
    expect(parseEntryRequest(new URLSearchParams("store=UTAMA&channel=takeaway"))).toEqual({
      kind: "store",
      storeCode: "UTAMA",
      channel: "takeaway",
    });
  });

  it("treats anything else as the plain menu link", () => {
    for (const query of ["", "store=", "store=UTAMA&channel=delivery", "store=a%3Ab&channel=takeaway", "store=a%3Ab"]) {
      expect(parseEntryRequest(new URLSearchParams(query))).toEqual({ kind: "none" });
    }
  });

  it("keeps a malformed table QR a table QR that matches nothing, never the plain link (#647)", () => {
    for (const query of ["t=", "t=a:b", `t=${"x".repeat(65)}`, "t=a%20b"]) {
      expect(parseEntryRequest(new URLSearchParams(query))).toEqual({ kind: "table", qrToken: "-" });
    }
    // The entry cookie carries it as written, so the next page still knows it was a table QR.
    const dead = parseEntryRequest(new URLSearchParams("t="));
    expect(decodeEntryRequest(encodeEntryRequest(dead)!)).toEqual(dead);
  });

  it("reads a store the guest picked on the merchant's link", () => {
    expect(parseEntryRequest(new URLSearchParams("store=UTAMA"))).toEqual({ kind: "chosen", storeCode: "UTAMA" });
  });

  it("reads a store's order mode link, and only with a well-formed id and no channel", () => {
    expect(parseEntryRequest(new URLSearchParams("store=RSPI&mode=0f6b2c1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f"))).toEqual({ kind: "mode", storeCode: "RSPI", modeId: "0f6b2c1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f" });
    expect(parseEntryRequest(new URLSearchParams("store=RSPI&mode=0F6B2C1E-3D4A-4B5C-8D9E-0A1B2C3D4E5F"))).toMatchObject({ modeId: "0f6b2c1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f" });
    for (const query of ["store=RSPI&mode=room", "store=RSPI&mode=", "mode=0f6b2c1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f", "store=RSPI&mode=0f6b2c1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f&channel=takeaway"]) {
      expect(parseEntryRequest(new URLSearchParams(query))).toEqual({ kind: "none" });
    }
    const mode = parseEntryRequest(new URLSearchParams("store=RSPI&mode=0f6b2c1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f"));
    expect(encodeEntryRequest(mode)).toBe("m:RSPI:0f6b2c1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f");
    expect(decodeEntryRequest(encodeEntryRequest(mode)!)).toEqual(mode);
    expect(decodeEntryRequest("m:RSPI:not-an-id")).toEqual({ kind: "none" });
  });

  it("round-trips through the cookie and re-checks what comes back", () => {
    const table = parseEntryRequest(new URLSearchParams("t=tok"));
    const store = parseEntryRequest(new URLSearchParams("store=UTAMA&channel=takeaway"));
    const chosen = parseEntryRequest(new URLSearchParams("store=UTAMA"));
    expect(decodeEntryRequest(encodeEntryRequest(table)!)).toEqual(table);
    expect(decodeEntryRequest(encodeEntryRequest(store)!)).toEqual(store);
    expect(encodeEntryRequest(chosen)).toBe("c:UTAMA");
    expect(decodeEntryRequest("c:UTAMA")).toEqual(chosen);
    expect(decodeEntryRequest("c:UTAMA:takeaway")).toEqual({ kind: "none" });
    expect(encodeEntryRequest({ kind: "none" })).toBeNull();
    expect(decodeEntryRequest("s:UTAMA:dine_in")).toEqual({ kind: "none" });
    expect(decodeEntryRequest("x:whatever")).toEqual({ kind: "none" });
    expect(decodeEntryRequest(undefined)).toEqual({ kind: "none" });
  });

  it("takes only well-formed theme colours", () => {
    expect(readTheme({})).toEqual(defaultTheme);
    expect(readTheme({ theme: { primary: "#112233", ink: "red", accent: "#12345" } })).toEqual({
      ...defaultTheme,
      primary: "#112233",
    });
  });
});

// Review 5573077275 of #432: the modes exempt from the store's contact rules come from the same list as
// the modes the page offers, so the page never names an exempt mode it does not offer.
describe("modes a guest page offers", () => {
  const atTable = { table: { id: "t", code: "A1" } as never, tableQrAtCounter: undefined };
  const atCounterQr = { table: null, tableQrAtCounter: true as const };
  const storeLink = { table: null, tableQrAtCounter: undefined };

  it("lists exempt modes only among the modes offered", () => {
    // Dine in cannot be paid for here, so only takeaway is offered: nothing to exempt at a counter-mode table QR.
    expect(offeredModes(atCounterQr, ["dine_in", "takeaway"], ["takeaway"])).toEqual({ serviceModes: ["TAKEAWAY"], contactExemptModes: [] });
    expect(offeredModes(atCounterQr, ["dine_in", "takeaway"], ["dine_in", "takeaway"])).toEqual({
      serviceModes: ["DINE_IN", "TAKEAWAY"],
      contactExemptModes: ["DINE_IN"],
    });
    expect(offeredModes(atTable, ["dine_in", "takeaway"], ["dine_in"])).toEqual({ serviceModes: ["DINE_IN"], contactExemptModes: ["DINE_IN"] });
    expect(offeredModes(storeLink, ["dine_in", "takeaway"], ["takeaway"])).toEqual({ serviceModes: ["TAKEAWAY"], contactExemptModes: [] });
  });

  it("falls back to every channel of the entry when none can be ordered, for both lists", () => {
    expect(offeredModes(atTable, ["dine_in", "takeaway"], [])).toEqual({ serviceModes: ["DINE_IN", "TAKEAWAY"], contactExemptModes: ["DINE_IN", "TAKEAWAY"] });
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("guest menu against PostgreSQL", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let storeId: string;
  let otherStoreId: string;
  const ids: Record<string, string> = {};

  const dish = async (name: string, basePrice: number, extra: Partial<{ track_stock: boolean; kind: string; is_active: boolean }> = {}) => {
    const row = await db
      .insertInto("dishes")
      .values({ merchant_id: merchantId, name, base_price: basePrice, ...extra })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids[name] = row.id;
    return row.id;
  };

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    const [a, b, closed] = await db
      .insertInto("merchants")
      .values([
        { name: "Kopi Senja", slug: "kopi-senja" },
        { name: "Warung B", slug: "warung-b" },
        { name: "Tutup", slug: "tutup", status: "suspended" },
      ])
      .returning("id")
      .execute();
    merchantId = a.id;
    await db
      .insertInto("merchant_settings")
      .values([
        { merchant_id: a.id, extra: JSON.stringify({ theme: { primary: "#123456" } }) },
        { merchant_id: b.id },
        { merchant_id: closed.id },
      ])
      .execute();
    const stores = await db
      .insertInto("stores")
      .values([
        { merchant_id: a.id, code: "A1", name: "Senja Tebet" },
        { merchant_id: a.id, code: "B2", name: "Senja Kemang" },
        { merchant_id: b.id, code: "A1", name: "Warung B" },
      ])
      .returning("id")
      .execute();
    [storeId, otherStoreId] = [stores[0].id, stores[1].id];
    await db
      .insertInto("store_channels")
      .values([
        { store_id: storeId, channel: "dine_in", dine_in_mode: "table_qr" },
        { store_id: storeId, channel: "takeaway" },
        { store_id: otherStoreId, channel: "dine_in", dine_in_mode: "counter" },
        { store_id: otherStoreId, channel: "takeaway", is_enabled: false },
        { store_id: stores[2].id, channel: "dine_in", dine_in_mode: "table_qr" },
      ])
      .execute();
    await db
      .insertInto("dining_tables")
      .values([
        { store_id: storeId, code: "7", area: "Teras", qr_token: "table-7" },
        { store_id: storeId, code: "8", qr_token: "table-8-off", is_active: false },
        { store_id: stores[2].id, code: "1", qr_token: "other-merchant" },
      ])
      .execute();

    const [drinks, food] = await db
      .insertInto("categories")
      .values([
        { merchant_id: a.id, name: "Minuman", sort_order: 2 },
        { merchant_id: a.id, name: "Makanan", sort_order: 1 },
      ])
      .returning("id")
      .execute();
    ids.drinks = drinks.id;
    ids.food = food.id;

    await dish("Es Kopi", 20000);
    await dish("Nasi Goreng", 30000);
    await dish("Croissant", 25000, { track_stock: true });
    await dish("Mie Ayam", 28000);
    await dish("Arsip", 10000, { is_active: false });
    await dish("Gula Aren", 0, { kind: "modifier" });
    await dish("Oat Milk", 0, { kind: "modifier" });
    await dish("Susu Almond", 0, { kind: "modifier" });
    await dish("Telur", 0, { kind: "modifier" });
    await db
      .insertInto("category_dishes")
      .values([
        { category_id: drinks.id, dish_id: ids["Es Kopi"] },
        { category_id: food.id, dish_id: ids["Es Kopi"], sort_order: 9 },
        { category_id: food.id, dish_id: ids["Nasi Goreng"] },
        { category_id: food.id, dish_id: ids["Croissant"] },
        { category_id: food.id, dish_id: ids["Mie Ayam"] },
        { category_id: food.id, dish_id: ids["Arsip"] },
      ])
      .execute();

    await db
      .insertInto("store_dish_prices")
      .values([
        { store_id: storeId, dish_id: ids["Es Kopi"], channel: "takeaway", price: 18000 },
        { store_id: storeId, dish_id: ids["Mie Ayam"], channel: "dine_in", is_available: false },
        { store_id: storeId, dish_id: ids["Susu Almond"], channel: "dine_in", is_available: false },
      ])
      .execute();

    const [milk, topping] = await db
      .insertInto("customization_groups")
      .values([
        { merchant_id: a.id, parent_dish_id: ids["Es Kopi"], name: "Susu", min_select: 1, max_select: 1 },
        { merchant_id: a.id, parent_dish_id: ids["Nasi Goreng"], name: "Topping", min_select: 1, max_select: 2 },
      ])
      .returning("id")
      .execute();
    const options = await db
      .insertInto("customization_options")
      .values([
        { merchant_id: a.id, group_id: milk.id, child_dish_id: ids["Gula Aren"], price_delta: 0, sort_order: 0 },
        { merchant_id: a.id, group_id: milk.id, child_dish_id: ids["Oat Milk"], price_delta: 5000, sort_order: 1 },
        { merchant_id: a.id, group_id: milk.id, child_dish_id: ids["Susu Almond"], price_delta: 6000, sort_order: 2 },
        { merchant_id: a.id, group_id: topping.id, child_dish_id: ids["Susu Almond"], price_delta: 0 },
      ])
      .returning("id")
      .execute();
    await db
      .insertInto("option_price_overrides")
      .values([
        { option_id: options[1].id, price_delta: 7000 },
        { option_id: options[1].id, store_id: storeId, price_delta: 6000 },
        { option_id: options[1].id, store_id: storeId, channel: "dine_in", price_delta: 4000 },
        { option_id: options[1].id, store_id: otherStoreId, channel: "dine_in", price_delta: 1 },
      ])
      .execute();

    await db
      .insertInto("dish_images")
      .values([
        { dish_id: ids["Es Kopi"], url: "https://img.test/kopi.webp", still_url: "https://img.test/kopi.still.webp", is_animated: true, duration_ms: 1600, is_primary: true },
        { dish_id: ids["Es Kopi"], url: "https://img.test/kopi-2.webp", sort_order: 1 },
        { dish_id: ids["Nasi Goreng"], url: "https://img.test/nasi.webp", alt: "Nasi goreng di piring putih", is_primary: true },
      ])
      .execute();

    await db
      .insertInto("merchant_payment_methods")
      .values([
        { merchant_id: a.id, payment_method_code: "qris" },
        { merchant_id: a.id, payment_method_code: "va_bca" },
        { merchant_id: a.id, payment_method_code: "va_bni" },
        { merchant_id: a.id, payment_method_code: "gopay", is_enabled: false },
        { merchant_id: a.id, payment_method_code: "cash_at_counter" },
      ])
      .execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  // #647: the first version of #409 sent this guest to the plain link, where the order carried no table.
  it("marks a table QR that no longer works as dead, for the guest to ask for a new one", async () => {
    for (const qrToken of ["no-such-table", "table-8-off", "other-merchant", "-"]) {
      const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken });
      expect(page).toMatchObject({ staleChoice: true, staleTable: true });
      await expect(findEntry(db, merchantId, { kind: "table", qrToken })).rejects.toMatchObject({ code: "table_unavailable" });
    }
    const live = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
    expect(live).toMatchObject({ staleChoice: false, staleTable: false });
  });

  it("marks a table QR dead when its store takes no guest dine in orders", async () => {
    await db.updateTable("store_channels").set({ guest_ordering: false }).where("store_id", "=", storeId).where("channel", "=", "dine_in").execute();
    try {
      expect(await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" })).toMatchObject({ staleChoice: true, staleTable: true });
      await expect(findEntry(db, merchantId, { kind: "table", qrToken: "table-7" })).rejects.toMatchObject({ code: "table_unavailable" });
    } finally {
      await db.updateTable("store_channels").set({ guest_ordering: true }).where("store_id", "=", storeId).where("channel", "=", "dine_in").execute();
    }
  });

  it("opens a table QR as dine in at that table with the dine-in menu", async () => {
    const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
    expect(page?.entry).toEqual({
      storeId,
      storeCode: "A1",
      table: { id: expect.any(String), code: "7", area: "Teras" },
      canSwitchStore: false,
      // Both switches start off for every store (migration 0028).
      tableService: { callWaiter: false, callStaff: false, requestBill: false, openBill: false },
      // "Jumlah maksimal per item" rides with the entry so the page can cap its steppers (#216).
      maxQtyPerItem: 20,
    });
    expect(page?.needsStoreChoice).toBe(false);
    expect(page?.tenant).toMatchObject({
      id: merchantId,
      slug: "kopi-senja",
      name: "Kopi Senja",
      locationName: "Senja Tebet",
      serviceModes: ["DINE_IN"],
      paymentChannels: ["QRIS", "VIRTUAL_ACCOUNT"],
      theme: { ...defaultTheme, primary: "#123456" },
    });
    const menu = page!.menu;
    expect(menu).toMatchObject({ source: "DATABASE", tenantId: merchantId, featuredMenuItemIds: [], pairingRules: [] });
    // Minuman's only dish is also in Makanan, which comes first, so Minuman has nothing left to show.
    expect(menu.categories.map((c) => c.name)).toEqual(["All", "Makanan"]);

    const byName = Object.fromEntries(menu.menuItems.map((item) => [item.name, item]));
    expect(Object.keys(byName)).toEqual(["Croissant", "Mie Ayam", "Nasi Goreng", "Es Kopi"]);
    expect(byName["Es Kopi"]).toMatchObject({ categoryId: ids.food, section: "Makanan", priceRupiah: 20000 });
  });

  it("shows a dish listed in two categories once", async () => {
    const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
    expect(page!.menu.menuItems.filter((item) => item.name === "Es Kopi")).toHaveLength(1);
  });

  it("marks sold-out dishes: switched off for the channel, out of stock, or a required choice with no options", async () => {
    const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
    const available = Object.fromEntries(page!.menu.menuItems.map((item) => [item.name, item.available]));
    // Mie Ayam is off for dine in, Croissant tracks stock and has none, Nasi Goreng's only topping is off.
    expect(available).toEqual({ "Nasi Goreng": false, Croissant: false, "Mie Ayam": false, "Es Kopi": true });
  });

  it("uses the store's price, the most specific option price and leaves out unavailable options", async () => {
    const dineIn = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
    const kopi = dineIn!.menu.menuItems.find((item) => item.name === "Es Kopi")!;
    expect(kopi.modifierGroups).toEqual([
      {
        id: expect.any(String),
        name: "Susu",
        helperText: "",
        minSelections: 1,
        maxSelections: 1,
        modifierOptions: [
          { id: expect.any(String), name: "Gula Aren", priceDeltaRupiah: 0 },
          { id: expect.any(String), name: "Oat Milk", priceDeltaRupiah: 4000 },
        ],
      },
    ]);

    const takeaway = await loadOrderPage(db, "kopi-senja", { kind: "store", storeCode: "A1", channel: "takeaway" });
    const takeawayKopi = takeaway!.menu.menuItems.find((item) => item.name === "Es Kopi")!;
    expect(takeawayKopi.priceRupiah).toBe(18000);
    expect(takeawayKopi.modifierGroups[0].modifierOptions.map((o) => [o.name, o.priceDeltaRupiah])).toEqual([
      ["Gula Aren", 0],
      ["Oat Milk", 6000],
      ["Susu Almond", 6000],
    ]);
    expect(takeaway!.tenant.serviceModes).toEqual(["TAKEAWAY"]);
    expect(takeaway!.entry.table).toBeNull();
  });

  it("prices the menu for each mode the guest can switch to", async () => {
    // Kemang on the plain link offers dine in at the counter and, once enabled, takeaway at its own price.
    await db.updateTable("stores").set({ is_active: false }).where("id", "=", storeId).execute();
    await db.updateTable("store_channels").set({ is_enabled: true }).where("store_id", "=", otherStoreId).where("channel", "=", "takeaway").execute();
    await db.insertInto("store_dish_prices").values({ store_id: otherStoreId, dish_id: ids["Mie Ayam"], channel: "takeaway", price: 30000 }).execute();
    try {
      const page = await loadOrderPage(db, "kopi-senja", { kind: "none" });
      expect(page?.tenant.serviceModes).toEqual(["DINE_IN", "TAKEAWAY"]);
      const mie = (mode: "DINE_IN" | "TAKEAWAY") => page!.menus[mode]?.menuItems.find((item) => item.name === "Mie Ayam")?.priceRupiah;
      expect(page!.menus.DINE_IN).toBe(page!.menu);
      expect([mie("DINE_IN"), mie("TAKEAWAY")]).toEqual([28000, 30000]);
    } finally {
      await db.deleteFrom("store_dish_prices").where("store_id", "=", otherStoreId).where("channel", "=", "takeaway").execute();
      await db.updateTable("store_channels").set({ is_enabled: false }).where("store_id", "=", otherStoreId).where("channel", "=", "takeaway").execute();
      await db.updateTable("stores").set({ is_active: true }).where("id", "=", storeId).execute();
    }
  });

  it("sends checkout the order mode's form, or the channel's own, and never another merchant's mode", async () => {
    const fields = JSON.stringify([{ id: "room", label: "Nomor kamar", labelEn: "Room number", type: "number", required: true }]);
    const template = await db.insertInto("form_templates").values({ merchant_id: merchantId, name: "Room Service", fields }).returning("id").executeTakeFirstOrThrow();
    const mode = await db
      .insertInto("store_order_modes")
      .values({ merchant_id: merchantId, store_id: storeId, name: "Room Service", base_channel: "takeaway", form_template_id: template.id })
      .returning("id")
      .executeTakeFirstOrThrow();
    try {
      const page = await loadOrderPage(db, "kopi-senja", { kind: "mode", storeCode: "A1", modeId: mode.id });
      expect(page!.tenant.serviceModes).toEqual(["TAKEAWAY"]);
      expect(page!.entry).toMatchObject({ storeCode: "A1", table: null, modeName: "Room Service" });
      expect(page!.tenant.forms?.TAKEAWAY?.map((f) => [f.id, f.label, f.labelEn, f.required])).toEqual([["room", "Nomor kamar", "Room number", true]]);

      // The table QR asks the dine-in channel's form once one is attached; takeaway on the same store asks nothing.
      await db.updateTable("store_channels").set({ form_template_id: template.id }).where("store_id", "=", storeId).where("channel", "=", "dine_in").execute();
      const table = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
      expect(table!.tenant.forms?.DINE_IN?.map((f) => f.id)).toEqual(["room"]);
      expect(table!.entry.modeName).toBeUndefined();
      const takeaway = await loadOrderPage(db, "kopi-senja", { kind: "store", storeCode: "A1", channel: "takeaway" });
      expect(takeaway!.tenant.forms).toEqual({});

      // Another merchant's link with the same store code does not open this mode; a switched-off mode falls back too.
      const other = await loadOrderPage(db, "warung-b", { kind: "mode", storeCode: "A1", modeId: mode.id });
      expect(other!.entry.modeName).toBeUndefined();
      expect(other!.tenant.forms).toEqual({});
      await db.updateTable("store_order_modes").set({ is_enabled: false }).where("id", "=", mode.id).execute();
      const off = await loadOrderPage(db, "kopi-senja", { kind: "mode", storeCode: "A1", modeId: mode.id });
      expect(off!.entry.modeName).toBeUndefined();
      // A mode link that stopped working is a stale link, not a dead table QR (#409, #647).
      expect(off).toMatchObject({ staleChoice: true, staleTable: false });
    } finally {
      await db.updateTable("store_channels").set({ form_template_id: null }).where("store_id", "=", storeId).execute();
      await db.deleteFrom("store_order_modes").where("id", "=", mode.id).execute();
      await db.deleteFrom("form_templates").where("id", "=", template.id).execute();
    }
  });

  it("shows the menu to read only when the link has no channel to order through", async () => {
    const page = await loadOrderPage(db, "warung-b", { kind: "none" });
    expect(page?.tenant.serviceModes).toEqual([]);
    expect(page?.ordering.mode).toBe("view_only");
  });

  it("shows the main photo, with the still frame first for an animation", async () => {
    const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
    const byName = Object.fromEntries(page!.menu.menuItems.map((item) => [item.name, item]));
    expect(byName["Es Kopi"]).toMatchObject({
      hasDishPhoto: true,
      imageSource: "MERCHANT",
      imageSrc: "https://img.test/kopi.still.webp",
      animatedImageSrc: "https://img.test/kopi.webp",
      imageAlt: "Es Kopi",
    });
    expect(byName["Nasi Goreng"]).toMatchObject({
      hasDishPhoto: true,
      imageSrc: "https://img.test/nasi.webp",
      imageAlt: "Nasi goreng di piring putih",
    });
    expect(byName["Nasi Goreng"].animatedImageSrc).toBeUndefined();
    expect(byName["Croissant"]).toMatchObject({ hasDishPhoto: false, imageSrc: "" });
  });

  it("sends every photo of a dish for the gallery: still, animation and loop length (ORD2-12b)", async () => {
    const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
    const byName = Object.fromEntries(page!.menu.menuItems.map((item) => [item.name, item]));
    expect(byName["Es Kopi"].images).toEqual([
      { still: "https://img.test/kopi.still.webp", animated: "https://img.test/kopi.webp", durationMs: 1600, alt: "Es Kopi" },
      { still: "https://img.test/kopi-2.webp", animated: undefined, durationMs: undefined, alt: "Es Kopi" },
    ]);
    expect(byName["Nasi Goreng"].images).toEqual([{ still: "https://img.test/nasi.webp", animated: undefined, durationMs: undefined, alt: "Nasi goreng di piring putih" }]);
    expect(byName["Croissant"].images).toBeUndefined();
  });

  it("puts the cover photo first, orders the rest by sort order, and stops at six", async () => {
    const nasi = await db.selectFrom("dishes").select("id").where("merchant_id", "=", merchantId).where("name", "=", "Nasi Goreng").executeTakeFirstOrThrow();
    const extra = await db
      .insertInto("dish_images")
      .values(Array.from({ length: 7 }, (_, i) => ({ dish_id: nasi.id, url: `https://img.test/nasi-${i + 1}.webp`, sort_order: i + 1 })))
      .returning(["id", "url"])
      .execute();
    try {
      const urls = async () => {
        const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
        return page!.menu.menuItems.find((item) => item.name === "Nasi Goreng")!.images!.map((image) => image.still.replace("https://img.test/", ""));
      };
      expect(await urls()).toEqual(["nasi.webp", "nasi-1.webp", "nasi-2.webp", "nasi-3.webp", "nasi-4.webp", "nasi-5.webp"]);
      // Studio's "make main" moves no sort order: the new cover still leads and the rest keep their order.
      await db.updateTable("dish_images").set({ is_primary: false }).where("dish_id", "=", nasi.id).execute();
      await db.updateTable("dish_images").set({ is_primary: true }).where("id", "=", extra.find((row) => row.url.endsWith("nasi-3.webp"))!.id).execute();
      expect(await urls()).toEqual(["nasi-3.webp", "nasi.webp", "nasi-1.webp", "nasi-2.webp", "nasi-4.webp", "nasi-5.webp"]);
    } finally {
      await db.deleteFrom("dish_images").where("id", "in", extra.map((row) => row.id)).execute();
      await db.updateTable("dish_images").set({ is_primary: true }).where("dish_id", "=", nasi.id).where("url", "=", "https://img.test/nasi.webp").execute();
    }
  });

  it("hides sold-out dishes when the store says so", async () => {
    await db.insertInto("store_settings").values({ store_id: storeId, sold_out_display: "hide" }).execute();
    try {
      const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
      expect(page!.menu.menuItems.map((item) => item.name)).toEqual(["Es Kopi"]);
      expect(page!.menu.categories.map((c) => c.name)).toEqual(["All", "Makanan"]);
    } finally {
      await db.deleteFrom("store_settings").where("store_id", "=", storeId).execute();
    }
  });

  it("tells the page when the store turned item notes off, so it hides the note field (#367)", async () => {
    const before = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
    expect(before!.entry.itemNotes).toBeUndefined();
    await db.insertInto("store_settings").values({ store_id: storeId, allow_item_notes: false }).execute();
    try {
      const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
      expect(page!.entry.itemNotes).toBe(false);
    } finally {
      await db.deleteFrom("store_settings").where("store_id", "=", storeId).execute();
    }
  });

  it("falls back to the plain menu for a switched-off, unknown or other merchant's table", async () => {
    for (const qrToken of ["table-8-off", "nope", "other-merchant"]) {
      const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken });
      expect(page?.entry).toEqual({ storeId, storeCode: "A1", table: null, canSwitchStore: true, maxQtyPerItem: 20 });
      // The first store needs a table QR for dine in, so the plain link offers takeaway only.
      expect(page?.tenant.serviceModes).toEqual(["TAKEAWAY"]);
    }
  });

  // #139: a store that moved dine in to the counter QR still has table QRs printed on its tables.
  it("opens a table QR at a counter dine-in store as that store's link, without the table", async () => {
    await db.insertInto("dining_tables").values({ store_id: otherStoreId, code: "3", qr_token: "b2-table-3" }).execute();
    try {
      const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "b2-table-3" });
      expect(page?.entry).toEqual({ storeId: otherStoreId, storeCode: "B2", table: null, canSwitchStore: true, maxQtyPerItem: 20 });
      // Counter dine in, as the store link offers it; no open bill or table service without a table.
      expect(page?.tenant.serviceModes).toEqual(["DINE_IN"]);
      expect(page?.entry.tableService).toBeUndefined();
      // Placing from that page orders counter dine in at the same store, not "QR meja ini sudah tidak aktif".
      const entry = await findEntry(db, merchantId, { kind: "table", qrToken: "b2-table-3" });
      expect(entry).toMatchObject({ storeId: otherStoreId, table: null, channels: ["dine_in"], staleChoice: false });

      // Back on table QR, the same QR opens dine in at its table again.
      await db.updateTable("store_channels").set({ dine_in_mode: "table_qr" }).where("store_id", "=", otherStoreId).where("channel", "=", "dine_in").execute();
      const seated = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "b2-table-3" });
      expect(seated?.entry).toMatchObject({ storeId: otherStoreId, table: { code: "3" }, canSwitchStore: false });
    } finally {
      await db.updateTable("store_channels").set({ dine_in_mode: "counter" }).where("store_id", "=", otherStoreId).where("channel", "=", "dine_in").execute();
      await db.deleteFrom("dining_tables").where("qr_token", "=", "b2-table-3").execute();
    }
  });

  it("still refuses an order on a rotated table QR at a table-QR store", async () => {
    await expect(findEntry(db, merchantId, { kind: "table", qrToken: "table-8-off" })).rejects.toMatchObject({ code: "table_unavailable" });
  });

  it("asks the merchant's own link to pick a store when there are several, and opens the picked one", async () => {
    const plain = await loadOrderPage(db, "kopi-senja", { kind: "none" });
    expect(plain?.needsStoreChoice).toBe(true);

    const picked = await loadOrderPage(db, "kopi-senja", { kind: "chosen", storeCode: "B2" });
    expect(picked?.needsStoreChoice).toBe(false);
    expect(picked?.entry).toEqual({ storeId: otherStoreId, storeCode: "B2", table: null, canSwitchStore: true, maxQtyPerItem: 20 });
    expect(picked?.tenant.locationName).toBe("Senja Kemang");
    // Kemang takes dine-in orders at the counter and has takeaway off, as on the plain link.
    expect(picked?.tenant.serviceModes).toEqual(["DINE_IN"]);

    expect(picked?.staleChoice).toBe(false);

    // A code the merchant does not have, or a store that was turned off since, is not swapped for another
    // branch: the page sends the guest back to choose, and an order on that pick is refused.
    const unknown = await loadOrderPage(db, "warung-b", { kind: "chosen", storeCode: "B2" });
    expect(unknown).toMatchObject({ staleChoice: true, staleTable: false });
    await db.updateTable("stores").set({ is_active: false }).where("id", "=", otherStoreId).execute();
    try {
      const closed = await loadOrderPage(db, "kopi-senja", { kind: "chosen", storeCode: "B2" });
      expect(closed?.staleChoice).toBe(true);
      expect(closed?.entry.canSwitchStore).toBe(false);
      await expect(
        quoteGuestOrder(db, "kopi-senja", { kind: "chosen", storeCode: "B2" }, { channel: "dine_in", items: [] }),
      ).rejects.toMatchObject({ code: "store_unavailable" });
    } finally {
      await db.updateTable("stores").set({ is_active: true }).where("id", "=", otherStoreId).execute();
    }
  });

  it("does not ask a merchant with one store to pick", async () => {
    const page = await loadOrderPage(db, "warung-b", { kind: "none" });
    expect(page?.needsStoreChoice).toBe(false);
    expect(page?.entry.canSwitchStore).toBe(false);
  });

  it("lists the merchant's active stores for the picker, with where they are and whether they take orders now", async () => {
    await db.updateTable("stores").set({ address: "Jl. Tebet Raya 1", lat: "-6.226000", lng: "106.853000" }).where("id", "=", storeId).execute();
    await db.insertInto("store_settings").values({ store_id: otherStoreId, web_ordering_mode: "view_only" }).execute();
    try {
      const stores = await listGuestStores(db, merchantId);
      expect(stores).toEqual([
        { code: "B2", name: "Senja Kemang", address: null, lat: null, lng: null, coverUrl: null, brandId: null, state: "menu" },
        { code: "A1", name: "Senja Tebet", address: "Jl. Tebet Raya 1", lat: -6.226, lng: 106.853, coverUrl: null, brandId: null, state: expect.stringMatching(/^(order|closed)$/) },
      ]);
    } finally {
      await db.updateTable("stores").set({ address: null, lat: null, lng: null }).where("id", "=", storeId).execute();
      await db.deleteFrom("store_settings").where("store_id", "=", otherStoreId).execute();
    }
  });

  it("shows a store whose only channel is table QR dine in as a menu, priced for dine in", async () => {
    await db.updateTable("store_channels").set({ is_enabled: false }).where("store_id", "=", storeId).where("channel", "=", "takeaway").execute();
    try {
      const stores = await listGuestStores(db, merchantId);
      expect(stores.find((store) => store.code === "A1")?.state).toBe("menu");
      const page = await loadOrderPage(db, "kopi-senja", { kind: "chosen", storeCode: "A1" });
      expect(page?.tenant.serviceModes).toEqual([]);
      expect(page?.menu.id).toBe(`db:${storeId}:dine_in`);
    } finally {
      await db.updateTable("store_channels").set({ is_enabled: true }).where("store_id", "=", storeId).where("channel", "=", "takeaway").execute();
    }
  });

  it("accepts a takeaway link only where takeaway is on", async () => {
    const page = await loadOrderPage(db, "kopi-senja", { kind: "store", storeCode: "B2", channel: "takeaway" });
    expect(page?.entry.storeCode).toBe("A1");
    // The fallback is not the guest's pick: the page sends them back to choose (#409).
    expect(page).toMatchObject({ staleChoice: true, staleTable: false });
    const renamed = await loadOrderPage(db, "kopi-senja", { kind: "store", storeCode: "GONE", channel: "takeaway" });
    expect(renamed).toMatchObject({ staleChoice: true, staleTable: false });
    const ok = await loadOrderPage(db, "kopi-senja", { kind: "store", storeCode: "A1", channel: "takeaway" });
    expect(ok?.staleChoice).toBe(false);
  });

  it("takes payment methods from the store when it has its own", async () => {
    const qris = await db
      .selectFrom("merchant_payment_methods")
      .select("id")
      .where("merchant_id", "=", merchantId)
      .where("payment_method_code", "=", "qris")
      .executeTakeFirstOrThrow();
    const bni = await db
      .selectFrom("merchant_payment_methods")
      .select("id")
      .where("merchant_id", "=", merchantId)
      .where("payment_method_code", "=", "va_bni")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("store_payment_methods")
      .values([
        { store_id: storeId, merchant_payment_method_id: bni.id, sort_order: 0 },
        { store_id: storeId, merchant_payment_method_id: qris.id, sort_order: 1, channels: ["takeaway"] },
      ])
      .execute();
    try {
      const dineIn = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
      expect(dineIn!.tenant.paymentChannels).toEqual(["VIRTUAL_ACCOUNT"]);
      const takeaway = await loadOrderPage(db, "kopi-senja", { kind: "store", storeCode: "A1", channel: "takeaway" });
      expect(takeaway!.tenant.paymentChannels).toEqual(["VIRTUAL_ACCOUNT", "QRIS"]);
    } finally {
      await db.deleteFrom("store_payment_methods").where("store_id", "=", storeId).execute();
    }
  });

  it("shows payment methods in the order Studio set for the channel (#122)", async () => {
    const page = (channel: "takeaway" | "dine_in") =>
      channel === "takeaway"
        ? loadOrderPage(db, "kopi-senja", { kind: "store", storeCode: "A1", channel: "takeaway" })
        : loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
    const before = { takeaway: (await page("takeaway"))!.tenant.paymentChannels, dineIn: (await page("dine_in"))!.tenant.paymentChannels };
    expect(before.takeaway.indexOf("QRIS")).toBeLessThan(before.takeaway.indexOf("VIRTUAL_ACCOUNT"));
    await db.updateTable("store_channels").set({ payment_method_order: ["va_bni", "qris"] }).where("store_id", "=", storeId).where("channel", "=", "takeaway").execute();
    try {
      const after = (await page("takeaway"))!.tenant.paymentChannels;
      expect(after.slice(0, 2)).toEqual(["VIRTUAL_ACCOUNT", "QRIS"]);
      expect([...after].sort()).toEqual([...before.takeaway].sort());
      // The other channel keeps its own order.
      expect((await page("dine_in"))!.tenant.paymentChannels).toEqual(before.dineIn);
    } finally {
      await db.updateTable("store_channels").set({ payment_method_order: null }).where("store_id", "=", storeId).execute();
    }
  });

  it("keeps each bank's own amount range, so a total between two banks' ranges is not offered", async () => {
    const id = async (code: string) =>
      (await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", merchantId).where("payment_method_code", "=", code).executeTakeFirstOrThrow()).id;
    await db
      .insertInto("store_payment_methods")
      .values([
        { store_id: storeId, merchant_payment_method_id: await id("va_bca"), sort_order: 0, min_amount: 10_000, max_amount: 50_000 },
        { store_id: storeId, merchant_payment_method_id: await id("va_bni"), sort_order: 1, min_amount: 100_000, max_amount: 200_000 },
        { store_id: storeId, merchant_payment_method_id: await id("qris"), sort_order: 2 },
      ])
      .execute();
    try {
      const page = await loadOrderPage(db, "kopi-senja", { kind: "store", storeCode: "A1", channel: "takeaway" });
      expect(page!.tenant.paymentLimits).toEqual({
        VIRTUAL_ACCOUNT: [
          { min: 10_000, max: 50_000 },
          { min: 100_000, max: 200_000 },
        ],
      });
      const accepts = (total: number) => page!.tenant.paymentLimits!.VIRTUAL_ACCOUNT!.some((range) => amountInRange(range, total));
      expect([accepts(30_000), accepts(75_000), accepts(150_000)]).toEqual([true, false, true]);
    } finally {
      await db.deleteFrom("store_payment_methods").where("store_id", "=", storeId).execute();
    }
  });

  it("opens nothing for an unknown or suspended merchant", async () => {
    expect(await loadOrderPage(db, "tidak-ada", { kind: "none" })).toBeNull();
    expect(await loadOrderPage(db, "tutup", { kind: "none" })).toBeNull();
  });

  it("offers dine in on the plain link where the store takes dine-in orders at the counter", async () => {
    await db.updateTable("stores").set({ is_active: false }).where("id", "=", storeId).execute();
    try {
      const page = await loadOrderPage(db, "kopi-senja", { kind: "none" });
      expect(page?.entry.storeCode).toBe("B2");
      expect(page?.tenant.serviceModes).toEqual(["DINE_IN"]);
      // Kemang has no prices or menu of its own, so it sells every active dish at its base price.
      expect(page?.menu.menuItems.find((item) => item.name === "Mie Ayam")).toMatchObject({ available: true, priceRupiah: 28000 });
    } finally {
      await db.updateTable("stores").set({ is_active: true }).where("id", "=", storeId).execute();
    }
  });

  it("carries the merchant's English beside the Indonesian, so EN shows it per field and ID is unchanged", async () => {
    const warung = await db.selectFrom("merchants").select("id").where("slug", "=", "warung-b").executeTakeFirstOrThrow();
    await db.updateTable("dishes").set({ name_en: "Iced Coffee", description_en: "Cold brew." }).where("id", "=", ids["Es Kopi"]).execute();
    await db.updateTable("dishes").set({ name_en: "Oat milk (EN)" }).where("id", "=", ids["Oat Milk"]).execute();
    await db.updateTable("categories").set({ name_en: "Food" }).where("id", "=", ids.food).execute();
    await db.updateTable("customization_groups").set({ name_en: "Milk" }).where("parent_dish_id", "=", ids["Es Kopi"]).execute();
    // Another merchant's dish and category, named exactly like this merchant's, must never reach this menu.
    const theirCategory = await db.insertInto("categories").values({ merchant_id: warung.id, name: "Makanan", name_en: "Food" }).returning("id").executeTakeFirstOrThrow();
    const theirDish = await db.insertInto("dishes").values({ merchant_id: warung.id, name: "Es Kopi", name_en: "Iced Coffee", base_price: 5000 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: theirCategory.id, dish_id: theirDish.id }).execute();
    try {
      const page = await loadOrderPage(db, "kopi-senja", { kind: "table", qrToken: "table-7" });
      const menu = page!.menu;
      const kopi = menu.menuItems.find((item) => item.id === ids["Es Kopi"])!;
      expect(kopi).toMatchObject({ name: "Es Kopi", nameEn: "Iced Coffee", descriptionEn: "Cold brew." });
      expect(kopi.modifierGroups[0]).toMatchObject({ name: "Susu", nameEn: "Milk" });
      expect(menu.menuItems.find((item) => item.name === "Mie Ayam")?.nameEn).toBeUndefined();
      expect(menu.menuItems.map((item) => item.id)).not.toContain(theirDish.id);
      expect(menu.categories.map((category) => category.id)).not.toContain(theirCategory.id);

      const en = localizeMenu(menu, "en");
      expect(en.categories.map((c) => c.name)).toEqual(["All", "Food"]);
      expect(en.menuItems.map((item) => item.name)).toEqual(["Croissant", "Mie Ayam", "Nasi Goreng", "Iced Coffee"]);
      expect(en.menuItems.find((item) => item.id === ids["Es Kopi"])!.modifierGroups[0].modifierOptions.map((o) => [o.name, o.priceDeltaRupiah])).toEqual([
        ["Gula Aren", 0],
        ["Oat milk (EN)", 4000],
      ]);
      expect(localizeMenu(menu, "id").menuItems.map((item) => item.name)).toEqual(["Croissant", "Mie Ayam", "Nasi Goreng", "Es Kopi"]);

      const theirs = await loadOrderPage(db, "warung-b", { kind: "table", qrToken: "other-merchant" });
      expect(localizeMenu(theirs!.menu, "en").menuItems.map((item) => [item.id, item.name])).toEqual([[theirDish.id, "Iced Coffee"]]);
    } finally {
      await db.deleteFrom("category_dishes").where("dish_id", "=", theirDish.id).execute();
      await db.deleteFrom("dishes").where("id", "=", theirDish.id).execute();
      await db.deleteFrom("categories").where("id", "=", theirCategory.id).execute();
      await db.updateTable("dishes").set({ name_en: null, description_en: null }).where("merchant_id", "=", merchantId).execute();
      await db.updateTable("categories").set({ name_en: null }).where("merchant_id", "=", merchantId).execute();
      await db.updateTable("customization_groups").set({ name_en: null }).where("merchant_id", "=", merchantId).execute();
    }
  });

  it("carries customizations below level 1, priced for the store, as deep as the merchant allows (#364)", async () => {
    const paket = await dish("Paket Hemat", 35000);
    const ayam = await dish("Ayam", 0, { kind: "modifier" });
    const tempe = await dish("Tempe", 0, { kind: "modifier" });
    const paha = await dish("Paha", 0, { kind: "modifier" });
    const dada = await dish("Dada", 0, { kind: "modifier" });
    const matah = await dish("Sambal Matah", 0, { kind: "modifier" });
    await db.insertInto("category_dishes").values({ category_id: ids.food, dish_id: paket, sort_order: 50 }).execute();
    const [lauk, potongan, sambal] = await db
      .insertInto("customization_groups")
      .values([
        { merchant_id: merchantId, parent_dish_id: paket, name: "Lauk", min_select: 1, max_select: 1 },
        { merchant_id: merchantId, parent_dish_id: ayam, name: "Potongan", min_select: 1, max_select: 1 },
        { merchant_id: merchantId, parent_dish_id: paha, name: "Sambal", min_select: 1, max_select: 1 },
      ])
      .returning("id")
      .execute();
    const options = await db
      .insertInto("customization_options")
      .values([
        { merchant_id: merchantId, group_id: lauk.id, child_dish_id: ayam, price_delta: 8000, sort_order: 0, is_default: true },
        { merchant_id: merchantId, group_id: lauk.id, child_dish_id: tempe, price_delta: 0, sort_order: 1, max_qty: 3 },
        { merchant_id: merchantId, group_id: potongan.id, child_dish_id: paha, price_delta: 2000, sort_order: 0 },
        { merchant_id: merchantId, group_id: potongan.id, child_dish_id: dada, price_delta: 0, sort_order: 1 },
        { merchant_id: merchantId, group_id: sambal.id, child_dish_id: matah, price_delta: 1000, sort_order: 0 },
      ])
      .returning("id")
      .execute();
    await db.insertInto("option_price_overrides").values({ option_id: options[2].id, store_id: storeId, channel: "dine_in", price_delta: 2500 }).execute();
    await db.insertInto("store_dish_prices").values({ store_id: storeId, dish_id: dada, channel: "dine_in", is_available: false }).execute();
    const depth = await db.selectFrom("merchant_settings").select("max_modifier_depth").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow();
    try {
      const menu = await loadMenuSnapshot(db, merchantId, storeId, "dine_in");
      const item = menu.menuItems.find((i) => i.id === paket)!;
      expect(item.available).toBe(true);
      const [ayamOption, tempeOption] = item.modifierGroups[0].modifierOptions;
      expect(Object.keys(tempeOption)).not.toContain("modifierGroups");
      // Studio's "Langsung terpilih" and "Boleh diambil berapa kali" reach the guest menu (#447); unset, neither key is sent.
      expect([ayamOption.isDefault, ayamOption.maxQty, tempeOption.isDefault, tempeOption.maxQty]).toEqual([true, undefined, undefined, 3]);
      // Paha at this store's dine-in price, Dada switched off here, Sambal Matah one level further down.
      const level2 = ayamOption.modifierGroups!;
      expect(level2.map((g) => [g.name, g.minSelections, g.modifierOptions.map((o) => [o.name, o.priceDeltaRupiah])])).toEqual([["Potongan", 1, [["Paha", 2500]]]]);
      expect(level2[0].modifierOptions[0].modifierGroups![0].modifierOptions.map((o) => [o.name, o.priceDeltaRupiah])).toEqual([["Sambal Matah", 1000]]);

      // Studio's preview reads the same levels at the option's own price, whatever a store switched off (#364 follow-up).
      const base = await loadModifierRows(db, merchantId, [paket], null);
      const below = buildModifierTree(ayam, base, base.maxDepth, 2);
      expect(below.groups[0].modifierOptions.map((o) => [o.name, o.priceDeltaRupiah])).toEqual([["Paha", 2000], ["Dada", 0]]);
      expect(below.complete).toBe(true);

      // A merchant that allows two levels: Paha's required Sambal cannot be sent and Dada is off, so Ayam has nothing left and goes.
      await db.updateTable("merchant_settings").set({ max_modifier_depth: 2 }).where("merchant_id", "=", merchantId).execute();
      const shallow = (await loadMenuSnapshot(db, merchantId, storeId, "dine_in")).menuItems.find((i) => i.id === paket)!;
      expect(shallow.modifierGroups[0].modifierOptions.map((o) => o.name)).toEqual(["Tempe"]);
      expect(shallow.available).toBe(true);
    } finally {
      await db.updateTable("merchant_settings").set({ max_modifier_depth: depth.max_modifier_depth }).where("merchant_id", "=", merchantId).execute();
      await db.deleteFrom("store_dish_prices").where("dish_id", "=", dada).execute();
      await db.deleteFrom("option_price_overrides").where("option_id", "=", options[2].id).execute();
      await db.deleteFrom("customization_options").where("id", "in", options.map((o) => o.id)).execute();
      await db.deleteFrom("customization_groups").where("id", "in", [lauk.id, potongan.id, sambal.id]).execute();
      await db.deleteFrom("category_dishes").where("dish_id", "=", paket).execute();
    }
  });

  it("leaves out an option that is out of stock here, and gives an option its dish's still photo in one query (ORD-13)", async () => {
    const paket = await dish("Paket Stok", 30000);
    const telur = await dish("Telur Stok", 0, { kind: "modifier", track_stock: true });
    const keju = await dish("Keju Stok", 0, { kind: "modifier", track_stock: true });
    const nori = await dish("Nori Stok", 0, { kind: "modifier" });
    // Tracked but never given a stock row: reads as none on hand, as for a dish, so it is not offered anywhere.
    const wijen = await dish("Wijen Stok", 0, { kind: "modifier", track_stock: true });
    await db.insertInto("category_dishes").values({ category_id: ids.food, dish_id: paket, sort_order: 60 }).execute();
    const group = await db
      .insertInto("customization_groups")
      .values({ merchant_id: merchantId, parent_dish_id: paket, name: "Tambahan", min_select: 0, max_select: 3 })
      .returning("id")
      .executeTakeFirstOrThrow();
    const options = await db
      .insertInto("customization_options")
      .values([
        { merchant_id: merchantId, group_id: group.id, child_dish_id: telur, price_delta: 3000, sort_order: 0 },
        { merchant_id: merchantId, group_id: group.id, child_dish_id: keju, price_delta: 4000, sort_order: 1 },
        { merchant_id: merchantId, group_id: group.id, child_dish_id: nori, price_delta: 1000, sort_order: 2 },
        { merchant_id: merchantId, group_id: group.id, child_dish_id: wijen, price_delta: 500, sort_order: 3 },
      ])
      .returning("id")
      .execute();
    // Telur: tracked, none left, sells out by itself. Keju: tracked and in stock here, none at the other store.
    await db
      .insertInto("store_stock")
      .values([
        { store_id: storeId, dish_id: telur, qty_on_hand: 0, auto_sold_out: true },
        { store_id: storeId, dish_id: keju, qty_on_hand: 5, auto_sold_out: true },
        { store_id: otherStoreId, dish_id: keju, qty_on_hand: 0, auto_sold_out: true },
      ])
      .execute();
    await db
      .insertInto("dish_images")
      .values([
        { dish_id: nori, url: "/media/nori.webp", is_primary: true, is_animated: true, still_url: "/media/nori-still.webp" },
        { dish_id: keju, url: "/media/keju.webp", is_primary: true },
        { dish_id: telur, url: "/media/telur-2.webp", is_primary: false },
      ])
      .execute();
    try {
      const names = async (store: string) =>
        (await loadMenuSnapshot(db, merchantId, store, "dine_in")).menuItems.find((i) => i.id === paket)!.modifierGroups[0].modifierOptions;
      const here = await names(storeId);
      expect(here.map((o) => o.name)).toEqual(["Keju Stok", "Nori Stok"]);
      expect(here.map((o) => o.images)).toEqual([["/media/keju.webp"], ["/media/nori-still.webp"]]);
      expect((await names(otherStoreId)).map((o) => o.name)).toEqual(["Nori Stok"]);

      // Studio's preview has no store, so no stock: all four stay.
      const base = await loadModifierRows(db, merchantId, [paket], null);
      expect(base.optionsByGroup.get(group.id)!.map((o) => o.sold_out)).toEqual([false, false, false, false]);
    } finally {
      await db.deleteFrom("dish_images").where("dish_id", "in", [nori, keju, telur]).execute();
      await db.deleteFrom("store_stock").where("dish_id", "in", [telur, keju]).execute();
      await db.deleteFrom("customization_options").where("id", "in", options.map((o) => o.id)).execute();
      await db.deleteFrom("customization_groups").where("id", "=", group.id).execute();
      await db.deleteFrom("category_dishes").where("dish_id", "=", paket).execute();
    }
  });
  it("sends the sample-picture kind of a dish's category, and of an option dish's category, to the guest menu (ORD2-15b)", async () => {
    const paket = await dish("Paket Gambar", 30000);
    const esTeh = await dish("Es Teh Gambar", 0);
    const kerupuk = await dish("Kerupuk Gambar", 0, { kind: "modifier" });
    await db.insertInto("category_dishes").values([{ category_id: ids.food, dish_id: paket, sort_order: 70 }, { category_id: ids.drinks, dish_id: esTeh, sort_order: 70 }]).execute();
    const group = await db
      .insertInto("customization_groups")
      .values({ merchant_id: merchantId, parent_dish_id: paket, name: "Pendamping", min_select: 0, max_select: 2 })
      .returning("id")
      .executeTakeFirstOrThrow();
    const options = await db
      .insertInto("customization_options")
      .values([
        { merchant_id: merchantId, group_id: group.id, child_dish_id: esTeh, price_delta: 5000, sort_order: 0 },
        { merchant_id: merchantId, group_id: group.id, child_dish_id: kerupuk, price_delta: 1000, sort_order: 1 },
      ])
      .returning("id")
      .execute();
    try {
      const item = async () => (await loadMenuSnapshot(db, merchantId, storeId, "dine_in")).menuItems.find((i) => i.id === paket)!;
      // Every category starts on "umum"; nothing is sent.
      let current = await item();
      expect(current.artKind).toBeUndefined();
      expect(current.modifierGroups[0].modifierOptions.map((o) => o.artKind)).toEqual([undefined, undefined]);

      await db.updateTable("categories").set({ art_kind: "makanan" }).where("id", "=", ids.food).execute();
      await db.updateTable("categories").set({ art_kind: "minuman_dingin" }).where("id", "=", ids.drinks).execute();
      current = await item();
      expect(current.artKind).toBe("makanan");
      // Es Teh is in the drinks category; Kerupuk is in none, so it keeps the plain picture.
      expect(current.modifierGroups[0].modifierOptions.map((o) => [o.name, o.artKind])).toEqual([["Es Teh Gambar", "minuman_dingin"], ["Kerupuk Gambar", undefined]]);
      // An option with its own photo keeps its kind too.
      await db.insertInto("dish_images").values({ dish_id: esTeh, url: "/media/es-teh.webp", is_primary: true }).execute();
      expect((await item()).modifierGroups[0].modifierOptions[0]).toMatchObject({ images: ["/media/es-teh.webp"] });
      // The kind still goes with a photo: it is the picture shown if the photo fails to load.
      expect((await item()).modifierGroups[0].modifierOptions[0].artKind).toBe("minuman_dingin");
    } finally {
      await db.updateTable("categories").set({ art_kind: "umum" }).where("merchant_id", "=", merchantId).execute();
      await db.deleteFrom("dish_images").where("dish_id", "=", esTeh).execute();
      await db.deleteFrom("customization_options").where("id", "in", options.map((o) => o.id)).execute();
      await db.deleteFrom("customization_groups").where("id", "=", group.id).execute();
      await db.deleteFrom("category_dishes").where("dish_id", "in", [paket, esTeh]).execute();
    }
  });
});
