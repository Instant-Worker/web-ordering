import type { Kysely } from "kysely";
import { normalizeHex, type BrandColors } from "@/lib/brand/palette";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { lockStore } from "./access";

/** A store's own colours over its brand's (ADR-118). A colour left null follows the brand. */
export type StoreColors = { [K in keyof BrandColors]: string | null };

export class StoreColorsError extends Error {}

/** One colour from a form: empty means "follow the brand"; anything else must be a hex colour. */
export function parseStoreColor(input: string, label: string): string | null {
  if (input.trim() === "") return null;
  const hex = normalizeHex(input);
  if (!hex) throw new StoreColorsError(`${label} harus kode warna seperti #0b6477, atau kosong untuk mengikuti brand.`);
  return hex;
}

export async function saveStoreColors(db: Kysely<DB>, actor: Actor, storeId: string, colors: StoreColors): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const before = await lockStore(trx, actor, storeId);
    await trx
      .updateTable("stores")
      .set({
        brand_primary_color: colors.primary,
        brand_secondary_color: colors.secondary,
        brand_accent_color: colors.accent,
        updated_at: new Date(),
      })
      .where("id", "=", storeId)
      .where("merchant_id", "=", actor.merchantId)
      .execute();
    await audit(
      trx,
      actor,
      "stores",
      storeId,
      { primary: before.brand_primary_color, secondary: before.brand_secondary_color, accent: before.brand_accent_color },
      colors,
    );
  });
}
