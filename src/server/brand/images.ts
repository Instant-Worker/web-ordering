import "server-only";
import sharp from "sharp";
import { packRaster, RASTER_MAX_WIDTH } from "@/lib/printing/raster";
import { fromBase64 } from "@/lib/printing/escpos";

/**
 * Prepares a merchant's own brand images. Nothing is redrawn: the logo keeps its transparency and is
 * only trimmed and resized; the receipt logo becomes the black-and-white bitmap a thermal printer
 * prints; a store cover is cropped to a wide banner. Metadata is dropped.
 */

export const BRAND_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const MAX_INPUT_PIXELS = 40_000_000;
const ACCEPTED = new Set(["png", "webp", "jpeg"]);
/** Dots across a 58 mm printer; 80 mm printers centre it. */
export const RECEIPT_LOGO_WIDTH = 384;
const RECEIPT_LOGO_MAX_HEIGHT = 160;

export type BrandImageKind = "logo" | "mark" | "receipt" | "cover" | "avatar";

export class BrandImageError extends Error {}

export interface ProcessedBrandImage {
  body: Uint8Array<ArrayBuffer>;
  contentType: "image/webp" | "image/png";
  extension: "webp" | "png";
  width: number;
  height: number;
}

/** Checks an upload is a PNG, WebP or JPG under the size limit and returns its format. */
export async function readFormat(input: Uint8Array): Promise<string> {
  if (input.byteLength === 0) throw new BrandImageError("Pilih file gambar dulu.");
  if (input.byteLength > BRAND_IMAGE_MAX_BYTES) throw new BrandImageError("Gambar terlalu besar. Maksimal 5 MB.");
  let format: string | undefined;
  try {
    format = (await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()).format;
  } catch {
    throw new BrandImageError("File ini bukan gambar yang bisa dibaca. Pakai PNG, WebP, atau JPG.");
  }
  // SVG can carry scripts and external references, so it is refused rather than sanitised.
  if (format === "svg") throw new BrandImageError("SVG belum didukung. Ekspor logo sebagai PNG dengan latar transparan.");
  if (!format || !ACCEPTED.has(format)) throw new BrandImageError("Format belum didukung. Pakai PNG, WebP, atau JPG.");
  return format;
}

/** Unpacks 1-bit raster (MSB first) to 8-bit greyscale (0 or 255). */
function unpackRaster(bytes: Uint8Array, width: number, height: number): Uint8Array {
  const rowBytes = width / 8;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const byteIdx = y * rowBytes + (x >> 3);
      const bit = 7 - (x & 7);
      out[y * width + x] = (bytes[byteIdx] & (1 << bit)) ? 0 : 255;
    }
  }
  return out;
}

/** Converts image to a 1-bit bitmap using Floyd–Steinberg dithering, returns 2-colour palette PNG. */
async function toReceiptBitmap(input: Uint8Array): Promise<{ data: Buffer; info: { width: number; height: number } }> {
  const image = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .flatten({ background: "#ffffff" })
    .trim({ threshold: 12 })
    .resize(RASTER_MAX_WIDTH, RECEIPT_LOGO_MAX_HEIGHT, { fit: "inside", withoutEnlargement: false })
    .greyscale()
    .raw();
  const { data, info } = await image.toBuffer({ resolveWithObject: true });
  const grey = info.channels === 1 ? new Uint8Array(data) : Uint8Array.from({ length: info.width * info.height }, (_, i) => data[i * info.channels]);
  const raster = packRaster(grey, info.width, info.height, "dither");
  const packed = fromBase64(raster.data);
  const unpacked = unpackRaster(packed, raster.width, raster.height);
  const png = await sharp(unpacked, { raw: { width: raster.width, height: raster.height, channels: 1 } })
    .png({ palette: true, colours: 2, compressionLevel: 9 })
    .toBuffer({ resolveWithObject: true });
  return { data: png.data, info: { width: png.info.width, height: png.info.height } };
}

export async function processBrandImage(input: Uint8Array, kind: BrandImageKind): Promise<ProcessedBrandImage> {
  await readFormat(input);
  try {
    const base = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
    if (kind === "receipt") {
      const { data, info } = await toReceiptBitmap(input);
      return { body: new Uint8Array(data), contentType: "image/png", extension: "png", width: info.width, height: info.height };
    }
    let image = base;
    if (kind === "logo") {
      image = image.trim({ threshold: 8 }).resize(800, 320, { fit: "inside", withoutEnlargement: true });
    } else if (kind === "avatar") {
      // A face shows in a small circle: a centred square crop, not a trimmed or contained one.
      image = image.resize(256, 256, { fit: "cover", position: sharp.strategy.attention });
    } else if (kind === "mark") {
      image = image.trim({ threshold: 8 }).resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } });
    } else {
      image = image.resize(1600, 900, { fit: "cover", position: sharp.strategy.attention });
    }
    const { data, info } = await image
      .webp({ quality: kind === "cover" ? 80 : 90, alphaQuality: 100 })
      .toBuffer({ resolveWithObject: true });
    return { body: new Uint8Array(data), contentType: "image/webp", extension: "webp", width: info.width, height: info.height };
  } catch (error) {
    if (error instanceof BrandImageError) throw error;
    throw new BrandImageError("Gambar ini tidak bisa diproses. Simpan ulang sebagai PNG lalu coba lagi.");
  }
}
