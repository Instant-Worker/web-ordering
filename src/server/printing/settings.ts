import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * What Servana Counter prints, as set in Servana Studio (#122): a merchant default with a store
 * override, like the other ordering settings in src/server/settings/fields.ts. Coalesced here rather
 * than in effective_store_settings, which takes no new columns (ADR-050).
 */

export interface PrintSettings {
  /** The receipt printed with the payment that clears a takeaway order. */
  takeawayReceipt: boolean;
  /** The sales section of the shift report. */
  shiftSalesInfo: boolean;
  /** A Table Checker with a table order's kitchen tickets. */
  tableChecker: boolean;
  /** A notice when a dish is marked sold out or available again. */
  soldOutNotice: boolean;
}

interface StoreRow {
  print_takeaway_receipt: boolean | null;
  print_shift_sales: boolean | null;
  print_table_checker: boolean | null;
  print_sold_out: boolean | null;
}

interface MerchantRow {
  print_takeaway_receipt: boolean;
  print_shift_sales: boolean;
  print_table_checker: boolean;
  print_sold_out: boolean;
}

/** The store's value where it has one, the merchant's otherwise. */
export function resolvePrintSettings(store: StoreRow | null | undefined, merchant: MerchantRow): PrintSettings {
  return {
    takeawayReceipt: store?.print_takeaway_receipt ?? merchant.print_takeaway_receipt,
    shiftSalesInfo: store?.print_shift_sales ?? merchant.print_shift_sales,
    tableChecker: store?.print_table_checker ?? merchant.print_table_checker,
    soldOutNotice: store?.print_sold_out ?? merchant.print_sold_out,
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
      "ms.print_table_checker as merchantChecker",
      "ms.print_sold_out as merchantSoldOut",
      "ss.print_takeaway_receipt as storeReceipt",
      "ss.print_shift_sales as storeSales",
      "ss.print_table_checker as storeChecker",
      "ss.print_sold_out as storeSoldOut",
    ])
    .where("s.id", "=", storeId)
    .where("s.merchant_id", "=", merchantId)
    .executeTakeFirstOrThrow();
  return resolvePrintSettings(
    { print_takeaway_receipt: row.storeReceipt, print_shift_sales: row.storeSales, print_table_checker: row.storeChecker, print_sold_out: row.storeSoldOut },
    {
      print_takeaway_receipt: row.merchantReceipt,
      print_shift_sales: row.merchantSales,
      print_table_checker: row.merchantChecker,
      print_sold_out: row.merchantSoldOut,
    },
  );
}
