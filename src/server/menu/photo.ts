import "server-only";
import sharp, { type OutputInfo } from "sharp";

export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTOS_PER_DISH = 6;
/** Square side of a tidied photo; a full-width card on a phone at 2.5x (ORD2-12b). */
export const TIDY_SIZE = 1000;
/** What guests download for one photo. Quality steps down until a photo fits; the last step is kept whatever its size. */
export const PHOTO_TARGET_BYTES = 150 * 1024;
const PHOTO_QUALITY_STEPS = [75, 70, 65];
/** Longest side of a photo kept as shot. */
const ORIGINAL_MAX_SIZE = 1600;
/** Refuses decompression bombs before sharp allocates them (about 50 megapixels). */
const MAX_INPUT_PIXELS = 50_000_000;
const ACCEPTED_FORMATS = new Set(["jpeg", "png", "webp", "avif", "heif", "gif"]);
/** Square side of a tidied animation; smaller than a still so a looping clip stays light on mobile data. */
export const ANIMATED_TIDY_SIZE = 480;
const ANIMATED_MAX_SIZE = 480;
/** 4 seconds at 12 frames per second. shortcut: frames are not resampled, so a faster GIF is shorter than 4 s; resample if merchants ask. */
export const ANIMATED_MAX_FRAMES = 48;
/**
 * Largest frame of an animation, about 1000 x 1000. The whole clip may then stack up to
 * 120 megapixels, which is what a full-length clip at that size needs, and still bounds memory.
 */
export const ANIMATED_MAX_FRAME_PIXELS = 1_000_000;
/** What guests download for one animated photo. Quality steps down before a clip is refused. */
export const ANIMATED_MAX_OUTPUT_BYTES = 800 * 1024;
const ANIMATED_QUALITY_STEPS = [75, 60, 50];

export class PhotoError extends Error {}

export interface ProcessedPhoto {
  body: Uint8Array<ArrayBuffer>;
  contentType: "image/webp";
  width: number;
  height: number;
  animated: boolean;
  /** Length of one loop of an animation, from its frame delays; guests' players stop after a few loops. */
  durationMs?: number;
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
  let framePixels = 0;
  try {
    const metadata = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    format = metadata.format;
    pages = metadata.pages ?? 1;
    framePixels = (metadata.width ?? 0) * (metadata.pageHeight ?? metadata.height ?? 0);
  } catch {
    throw new PhotoError("File ini bukan foto yang bisa dibaca. Pakai JPG, PNG, WebP, atau GIF.");
  }
  if (!format || !ACCEPTED_FORMATS.has(format)) {
    throw new PhotoError("Format foto belum didukung. Pakai JPG, PNG, WebP, atau GIF.");
  }
  if (pages > 1 && (format === "gif" || format === "webp")) return processAnimation(input, pages, framePixels, options);

  try {
    let stretch = false;
    let cropped: Buffer | undefined;
    if (options.tidy) {
      cropped = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize(TIDY_SIZE, TIDY_SIZE, { fit: "cover", position: sharp.strategy.attention })
        .png()
        .toBuffer();
      stretch = await canStretch(cropped);
    }
    const pipeline = () => {
      if (!cropped) {
        return sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate().resize(ORIGINAL_MAX_SIZE, ORIGINAL_MAX_SIZE, { fit: "inside", withoutEnlargement: true });
      }
      const image = sharp(cropped);
      return (stretch ? image.normalise({ lower: 1, upper: 99 }) : image).sharpen({ sigma: 0.6 });
    };
    let encoded: { data: Buffer; info: OutputInfo } | undefined;
    for (const quality of PHOTO_QUALITY_STEPS) {
      encoded = await pipeline().webp({ quality, effort: 5, smartSubsample: true }).toBuffer({ resolveWithObject: true });
      if (encoded.data.byteLength <= PHOTO_TARGET_BYTES) break;
    }
    const { data, info } = encoded!;
    return { body: new Uint8Array(data), contentType: "image/webp", width: info.width, height: info.height, animated: false };
  } catch {
    // HEIC from some phones decodes its header but not its pixels in the bundled libvips.
    throw new PhotoError("Foto ini tidak bisa diproses. Simpan sebagai JPG lalu coba lagi.");
  }
}

/**
 * Narrowest brightness span (1st to 99th percentile, 0-255) that "tidy" will stretch (#939). The stretch maps that span onto
 * the whole scale, so a narrower one is pulled hard: a hazy bright photo (mean 210, standard deviation 23) came out at mean 121
 * with 2.5 times the contrast. A span of 150 stretches by at most about 1.7 times. Percentiles, not min..max or standard
 * deviation: a few outlier pixels widen the first, and texture on a hazy photo raises the second.
 */
const MIN_STRETCH_SPAN = 150;

/** True when the photo's brightness already spans enough of the scale for "tidy" to stretch it gently. */
async function canStretch(image: Buffer): Promise<boolean> {
  const { data } = await sharp(image).greyscale().resize(256, 256, { fit: "inside" }).raw().toBuffer({ resolveWithObject: true });
  const histogram = new Array<number>(256).fill(0);
  for (const value of data) histogram[value]!++;
  const percentile = (share: number) => {
    let seen = 0;
    for (let value = 0; value < 256; value++) {
      seen += histogram[value]!;
      if (seen >= data.length * share) return value;
    }
    return 255;
  };
  return percentile(0.99) - percentile(0.01) >= MIN_STRETCH_SPAN;
}

async function processAnimation(input: Uint8Array, pages: number, framePixels: number, options: { tidy: boolean }): Promise<ProcessedPhoto> {
  if (pages > ANIMATED_MAX_FRAMES) {
    throw new PhotoError(`Animasi terlalu panjang. Maksimal ${ANIMATED_MAX_FRAMES} frame, sekitar 4 detik.`);
  }
  if (framePixels > ANIMATED_MAX_FRAME_PIXELS) {
    throw new PhotoError("Ukuran animasi terlalu besar. Perkecil sampai sekitar 1000 × 1000 piksel lalu coba lagi.");
  }
  let result: { data: Buffer; info: OutputInfo };
  try {
    const pipeline = () => {
      // The pixel limit applies to all frames stacked: a full-length clip at the largest frame fits.
      const image = sharp(input, { animated: true, limitInputPixels: ANIMATED_MAX_FRAME_PIXELS * ANIMATED_MAX_FRAMES }).rotate();
      // Frames are cropped from the centre: the attention and entropy strategies read one image,
      // and brightness is left alone because stretching each frame separately makes it flicker.
      return options.tidy
        ? image.resize(ANIMATED_TIDY_SIZE, ANIMATED_TIDY_SIZE, { fit: "cover", position: "centre" })
        : image.resize(ANIMATED_MAX_SIZE, ANIMATED_MAX_SIZE, { fit: "inside", withoutEnlargement: true });
    };
    let encoded: { data: Buffer; info: OutputInfo } | undefined;
    for (const quality of ANIMATED_QUALITY_STEPS) {
      encoded = await pipeline().webp({ quality, effort: 4 }).toBuffer({ resolveWithObject: true });
      if (encoded.data.byteLength <= ANIMATED_MAX_OUTPUT_BYTES) break;
    }
    result = encoded!;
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
    durationMs: await loopMs(result.data),
    still: { body: new Uint8Array(still), contentType: "image/webp" },
  };
}

/** One loop of the clip: the frame delays added up. Undefined when the file carries none, so guests assume a default. */
async function loopMs(clip: Buffer): Promise<number | undefined> {
  const { delay } = await sharp(clip, { animated: true }).metadata();
  const total = delay?.reduce((sum, ms) => sum + ms, 0);
  return total && total > 0 ? total : undefined;
}
