import "server-only";
import sharp from "sharp";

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

export type BrandImageKind = "logo" | "mark" | "receipt" | "cover";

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

export async function processBrandImage(input: Uint8Array, kind: BrandImageKind): Promise<ProcessedBrandImage> {
  await readFormat(input);
  try {
    const base = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
    if (kind === "receipt") {
      const { data, info } = await base
        .flatten({ background: "#ffffff" })
        .trim({ threshold: 12 })
        .resize(RECEIPT_LOGO_WIDTH, RECEIPT_LOGO_MAX_HEIGHT, { fit: "inside", withoutEnlargement: false })
        .greyscale()
        .threshold(150)
        .png({ palette: true, colours: 2, compressionLevel: 9 })
        .toBuffer({ resolveWithObject: true });
      return { body: new Uint8Array(data), contentType: "image/png", extension: "png", width: info.width, height: info.height };
    }
    let image = base;
    if (kind === "logo") {
      image = image.trim({ threshold: 8 }).resize(800, 320, { fit: "inside", withoutEnlargement: true });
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
