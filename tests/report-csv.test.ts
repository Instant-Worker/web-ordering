import { describe, expect, it } from "vitest";
import { CSV_BOM, csvField, csvLine, csvResponse } from "@/server/reports/csv";
import { orderCsvLines, salesCsvLines } from "@/server/reports/export";
import { REFUND_RULE, SALES_RULE, todayOrdersText } from "@/lib/reports/labels";
import type { OrderRow } from "@/server/reports/orders";
import { addDays, containsPattern, filterQuery, parseOrderFilter, parsePage, parseReportFilter } from "@/server/reports/filters";

const STORE = "6f1c2b0e-8a43-4c55-9d7e-2b6f0f7a9d10";

describe("CSV fields", () => {
  it("leaves plain values and integer rupiah alone", () => {
    expect(csvLine(["NOSTRO-0012", 58000, null, undefined, "Bawa pulang"])).toBe("NOSTRO-0012,58000,,,Bawa pulang\r\n");
  });

  it("quotes commas, quotes and line breaks", () => {
    expect(csvField('Kopi Susu, "Large"')).toBe('"Kopi Susu, ""Large"""');
    expect(csvField("Meja 4\nsamping jendela")).toBe('"Meja 4\nsamping jendela"');
    expect(csvField("a\rb")).toBe('"a\rb"');
    expect(csvField(" Rani ")).toBe('" Rani "');
  });

  it("keeps a spreadsheet from running a typed formula", () => {
    expect(csvField("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvField("+62812")).toBe("'+62812");
    expect(csvField("@sum")).toBe("'@sum");
    expect(csvField("-2")).toBe("'-2");
    // Spreadsheets skip leading spaces and line breaks before reading a formula.
    expect(csvField('  =HYPERLINK("x")')).toBe("\"'  =HYPERLINK(\"\"x\"\")\"");
    expect(csvField(" -2")).toBe("' -2");
    expect(csvField("\n=1+1")).toBe("\"'\n'=1+1\"");
    expect(csvField("\r\n@sum")).toBe("\"'\r\n'@sum\"");
    expect(csvField("\t+62812")).toBe("'\t+62812");
    expect(csvField("\tRani")).toBe("'\tRani");
    // Text that only contains one of those characters later on is left alone.
    expect(csvField("Rani + teman")).toBe("Rani + teman");
    // A leading tab or carriage return can also start a formula in some spreadsheets.
    expect(csvField("\tcmd")).toBe("'\tcmd");
    expect(csvField("\rcmd")).toBe("\"'\rcmd\"");
    // A formula after an interior line break is guarded on its own line too (#147): an importer that
    // splits physical lines first reads that line as a cell of its own.
    expect(csvField('Rani\n=HYPERLINK("http://evil","klik")')).toBe('"Rani\n\'=HYPERLINK(""http://evil"",""klik"")"');
    expect(csvField("Rani\r\n  +62812")).toBe("\"Rani\r\n'  +62812\"");
    expect(csvField("Rani\r@sum")).toBe("\"Rani\r'@sum\"");
    expect(csvField("Rani\u2028-2")).toBe("\"Rani\u2028'-2\"");
    expect(csvField("Rani\u2029=1")).toBe("\"Rani\u2029'=1\"");
    // Quoted like any other line break, also without a formula (review of #276).
    expect(csvField("Meja 4\u2028teras")).toBe('"Meja 4\u2028teras"');
    expect(csvField("Rani\n\tcmd")).toBe("\"Rani\n'\tcmd\"");
    expect(csvField("=1\n=2")).toBe("\"'=1\n'=2\"");
    // Lines that do not start a formula are left as typed.
    expect(csvField("Meja 4\nsamping jendela + teras")).toBe('"Meja 4\nsamping jendela + teras"');
    // Numbers are written as numbers, a refund or rounding can be negative.
    expect(csvField(-500)).toBe("-500");
  });

  it("refuses fractional rupiah", () => {
    expect(() => csvField(1.5)).toThrow();
  });

  it("streams UTF-8 with a byte order mark and a download name", async () => {
    async function* lines() {
      yield csvLine(["Dish", "Qty"]);
      yield csvLine(["Es Kopi Susu Gula Aren", 3]);
    }
    const response = await csvResponse("pesanan-nostro-2026-10-01.csv", lines());
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="pesanan-nostro-2026-10-01.csv"');
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)).toBe(`${CSV_BOM}Dish,Qty\r\nEs Kopi Susu Gula Aren,3\r\n`);
  });
});

describe("CSV failures", () => {
  it("fails before the response when the first rows cannot be read", async () => {
    async function* failing(): AsyncGenerator<string> {
      throw new Error("database gone");
    }
    await expect(csvResponse("x.csv", failing())).rejects.toThrow("database gone");
    async function* rows(): AsyncGenerator<OrderRow> {
      throw new Error("database gone");
    }
    await expect(csvResponse("x.csv", orderCsvLines(rows()))).rejects.toThrow("database gone");
  });

  it("aborts the download instead of ending a truncated file normally", async () => {
    async function* halfway() {
      yield csvLine(["No. order"]);
      yield csvLine(["TBT-0001"]);
      throw new Error("connection reset");
    }
    const response = await csvResponse("x.csv", halfway());
    await expect(response.text()).rejects.toThrow("connection reset");
  });
});

describe("order number search", () => {
  it("matches the typed text anywhere, with LIKE characters taken literally", () => {
    expect(containsPattern("0012")).toBe("%0012%");
    expect(containsPattern("50%_a\\b")).toBe("%50\\%\\_a\\\\b%");
  });
});

describe("report filters", () => {
  const today = "2026-10-06";

  it("defaults to the last seven business days", () => {
    expect(parseReportFilter({}, today)).toEqual({ storeId: null, from: "2026-09-30", to: today, channel: null });
  });

  it("keeps valid values and drops unknown ones", () => {
    const filter = parseOrderFilter(
      {
        store: STORE,
        from: "2026-10-01",
        to: "2026-10-03",
        channel: "takeaway",
        status: "completed",
        payment: "paid",
        method: "qris",
        q: "  NOS-0012 ",
      },
      today,
    );
    expect(filter).toEqual({
      storeId: STORE,
      from: "2026-10-01",
      to: "2026-10-03",
      channel: "takeaway",
      status: "completed",
      paymentStatus: "paid",
      paymentMethod: "qris",
      q: "NOS-0012",
    });
    const bad = parseOrderFilter(
      { store: "1; drop table", from: "2026-02-30", to: "kemarin", channel: "teleport", status: "lost", payment: "maybe", method: "Q R", q: "" },
      today,
    );
    expect(bad).toEqual({
      storeId: null,
      from: "2026-09-30",
      to: today,
      channel: null,
      status: null,
      paymentStatus: null,
      paymentMethod: null,
      q: null,
    });
  });

  it("swaps a reversed range and caps it at 366 days", () => {
    expect(parseReportFilter({ from: "2026-10-05", to: "2026-10-01" }, today)).toMatchObject({ from: "2026-10-01", to: "2026-10-05" });
    expect(parseReportFilter({ from: "2024-01-01", to: "2026-10-01" }, today)).toMatchObject({ from: addDays("2026-10-01", -365), to: "2026-10-01" });
  });

  it("takes the first value of a repeated parameter and reads URLSearchParams", () => {
    expect(parseReportFilter({ channel: ["dine_in", "takeaway"] }, today).channel).toBe("dine_in");
    expect(parseReportFilter(new URLSearchParams("channel=gofood&from=2026-10-02"), today)).toMatchObject({ channel: "gofood", from: "2026-10-02" });
  });

  it("writes back only what differs from the default", () => {
    const filter = parseOrderFilter({ channel: "takeaway", q: "12" }, today);
    expect(filterQuery(filter).toString()).toBe("from=2026-09-30&to=2026-10-06&channel=takeaway&q=12");
  });

  it("reads a page number", () => {
    expect(parsePage({ page: "3" })).toBe(3);
    expect(parsePage({ page: "-1" })).toBe(1);
    expect(parsePage({ page: "abc" })).toBe(1);
    expect(parsePage({ page: "999999" })).toBe(1000);
  });
});

describe("export rows", () => {
  it("writes an order row with labels and integer rupiah", async () => {
    async function* rows() {
      yield {
        id: "x", orderNo: "TBT-0012", queueNumber: "A12", buzzerNumber: null, storeName: "Nostro Tebet", businessDate: "2026-10-01", placedLocal: "2026-10-01 23:30",
        placedAt: new Date(), channel: "takeaway", source: "qr_table", status: "completed", paymentStatus: "paid", paymentMethods: "QRIS",
        tableCode: null, customerName: "Rani, \"Meja depan\"", subtotal: 95000, discountTotal: 5000, discountNotes: "Diskon kasir: =Teman owner", chargeTotal: 9000, roundingAmount: 0, grandTotal: 99000,
      };
    }
    const lines = [];
    for await (const line of orderCsvLines(rows())) lines.push(line);
    expect(lines[0]).toMatch(/^Tanggal usaha,Waktu pesan \(waktu toko\),Toko,No. pesanan/);
    expect(lines[1]).toBe(
      '2026-10-01,2026-10-01 23:30,Nostro Tebet,TBT-0012,A12,Bawa pulang,QR meja,Selesai,Lunas,QRIS,,"Rani, ""Meja depan""",95000,5000,Diskon kasir: =Teman owner,9000,0,99000\r\n',
    );
  });

  it("writes a guest name typed as an indented formula as text", async () => {
    async function* rows() {
      yield {
        id: "x", orderNo: "TBT-0013", queueNumber: "A13", buzzerNumber: null, storeName: "Nostro Tebet", businessDate: "2026-10-01", placedLocal: "2026-10-01 23:31",
        placedAt: new Date(), channel: "takeaway", source: "qr_table", status: "completed", paymentStatus: "paid", paymentMethods: "QRIS",
        tableCode: null, customerName: '  =HYPERLINK("http://x","Rani")', subtotal: 25000, discountTotal: 0, discountNotes: null, chargeTotal: 0, roundingAmount: 0, grandTotal: 25000,
      };
    }
    const lines = [];
    for await (const line of orderCsvLines(rows())) lines.push(line);
    expect(lines[1]).toContain(`,"'  =HYPERLINK(""http://x"",""Rani"")",25000,`);
  });

  it("writes the report as one long table", () => {
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: hour === 9 ? 2 : 0, net: hour === 9 ? 50000 : 0 }));
    const lines = [
      ...salesCsvLines(
        {
          summary: { orders: 2, cancelledOrders: 1, unpaidOrders: 0, guests: 2, gross: 52000, discounts: 2000, charges: 0, rounding: 0, net: 50000, averageOrder: 25000, paid: 50000, refunds: 0, compedOrders: 0, compedMenuValue: 0 },
          daily: [{ date: "2026-10-01", orders: 2, net: 50000 }],
          hours,
          stores: [{ storeId: "s", name: "Nostro Tebet", orders: 2, gross: 52000, discounts: 2000, charges: 0, rounding: 0, net: 50000, averageOrder: 25000 }],
          channels: [{ channel: "dine_in", orders: 2, net: 50000 }],
          payments: [{ method: "qris", name: "QRIS", count: 2, amount: 50000, refunded: 0 }],
          dishes: [{ dishId: "d", name: "Es Kopi Susu", qty: 2, amount: 56000 }],
        },
        parseReportFilter({ from: "2026-10-01", to: "2026-10-01" }, "2026-10-01"),
        "Semua toko",
      ),
    ];
    expect(lines).toContain("Ringkasan,Penjualan bersih,,,50000\r\n");
    expect(lines).toContain("Per cara pesan,Makan di tempat,2,,50000\r\n");
    expect(lines).toContain("Per metode bayar,QRIS,2,,50000,0\r\n");
    expect(lines).toContain("Per item,Es Kopi Susu,,2,56000\r\n");
    expect(lines).toContain("Per jam,09:00-09:59,2,,50000\r\n");
    expect(lines.filter((l) => l.startsWith("Per jam"))).toHaveLength(24);
    // The notes state the rule the totals use (#372, review 5569655637 of #398): paid orders only.
    const notes = lines.filter((l) => l.startsWith("Catatan")).join("");
    expect(notes).toContain(SALES_RULE);
    expect(notes).toContain(REFUND_RULE);
    expect(notes).not.toContain("tetap masuk penjualan bersih");
    // A card or QRIS refund is pending until staff mark it done; only then is it in Refund (review 5572836877).
    expect(REFUND_RULE).toContain("setelah ditandai selesai");
  });
});

// Studio home's "Penjualan hari ini" (review 5575155018 of #398): open bills are named, never "no orders".
describe("today's orders line", () => {
  it("names unpaid orders next to the paid ones, and alone when nothing is paid", () => {
    expect(todayOrdersText({ orders: 3, unpaidOrders: 0 })).toBe("3 pesanan dibayar sejauh ini");
    expect(todayOrdersText({ orders: 3, unpaidOrders: 2 })).toBe("3 pesanan dibayar, 2 belum dibayar");
    expect(todayOrdersText({ orders: 0, unpaidOrders: 2 })).toBe("Belum ada penjualan dibayar. 2 pesanan belum dibayar.");
    expect(todayOrdersText({ orders: 0, unpaidOrders: 0 })).toBe("Belum ada pesanan hari ini");
  });
});
