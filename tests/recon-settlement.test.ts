import { describe, expect, it } from "vitest";
import { CsvError } from "@/lib/recon/csv";
import { UPLOAD_MAX_ROWS } from "@/lib/recon/limits";
import { normalizeReport, parseDate, readColumnMap, type ColumnMap } from "@/lib/recon/settlement";
import { MIDTRANS_PRESETS } from "@/server/payments/midtrans/recon-presets";

const map: ColumnMap = { ...MIDTRANS_PRESETS.transaction_report };
const norm = (text: string, m: ColumnMap = map) => normalizeReport(text, m, "midtrans", "transaction_report");
const HEAD = "order_id,gross,mdr,net,settlement_date";

describe("parseDate", () => {
  it("reads the three formats, ignores a time, and refuses dates that do not exist", () => {
    expect(parseDate("2026-11-02", "YYYY-MM-DD")).toBe("2026-11-02");
    expect(parseDate("2026-11-02 14:03:00", "YYYY-MM-DD")).toBe("2026-11-02");
    expect(parseDate("02/11/2026", "DD/MM/YYYY")).toBe("2026-11-02");
    expect(parseDate("2-Nov-2026", "DD-MMM-YYYY")).toBe("2026-11-02");
    expect(parseDate("17-Agu-2026", "DD-MMM-YYYY")).toBe("2026-08-17");
    expect(parseDate("31/02/2026", "DD/MM/YYYY")).toBeNull();
    expect(parseDate("2026-13-01", "YYYY-MM-DD")).toBeNull();
    expect(parseDate("02/11/2026", "YYYY-MM-DD")).toBeNull();
    expect(parseDate("", "YYYY-MM-DD")).toBeNull();
  });
});

describe("normalizeReport", () => {
  it("turns rows into integer-rupiah lines and keeps the report's own fee", () => {
    const out = norm(`${HEAD}\nQA-1,241795,1500,240295,2026-11-04\nQA-2,"45000.00",0,45000,2026-11-04`);
    expect(out.rowCount).toBe(2);
    expect(out.errors).toEqual([]);
    expect(out.lines[0]).toMatchObject({ rowNo: 2, orderId: "QA-1", gross: 241795, fee: 1500, net: 240295, settledOn: "2026-11-04" });
    // A stated 0 stays 0.
    expect(out.lines[1]).toMatchObject({ gross: 45000, fee: 0 });
  });

  it("leaves the fee empty, not 0, when the report has no fee column or the cell is blank (R-REK-10)", () => {
    const noFee = norm("order_id,gross,net,settlement_date\nQA-1,1000,1000,2026-11-04", { ...map, fees: [] });
    expect(noFee.lines[0].fee).toBeNull();
    expect(norm(`${HEAD}\nQA-1,1000,,1000,2026-11-04`).lines[0].fee).toBeNull();
    expect(norm(`${HEAD}\nQA-1,1000,1000,,`).lines[0]).toMatchObject({ net: null, settledOn: null });
  });

  it("adds several fee columns", () => {
    const m = { ...map, fees: ["mdr", "biaya"] };
    expect(norm("order_id,gross,mdr,biaya,net,settlement_date\nQA-1,10000,700,300,9000,2026-11-04", m).lines[0].fee).toBe(1000);
  });

  it("reports each bad row by number and reason, without the cell text, and still imports the good ones", () => {
    const out = norm([HEAD, "QA-1,1000,0,1000,2026-11-04", "QA-2,seribu,0,0,2026-11-04", "QA-3,12.5,0,0,2026-11-04", ",1000,0,1000,2026-11-04", "QA-5,1000,0,1000,2026-02-31", "QA-6,,0,0,2026-11-04"].join("\n"));
    expect(out.lines.map((l) => l.orderId)).toEqual(["QA-1"]);
    expect(out.errors).toEqual([
      { row: 3, reason: "jumlah kotor bukan rupiah bulat" },
      { row: 4, reason: "jumlah kotor bukan rupiah bulat" },
      { row: 5, reason: "id pesanan dan id transaksi kosong" },
      { row: 6, reason: "tanggal tidak sesuai format YYYY-MM-DD" },
      { row: 7, reason: "jumlah kotor kosong" },
    ]);
    expect(JSON.stringify(out.errors)).not.toContain("seribu");
  });

  it("reads Indonesian number formats and keeps big numbers exact", () => {
    const id: ColumnMap = { ...map, thousands: ".", decimal: ",", dateFormat: "DD/MM/YYYY" };
    const out = norm("order_id,gross,mdr,net,settlement_date\nQA-1,\"Rp 9.999.999.999,00\",0,\"9.999.999.999\",04/11/2026\nQA-2,\"1.000,50\",0,0,04/11/2026\nQA-3,\"-45.000\",0,0,04/11/2026", id);
    expect(out.lines.map((l) => l.gross)).toEqual([9_999_999_999, -45000]);
    expect(out.errors).toEqual([{ row: 3, reason: "jumlah kotor bukan rupiah bulat" }]);
    // 2^53 + 1 is not representable as a float: refused, never rounded.
    expect(norm(`${HEAD}\nQA-1,9007199254740993,0,0,2026-11-04`).errors).toHaveLength(1);
  });

  it("falls back to the transaction id only when the file has no order id column", () => {
    const m: ColumnMap = { ...map, orderId: null, transactionId: "trx" };
    expect(norm("trx,gross,mdr,net,settlement_date\nT-1,1000,0,1000,2026-11-04", m).lines[0]).toMatchObject({ orderId: null, transactionId: "T-1" });
  });

  it("matches titles ignoring case and spaces, skips rows above the title row, and counts rows from the title", () => {
    const m = { ...map, headerRow: 2 };
    const out = norm(`Laporan Midtrans; Nostro\n\n  Order_ID , GROSS ,MDR,Net,Settlement_Date\nQA-1,1000,0,1000,2026-11-04`, m);
    expect(out.lines[0]).toMatchObject({ orderId: "QA-1", rowNo: 3 });
  });

  it("refuses a file with missing columns, only a title row, or too many rows, naming the problem", () => {
    expect(() => norm("a,b\n1,2")).toThrow(/Kolom tidak ditemukan di berkas: order_id, gross/);
    expect(() => norm(HEAD)).toThrow("tanpa baris data");
    expect(() => norm(`${HEAD}\nQA-1,1,0,1,2026-11-04`, { ...map, headerRow: 9 })).toThrow("Baris judul");
    const big = `${HEAD}\n${"QA,1,0,1,2026-11-04\n".repeat(UPLOAD_MAX_ROWS + 1)}`;
    expect(() => norm(big)).toThrow(CsvError);
    expect(() => norm(big)).toThrow("lebih dari");
  });

  it("gives the same hash to the same content in another row, order, spacing or case of status, and another hash when one rupiah differs", () => {
    const m = { ...map, status: "status" };
    const a = normalizeReport("order_id,gross,mdr,net,settlement_date,status\nQA-1,1000,10,990,2026-11-04,Settlement\nQA-2,2000,0,2000,2026-11-04,settlement", m, "midtrans", "transaction_report");
    const b = normalizeReport("status,settlement_date,net,mdr,gross,order_id\nsettlement,2026-11-04,2000,0,2000, QA-2\n\nSETTLEMENT,2026-11-04,990,10,1000,QA-1", { ...m }, "midtrans", "transaction_report");
    expect(new Set(b.lines.map((l) => l.hash))).toEqual(new Set(a.lines.map((l) => l.hash)));
    const c = norm(`${HEAD}\nQA-1,1000,10,991,2026-11-04`);
    expect(c.lines[0].hash).not.toBe(norm(`${HEAD}\nQA-1,1000,10,990,2026-11-04`).lines[0].hash);
    // The same row in the other report is not the same row.
    expect(normalizeReport(`${HEAD}\nQA-1,1000,10,990,2026-11-04`, map, "midtrans", "payout_report").lines[0].hash).not.toBe(norm(`${HEAD}\nQA-1,1000,10,990,2026-11-04`).lines[0].hash);
  });

  it("keeps only 200 error samples but counts all", () => {
    const out = norm(`${HEAD}\n${"QA,x,0,0,2026-11-04\n".repeat(300)}`);
    expect(out.errorCount).toBe(300);
    expect(out.errors).toHaveLength(200);
  });
});

describe("readColumnMap", () => {
  const ok = { headerRow: "1", orderId: "order_id", transactionId: "", gross: "gross", fees: ["mdr"], net: "", settledOn: "settlement_date", paymentType: "", status: "", thousands: "", decimal: ".", dateFormat: "YYYY-MM-DD" };
  it("accepts a form map and refuses an incomplete or contradictory one", () => {
    expect(readColumnMap(ok)).toMatchObject({ headerRow: 1, orderId: "order_id", transactionId: null, thousands: null, fees: ["mdr"] });
    expect(readColumnMap({ ...ok, gross: "" })).toBeNull();
    expect(readColumnMap({ ...ok, orderId: "", transactionId: "" })).toBeNull();
    expect(readColumnMap({ ...ok, thousands: ".", decimal: "." })).toBeNull();
    expect(readColumnMap({ ...ok, dateFormat: "MM/DD/YYYY" })).toBeNull();
    expect(readColumnMap({ ...ok, headerRow: "0" })).toBeNull();
    expect(readColumnMap({ ...ok, gross: "x".repeat(101) })).toBeNull();
    expect(readColumnMap(null)).toBeNull();
  });
  it("the preset is a valid map", () => {
    for (const preset of Object.values(MIDTRANS_PRESETS)) expect(readColumnMap(preset)).toEqual(preset);
  });
});
