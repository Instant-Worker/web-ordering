import type { Locale } from "./copy";
import type { MenuItem, MenuSnapshot, MenuTag } from "@/types/ordering";

/** A label's name in the guest's language. Without an English name the merchant's Indonesian name is shown. */
export function tagName(tag: MenuTag, locale: Locale): string {
  return locale === "en" && tag.nameEn ? tag.nameEn : tag.name;
}

/** A dish's labels in the merchant's order, skipping any the menu does not carry. */
export function tagsOf(menu: MenuSnapshot, menuItem: MenuItem): MenuTag[] {
  const ids = new Set(menuItem.tagIds ?? []);
  return (menu.tags ?? []).filter((tag) => ids.has(tag.id));
}

/** The dishes a guest sees with one label chosen; no label means every dish. */
export function filterByTag<T extends Pick<MenuItem, "tagIds">>(menuItems: T[], tagId: string | null): T[] {
  if (!tagId) return menuItems;
  return menuItems.filter((menuItem) => menuItem.tagIds?.includes(tagId));
}
