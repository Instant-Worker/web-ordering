import "server-only";
import sharp from "sharp";
import { BrandImageError, MAX_INPUT_PIXELS, readFormat } from "@/server/brand/images";

/** ESB's banner rule, kept so a merchant's existing banners carry over: both sides at least 500 px. */
export const BANNER_MIN_SIDE = 500;
const BANNER_MAX_SIDE = 1600;

export interface ProcessedBannerImage {
  body: Uint8Array<ArrayBuffer>;
  contentType: "image/webp";
  width: number;
  height: number;
}

/**
 * Checks a banner upload with the brand image rules (PNG, WebP or JPG, 5 MB, no SVG) and the 500×500
 * minimum, then stores it as WebP no wider or taller than 1600 px. The picture is not cropped: the guest
 * menu crops it to its slide at display time, and Studio previews that crop.
 */
export async function processBannerImage(input: Uint8Array): Promise<ProcessedBannerImage> {
  await readFormat(input);
  const meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  // A quarter turn from EXIF swaps the sides, which does not change whether both reach the minimum.
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < BANNER_MIN_SIDE || height < BANNER_MIN_SIDE) {
    throw new BrandImageError(`Gambar banner minimal ${BANNER_MIN_SIDE}×${BANNER_MIN_SIDE} px. Gambar ini ${width}×${height} px.`);
  }
  try {
    const { data, info } = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize(BANNER_MAX_SIDE, BANNER_MAX_SIDE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { body: new Uint8Array(data), contentType: "image/webp", width: info.width, height: info.height };
  } catch {
    throw new BrandImageError("Gambar ini tidak bisa diproses. Simpan ulang sebagai JPG atau PNG lalu coba lagi.");
  }
}
