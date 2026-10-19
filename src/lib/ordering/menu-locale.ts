import type { Locale } from "@/lib/ordering/copy";
import type { CartLine, MenuItem, MenuSnapshot, ModifierGroup, PlacedOrderItem } from "@/types/ordering";
import { findSelectedOption } from "./customization";

/*
 * The guest's language is chosen in the browser, so the menu arrives with Indonesian and, where the
 * merchant wrote it, English text (ADR-042). These pick one per field: English on EN when there is
 * English, the Indonesian text otherwise. Ids, prices and sections never change, so orders, pairing
 * and the cart behave the same in both languages.
 */

export function pickLocalized(canonical: string, english: string | null | undefined, locale: Locale): string {
  return locale === "en" && english?.trim() ? english : canonical;
}

function localizeItem(item: MenuItem): MenuItem {
  const name = pickLocalized(item.name, item.nameEn, "en");
  return {
    ...item,
    name,
    description: item.descriptionEn?.trim() ? item.descriptionEn : item.description,
    // A photo without its own alt text is described by the dish name, which follows the language.
    imageAlt: item.imageAlt === item.name ? name : item.imageAlt,
    modifierGroups: localizeGroups(item.modifierGroups),
  };
}

/** Groups at every level, the options' own groups included (#364). */
function localizeGroups(groups: ModifierGroup[]): ModifierGroup[] {
  return groups.map((group) => ({
    ...group,
    name: pickLocalized(group.name, group.nameEn, "en"),
    modifierOptions: group.modifierOptions.map((option) => ({
      ...option,
      name: pickLocalized(option.name, option.nameEn, "en"),
      ...(option.modifierGroups ? { modifierGroups: localizeGroups(option.modifierGroups) } : {}),
    })),
  }));
}

export function localizeMenu(menu: MenuSnapshot, locale: Locale): MenuSnapshot {
  if (locale !== "en") return menu;
  return {
    ...menu,
    categories: menu.categories.map((category) => {
      const name = pickLocalized(category.name, category.nameEn, "en");
      // A database category's section is its name shown as a heading; pairing rules match on ids.
      return { ...category, name, section: category.section === category.name ? name : category.section };
    }),
    menuItems: menu.menuItems.map(localizeItem),
  };
}

/**
 * Names cart lines from the menu the guest now sees, so switching language renames what is already in
 * the cart. A line whose dish or option has left the menu keeps the name it was added with.
 */
export function localizeCartLines(lines: CartLine[], menu: MenuSnapshot): CartLine[] {
  const items = new Map(menu.menuItems.map((item) => [item.id, item]));
  return lines.map((line) => {
    const item = items.get(line.menuItemId);
    if (!item) return line;
    return {
      ...line,
      menuItemName: item.name,
      selectedModifierOptions: line.selectedModifierOptions.map((selected) => {
        const found = findSelectedOption(item.modifierGroups, selected);
        return found ? { ...selected, modifierGroupName: found.group.name, modifierOptionName: found.option.name } : selected;
      }),
    };
  });
}

/** A placed order's lines in the guest's language; the order itself keeps its Indonesian names. */
export function localizeOrderItems(items: PlacedOrderItem[], locale: Locale): PlacedOrderItem[] {
  if (locale !== "en") return items;
  return items.map((item) => (item.en ? { ...item, name: item.en.name, options: item.en.options } : item));
}
