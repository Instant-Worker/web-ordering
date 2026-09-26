import type { Kysely, Transaction } from "kysely";
import type { Raster } from "@/lib/printing/raster";
import { DEFAULT_RECEIPT_TEMPLATE, parseTemplate, type ResolvedTemplateBlock, type TemplateBlock } from "@/lib/printing/template";
import type { DB } from "@/server/db/types";

/*
 * Reading the merchant's receipt template and its images (ADR-026), for Studio and for printing. Only
 * database reads: printing never converts or fetches an image, so a slow or missing file cannot hold a
 * receipt up. Saving and converting live in template.ts.
 */

type Db = Kysely<DB> | Transaction<DB>;

export interface ReceiptTemplate {
  blocks: TemplateBlock[];
  /** 0 while the merchant prints the default template. */
  version: number;
  custom: boolean;
  updatedAt: Date | null;
}

export async function getReceiptTemplate(db: Db, merchantId: string): Promise<ReceiptTemplate> {
  const row = await db
    .selectFrom("receipt_templates")
    .select(["blocks", "version", "updated_at"])
    .where("merchant_id", "=", merchantId)
    .where("kind", "=", "receipt")
    .executeTakeFirst();
  if (row) {
    try {
      return { blocks: parseTemplate(row.blocks), version: row.version, custom: true, updatedAt: row.updated_at };
    } catch (error) {
      // A stored template that no longer checks out (rules tightened later) prints the default, loudly.
      console.error("receipt template does not check out", { merchantId, error: error instanceof Error ? error.message : String(error) });
      return { blocks: [...DEFAULT_RECEIPT_TEMPLATE], version: row.version, custom: true, updatedAt: row.updated_at };
    }
  }
  return { blocks: [...DEFAULT_RECEIPT_TEMPLATE], version: 0, custom: false, updatedAt: null };
}

export function rasterRow(row: { width: number; height: number; raster: Uint8Array | Buffer }): Raster {
  return { width: row.width, height: row.height, data: Buffer.from(row.raster).toString("base64") };
}

/** The brand logo's kept raster, if it was converted when uploaded (or by the editor since). */
export async function keptBrandRaster(db: Db, merchantId: string, url: string | null): Promise<Raster | null> {
  if (!url) return null;
  const kept = await db
    .selectFrom("receipt_images")
    .select(["width", "height", "raster"])
    .where("merchant_id", "=", merchantId)
    .where("source", "=", "brand")
    .where("source_url", "=", url)
    .executeTakeFirst();
  return kept ? rasterRow(kept) : null;
}

/** Uploaded images by id, for the editor's preview and for printing. */
export async function uploadedRasters(db: Db, merchantId: string, ids: readonly string[]): Promise<Map<string, Raster>> {
  if (!ids.length) return new Map();
  const rows = await db
    .selectFrom("receipt_images")
    .select(["id", "width", "height", "raster"])
    .where("merchant_id", "=", merchantId)
    .where("source", "=", "upload")
    .where("id", "in", [...ids])
    .execute();
  return new Map(rows.map((row) => [row.id, rasterRow(row)]));
}

/** The template with its images attached, as a print document carries it. Missing images are left out. */
export async function resolveReceiptTemplate(
  db: Db,
  merchantId: string,
  template: readonly TemplateBlock[],
  brandLogoUrl: string | null,
): Promise<ResolvedTemplateBlock[]> {
  const uploads = await uploadedRasters(
    db,
    merchantId,
    template.flatMap((b) => (b.type === "image" && b.imageId ? [b.imageId] : [])),
  );
  const brand = template.some((b) => b.type === "image" && b.source === "brand") ? await keptBrandRaster(db, merchantId, brandLogoUrl) : null;
  return template.flatMap((block): ResolvedTemplateBlock[] => {
    if (block.type !== "image") return [block];
    const raster = block.source === "brand" ? brand : block.imageId ? uploads.get(block.imageId) : undefined;
    return raster ? [{ ...block, raster }] : [];
  });
}
