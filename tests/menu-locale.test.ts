import { describe, expect, it } from "vitest";
import { localizeCartLines, localizeMenu, localizeOrderItems, pickLocalized } from "@/lib/ordering/menu-locale";
import type { CartLine, MenuItem, MenuSnapshot } from "@/types/ordering";

// Nostro-shaped: one dish fully translated, one with only an English name, one untranslated.
const latte: MenuItem = {
  id: "dish-latte",
  tenantId: "m1",
  categoryId: "cat-kopi",
  section: "Kopi Susu",
  name: "Es Kopi Susu Gula Aren",
  nameEn: "Iced Palm Sugar Latte",
  description: "Espresso, susu segar, gula aren.",
  descriptionEn: "Espresso, fresh milk, palm sugar.",
  priceRupiah: 32000,
  artworkTone: "gold",
  imageSrc: "https://img.test/latte.webp",
  imageAlt: "Es Kopi Susu Gula Aren",
  imageSource: "MERCHANT",
  hasDishPhoto: true,
  animationVariant: "drift",
  available: true,
  modifierGroups: [
    {
      id: "grp-size",
      name: "Ukuran",
      nameEn: "Size",
      helperText: "",
      minSelections: 1,
      maxSelections: 1,
      modifierOptions: [
        { id: "opt-besar", name: "Besar", nameEn: "Large", priceDeltaRupiah: 5000 },
        { id: "opt-sedang", name: "Sedang", priceDeltaRupiah: 0 },
      ],
    },
    {
      id: "grp-gula",
      name: "Level gula",
      helperText: "",
      minSelections: 0,
      maxSelections: 1,
      modifierOptions: [{ id: "opt-less", name: "Kurang manis", nameEn: "Less sweet", priceDeltaRupiah: 0 }],
    },
  ],
};
const croissant: MenuItem = {
  ...latte,
  id: "dish-croissant",
  categoryId: "cat-pastry",
  section: "Pastry",
  name: "Croissant Mentega",
  nameEn: "Butter Croissant",
  descriptionEn: undefined,
  description: "Dipanggang setiap pagi.",
  imageAlt: "Croissant di piring",
  modifierGroups: [],
};
const tubruk: MenuItem = {
  ...latte,
  id: "dish-tubruk",
  name: "Kopi Tubruk",
  nameEn: undefined,
  description: undefined,
  descriptionEn: undefined,
  imageAlt: "Kopi Tubruk",
  modifierGroups: [],
};
const menu: MenuSnapshot = {
  id: "db:store:dine_in",
  tenantId: "m1",
  source: "DATABASE",
  categories: [
    { id: "all", name: "All" },
    { id: "cat-kopi", name: "Kopi Susu", nameEn: "Milk Coffee", section: "Kopi Susu" },
    { id: "cat-pastry", name: "Pastry", section: "Pastry" },
  ],
  menuItems: [latte, croissant, tubruk],
  featuredMenuItemIds: ["dish-latte"],
  pairingRules: [{ whenSection: "Kopi Susu", suggestSections: ["Pastry"], whenCategoryId: "cat-kopi", suggestCategoryIds: ["cat-pastry"] }],
};

describe("pickLocalized", () => {
  it("uses English on EN when there is English, and the Indonesian text otherwise", () => {
    expect(pickLocalized("Besar", "Large", "en")).toBe("Large");
    expect(pickLocalized("Sedang", undefined, "en")).toBe("Sedang");
    expect(pickLocalized("Sedang", null, "en")).toBe("Sedang");
    expect(pickLocalized("Sedang", "   ", "en")).toBe("Sedang");
    expect(pickLocalized("Besar", "Large", "id")).toBe("Besar");
  });
});

describe("localizeMenu", () => {
  it("leaves the menu as it is in Indonesian", () => {
    expect(localizeMenu(menu, "id")).toBe(menu);
  });

  it("shows English per field on EN, falling back to Indonesian for each missing field", () => {
    const en = localizeMenu(menu, "en");
    const [shownLatte, shownCroissant, shownTubruk] = en.menuItems;
    expect(shownLatte).toMatchObject({ name: "Iced Palm Sugar Latte", description: "Espresso, fresh milk, palm sugar.", imageAlt: "Iced Palm Sugar Latte" });
    // English name but no English description: the description stays Indonesian.
    expect(shownCroissant).toMatchObject({ name: "Butter Croissant", description: "Dipanggang setiap pagi.", imageAlt: "Croissant di piring" });
    expect(shownTubruk).toMatchObject({ name: "Kopi Tubruk", description: undefined });

    expect(shownLatte.modifierGroups.map((g) => [g.name, g.modifierOptions.map((o) => o.name)])).toEqual([
      ["Size", ["Large", "Sedang"]],
      ["Level gula", ["Less sweet"]],
    ]);
    expect(en.categories.map((c) => [c.name, c.section])).toEqual([
      ["All", undefined],
      ["Milk Coffee", "Milk Coffee"],
      ["Pastry", "Pastry"],
    ]);
  });

  it("keeps ids, prices, availability, sections and pairing rules, which orders and suggestions depend on", () => {
    const en = localizeMenu(menu, "en");
    expect(en.menuItems.map((item) => [item.id, item.priceRupiah, item.available, item.section])).toEqual(
      menu.menuItems.map((item) => [item.id, item.priceRupiah, item.available, item.section]),
    );
    expect(en.menuItems[0].modifierGroups[0].modifierOptions.map((o) => [o.id, o.priceDeltaRupiah])).toEqual([
      ["opt-besar", 5000],
      ["opt-sedang", 0],
    ]);
    expect(en.pairingRules).toBe(menu.pairingRules);
    expect(en.featuredMenuItemIds).toBe(menu.featuredMenuItemIds);
  });
});

describe("localizeCartLines", () => {
  const line: CartLine = {
    id: "line-1",
    tenantId: "m1",
    menuSnapshotId: menu.id,
    menuItemId: "dish-latte",
    // Added while the guest read the menu in Indonesian.
    menuItemName: "Es Kopi Susu Gula Aren",
    basePriceRupiah: 32000,
    quantity: 2,
    selectedModifierOptions: [
      { modifierGroupId: "grp-size", modifierGroupName: "Ukuran", modifierOptionId: "opt-besar", modifierOptionName: "Besar", priceDeltaRupiah: 5000 },
      { modifierGroupId: "grp-size", modifierGroupName: "Ukuran", modifierOptionId: "opt-sedang", modifierOptionName: "Sedang", priceDeltaRupiah: 0 },
    ],
    note: "",
  };

  it("names cart lines in the language now shown, keeping ids and prices", () => {
    const [shown] = localizeCartLines([line], localizeMenu(menu, "en"));
    expect(shown.menuItemName).toBe("Iced Palm Sugar Latte");
    expect(shown.selectedModifierOptions.map((o) => [o.modifierGroupName, o.modifierOptionName, o.modifierOptionId, o.priceDeltaRupiah])).toEqual([
      ["Size", "Large", "opt-besar", 5000],
      ["Size", "Sedang", "opt-sedang", 0],
    ]);
    expect(shown).toMatchObject({ id: "line-1", menuItemId: "dish-latte", basePriceRupiah: 32000, quantity: 2 });
  });

  it("switches back to Indonesian, and keeps the saved names of a dish no longer on the menu", () => {
    const [english] = localizeCartLines([line], localizeMenu(menu, "en"));
    expect(localizeCartLines([english], menu)[0]).toEqual(line);
    const gone = { ...line, menuItemId: "dish-gone", menuItemName: "Menu lama" };
    expect(localizeCartLines([gone], localizeMenu(menu, "en"))[0]).toEqual(gone);
  });
});

describe("localizeOrderItems", () => {
  const items = [
    { name: "Es Kopi Susu Gula Aren", qty: 1, lineTotal: 37000, options: ["Besar", "Kurang manis"], note: null, en: { name: "Iced Palm Sugar Latte", options: ["Large", "Less sweet"] } },
    { name: "Kopi Tubruk", qty: 1, lineTotal: 15000, options: [], note: null, en: null },
  ];

  it("shows the order's English names on EN and the Indonesian snapshot otherwise", () => {
    expect(localizeOrderItems(items, "en").map((item) => [item.name, item.options])).toEqual([
      ["Iced Palm Sugar Latte", ["Large", "Less sweet"]],
      ["Kopi Tubruk", []],
    ]);
    expect(localizeOrderItems(items, "id")).toBe(items);
  });
});
