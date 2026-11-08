import type {
  AvailabilityNoticeDocument,
  BillDocument,
  DocumentCharge,
  DocumentPayment,
  KitchenItem,
  KitchenTicketDocument,
  NamedAmount,
  PrintDocument,
  ReceiptDocument,
  ReceiptItem,
  ShiftReportDocument,
  StoreHeader,
  TableCheckerDocument,
  TableQrDocument,
  VoidTicketDocument,
} from "./documents";
import { scaleRaster } from "./raster";
import { DEFAULT_RECEIPT_TEMPLATE, fillLine, fillText, mainMarkText, resolvedBlocks, usesOrderNo, type ResolvedTemplateBlock } from "./template";

/*
 * Lays a print document out as fixed-width blocks for a thermal printer. The same blocks feed the
 * ESC/POS encoder (escpos.ts), printer SDKs that take structured input (Star in StarPRNT mode), and the
 * on-screen preview, so all of them show the same ticket.
 */

/** small is Font B (about 30% more characters a line), tall is double height, large double width and height. */
export type TextSize = "small" | "normal" | "tall" | "large";
export type Align = "left" | "center" | "right";

export type Block =
  | { type: "text"; text: string; align: Align; bold: boolean; size: TextSize }
  | { type: "rule"; char: "-" | "=" }
  | { type: "qr"; data: string; moduleSize: number }
  /** A one-colour bitmap, `width` dots wide (a multiple of 8), rows packed 8 dots a byte, 1 = black; see raster.ts. */
  | { type: "image"; width: number; height: number; data: string }
  | { type: "feed"; lines: number }
  | { type: "cut" };

export interface LayoutOptions {
  paperWidthMm: 58 | 80;
  /** IANA time zone of the store; times print in it. */
  timeZone: string;
}

/** Characters per line in Font A: 32 on 58 mm paper, 48 on 80 mm. */
export function columnsFor(paperWidthMm: number): number {
  return paperWidthMm >= 80 ? 48 : 32;
}

/** Characters per line in Font B: 42 on 58 mm paper, 64 on 80 mm. */
export function smallColumnsFor(paperWidthMm: number): number {
  return paperWidthMm >= 80 ? 64 : 42;
}

/** Printable dots per line: 384 on 58 mm paper, 576 on 80 mm, at 203 dpi. */
export function dotsFor(paperWidthMm: number): number {
  return paperWidthMm >= 80 ? 576 : 384;
}

const CHANNELS: Record<string, string> = {
  dine_in: "Makan di tempat",
  takeaway: "Bawa pulang",
  delivery: "Antar",
};

/** Integer rupiah with dot thousands, e.g. 129800 → "129.800", -2000 → "-2.000". */
export function formatRupiah(amount: number): string {
  if (!Number.isInteger(amount)) throw new Error("Rupiah amounts must be integers");
  const digits = Math.abs(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return amount < 0 ? `-${digits}` : digits;
}

export function formatDateTime(iso: string | null, timeZone: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}

const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

/** "8 November 2026 13:05": the full date for footers (ADR-110). */
export function formatLongDateTime(iso: string | null, timeZone: string): string {
  const short = formatDateTime(iso, timeZone);
  if (!short) return "";
  const [day, month, rest] = short.split("/");
  const [year, time] = rest.split(" ");
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year} ${time}`;
}

function formatQty(qty: number): string {
  return Number.isInteger(qty) ? String(qty) : String(Math.round(qty * 1000) / 1000);
}

/** Splits text into lines of at most `width` characters, breaking at spaces where possible. */
export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      let rest = word;
      while (rest.length > width) {
        if (line) {
          out.push(line);
          line = "";
        }
        out.push(rest.slice(0, width));
        rest = rest.slice(width);
      }
      if (!line) line = rest;
      else if (line.length + 1 + rest.length <= width) line += ` ${rest}`;
      else {
        out.push(line);
        line = rest;
      }
    }
    out.push(line);
  }
  return out;
}

class Sheet {
  readonly blocks: Block[] = [];
  constructor(readonly columns: number) {}

  /** Columns available at a size: large text is double width, small text is Font B. */
  width(size: TextSize) {
    if (size === "small") return this.columns >= 48 ? 64 : 42;
    return size === "large" ? Math.floor(this.columns / 2) : this.columns;
  }

  text(text: string, opts: { align?: Align; bold?: boolean; size?: TextSize; indent?: number } = {}) {
    const size = opts.size ?? "normal";
    const indent = " ".repeat(opts.indent ?? 0);
    for (const line of wrap(text, this.width(size) - indent.length)) {
      this.blocks.push({ type: "text", text: indent + line, align: opts.align ?? "left", bold: opts.bold ?? false, size });
    }
  }

  /** Label on the left, value flush right; a long label wraps and the value sits on its first line. */
  row(left: string, right: string, opts: { bold?: boolean; size?: TextSize; indent?: number; hang?: number } = {}) {
    const size = opts.size ?? "normal";
    const width = this.width(size);
    const indent = " ".repeat(opts.indent ?? 0);
    const hang = " ".repeat(opts.hang ?? 0);
    const room = Math.max(width - right.length - 1 - indent.length - hang.length, 1);
    const lines = wrap(left, room);
    lines.forEach((line, i) => {
      const body = indent + (i === 0 ? "" : hang) + line;
      const text = i === 0 && right ? body + " ".repeat(Math.max(width - body.length - right.length, 1)) + right : body;
      this.blocks.push({ type: "text", text, align: "left", bold: opts.bold ?? false, size });
    });
  }

  rule(char: "-" | "=" = "-") {
    this.blocks.push({ type: "rule", char });
  }

  qr(data: string, moduleSize: number) {
    this.blocks.push({ type: "qr", data, moduleSize });
  }

  image(width: number, height: number, data: string) {
    this.blocks.push({ type: "image", width, height, data });
  }

  feed(lines = 1) {
    this.blocks.push({ type: "feed", lines });
  }

  cut() {
    this.blocks.push({ type: "feed", lines: 3 }, { type: "cut" });
  }
}

function storeHeader(sheet: Sheet, doc: StoreHeader) {
  sheet.text(doc.merchantName, { align: "center", bold: true, size: "large" });
  if (doc.storeName && doc.storeName !== doc.merchantName) sheet.text(doc.storeName, { align: "center", bold: true });
  for (const line of doc.headerText?.split("\n") ?? []) if (line.trim()) sheet.text(line.trim(), { align: "center" });
  if (doc.address) sheet.text(doc.address, { align: "center" });
  if (doc.phone) sheet.text(doc.phone, { align: "center" });
}

/** A cancelled order's money back: "dikembalikan" once it left, "menunggu dikembalikan" while Studio still holds it. */
function cancelRefunds(sheet: Sheet, doc: ReceiptDocument) {
  for (const r of doc.refunds ?? []) {
    // The method on its own line: "Menunggu dikembalikan" and a card's name do not fit one 58 mm row.
    sheet.row(r.pending ? "Menunggu dikembalikan" : "Dikembalikan", formatRupiah(r.pending ? r.amount : -r.amount));
    sheet.text(`  ${r.method}`);
  }
}

function reprintMark(sheet: Sheet, reprint: boolean) {
  if (reprint) sheet.text("*** CETAK ULANG ***", { align: "center", bold: true });
}

interface ItemStyle {
  size?: TextSize;
  showOptions?: boolean;
  showNotes?: boolean;
}

function receiptItems(sheet: Sheet, items: readonly ReceiptItem[], style: ItemStyle = {}) {
  for (const item of items) {
    const qty = `${formatQty(item.qty)} x `;
    sheet.row(qty + item.name, formatRupiah(item.lineTotal), { hang: qty.length, size: style.size });
    if (style.showOptions !== false) optionLines(sheet, item.options, 2, style.showNotes !== false);
    if (item.note && style.showNotes !== false) sheet.text(`* ${item.note}`, { indent: 2 });
  }
}

function optionLines(sheet: Sheet, options: readonly ReceiptItem[], indent: number, notes: boolean) {
  for (const option of options) {
    const qty = option.qty === 1 ? "" : `${formatQty(option.qty)} x `;
    sheet.row(`+ ${qty}${option.name}`, option.lineTotal ? formatRupiah(option.lineTotal) : "", { indent });
    optionLines(sheet, option.options, indent + 2, notes);
    if (option.note && notes) sheet.text(`* ${option.note}`, { indent: indent + 2 });
  }
}

function adjustments(sheet: Sheet, discounts: readonly NamedAmount[], charges: readonly DocumentCharge[]) {
  for (const d of discounts) sheet.row(d.name, formatRupiah(-d.amount));
  for (const c of charges) sheet.row(c.isInclusive ? `${c.name} (termasuk)` : c.name, formatRupiah(c.amount));
}

function payments(sheet: Sheet, list: readonly DocumentPayment[]) {
  for (const p of list) {
    sheet.row(p.method, formatRupiah(p.amount));
    if (p.tendered !== null && p.tendered !== p.amount) sheet.row("Diterima", formatRupiah(p.tendered), { indent: 2 });
    if (p.change) sheet.row("Kembali", formatRupiah(p.change), { indent: 2 });
    if (p.referenceNo) sheet.row("Ref", p.referenceNo, { indent: 2 });
  }
}

/** The values of the template variables for one receipt (template.ts lists them). */
export function receiptValues(doc: ReceiptDocument, opts: LayoutOptions): Record<string, string> {
  const placed = formatDateTime(doc.placedAt, opts.timeZone);
  const channel = doc.modeName || (CHANNELS[doc.channel] ?? doc.channel);
  const itemCount = doc.items.reduce((sum, item) => sum + item.qty, 0);
  return {
    merchant_name: doc.merchantName,
    store_name: doc.storeName && doc.storeName !== doc.merchantName ? doc.storeName : "",
    store_address: doc.address ?? "",
    store_phone: doc.phone ?? "",
    header_text: doc.headerText ?? "",
    tagline: doc.tagline ?? "",
    footer: doc.footer ?? "",
    order_no: doc.orderNo,
    queue_number: doc.queueNumber ?? "",
    buzzer: doc.buzzerNumber ? String(doc.buzzerNumber) : "",
    station: doc.stationName ?? "",
    datetime: placed,
    date_long: formatLongDateTime(doc.placedAt, opts.timeZone),
    date: placed.slice(0, 10),
    time: placed.slice(11),
    channel: doc.tableCode ? `${channel} · Meja ${doc.tableCode}` : channel,
    table: doc.tableCode ?? "",
    customer_name: doc.customerName ?? "",
    cashier: doc.cashier ?? "",
    item_count: itemCount ? formatQty(itemCount) : "",
    grand_total: formatRupiah(doc.grandTotal),
    instagram: doc.instagram ?? "",
    tiktok: doc.tiktok ?? "",
    whatsapp: doc.whatsapp ?? "",
    website: doc.website ?? "",
  };
}

const IMAGE_WIDTH = { small: 0.5, medium: 0.75, full: 1 } as const;
const QR_MODULE = { small: 4, medium: 6, large: 8 } as const;

/**
 * Lays a receipt out from its template (ADR-026), or from the default template when the document has
 * none. A reprint is marked just under the header: before the first divider, row or item list.
 */
function receipt(sheet: Sheet, doc: ReceiptDocument, opts: LayoutOptions) {
  const blocks: readonly ResolvedTemplateBlock[] =
    resolvedBlocks(doc.template) ?? DEFAULT_RECEIPT_TEMPLATE.filter((b): b is Exclude<typeof b, { type: "image" }> => b.type !== "image");
  const values = receiptValues(doc, opts);
  const hasPayments = blocks.some((b) => b.type === "payments");
  const hasOrderNo = usesOrderNo(blocks);
  const markAt = blocks.findIndex((b) => b.type === "divider" || b.type === "row" || b.type === "items");
  // The guest's answers (room, bed) go with the order details: before the divider that opens the item
  // list, or before the list itself. Every template has an item list.
  const itemsAt = blocks.findIndex((b) => b.type === "items");
  const dividerBefore = blocks.slice(0, Math.max(itemsAt, 0)).map((b) => b.type).lastIndexOf("divider");
  const answersAt = dividerBefore >= 0 ? dividerBefore : itemsAt;
  blocks.forEach((block, index) => {
    if (index === Math.max(markAt, 0)) {
      reprintMark(sheet, doc.reprint);
      if (doc.cancelled) sheet.text("*** DIBATALKAN ***", { align: "center", bold: true });
      // The order number cannot be left off the paper, even by a template saved before that rule.
      if (!hasOrderNo) sheet.text(`No ${doc.orderNo}`, { bold: true });
    }
    if (index === answersAt) for (const answer of doc.formAnswers ?? []) sheet.text(`${answer.label}: ${answer.value}`);
    switch (block.type) {
      case "image": {
        const raster = scaleRaster(block.raster, Math.min(dotsFor(opts.paperWidthMm), 384) * IMAGE_WIDTH[block.width]);
        sheet.image(raster.width, raster.height, raster.data);
        break;
      }
      case "text":
        for (const line of fillText(block.text, values)) sheet.text(line, { align: block.align, bold: block.bold, size: block.size });
        break;
      case "row": {
        const left = fillLine(block.left, values);
        const right = fillLine(block.right, values);
        if (left === null && right === null) break;
        if (!left?.trim() && !right?.trim()) break;
        sheet.row(left ?? "", right ?? "", { bold: block.bold, size: block.size });
        break;
      }
      case "divider":
        if (block.style === "blank") sheet.feed(1);
        else sheet.rule(block.style === "double" ? "=" : "-");
        break;
      case "items":
        receiptItems(sheet, doc.items, { size: block.size, showOptions: block.showOptions, showNotes: block.showNotes });
        if (doc.cancelled && doc.items.length === 0) sheet.text("Semua item dibatalkan");
        break;
      case "totals":
        sheet.row("Subtotal", formatRupiah(doc.subtotal));
        adjustments(sheet, doc.discounts, doc.charges);
        if (doc.roundingAmount) sheet.row("Pembulatan", formatRupiah(doc.roundingAmount));
        if (doc.cancelled) {
          // What it was sold for, then what it comes to now (QA round 1, review of #312).
          sheet.row("Total semula", formatRupiah(doc.grandTotal));
          sheet.row("TOTAL SETELAH BATAL", formatRupiah(0), { bold: true, size: block.totalSize });
          if (!hasPayments) cancelRefunds(sheet, doc);
          break;
        }
        sheet.row("TOTAL", formatRupiah(doc.grandTotal), { bold: true, size: block.totalSize });
        if (!hasPayments && doc.outstanding > 0) sheet.row("BELUM DIBAYAR", formatRupiah(doc.outstanding), { bold: true });
        break;
      case "payments":
        if (doc.payments.length) {
          sheet.rule();
          payments(sheet, doc.payments);
        }
        if (doc.cancelled) cancelRefunds(sheet, doc);
        if (doc.outstanding > 0) sheet.row("BELUM DIBAYAR", formatRupiah(doc.outstanding), { bold: true });
        break;
      case "marker": {
        const mark = mainMarkText(block.mark, { buzzer: values.buzzer, table: values.table, queue: values.queue_number });
        if (mark) sheet.text(mark, { align: "center", bold: true, size: "large" });
        break;
      }
      case "qr": {
        const data = fillText(block.data, values).join(" ").trim();
        if (data) sheet.qr(data, opts.paperWidthMm >= 80 ? QR_MODULE[block.size] + 1 : QR_MODULE[block.size]);
        break;
      }
    }
  });
  sheet.cut();
}

function kitchenItems(sheet: Sheet, items: readonly KitchenItem[], indent: number, size: TextSize) {
  for (const item of items) {
    const qty = indent === 0 || item.qty !== 1 ? `${formatQty(item.qty)} x ` : "";
    sheet.text(`${indent ? "+ " : ""}${qty}${item.name}`, { bold: indent === 0, size, indent });
    kitchenItems(sheet, item.options, indent + 2, "normal");
    if (item.note) sheet.text(`* ${item.note}`, { bold: true, indent: indent + 2 });
  }
}

function kitchenTicket(sheet: Sheet, doc: KitchenTicketDocument, opts: LayoutOptions) {
  sheet.text(doc.station.toUpperCase(), { align: "center", bold: true });
  reprintMark(sheet, doc.reprint);
  sheet.text(doc.queueNumber ?? doc.orderNo, { align: "center", bold: true, size: "large" });
  if (doc.queueNumber) sheet.text(doc.orderNo, { align: "center" });
  if (doc.buzzerNumber) sheet.text(`BUZZER ${doc.buzzerNumber}`, { align: "center", bold: true, size: "tall" });
  sheet.text(doc.tableCode ? `MEJA ${doc.tableCode}` : (doc.modeName || (CHANNELS[doc.channel] ?? doc.channel)).toUpperCase(), {
    align: "center",
    bold: true,
    size: "tall",
  });
  if (doc.customerName) sheet.text(doc.customerName, { align: "center" });
  // Where the order goes (room, bed): bold, so the runner reads it at a glance.
  for (const answer of doc.formAnswers ?? []) sheet.text(`${answer.label}: ${answer.value}`, { align: "center", bold: true });
  sheet.text(formatDateTime(doc.placedAt, opts.timeZone), { align: "center" });
  sheet.rule("=");
  kitchenItems(sheet, doc.items, 0, "tall");
  if (doc.orderNote) {
    sheet.rule();
    sheet.text(`Catatan: ${doc.orderNote}`, { bold: true });
  }
  sheet.rule("=");
  sheet.text(doc.station, { align: "center", size: "small" });
  sheet.text(formatLongDateTime(doc.placedAt, opts.timeZone), { align: "center", size: "small" });
  sheet.cut();
}

function voidTicket(sheet: Sheet, doc: VoidTicketDocument) {
  sheet.text("BATAL", { align: "center", bold: true, size: "large" });
  reprintMark(sheet, Boolean(doc.reprint));
  sheet.text(doc.tableCode ? `${doc.orderNo} · Meja ${doc.tableCode}` : doc.orderNo, { align: "center", bold: true });
  sheet.rule("=");
  kitchenItems(sheet, doc.items, 0, "tall");
  sheet.rule();
  sheet.text(`Alasan: ${doc.reason}`);
  sheet.text(`Oleh: ${doc.voidedBy}`);
  sheet.cut();
}

function tableChecker(sheet: Sheet, doc: TableCheckerDocument, opts: LayoutOptions) {
  sheet.text("TABLE CHECKER", { align: "center", bold: true });
  reprintMark(sheet, doc.reprint);
  sheet.text(`MEJA ${doc.tableCode}`, { align: "center", bold: true, size: "large" });
  sheet.text(doc.queueNumber ? `${doc.queueNumber} · ${doc.orderNo}` : doc.orderNo, { align: "center" });
  if (doc.customerName) sheet.text(doc.customerName, { align: "center" });
  sheet.text(formatDateTime(doc.placedAt, opts.timeZone), { align: "center" });
  sheet.rule("=");
  kitchenItems(sheet, doc.items, 0, "normal");
  if (doc.orderNote) {
    sheet.rule();
    sheet.text(`Catatan: ${doc.orderNote}`);
  }
  sheet.rule("=");
  sheet.cut();
}

function availabilityNotice(sheet: Sheet, doc: AvailabilityNoticeDocument, opts: LayoutOptions) {
  sheet.text(doc.available ? "TERSEDIA LAGI" : "HABIS", { align: "center", bold: true, size: "large" });
  sheet.rule("=");
  sheet.text(doc.dishName, { bold: true, size: "tall" });
  if (doc.channels) sheet.text(`Cara pesan: ${doc.channels.map((c) => CHANNELS[c] ?? c).join(", ")}`);
  sheet.text(doc.storeName);
  sheet.text(formatDateTime(doc.changedAt, opts.timeZone));
  sheet.text(`Oleh: ${doc.changedBy ?? "staf"} (${doc.via === "counter" ? "Counter" : "Studio"})`);
  sheet.cut();
}

function bill(sheet: Sheet, doc: BillDocument, opts: LayoutOptions) {
  storeHeader(sheet, doc);
  reprintMark(sheet, doc.reprint);
  sheet.text("BILL", { align: "center", bold: true, size: "tall" });
  sheet.rule();
  sheet.row(`Meja ${doc.tableCode}`, formatDateTime(doc.openedAt, opts.timeZone));
  if (doc.guestCount) sheet.text(`${doc.guestCount} tamu`);
  for (const order of doc.orders) {
    sheet.rule();
    sheet.text(order.orderNo, { bold: true });
    receiptItems(sheet, order.items);
    adjustments(sheet, order.discounts, order.charges);
  }
  sheet.rule();
  sheet.row("Subtotal", formatRupiah(doc.subtotal));
  if (doc.discountTotal) sheet.row("Diskon", formatRupiah(-doc.discountTotal));
  if (doc.chargeTotal) sheet.row("Pajak & layanan", formatRupiah(doc.chargeTotal));
  sheet.row("TOTAL", formatRupiah(doc.grandTotal), { bold: true, size: "tall" });
  if (doc.payments.length) {
    sheet.rule();
    payments(sheet, doc.payments);
    sheet.row("Sisa", formatRupiah(doc.outstanding), { bold: true });
  }
  sheet.rule();
  if (doc.footer) sheet.text(doc.footer, { align: "center" });
  sheet.cut();
}

function tableQr(sheet: Sheet, doc: TableQrDocument, opts: LayoutOptions) {
  sheet.text(doc.merchantName, { align: "center", bold: true, size: "tall" });
  if (doc.storeName && doc.storeName !== doc.merchantName) sheet.text(doc.storeName, { align: "center" });
  sheet.feed();
  sheet.text(`MEJA ${doc.tableCode}`, { align: "center", bold: true, size: "large" });
  if (doc.area) sheet.text(doc.area, { align: "center" });
  sheet.feed();
  sheet.qr(doc.url, opts.paperWidthMm >= 80 ? 8 : 6);
  sheet.feed();
  sheet.text("Scan untuk lihat menu dan pesan", { align: "center", bold: true });
  sheet.text(doc.url, { align: "center" });
  sheet.cut();
}

/** "BCA · EDC 1", or "Tanpa mesin" for card payments taken before the store listed its machines. */
export function edcTerminalLabel(t: { bank: string | null; name: string | null }): string {
  return t.bank && t.name ? `${t.bank} · ${t.name}` : "Tanpa mesin";
}

function shiftReport(sheet: Sheet, doc: ShiftReportDocument, opts: LayoutOptions) {
  const s = doc.shift;
  storeHeader(sheet, doc);
  reprintMark(sheet, doc.reprint);
  sheet.text(s.status === "closed" ? "LAPORAN TUTUP SHIFT" : "LAPORAN SHIFT (BERJALAN)", { align: "center", bold: true });
  sheet.rule();
  if (s.businessDate) sheet.row("Tanggal bisnis", s.businessDate.slice(0, 10));
  if (s.openedBy.name) sheet.row("Kasir", s.openedBy.name);
  sheet.row("Buka", formatDateTime(s.openedAt, opts.timeZone));
  if (s.closedAt) sheet.row("Tutup", formatDateTime(s.closedAt, opts.timeZone));
  sheet.rule();
  sheet.row("Kas awal", formatRupiah(s.openingCash));
  sheet.row("Tunai diterima", formatRupiah(s.cashSales));
  sheet.row("Kas masuk", formatRupiah(s.cashIn));
  sheet.row("Kas keluar", formatRupiah(-s.cashOut));
  // Cash given back from this drawer: without the row the paper did not add up to "Kas seharusnya" (QA round 1).
  if (s.cashRefunds) sheet.row("Uang dikembalikan", formatRupiah(-s.cashRefunds));
  sheet.row("Kas seharusnya", formatRupiah(s.expectedCash), { bold: true });
  if (s.countedCash !== null) sheet.row("Kas dihitung", formatRupiah(s.countedCash), { bold: true });
  if (s.cashDifference !== null) sheet.row("Selisih", formatRupiah(s.cashDifference), { bold: true });
  if (doc.salesInfo !== false) {
    sheet.rule();
    sheet.row("Pesanan", String(s.orderCount));
    if (s.cancelledOrderCount) sheet.row("Dibatalkan", String(s.cancelledOrderCount));
    // The day sheet's order, so the lines add up to bersih (#451). A job from before the breakdown has
    // no kotor; it still prints Diskon above bersih.
    if (s.grossSales !== undefined) sheet.row("Penjualan kotor", formatRupiah(s.grossSales));
    if (s.discountTotal) sheet.row("Diskon", formatRupiah(-s.discountTotal));
    if (s.chargeTotal) sheet.row("Pajak & biaya", formatRupiah(s.chargeTotal));
    if (s.roundingTotal) sheet.row("Pembulatan", formatRupiah(s.roundingTotal));
    sheet.row("Penjualan bersih", formatRupiah(s.salesTotal));
    if (s.payments.length) {
      sheet.rule();
      for (const p of s.payments) {
        sheet.row(`${p.name} (${p.count})`, formatRupiah(p.amount));
        // "dikembalikan" is money that left; what still waits in Studio is printed apart and not taken
        // off "bersih" (review of #312).
        if (p.refunded) sheet.row(`  dikembalikan`, formatRupiah(-p.refunded));
        if (p.refundPending) sheet.row(`  menunggu dikembalikan`, formatRupiah(p.refundPending));
        if (p.refunded) sheet.row(`  bersih`, formatRupiah(p.amount - p.refunded));
      }
    }
    if (s.edcTerminals?.length) {
      sheet.rule();
      sheet.text("EDC per mesin", { bold: true });
      for (const t of s.edcTerminals) sheet.row(`${edcTerminalLabel(t)} (${t.count})`, formatRupiah(t.amount));
    }
  }
  sheet.cut();
}

export function layoutDocument(doc: PrintDocument, opts: LayoutOptions): Block[] {
  const sheet = new Sheet(columnsFor(opts.paperWidthMm));
  switch (doc.kind) {
    case "receipt":
      receipt(sheet, doc, opts);
      break;
    case "kitchen_ticket":
      kitchenTicket(sheet, doc, opts);
      break;
    case "void_ticket":
      voidTicket(sheet, doc);
      break;
    case "bill":
      bill(sheet, doc, opts);
      break;
    case "table_qr":
      tableQr(sheet, doc, opts);
      break;
    case "shift_report":
      shiftReport(sheet, doc, opts);
      break;
    case "table_checker":
      tableChecker(sheet, doc, opts);
      break;
    case "availability_notice":
      availabilityNotice(sheet, doc, opts);
      break;
  }
  return sheet.blocks;
}

/** Plain-text rendering for previews and tests: large text is spaced out to show its double width. */
export function renderText(blocks: readonly Block[], paperWidthMm: number): string {
  const columns = columnsFor(paperWidthMm);
  const lines: string[] = [];
  for (const block of blocks) {
    if (block.type === "rule") lines.push(block.char.repeat(columns));
    else if (block.type === "feed") for (let i = 0; i < block.lines; i++) lines.push("");
    else if (block.type === "qr") lines.push(`[QR ${block.data}]`);
    else if (block.type === "cut") lines.push("~~ potong ~~");
    else if (block.type === "image") {
      const label = `[gambar ${block.width}x${block.height}]`;
      lines.push(" ".repeat(Math.max(Math.floor((columns - label.length) / 2), 0)) + label);
    }
    else {
      // Large text is double width: shown with a space after each character.
      const text = block.size === "large" ? block.text.split("").join(" ") : block.text;
      const pad = Math.max(columns - (block.size === "large" ? block.text.length * 2 : text.length), 0);
      const left = block.align === "center" ? Math.floor(pad / 2) : block.align === "right" ? pad : 0;
      lines.push((" ".repeat(left) + text).trimEnd());
    }
  }
  return lines.join("\n").replace(/\n+$/, "");
}
