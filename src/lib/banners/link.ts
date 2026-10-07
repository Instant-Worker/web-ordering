import type { GuestBanner, MenuCategory, MenuItem, MenuSnapshot } from "@/types/ordering";

export interface StudioLinkIndex {
  dishes: Map<string, { name: string; isActive: boolean }>;
  categories: Map<string, string>;
}

/**
 * How Studio describes a banner's saved link. A target that was deleted (hard deletes clear the id, soft
 * deletes leave it pointing at nothing) or switched off is called out, because guests then get a plain
 * picture with nothing to tap.
 */
export function describeBannerLink(
  link: { kind: "dish" | "category"; id: string | null } | null,
  index: StudioLinkIndex,
): { text: string; problem: string | null } | null {
  if (!link) return null;
  if (link.kind === "dish") {
    const dish = link.id ? index.dishes.get(link.id) : undefined;
    if (!dish) return { text: "Dish: dihapus", problem: "Dish tujuan sudah dihapus. Tamu melihat gambar tanpa tautan; pilih tujuan baru." };
    if (!dish.isActive) return { text: `Dish: ${dish.name}`, problem: "Dish ini nonaktif, jadi banner tampil tanpa tautan." };
    return { text: `Dish: ${dish.name}`, problem: null };
  }
  const category = link.id ? index.categories.get(link.id) : undefined;
  if (!category) return { text: "Kategori: dihapus", problem: "Kategori tujuan sudah dihapus. Tamu melihat gambar tanpa tautan; pilih tujuan baru." };
  return { text: `Kategori: ${category}`, problem: null };
}

export type BannerTarget = { kind: "dish"; menuItem: MenuItem } | { kind: "category"; category: MenuCategory } | null;

/**
 * What tapping a banner opens on this menu. A dish or category the guest cannot see here (deleted,
 * turned off, off its schedule, hidden sold out, or a category with no dishes shown) gives null, and the
 * slide shows as a plain picture instead of a button that does nothing.
 */
export function resolveBannerTarget(banner: GuestBanner, menu: MenuSnapshot, shownCategoryIds: Set<string>): BannerTarget {
  const link = banner.link;
  if (!link) return null;
  if (link.kind === "dish") {
    const menuItem = menu.menuItems.find((item) => item.id === link.id);
    return menuItem ? { kind: "dish", menuItem } : null;
  }
  const category = shownCategoryIds.has(link.id) ? menu.categories.find((c) => c.id === link.id) : undefined;
  return category ? { kind: "category", category } : null;
}
