"use client";

import { formatIdr } from "@/lib/ordering/cart";
import type { MenuItem } from "@/types/ordering";
import { useOrder } from "./OrderProvider";

/**
 * A dish's own price as the server will charge it (ADR-044), before customizations, as every menu
 * price is: a required paid option is added in the dish sheet, whose button shows the full amount. A
 * special price shows with the menu price struck through; any other running promo shows as a named
 * tag, since its saving depends on the cart.
 */
export function DishPrice({ menuItem, className }: { menuItem: MenuItem; className?: string }) {
  const { copy } = useOrder();
  const promo = menuItem.available ? menuItem.promo : undefined;
  if (!promo) return <span className={className}>{formatIdr(menuItem.priceRupiah)}</span>;
  if (promo.priceRupiah === null) {
    return (
      <span className={className ? `${className} dish-price` : "dish-price"}>
        <span>{formatIdr(menuItem.priceRupiah)}</span>
        <span className="dish-tag dish-tag--promo" title={promo.name}>
          {copy.promoNamed(promo.name)}
        </span>
      </span>
    );
  }
  const price = formatIdr(promo.priceRupiah);
  const was = formatIdr(menuItem.priceRupiah);
  return (
    <span className={className ? `${className} dish-price` : "dish-price"}>
      <span className="sr-only">{copy.promoPrice(price, was)}</span>
      <span aria-hidden="true">{price}</span>
      <s className="dish-price__was" aria-hidden="true">{was}</s>
      <span className="dish-tag dish-tag--promo" aria-hidden="true">{copy.promoTag}</span>
    </span>
  );
}
