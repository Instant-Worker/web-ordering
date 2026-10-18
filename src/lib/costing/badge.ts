import { formatIdr } from "@/lib/ordering/cart";
import { foodCostShare, formatShare } from "./quantity";

/**
 * The menu list's food-cost badge (ADR-051). For an item at a fixed price it is the cost's share of
 * the item's price at the same branch whose purchase prices made the cost: `branchPrice`, the
 * branch's own price for the item, else its base price (as the guest menu does). Dividing a
 * branch-priced cost by the merchant base price gives a share no branch sells at. A customization
 * item or an open-price item shows the cost in rupiah instead.
 */
export function foodCostBadgeText(
  dish: { kind: string; basePrice: number; openPrice: unknown },
  foodCost: number,
  branchPrice: number | undefined,
): string {
  const share = dish.kind === "item" && !dish.openPrice ? foodCostShare(foodCost, branchPrice ?? dish.basePrice) : null;
  return `Food cost ${share === null ? formatIdr(foodCost) : formatShare(share)}`;
}
