import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "@/lib/csv";

describe("CSV for staff spreadsheets", () => {
  it("starts with a UTF-8 byte order mark and ends rows in CRLF", () => {
    const csv = toCsv(["Toko", "Nilai"], [["Nostro Cafe Tebet", 5]]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1)).toBe("Toko,Nilai\r\nNostro Cafe Tebet,5\r\n");
  });

  it("quotes commas, quotes, semicolons, line breaks and edge spaces", () => {
    expect(csvCell('Kopi "susu", enak')).toBe('"Kopi ""susu"", enak"');
    expect(csvCell("baris satu\nbaris dua")).toBe('"baris satu\nbaris dua"');
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(csvCell(" spasi ")).toBe('" spasi "');
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });

  it("turns guest text that a spreadsheet would run as a formula into plain text", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell("+62812")).toBe("'+62812");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tcmd")).toBe("'\tcmd");
    // A number the app wrote is not guest text.
    expect(csvCell(-1)).toBe("-1");
    expect(csvCell("Enak = mantap")).toBe("Enak = mantap");
  });
});
