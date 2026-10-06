import "server-only";
import sharp from "sharp";
import { bannerSizeProblem } from "@/lib/banners/schedule";
import { BrandImageError, MAX_INPUT_PIXELS, readFormat } from "@/server/brand/images";

export { BANNER_MIN_SIDE } from "@/lib/banners/schedule";
const BANNER_MAX_SIDE = 1600;

export interface ProcessedBannerImage {
  body: Uint8Array<ArrayBuffer>;
  contentType: "image/webp";
  width: number;
  height: number;
}

/**
 * Checks a banner upload with the brand image rules (PNG, WebP or JPG, 5 MB, no SVG), the 500×500
 * minimum and the 1:1 to 3:1 shape (`bannerSizeProblem`, which the Studio form also runs), then stores
 * it as WebP no wider or taller than 1600 px. The guest menu crops it to 2:1 at display time, and
 * Studio previews that crop.
 */
export async function processBannerImage(input: Uint8Array): Promise<ProcessedBannerImage> {
  await readFormat(input);
  const meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  // A quarter turn from EXIF swaps the sides; the shape is checked as the guest will see it.
  const turned = (meta.orientation ?? 1) >= 5;
  const width = (turned ? meta.height : meta.width) ?? 0;
  const height = (turned ? meta.width : meta.height) ?? 0;
  const problem = bannerSizeProblem(width, height);
  if (problem) throw new BrandImageError(problem);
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
