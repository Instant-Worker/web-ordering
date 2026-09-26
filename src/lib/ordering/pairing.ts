import type { CartLine, MenuItem, MenuSnapshot } from "@/types/ordering";

/**
 * Suggests dishes that go with what is already in the cart, using the store's
 * pairing rules. Only available dishes that are not in the cart are returned,
 * featured dishes and dishes with their own photo first. Featured dishes also
 * fill any remaining slots unless `includeFeatured` is false.
 */
export function getPairingSuggestions(
  menu: MenuSnapshot,
  lines: Pick<CartLine, "menuItemId">[],
  { limit = 6, includeFeatured = true }: { limit?: number; includeFeatured?: boolean } = {},
): MenuItem[] {
  const itemsById = new Map(menu.menuItems.map((menuItem) => [menuItem.id, menuItem]));
  const inCart = new Set(lines.map((line) => line.menuItemId));
  const cartSections = new Set(
    lines.map((line) => itemsById.get(line.menuItemId)?.section).filter((section): section is string => Boolean(section)),
  );

  const wantedSections: string[] = [];
  for (const rule of menu.pairingRules) {
    if (!cartSections.has(rule.whenSection)) continue;
    if (rule.suggestSections.some((section) => cartSections.has(section))) continue;
    for (const section of rule.suggestSections) {
      if (!wantedSections.includes(section)) wantedSections.push(section);
    }
  }

  const canSuggest = (menuItem: MenuItem | undefined): menuItem is MenuItem =>
    Boolean(menuItem && menuItem.available && !inCart.has(menuItem.id));

  const featured = menu.featuredMenuItemIds.map((id) => itemsById.get(id)).filter(canSuggest);
  const featuredIds = new Set(featured.map((menuItem) => menuItem.id));

  const paired = wantedSections.flatMap((section) =>
    menu.menuItems
      .filter((menuItem) => menuItem.section === section && canSuggest(menuItem))
      .sort((a, b) => rank(b, featuredIds) - rank(a, featuredIds)),
  );

  const suggestions: MenuItem[] = [];
  for (const menuItem of [...interleave(paired, wantedSections), ...(includeFeatured ? featured : [])]) {
    if (suggestions.length >= limit) break;
    if (!suggestions.some((suggestion) => suggestion.id === menuItem.id)) suggestions.push(menuItem);
  }
  return suggestions;
}

function rank(menuItem: MenuItem, featuredIds: Set<string>): number {
  return (featuredIds.has(menuItem.id) ? 2 : 0) + (menuItem.hasDishPhoto ? 1 : 0);
}

/** Alternates sections so a food order sees both a cold and a hot drink early. */
function interleave(items: MenuItem[], sections: string[]): MenuItem[] {
  const queues = sections.map((section) => items.filter((menuItem) => menuItem.section === section));
  const result: MenuItem[] = [];
  while (queues.some((queue) => queue.length)) {
    for (const queue of queues) {
      const next = queue.shift();
      if (next) result.push(next);
    }
  }
  return result;
}
