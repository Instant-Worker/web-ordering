import { describe, expect, it } from "vitest";
import {
  buildPrintRequest,
  isDriverConnection,
  opensDrawer,
  printThroughShell,
  type NativePrintOutcome,
  type ServanaCounterNative,
} from "@/lib/printing/bridge";
import type {
  AvailabilityNoticeDocument,
  BillDocument,
  KitchenTicketDocument,
  TableCheckerDocument, ReceiptDocument, ShiftReportDocument, TableQrDocument, VoidTicketDocument } from "@/lib/printing/documents";
import { drawerKick, encodeEscPos, toBase64, toPrinterText } from "@/lib/printing/escpos";
import { columnsFor, formatDateTime, formatRupiah, layoutDocument, renderText, wrap } from "@/lib/printing/layout";

const header = {
  merchantName: "Nostro Cafe",
  storeName: "Nostro Cafe Kemang",
  address: "Jl. Kemang Raya No. 10, Jakarta Selatan",
  phone: "021-7190000",
  footer: "Terima kasih sudah mampir!",
};

const receipt: ReceiptDocument = {
  kind: "receipt",
  ...header,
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
      lineTotal: 88_000,
      note: "Es sedikit",
      options: [
        {
          qty: 2,
          name: "Oat milk",
          unitPrice: 5_000,
          lineTotal: 10_000,
          note: null,
          options: [{ qty: 2, name: "Extra oat", unitPrice: 3_000, lineTotal: 6_000, note: null, options: [] }],
        },
        { qty: 2, name: "Gula aren", unitPrice: 0, lineTotal: 0, note: null, options: [] },
      ],
    },
    { qty: 1, name: "Croissant Almond Panggang Mentega Prancis", unitPrice: 30_000, lineTotal: 30_000, note: null, options: [] },
  ],
  subtotal: 118_000,
  discounts: [],
  charges: [{ name: "PB1 10%", amount: 11_800, isInclusive: false }],
  roundingAmount: 0,
  grandTotal: 129_800,
  payments: [{ method: "Tunai", amount: 129_800, tendered: 150_000, change: 20_200, referenceNo: null }],
  paidTotal: 129_800,
  outstanding: 0,
};

describe("formatting", () => {
  it("formats integer rupiah with dot thousands", () => {
    expect(formatRupiah(0)).toBe("0");
    expect(formatRupiah(950)).toBe("950");
    expect(formatRupiah(129_800)).toBe("129.800");
    expect(formatRupiah(12_345_678)).toBe("12.345.678");
    expect(formatRupiah(-2_000)).toBe("-2.000");
    expect(() => formatRupiah(1.5)).toThrow();
  });

  it("prints times in the store time zone", () => {
    expect(formatDateTime("2026-09-26T06:05:00.000Z", "Asia/Jakarta")).toBe("26/09/2026 13:05");
    expect(formatDateTime("2026-09-26T16:30:00.000Z", "Asia/Jakarta")).toBe("26/09/2026 23:30");
    expect(formatDateTime("2026-09-26T16:30:00.000Z", "Asia/Makassar")).toBe("27/09/2026 00:30");
    expect(formatDateTime(null, "Asia/Jakarta")).toBe("");
  });

  it("wraps at spaces and splits words longer than a line", () => {
    expect(wrap("Croissant Almond Panggang", 12)).toEqual(["Croissant", "Almond", "Panggang"]);
    expect(wrap("ABCDEFGHIJ", 4)).toEqual(["ABCD", "EFGH", "IJ"]);
    expect(wrap("", 10)).toEqual([""]);
    expect(wrap("baris satu\nbaris dua", 20)).toEqual(["baris satu", "baris dua"]);
  });

  it("uses 32 columns on 58 mm paper and 48 on 80 mm", () => {
    expect(columnsFor(58)).toBe(32);
    expect(columnsFor(80)).toBe(48);
  });
});

describe("layout", () => {
  it("lays out a paid takeaway receipt on 58 mm paper", () => {
    const text = renderText(layoutDocument(receipt, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(text).toMatchInlineSnapshot(`
      "     N o s t r o   C a f e
             Nostro Cafe Kemang
      Jl. Kemang Raya No. 10, Jakarta
                  Selatan
                021-7190000
      --------------------------------
      No A001         26/09/2026 13:05
      Bawa pulang
      Nama: Sari
      Kasir: Rina
      --------------------------------
      2 x Kopi Susu Nostro      88.000
        + 2 x Oat milk          10.000
          + 2 x Extra oat        6.000
        + 2 x Gula aren
        * Es sedikit
      1 x Croissant Almond      30.000
          Panggang Mentega
          Prancis
      --------------------------------
      Subtotal                 118.000
      PB1 10%                   11.800
      TOTAL                    129.800
      --------------------------------
      Tunai                    129.800
        Diterima               150.000
        Kembali                 20.200
      --------------------------------
         Terima kasih sudah mampir!



      ~~ potong ~~"
    `);
  });

  it("keeps every line within the paper width at both sizes", () => {
    for (const width of [58, 80] as const) {
      const blocks = layoutDocument(receipt, { paperWidthMm: width, timeZone: "Asia/Jakarta" });
      for (const block of blocks) {
        if (block.type !== "text") continue;
        const limit = block.size === "large" ? columnsFor(width) / 2 : columnsFor(width);
        expect(block.text.length, block.text).toBeLessThanOrEqual(limit);
      }
    }
  });

  it("marks reprints, unpaid balances and inclusive tax", () => {
    const text = renderText(
      layoutDocument(
        {
          ...receipt,
          reprint: true,
          charges: [{ name: "PPN 11%", amount: 11_694, isInclusive: true }],
          payments: [],
          paidTotal: 0,
          outstanding: 129_800,
          discounts: [{ name: "Pelanggan tetap", amount: 5_000 }],
          roundingAmount: -94,
        },
        { paperWidthMm: 80, timeZone: "Asia/Jakarta" },
      ),
      80,
    );
    expect(text).toContain("*** CETAK ULANG ***");
    expect(text).toMatch(/Pelanggan tetap\s+-5\.000/);
    expect(text).toMatch(/PPN 11% \(termasuk\)\s+11\.694/);
    expect(text).toMatch(/Pembulatan\s+-94/);
    expect(text).toMatch(/BELUM DIBAYAR\s+129\.800/);
  });

  it("marks a reprinted void ticket as a copy, and prints older void tickets without the flag as they were", () => {
    const voidTicket: VoidTicketDocument = {
      kind: "void_ticket",
      reprint: true,
      orderNo: "A002",
      tableCode: "3",
      reason: "Salah input",
      voidedBy: "Rina",
      items: [{ qty: 1, name: "Rice", note: null, options: [] }],
    };
    const text = (doc: VoidTicketDocument) => renderText(layoutDocument(doc, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(text(voidTicket)).toContain("*** CETAK ULANG ***");
    expect(text({ ...voidTicket, reprint: false })).not.toContain("CETAK ULANG");
    const legacy: VoidTicketDocument = { ...voidTicket };
    delete legacy.reprint;
    expect(text(legacy)).not.toContain("CETAK ULANG");
  });

  it("prints a kitchen ticket with option quantities per unit and big dish names", () => {
    const ticket: KitchenTicketDocument = {
      kind: "kitchen_ticket",
      station: "Bar",
      reprint: false,
      orderNo: "A002",
      queueNumber: null,
      channel: "dine_in",
      tableCode: "T3",
      customerName: null,
      placedAt: "2026-09-26T06:05:00.000Z",
      orderNote: "Alergi kacang",
      items: [
        {
          qty: 2,
          name: "Kopi Susu Nostro",
          note: "Es sedikit",
          options: [{ qty: 1, name: "Oat milk", note: null, options: [{ qty: 2, name: "Extra shot", note: null, options: [] }] }],
        },
      ],
    };
    const blocks = layoutDocument(ticket, { paperWidthMm: 58, timeZone: "Asia/Jakarta" });
    expect(renderText(blocks, 58)).toMatchInlineSnapshot(`
      "              BAR
                  A 0 0 2
                  MEJA T3
              26/09/2026 13:05
      ================================
      2 x Kopi Susu Nostro
        + Oat milk
          + 2 x Extra shot
        * Es sedikit
      --------------------------------
      Catatan: Alergi kacang
      ================================



      ~~ potong ~~"
    `);
    expect(blocks.find((b) => b.type === "text" && b.text === "2 x Kopi Susu Nostro")).toMatchObject({ size: "tall", bold: true });
  });

  it("names the order mode and prints the guest's answers in bold on a kitchen ticket", () => {
    const ticket: KitchenTicketDocument = {
      kind: "kitchen_ticket",
      station: "Dapur",
      reprint: false,
      orderNo: "RSP-014",
      queueNumber: null,
      channel: "takeaway",
      tableCode: null,
      customerName: "Bu Rina",
      modeName: "Room Service",
      formAnswers: [
        { label: "Nomor kamar", value: "1205" },
        { label: "Nomor bed", value: "B" },
      ],
      placedAt: "2026-09-26T06:05:00.000Z",
      orderNote: null,
      items: [{ qty: 1, name: "Nasi Goreng Nostro", note: null, options: [] }],
    };
    const blocks = layoutDocument(ticket, { paperWidthMm: 58, timeZone: "Asia/Jakarta" });
    expect(renderText(blocks, 58)).toMatchInlineSnapshot(`
      "             DAPUR
               R S P - 0 1 4
                ROOM SERVICE
                  Bu Rina
             Nomor kamar: 1205
                Nomor bed: B
              26/09/2026 13:05
      ================================
      1 x Nasi Goreng Nostro
      ================================



      ~~ potong ~~"
    `);
    expect(blocks.find((b) => b.type === "text" && b.text === "Nomor kamar: 1205")).toMatchObject({ bold: true });
    // A ticket queued before forms existed prints as before.
    const older: KitchenTicketDocument = { ...ticket, modeName: undefined, formAnswers: undefined };
    expect(renderText(layoutDocument(older, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58)).toContain("BAWA PULANG");
  });

  it("says on a kitchen ticket that the order came from Kak Servi, and prints nothing extra otherwise (ROB-10)", () => {
    const base: KitchenTicketDocument = {
      kind: "kitchen_ticket",
      station: "Dapur",
      reprint: false,
      orderNo: "A010",
      queueNumber: null,
      channel: "takeaway",
      tableCode: null,
      customerName: null,
      placedAt: "2026-09-26T06:05:00.000Z",
      orderNote: null,
      items: [{ qty: 1, name: "Nasi Goreng Nostro", note: null, options: [] }],
    };
    const opts = { paperWidthMm: 58 as const, timeZone: "Asia/Jakarta" };
    const marked = layoutDocument({ ...base, viaKakServi: true }, opts);
    expect(renderText(marked, 58)).toContain("DARI KAK SERVI");
    expect(marked.find((b) => b.type === "text" && b.text === "DARI KAK SERVI")).toMatchObject({ bold: true });
    expect(renderText(layoutDocument(base, opts), 58)).not.toContain("KAK SERVI");
  });

  it("prints the order mode and the guest's answers with the order details on a receipt", () => {
    const doc: ReceiptDocument = { ...receipt, modeName: "Room Service", formAnswers: [{ label: "Nomor kamar", value: "1205" }] };
    const text = renderText(layoutDocument(doc, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(text).toContain("Room Service\nNama: Sari\nKasir: Rina\nNomor kamar: 1205\n------");
    expect(renderText(layoutDocument(receipt, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58)).not.toContain("Nomor kamar");
  });

  it("prints a Table Checker with the table, the order and every line, without prices (#122)", () => {
    const doc: TableCheckerDocument = {
      kind: "table_checker",
      reprint: false,
      orderNo: "A002",
      queueNumber: "Q12",
      tableCode: "T3",
      customerName: "Sari",
      placedAt: "2026-09-26T06:05:00.000Z",
      orderNote: "Alergi kacang",
      items: [
        { qty: 2, name: "Kopi Susu Nostro", note: "Es sedikit", options: [{ qty: 1, name: "Oat milk", note: null, options: [] }] },
        { qty: 1, name: "Croissant", note: null, options: [] },
      ],
    };
    const text = renderText(layoutDocument(doc, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(text).toContain("TABLE CHECKER");
    expect(text).toContain("M E J A   T 3");
    expect(text).toContain("Q12 · A002");
    expect(text).toContain("Sari");
    expect(text).toContain("26/09/2026 13:05");
    expect(text).toMatch(/^2 x Kopi Susu Nostro$/m);
    expect(text).toMatch(/^ {2}\+ Oat milk$/m);
    expect(text).toMatch(/^ {2}\* Es sedikit$/m);
    expect(text).toMatch(/^1 x Croissant$/m);
    expect(text).toContain("Catatan: Alergi kacang");
    expect(text).not.toMatch(/\d\.\d{3}|Rp|Total/);
    expect(text).not.toContain("CETAK ULANG");

    const copy = renderText(layoutDocument({ ...doc, reprint: true, queueNumber: null, customerName: null, orderNote: null }, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(copy).toContain("*** CETAK ULANG ***");
    expect(copy).not.toContain("Catatan");
    expect(copy).not.toContain("Q12");
  });

  it("prints a sold-out notice and a back-in-stock notice with the dish, store, time and who changed it (#122)", () => {
    const doc: AvailabilityNoticeDocument = {
      kind: "availability_notice",
      available: false,
      dishName: "Kopi Susu Nostro",
      storeName: "Nostro Cafe Kemang",
      channels: null,
      changedAt: "2026-09-26T06:05:00.000Z",
      changedBy: "Rina",
      via: "counter",
    };
    const opts = { paperWidthMm: 58 as const, timeZone: "Asia/Jakarta" };
    const soldOut = renderText(layoutDocument(doc, opts), 58);
    expect(soldOut).toContain("H A B I S");
    expect(soldOut).toContain("Kopi Susu Nostro");
    expect(soldOut).toContain("Nostro Cafe Kemang");
    expect(soldOut).toContain("26/09/2026 13:05");
    expect(soldOut).toContain("Oleh: Rina (Counter)");
    expect(soldOut).not.toContain("Cara pesan");

    const back = renderText(layoutDocument({ ...doc, available: true, channels: ["dine_in"], changedBy: null, via: "studio" }, opts), 58);
    expect(back).toContain("T E R S E D I A   L A G I");
    expect(back).not.toContain("H A B I S");
    expect(back).toMatch(/^Cara pesan: \S.*$/m);
    expect(back).toContain("Oleh: staf (Studio)");
  });

  it("puts the Servana Order link in a QR code on a table card", () => {
    const doc: TableQrDocument = { kind: "table_qr", ...header, tableCode: "T1", area: "Teras", url: "https://order.servana.id/nostro/t/abc123" };
    const blocks = layoutDocument(doc, { paperWidthMm: 80, timeZone: "Asia/Jakarta" });
    expect(blocks).toContainEqual({ type: "qr", data: doc.url, moduleSize: 8 });
    expect(renderText(blocks, 80)).toContain("M E J A   T 1");
  });

  it("marks a reprinted cancelled receipt and adds up its money: total semula, Rp0 after the cancel, what went back (review of #312)", () => {
    const doc: ReceiptDocument = {
      ...receipt,
      reprint: true,
      items: [],
      cancelled: true,
      refunds: [
        { method: "Tunai", amount: 29_800, pending: false },
        { method: "Kartu debit (EDC)", amount: 100_000, pending: true },
      ],
    };
    const text = renderText(layoutDocument(doc, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(text).toContain("*** DIBATALKAN ***");
    expect(text).toContain("Semua item dibatalkan");
    expect(text).toMatch(/Total semula\s+129\.800/);
    expect(text).toMatch(/TOTAL SETELAH BATAL\s+0/);
    expect(text).toMatch(/Dikembalikan\s+-29\.800\n\s*Tunai/);
    expect(text).toMatch(/Menunggu dikembalikan\s+100\.000\n\s*Kartu debit \(EDC\)/);
    expect(text).not.toMatch(/^TOTAL\s+129\.800/m);
    // A live order prints as before.
    expect(renderText(layoutDocument(receipt, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58)).not.toContain("DIBATALKAN");
  });

  it("shows the cash count on a closed shift report", () => {
    const doc: ShiftReportDocument = {
      kind: "shift_report",
      ...header,
      reprint: false,
      shift: {
        businessDate: "2026-09-26",
        openedBy: { name: "Rina" },
        openedAt: "2026-09-26T01:00:00.000Z",
        closedAt: "2026-09-26T10:00:00.000Z",
        status: "closed",
        openingCash: 200_000,
        cashSales: 198_700,
        cashIn: 50_000,
        cashOut: 70_000,
        expectedCash: 378_700,
        countedCash: 378_000,
        cashDifference: -700,
        orderCount: 4,
        cancelledOrderCount: 1,
        salesTotal: 243_700,
        discountTotal: 5_000,
        payments: [
          { name: "Tunai", count: 3, amount: 198_700 },
          { name: "EDC Debit", count: 1, amount: 45_000 },
        ],
      },
    };
    const text = renderText(layoutDocument(doc, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(text).toContain("LAPORAN TUTUP SHIFT");
    expect(text).toMatch(/Tanggal bisnis\s+2026-09-26/);
    expect(text).toMatch(/Kas seharusnya\s+378\.700/);
    expect(text).toMatch(/Kas dihitung\s+378\.000/);
    expect(text).toMatch(/Selisih\s+-700/);
    expect(text).toMatch(/EDC Debit \(1\)\s+45\.000/);
    expect(text).toMatch(/Penjualan bersih\s+243\.700/);

    // The store prints the cash count only (Studio, #122): the drawer section stays, the sales go.
    const cashOnly = renderText(layoutDocument({ ...doc, salesInfo: false }, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(cashOnly).toMatch(/Tunai diterima\s+198\.700/);
    expect(cashOnly).toMatch(/Kas seharusnya\s+378\.700/);
    expect(cashOnly).toMatch(/Selisih\s+-700/);
    expect(cashOnly).not.toMatch(/Pesanan|Dibatalkan|Diskon|EDC Debit|Tunai \(3\)|^Penjualan bersih/m);
    expect(renderText(layoutDocument({ ...doc, salesInfo: true }, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58)).toBe(text);
  });

  it("prints the shift's sales as the day sheet does: kotor, diskon, pajak & biaya, pembulatan, then bersih (#451)", () => {
    const doc: ShiftReportDocument = {
      kind: "shift_report",
      ...header,
      reprint: false,
      shift: {
        businessDate: "2026-10-19",
        openedBy: { name: "Rina" },
        openedAt: "2026-10-19T01:00:00.000Z",
        closedAt: null,
        status: "open",
        openingCash: 0,
        cashSales: 50_000,
        cashIn: 0,
        cashOut: 0,
        expectedCash: 50_000,
        countedCash: null,
        cashDifference: null,
        orderCount: 1,
        cancelledOrderCount: 0,
        grossSales: 50_000,
        discountTotal: 5_000,
        chargeTotal: 4_950,
        roundingTotal: 50,
        salesTotal: 50_000,
        payments: [{ name: "Tunai", count: 1, amount: 50_000 }],
      },
    };
    const text = renderText(layoutDocument(doc, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(text).toMatch(/Penjualan kotor\s+50\.000\nDiskon\s+-5\.000\nPajak & biaya\s+4\.950\nPembulatan\s+50\nPenjualan bersih\s+50\.000/);

    // Lines that are zero are left out; a job from before the breakdown still prints Diskon above bersih.
    const plain = renderText(layoutDocument({ ...doc, shift: { ...doc.shift, discountTotal: 0, chargeTotal: 0, roundingTotal: 0 } }, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(plain).toMatch(/Penjualan kotor\s+50\.000\nPenjualan bersih\s+50\.000/);
    const older = { ...doc.shift, grossSales: undefined, chargeTotal: undefined, roundingTotal: undefined };
    const old = renderText(layoutDocument({ ...doc, shift: older }, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(old).toMatch(/Diskon\s+-5\.000\nPenjualan bersih\s+50\.000/);
    expect(old).not.toContain("Penjualan kotor");
  });

  it("adds up on paper after cash went back: received, refunded and expected, gross and net labelled (QA round 1)", () => {
    // QA's shift: four cash payments took Rp122.000; Rp6.000 and Rp26.000 went back for A002, which
    // was then cancelled. Three orders remain at Rp90.000, and the drawer holds 200.000 + 122.000 - 32.000.
    const doc: ShiftReportDocument = {
      kind: "shift_report",
      ...header,
      reprint: false,
      shift: {
        businessDate: "2026-10-17",
        openedBy: { name: "Kasir QA Prod" },
        openedAt: "2026-10-17T01:00:00.000Z",
        closedAt: null,
        status: "open",
        openingCash: 200_000,
        cashSales: 122_000,
        cashIn: 0,
        cashOut: 0,
        cashRefunds: 32_000,
        expectedCash: 290_000,
        countedCash: null,
        cashDifference: null,
        orderCount: 3,
        cancelledOrderCount: 1,
        salesTotal: 90_000,
        discountTotal: 0,
        payments: [{ name: "Tunai", count: 4, amount: 122_000, refunded: 32_000 }],
      },
    };
    const text = renderText(layoutDocument(doc, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);
    expect(text).toMatch(/Tunai diterima\s+122\.000/);
    expect(text).toMatch(/Uang dikembalikan\s+-32\.000/);
    expect(text).toMatch(/Kas seharusnya\s+290\.000/);
    expect(text).toMatch(/Penjualan bersih\s+90\.000/);
    expect(text).toMatch(/Tunai \(4\)\s+122\.000/);
    expect(text).toMatch(/dikembalikan\s+-32\.000\n\s*bersih\s+90\.000/);

    // A card refund still waiting in Studio prints apart and stays in "bersih" (review of #312).
    const card = renderText(
      layoutDocument(
        { ...doc, shift: { ...doc.shift, payments: [{ name: "Kartu debit (EDC)", count: 1, amount: 60_000, refunded: 0, refundPending: 60_000 }] } },
        { paperWidthMm: 58, timeZone: "Asia/Jakarta" },
      ),
      58,
    );
    expect(card).toMatch(/menunggu dikembalikan\s+60\.000/);
    expect(card).not.toMatch(/^\s*dikembalikan/m);
    expect(card).not.toMatch(/^\s*bersih/m);
  });
});

describe("ESC/POS", () => {
  const bytes = (data: Uint8Array) => Array.from(data);
  const indexOf = (haystack: number[], needle: number[]) =>
    haystack.findIndex((_, i) => needle.every((b, j) => haystack[i + j] === b));

  it("sends printable ASCII only", () => {
    expect(toPrinterText("Crème brûlée · Café")).toBe("Creme brulee - Cafe");
    expect(toPrinterText("“Es” – 2×")).toBe('"Es" - 2x');
    expect(toPrinterText("Nasi 🍚")).toBe("Nasi ?");
  });

  it("initialises, styles text, cuts and kicks the drawer", () => {
    const blocks = layoutDocument(receipt, { paperWidthMm: 58, timeZone: "Asia/Jakarta" });
    const out = bytes(encodeEscPos(blocks, { paperWidthMm: 58, openDrawer: true }));
    expect(out.slice(0, 2)).toEqual([0x1b, 0x40]);
    // Merchant name: centred, bold, Font A, double width and height.
    const title = indexOf(out, [0x1b, 0x61, 1, 0x1b, 0x45, 1, 0x1b, 0x4d, 0, 0x1d, 0x21, 0x11]);
    expect(title).toBeGreaterThan(0);
    expect(String.fromCharCode(...out.slice(title + 12, title + 12 + 11))).toBe("Nostro Cafe");
    expect(indexOf(out, [0x1d, 0x56, 0x42, 0x00])).toBeGreaterThan(title);
    expect(out.slice(-5)).toEqual([0x1b, 0x70, 0x00, 0x19, 0xfa]);
    expect(out.every((b) => b >= 0 && b <= 255)).toBe(true);
  });

  it("leaves out the cut and the drawer when asked", () => {
    const blocks = layoutDocument(receipt, { paperWidthMm: 58, timeZone: "Asia/Jakarta" });
    const out = bytes(encodeEscPos(blocks, { paperWidthMm: 58, cut: false }));
    expect(indexOf(out, [0x1d, 0x56, 0x42, 0x00])).toBe(-1);
    expect(indexOf(out, [0x1b, 0x70])).toBe(-1);
  });

  it("encodes a QR code with its length in the store command", () => {
    const url = "https://order.servana.id/nostro/t/abc123";
    const out = bytes(encodeEscPos([{ type: "qr", data: url, moduleSize: 6 }], { paperWidthMm: 80 }));
    const store = indexOf(out, [0x1d, 0x28, 0x6b, url.length + 3, 0x00, 0x31, 0x50, 0x30]);
    expect(store).toBeGreaterThan(0);
    expect(String.fromCharCode(...out.slice(store + 8, store + 8 + url.length))).toBe(url);
    expect(indexOf(out, [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 6])).toBeGreaterThan(0);
    expect(indexOf(out, [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30])).toBeGreaterThan(store);
  });

  it("round-trips bytes through base64", () => {
    const data = Uint8Array.from({ length: 70_000 }, (_, i) => i % 256);
    expect(Uint8Array.from(Buffer.from(toBase64(data), "base64"))).toEqual(data);
    expect(bytes(drawerKick())).toEqual([0x1b, 0x40, 0x1b, 0x70, 0x00, 0x19, 0xfa]);
  });
});

describe("native bridge", () => {
  const target = { driver: "sunmi" as const, connection: "sunmi_builtin" as const, address: null, paperWidthMm: 58 as const };

  it("matches drivers to the connections their SDK supports", () => {
    expect(isDriverConnection("sunmi", "sunmi_builtin")).toBe(true);
    expect(isDriverConnection("sunmi", "bluetooth")).toBe(false);
    expect(isDriverConnection("escpos", "lan")).toBe(true);
    expect(isDriverConnection("escpos", "imin_builtin")).toBe(false);
    expect(isDriverConnection("epson", "usb")).toBe(true);
  });

  it("builds one request with bytes and blocks and clamps copies", () => {
    const request = buildPrintRequest(receipt, target, { copies: 9, timeZone: "Asia/Jakarta", openDrawer: true });
    expect(request.copies).toBe(5);
    expect(request.openDrawer).toBe(true);
    expect(request.blocks[0]).toMatchObject({ type: "text", text: "Nostro Cafe", size: "large" });
    const raw = Buffer.from(request.escpos, "base64");
    expect(Array.from(raw.subarray(-5))).toEqual([0x1b, 0x70, 0x00, 0x19, 0xfa]);
    expect(buildPrintRequest(receipt, target, { copies: 0, timeZone: "Asia/Jakarta" }).copies).toBe(1);
  });

  it("opens the drawer only for a first cash receipt", () => {
    expect(opensDrawer(receipt, ["Tunai"])).toBe(true);
    expect(opensDrawer({ ...receipt, reprint: true }, ["Tunai"])).toBe(false);
    expect(opensDrawer({ ...receipt, payments: [{ ...receipt.payments[0], method: "EDC Debit" }] }, ["Tunai"])).toBe(false);
  });

  it("opens the drawer for a table bill paid in cash, not for one printed before payment", () => {
    const bill: BillDocument = {
      kind: "bill",
      ...header,
      reprint: false,
      tableCode: "2",
      guestCount: null,
      openedAt: null,
      orders: [],
      subtotal: 120_000,
      discountTotal: 0,
      chargeTotal: 0,
      grandTotal: 120_000,
      payments: [{ method: "Tunai", amount: 120_000, tendered: 120_000, change: 0, referenceNo: null }],
      paidTotal: 120_000,
      outstanding: 0,
    };
    expect(opensDrawer(bill, ["Tunai"])).toBe(true);
    expect(opensDrawer({ ...bill, payments: [], paidTotal: 0, outstanding: 120_000 }, ["Tunai"])).toBe(false);
    expect(opensDrawer({ ...bill, paidTotal: 60_000, outstanding: 60_000 }, ["Tunai"])).toBe(false);
    expect(opensDrawer({ ...bill, reprint: true }, ["Tunai"])).toBe(false);
  });

  it("treats anything but a clear answer from the shell as uncertain", async () => {
    const request = buildPrintRequest(receipt, target, { copies: 1, timeZone: "Asia/Jakarta" });
    const bridge = (print: ServanaCounterNative["print"]) => ({ print }) as ServanaCounterNative;
    expect(await printThroughShell(null, request)).toMatchObject({ outcome: "failed", code: "unsupported" });
    expect(await printThroughShell(bridge(async () => ({ outcome: "printed", warnings: ["paper_near_end"] })), request)).toEqual({
      outcome: "printed",
      warnings: ["paper_near_end"],
    });
    expect(await printThroughShell(bridge(async () => ({ outcome: "failed", code: "paper_out", detail: "EPOS2 CODE_ERR_EMPTY" })), request)).toEqual({
      outcome: "failed",
      code: "paper_out",
      detail: "EPOS2 CODE_ERR_EMPTY",
    });
    // A code the web app does not know yet still reaches the screen, as a general failure.
    expect(
      await printThroughShell(bridge(async () => ({ outcome: "failed", code: "laser_jam", detail: "" }) as unknown as NativePrintOutcome), request),
    ).toMatchObject({ outcome: "failed", code: "unknown" });
    expect(await printThroughShell(bridge(async () => undefined as unknown as NativePrintOutcome), request)).toMatchObject({
      outcome: "uncertain",
      code: "bad_response",
    });
    expect(
      await printThroughShell(
        bridge(async () => {
          throw new Error("bridge crashed");
        }),
        request,
      ),
    ).toEqual({ outcome: "uncertain", code: "unknown", detail: "bridge crashed" });
  });
});
