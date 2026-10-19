import { formatIdr } from "./cart";
import type { OrderingCopy } from "./copy";
import type { OrderQuote } from "@/types/ordering";

/*
 * How an order adds up to its total (#288), for checkout, the "Pesanan diterima" card and the status
 * page alike: subtotal, each discount, each added tax or charge, then rounding. Those rows sum to the
 * total exactly, as pricing computes it. A charge "sudah termasuk" is already inside the dish prices
 * (src/server/pricing/order-pricing.ts adds only exclusive ones), so it is listed apart, after the
 * total, as the table bill does (src/server/order/table-service.ts), never among the rows that sum.
 * Every amount is the server's integer rupiah; nothing is recomputed here.
 */

export interface OrderBillRow {
  label: string;
  /** Formatted, with a minus sign for what is taken off. */
  amount: string;
  kind: "subtotal" | "discount" | "charge" | "rounding" | "included";
}

export interface OrderBill {
  /** Rows that add up to the total. */
  rows: OrderBillRow[];
  /** Charges already inside the prices, shown after the total. */
  included: OrderBillRow[];
}

export interface OrderBillInput {
  subtotal: number;
  /** `code` is a member voucher's code, null for a promo. May be missing on a payload from an older server. */
  discounts?: readonly { name: string; code: string | null; amount: number }[] | null;
  charges?: readonly { name: string; amount: number; isInclusive: boolean }[] | null;
  roundingAmount: number;
}

/** "Rp75" or "−Rp75": the sign the guest reads, the same on every screen. */
export function signedIdr(rupiah: number): string {
  return rupiah < 0 ? `−${formatIdr(-rupiah)}` : formatIdr(rupiah);
}

export function orderBill(order: OrderBillInput, copy: OrderingCopy): OrderBill {
  // A Rp0 line is left out, whether a discount or a charge (review of #291): "Hemat Rp0" or "PB1 Rp0"
  // reads as a bug to the guest, and dropping it changes no sum.
  const charges = (order.charges ?? []).filter((charge) => charge.amount !== 0);
  return {
    rows: [
      { label: copy.subtotal, amount: formatIdr(order.subtotal), kind: "subtotal" },
      ...(order.discounts ?? [])
        .filter((discount) => discount.amount !== 0)
        .map((discount) => ({ label: discount.code ? copy.discountRow(discount.name) : discount.name, amount: signedIdr(-discount.amount), kind: "discount" as const })),
      ...charges.filter((charge) => !charge.isInclusive).map((charge) => ({ label: charge.name, amount: formatIdr(charge.amount), kind: "charge" as const })),
      ...(order.roundingAmount ? [{ label: copy.rounding, amount: signedIdr(order.roundingAmount), kind: "rounding" as const }] : []),
    ],
    included: charges
      .filter((charge) => charge.isInclusive)
      .map((charge) => ({ label: copy.includedCharge(charge.name), amount: formatIdr(charge.amount), kind: "included" as const })),
  };
}

/** Checkout's quote as bill input: the promos, then the member's voucher, as one list of discounts. */
export function quoteBillInput(quote: Pick<OrderQuote, "subtotal" | "discounts" | "discount" | "charges" | "roundingAmount">): OrderBillInput {
  return {
    subtotal: quote.subtotal,
    discounts: [
      ...quote.discounts.map((discount) => ({ name: discount.name, code: null, amount: discount.amount })),
      ...(quote.discount ? [{ name: quote.discount.name, code: quote.discount.code, amount: quote.discount.amount }] : []),
    ],
    charges: quote.charges,
    roundingAmount: quote.roundingAmount,
  };
}
