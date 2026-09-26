import { columnsFor, type Block } from "./layout";

/*
 * ESC/POS bytes for the layout blocks. ESC/POS is what Sunmi, Epson TM, Xprinter, Rongta, Gprinter,
 * Panda and most other thermal printers take; the Android shell sends these bytes as they are through
 * the brand's SDK or a Bluetooth, LAN or USB socket. Text is sent as ASCII (see toPrinterText), which
 * every code page prints the same.
 */

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const REPLACEMENTS: Record<string, string> = {
  "·": "-",
  "–": "-",
  "—": "-",
  "‘": "'",
  "’": "'",
  "“": '"',
  "”": '"',
  "…": "...",
  "×": "x",
  "•": "*",
  "€": "EUR",
  "ß": "ss",
  "æ": "ae",
  "Æ": "AE",
  "ø": "o",
  "Ø": "O",
};

/** Printable ASCII: accents are dropped (é → e), common punctuation mapped, anything else becomes "?". */
export function toPrinterText(text: string): string {
  let out = "";
  for (const ch of text.normalize("NFD").replace(/[̀-ͯ]/g, "")) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code < 0x7f) out += ch;
    else if (ch === "\t") out += " ";
    else out += REPLACEMENTS[ch] ?? "?";
  }
  return out;
}

class Bytes {
  private readonly parts: number[] = [];
  push(...bytes: number[]) {
    for (const b of bytes) this.parts.push(b & 0xff);
    return this;
  }
  raw(bytes: Uint8Array) {
    for (const b of bytes) this.parts.push(b);
    return this;
  }
  ascii(text: string) {
    for (let i = 0; i < text.length; i++) this.parts.push(text.charCodeAt(i));
    return this;
  }
  toUint8Array() {
    return Uint8Array.from(this.parts);
  }
}

const ALIGN = { left: 0, center: 1, right: 2 } as const;
const SIZE = { small: 0x00, normal: 0x00, tall: 0x01, large: 0x11 } as const;

/** GS v 0 raster image, sent in bands so printers with a small buffer take it too. */
function rasterImage(out: Bytes, width: number, height: number, data: string) {
  const bytes = fromBase64(data);
  const rowBytes = width / 8;
  if (!Number.isInteger(rowBytes) || bytes.length !== rowBytes * height) return;
  const BAND = 128;
  for (let top = 0; top < height; top += BAND) {
    const rows = Math.min(BAND, height - top);
    out.push(GS, 0x76, 0x30, 0x00, rowBytes & 0xff, (rowBytes >> 8) & 0xff, rows & 0xff, (rows >> 8) & 0xff);
    out.raw(bytes.subarray(top * rowBytes, (top + rows) * rowBytes));
  }
}

/** GS ( k: QR model 2, module size, error correction M, store the data, print it. */
function qrCode(out: Bytes, data: string, moduleSize: number) {
  const payload = toPrinterText(data);
  const length = payload.length + 3;
  out.push(GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00);
  out.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, Math.min(Math.max(moduleSize, 1), 16));
  out.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31);
  out.push(GS, 0x28, 0x6b, length & 0xff, (length >> 8) & 0xff, 0x31, 0x50, 0x30).ascii(payload);
  out.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);
}

export interface EscPosOptions {
  paperWidthMm: number;
  /** Kick the cash drawer on pin 2 after printing (receipts paid in cash). */
  openDrawer?: boolean;
  /** Printers without a cutter ignore the cut; turn it off to save the feed. */
  cut?: boolean;
}

export function encodeEscPos(blocks: readonly Block[], opts: EscPosOptions): Uint8Array {
  const columns = columnsFor(opts.paperWidthMm);
  const out = new Bytes();
  out.push(ESC, 0x40); // initialise
  out.push(ESC, 0x74, 0x00); // code page PC437; text is ASCII anyway
  for (const block of blocks) {
    switch (block.type) {
      case "text":
        out.push(ESC, 0x61, ALIGN[block.align]);
        out.push(ESC, 0x45, block.bold ? 1 : 0);
        out.push(ESC, 0x4d, block.size === "small" ? 1 : 0); // Font B for small text
        out.push(GS, 0x21, SIZE[block.size]);
        out.ascii(toPrinterText(block.text)).push(LF);
        break;
      case "rule":
        out.push(ESC, 0x61, 0, ESC, 0x45, 0, ESC, 0x4d, 0, GS, 0x21, 0);
        out.ascii(block.char.repeat(columns)).push(LF);
        break;
      case "qr":
        out.push(ESC, 0x61, 1);
        qrCode(out, block.data, block.moduleSize);
        out.push(LF);
        break;
      case "image":
        out.push(ESC, 0x61, 1);
        rasterImage(out, block.width, block.height, block.data);
        break;
      case "feed":
        out.push(ESC, 0x64, Math.min(Math.max(block.lines, 0), 255));
        break;
      case "cut":
        if (opts.cut !== false) out.push(GS, 0x56, 0x42, 0x00); // feed to the cutter and cut
        break;
    }
  }
  out.push(ESC, 0x61, 0, ESC, 0x45, 0, GS, 0x21, 0);
  if (opts.openDrawer) out.push(ESC, 0x70, 0x00, 0x19, 0xfa); // pin 2, 50 ms on, 500 ms off
  return out.toUint8Array();
}

/** The drawer kick on its own, for "open drawer" without printing. */
export function drawerKick(): Uint8Array {
  return Uint8Array.from([ESC, 0x40, ESC, 0x70, 0x00, 0x19, 0xfa]);
}

export function fromBase64(data: string): Uint8Array {
  const binary = atob(data);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
