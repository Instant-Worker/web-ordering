import type {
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
  TableQrDocument,
  VoidTicketDocument,
} from "./documents";

/*
 * Lays a print document out as fixed-width blocks for a thermal printer. The same blocks feed the
 * ESC/POS encoder (escpos.ts), printer SDKs that take structured input (Star in StarPRNT mode), and the
 * on-screen preview, so all of them show the same ticket.
 */

export type TextSize = "normal" | "tall" | "large";
export type Align = "left" | "center" | "right";

export type Block =
  | { type: "text"; text: string; align: Align; bold: boolean; size: TextSize }
  | { type: "rule"; char: "-" | "=" }
  | { type: "qr"; data: string; moduleSize: number }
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

  /** Columns available at a size: large text is double width. */
  width(size: TextSize) {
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

function reprintMark(sheet: Sheet, reprint: boolean) {
  if (reprint) sheet.text("*** CETAK ULANG ***", { align: "center", bold: true });
}

function receiptItems(sheet: Sheet, items: readonly ReceiptItem[]) {
  for (const item of items) {
    const qty = `${formatQty(item.qty)} x `;
    sheet.row(qty + item.name, formatRupiah(item.lineTotal), { hang: qty.length });
    optionLines(sheet, item.options, 2);
    if (item.note) sheet.text(`* ${item.note}`, { indent: 2 });
  }
}

function optionLines(sheet: Sheet, options: readonly ReceiptItem[], indent: number) {
  for (const option of options) {
    const qty = option.qty === 1 ? "" : `${formatQty(option.qty)} x `;
    sheet.row(`+ ${qty}${option.name}`, option.lineTotal ? formatRupiah(option.lineTotal) : "", { indent });
    optionLines(sheet, option.options, indent + 2);
    if (option.note) sheet.text(`* ${option.note}`, { indent: indent + 2 });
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

function receipt(sheet: Sheet, doc: ReceiptDocument, opts: LayoutOptions) {
  storeHeader(sheet, doc);
  reprintMark(sheet, doc.reprint);
  sheet.rule();
  sheet.row(`No ${doc.orderNo}`, formatDateTime(doc.placedAt, opts.timeZone));
  if (doc.queueNumber) sheet.text(`Antrean ${doc.queueNumber}`, { bold: true, size: "tall" });
  sheet.text(doc.tableCode ? `${CHANNELS[doc.channel] ?? doc.channel} · Meja ${doc.tableCode}` : (CHANNELS[doc.channel] ?? doc.channel));
  if (doc.customerName) sheet.text(`Nama: ${doc.customerName}`);
  if (doc.cashier) sheet.text(`Kasir: ${doc.cashier}`);
  sheet.rule();
  receiptItems(sheet, doc.items);
  sheet.rule();
  sheet.row("Subtotal", formatRupiah(doc.subtotal));
  adjustments(sheet, doc.discounts, doc.charges);
  if (doc.roundingAmount) sheet.row("Pembulatan", formatRupiah(doc.roundingAmount));
  sheet.row("TOTAL", formatRupiah(doc.grandTotal), { bold: true, size: "tall" });
  if (doc.payments.length) {
    sheet.rule();
    payments(sheet, doc.payments);
  }
  if (doc.outstanding > 0) sheet.row("BELUM DIBAYAR", formatRupiah(doc.outstanding), { bold: true });
  sheet.rule();
  if (doc.instagram) sheet.text(`IG @${doc.instagram}`, { align: "center" });
  if (doc.footer) sheet.text(doc.footer, { align: "center" });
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
  sheet.text(doc.tableCode ? `MEJA ${doc.tableCode}` : (CHANNELS[doc.channel] ?? doc.channel).toUpperCase(), {
    align: "center",
    bold: true,
    size: "tall",
  });
  if (doc.customerName) sheet.text(doc.customerName, { align: "center" });
  sheet.text(formatDateTime(doc.placedAt, opts.timeZone), { align: "center" });
  sheet.rule("=");
  kitchenItems(sheet, doc.items, 0, "tall");
  if (doc.orderNote) {
    sheet.rule();
    sheet.text(`Catatan: ${doc.orderNote}`, { bold: true });
  }
  sheet.rule("=");
  sheet.cut();
}

function voidTicket(sheet: Sheet, doc: VoidTicketDocument) {
  sheet.text("BATAL", { align: "center", bold: true, size: "large" });
  sheet.text(doc.tableCode ? `${doc.orderNo} · Meja ${doc.tableCode}` : doc.orderNo, { align: "center", bold: true });
  sheet.rule("=");
  kitchenItems(sheet, doc.items, 0, "tall");
  sheet.rule();
  sheet.text(`Alasan: ${doc.reason}`);
  sheet.text(`Oleh: ${doc.voidedBy}`);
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
  sheet.row("Penjualan tunai", formatRupiah(s.cashSales));
  sheet.row("Kas masuk", formatRupiah(s.cashIn));
  sheet.row("Kas keluar", formatRupiah(-s.cashOut));
  sheet.row("Kas seharusnya", formatRupiah(s.expectedCash), { bold: true });
  if (s.countedCash !== null) sheet.row("Kas dihitung", formatRupiah(s.countedCash), { bold: true });
  if (s.cashDifference !== null) sheet.row("Selisih", formatRupiah(s.cashDifference), { bold: true });
  sheet.rule();
  sheet.row("Pesanan", String(s.orderCount));
  if (s.cancelledOrderCount) sheet.row("Dibatalkan", String(s.cancelledOrderCount));
  sheet.row("Penjualan", formatRupiah(s.salesTotal));
  if (s.discountTotal) sheet.row("Diskon", formatRupiah(-s.discountTotal));
  if (s.payments.length) {
    sheet.rule();
    for (const p of s.payments) sheet.row(`${p.name} (${p.count})`, formatRupiah(p.amount));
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
