import "server-only";
import sharp, { type OutputInfo } from "sharp";

export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTOS_PER_DISH = 6;
/** Square side of a tidied photo; large enough for a full-width card on a phone at 3x. */
export const TIDY_SIZE = 1200;
/** Longest side of a photo kept as shot. */
const ORIGINAL_MAX_SIZE = 1600;
/** Refuses decompression bombs before sharp allocates them (about 50 megapixels). */
const MAX_INPUT_PIXELS = 50_000_000;
const ACCEPTED_FORMATS = new Set(["jpeg", "png", "webp", "avif", "heif", "gif"]);
/** Square side of a tidied animation; smaller than a still so a looping clip stays light on mobile data. */
export const ANIMATED_TIDY_SIZE = 600;
const ANIMATED_MAX_SIZE = 800;
/** About 10 seconds at 12 frames per second. */
export const ANIMATED_MAX_FRAMES = 120;
/** What guests download for one animated photo. */
export const ANIMATED_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export class PhotoError extends Error {}

export interface ProcessedPhoto {
  body: Uint8Array<ArrayBuffer>;
  contentType: "image/webp";
  width: number;
  height: number;
  animated: boolean;
  /** First frame of an animation, shown to guests who ask for reduced motion. */
  still?: { body: Uint8Array<ArrayBuffer>; contentType: "image/webp" };
}

/**
 * Prepares a merchant's own dish photo for the menu. It never draws new content: "tidy" only
 * straightens it by its camera orientation, crops it square around the busiest part of the
 * frame, and stretches brightness and contrast a little. Metadata (including GPS) is dropped.
 * A GIF or animated WebP keeps its animation and becomes an animated WebP, usually a fraction
 * of the GIF's size.
 */
export async function processDishPhoto(input: Uint8Array, options: { tidy: boolean }): Promise<ProcessedPhoto> {
  if (input.byteLength === 0) throw new PhotoError("Pilih foto dulu.");
  if (input.byteLength > PHOTO_MAX_BYTES) throw new PhotoError("Foto terlalu besar. Maksimal 10 MB.");

  let format: string | undefined;
  let pages = 1;
  try {
    const metadata = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    format = metadata.format;
    pages = metadata.pages ?? 1;
  } catch {
    throw new PhotoError("File ini bukan foto yang bisa dibaca. Pakai JPG, PNG, WebP, atau GIF.");
  }
  if (!format || !ACCEPTED_FORMATS.has(format)) {
    throw new PhotoError("Format foto belum didukung. Pakai JPG, PNG, WebP, atau GIF.");
  }
  if (pages > 1 && (format === "gif" || format === "webp")) return processAnimation(input, pages, options);

  try {
    let image = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
    image = options.tidy
      ? image
          .resize(TIDY_SIZE, TIDY_SIZE, { fit: "cover", position: sharp.strategy.attention })
          .normalise({ lower: 1, upper: 99 })
          .sharpen({ sigma: 0.6 })
      : image.resize(ORIGINAL_MAX_SIZE, ORIGINAL_MAX_SIZE, { fit: "inside", withoutEnlargement: true });
    const { data, info } = await image.webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
    return { body: new Uint8Array(data), contentType: "image/webp", width: info.width, height: info.height, animated: false };
  } catch {
    // HEIC from some phones decodes its header but not its pixels in the bundled libvips.
    throw new PhotoError("Foto ini tidak bisa diproses. Simpan sebagai JPG lalu coba lagi.");
  }
}

async function processAnimation(input: Uint8Array, pages: number, options: { tidy: boolean }): Promise<ProcessedPhoto> {
  if (pages > ANIMATED_MAX_FRAMES) {
    throw new PhotoError(`Animasi terlalu panjang. Maksimal ${ANIMATED_MAX_FRAMES} frame, sekitar 10 detik.`);
  }
  let result: { data: Buffer; info: OutputInfo };
  try {
    // The pixel limit applies to all frames stacked, so a long clip cannot slip past it either.
    let image = sharp(input, { animated: true, limitInputPixels: MAX_INPUT_PIXELS });
    // Frames are cropped from the centre: the attention and entropy strategies read one image,
    // and brightness is left alone because stretching each frame separately makes it flicker.
    image = options.tidy
      ? image.resize(ANIMATED_TIDY_SIZE, ANIMATED_TIDY_SIZE, { fit: "cover", position: "centre" })
      : image.resize(ANIMATED_MAX_SIZE, ANIMATED_MAX_SIZE, { fit: "inside", withoutEnlargement: true });
    result = await image.webp({ quality: 75, effort: 4 }).toBuffer({ resolveWithObject: true });
  } catch {
    throw new PhotoError("Animasi ini tidak bisa diproses. Coba simpan ulang sebagai GIF.");
  }
  if (result.data.byteLength > ANIMATED_MAX_OUTPUT_BYTES) {
    throw new PhotoError("Animasi masih terlalu berat untuk tamu. Pendekkan durasinya lalu coba lagi.");
  }
  let still: Buffer;
  try {
    // Taken from the processed animation, so the still has the same crop and size.
    still = await sharp(result.data, { pages: 1 }).webp({ quality: 80 }).toBuffer();
  } catch {
    throw new PhotoError("Animasi ini tidak bisa diproses. Coba simpan ulang sebagai GIF.");
  }
  return {
    body: new Uint8Array(result.data),
    contentType: "image/webp",
    width: result.info.width,
    height: result.info.pageHeight ?? result.info.height,
    animated: true,
    still: { body: new Uint8Array(still), contentType: "image/webp" },
  };
}
