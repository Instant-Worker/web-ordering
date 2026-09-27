import { fromBase64, toBase64 } from "./escpos";

/*
 * One-colour bitmaps for thermal printers (ADR-026). A raster is `width` dots wide (always a multiple of
 * 8) and `height` rows; each row is width / 8 bytes, most significant bit first, 1 = black. The server
 * makes rasters from uploaded images and the brand's receipt logo; the layout scales them, the ESC/POS
 * encoder prints them with GS v 0, and Studio's preview draws them.
 */

export interface Raster {
  width: number;
  height: number;
  /** Base64 of the packed rows. */
  data: string;
}

/** Widest image a receipt prints: the full printable width of 58 mm paper, which 80 mm paper centres. */
export const RASTER_MAX_WIDTH = 384;
export const RASTER_MAX_HEIGHT = 480;

/**
 * Packs 8-bit greyscale pixels (0 black, 255 white) into a raster. `threshold` suits logos and text;
 * `dither` (Floyd–Steinberg) keeps the shading of a photo.
 */
export function packRaster(grey: Uint8Array, width: number, height: number, mode: "threshold" | "dither"): Raster {
  if (grey.length !== width * height) throw new Error("Pixel count does not match the size");
  const padded = Math.ceil(width / 8) * 8;
  const rowBytes = padded / 8;
  const out = new Uint8Array(rowBytes * height);
  const level = Float32Array.from(grey);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const black = level[i] < 128;
      if (black) out[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
      if (mode === "dither") {
        const error = level[i] - (black ? 0 : 255);
        if (x + 1 < width) level[i + 1] += (error * 7) / 16;
        if (y + 1 < height) {
          if (x > 0) level[i + width - 1] += (error * 3) / 16;
          level[i + width] += (error * 5) / 16;
          if (x + 1 < width) level[i + width + 1] += error / 16;
        }
      }
    }
  }
  return { width: padded, height, data: toBase64(out) };
}

/** Whether the dot at (x, y) is black. */
function dotAt(bytes: Uint8Array, rowBytes: number, x: number, y: number): boolean {
  return (bytes[y * rowBytes + (x >> 3)] & (0x80 >> (x & 7))) !== 0;
}

/**
 * Scales a raster down to `width` dots (rounded down to a multiple of 8), keeping its proportions. Each
 * new dot is black when at least half the dots it covers are. A raster already that narrow is returned as is.
 */
export function scaleRaster(raster: Raster, width: number): Raster {
  const target = Math.max(8, Math.floor(width / 8) * 8);
  if (target >= raster.width) return raster;
  const bytes = fromBase64(raster.data);
  const srcRow = raster.width / 8;
  const ratio = raster.width / target;
  const height = Math.max(1, Math.round(raster.height / ratio));
  const grey = new Uint8Array(target * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * ratio);
    const y1 = Math.min(raster.height, Math.max(y0 + 1, Math.floor((y + 1) * ratio)));
    for (let x = 0; x < target; x++) {
      const x0 = Math.floor(x * ratio);
      const x1 = Math.min(raster.width, Math.max(x0 + 1, Math.floor((x + 1) * ratio)));
      let black = 0;
      for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) if (dotAt(bytes, srcRow, sx, sy)) black++;
      grey[y * target + x] = black * 2 >= (x1 - x0) * (y1 - y0) ? 0 : 255;
    }
  }
  return packRaster(grey, target, height, "threshold");
}

export function isRaster(value: unknown): value is Raster {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Partial<Raster>;
  return (
    typeof r.width === "number" &&
    typeof r.height === "number" &&
    typeof r.data === "string" &&
    Number.isInteger(r.width) &&
    Number.isInteger(r.height) &&
    r.width > 0 &&
    r.width % 8 === 0 &&
    r.width <= 576 &&
    r.height > 0 &&
    r.height <= RASTER_MAX_HEIGHT &&
    // The data must be base64 holding exactly one bit per dot, or a printer would read past its rows.
    /^[A-Za-z0-9+/]*={0,2}$/.test(r.data) &&
    base64Length(r.data) === (r.width / 8) * r.height
  );
}

function base64Length(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return data.length % 4 === 0 ? (data.length / 4) * 3 - padding : -1;
}

/** A 1-bit BMP of the raster as a data URL, for showing it in a browser. */
export function rasterDataUrl(raster: Raster): string {
  const bytes = fromBase64(raster.data);
  const srcRow = raster.width / 8;
  const bmpRow = Math.ceil(srcRow / 4) * 4;
  const pixelOffset = 14 + 40 + 8;
  const size = pixelOffset + bmpRow * raster.height;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out[0] = 0x42;
  out[1] = 0x4d;
  view.setUint32(2, size, true);
  view.setUint32(10, pixelOffset, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, raster.width, true);
  view.setInt32(22, -raster.height, true); // top-down rows
  view.setUint16(26, 1, true);
  view.setUint16(28, 1, true);
  view.setUint32(46, 2, true);
  // Palette: index 0 white, index 1 black, so set bits print black as they do on paper.
  out.set([255, 255, 255, 0, 0, 0, 0, 0], 54);
  for (let y = 0; y < raster.height; y++) out.set(bytes.subarray(y * srcRow, (y + 1) * srcRow), pixelOffset + y * bmpRow);
  return `data:image/bmp;base64,${toBase64(out)}`;
}
