import type { CartLine } from "@/types/ordering";
import { getCartLineTotal } from "./cart";

/** The server's price for each line of the cart it quoted, with the cart's signature at the time. */
export interface QuotedLines {
  signature: string;
  totals: readonly number[];
}

/**
 * What checkout shows for each line (#389): the server's price when its quote is for this very cart,
 * since that is what the total is made of; otherwise the cart's own price. `changed` says a price moved
 * since the dish went into the cart, so the page can say so instead of quietly showing a new number.
 */
export function checkoutLineTotals(lines: readonly CartLine[], quoted: QuotedLines | null, signature: string): { totals: number[]; changed: boolean } {
  const own = lines.map(getCartLineTotal);
  if (!quoted || quoted.signature !== signature || quoted.totals.length !== lines.length) return { totals: own, changed: false };
  return { totals: [...quoted.totals], changed: quoted.totals.some((total, index) => total !== own[index]) };
}
