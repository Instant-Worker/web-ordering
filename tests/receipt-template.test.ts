import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ReceiptDocument } from "@/lib/printing/documents";
import { encodeEscPos, fromBase64 } from "@/lib/printing/escpos";
import { columnsFor, layoutDocument, renderText, smallColumnsFor } from "@/lib/printing/layout";
import { isRaster, packRaster, rasterDataUrl, scaleRaster, type Raster } from "@/lib/printing/raster";
import {
  DEFAULT_RECEIPT_TEMPLATE,
  fillLine,
  fillText,
  parseTemplate,
  resolvedBlocks,
  TEMPLATE_VARIABLES,
  type TemplateBlock,
} from "@/lib/printing/template";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const receipts = await import("@/server/receipts/template");
const brandModule = await import("@/server/brand/brand");

const doc: ReceiptDocument = {
  kind: "receipt",
  merchantName: "Nostro Cafe",
  storeName: "Nostro Cafe Kemang",
  address: "Jl. Kemang Raya No. 10",
  phone: "021-7190000",
  footer: "Terima kasih sudah mampir!",
  instagram: "nostrocafe",
  website: "nostro.cafe",
  reprint: false,
  orderNo: "A001",
  queueNumber: null,
  channel: "takeaway",
  tableCode: null,
  customerName: "Sari",
  cashier: "Rina",
  placedAt: "2026-09-26T06:05:00.000Z",
  items: [
    {
      qty: 2,
      name: "Kopi Susu Nostro",
      unitPrice: 38_000,
      lineTotal: 76_000,
      note: "Es sedikit",
      options: [{ qty: 2, name: "Oat milk", unitPrice: 5_000, lineTotal: 10_000, note: null, options: [] }],
    },
  ],
  subtotal: 86_000,
  discounts: [],
  charges: [],
  roundingAmount: 0,
  grandTotal: 86_000,
  payments: [{ method: "Tunai", amount: 86_000, tendered: 100_000, change: 14_000, referenceNo: null }],
  paidTotal: 86_000,
  outstanding: 0,
};

const opts = { paperWidthMm: 58 as const, timeZone: "Asia/Jakarta" };
const block = (b: Partial<TemplateBlock> & Pick<TemplateBlock, "type">, id: string) => ({ id, ...b }) as TemplateBlock;
const bare = [block({ type: "items", size: "normal", showOptions: true, showNotes: true }, "items"), block({ type: "totals", totalSize: "tall" }, "totals")];
const core = [...bare, block({ type: "row", left: "No {{order_no}}", right: "", size: "normal", bold: false }, "no")];

/** A black square in the middle of a white field, as greyscale pixels. */
function square(size: number): Uint8Array {
  const grey = new Uint8Array(size * size).fill(255);
  for (let y = size / 4; y < (size * 3) / 4; y++) for (let x = size / 4; x < (size * 3) / 4; x++) grey[y * size + x] = 0;
  return grey;
}

describe("receipt template rules", () => {
  it("fills variables and leaves out lines whose variables are all empty", () => {
    const values = { table: "", channel: "Bawa pulang", customer_name: "Sari" };
    expect(fillLine("Meja {{table}}", values)).toBeNull();
    expect(fillLine("{{channel}} untuk {{customer_name}}", values)).toBe("Bawa pulang untuk Sari");
    expect(fillLine("Terima kasih!", values)).toBe("Terima kasih!");
    expect(fillText("Halo {{customer_name}}\nMeja {{table}}\n\nSampai jumpa", values)).toEqual(["Halo Sari", "Sampai jumpa"]);
  });

  it("keeps the items and total on every receipt, once", () => {
    expect(() => parseTemplate([core[1]])).toThrow(/daftar pesanan/);
    expect(() => parseTemplate([core[0]])).toThrow(/total/);
    expect(() => parseTemplate([...core, { ...core[0], id: "items2" }])).toThrow(/satu kali/);
    expect(parseTemplate(core)).toHaveLength(3);
    expect(parseTemplate(DEFAULT_RECEIPT_TEMPLATE)).toEqual(DEFAULT_RECEIPT_TEMPLATE);
  });

  it("refuses unknown variables, long text, empty QR codes and photo blocks without a photo", () => {
    expect(() => parseTemplate([...core, block({ type: "text", text: "{{password}}" }, "t")])).toThrow(/\{\{password\}\} tidak dikenal/);
    expect(() => parseTemplate([...core, block({ type: "text", text: "x".repeat(401) }, "t")])).toThrow(/400/);
    expect(() => parseTemplate([...core, block({ type: "qr", data: "  " }, "q")])).toThrow(/kode QR/);
    expect(() => parseTemplate([...core, block({ type: "image", source: "upload", imageId: null }, "i")])).toThrow(/Pilih foto/);
    expect(() => parseTemplate(Array.from({ length: 41 }, (_, i) => block({ type: "divider", style: "dash" }, `d${i}`)))).toThrow(/40 blok/);
    expect(() => parseTemplate([...core, { id: "x", type: "script" }])).toThrow(/tidak dikenal/);
  });

  it("drops unknown fields and falls back on unknown choices", () => {
    const [text] = parseTemplate([{ id: "t", type: "text", text: "Hai", size: "huge", align: "justify", bold: "yes", onclick: "x" }, ...core]);
    expect(text).toEqual({ id: "t", type: "text", text: "Hai", align: "left", size: "normal", bold: false });
    // Duplicate or unsafe ids get fresh ones instead of clashing.
    const [a, b] = parseTemplate([block({ type: "divider", style: "dash" }, "same"), block({ type: "divider", style: "dash" }, "same"), ...core]);
    expect(a.id).not.toBe(b.id);
    expect(parseTemplate([{ id: "<b>", type: "payments" }, ...core])[0].id).toBe("b0");
  });

  it("offers every variable the receipt fills", () => {
    expect(new Set(TEMPLATE_VARIABLES.map((v) => v.key)).size).toBe(TEMPLATE_VARIABLES.length);
    const lines = TEMPLATE_VARIABLES.map((v) => `${v.key}={{${v.key}}}`);
    const texts = [lines.slice(0, 11), lines.slice(11)].map((part, i) => block({ type: "text", text: part.join("\n"), size: "small" }, `vars${i}`));
    expect(parseTemplate([...texts, ...core])).toHaveLength(5);
    const out = renderText(layoutDocument({ ...doc, template: [...texts, ...core] }, opts), 58);
    expect(out).toContain("order_no=A001");
    expect(out).toContain("datetime=26/09/2026 13:05");
    expect(out).toContain("date=26/09/2026");
    expect(out).toContain("time=13:05");
    expect(out).toContain("channel=Bawa pulang");
    expect(out).toContain("website=nostro.cafe");
    expect(out).toContain("grand_total=86.000");
    expect(out).toContain("item_count=2");
    // Empty ones (no table, no queue number) drop their line.
    expect(out).not.toContain("table=");
    expect(out).not.toContain("queue_number=");
    expect(out).not.toContain("buzzer=");
    expect(out).not.toContain("station=");
    const full = renderText(layoutDocument({ ...doc, buzzerNumber: 7, stationName: "Kasir", template: [...texts, ...core] }, opts), 58);
    expect(full).toContain("buzzer=7");
    expect(full).toContain("station=Kasir");
    expect(full).toContain("date_long=26 September 2026 13:05");
  });

  it("refuses to save a receipt without the order number, but still loads one stored before the rule", () => {
    const noNumber = [block({ type: "text", text: "Terima kasih", align: "center", size: "normal", bold: false }, "t"), ...bare];
    expect(() => parseTemplate(noNumber, { requireOrderNo: true })).toThrow(/nomor pesanan/);
    expect(parseTemplate(noNumber)).toHaveLength(3);
    // A QR code is not something staff read, so it does not count as the order number.
    const qr = block({ type: "qr", data: "https://x.id/{{order_no}}", size: "small" }, "q");
    expect(() => parseTemplate([qr, ...bare], { requireOrderNo: true })).toThrow(/nomor pesanan/);
    const row = block({ type: "row", left: "No {{order_no}}", right: "", size: "normal", bold: false }, "r");
    expect(parseTemplate([row, ...bare], { requireOrderNo: true })).toHaveLength(3);
    expect(parseTemplate(DEFAULT_RECEIPT_TEMPLATE, { requireOrderNo: true }).length).toBeGreaterThan(5);
  });
});

describe("main mark and footer", () => {
  const withMark = (mark: "table" | "buzzer" | "queue", extra: Partial<ReceiptDocument> = {}) =>
    layoutDocument({ ...doc, ...extra, template: [block({ type: "marker", mark }, "m"), ...core] }, opts);

  it("prints the chosen mark large and centred, and falls back to Buzzer, Meja, Antrean", () => {
    const all = { buzzerNumber: 7, tableCode: "T3", queueNumber: "12" };
    for (const [mark, text] of [["table", "MEJA T3"], ["buzzer", "BUZZER 7"], ["queue", "ANTREAN 12"]] as const) {
      expect(withMark(mark, all)[0]).toMatchObject({ type: "text", text, size: "large", bold: true, align: "center" });
    }
    expect(withMark("queue", { buzzerNumber: 7, tableCode: "T3" })[0]).toMatchObject({ text: "BUZZER 7" });
    expect(withMark("queue", { tableCode: "T3" })[0]).toMatchObject({ text: "MEJA T3" });
    expect(withMark("table", { queueNumber: "12" })[0]).toMatchObject({ text: "ANTREAN 12" });
    // Nothing to show: the mark prints nothing.
    expect(withMark("buzzer").some((b) => b.type === "text" && b.size === "large")).toBe(false);
  });

  it("keeps the mark black on white: only bold and size, no colour", () => {
    for (const b of withMark("buzzer", { buzzerNumber: 7 })) expect(Object.keys(b)).not.toContain("color");
  });

  it("parses the marker block and falls back on an unknown choice", () => {
    expect(parseTemplate([{ id: "m", type: "marker", mark: "buzzer" }, ...core])[0]).toEqual({ id: "m", type: "marker", mark: "buzzer" });
    expect(parseTemplate([{ id: "m", type: "marker", mark: "huruf" }, ...core])[0]).toMatchObject({ mark: "queue" });
  });

  it("prints the order number even when the template has no order_no", () => {
    const text = renderText(layoutDocument({ ...doc, template: bare }, opts), 58);
    expect(text).toContain("No A001");
    const once = renderText(layoutDocument({ ...doc, template: [block({ type: "text", text: "{{order_no}}", align: "left", size: "normal", bold: false }, "n"), ...bare] }, opts), 58);
    expect(once.match(/A001/g)).toHaveLength(1);
  });

  it("prints the order number once on the default receipt", () => {
    expect(renderText(layoutDocument(doc, opts), 58).match(/A001/g)).toHaveLength(1);
  });

  it("puts the full date and the station name in the footer of the default receipt", () => {
    const text = renderText(layoutDocument({ ...doc, stationName: "Kasir" }, opts), 58);
    expect(text.trimEnd().split("\n").slice(-6)).toEqual(expect.arrayContaining([expect.stringContaining("Kasir"), expect.stringContaining("26 September 2026 13:05")]));
    // No station yet: only the date line.
    expect(renderText(layoutDocument(doc, opts), 58)).not.toMatch(/\bKasir\b.*\n.*26 September/);
    expect(renderText(layoutDocument(doc, opts), 58)).toContain("26 September 2026 13:05");
  });

  it("puts the station and the full date at the foot of a kitchen ticket", () => {
    const ticket = {
      kind: "kitchen_ticket" as const, station: "Bar", reprint: false, orderNo: "A002", queueNumber: null, buzzerNumber: 7, channel: "dine_in",
      tableCode: "T3", customerName: null, placedAt: "2026-09-26T06:05:00.000Z", orderNote: null, items: [{ qty: 1, name: "Kopi", note: null, options: [] }],
    };
    const text = renderText(layoutDocument(ticket, opts), 58);
    expect(text).toContain("BUZZER 7");
    expect(text).toMatch(/Bar\n\s*26 September 2026 13:05/);
    expect(text).toContain("BAR");
    expect(text).toContain("26/09/2026 13:05");
  });
});

describe("receipt template layout", () => {
  it("prints a merchant's own design: small text, two columns, QR and a moved total", () => {
    const template = [
      block({ type: "text", text: "{{merchant_name}}\n{{store_name}}", align: "center", size: "large", bold: true }, "brand"),
      block({ type: "row", left: "Order {{order_no}}", right: "{{time}}", size: "normal", bold: true }, "order"),
      block({ type: "text", text: "Meja {{table}}", align: "left", size: "normal", bold: false }, "table"),
      block({ type: "divider", style: "double" }, "d1"),
      block({ type: "totals", totalSize: "large" }, "totals"),
      block({ type: "items", size: "tall", showOptions: false, showNotes: false }, "items"),
      block({ type: "text", text: "Nikmati kopinya, {{customer_name}}. Kritik & saran lewat IG @{{instagram}} ya.", align: "center", size: "small", bold: false }, "thanks"),
      block({ type: "qr", data: "https://{{website}}/survei", size: "small" }, "qr"),
    ];
    const blocks = layoutDocument({ ...doc, template }, opts);
    const text = renderText(blocks, 58);
    expect(text).not.toContain("Meja");
    expect(text).not.toContain("Oat milk");
    expect(text).not.toContain("Es sedikit");
    expect(text).not.toContain("Tunai");
    expect(text.indexOf("TOTAL")).toBeLessThan(text.indexOf("Kopi Susu"));
    expect(text).toMatch(/Order A001\s+13:05/);
    expect(blocks).toContainEqual({ type: "qr", data: "https://nostro.cafe/survei", moduleSize: 4 });
    expect(blocks.find((b) => b.type === "text" && b.text.startsWith("2 x Kopi"))).toMatchObject({ size: "tall" });
    // Small text is Font B: 42 characters on 58 mm paper, and wraps there.
    const small = blocks.filter((b) => b.type === "text" && b.size === "small");
    expect(small.length).toBeGreaterThan(1);
    for (const b of small) if (b.type === "text") expect(b.text.length).toBeLessThanOrEqual(smallColumnsFor(58));
    expect(small.some((b) => b.type === "text" && b.text.length > columnsFor(58))).toBe(true);
  });

  it("keeps every line within the paper width for the default and a busy template", () => {
    const busy = [
      ...DEFAULT_RECEIPT_TEMPLATE,
      block({ type: "text", text: "{{header_text}} {{tagline}} {{store_address}} {{footer}}", size: "large" }, "big"),
    ];
    for (const paper of [58, 80] as const) {
      for (const template of [undefined, busy]) {
        for (const b of layoutDocument({ ...doc, headerText: "NPWP 01.234.567.8-901.000", tagline: "Kopi dan roti setiap hari", template }, { ...opts, paperWidthMm: paper })) {
          if (b.type !== "text") continue;
          const limit = b.size === "large" ? columnsFor(paper) / 2 : b.size === "small" ? smallColumnsFor(paper) : columnsFor(paper);
          expect(b.text.length, b.text).toBeLessThanOrEqual(limit);
        }
      }
    }
  });

  it("marks a reprint under the header and shows the unpaid balance after payments", () => {
    const text = renderText(
      layoutDocument({ ...doc, reprint: true, payments: [], paidTotal: 0, outstanding: 86_000, template: DEFAULT_RECEIPT_TEMPLATE.filter((b) => b.type !== "image") }, opts),
      58,
    );
    expect(text.indexOf("CETAK ULANG")).toBeLessThan(text.indexOf("No A001"));
    expect(text.indexOf("CETAK ULANG")).toBeGreaterThan(text.indexOf("021-7190000"));
    expect(text).toMatch(/BELUM DIBAYAR\s+86\.000/);
    // Without a payments block the balance still prints, under the total.
    const bare = renderText(layoutDocument({ ...doc, payments: [], outstanding: 86_000, template: core }, opts), 58);
    expect(bare).toMatch(/TOTAL[\s\S]*BELUM DIBAYAR\s+86\.000/);
  });

  it("falls back to the default layout when a document's template does not check out", () => {
    const fallback = renderText(layoutDocument({ ...doc, template: [{ type: "items" }] }, opts), 58);
    expect(fallback).toBe(renderText(layoutDocument(doc, opts), 58));
    expect(resolvedBlocks("nope")).toBeNull();
    expect(resolvedBlocks([...core, { id: "i", type: "image", width: "full", raster: { width: 7, height: 1, data: "AA==" } }])).toBeNull();
  });
});

describe("rasters", () => {
  it("accepts only data that holds one bit per dot", () => {
    const raster = packRaster(Uint8Array.from(new Array(16 * 3).fill(0)), 16, 3, "threshold");
    expect(isRaster(raster)).toBe(true);
    expect(isRaster({ ...raster, height: 4 })).toBe(false);
    expect(isRaster({ ...raster, data: "not base64!" })).toBe(false);
    expect(isRaster({ width: 8, height: 1, data: "AAA=" })).toBe(false);
  });

  it("packs pixels into rows of bytes, black as 1", () => {
    const raster = packRaster(Uint8Array.from([0, 255, 0, 255, 255, 255, 255, 255, 0, 0]), 10, 1, "threshold");
    expect(raster.width).toBe(16);
    expect([...fromBase64(raster.data)]).toEqual([0b10100000, 0b11000000]);
  });

  it("dithers a grey photo instead of turning it all black or white", () => {
    const grey = new Uint8Array(64 * 64).fill(128);
    const bits = fromBase64(packRaster(grey, 64, 64, "dither").data);
    const black = [...bits].reduce((sum, byte) => sum + byte.toString(2).split("1").length - 1, 0);
    expect(black / (64 * 64)).toBeGreaterThan(0.4);
    expect(black / (64 * 64)).toBeLessThan(0.6);
    expect(fromBase64(packRaster(grey, 64, 64, "threshold").data).every((b) => b === 0)).toBe(true);
  });

  it("scales down keeping proportions, and never up", () => {
    const raster = packRaster(square(64), 64, 64, "threshold");
    const half = scaleRaster(raster, 32);
    expect([half.width, half.height]).toEqual([32, 32]);
    const rows = fromBase64(half.data);
    // The black square is still in the middle: row 16 is black in its middle bytes, row 2 is white.
    expect(rows[16 * 4 + 1]).toBe(0xff);
    expect(rows[2 * 4 + 1]).toBe(0);
    expect(scaleRaster(raster, 200)).toBe(raster);
  });

  it("draws as a BMP for the preview", () => {
    const url = rasterDataUrl(packRaster(square(16), 16, 16, "threshold"));
    expect(url.startsWith("data:image/bmp;base64,Qk")).toBe(true);
  });

  it("prints images with GS v 0, centred", () => {
    const raster = packRaster(square(16), 16, 16, "threshold");
    const out = [...encodeEscPos([{ type: "image", width: raster.width, height: raster.height, data: raster.data }], { paperWidthMm: 58 })];
    const at = out.findIndex((_, i) => out[i] === 0x1d && out[i + 1] === 0x76 && out[i + 2] === 0x30);
    expect(at).toBeGreaterThan(0);
    expect(out.slice(at - 3, at)).toEqual([0x1b, 0x61, 1]);
    expect(out.slice(at + 4, at + 8)).toEqual([2, 0, 16, 0]);
    expect(out.slice(at + 8, at + 8 + 32)).toEqual([...fromBase64(raster.data)]);
  });

  it("scales the logo to the chosen width on paper", () => {
    const logo: Raster = packRaster(square(384), 384, 384, "threshold");
    const template = [{ id: "logo", type: "image", source: "brand", imageId: null, width: "small", raster: logo }, ...core];
    const [image] = layoutDocument({ ...doc, template }, opts);
    expect(image).toMatchObject({ type: "image", width: 192, height: 192 });
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("receipt templates against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: string | null };
  let limited: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  const photo = async () =>
    new Uint8Array(
      await sharp({ create: { width: 1200, height: 900, channels: 3, background: "#c99b6d" } })
        .composite([{ input: { create: { width: 600, height: 450, channels: 3, background: "#3a2a1c" } }, gravity: "centre" }])
        .jpeg()
        .toBuffer(),
    );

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
    const store = await db.insertInto("stores").values({ merchant_id: a.id, code: "TBT", name: "Tebet" }).returning("id").executeTakeFirstOrThrow();
    const user = await db.insertInto("users").values({ email: "manajer@nostro.test", full_name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: a.id, membership_id: membership.id, store_id: store.id }).execute();
    limited = { merchantId: a.id, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("prints the default until the merchant saves its own, then keeps versions", async () => {
    expect(await receipts.getReceiptTemplate(db, owner.merchantId)).toMatchObject({ version: 0, custom: false, blocks: DEFAULT_RECEIPT_TEMPLATE });
    const mine = [block({ type: "text", text: "Selamat datang di {{merchant_name}}", size: "tall" }, "hi"), ...core];
    expect(await receipts.saveReceiptTemplate(db, owner, mine, 0)).toBe(1);
    await expect(receipts.saveReceiptTemplate(db, owner, core, 0)).rejects.toThrow(/diubah orang lain/);
    expect(await receipts.saveReceiptTemplate(db, owner, [...mine, block({ type: "payments" }, "pay")], 1)).toBe(2);
    const saved = await receipts.getReceiptTemplate(db, owner.merchantId);
    expect(saved).toMatchObject({ version: 2, custom: true });
    expect(saved.blocks.map((b) => b.id)).toEqual(["hi", "items", "totals", "no", "pay"]);
    // The other merchant still prints the default.
    expect((await receipts.getReceiptTemplate(db, other.merchantId)).custom).toBe(false);
    const log = await db.selectFrom("settings_audit_log").select("new_value").where("table_name", "=", "receipt_templates").execute();
    expect(log).toHaveLength(2);
  });

  it("keeps staff limited to some stores and bad templates out", async () => {
    await expect(receipts.saveReceiptTemplate(db, limited, core, 2)).rejects.toThrow(/toko tertentu/);
    await expect(receipts.uploadReceiptImage(db, limited, await photo(), "photo")).rejects.toThrow(/toko tertentu/);
    await expect(receipts.saveReceiptTemplate(db, owner, [core[0], core[2]], 2)).rejects.toThrow(/total/);
    await expect(receipts.uploadReceiptImage(db, owner, new Uint8Array([1, 2, 3]), "photo")).rejects.toThrow(/bukan gambar/);
  });

  it("turns an uploaded photo into a dithered raster and prints it with the receipt", async () => {
    const { id, raster } = await receipts.uploadReceiptImage(db, owner, await photo(), "photo");
    expect(raster.width).toBe(384);
    expect(raster.height).toBe(288);
    const bits = fromBase64(raster.data);
    // The dark middle is mostly black, the light edge mostly white, and neither is solid.
    const row = (y: number) => bits.subarray(y * 48, (y + 1) * 48);
    const ones = (bytes: Uint8Array) => [...bytes].reduce((sum, b) => sum + b.toString(2).split("1").length - 1, 0);
    expect(ones(row(144).subarray(16, 32))).toBeGreaterThan(ones(row(10).subarray(16, 32)));

    const template = [block({ type: "image", source: "upload", imageId: id, width: "medium" }, "photo"), ...core];
    await receipts.saveReceiptTemplate(db, owner, template, 2);
    // Another merchant cannot use it.
    await expect(receipts.saveReceiptTemplate(db, other, template, 0)).rejects.toThrow(/tidak ditemukan/);

    const resolved = await receipts.resolveReceiptTemplate(db, owner.merchantId, (await receipts.getReceiptTemplate(db, owner.merchantId)).blocks, null);
    expect(resolved[0]).toMatchObject({ type: "image", raster: { width: 384, height: 288 } });
    const [image] = layoutDocument({ ...doc, template: resolved }, opts);
    expect(image).toMatchObject({ type: "image", width: 288, height: 216 });
  });

  it("deletes photos the saved template no longer uses", async () => {
    const extra = await receipts.uploadReceiptImage(db, owner, await photo(), "logo");
    expect(await db.selectFrom("receipt_images").select("id").where("source", "=", "upload").execute()).toHaveLength(2);
    await receipts.saveReceiptTemplate(db, owner, core, 3);
    expect(await db.selectFrom("receipt_images").select("id").where("id", "=", extra.id).execute()).toEqual([]);
    expect(await db.selectFrom("receipt_images").select("id").where("source", "=", "upload").execute()).toEqual([]);
  });

  it("keeps the brand's receipt logo as a raster when it is uploaded, and prints it without fetching", async () => {
    const files = new Map<string, Uint8Array>();
    const storage = {
      async put(key: string, body: Uint8Array) {
        files.set(key, body);
      },
      async delete(key: string) {
        files.delete(key);
      },
      read: async () => null,
      publicUrl: (key: string) => `https://files.test/${key}`,
      keyFromUrl: () => null,
    };
    const logo = await sharp({ create: { width: 900, height: 300, channels: 3, background: "#ffffff" } })
      .composite([{ input: { create: { width: 600, height: 150, channels: 3, background: "#000000" } }, gravity: "centre" }])
      .png()
      .toBuffer();
    await brandModule.setBrandImage(db, storage, owner, "receipt", new Uint8Array(logo));
    const brand = await brandModule.getBrand(db, owner.merchantId);
    const kept = await db.selectFrom("receipt_images").select(["width", "height", "source_url"]).where("source", "=", "brand").execute();
    expect(kept).toEqual([{ width: 384, height: expect.any(Number), source_url: brand?.receiptLogoUrl }]);

    const resolved = await receipts.resolveReceiptTemplate(db, owner.merchantId, DEFAULT_RECEIPT_TEMPLATE, brand?.receiptLogoUrl ?? null);
    expect(resolved[0]).toMatchObject({ type: "image", source: "brand", raster: { width: 384 } });

    // A logo from before templates is converted once when the editor asks, and kept.
    const old = await sharp({ create: { width: 384, height: 100, channels: 3, background: "#000000" } }).png().toBuffer();
    const load = vi.fn(async () => new Uint8Array(old));
    expect(await receipts.brandLogoRaster(db, owner.merchantId, "https://files.test/old.png", null)).toBeNull();
    expect(await receipts.brandLogoRaster(db, owner.merchantId, "https://files.test/old.png", load)).toMatchObject({ width: 384, height: 100 });
    expect(await receipts.brandLogoRaster(db, owner.merchantId, "https://files.test/old.png", load)).toMatchObject({ width: 384, height: 100 });
    expect(load).toHaveBeenCalledTimes(1);
    // An unreadable logo leaves the receipt without it instead of failing.
    const broken = vi.fn(async () => {
      throw new Error("offline");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await receipts.brandLogoRaster(db, owner.merchantId, "https://files.test/broken.png", broken)).toBeNull();
    warn.mockRestore();
  });
});
