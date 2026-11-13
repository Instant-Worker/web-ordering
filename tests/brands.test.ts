import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { brandCssVars, brandPalette } from "@/lib/brand/palette";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import type { Brand } from "@/server/brand/read";
import type { GuestStore } from "@/server/order/stores";

vi.mock("server-only", () => ({}));

const brandModule = await import("@/server/brand/brand");
const { getStoreBrand, brandForDevice } = await import("@/server/brand/read");
const { loadOrderPage, readTheme } = await import("@/server/order/menu");
const { buildSnapshot } = await import("@/server/counter/snapshot");
const { printDocument } = await import("@/server/counter/printing");
const { registerCounterDevice } = await import("./counter-device");
const { handleCounterRequest } = await import("@/server/counter/http");
const { hashPassword } = await import("@/server/auth/password");
const { saveStoreColors } = await import("@/server/stores/colors");
const { listGuestStores } = await import("@/server/order/stores");
const { guestBrandChoice, loadGuestBrands } = await import("@/server/order/brand-choice");
const { receiptPreviewTarget, receiptSample } = await import("@/server/receipts/sample");

describe("the Studio store-to-brand form", () => {
  const store = "4e0d0000-0000-4000-8000-000000000101";
  const brandId = "8613d073-bb2d-45ca-8bad-1b53fbc97405";

  it("reads each store's brand, main or an id", () => {
    expect(brandModule.parseStoreBrands({ [`store:${store}`]: brandId, version: "3" })).toEqual([{ storeId: store, brandId }]);
    expect(brandModule.parseStoreBrands({ [`store:${store}`]: "main" })).toEqual([{ storeId: store, brandId: null }]);
  });

  it("refuses anything else", () => {
    expect(() => brandModule.parseStoreBrands({ "store:TBT": "main" })).toThrow(/Toko tidak ditemukan/);
    expect(() => brandModule.parseStoreBrands({ [`store:${store}`]: "" })).toThrow(/Brand tidak ditemukan/);
    expect(() => brandModule.parseStoreBrands({ [`store:${store}`]: "'; drop table brands" })).toThrow(/Brand tidak ditemukan/);
    expect(() => brandModule.parseStoreBrands({})).toThrow(/Tidak ada toko/);
  });
});

describe("the brand choice on the merchant's link", () => {
  const theme = readTheme(undefined);
  const brand = (brandId: string | null, name: string, primary: string): Brand => {
    const colors = { primary, secondary: "#211c18", accent: "#d89245" };
    return {
      merchantId: NOSTRO,
      brandId,
      name,
      customName: name,
      tagline: null,
      colors,
      palette: brandPalette(colors),
      displayFont: "warm",
      logoUrl: null,
      markUrl: null,
      receiptLogoUrl: null,
      guestSalutation: null,
      receiptHeader: null,
      instagram: null,
      tiktok: null,
      whatsapp: null,
      websiteUrl: null,
      mapsUrl: null,
      version: 1,
      stored: true,
      storeColors: null,
    };
  };
  const store = (code: string, brandId: string | null, state: GuestStore["state"]): GuestStore => ({
    code,
    name: code,
    address: null,
    lat: null,
    lng: null,
    coverUrl: null,
    brandId,
    state,
  });
  const cafe = brand(null, "Nostro Cafe", "#b44e2b");
  const bakery = brand("b-1", "Nostro Bakery", "#1f5c4b");
  const juice = brand("b-2", "Nostro Juice", "#f5c400");

  it("is not offered with one brand, as before brands existed", () => {
    expect(guestBrandChoice([cafe], [store("TBT", null, "order"), store("BTR", null, "closed")], theme)).toEqual([]);
  });

  it("is not offered when only one brand has a store with ordering on", () => {
    expect(guestBrandChoice([cafe, bakery], [store("TBT", null, "order"), store("BTR", "b-1", "menu")], theme)).toEqual([]);
    expect(guestBrandChoice([cafe, bakery, juice], [store("TBT", "b-1", "order")], theme)).toEqual([]);
  });

  it("lists every brand with a store taking orders, closed for now or not, with all its stores counted", () => {
    const choice = guestBrandChoice(
      [cafe, bakery, juice],
      [store("TBT", null, "closed"), store("BTR", "b-1", "order"), store("PIK", "b-1", "menu"), store("RSP", "b-2", "menu")],
      theme,
    );
    expect(choice.map((option) => [option.key, option.name, option.storeCount])).toEqual([
      ["main", "Nostro Cafe", 1],
      ["b-1", "Nostro Bakery", 2],
    ]);
    expect(choice[1].style).toMatchObject({
      "--brand-primary": "#1f5c4b",
      "--tenant-primary": bakery.palette.primaryText,
      "--font-display": "var(--font-brand-warm)",
    });
  });
});

/*
 * More than one brand in a merchant (ADR-049), against PostgreSQL. Nostro comes from the dev seed: one
 * store, the guest colours it set before brands existed, and no brand row, which is the oldest shape a
 * merchant can have. Every surface that reads a look must give it exactly what it gave before brands.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const NOSTRO = "4e0d0000-0000-4000-8000-000000000001";
const TEBET = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const PASSWORD = "kasir-nostro-2026";
const NOON = new Date("2026-09-26T12:00:00+07:00");

type Actor = { merchantId: string; membershipId: string | null };

describe.skipIf(!testDatabaseUrl)("brands against PostgreSQL", () => {
  let db: Kysely<DB>;
  let bintaro = "";
  let other = "";
  let otherStore = "";
  let otherBrand = "";
  let bakery = "";
  let limited: Actor;
  const owner: Actor = { merchantId: NOSTRO, membershipId: null };
  const files = new Map<string, Uint8Array>();
  const deleted: string[] = [];
  const storage = {
    async put(key: string, body: Uint8Array) {
      files.set(key, body);
    },
    async delete(key: string) {
      deleted.push(key);
      files.delete(key);
    },
    read: async () => null,
    publicUrl: (key: string) => `https://files.test/${key}`,
    keyFromUrl: (url: string) => (url.startsWith("https://files.test/") ? url.slice(19) : null),
  };
  const input = (overrides: Record<string, string> = {}) =>
    brandModule.parseBrandInput({ primaryColor: "#1f5c4b", secondaryColor: "#211c18", accentColor: "#d89245", displayFont: "classic", ...overrides });

  let deviceToken = "";
  let session = "";
  let deviceId = "";
  const cashier = { membershipId: "", userId: "" };

  /** Every look a Servana service reads for one store: Order (each kind of link), Counter (me, snapshot, a printed header). */
  async function looks(storeId: string, storeCode: string) {
    const order = await Promise.all([
      loadOrderPage(db, "nostro-cafe", { kind: "chosen", storeCode }),
      loadOrderPage(db, "nostro-cafe", { kind: "store", storeCode, channel: "takeaway" }),
    ]);
    const device = {
      id: deviceId,
      code: "POS-01",
      name: "Kasir depan",
      storeId,
      storeCode,
      storeName: storeCode,
      timezone: "Asia/Jakarta",
      merchantId: NOSTRO,
      merchantSlug: "nostro-cafe",
      merchantName: "Nostro Cafe",
    };
    const actor = { sessionId: null, membershipId: cashier.membershipId, userId: cashier.userId, fullName: "Budi", email: "budi@nostro.test", roleName: "Owner", permissions: new Set(["table.manage"]) };
    const snapshot = await buildSnapshot(db, device, actor, null);
    // A waiting job for the same table would be handed back instead of a new one.
    await db.deleteFrom("print_jobs").execute();
    const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", storeId).executeTakeFirstOrThrow();
    const job = await printDocument({ db, device, actor, now: NOON, at: NOON, offline: false, orderBaseUrl: "https://order.servana.test" }, { kind: "table_qr", tableId: table.id });
    return {
      order: order.map((page) => ({ name: page!.tenant.name, theme: page!.tenant.theme, brand: { ...page!.tenant.brand, coverUrl: undefined } })),
      counter: "brand" in snapshot ? snapshot.brand : undefined,
      printed: job.document as Record<string, unknown>,
    };
  }

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    bintaro = (
      await db.insertInto("stores").values({ merchant_id: NOSTRO, code: "BTR", name: "Nostro Cafe Bintaro" }).returning("id").executeTakeFirstOrThrow()
    ).id;
    await db.insertInto("store_channels").values({ store_id: bintaro, channel: "takeaway", payment_timing: "pay_per_order" }).execute();
    await db.insertInto("dining_tables").values({ store_id: bintaro, code: "1", area: "Teras", qr_token: "btr-table-1" }).execute();

    other = (await db.insertInto("merchants").values({ name: "Kopi Lain", slug: "kopi-lain", status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("merchant_settings").values({ merchant_id: other }).execute();
    otherStore = (await db.insertInto("stores").values({ merchant_id: other, code: "KL1", name: "Kopi Lain Satu" }).returning("id").executeTakeFirstOrThrow()).id;
    otherBrand = await brandModule.createBrand(db, { merchantId: other, membershipId: null }, "Teh Lain");

    // A cashier on Tebet's till, for Counter's `GET me`.
    const user = await db
      .insertInto("users")
      .values({ email: "budi@nostro.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) })
      .returning("id")
      .executeTakeFirstOrThrow();
    cashier.userId = user.id;
    cashier.membershipId = (
      await db.insertInto("memberships").values({ user_id: user.id, merchant_id: NOSTRO, role_id: OWNER_ROLE, status: "active" }).returning("id").executeTakeFirstOrThrow()
    ).id;
    const registered = await registerCounterDevice(db, { merchantId: NOSTRO, storeId: TEBET, code: "POS-01", name: "Kasir depan" }, NOON);
    deviceId = registered.deviceId;
    deviceToken = registered.deviceToken;
    session = (await counter("auth/login", { email: "budi@nostro.test", password: PASSWORD })).sessionToken;

    // A manager limited to Bintaro.
    const managerUser = await db.insertInto("users").values({ email: "manajer@nostro.test", full_name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: NOSTRO, name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: managerUser.id, merchant_id: NOSTRO, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: NOSTRO, membership_id: membership.id, store_id: bintaro }).execute();
    limited = { merchantId: NOSTRO, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are checked by the assertions.
  async function counter(route: string, body?: unknown): Promise<any> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (deviceToken) headers["x-device-token"] = deviceToken;
    if (session) headers.authorization = `Bearer ${session}`;
    if (body !== undefined) headers["idempotency-key"] = randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await handleCounterRequest(db, request, route.split("/"), { now: NOON });
    const json = await response.json();
    if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${JSON.stringify(json.error)}`);
    return json.data;
  }

  it("leaves every existing store on the main brand", async () => {
    const stores = await db.selectFrom("stores").select("brand_id").where("merchant_id", "=", NOSTRO).execute();
    expect(stores.map((store) => store.brand_id)).toEqual([null, null]);
    expect(await db.selectFrom("brands").select("id").where("merchant_id", "=", NOSTRO).execute()).toEqual([]);
  });

  it("gives a single-brand merchant exactly the look it had before, on every surface", async () => {
    const main = await brandModule.getBrand(db, NOSTRO);
    // The dev seed's guest colours from before brands (ADR-023): no brand row, the theme in settings.
    expect(main).toMatchObject({ brandId: null, name: "Nostro Cafe", stored: false, version: 0 });
    const settings = await db.selectFrom("merchant_settings").select("extra").where("merchant_id", "=", NOSTRO).executeTakeFirstOrThrow();
    const legacy = readTheme(settings.extra);
    const expectedVars = {
      ...brandCssVars(brandPalette({ primary: "#b44e2b", secondary: "#211c18", accent: "#d89245" })),
      "--font-display": "var(--font-brand-classic)",
    };

    for (const [id, code] of [[TEBET, "TBT"], [bintaro, "BTR"]] as const) {
      expect(await getStoreBrand(db, NOSTRO, id)).toEqual(main);
      const look = await looks(id, code);
      for (const page of look.order) {
        expect(page.name).toBe("Nostro Cafe");
        expect(page.theme).toEqual(legacy);
        expect(page.brand.cssVars).toEqual(expectedVars);
        expect(page.brand).toMatchObject({ logoUrl: null, markUrl: null, tagline: null, salutation: null, instagram: null });
      }
      expect(look.counter).toEqual(brandForDevice(main!));
      expect(look.printed).toMatchObject({ merchantName: "Nostro Cafe", logoUrl: null, headerText: null, instagram: null, tagline: null });
    }
    // The merchant's own link, before a store is picked, and a table QR.
    const link = await loadOrderPage(db, "nostro-cafe", { kind: "none" });
    expect(link!.needsStoreChoice).toBe(true);
    expect(link!.tenant.brand?.cssVars).toEqual(expectedVars);
    const table = await loadOrderPage(db, "nostro-cafe", { kind: "table", qrToken: "dev-table-1" });
    expect(table!.tenant.brand?.cssVars).toEqual(expectedVars);
    expect((await counter("me")).brand).toEqual(brandForDevice(main!));
  });

  it("adds a brand with a unique name, and keeps staff limited to some stores out", async () => {
    await expect(brandModule.createBrand(db, owner, "  ")).rejects.toThrow(/wajib diisi/);
    // The main brand shows the merchant name, so a second brand cannot take it.
    await expect(brandModule.createBrand(db, owner, "nostro cafe")).rejects.toThrow(/sudah dipakai/);
    await expect(brandModule.createBrand(db, limited, "Nostro Bakery")).rejects.toThrow(/toko tertentu/);
    bakery = await brandModule.createBrand(db, owner, "Nostro Bakery");
    await expect(brandModule.createBrand(db, owner, "NOSTRO BAKERY")).rejects.toThrow(/sudah dipakai/);
    // Another merchant may use the same name.
    const sameName = await brandModule.createBrand(db, { merchantId: other, membershipId: null }, "Nostro Bakery");
    expect(sameName).not.toBe(bakery);

    expect((await brandModule.listBrands(db, NOSTRO)).map((brand) => [brand.brandId, brand.name])).toEqual([
      [null, "Nostro Cafe"],
      [bakery, "Nostro Bakery"],
    ]);
    expect((await brandModule.listBrands(db, other)).map((brand) => brand.name)).toEqual(["Kopi Lain", "Nostro Bakery", "Teh Lain"]);
    const audit = await db.selectFrom("settings_audit_log").select(["merchant_id", "new_value"]).where("table_name", "=", "brands").where("record_id", "=", bakery).execute();
    expect(audit).toEqual([{ merchant_id: NOSTRO, new_value: { brand_name: "Nostro Bakery" } }]);
  });

  it("saves a second brand with its own version, and never another merchant's", async () => {
    await expect(brandModule.saveBrand(db, owner, input({ brandName: "" }), 1, bakery)).rejects.toThrow(/wajib diisi/);
    const v2 = await brandModule.saveBrand(db, owner, input({ brandName: "Nostro Bakery", primaryColor: "#f5c400", tagline: "Roti pagi", instagram: "@nostrobakery" }), 1, bakery);
    expect(v2).toBe(2);
    await expect(brandModule.saveBrand(db, owner, input({ brandName: "Nostro Bakery" }), 1, bakery)).rejects.toThrow(/diubah orang lain/);
    await expect(brandModule.saveBrand(db, owner, input({ brandName: "Nostro Cafe" }), 2, bakery)).rejects.toThrow(/sudah dipakai/);
    await expect(brandModule.saveBrand(db, limited, input({ brandName: "Nostro Bakery" }), 2, bakery)).rejects.toThrow(/toko tertentu/);
    await expect(brandModule.saveBrand(db, owner, input({ brandName: "Teh Lain" }), 1, otherBrand)).rejects.toThrow(/Brand tidak ditemukan/);
    await expect(brandModule.saveBrand(db, owner, input({ brandName: "X" }), 1, "not-a-uuid")).rejects.toThrow(/Brand tidak ditemukan/);
    // Renaming the main brand to a second brand's name is refused too.
    await expect(brandModule.saveBrand(db, owner, input({ brandName: "Nostro Bakery" }), 0)).rejects.toThrow(/sudah dipakai/);

    expect(await brandModule.getBrand(db, NOSTRO, otherBrand)).toBeNull();
    expect(await brandModule.getBrand(db, other, bakery)).toBeNull();
    const saved = await brandModule.getBrand(db, NOSTRO, bakery);
    expect(saved).toMatchObject({ brandId: bakery, name: "Nostro Bakery", tagline: "Roti pagi", instagram: "nostrobakery", version: 2, stored: true });
    expect(saved?.palette.primaryAdjusted).toBe(true);
    // The main brand is untouched.
    expect(await brandModule.getBrand(db, NOSTRO)).toMatchObject({ name: "Nostro Cafe", version: 0, stored: false });
  });

  it("pairs stores only with the merchant's own brands, in the service and in the database", async () => {
    await expect(brandModule.setStoreBrands(db, owner, [{ storeId: TEBET, brandId: otherBrand }])).rejects.toThrow(/Brand tidak ditemukan/);
    await expect(brandModule.setStoreBrands(db, owner, [{ storeId: otherStore, brandId: bakery }])).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(brandModule.setStoreBrands(db, { merchantId: other, membershipId: null }, [{ storeId: TEBET, brandId: otherBrand }])).rejects.toThrow(
      /Toko tidak ditemukan/,
    );
    await expect(brandModule.setStoreBrands(db, limited, [{ storeId: bintaro, brandId: bakery }])).rejects.toThrow(/toko tertentu/);
    // The composite foreign key refuses it even outside the app.
    await expect(db.updateTable("stores").set({ brand_id: otherBrand }).where("id", "=", TEBET).execute()).rejects.toThrow(/stores_brand_fk/);
    // A refused pair leaves the whole form unsaved.
    await expect(
      brandModule.setStoreBrands(db, owner, [
        { storeId: TEBET, brandId: bakery },
        { storeId: otherStore, brandId: null },
      ]),
    ).rejects.toThrow(/Toko tidak ditemukan/);
    expect((await db.selectFrom("stores").select("brand_id").where("id", "=", TEBET).executeTakeFirstOrThrow()).brand_id).toBeNull();

    expect(await brandModule.setStoreBrands(db, owner, [{ storeId: TEBET, brandId: bakery }, { storeId: bintaro, brandId: null }])).toBe(1);
    const audit = await db.selectFrom("settings_audit_log").select(["old_value", "new_value"]).where("table_name", "=", "stores").where("record_id", "=", TEBET).execute();
    expect(audit).toEqual([{ old_value: { brand_id: null }, new_value: { brand_id: bakery } }]);
  });

  it("dresses each surface of a paired store in its brand, and the rest in the main brand", async () => {
    const bakeryBrand = (await brandModule.getBrand(db, NOSTRO, bakery))!;
    const tebet = await looks(TEBET, "TBT");
    for (const page of tebet.order) {
      expect(page.name).toBe("Nostro Bakery");
      expect(page.brand.cssVars).toEqual({ ...brandCssVars(bakeryBrand.palette), "--font-display": "var(--font-brand-classic)" });
      expect(page.theme.primary).toBe(bakeryBrand.palette.primaryText);
      expect(page.brand.tagline).toBe("Roti pagi");
    }
    expect(tebet.counter).toEqual(brandForDevice(bakeryBrand));
    expect(tebet.printed).toMatchObject({ merchantName: "Nostro Bakery", instagram: "nostrobakery", tagline: "Roti pagi" });
    expect((await counter("me")).brand).toEqual(brandForDevice(bakeryBrand));

    // Studio's receipt editor previews a store in the brand it wears.
    const [nostroBrands, pairing] = await Promise.all([brandModule.listBrands(db, NOSTRO), brandModule.storeBrandIds(db, NOSTRO)]);
    const storeRows = [
      { id: bintaro, name: "Nostro Cafe Bintaro" },
      { id: TEBET, name: "Nostro Cafe Tebet" },
    ];
    const target = receiptPreviewTarget(storeRows, nostroBrands, pairing, TEBET)!;
    expect([target.store?.name, target.brand?.name]).toEqual(["Nostro Cafe Tebet", "Nostro Bakery"]);
    const sample = await receiptSample(db, NOSTRO, target.brand, { name: "Nostro Cafe Tebet", address: null, phone: null, footer: null }, "Budi");
    expect(sample).toMatchObject({ merchantName: "Nostro Bakery", instagram: "nostrobakery", tagline: "Roti pagi", storeName: "Nostro Cafe Tebet" });
    expect(receiptPreviewTarget(storeRows, nostroBrands, pairing, undefined)?.brand?.name).toBe("Nostro Cafe");
    // A store outside the list (another merchant's, or one a limited login does not manage) is refused.
    expect(receiptPreviewTarget(storeRows, nostroBrands, pairing, otherStore)).toBeNull();
    // Without a store the preview shows the main brand.
    expect(receiptPreviewTarget([], nostroBrands, pairing, undefined)).toMatchObject({ store: null, brand: { brandId: null, name: "Nostro Cafe" } });

    const btr = await looks(bintaro, "BTR");
    expect(btr.order.map((page) => page.name)).toEqual(["Nostro Cafe", "Nostro Cafe"]);
    expect(btr.printed).toMatchObject({ merchantName: "Nostro Cafe" });
    // The merchant's link waits for a store choice in the main brand, and offers both brands.
    const link = await loadOrderPage(db, "nostro-cafe", { kind: "none" });
    expect(link!.tenant.name).toBe("Nostro Cafe");
    const stores = await listGuestStores(db, NOSTRO, NOON);
    expect(stores.map((store) => [store.code, store.brandId])).toEqual([
      ["BTR", null],
      ["TBT", bakery],
    ]);
    // The store picker reuses what the layout read: only the other brands are queried, once.
    const queries: string[] = [];
    const counted = new Kysely<DB>({
      dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }),
      log: (event) => {
        if (event.level === "query") queries.push(event.query.sql);
      },
    });
    const { brands, baseTheme } = await loadGuestBrands(counted, NOSTRO, link!.look);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/from "brands"/);
    expect(queries.join()).not.toMatch(/merchant_brand|merchant_settings/);
    expect(baseTheme).toBe(link!.look.baseTheme);
    // A look of another merchant is never taken for this one's main brand.
    queries.length = 0;
    const otherMain = (await brandModule.getBrand(db, other))!;
    expect((await loadGuestBrands(counted, NOSTRO, { brand: otherMain, baseTheme })).brands[0].name).toBe("Nostro Cafe");
    expect(queries.some((q) => /merchant_brand/.test(q))).toBe(true);
    // A page that wears another brand still lists the main brand, read once.
    queries.length = 0;
    const tebetPage = await loadOrderPage(db, "nostro-cafe", { kind: "chosen", storeCode: "TBT" });
    expect((await loadGuestBrands(counted, NOSTRO, tebetPage!.look)).brands.map((b) => b.name)).toEqual(["Nostro Cafe", "Nostro Bakery"]);
    expect(queries.filter((q) => /merchant_brand/.test(q))).toHaveLength(1);
    await counted.destroy();
    const choice = guestBrandChoice(brands, stores, baseTheme);
    expect(choice.map((option) => [option.key, option.name, option.storeCount])).toEqual([
      ["main", "Nostro Cafe", 1],
      [bakery, "Nostro Bakery", 1],
    ]);
    // Each card wears the look that brand's own stores get.
    expect(choice[0].style["--brand-primary"]).toBe(link!.tenant.brand?.cssVars["--brand-primary"]);
    expect(choice[0].style["--tenant-primary"]).toBe(link!.tenant.theme.primary);
    expect(choice[1].style["--brand-primary"]).toBe(tebet.order[0].brand.cssVars?.["--brand-primary"]);
    expect(choice[1].style["--tenant-primary"]).toBe(tebet.order[0].theme.primary);
    // Another merchant's brands never appear.
    expect(guestBrandChoice((await loadGuestBrands(db, other, { brand: null, baseTheme })).brands, await listGuestStores(db, other, NOON), baseTheme)).toEqual([]);
  });

  it("keeps every brand's receipt logo raster", async () => {
    const logo = async (width: number) =>
      new Uint8Array(await sharp({ create: { width, height: 200, channels: 3, background: "#000000" } }).png().toBuffer());
    await brandModule.setBrandImage(db, storage, owner, "receipt", await logo(600));
    await brandModule.setBrandImage(db, storage, owner, "receipt", await logo(700), bakery);
    await brandModule.setBrandImage(db, storage, owner, "logo", await logo(800), bakery);
    const urls = [(await brandModule.getBrand(db, NOSTRO))!.receiptLogoUrl, (await brandModule.getBrand(db, NOSTRO, bakery))!.receiptLogoUrl];
    expect(urls[1]).toMatch(new RegExp(`/merchants/${NOSTRO}/brands/${bakery}/`));
    const kept = await db.selectFrom("receipt_images").select("source_url").where("merchant_id", "=", NOSTRO).where("source", "=", "brand").execute();
    expect(kept.map((row) => row.source_url).sort()).toEqual([...urls].sort());
    await expect(brandModule.setBrandImage(db, storage, owner, "logo", await logo(800), otherBrand)).rejects.toThrow(/Brand tidak ditemukan/);
  });

  it("deletes a brand only once no store wears it", async () => {
    await expect(brandModule.deleteBrand(db, storage, owner, bakery)).rejects.toThrow(/masih dipakai Nostro Cafe Tebet/);
    await expect(brandModule.deleteBrand(db, storage, limited, bakery)).rejects.toThrow(/toko tertentu/);
    await expect(brandModule.deleteBrand(db, storage, owner, otherBrand)).rejects.toThrow(/Brand tidak ditemukan/);
    const row = await db.selectFrom("brands").select(["logo_key", "receipt_logo_key", "receipt_logo_url"]).where("id", "=", bakery).executeTakeFirstOrThrow();

    await brandModule.setStoreBrands(db, owner, [{ storeId: TEBET, brandId: null }]);
    await brandModule.deleteBrand(db, storage, owner, bakery);
    expect(await brandModule.getBrand(db, NOSTRO, bakery)).toBeNull();
    expect(deleted).toEqual(expect.arrayContaining([row.logo_key, row.receipt_logo_key]));
    expect(await db.selectFrom("receipt_images").select("id").where("source_url", "=", row.receipt_logo_url).execute()).toEqual([]);
    // The other merchant's brands are untouched.
    expect(await brandModule.getBrand(db, other, otherBrand)).not.toBeNull();
  });

  describe("one name per brand across the main brand and the others (#146)", () => {
    let racer = "";
    let seq = 0;
    const racerActor = () => ({ merchantId: racer, membershipId: null });
    const shownNames = async () => (await brandModule.listBrands(db, racer)).map((brand) => brand.name.trim().toLowerCase());

    beforeAll(async () => {
      racer = (await db.insertInto("merchants").values({ name: "Kopi Balap", slug: "kopi-balap", status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
      await db.insertInto("merchant_settings").values({ merchant_id: racer }).execute();
    });

    it("lets only one of a main-brand rename and a new brand take a name when both save at once", async () => {
      for (const name of ["RaceName", "kopi Racing", "Grup Uji", "Satu Lagi", "Terakhir"]) {
        const version = (await brandModule.getBrand(db, racer))!.version;
        const results = await Promise.allSettled([
          brandModule.saveBrand(db, racerActor(), input({ brandName: name }), version),
          brandModule.createBrand(db, racerActor(), `  ${name.toUpperCase()} `),
        ]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
        expect(refused.reason).toBeInstanceOf(brandModule.BrandError);
        expect(refused.reason.message).toMatch(/sudah dipakai/);
        const names = await shownNames();
        expect(names.filter((n) => n === name.toLowerCase())).toHaveLength(1);
        expect(new Set(names).size).toBe(names.length);
      }
    });

    it("refuses a duplicate in the database too, whichever table is written", async () => {
      // The race test above leaves a merchant_brand row only when a main-brand rename won one of its five
      // rounds; when the new brand won every one (about 1 run in 32), an UPDATE below would touch no row and
      // prove nothing. Make sure the row is there, so the trigger on merchant_brand is what refuses.
      await db.insertInto("merchant_brand").values({ merchant_id: racer }).onConflict((oc) => oc.column("merchant_id").doNothing()).execute();
      await db.selectFrom("merchant_brand").select("merchant_id").where("merchant_id", "=", racer).executeTakeFirstOrThrow();
      const main = (await brandModule.getBrand(db, racer))!.name;
      // Straight inserts and updates, past the service's own check.
      await expect(db.insertInto("brands").values({ merchant_id: racer, brand_name: ` ${main.toLowerCase()}` }).execute()).rejects.toMatchObject({
        code: "23505",
        constraint: "brand_name_taken",
      });
      const extra = await brandModule.createBrand(db, racerActor(), `Ekstra ${++seq}`);
      await expect(db.updateTable("merchant_brand").set({ brand_name: `EKSTRA ${seq}` }).where("merchant_id", "=", racer).execute()).rejects.toMatchObject({
        code: "23505",
        constraint: "brand_name_taken",
      });
      // An empty main brand name shows the merchant name, which the check uses too.
      await db.updateTable("brands").set({ brand_name: "Kopi Balap Dua" }).where("id", "=", extra).execute();
      await expect(db.updateTable("merchant_brand").set({ brand_name: null }).where("merchant_id", "=", racer).execute()).resolves.toBeDefined();
      await expect(db.updateTable("brands").set({ brand_name: "kopi balap" }).where("id", "=", extra).execute()).rejects.toMatchObject({
        constraint: "brand_name_taken",
      });
      // The service turns the database's refusal into the field message, not a 500.
      await expect(brandModule.createBrand(db, racerActor(), "Kopi Balap")).rejects.toThrow(/sudah dipakai/);
    });

    /** A duplicate as it could exist from before migration 0061: written with the trigger off. */
    async function preexistingDuplicate(name: string): Promise<string> {
      await sql`ALTER TABLE brands DISABLE TRIGGER brands_name_taken`.execute(db);
      try {
        return (await db.insertInto("brands").values({ merchant_id: racer, brand_name: name }).returning("id").executeTakeFirstOrThrow()).id;
      } finally {
        // Always back on, or every later test would run without the database check it is meant to prove.
        await sql`ALTER TABLE brands ENABLE TRIGGER brands_name_taken`.execute(db);
      }
    }

    it("does not block other saves of a duplicate made before migration 0061, or rename anything", async () => {
      const main = (await brandModule.getBrand(db, racer))!;
      const old = await preexistingDuplicate(main.name);

      // Changing only its colours, or saving the main brand, still works and keeps both names.
      const v2 = await brandModule.saveBrand(db, racerActor(), input({ brandName: main.name, primaryColor: "#123456" }), 1, old);
      expect(v2).toBe(2);
      expect(await brandModule.saveBrand(db, racerActor(), input({ primaryColor: "#654321" }), main.version)).toBe(main.version + 1);
      expect((await brandModule.getBrand(db, racer, old))!.name).toBe(main.name);
      // Renaming it away is checked and clears the duplicate.
      await brandModule.saveBrand(db, racerActor(), input({ brandName: "Kopi Balap Lama" }), 2, old);
      const names = await shownNames();
      expect(new Set(names).size).toBe(names.length);
    });

    it("lets the main brand drop a custom name equal to the merchant name while an old duplicate exists (review of #287)", async () => {
      const merchantName = (await db.selectFrom("merchants").select("name").where("id", "=", racer).executeTakeFirstOrThrow()).name;
      let version = (await brandModule.getBrand(db, racer))!.version;
      // The main brand's own name is the merchant name, as the ESB seed writes it; the shown name is the same either way.
      version = await brandModule.saveBrand(db, racerActor(), input({ brandName: merchantName }), version);
      const old = await preexistingDuplicate(merchantName);
      try {
        // Clearing the field changes nothing a guest sees, so neither the service nor the database refuses it.
        version = await brandModule.saveBrand(db, racerActor(), input({ brandName: "" }), version);
        expect(await db.selectFrom("merchant_brand").select("brand_name").where("merchant_id", "=", racer).executeTakeFirstOrThrow()).toEqual({ brand_name: null });
        // A real change of the shown name is still checked.
        await expect(db.updateTable("merchant_brand").set({ brand_name: "Ekstra Baru" }).where("merchant_id", "=", racer).execute()).resolves.toBeDefined();
        await brandModule.createBrand(db, racerActor(), "Nama Bentrok");
        await expect(db.updateTable("merchant_brand").set({ brand_name: "nama bentrok" }).where("merchant_id", "=", racer).execute()).rejects.toMatchObject({
          constraint: "brand_name_taken",
        });
      } finally {
        await db.deleteFrom("brands").where("id", "=", old).execute();
      }
    });

    it("refuses to rename the merchant onto another brand's name while the main brand shows the merchant name (review of #287)", async () => {
      const merchants = await import("@/server/platform/merchants");
      await db.updateTable("merchant_brand").set({ brand_name: null }).where("merchant_id", "=", racer).execute();
      await brandModule.createBrand(db, racerActor(), "Kopi Tikungan");
      await expect(merchants.renameMerchant(db, cashier.userId, racer, " kopi TIKUNGAN ")).rejects.toThrow(/sudah dipakai brand lain/);
      expect((await db.selectFrom("merchants").select("name").where("id", "=", racer).executeTakeFirstOrThrow()).name).toBe("Kopi Balap");
      // With a name of its own the main brand does not show the merchant name, so the rename is fine.
      await db.updateTable("merchant_brand").set({ brand_name: "Kopi Balap Utama" }).where("merchant_id", "=", racer).execute();
      await merchants.renameMerchant(db, cashier.userId, racer, "Kopi Tikungan");
      expect((await db.selectFrom("merchants").select("name").where("id", "=", racer).executeTakeFirstOrThrow()).name).toBe("Kopi Tikungan");
    });
  });

  describe("a store's own colours (ADR-119)", () => {
    it("win over the brand colour by colour, and clearing them gives the brand back", async () => {
      const brand = await getStoreBrand(db, NOSTRO, bintaro);
      expect(brand?.storeColors).toBeNull();
      await saveStoreColors(db, owner, bintaro, { primary: "#123456", secondary: null, accent: null });
      const own = await getStoreBrand(db, NOSTRO, bintaro);
      expect(own?.colors).toEqual({ primary: "#123456", secondary: brand!.colors.secondary, accent: brand!.colors.accent });
      expect(own?.palette.primary).toBe("#123456");
      expect(own?.storeColors).toEqual({ primary: "#123456" });
      // Another store of the same brand keeps the brand's colours.
      expect((await getStoreBrand(db, NOSTRO, TEBET))?.colors).toEqual(brand!.colors);
      const page = await loadOrderPage(db, "nostro-cafe", { kind: "chosen", storeCode: "BTR" });
      expect(page!.tenant?.brand?.cssVars?.["--brand-primary"]).toBe("#123456");
      await saveStoreColors(db, owner, bintaro, { primary: null, secondary: null, accent: null });
      expect((await getStoreBrand(db, NOSTRO, bintaro))?.colors).toEqual(brand!.colors);
    });

    it("cannot be saved for another merchant's store", async () => {
      await expect(saveStoreColors(db, owner, otherStore, { primary: "#123456", secondary: null, accent: null })).rejects.toThrow(/Toko tidak ditemukan/);
    });

    it("refuses a value that is not a hex colour", async () => {
      await expect(db.updateTable("stores").set({ brand_primary_color: "teal" }).where("id", "=", bintaro).execute()).rejects.toThrow();
    });
  });
});
