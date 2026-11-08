import "server-only";
import sharp from "sharp";
import type { Kysely, Transaction } from "kysely";
import { packRaster, RASTER_MAX_HEIGHT, RASTER_MAX_WIDTH, type Raster } from "@/lib/printing/raster";
import { parseTemplate, TemplateError } from "@/lib/printing/template";
import { BrandImageError, MAX_INPUT_PIXELS, readFormat } from "@/server/brand/images";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { accessibleStoreIds } from "@/server/stores/access";
import { keptBrandRaster } from "./store";

export { getReceiptTemplate, resolveReceiptTemplate, uploadedRasters, type ReceiptTemplate } from "./store";

/*
 * Stores and resolves the merchant's receipt template (ADR-026). The template is merchant-wide, like the
 * brand, so staff limited to some stores can look but not change it. Images are kept as one-colour
 * rasters in the database, not in object storage: they are small, and printing must not depend on a
 * second service being up.
 */

type Db = Kysely<DB> | Transaction<DB>;

export { TemplateError };

async function requireMerchantWide(db: Db, actor: Actor) {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new TemplateError("Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah struk semua toko.");
  }
}

/**
 * Saves the template. `expectedVersion` is the version the editor was loaded with (0 for the default);
 * a save after someone else's is refused instead of overwriting it. Uploaded images the saved template no
 * longer uses are deleted.
 */
export async function saveReceiptTemplate(db: Kysely<DB>, actor: Actor, input: unknown, expectedVersion: number): Promise<number> {
  const blocks = parseTemplate(input, { requireOrderNo: true });
  return db.transaction().execute(async (trx) => {
    await requireMerchantWide(trx, actor);
    const current = await trx
      .selectFrom("receipt_templates")
      .select(["blocks", "version"])
      .where("merchant_id", "=", actor.merchantId)
      .where("kind", "=", "receipt")
      .forUpdate()
      .executeTakeFirst();
    if ((current?.version ?? 0) !== expectedVersion) {
      throw new TemplateError("Struk baru saja diubah orang lain. Muat ulang halaman untuk melihat perubahannya.");
    }
    const imageIds = blocks.flatMap((b) => (b.type === "image" && b.imageId ? [b.imageId] : []));
    if (imageIds.length) {
      const found = await trx
        .selectFrom("receipt_images")
        .select("id")
        .where("merchant_id", "=", actor.merchantId)
        .where("source", "=", "upload")
        .where("id", "in", imageIds)
        .execute();
      if (found.length !== new Set(imageIds).size) throw new TemplateError("Foto di struk tidak ditemukan. Upload ulang fotonya.");
    }
    const version = (current?.version ?? 0) + 1;
    const values = { blocks: JSON.stringify(blocks), version, updated_at: new Date(), updated_by: actor.membershipId };
    if (current) {
      await trx.updateTable("receipt_templates").set(values).where("merchant_id", "=", actor.merchantId).where("kind", "=", "receipt").execute();
    } else {
      await trx.insertInto("receipt_templates").values({ merchant_id: actor.merchantId, kind: "receipt", ...values }).execute();
    }
    let unused = trx.deleteFrom("receipt_images").where("merchant_id", "=", actor.merchantId).where("source", "=", "upload");
    if (imageIds.length) unused = unused.where("id", "not in", imageIds);
    await unused.execute();
    await audit(trx, actor, "receipt_templates", actor.merchantId, current ? { version: current.version, blocks: current.blocks } : undefined, {
      version,
      blocks,
    });
    return version;
  });
}

/** Turns decoded greyscale pixels into a raster no wider than a 58 mm line. */
async function toRaster(input: Uint8Array, mode: "threshold" | "dither", trim: boolean): Promise<Raster> {
  let image = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate().flatten({ background: "#ffffff" });
  if (trim) image = image.trim({ threshold: 12 });
  const { data, info } = await image
    .resize(RASTER_MAX_WIDTH, RASTER_MAX_HEIGHT, { fit: "inside", withoutEnlargement: mode === "dither" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const grey = info.channels === 1 ? new Uint8Array(data) : Uint8Array.from({ length: info.width * info.height }, (_, i) => data[i * info.channels]);
  return packRaster(grey, info.width, info.height, mode);
}

/**
 * Converts an uploaded image for the receipt. `photo` keeps shading by dithering; `logo` makes sharp
 * black and white. Nothing is drawn or retouched.
 */
export async function uploadReceiptImage(db: Kysely<DB>, actor: Actor, file: Uint8Array, style: "photo" | "logo"): Promise<{ id: string; raster: Raster }> {
  await requireMerchantWide(db, actor);
  try {
    await readFormat(file);
  } catch (error) {
    if (error instanceof BrandImageError) throw new TemplateError(error.message);
    throw error;
  }
  let raster: Raster;
  try {
    raster = await toRaster(file, style === "photo" ? "dither" : "threshold", style === "logo");
  } catch {
    throw new TemplateError("Gambar ini tidak bisa diproses. Simpan ulang sebagai PNG atau JPG lalu coba lagi.");
  }
  const row = await db
    .insertInto("receipt_images")
    .values({
      merchant_id: actor.merchantId,
      source: "upload",
      width: raster.width,
      height: raster.height,
      raster: Buffer.from(raster.data, "base64"),
      created_by: actor.membershipId,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id: row.id, raster };
}

export type ImageLoader = (url: string) => Promise<Uint8Array>;

const fetchImage: ImageLoader = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

/** Keeps one raster per brand logo URL; a second conversion of the same logo writes nothing (ADR-049). */
async function storeBrandRaster(db: Db, merchantId: string, url: string, raster: Raster): Promise<void> {
  await db
    .insertInto("receipt_images")
    .values({ merchant_id: merchantId, source: "brand", source_url: url, width: raster.width, height: raster.height, raster: Buffer.from(raster.data, "base64") })
    .onConflict((oc) => oc.columns(["merchant_id", "source_url"]).where("source", "=", "brand").doNothing())
    .execute();
}

/** Converts the brand's new receipt logo right after it is uploaded, from the bytes already in hand. */
export async function keepBrandLogoRaster(db: Db, merchantId: string, url: string, file: Uint8Array): Promise<void> {
  const raster = await toRaster(file, "threshold", false);
  await storeBrandRaster(db, merchantId, url, raster);
  // Only each brand's current logo prints (ADR-049); rasters of earlier logos are never read again.
  await db
    .deleteFrom("receipt_images")
    .where("merchant_id", "=", merchantId)
    .where("source", "=", "brand")
    .where("source_url", "!=", url)
    .where((eb) =>
      eb.not(
        eb.or([
          eb.exists(
            eb
              .selectFrom("merchant_brand as mb")
              .select("mb.merchant_id")
              .where("mb.merchant_id", "=", merchantId)
              .whereRef("mb.receipt_logo_url", "=", "receipt_images.source_url"),
          ),
          eb.exists(
            eb
              .selectFrom("brands as b")
              .select("b.id")
              .where("b.merchant_id", "=", merchantId)
              .whereRef("b.receipt_logo_url", "=", "receipt_images.source_url"),
          ),
        ]),
      ),
    )
    .execute();
}

/**
 * The brand's receipt logo as a raster. Printing passes no loader and only reads what is kept, so a slow
 * or missing image never holds a receipt up; the editor passes one to convert a logo uploaded before
 * templates existed. Returns null when there is no raster; the receipt then prints without the logo.
 */
export async function brandLogoRaster(db: Db, merchantId: string, url: string | null, load: ImageLoader | null = fetchImage): Promise<Raster | null> {
  if (!url) return null;
  const kept = await keptBrandRaster(db, merchantId, url);
  if (kept) return kept;
  if (!load) return null;
  let raster: Raster;
  try {
    raster = await toRaster(await load(url), "threshold", false);
  } catch (error) {
    console.warn("receipt logo could not be converted", { merchantId, url, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
  await storeBrandRaster(db, merchantId, url, raster);
  return raster;
}

