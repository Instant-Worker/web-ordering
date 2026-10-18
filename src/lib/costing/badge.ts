import { formatIdr } from "@/lib/ordering/cart";
import { costOf, foodCostShare, formatQuantity, formatShare, type IngredientUnit } from "./quantity";

/**
 * What a dish sells for at one branch, and on which channel. `channel` is null when the price is the
 * dish's base price, with no branch or channel to read it from.
 */
export interface SellingPrice {
  price: number;
  channel: string | null;
}

/**
 * Channel names inside a sentence: own channels as words ("bawa pulang"), partners by brand. The same
 * words as the order list's labels (src/lib/reports/labels.ts), lower-cased where they are words.
 */
const CHANNEL_WORDS: Record<string, string> = {
  dine_in: "makan di tempat",
  takeaway: "bawa pulang",
  delivery: "antar",
  grabfood: "GrabFood",
  gofood: "GoFood",
  shopeefood: "ShopeeFood",
};

/**
 * The price a food-cost share is measured against, in words: "harga bawa pulang Rp30.000", or
 * "harga Rp22.000" when no channel is known. Owners check the share against a price list, so the
 * screen names the price it used (#256).
 */
export function priceBasisText(selling: SellingPrice): string {
  const channel = selling.channel ? `${CHANNEL_WORDS[selling.channel] ?? selling.channel} ` : "";
  return `harga ${channel}${formatIdr(selling.price)}`;
}

/**
 * The menu list's food-cost badge (ADR-051). For an item at a fixed price it is the cost's share of
 * the item's price at the same branch whose purchase prices made the cost: its own price on the
 * channel it is sold on there, else its base price, as the guest menu does. A customization item or
 * an open-price item shows the cost in rupiah instead.
 *
 * `text` is what the row shows. When the branch's price is not the base price the row already
 * prints, the text names it, so "Rp22.000 · Food cost 15,8%" never reads as 15,8% of Rp22.000
 * (#256). `label` is the whole sentence with the branch, for screen readers and the tooltip (#254).
 */
export function foodCostBadge(
  dish: { kind: string; basePrice: number; openPrice: unknown },
  foodCost: number,
  selling: SellingPrice | undefined,
  branchName: string | null,
): { text: string; label: string } {
  const at = branchName ? ` di cabang ${branchName}` : "";
  const basis = selling ?? { price: dish.basePrice, channel: null };
  const share = dish.kind === "item" && !dish.openPrice ? foodCostShare(foodCost, basis.price) : null;
  if (share === null) {
    const text = `Food cost ${formatIdr(foodCost)}`;
    return { text, label: `${text}${at}` };
  }
  const head = `Food cost ${formatShare(share)}`;
  return {
    text: basis.price === dish.basePrice ? head : `${head} dari ${formatIdr(basis.price)}`,
    label: `${head} dari ${priceBasisText(basis)}${at}`,
  };
}

/**
 * The price a delivery is about to set, in the quantity staff typed, next to the price in use for
 * that same quantity: "Harga baru Rp50.000 per 1.000 g (sekarang Rp15.000 per 1.000 g)." The stored
 * price is the typed total for the typed quantity; quoting it per the old pack size instead
 * ("Rp250.000 per 5.000 g") showed a number nobody entered (#256). "per" as on the ingredient page.
 */
export function deliveryPriceText(
  current: { packCost: number; packQtyMilli: number },
  next: { packCost: number; packQtyMilli: number },
  unit: IngredientUnit,
): string {
  const qty = formatQuantity(next.packQtyMilli, unit);
  const now = costOf(next.packQtyMilli, current.packCost, current.packQtyMilli);
  return `Harga baru ${formatIdr(next.packCost)} per ${qty} (sekarang ${formatIdr(now)} per ${qty}).`;
}

/**
 * Items on the menu that have no recipe yet, counted once above the list instead of a badge on every
 * row (#254). Customization choices are left out: many ("less ice") never need a recipe.
 */
export function itemsWithoutRecipe(dishes: readonly { id: string; kind: string }[], costed: ReadonlySet<string> | ReadonlyMap<string, unknown>): number {
  return dishes.filter((dish) => dish.kind === "item" && !costed.has(dish.id)).length;
}
