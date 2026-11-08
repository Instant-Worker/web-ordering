import type { MenuItem, MenuSnapshot } from "@/types/ordering";

export const QUICK_CHIP_COUNT = 3;

/** The dishes that get a quick chip in Kak Servi: the branch's best sellers (server data, `topSellerItemIds`) that can be ordered now. Fewer than the count, or none, when the data or the stock is not there; no chip is made up. */
export function quickChipItems(menu: Pick<MenuSnapshot, "menuItems" | "topSellerItemIds">): MenuItem[] {
  const byId = new Map(menu.menuItems.map((item) => [item.id, item]));
  return (menu.topSellerItemIds ?? [])
    .flatMap((id) => {
      const item = byId.get(id);
      return item?.available ? [item] : [];
    })
    .slice(0, QUICK_CHIP_COUNT);
}
