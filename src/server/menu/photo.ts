import "server-only";
import sharp from "sharp";

export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTOS_PER_DISH = 6;
/** Square side of a tidied photo; large enough for a full-width card on a phone at 3x. */
export const TIDY_SIZE = 1200;
/** Longest side of a photo kept as shot. */
const ORIGINAL_MAX_SIZE = 1600;
/** Refuses decompression bombs before sharp allocates them (about 50 megapixels). */
const MAX_INPUT_PIXELS = 50_000_000;
const ACCEPTED_FORMATS = new Set(["jpeg", "png", "webp", "avif", "heif"]);

export class PhotoError extends Error {}

export interface ProcessedPhoto {
  body: Uint8Array<ArrayBuffer>;
  contentType: "image/webp";
  width: number;
  height: number;
}

/**
 * Prepares a merchant's own dish photo for the menu. It never draws new content: "tidy" only
 * straightens it by its camera orientation, crops it square around the busiest part of the
 * frame, and stretches brightness and contrast a little. Metadata (including GPS) is dropped.
 */
export async function processDishPhoto(input: Uint8Array, options: { tidy: boolean }): Promise<ProcessedPhoto> {
  if (input.byteLength === 0) throw new PhotoError("Pilih foto dulu.");
  if (input.byteLength > PHOTO_MAX_BYTES) throw new PhotoError("Foto terlalu besar. Maksimal 10 MB.");

  let format: string | undefined;
  try {
    format = (await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()).format;
  } catch {
    throw new PhotoError("File ini bukan foto yang bisa dibaca. Pakai JPG, PNG, atau WebP.");
  }
  if (!format || !ACCEPTED_FORMATS.has(format)) {
    throw new PhotoError("Format foto belum didukung. Pakai JPG, PNG, atau WebP.");
  }

  try {
    let image = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
    image = options.tidy
      ? image
          .resize(TIDY_SIZE, TIDY_SIZE, { fit: "cover", position: sharp.strategy.attention })
          .normalise({ lower: 1, upper: 99 })
          .sharpen({ sigma: 0.6 })
      : image.resize(ORIGINAL_MAX_SIZE, ORIGINAL_MAX_SIZE, { fit: "inside", withoutEnlargement: true });
    const { data, info } = await image.webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
    return { body: new Uint8Array(data), contentType: "image/webp", width: info.width, height: info.height };
  } catch {
    // HEIC from some phones decodes its header but not its pixels in the bundled libvips.
    throw new PhotoError("Foto ini tidak bisa diproses. Simpan sebagai JPG lalu coba lagi.");
  }
}
