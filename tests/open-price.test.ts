import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { buttonColors, formatRatio } from "@/lib/counter/button-color";
import { OpenPriceNote } from "@/components/counter/OrdersScreen";
import { cartTotals, indexMenu, lineTotal, openPriceProblem, orderItems, sameLine, type CartLine } from "@/lib/counter/cart";
import type { OrderItemView, Snapshot, SnapshotDish } from "@/lib/counter/types";
import type { PrintDocument } from "@/lib/printing/documents";
import { layoutDocument, renderText } from "@/lib/printing/layout";
import { registerCounterDevice, type CounterActor } from "@/server/counter/auth";
import type { CounterContext } from "@/server/counter/context";
import { CounterError } from "@/server/counter/errors";
import { createOrder } from "@/server/counter/orders";
import { takePayment } from "@/server/counter/payments";
import { printDocument } from "@/server/counter/printing";
import { buildSnapshot } from "@/server/counter/snapshot";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { MenuError, addOption, createGroup, getDishDetail, getMenuOverview, listOptionCandidates, saveDishCounterSettings, updateDish } from "@/server/menu/service";
import { parseCounterColor, parseOpenPriceRange } from "@/server/menu/validation";
import { loadMenuSnapshot } from "@/server/order/menu";
import { GuestOrderError, parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } from "@/server/order/place";
import { toEsbMenu } from "@/server/pos/esb/adapter";
import { EsbPosAdapter } from "@/server/pos/esb/adapter";
import { FixtureEsbTransport } from "@/server/pos/esb/fixture-transport";
import { flattenMenu } from "@/server/pos/flatten";
import { runOrderPushJob } from "@/server/pos/jobs";
import { loadPosMenu } from "@/server/pos/menu-jobs";
import { emptyMappings } from "@/server/pos/types";

/*
 * Open-price dishes and button colours on Servana Counter (#124): the Studio rules, the cart maths the
 * cashier sees, and against PostgreSQL the whole path of a typed price: Counter's order line, totals,
 * receipt and ESB push, the permission and range checks, a synced offline price outside the range
 * (kept and flagged), and Servana Order leaving the dish out.
 */

describe("open price range in Studio", () => {
  it("reads the lowest and highest price as integer rupiah", () => {
    expect(parseOpenPriceRange("5.000", "Rp 150.000")).toEqual({ ok: true, value: { min: 5000, max: 150000 } });
    expect(parseOpenPriceRange("0", "20000")).toEqual({ ok: true, value: { min: 0, max: 20000 } });
  });

  it("refuses a missing, decimal, reversed or zero range", () => {
    expect(parseOpenPriceRange("", "20000")).toEqual({ ok: false, error: "Isi harga terendah." });
    expect(parseOpenPriceRange("5000", " ")).toEqual({ ok: false, error: "Isi harga tertinggi." });
    expect(parseOpenPriceRange("5,5", "20000")).toMatchObject({ ok: false, error: expect.stringContaining("Harga terendah") });
    expect(parseOpenPriceRange("30000", "20000")).toEqual({ ok: false, error: "Harga terendah tidak boleh lebih besar dari harga tertinggi." });
    expect(parseOpenPriceRange("0", "0")).toEqual({ ok: false, error: "Harga tertinggi harus lebih dari 0." });
    expect(parseOpenPriceRange("0", "200.000.000")).toMatchObject({ ok: false });
  });
});

describe("button colour contrast", () => {
  it("picks white text on a dark colour and dark text on a light one", () => {
    expect(buttonColors("#B44E2B")).toMatchObject({ background: "#b44e2b", ink: "#ffffff", readable: true });
    expect(buttonColors("f5d76e")).toMatchObject({ background: "#f5d76e", ink: "#1b1a18", readable: true });
    expect(buttonColors("teal")).toBeNull();
  });

  it("refuses a mid-tone neither text colour can be read on", () => {
    const grey = buttonColors("#808080")!;
    expect(grey.readable).toBe(false);
    expect(grey.ratio).toBeLessThan(4.5);
    expect(parseCounterColor("#808080")).toEqual({
      ok: false,
      error: `Tulisan di atas warna #808080 sulit dibaca (kontras ${formatRatio(grey.ratio)}, minimal 4,5:1). Pilih warna yang lebih terang atau lebih gelap.`,
    });
    expect(parseCounterColor("#2F5D50")).toEqual({ ok: true, value: "#2f5d50" });
    expect(parseCounterColor("")).toEqual({ ok: true, value: null });
    expect(parseCounterColor("merah")).toMatchObject({ ok: false });
  });

  it("never rounds a ratio up past the bar", () => {
    expect(formatRatio(4.49)).toBe("4,4:1");
    expect(formatRatio(4.5)).toBe("4,5:1");
  });
});

describe("Counter cart with an open-price dish", () => {
  const dish = (id: string, extra: Partial<SnapshotDish>): SnapshotDish => ({
    id,
    name: id,
    kind: "item",
    sku: null,
    taxCategoryId: null,
    imageUrl: null,
    trackStock: false,
    qtyOnHand: null,
    soldOut: false,
    price: { takeaway: 20000 },
    available: { takeaway: true },
    groups: [],
    openPrice: null,
    buttonColor: null,
    ...extra,
  });
  const snapshot = {
    menu: {
      categories: [],
      dishes: [
        dish("kue", { name: "Kue titipan", price: { takeaway: 0 }, openPrice: { min: 5000, max: 50000 } }),
        dish("kopi", { name: "Kopi susu", price: { takeaway: 22000 } }),
      ],
    },
    pricing: {
      takeaway: {
        rules: [
          { ruleId: null, type: "tax", code: "pb1", name: "PB1 10%", sequence: 1, base: "subtotal", rate: "10.000", fixedAmount: null, isInclusive: false, exemptTaxCategoryIds: null, rounding: "round" },
        ],
        rounding: "nearest_100",
      },
    },
  } as unknown as Snapshot;
  const index = indexMenu(snapshot);
  const kue = (price: number, qty = 1): CartLine => ({ key: randomUUID(), dishId: "kue", qty, note: "", picks: [], price });

  it("prices the line at the typed price, never the dish's base price", () => {
    expect(lineTotal(index, kue(12500, 2), "takeaway")).toBe(25000);
    const totals = cartTotals(snapshot, index, [kue(12500, 2), { key: "k", dishId: "kopi", qty: 1, note: "", picks: [] }], "takeaway", null);
    // 25.000 + 22.000 = 47.000, PB1 4.700, total 51.700.
    expect(totals).toMatchObject({ subtotal: 47000, grandTotal: 51700 });
  });

  it("keeps two prices of the same dish as two lines and sends each price to the server", () => {
    expect(sameLine(kue(12500), kue(12500))).toBe(true);
    expect(sameLine(kue(12500), kue(15000))).toBe(false);
    let n = 0;
    const items = orderItems([kue(12500, 2), { key: "k", dishId: "kopi", qty: 1, note: "", picks: [] }], () => `id-${n++}`);
    expect(items).toEqual([
      { id: "id-0", dishId: "kue", qty: 2, unitPrice: 12500 },
      { id: "id-1", dishId: "kopi", qty: 1 },
    ]);
  });

  it("asks for a whole price inside the range", () => {
    const open = index.dishes.get("kue")!;
    expect(openPriceProblem(open, null)).toBe("Isi harga Kue titipan.");
    expect(openPriceProblem(open, 4000)).toBe("Harga Kue titipan antara Rp 5.000 dan Rp 50.000.");
    expect(openPriceProblem(open, 50001)).toBe("Harga Kue titipan antara Rp 5.000 dan Rp 50.000.");
    expect(openPriceProblem(open, 12500)).toBeNull();
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;

describe.skipIf(!testDatabaseUrl)("open-price dishes against PostgreSQL", () => {
  let db: Kysely<DB>;
  let otherMerchant = "";
  let category = "";
  let kue = "";
  let kopi = "";
  let latte = "";
  let deviceId = "";
  let membershipId = "";
  const owner = { merchantId: MERCHANT, membershipId: null };
  const price = { canChangePrice: true };

  const ctx = (trx: Kysely<DB>, permissions: string[]): CounterContext => ({
    db: trx,
    device: { id: deviceId, code: "POS-41", name: "Kasir uji", storeId: STORE, storeCode: "TBT", storeName: "Nostro Cafe Tebet", timezone: "Asia/Jakarta", merchantId: MERCHANT, merchantSlug: "nostro-cafe", merchantName: "Nostro Cafe" },
    actor: { sessionId: null, membershipId, userId: randomUUID(), fullName: "Kasir Uji", email: "kasir@nostro.test", roleName: "Kasir", permissions: new Set(permissions) } as CounterActor,
    now: NOON,
    at: NOON,
    offline: false,
    orderBaseUrl: null,
  });
  const CASHIER = ["order.create", "order.open_price"];
  /** Runs createOrder as a command does, in its own transaction. */
  const sell = (body: Record<string, unknown>, permissions = CASHIER) =>
    db.transaction().execute((trx) => createOrder(ctx(trx, permissions), { id: randomUUID(), channel: "takeaway", items: [], ...body } as Parameters<typeof createOrder>[1]));
  const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error as CounterError);

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    // The till takes cash, so orders paid at the counter can be placed (review 5566249844 of #201).
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    otherMerchant = (await db.insertInto("merchants").values({ name: "Kopi Lain", slug: "kopi-lain" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("merchant_settings").values({ merchant_id: otherMerchant }).execute();

    category = (await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow()).id;
    const dish = async (name: string, basePrice: number, plu: string) => {
      const row = await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, base_price: basePrice, plu }).returning("id").executeTakeFirstOrThrow();
      await db.insertInto("category_dishes").values({ category_id: category, dish_id: row.id, sort_order: 0 }).execute();
      return row.id;
    };
    kue = await dish("Kue titipan", 0, "KUE-01");
    kopi = await dish("Kopi Susu Gula Aren", 22_000, "KSU-01");
    latte = await dish("Caffe Latte", 28_000, "LAT-01");

    // Guests pay at the counter here, so Servana Order places orders without a payment gateway.
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter" }).where("store_id", "=", STORE).execute();
    await db.insertInto("charge_rules").values({ merchant_id: MERCHANT, type: "tax", code: "pb1", name: "PB1 10%", sequence: 1, base: "subtotal", rate: "10.000" }).execute();
    await db.insertInto("merchant_rounding").values({ merchant_id: MERCHANT, mode: "nearest_100" }).execute();

    const user = await db.insertInto("users").values({ email: "kasir-p41@nostro.test", full_name: "Kasir Uji" }).returning("id").executeTakeFirstOrThrow();
    membershipId = (
      await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).returning("id").executeTakeFirstOrThrow()
    ).id;
    deviceId = (await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-41", name: "Kasir uji" }, NOON)).deviceId;
    await db.insertInto("cashier_shifts").values({ store_id: STORE, device_id: deviceId, opened_by: membershipId, opened_at: NOON }).execute();
    await db.insertInto("printers").values({ store_id: STORE, name: "Struk", role: "receipt", driver: "sunmi", connection: "sunmi_builtin" }).execute();

    const integration = await db.insertInto("integrations").values({ merchant_id: MERCHANT, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: integration.id, entity_type: "store", entity_id: STORE, external_code: "NOSTRO-TEBET" },
        { integration_id: integration.id, entity_type: "dish", entity_id: kue, external_code: "KUE-01" },
        { integration_id: integration.id, entity_type: "dish", entity_id: kopi, external_code: "KSU-01" },
      ])
      .execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("gives the new permission to every role that can already give a discount", async () => {
    const granted = await db.selectFrom("role_permissions").select("role_id").where("permission_code", "=", "order.open_price").execute();
    expect(granted.map((r) => r.role_id)).toContain(OWNER_ROLE);
    const permission = await db.selectFrom("permissions").selectAll().where("code", "=", "order.open_price").executeTakeFirstOrThrow();
    expect(permission).toEqual({ code: "order.open_price", module: "order", description: "Isi harga menu berharga terbuka di kasir" });
  });

  it("saves the open price and the button colour in Studio, for this merchant only, with an audit row", async () => {
    await expect(
      saveDishCounterSettings(db, { merchantId: otherMerchant, membershipId: null }, kue, { openPrice: { min: 5000, max: 50000 }, counterColor: null }, price),
    ).rejects.toThrow("Item menu tidak ditemukan.");

    await saveDishCounterSettings(db, owner, kue, { openPrice: { min: 5000, max: 50000 }, counterColor: "#2f5d50" }, price);
    expect(await getDishDetail(db, MERCHANT, kue)).toMatchObject({ openPrice: { min: 5000, max: 50000 }, counterColor: "#2f5d50" });
    expect(await getDishDetail(db, otherMerchant, kue)).toBeNull();
    const listed = (await getMenuOverview(db, MERCHANT)).categories[0].dishes.find((d) => d.id === kue);
    expect(listed?.openPrice).toEqual({ min: 5000, max: 50000 });

    const audit = await db.selectFrom("settings_audit_log").select(["old_value", "new_value"]).where("record_id", "=", kue).orderBy("id", "desc").executeTakeFirstOrThrow();
    expect(audit.old_value).toEqual({ openPrice: null, counterColor: null });
    expect(audit.new_value).toEqual({ openPrice: { min: 5000, max: 50000 }, counterColor: "#2f5d50" });
  });

  it("needs the price permission to change the range, but not to change the colour", async () => {
    const noPrice = { canChangePrice: false };
    await expect(saveDishCounterSettings(db, owner, kue, { openPrice: { min: 1000, max: 50000 }, counterColor: "#2f5d50" }, noPrice)).rejects.toThrow(
      "Akun Anda tidak punya izin mengubah harga.",
    );
    await expect(saveDishCounterSettings(db, owner, kue, { openPrice: null, counterColor: "#2f5d50" }, noPrice)).rejects.toThrow(MenuError);
    await saveDishCounterSettings(db, owner, kue, { openPrice: { min: 5000, max: 50000 }, counterColor: "#b44e2b" }, noPrice);
    expect(await getDishDetail(db, MERCHANT, kue)).toMatchObject({ openPrice: { min: 5000, max: 50000 }, counterColor: "#b44e2b" });
  });

  it("keeps an open price off customization choices", async () => {
    const group = await createGroup(db, owner, latte, { name: "Teman kopi", minSelect: 0, maxSelect: 1 });
    // "Pakai menu yang sudah ada" does not offer it in the first place (#449).
    const offered = (await listOptionCandidates(db, MERCHANT, latte)).map((d) => d.id);
    expect(offered).toContain(kopi);
    expect(offered).not.toContain(kue);
    await expect(addOption(db, owner, group, { existingDishId: kue }, { priceDelta: 0, isDefault: false, maxQty: 1 })).rejects.toThrow(
      "Kue titipan berharga terbuka dan hanya dijual di kasir, jadi tidak bisa jadi pilihan di menu lain.",
    );
    await addOption(db, owner, group, { existingDishId: kopi }, { priceDelta: 15000, isDefault: false, maxQty: 1 });
    await expect(saveDishCounterSettings(db, owner, kopi, { openPrice: { min: 1, max: 2 }, counterColor: null }, price)).rejects.toThrow(
      "Kopi Susu Gula Aren masih jadi pilihan di: Caffe Latte. Keluarkan dari grup itu dulu sebelum memakai harga terbuka.",
    );
    await expect(
      updateDish(db, owner, kue, { name: "Kue titipan", description: null, kind: "modifier", basePrice: 0, sku: null, plu: "KUE-01", isActive: true }, [], price),
    ).rejects.toThrow("Matikan harga terbuka dulu");
    // The database refuses a broken range even from a path that skips the service.
    await expect(db.updateTable("dishes").set({ open_price_min: 60000 }).where("id", "=", kue).execute()).rejects.toThrow(/dishes_open_price_ck/);
    await expect(db.updateTable("dishes").set({ counter_color: "#ABCDEF" }).where("id", "=", kue).execute()).rejects.toThrow(/dishes_counter_color_ck/);
  });

  it("hands Counter the range and the colour in the snapshot", async () => {
    const actor = ctx(db, CASHIER).actor;
    const snapshot = await buildSnapshot(db, ctx(db, CASHIER).device, actor, null);
    if (snapshot.unchanged) throw new Error("expected a full snapshot");
    const sent = snapshot.menu.dishes.find((d) => d.id === kue);
    expect(sent).toMatchObject({ openPrice: { min: 5000, max: 50000 }, buttonColor: "#b44e2b" });
    expect(snapshot.menu.dishes.find((d) => d.id === kopi)).toMatchObject({ openPrice: null, buttonColor: null });
  });

  it("sells an open-price dish at the typed price: order line, totals, receipt and ESB push", async () => {
    // 2 × 12.500 + 22.000 = 47.000; PB1 10% 4.700; total 51.700.
    const order = await sell({
      items: [
        { id: randomUUID(), dishId: kue, qty: 2, unitPrice: 12_500 },
        { id: randomUUID(), dishId: kopi, qty: 1 },
      ],
      expectedGrandTotal: 51_700,
    });
    expect(order).toMatchObject({ subtotal: 47_000, chargeTotal: 4_700, grandTotal: 51_700 });
    const line = order.items.find((i: { name: string }) => i.name === "Kue titipan");
    expect(line).toMatchObject({ qty: 2, unitPrice: 12_500, lineTotal: 25_000 });
    const stored = await db.selectFrom("order_items").select(["unit_price", "line_total"]).where("order_id", "=", order.id).where("dish_id", "=", kue).executeTakeFirstOrThrow();
    expect(stored).toEqual({ unit_price: "12500", line_total: "25000" });

    const job = await db.transaction().execute((trx) => printDocument(ctx(trx, CASHIER), { kind: "receipt", orderId: order.id }));
    const row = await db.selectFrom("print_jobs").select("document").where("id", "=", job.id).executeTakeFirstOrThrow();
    const text = renderText(layoutDocument(row.document as unknown as PrintDocument, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(text).toMatch(/2 x Kue titipan\s+25\.000/);
    expect(text).toMatch(/TOTAL\s+51\.700/);

    // It goes to ESB once paid in full (owner, 20 Okt): nothing is queued before.
    expect(await db.selectFrom("integration_jobs").select("id").where("entity_id", "=", order.id).execute()).toEqual([]);
    await db.transaction().execute((trx) =>
      takePayment(ctx(trx, [...CASHIER, "payment.take"]), { id: randomUUID(), orderId: order.id, method: "cash_at_counter", amount: 51_700, tendered: 51_700 }),
    );
    const push = await db.selectFrom("integration_jobs").select("id").where("entity_id", "=", order.id).executeTakeFirstOrThrow();
    const transport = new FixtureEsbTransport();
    expect(await runOrderPushJob(db, push.id, new EsbPosAdapter(transport))).toBe("succeeded");
    const body = transport.requests[0].body as { items: unknown[]; subtotal: number; grandTotal: number };
    expect(body.items).toEqual([
      { menuCode: "KUE-01", qty: 2, price: 12_500, notes: null, extras: [] },
      { menuCode: "KSU-01", qty: 1, price: 22_000, notes: null, extras: [] },
    ]);
    expect(body).toMatchObject({ subtotal: 47_000, grandTotal: 51_700 });
  });

  it("refuses a missing, out-of-range or fractional price, and a cashier without the permission", async () => {
    const item = (unitPrice?: number) => ({ items: [{ id: randomUUID(), dishId: kue, qty: 1, ...(unitPrice === undefined ? {} : { unitPrice }) }] });

    const missing = await failure(sell(item()));
    expect(missing).toMatchObject({ code: "unprocessable", message: "Isi harga Kue titipan.", details: { dishId: kue } });
    const low = await failure(sell(item(4_999)));
    expect(low).toMatchObject({ code: "unprocessable", message: "Harga Kue titipan antara Rp5.000 dan Rp50.000.", details: { min: 5000, max: 50000, unitPrice: 4999 } });
    expect(await failure(sell(item(50_001)))).toMatchObject({ code: "unprocessable" });
    expect(await failure(sell(item(12_500.5)))).toBeInstanceOf(Error);

    const denied = await failure(sell(item(12_500), ["order.create", "order.discount"]));
    expect(denied).toMatchObject({ code: "forbidden", details: { permission: "order.open_price" } });
    // A fixed-price dish never takes a price from the till.
    const fixed = await sell({ items: [{ id: randomUUID(), dishId: kopi, qty: 1, unitPrice: 1 }] }, ["order.create"]);
    expect(fixed).toMatchObject({ subtotal: 22_000 });
  });

  it("checks the range at placement, so a range changed after the cart was built wins", async () => {
    await saveDishCounterSettings(db, owner, kue, { openPrice: { min: 15000, max: 50000 }, counterColor: "#b44e2b" }, price);
    try {
      expect(await failure(sell({ items: [{ id: randomUUID(), dishId: kue, qty: 1, unitPrice: 12_500 }] }))).toMatchObject({
        message: "Harga Kue titipan antara Rp15.000 dan Rp50.000.",
      });
    } finally {
      await saveDishCounterSettings(db, owner, kue, { openPrice: { min: 5000, max: 50000 }, counterColor: "#b44e2b" }, price);
    }
  });

  it("keeps a synced offline price outside the range as charged, and flags it for the manager", async () => {
    const at = new Date(NOON.getTime() - 60 * 60_000);
    const outside = randomUUID();
    const inside = randomUUID();
    // 60.000 + 12.000 = 72.000; PB1 10% 7.200; total 79.200, as the device charged it.
    const order = await db.transaction().execute((trx) =>
      createOrder(
        { ...ctx(trx, CASHIER), offline: true, at },
        {
          id: randomUUID(),
          channel: "takeaway",
          items: [
            { id: outside, dishId: kue, qty: 1, unitPrice: 60_000 },
            { id: inside, dishId: kue, qty: 1, unitPrice: 12_000 },
          ],
          offline: { orderSeq: 41, charges: [], roundingAmount: 0, grandTotal: 79_200 },
        },
      ),
    );
    expect(order).toMatchObject({ orderNo: "POS-41-0041", subtotal: 72_000, chargeTotal: 7_200, grandTotal: 79_200, offline: true });
    const flagged = order.items.find((i) => i.id === outside);
    const kept = order.items.find((i) => i.id === inside);
    expect(flagged).toMatchObject({ unitPrice: 60_000, lineTotal: 60_000, openPrice: { min: 5000, max: 50000 }, outsideOpenPrice: true });
    expect(kept).toMatchObject({ unitPrice: 12_000, openPrice: { min: 5000, max: 50000 }, outsideOpenPrice: false });
    const stored = await db.selectFrom("order_items").select(["unit_price", "open_price_min", "open_price_max"]).where("id", "=", outside).executeTakeFirstOrThrow();
    expect(stored).toEqual({ unit_price: "60000", open_price_min: "5000", open_price_max: "50000" });

    const audits = await db.selectFrom("settings_audit_log").selectAll().where("table_name", "=", "orders").execute();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ merchant_id: MERCHANT, store_id: STORE, device_id: deviceId, record_id: order.id, changed_via: "system", changed_by: membershipId, old_value: null });
    expect(audits[0].new_value).toEqual({
      reason: "open_price_out_of_range",
      orderNo: "POS-41-0041",
      lines: [{ itemId: outside, dishId: kue, name: "Kue titipan", unitPrice: 60_000, min: 5000, max: 50000 }],
    });

    // The order screen on Counter marks the line, with the price and the range.
    const note = (item: typeof flagged) => renderToStaticMarkup(createElement(OpenPriceNote, { item: item as OrderItemView, range: item!.openPrice! }));
    expect(note(flagged)).toBe('<span class="c-price-flag">Harga Rp 60.000 di luar batas Rp 5.000–Rp 50.000 (pesanan offline). Cek dengan manajer.</span>');
    expect(note(kept)).toBe("<span>Harga terbuka Rp 12.000, batas Rp 5.000–Rp 50.000</span>");
    const css = await readFile(path.join(process.cwd(), "src/app/counter/counter.css"), "utf8");
    expect(css).toMatch(/\.c-row-main \.c-price-flag \{[^}]*background: var\(--c-warn-bg\);[^}]*color: var\(--c-warn\);/);
  });

  it("leaves the dish off Servana Order's menu and refuses it from the guest API", async () => {
    const menu = await loadMenuSnapshot(db, MERCHANT, STORE, "takeaway", NOON);
    expect(menu.menuItems.map((m) => m.name)).toEqual(expect.arrayContaining(["Kopi Susu Gula Aren", "Caffe Latte"]));
    expect(menu.menuItems.map((m) => m.id)).not.toContain(kue);

    const cart = { channel: "takeaway" as const, items: [{ dishId: kue, qty: 1, note: null, options: [] }] };
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart, NOON).catch((e: unknown) => e);
    expect(quote).toBeInstanceOf(GuestOrderError);
    expect(quote).toMatchObject({ code: "unavailable", message: "Kue titipan hanya dijual di kasir.", details: { dishId: kue } });

    const placed = await placeGuestOrder(
      db,
      "nostro-cafe",
      TAKEAWAY,
      parseGuestOrderInput({ idempotencyKey: randomUUID(), ...cart, expectedGrandTotal: 0, unitPrice: 1 }),
      NOON,
    ).catch((e: unknown) => e);
    expect(placed).toMatchObject({ code: "unavailable" });
    expect(await db.selectFrom("orders").select("id").where("source", "!=", "console").execute()).toEqual([]);
  });

  it("pushes the open-price dish to ESB like any other, with no invented fields", async () => {
    const mappings = emptyMappings();
    mappings.dishes.set(kue, { code: "KUE-01", sendAs: "item" });
    mappings.dishes.set(kopi, { code: "KSU-01", sendAs: "item" });
    const menu = (await loadPosMenu(db, MERCHANT, STORE)).filter((d) => d.id === kue || d.id === kopi);
    const payload = toEsbMenu({ storeId: STORE, storeCode: "NOSTRO-TEBET", items: flattenMenu(menu, mappings).items });
    expect(payload).toEqual({
      branchCode: "NOSTRO-TEBET",
      menus: [
        { menuCode: "KSU-01", name: "Kopi Susu Gula Aren", price: 22_000, extraGroups: [] },
        { menuCode: "KUE-01", name: "Kue titipan", price: 0, extraGroups: [] },
      ],
    });
  });
});
