import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * What Servana Counter prints, as set in Servana Studio (#122): a merchant default with a store
 * override, like the other ordering settings in src/server/settings/fields.ts. Coalesced here rather
 * than in effective_store_settings, so the view does not have to change.
 */

export interface PrintSettings {
  /** The receipt printed with the payment that clears a takeaway order. */
  takeawayReceipt: boolean;
  /** The sales section of the shift report. */
  shiftSalesInfo: boolean;
}

interface StoreRow {
  print_takeaway_receipt: boolean | null;
  print_shift_sales: boolean | null;
}

interface MerchantRow {
  print_takeaway_receipt: boolean;
  print_shift_sales: boolean;
}

/** The store's value where it has one, the merchant's otherwise. */
export function resolvePrintSettings(store: StoreRow | null | undefined, merchant: MerchantRow): PrintSettings {
  return {
    takeawayReceipt: store?.print_takeaway_receipt ?? merchant.print_takeaway_receipt,
    shiftSalesInfo: store?.print_shift_sales ?? merchant.print_shift_sales,
  };
}

export async function loadPrintSettings(db: Kysely<DB> | Transaction<DB>, merchantId: string, storeId: string): Promise<PrintSettings> {
  const row = await db
    .selectFrom("stores as s")
    .innerJoin("merchant_settings as ms", "ms.merchant_id", "s.merchant_id")
    .leftJoin("store_settings as ss", "ss.store_id", "s.id")
    .select([
      "ms.print_takeaway_receipt as merchantReceipt",
      "ms.print_shift_sales as merchantSales",
      "ss.print_takeaway_receipt as storeReceipt",
      "ss.print_shift_sales as storeSales",
    ])
    .where("s.id", "=", storeId)
    .where("s.merchant_id", "=", merchantId)
    .executeTakeFirstOrThrow();
  return resolvePrintSettings(
    { print_takeaway_receipt: row.storeReceipt, print_shift_sales: row.storeSales },
    { print_takeaway_receipt: row.merchantReceipt, print_shift_sales: row.merchantSales },
  );
}
