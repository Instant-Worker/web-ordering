import { describe, expect, it } from "vitest";
import { CsvError, decodeCsv, detectDelimiter, parseCsv } from "@/lib/recon/csv";
import { UPLOAD_MAX_CELL, UPLOAD_MAX_COLUMNS } from "@/lib/recon/limits";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("decodeCsv", () => {
  it("strips a UTF-8 BOM and reads plain UTF-8", () => {
    expect(decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes("a,b")]))).toBe("a,b");
    expect(decodeCsv(bytes("kopi,Rp 1.000"))).toBe("kopi,Rp 1.000");
  });
  it("refuses empty, UTF-16, NUL bytes (a renamed PNG) and other encodings with a message", () => {
    expect(() => decodeCsv(new Uint8Array())).toThrow("Berkas kosong");
    expect(() => decodeCsv(new Uint8Array([0xff, 0xfe, 0x61, 0x00]))).toThrow("UTF-16");
    expect(() => decodeCsv(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x1a]))).toThrow("bukan CSV teks");
    expect(() => decodeCsv(new Uint8Array([0x61, 0xe9, 0x62]))).toThrow("bukan UTF-8");
    expect(() => decodeCsv(new Uint8Array())).toThrow(CsvError);
  });
});

describe("parseCsv", () => {
  it("detects comma, semicolon and tab from the header line, ignoring delimiters inside quotes", () => {
    expect(detectDelimiter("a,b,c\n1;2;3")).toBe(",");
    expect(detectDelimiter("Laporan\n\na;b;c;d\n1;2;3;4")).toBe(";");
    expect(detectDelimiter("a;b;c\n1;2,5;3")).toBe(";");
    expect(detectDelimiter("a\tb\tc")).toBe("\t");
    expect(detectDelimiter('"a;b;c",d')).toBe(",");
  });
  it("reads quotes, doubled quotes, newlines inside a cell, CRLF and drops blank lines", () => {
    expect(parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n\r\n"two\nlines",z\n')).toEqual([
      ["a", "b"],
      ["x,1", 'he said "hi"'],
      ["two\nlines", "z"],
    ]);
    expect(parseCsv("a;b\n1;2", ";")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a,b\n1,2")).toHaveLength(2);
  });
  it("keeps a formula cell as text and refuses a broken file instead of half reading it", () => {
    expect(parseCsv('k\n=HYPERLINK("http://x")')[1]).toEqual(['=HYPERLINK("http://x")']);
    expect(() => parseCsv('a,b\n"open,1')).toThrow("kutip");
    expect(() => parseCsv(`a\n${"x".repeat(UPLOAD_MAX_CELL + 1)}`)).toThrow("sel lebih dari");
    expect(() => parseCsv(Array.from({ length: UPLOAD_MAX_COLUMNS + 1 }, (_, i) => i).join(","))).toThrow("Kolom lebih dari");
  });
});
