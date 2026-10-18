import { formatIdr } from "./cart";
import type { OrderingCopy } from "./copy";
import type { PlacedOrder } from "@/types/ordering";

/*
 * How a placed order adds up to its total, as checkout showed it (#288): subtotal, each discount, each
 * tax or charge, then rounding. Every amount is the server's integer rupiah from the order; nothing is
 * recomputed here, so the rows are what the store stored and the cashier will ask for.
 */

export interface OrderBillRow {
  label: string;
  /** Formatted, with a minus sign for what is taken off. */
  amount: string;
  kind: "subtotal" | "discount" | "charge" | "rounding";
}

export function orderBillRows(order: Pick<PlacedOrder, "subtotal" | "discounts" | "charges" | "roundingAmount">, copy: OrderingCopy): OrderBillRow[] {
  const minus = (rupiah: number) => `−${formatIdr(rupiah)}`;
  return [
    { label: copy.subtotal, amount: formatIdr(order.subtotal), kind: "subtotal" },
    ...(order.discounts ?? [])
      .filter((discount) => discount.amount !== 0)
      .map((discount) => ({ label: discount.code ? copy.discountRow(discount.name) : discount.name, amount: minus(discount.amount), kind: "discount" as const })),
    ...order.charges.map((charge) => ({
      label: charge.isInclusive ? copy.includedCharge(charge.name) : charge.name,
      amount: formatIdr(charge.amount),
      kind: "charge" as const,
    })),
    ...(order.roundingAmount
      ? [{ label: copy.rounding, amount: order.roundingAmount < 0 ? minus(-order.roundingAmount) : formatIdr(order.roundingAmount), kind: "rounding" as const }]
      : []),
  ];
}
