import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { brandCssVars, brandPalette, contrast, normalizeHex, readableOn, textOn } from "@/lib/brand/palette";
import type { ReceiptDocument } from "@/lib/printing/documents";
import { layoutDocument, renderText } from "@/lib/printing/layout";
import { isMediaKey } from "@/server/storage/media";

vi.mock("server-only", () => ({}));

const brandModule = await import("@/server/brand/brand");
const { processBrandImage, RECEIPT_LOGO_WIDTH } = await import("@/server/brand/images");
const config = await import("@/server/stores/config");
const { loadOrderPage } = await import("@/server/order/menu");

describe("brand palette", () => {
  it("normalises hex colours", () => {
    expect(normalizeHex("#1F5C4B")).toBe("#1f5c4b");
    expect(normalizeHex("abc")).toBe("#aabbcc");
    expect(normalizeHex(" #fff ")).toBe("#ffffff");
    expect(normalizeHex("red")).toBeNull();
    expect(normalizeHex("#12345")).toBeNull();
  });

  it("measures contrast the WCAG way", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(textOn("#1f5c4b")).toBe("#ffffff");
    expect(textOn("#f5c400")).toBe("#1b1a18");
  });

  it("keeps a dark brand colour and darkens a light one only as far as AA needs", () => {
    const green = brandPalette({ primary: "#1f5c4b", secondary: "#211c18", accent: "#d89245" });
    expect(green.primaryText).toBe("#1f5c4b");
    expect(green.primaryAdjusted).toBe(false);

    const yellow = brandPalette({ primary: "#F5C400", secondary: "#211c18", accent: "#d89245" });
    expect(yellow.primary).toBe("#f5c400");
    expect(yellow.primaryAdjusted).toBe(true);
    expect(contrast(yellow.primaryText, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    // One step lighter would fail, so the brand colour is kept as close as possible.
    const lighter = readableOn("#f5c400", "#ffffff");
    expect(lighter).toBe(yellow.primaryText);
    expect(yellow.onPrimary).toBe("#1b1a18");
    expect(contrast(yellow.primaryStrong, "#ffffff")).toBeGreaterThan(contrast(yellow.primaryText, "#ffffff"));
  });

  it("falls back to the default for unreadable input and exposes one variable contract", () => {
    const palette = brandPalette({ primary: "nope", secondary: "#fff", accent: "#000" });
    expect(palette.primary).toBe("#0b6477");
    expect(palette.onSecondary).toBe("#1b1a18");
    expect(palette.onAccent).toBe("#ffffff");
    expect(Object.keys(brandCssVars(palette)).sort()).toEqual([
      "--brand-accent",
      "--brand-dark-bg",
      "--brand-dark-card",
      "--brand-dark-line",
      "--brand-muted-on-dark",
      "--brand-on-accent",
      "--brand-on-dark",
      "--brand-on-primary",
      "--brand-on-secondary",
      "--brand-primary",
      "--brand-primary-on-dark",
      "--brand-primary-soft",
      "--brand-primary-strong",
      "--brand-primary-text",
      "--brand-secondary",
    ]);
  });
});

describe("brand input", () => {
  const base = { primaryColor: "#1f5c4b", secondaryColor: "#211c18", accentColor: "#d89245", displayFont: "warm" };

  it("cleans handles, numbers and links", () => {
    const input = brandModule.parseBrandInput({
      ...base,
      brandName: "  Nostro   Cafe ",
      instagram: "https://www.instagram.com/nostrocafe/?hl=id",
      tiktok: "@nostro.cafe",
      whatsapp: "0812-3456-7890",
      websiteUrl: "nostrocafe.id",
      mapsUrl: "https://maps.app.goo.gl/abc123",
      receiptHeader: "NPWP 01.234\r\n\r\n\r\n\r\nJakarta",
    });
    expect(input.brandName).toBe("Nostro Cafe");
    expect(input.instagram).toBe("nostrocafe");
    expect(input.tiktok).toBe("nostro.cafe");
    expect(input.whatsapp).toBe("6281234567890");
    expect(input.websiteUrl).toBe("https://nostrocafe.id");
    expect(input.receiptHeader).toBe("NPWP 01.234\n\nJakarta");
    expect(input.displayFont).toBe("warm");
    expect(brandModule.parseWhatsapp("+62 812 3456 7890")).toBe("6281234567890");
  });

  it("refuses what the database would refuse, with a message staff can act on", () => {
    expect(() => brandModule.parseBrandInput({ ...base, primaryColor: "hijau" })).toThrow(/Warna utama/);
    expect(() => brandModule.parseBrandInput({ ...base, displayFont: "comic" })).toThrow(/font/);
    expect(() => brandModule.parseBrandInput({ ...base, instagram: "nostro cafe" })).toThrow(/Instagram/);
    expect(() => brandModule.parseBrandInput({ ...base, whatsapp: "12345" })).toThrow(/WhatsApp/);
    expect(() => brandModule.parseBrandInput({ ...base, websiteUrl: "http://nostro.id" })).toThrow(/https/);
    expect(() => brandModule.parseBrandInput({ ...base, mapsUrl: "https://localhost" })).toThrow(/Google Maps/);
    expect(() => brandModule.parseBrandInput({ ...base, brandName: "x".repeat(61) })).toThrow(/60/);
  });
});

describe("brand images", () => {
  const png = (width: number, height: number, alpha = true) =>
    sharp({ create: { width, height, channels: 4, background: { r: 200, g: 60, b: 40, alpha: alpha ? 0 : 1 } } })
      .composite([{ input: { create: { width: Math.round(width / 2), height: Math.round(height / 2), channels: 4, background: "#b44e2b" } }, gravity: "centre" }])
      .png()
      .toBuffer();

  it("trims a logo's transparent margin and keeps a mark's transparency", async () => {
    const logo = await processBrandImage(new Uint8Array(await png(1200, 600)), "logo");
    expect(logo.contentType).toBe("image/webp");
    expect([logo.width, logo.height]).toEqual([600, 300]);

    // The wide logo fits a square mark with transparent bars, never cropped.
    const mark = await processBrandImage(new Uint8Array(await png(1200, 600)), "mark");
    expect([mark.width, mark.height]).toEqual([512, 512]);
    const { data } = await sharp(mark.body).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(data[3]).toBe(0);
    expect(data[(256 * 512 + 256) * 4 + 3]).toBe(255);
  });

  it("turns the receipt logo into a two-colour bitmap for 58 mm paper", async () => {
    const out = await processBrandImage(new Uint8Array(await png(900, 300, false)), "receipt");
    expect(out.contentType).toBe("image/png");
    expect(out.width).toBeLessThanOrEqual(RECEIPT_LOGO_WIDTH);
    const { data, info } = await sharp(out.body).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect(new Set(data).size).toBeLessThanOrEqual(2);
    expect(info.height).toBeLessThanOrEqual(160);
  });

  it("refuses SVG, oversize and unreadable files", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
    await expect(processBrandImage(svg, "logo")).rejects.toThrow(/SVG/);
    await expect(processBrandImage(new Uint8Array(6 * 1024 * 1024), "logo")).rejects.toThrow(/5 MB/);
    await expect(processBrandImage(new Uint8Array([1, 2, 3]), "mark")).rejects.toThrow(/bukan gambar/);
  });
});

describe("receipt layout", () => {
  it("prints the brand's header lines and Instagram", () => {
    const receipt = {
      kind: "receipt",
      merchantName: "Nostro Cafe",
      storeName: "Nostro Cafe Tebet",
      address: "Jl. Tebet Raya 1",
      phone: null,
      footer: "Terima kasih",
      headerText: "NPWP 01.234\n\nHalal",
      instagram: "nostrocafe",
      reprint: false,
      orderNo: "A001",
      queueNumber: null,
      channel: "takeaway",
      tableCode: null,
      customerName: null,
      cashier: "Rina",
      placedAt: "2026-09-26T06:05:00.000Z",
      items: [{ qty: 1, name: "Kopi Susu", unitPrice: 25_000, lineTotal: 25_000, note: null, options: [] }],
      subtotal: 25_000,
      discounts: [],
      charges: [],
      roundingAmount: 0,
      grandTotal: 25_000,
      payments: [],
      paidTotal: 0,
      outstanding: 25_000,
    } satisfies ReceiptDocument;
    const text = renderText(layoutDocument(receipt, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(text).toContain("NPWP 01.234");
    expect(text).toContain("Halal");
    expect(text.indexOf("NPWP")).toBeLessThan(text.indexOf("Jl. Tebet Raya 1"));
    expect(text).toContain("IG @nostrocafe");
    expect(text.indexOf("IG @nostrocafe")).toBeLessThan(text.indexOf("Terima kasih"));
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("brand against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: string | null };
  let limited: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let tebet: string;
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
    brandModule.parseBrandInput({ primaryColor: "#b44e2b", secondaryColor: "#211c18", accentColor: "#d89245", displayFont: "classic", ...overrides });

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
        { name: "Nostro Cafe", slug: "nostro-cafe", status: "active" },
        { name: "Kopi Lain", slug: "kopi-lain", status: "active" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    tebet = await config.createStore(db, owner, config.parseStoreInput({ code: "TBT", name: "Tebet", address: "", phone: "", timezone: "", isActive: true }));
    await db.insertInto("store_channels").values({ store_id: tebet, channel: "takeaway", is_enabled: true }).onConflict((oc) => oc.doNothing()).execute();

    const user = await db.insertInto("users").values({ email: "kasir@nostro.test", full_name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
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

  it("uses the merchant name and neutral colours before a brand is saved", async () => {
    const brand = await brandModule.getBrand(db, owner.merchantId);
    expect(brand).toMatchObject({ name: "Nostro Cafe", customName: null, version: 0, displayFont: "classic", logoUrl: null });
    expect(brand?.colors).toEqual({ primary: "#0b6477", secondary: "#213a57", accent: "#45dfb1" });
    expect(await brandModule.getBrand(db, "00000000-0000-0000-0000-000000000000")).toBeNull();
  });

  it("saves with a version, refuses a stale form, and audits the change", async () => {
    const v1 = await brandModule.saveBrand(db, owner, input({ brandName: "Nostro", tagline: "Kopi dan pasta", instagram: "@nostrocafe" }), 0);
    expect(v1).toBe(1);
    await expect(brandModule.saveBrand(db, owner, input({ brandName: "Lama" }), 0)).rejects.toThrow(/diubah orang lain/);
    const v2 = await brandModule.saveBrand(db, owner, input({ brandName: "Nostro", primaryColor: "#f5c400" }), 1);
    expect(v2).toBe(2);

    const brand = await brandModule.getBrand(db, owner.merchantId);
    expect(brand).toMatchObject({ name: "Nostro", tagline: null, instagram: null, version: 2 });
    expect(brand?.palette.primaryAdjusted).toBe(true);

    const log = await db
      .selectFrom("settings_audit_log")
      .select(["old_value", "new_value"])
      .where("table_name", "=", "merchant_brand")
      .where("record_id", "=", owner.merchantId)
      .orderBy("id")
      .execute();
    expect(log).toHaveLength(2);
    expect(log[0].old_value).toBeNull();
    expect(log[1].old_value).toMatchObject({ primary_color: "#b44e2b", instagram: "nostrocafe" });
    expect(log[1].new_value).toMatchObject({ primary_color: "#f5c400", instagram: null });

    // Another merchant's brand is untouched.
    expect((await brandModule.getBrand(db, other.merchantId))?.version).toBe(0);
  });

  it("keeps staff limited to some stores away from the brand but lets them change their store's cover", async () => {
    await expect(brandModule.saveBrand(db, limited, input(), 2)).rejects.toThrow(/toko tertentu/);
    const logo = await sharp({ create: { width: 400, height: 200, channels: 4, background: "#b44e2b" } }).png().toBuffer();
    await expect(brandModule.setBrandImage(db, storage, limited, "logo", new Uint8Array(logo))).rejects.toThrow(/toko tertentu/);
    // The refused upload's file is removed again.
    expect(files.size).toBe(0);

    const cover = await sharp({ create: { width: 2000, height: 1500, channels: 3, background: "#c99b6d" } }).jpeg().toBuffer();
    await brandModule.setStoreCover(db, storage, limited, tebet, new Uint8Array(cover));
    const store = await db.selectFrom("stores").select(["cover_url", "cover_key"]).where("id", "=", tebet).executeTakeFirstOrThrow();
    expect(store.cover_url).toBe(`https://files.test/${store.cover_key}`);
    expect(files.has(store.cover_key!)).toBe(true);
    expect(isMediaKey(store.cover_key!)).toBe(true);
    const meta = await sharp(files.get(store.cover_key!)!).metadata();
    expect([meta.width, meta.height]).toEqual([1600, 900]);

    await expect(brandModule.setStoreCover(db, storage, other, tebet, null)).rejects.toThrow(/Toko tidak ditemukan/);
  });

  it("replaces a logo and deletes the old file only after the change is saved", async () => {
    const logo = async (color: string) =>
      new Uint8Array(await sharp({ create: { width: 800, height: 300, channels: 4, background: color } }).png().toBuffer());
    await brandModule.setBrandImage(db, storage, owner, "logo", await logo("#b44e2b"));
    const first = await db.selectFrom("merchant_brand").select(["logo_key", "version"]).where("merchant_id", "=", owner.merchantId).executeTakeFirstOrThrow();
    // An image change does not invalidate an open brand form.
    expect(first.version).toBe(2);

    await brandModule.setBrandImage(db, storage, owner, "logo", await logo("#1f5c4b"));
    const second = await db.selectFrom("merchant_brand").select("logo_key").where("merchant_id", "=", owner.merchantId).executeTakeFirstOrThrow();
    expect(second.logo_key).not.toBe(first.logo_key);
    expect(deleted).toContain(first.logo_key);
    expect(files.has(second.logo_key!)).toBe(true);
    expect(isMediaKey(second.logo_key!)).toBe(true);

    await brandModule.setBrandImage(db, storage, owner, "logo", null);
    expect((await brandModule.getBrand(db, owner.merchantId))?.logoUrl).toBeNull();
    expect(deleted).toContain(second.logo_key);
  });

  it("refuses rows that break the brand's checks even outside the app", async () => {
    await expect(
      db.updateTable("merchant_brand").set({ primary_color: "#GGGGGG" }).where("merchant_id", "=", owner.merchantId).execute(),
    ).rejects.toThrow(/check/i);
    await expect(
      db.updateTable("merchant_brand").set({ logo_url: "https://files.test/x.webp", logo_key: null }).where("merchant_id", "=", owner.merchantId).execute(),
    ).rejects.toThrow(/check/i);
    await expect(
      db.updateTable("merchant_brand").set({ website_url: "javascript:alert(1)" }).where("merchant_id", "=", owner.merchantId).execute(),
    ).rejects.toThrow(/check/i);
  });

  it("gives Servana Order the brand name, readable colours, cover and variables", async () => {
    const page = await loadOrderPage(db, "nostro-cafe", { kind: "store", storeCode: "TBT", channel: "takeaway" });
    expect(page).not.toBeNull();
    const brand = await brandModule.getBrand(db, owner.merchantId);
    expect(page!.tenant.name).toBe("Nostro");
    // Yellow brand: white-text buttons get the AA shade, the raw colour stays available.
    expect(page!.tenant.theme.primary).toBe(brand!.palette.primaryText);
    expect(page!.tenant.brand?.cssVars["--brand-primary"]).toBe("#f5c400");
    expect(page!.tenant.brand?.cssVars["--font-display"]).toBe("var(--font-brand-classic)");
    expect(page!.tenant.brand?.coverUrl).toMatch(/^https:\/\/files\.test\//);
  });
});

describe("receipt logo dithering (issue #410)", () => {
  // Orange circle (#d89245, luminance ~160) on white - should not disappear
  const orangeOnWhite = async () =>
    new Uint8Array(await sharp({
      create: { width: 800, height: 300, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } }
    })
    .composite([{
      input: await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 216, g: 146, b: 69, alpha: 1 } } }).png().toBuffer(),
      gravity: "centre"
    }])
    .png().toBuffer());

  // Red background (#c83c3c) with blue text (#1e1ec8) - should not become solid black
  const redBlue = async () =>
    new Uint8Array(await sharp({
      create: { width: 800, height: 300, channels: 4, background: { r: 200, g: 60, b: 60, alpha: 1 } }
    })
    .composite([{
      input: await sharp({ create: { width: 400, height: 100, channels: 4, background: { r: 30, g: 30, b: 200, alpha: 1 } } }).png().toBuffer(),
      gravity: "centre"
    }])
    .png().toBuffer());

  it("preserves medium-brightness colours (orange circle) instead of losing them to fixed threshold", async () => {
    const out = await processBrandImage(await orangeOnWhite(), "receipt");
    expect(out.contentType).toBe("image/png");
    expect(out.width).toBeLessThanOrEqual(RECEIPT_LOGO_WIDTH);
    const { data, info } = await sharp(out.body).greyscale().raw().toBuffer({ resolveWithObject: true });
    // Should have both black and white pixels (not all white)
    const unique = new Set(data);
    expect(unique.size).toBeLessThanOrEqual(2);
    expect(unique.has(0)).toBe(true);  // has black pixels
    expect(unique.has(255)).toBe(true); // has white pixels
    // Orange circle should produce some black pixels (not disappear)
    const blackRatio = [...data].filter(v => v === 0).length / data.length;
    expect(blackRatio).toBeGreaterThan(0.01); // at least 1% black
    expect(blackRatio).toBeLessThan(0.99); // not all black
    expect(info.height).toBeLessThanOrEqual(160);
  });

  it("preserves contrast in red/blue logo instead of becoming solid black", async () => {
    const out = await processBrandImage(await redBlue(), "receipt");
    expect(out.contentType).toBe("image/png");
    expect(out.width).toBeLessThanOrEqual(RECEIPT_LOGO_WIDTH);
    const { data, info } = await sharp(out.body).greyscale().raw().toBuffer({ resolveWithObject: true });
    // Should have both black and white pixels (not all black)
    const unique = new Set(data);
    expect(unique.size).toBeLessThanOrEqual(2);
    expect(unique.has(0)).toBe(true);  // has black pixels
    expect(unique.has(255)).toBe(true); // has white pixels
    // Should not be solid black
    const blackRatio = [...data].filter(v => v === 0).length / data.length;
    expect(blackRatio).toBeGreaterThan(0.01);
    expect(blackRatio).toBeLessThan(0.99);
    expect(info.height).toBeLessThanOrEqual(160);
  });
});
