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

/** Otsu's method for automatic threshold selection on 8-bit greyscale images. */
function otsuThreshold(data: Uint8Array): number {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < data.length; i++) hist[data[i]]++;
  const total = data.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];

  let sumB = 0;
  let wB = 0;
  let maxVar = 0;
  let threshold = 128; // fallback

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const varBetween = wB * wF * (mB - mF) ** 2;
    if (varBetween > maxVar) {
      maxVar = varBetween;
      threshold = t;
    }
  }
  return threshold;
}

export async function processBrandImage(input: Uint8Array, kind: BrandImageKind): Promise<ProcessedBrandImage> {
  await readFormat(input);
  try {
    const base = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
    if (kind === "receipt") {
      // First pass: flatten, gentle trim (only pure white edges), resize, greyscale
      const greyscale = await base
        .flatten({ background: "#ffffff" })
        .trim({ threshold: 255 }) // only remove pure white margins, keep background for contrast
        .resize(RECEIPT_LOGO_WIDTH, RECEIPT_LOGO_MAX_HEIGHT, { fit: "inside", withoutEnlargement: false })
        .greyscale()
        .raw()
        .toBuffer({ resolveWithObject: true });

      // Compute adaptive threshold via Otsu
      const threshold = otsuThreshold(greyscale.data);

      // Second pass: apply the computed threshold
      const { data, info } = await base
        .flatten({ background: "#ffffff" })
        .trim({ threshold: 255 })
        .resize(RECEIPT_LOGO_WIDTH, RECEIPT_LOGO_MAX_HEIGHT, { fit: "inside", withoutEnlargement: false })
        .greyscale()
        .threshold(threshold)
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
