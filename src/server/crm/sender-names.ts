import type { SenderNames } from "./contracts";
import type { CrmConn } from "./db";

/** {{cabang}} when nothing told CRM the merchant's names (scripts and older callers). */
export const UNKNOWN_SENDER_NAME = "kami";

export interface SenderStore {
  id: string;
  name: string;
  /** The name of the brand the store is paired with, or null for the merchant's main brand. */
  brandName: string | null;
}

/**
 * The sender rule of ADR-069 from the merchant's active stores. `mainName` is the main brand's name,
 * which is the merchant's name unless the owner gave the main brand its own.
 */
export function senderNamesFrom(mainName: string, stores: readonly SenderStore[]): SenderNames {
  const main = mainName.trim();
  if (stores.length === 1) return { fallback: stores[0].name.trim() || main, byStore: {} };
  if (!stores.some((s) => s.brandName !== null)) return { fallback: main, byStore: {} };
  const byStore: Record<string, string> = {};
  for (const store of stores) byStore[store.id] = store.brandName?.trim() || main;
  return { fallback: main, byStore };
}

export function senderNameFor(names: SenderNames, storeId: string | null): string {
  return (storeId !== null && names.byStore[storeId]) || names.fallback || UNKNOWN_SENDER_NAME;
}

/** {{cabang}} for one customer: by the store of their latest order when brands apply. */
export async function senderNameForCustomer(db: CrmConn, merchantId: string, customerId: string, sender: string | SenderNames | undefined): Promise<string> {
  if (sender === undefined) return UNKNOWN_SENDER_NAME;
  if (typeof sender === "string") return sender.trim() || UNKNOWN_SENDER_NAME;
  if (!Object.keys(sender.byStore).length) return senderNameFor(sender, null);
  const last = await db
    .selectFrom("crm_orders")
    .select("store_id")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .orderBy("ordered_at", "desc")
    .limit(1)
    .executeTakeFirst();
  return senderNameFor(sender, last?.store_id ?? null);
}
