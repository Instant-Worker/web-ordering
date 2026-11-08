import type { Block } from "./layout";
import { columnsFor, smallColumnsFor } from "./layout";
import type { PrinterConnection, PrinterDriver } from "./bridge";

/*
 * The printer conformance sheet (KSR-10, ADR-110, keputusan owner 17). The same sheet goes through the one
 * printer contract on every printer we support (Sunmi V2, Sunmi T2, Epson, generic ESC/POS), so a person can
 * hold the paper next to the expected result in docs/qa/kesesuaian-printer.md and note what differs. It is
 * also the app's "Cetak uji": a printer set up on a device prints this sheet to prove the whole path.
 *
 * Every line below is something a driver can get wrong: how many characters fit a line at each size, the
 * styles, accents and symbols that become ASCII, rules, a QR code, a bitmap, feed and cut. Changing the
 * sheet or the encoder changes the golden hash in tests/printer-conformance.test.ts on purpose: the new
 * sheet has to be run on the real printers again.
 */

export interface ConformanceInput {
  paperWidthMm: 58 | 80;
  deviceCode: string;
  printerName: string;
  driver: PrinterDriver;
  connection: PrinterConnection;
  /** The station names this printer serves, for the header; empty for "all". */
  stations: string[];
  /** When it was printed, already formatted in the store's time zone. */
  printedAt: string;
}

/** A checkerboard of 8x8 squares, 64 dots wide and 32 rows: any scaling or inversion shows at once. */
export function checkerboard(): { width: number; height: number; data: string } {
  const width = 64;
  const height = 32;
  const rowBytes = width / 8;
  const bytes = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    for (let b = 0; b < rowBytes; b++) bytes[y * rowBytes + b] = (Math.floor(y / 8) + b) % 2 === 0 ? 0xff : 0x00;
  }
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { width, height, data: btoa(binary) };
}

/** A ruler exactly `columns` wide: 1234567890 repeated, so a printer that wraps or clips shows it. */
export function ruler(columns: number): string {
  return "1234567890".repeat(Math.ceil(columns / 10)).slice(0, columns);
}

const text = (value: string, opts: Partial<Extract<Block, { type: "text" }>> = {}): Block => ({
  type: "text",
  text: value,
  align: "left",
  bold: false,
  size: "normal",
  ...opts,
});

export function conformanceBlocks(input: ConformanceInput): Block[] {
  const columns = columnsFor(input.paperWidthMm);
  const small = smallColumnsFor(input.paperWidthMm);
  return [
    text("UJI KESESUAIAN PRINTER", { align: "center", bold: true, size: "tall" }),
    text(`${input.printerName} · ${input.deviceCode}`, { align: "center" }),
    text(`${input.driver} / ${input.connection} / ${input.paperWidthMm} mm`, { align: "center", size: "small" }),
    text(input.stations.length ? `Station: ${input.stations.join(", ")}` : "Station: semua di perangkat ini", { align: "center", size: "small" }),
    text(input.printedAt, { align: "center", size: "small" }),
    { type: "rule", char: "=" },
    text("1. LEBAR"),
    text(`Font normal ${columns} huruf, jangan terpotong:`, { size: "small" }),
    text(ruler(columns)),
    text(`Font kecil ${small} huruf:`, { size: "small" }),
    text(ruler(small), { size: "small" }),
    { type: "rule", char: "-" },
    text("2. GAYA"),
    text("Normal"),
    text("Tebal", { bold: true }),
    text("Tinggi dua kali", { size: "tall" }),
    text("BESAR", { size: "large" }),
    text("Kecil, untuk catatan dan footer", { size: "small" }),
    text("Kiri"),
    text("Tengah", { align: "center" }),
    text("Kanan", { align: "right" }),
    { type: "rule", char: "-" },
    text("3. HURUF DAN SIMBOL"),
    text("Nasi Goreng Spesial x2   Rp 36.000"),
    text("Es teh manis - sedikit gula"),
    text("Aksen: café, crème, jalapeño, über"),
    text("Simbol: – — ‘ ’ “ ” … × • ·"),
    text("Harap tertulis: café = cafe, × = x, • = *", { size: "small" }),
    { type: "rule", char: "-" },
    text("4. GARIS"),
    { type: "rule", char: "-" },
    { type: "rule", char: "=" },
    text("5. KODE QR", { bold: true }),
    text("Harus terbaca ponsel dan membuka servana.id:", { size: "small" }),
    { type: "qr", data: "https://servana.id/uji-printer", moduleSize: 6 },
    { type: "rule", char: "-" },
    text("6. GAMBAR"),
    text("Papan catur 8 titik, hitam di kiri atas:", { size: "small" }),
    { type: "image", ...checkerboard() },
    { type: "rule", char: "-" },
    text("7. POTONG"),
    text("Kertas harus terpotong di bawah baris ini.", { size: "small" }),
    { type: "feed", lines: 3 },
    { type: "cut" },
  ];
}
