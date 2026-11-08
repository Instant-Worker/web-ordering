import { isRaster, type Raster } from "./raster";

/*
 * The customer receipt a merchant designs in Servana Studio (ADR-026). A template is an ordered list of
 * blocks: the merchant adds, removes and reorders them, and writes text with {{variables}} that are
 * filled in per order. The items and the totals are blocks of their own that must stay on the receipt;
 * everything around them (the header, order details, footer, logo or photo, QR code) is up to the
 * merchant. Pure and shared: Studio validates and previews with it, the server stores and prints with it.
 */

export type TemplateTextSize = "small" | "normal" | "tall" | "large";
export type TemplateAlign = "left" | "center" | "right";

export type TemplateBlock =
  | { id: string; type: "image"; source: "brand" | "upload"; imageId: string | null; width: "small" | "medium" | "full" }
  | { id: string; type: "text"; text: string; align: TemplateAlign; size: TemplateTextSize; bold: boolean }
  | { id: string; type: "row"; left: string; right: string; size: TemplateTextSize; bold: boolean }
  | { id: string; type: "divider"; style: "dash" | "double" | "blank" }
  | { id: string; type: "items"; size: "normal" | "tall"; showOptions: boolean; showNotes: boolean }
  | { id: string; type: "totals"; totalSize: "normal" | "tall" | "large" }
  | { id: string; type: "payments" }
  | { id: string; type: "marker"; mark: MainMark }
  | { id: string; type: "qr"; data: string; size: "small" | "medium" | "large" };

/** The "penanda utama" (ADR-110): what the guest or runner looks for first on the paper. */
export type MainMark = "table" | "buzzer" | "queue";
export const MAIN_MARKS: readonly MainMark[] = ["table", "buzzer", "queue"];

/**
 * The text of the main mark, printed large near the top. The chosen mark comes first; when it is empty
 * (no pager, a takeaway order) the order Buzzer, Meja, Antrean decides. Null when none has a value; the
 * order number prints anyway.
 */
export function mainMarkText(choice: MainMark, values: { buzzer?: string | null; table?: string | null; queue?: string | null }): string | null {
  const text: Record<MainMark, string | null> = {
    buzzer: values.buzzer ? `BUZZER ${values.buzzer}` : null,
    table: values.table ? `MEJA ${values.table}` : null,
    queue: values.queue ? `ANTREAN ${values.queue}` : null,
  };
  for (const mark of [choice, "buzzer", "table", "queue"] as const) if (text[mark]) return text[mark];
  return null;
}

export type TemplateBlockType = TemplateBlock["type"];

/** A template as printed: image blocks carry their bitmap, and images that could not be found are gone. */
export type ResolvedTemplateBlock = Exclude<TemplateBlock, { type: "image" }> | (Extract<TemplateBlock, { type: "image" }> & { raster: Raster });

export const TEMPLATE_LIMITS = {
  blocks: 40,
  images: 3,
  text: 400,
  qr: 300,
} as const;

/** Blocks every receipt keeps; they can move but not go. */
export const REQUIRED_BLOCKS: readonly TemplateBlockType[] = ["items", "totals"];

export interface TemplateVariable {
  key: string;
  label: string;
  group: "Toko" | "Pesanan" | "Media sosial";
  /** Shown in the variable list; the preview uses real order data. */
  example: string;
}

export const TEMPLATE_VARIABLES: readonly TemplateVariable[] = [
  { key: "merchant_name", label: "Nama brand", group: "Toko", example: "Nama Brand" },
  { key: "store_name", label: "Nama toko (kosong jika sama dengan nama brand)", group: "Toko", example: "Nama Brand Cabang" },
  { key: "store_address", label: "Alamat toko", group: "Toko", example: "Jl. Kemang Raya No. 10" },
  { key: "store_phone", label: "Telepon toko", group: "Toko", example: "021-7190000" },
  { key: "header_text", label: "Teks kepala struk (dari Brand)", group: "Toko", example: "NPWP 01.234.567.8" },
  { key: "tagline", label: "Tagline brand", group: "Toko", example: "Kopi dan roti setiap hari" },
  { key: "footer", label: "Catatan kaki struk (dari Brand atau toko)", group: "Toko", example: "Terima kasih sudah mampir!" },
  { key: "order_no", label: "Nomor pesanan", group: "Pesanan", example: "A001" },
  { key: "queue_number", label: "Nomor antrean", group: "Pesanan", example: "12" },
  { key: "buzzer", label: "Nomor buzzer (kosong jika tidak ada)", group: "Pesanan", example: "7" },
  { key: "station", label: "Nama station cetak (kosong jika belum ada)", group: "Pesanan", example: "Kasir" },
  { key: "datetime", label: "Tanggal dan jam", group: "Pesanan", example: "26/09/2026 13:05" },
  { key: "date_long", label: "Tanggal lengkap dan jam", group: "Pesanan", example: "26 September 2026 13:05" },
  { key: "date", label: "Tanggal", group: "Pesanan", example: "26/09/2026" },
  { key: "time", label: "Jam", group: "Pesanan", example: "13:05" },
  { key: "channel", label: "Makan di tempat / bawa pulang", group: "Pesanan", example: "Bawa pulang" },
  { key: "table", label: "Nomor meja", group: "Pesanan", example: "12" },
  { key: "customer_name", label: "Nama pelanggan", group: "Pesanan", example: "Sari" },
  { key: "cashier", label: "Nama kasir", group: "Pesanan", example: "Rina" },
  { key: "item_count", label: "Jumlah item", group: "Pesanan", example: "3" },
  { key: "grand_total", label: "Total bayar", group: "Pesanan", example: "129.800" },
  { key: "instagram", label: "Instagram (tanpa @)", group: "Media sosial", example: "namabrand" },
  { key: "tiktok", label: "TikTok (tanpa @)", group: "Media sosial", example: "namabrand" },
  { key: "whatsapp", label: "WhatsApp", group: "Media sosial", example: "0812-3456-7890" },
  { key: "website", label: "Situs web", group: "Media sosial", example: "namabrand.id" },
];

const VARIABLE_KEYS = new Set(TEMPLATE_VARIABLES.map((v) => v.key));
const VARIABLE = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** The receipt Servana prints until a merchant designs its own: the layout used before templates. */
export const DEFAULT_RECEIPT_TEMPLATE: readonly TemplateBlock[] = [
  { id: "logo", type: "image", source: "brand", imageId: null, width: "full" },
  { id: "brand", type: "text", text: "{{merchant_name}}", align: "center", size: "large", bold: true },
  { id: "store", type: "text", text: "{{store_name}}", align: "center", size: "normal", bold: true },
  { id: "header", type: "text", text: "{{header_text}}", align: "center", size: "normal", bold: false },
  { id: "contact", type: "text", text: "{{store_address}}\n{{store_phone}}", align: "center", size: "normal", bold: false },
  { id: "rule-1", type: "divider", style: "dash" },
  { id: "order", type: "row", left: "No {{order_no}}", right: "{{datetime}}", size: "normal", bold: false },
  { id: "marker", type: "marker", mark: "queue" },
  { id: "channel", type: "text", text: "{{channel}}", align: "left", size: "normal", bold: false },
  { id: "people", type: "text", text: "Nama: {{customer_name}}\nKasir: {{cashier}}", align: "left", size: "normal", bold: false },
  { id: "rule-2", type: "divider", style: "dash" },
  { id: "items", type: "items", size: "normal", showOptions: true, showNotes: true },
  { id: "rule-3", type: "divider", style: "dash" },
  { id: "totals", type: "totals", totalSize: "tall" },
  { id: "payments", type: "payments" },
  { id: "rule-4", type: "divider", style: "dash" },
  { id: "social", type: "text", text: "IG @{{instagram}}", align: "center", size: "normal", bold: false },
  { id: "footer", type: "text", text: "{{footer}}", align: "center", size: "normal", bold: false },
  { id: "stamp", type: "text", text: "{{station}}\n{{date_long}}", align: "center", size: "small", bold: false },
];

export class TemplateError extends Error {}

/** The variable names used in a piece of text. */
export function variablesIn(text: string): string[] {
  return [...text.matchAll(VARIABLE)].map((m) => m[1]);
}

/**
 * Fills the variables in one line. A line whose variables are all empty is left out (returns null), so
 * "Meja {{table}}" disappears on a takeaway order instead of printing "Meja ".
 */
export function fillLine(line: string, values: Readonly<Record<string, string>>): string | null {
  const used = variablesIn(line);
  if (used.length && used.every((key) => !values[key])) return null;
  return line.replace(VARIABLE, (_, key: string) => values[key] ?? "");
}

/** Fills every line of a text; the lines left out are dropped. */
export function fillText(text: string, values: Readonly<Record<string, string>>): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => fillLine(line, values))
    .filter((line): line is string => line !== null && line.trim() !== "");
}

const oneOf = <T extends string>(value: unknown, options: readonly T[], fallback: T): T =>
  options.includes(value as T) ? (value as T) : fallback;

function checkText(value: unknown, what: string, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\r\n/g, "\n");
  if (text.length > max) throw new TemplateError(`${what} paling panjang ${max} karakter.`);
  for (const key of variablesIn(text)) {
    if (!VARIABLE_KEYS.has(key)) throw new TemplateError(`Variabel {{${key}}} tidak dikenal. Pilih dari daftar variabel.`);
  }
  return text;
}

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseBlock(b: Record<string, unknown>, id: string): TemplateBlock {
  switch (b.type) {
    case "image": {
      const source = oneOf(b.source, ["brand", "upload"] as const, "brand");
      const imageId = source === "upload" && typeof b.imageId === "string" && UUID.test(b.imageId) ? b.imageId.toLowerCase() : null;
      if (source === "upload" && !imageId) throw new TemplateError("Pilih foto untuk blok gambar, atau hapus bloknya.");
      return { id, type: "image", source, imageId, width: oneOf(b.width, ["small", "medium", "full"] as const, "full") };
    }
    case "text":
      return {
        id,
        type: "text",
        text: checkText(b.text, "Teks", TEMPLATE_LIMITS.text),
        align: oneOf(b.align, ["left", "center", "right"] as const, "left"),
        size: oneOf(b.size, ["small", "normal", "tall", "large"] as const, "normal"),
        bold: b.bold === true,
      };
    case "row":
      return {
        id,
        type: "row",
        left: checkText(b.left, "Teks kiri", 120),
        right: checkText(b.right, "Teks kanan", 60),
        size: oneOf(b.size, ["small", "normal", "tall"] as const, "normal"),
        bold: b.bold === true,
      };
    case "divider":
      return { id, type: "divider", style: oneOf(b.style, ["dash", "double", "blank"] as const, "dash") };
    case "items":
      return {
        id,
        type: "items",
        size: oneOf(b.size, ["normal", "tall"] as const, "normal"),
        showOptions: b.showOptions !== false,
        showNotes: b.showNotes !== false,
      };
    case "totals":
      return { id, type: "totals", totalSize: oneOf(b.totalSize, ["normal", "tall", "large"] as const, "tall") };
    case "payments":
      return { id, type: "payments" };
    case "marker":
      return { id, type: "marker", mark: oneOf(b.mark, MAIN_MARKS, "queue") };
    case "qr": {
      const data = checkText(b.data, "Isi QR", TEMPLATE_LIMITS.qr).trim();
      if (!data) throw new TemplateError("Isi tautan atau teks untuk kode QR, atau hapus bloknya.");
      return { id, type: "qr", data, size: oneOf(b.size, ["small", "medium", "large"] as const, "medium") };
    }
    default:
      throw new TemplateError("Template berisi blok yang tidak dikenal.");
  }
}

function checkRequired(blocks: readonly { type: string }[]) {
  for (const type of REQUIRED_BLOCKS) {
    const count = blocks.filter((b) => b.type === type).length;
    if (count !== 1) throw new TemplateError(type === "items" ? "Struk harus memuat daftar pesanan, satu kali." : "Struk harus memuat total, satu kali.");
  }
  if (blocks.filter((b) => b.type === "payments").length > 1) throw new TemplateError("Rincian pembayaran cukup satu kali.");
  if (blocks.filter((b) => b.type === "image").length > TEMPLATE_LIMITS.images) {
    throw new TemplateError(`Paling banyak ${TEMPLATE_LIMITS.images} gambar dalam satu struk.`);
  }
}

/** The order number prints on every receipt and cannot be taken out (ADR-110). */
export function usesOrderNo(blocks: readonly { type: string }[]): boolean {
  return blocks.some((b) => {
    const t = b as Partial<{ text: string; left: string; right: string; data: string }>;
    return [t.text, t.left, t.right, t.data].some((text) => typeof text === "string" && variablesIn(text).includes("order_no"));
  });
}

/**
 * Checks a template from outside (a Studio form, the database) and returns it in its stored shape.
 * Unknown fields are dropped and unknown choices fall back to their default; anything that would print
 * wrong (a missing items block, an unknown variable, text that is too long) is refused with a message
 * for the merchant.
 */
export function parseTemplate(input: unknown, opts: { requireOrderNo?: boolean } = {}): TemplateBlock[] {
  if (!Array.isArray(input)) throw new TemplateError("Template struk tidak terbaca. Muat ulang halaman lalu coba lagi.");
  if (input.length > TEMPLATE_LIMITS.blocks) throw new TemplateError(`Paling banyak ${TEMPLATE_LIMITS.blocks} blok dalam satu struk.`);
  const ids = new Set<string>();
  const blocks = input.map((raw, index) => {
    if (typeof raw !== "object" || raw === null) throw new TemplateError("Template struk tidak terbaca.");
    const b = raw as Record<string, unknown>;
    let id = typeof b.id === "string" && ID.test(b.id) ? b.id : `b${index}`;
    while (ids.has(id)) id = `${id}_`;
    ids.add(id);
    return parseBlock(b, id);
  });
  checkRequired(blocks);
  // Only when saving: a template stored before this rule still loads, and the layout adds the number.
  if (opts.requireOrderNo && !usesOrderNo(blocks)) {
    throw new TemplateError("Struk harus memuat nomor pesanan. Tambahkan variabel {{order_no}} di satu teks, baris, atau isi QR.");
  }
  return blocks;
}

/**
 * Reads the resolved template a print document carries. Returns null when it does not check out, and
 * the receipt then prints with the default layout rather than not at all.
 */
export function resolvedBlocks(input: unknown): ResolvedTemplateBlock[] | null {
  if (!Array.isArray(input) || input.length > TEMPLATE_LIMITS.blocks) return null;
  try {
    const out = input.map((raw, index): ResolvedTemplateBlock => {
      if (typeof raw !== "object" || raw === null) throw new TemplateError("block");
      const b = raw as Record<string, unknown>;
      const id = typeof b.id === "string" && ID.test(b.id) ? b.id : `b${index}`;
      if (b.type !== "image") return parseBlock(b, id) as ResolvedTemplateBlock;
      if (!isRaster(b.raster)) throw new TemplateError("image");
      const width = oneOf(b.width, ["small", "medium", "full"] as const, "full");
      return { id, type: "image", source: b.source === "upload" ? "upload" : "brand", imageId: null, width, raster: b.raster };
    });
    checkRequired(out);
    return out;
  } catch {
    return null;
  }
}

let counter = 0;
/** A fresh block id for the editor. */
export function newBlockId(type: TemplateBlockType): string {
  counter += 1;
  return `${type}-${Date.now().toString(36)}${counter.toString(36)}`;
}
