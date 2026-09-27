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
  // Rules from Studio name categories by id; the bundled demo menu only has section names.
  const groupOf = (menuItem: MenuItem, byId: boolean) => (byId ? menuItem.categoryId : menuItem.section);
  const cartItems = lines.map((line) => itemsById.get(line.menuItemId)).filter((item): item is MenuItem => Boolean(item));
  const inCartGroup = (key: string, byId: boolean) => cartItems.some((item) => groupOf(item, byId) === key);

  const wanted: { key: string; byId: boolean }[] = [];
  for (const rule of menu.pairingRules) {
    const byId = Boolean(rule.whenCategoryId && rule.suggestCategoryIds);
    const when = byId ? rule.whenCategoryId! : rule.whenSection;
    const suggest = byId ? rule.suggestCategoryIds! : rule.suggestSections;
    if (!inCartGroup(when, byId)) continue;
    if (suggest.some((key) => inCartGroup(key, byId))) continue;
    for (const key of suggest) {
      if (!wanted.some((w) => w.key === key && w.byId === byId)) wanted.push({ key, byId });
    }
  }

  const canSuggest = (menuItem: MenuItem | undefined): menuItem is MenuItem =>
    Boolean(menuItem && menuItem.available && !inCart.has(menuItem.id));

  const featured = menu.featuredMenuItemIds.map((id) => itemsById.get(id)).filter(canSuggest);
  const featuredIds = new Set(featured.map((menuItem) => menuItem.id));

  const queues = wanted.map(({ key, byId }) =>
    menu.menuItems
      .filter((menuItem) => groupOf(menuItem, byId) === key && canSuggest(menuItem))
      .sort((a, b) => rank(b, featuredIds) - rank(a, featuredIds)),
  );

  const suggestions: MenuItem[] = [];
  for (const menuItem of [...interleave(queues), ...(includeFeatured ? featured : [])]) {
    if (suggestions.length >= limit) break;
    if (!suggestions.some((suggestion) => suggestion.id === menuItem.id)) suggestions.push(menuItem);
  }
  return suggestions;
}

function rank(menuItem: MenuItem, featuredIds: Set<string>): number {
  return (featuredIds.has(menuItem.id) ? 2 : 0) + (menuItem.hasDishPhoto ? 1 : 0);
}

/** Alternates groups so a food order sees both a cold and a hot drink early. */
function interleave(groups: MenuItem[][]): MenuItem[] {
  const queues = groups.map((group) => [...group]);
  const result: MenuItem[] = [];
  while (queues.some((queue) => queue.length)) {
    for (const queue of queues) {
      const next = queue.shift();
      if (next) result.push(next);
    }
  }
  return result;
}
