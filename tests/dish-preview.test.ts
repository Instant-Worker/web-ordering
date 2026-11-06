import { describe, expect, it } from "vitest";
import { UNNAMED_DISH, applyDishForm, guestItem, quickAddDraft, type DishDraft } from "@/lib/menu/dish-preview";
import { GUEST_OPTION_QTY_MAX } from "@/lib/ordering/guest-order";
import type { ReusableGroup } from "@/lib/menu/reusable-groups";

/** Kopi Susu Gula Aren as seeded, with a required sugar choice and an optional extra shot. */
function kopiSusu(): DishDraft {
  return {
    id: "d1",
    merchantId: "m1",
    name: "Kopi Susu Gula Aren",
    nameEn: null,
    description: null,
    descriptionEn: null,
    price: 28000,
    isActive: true,
    photoUrl: "https://img.test/kopi.webp",
    groups: [
      {
        id: "g-sugar",
        name: "Level gula",
        nameEn: "Sugar level",
        minSelect: 1,
        maxSelect: 1,
        options: [
          { id: "o-less", name: "Less sugar", nameEn: null, priceDelta: 0, isActive: true },
          { id: "o-normal", name: "Normal", nameEn: null, priceDelta: 0, isActive: true },
        ],
      },
      {
        id: "g-shot",
        name: "Tambahan",
        nameEn: null,
        minSelect: 0,
        maxSelect: 2,
        options: [
          { id: "o-shot", name: "Extra shot", nameEn: null, priceDelta: 6000, isActive: true },
          { id: "o-oat", name: "Oat milk", nameEn: null, priceDelta: 8000, isActive: false },
        ],
      },
    ],
  };
}

describe("guestItem", () => {
  it("builds the guest menu item the way Servana Order does", () => {
    const item = guestItem(kopiSusu());
    expect(item).toMatchObject({ name: "Kopi Susu Gula Aren", priceRupiah: 28000, hasDishPhoto: true, imageSrc: "https://img.test/kopi.webp", available: true });
    expect(item.modifierGroups.map((g) => [g.name, g.nameEn, g.minSelections, g.maxSelections, g.modifierOptions.map((o) => o.name)])).toEqual([
      ["Level gula", "Sugar level", 1, 1, ["Less sugar", "Normal"]],
      ["Tambahan", undefined, 0, 2, ["Extra shot"]],
    ]);
  });

  it("carries a default option and how often an option may be taken, capped like the guest page (#526)", () => {
    const draft = kopiSusu();
    draft.groups[1].options[0] = { ...draft.groups[1].options[0], isDefault: true, maxQty: 3 };
    draft.groups[1].options[1] = { ...draft.groups[1].options[1], isActive: true, maxQty: 99 };
    const [shot, oat] = guestItem(draft).modifierGroups![1].modifierOptions;
    expect(shot).toMatchObject({ isDefault: true, maxQty: 3 });
    expect(oat.isDefault).toBeUndefined();
    expect(oat.maxQty).toBe(GUEST_OPTION_QTY_MAX);
    // Once, and not default, is left unsaid, as on the guest page.
    const plain = guestItem(kopiSusu()).modifierGroups![0].modifierOptions[0];
    expect(plain.maxQty).toBeUndefined();
    expect(plain.isDefault).toBeUndefined();
  });

  it("is available when one option taken up to 3 times fills a group of 3, as on the guest page (ORD-13)", () => {
    const draft = kopiSusu();
    draft.groups[0] = { ...draft.groups[0], minSelect: 3, maxSelect: 3, options: [{ ...draft.groups[0].options[0], maxQty: 3 }] };
    expect(guestItem(draft).available).toBe(true);
    draft.groups[0].options[0].maxQty = 2;
    expect(guestItem(draft).available).toBe(false);
  });

  it("shows a dish without a photo or name in the plain layout, sold out when a required group cannot be filled", () => {
    const draft = kopiSusu();
    draft.name = " ";
    draft.photoUrl = null;
    draft.groups[0].options.forEach((option) => (option.isActive = false));
    const item = guestItem(draft);
    expect(item).toMatchObject({ name: UNNAMED_DISH, hasDishPhoto: false, available: false });
  });
});

describe("applyDishForm", () => {
  const info = (fields: [string, string][]) => [["name", "Kopi Susu"], ["description", ""], ["nameEnShown", ""], ["nameEn", ""], ...fields] as [string, string][];

  it("reads the info form: name, description, English, formatted price and the active switch", () => {
    const draft = applyDishForm(kopiSusu(), info([["basePrice", "Rp 30.000"], ["description", " Espresso, susu "], ["nameEn", "Palm sugar latte"]]));
    expect(draft).toMatchObject({ name: "Kopi Susu", description: "Espresso, susu", nameEn: "Palm sugar latte", price: 30000, isActive: false });
    expect(applyDishForm(draft, info([["basePrice", "30,5"], ["isActive", "on"]]))).toMatchObject({ price: null, isActive: true });
  });

  it("follows a group's unsaved rule and an option's unsaved price", () => {
    let draft = applyDishForm(kopiSusu(), [["groupId", "g-shot"], ["name", "Ekstra"], ["nameEn", "Extras"], ["minSelect", "1"], ["maxSelect", "3"]]);
    draft = applyDishForm(draft, [["optionId", "o-shot"], ["priceDelta", "7.000"], ["maxQty", "1"]]);
    expect(draft.groups[1]).toMatchObject({ name: "Ekstra", nameEn: "Extras", minSelect: 1, maxSelect: 3 });
    expect(draft.groups[1].options[0].priceDelta).toBe(7000);
    // A price that does not read as rupiah keeps the last good one.
    expect(applyDishForm(draft, [["optionId", "o-shot"], ["priceDelta", "7,5"]]).groups[1].options[0].priceDelta).toBe(7000);
  });

  it("adds the new-group form as the last group once it has a name and a choice", () => {
    const empty = applyDishForm(kopiSusu(), [["name", "Topping"], ["minSelect", "0"], ["maxSelect", "2"], ["optionName", ""], ["optionPrice", ""]]);
    expect(empty.groups).toHaveLength(2);
    const draft = applyDishForm(kopiSusu(), [
      ["name", "Topping"],
      ["minSelect", "0"],
      ["maxSelect", "2"],
      ["optionName", "Boba"],
      ["optionPrice", "5000"],
      ["optionName", ""],
      ["optionPrice", "9000"],
      ["optionName", "Jelly"],
      ["optionPrice", ""],
    ]);
    expect(draft.groups[2]).toMatchObject({ name: "Topping", minSelect: 0, maxSelect: 2 });
    expect(draft.groups[2].options.map((o) => [o.name, o.priceDelta])).toEqual([["Boba", 5000], ["Jelly", 0]]);
  });

  it("ignores forms the preview does not show", () => {
    const draft = kopiSusu();
    expect(applyDishForm(draft, [["row", "s1:dine_in"], ["price:s1:dine_in", "1"]])).toEqual(draft);
  });
});

describe("quickAddDraft", () => {
  const sugar: ReusableGroup = {
    id: "g-sugar",
    name: "Level gula",
    nameEn: null,
    minSelect: 1,
    maxSelect: 1,
    dishIds: ["a", "b", "c", "d"],
    presentOn: ["a", "b", "c", "d"],
    options: [
      { childDishId: "less", name: "Less sugar", nameEn: null, priceDelta: 0, maxQty: 1, isDefault: false, isActive: true, overrides: [] },
      { childDishId: "normal", name: "Normal", nameEn: null, priceDelta: 0, maxQty: 1, isDefault: true, isActive: true, overrides: [] },
    ],
  };
  const topping: ReusableGroup = { ...sugar, id: "g-topping", name: "Topping", minSelect: 0, maxSelect: 2, dishIds: ["a"] };

  it("shows the typed name and price and only the picked groups", () => {
    const draft = quickAddDraft("m1", [["name", "Es Teh"], ["basePrice", "8.000"], ["groupIds", "g-topping"]], [sugar, topping], "blob:x");
    expect(draft).toMatchObject({ name: "Es Teh", price: 8000, photoUrl: "blob:x" });
    expect(draft.groups.map((g) => g.name)).toEqual(["Topping"]);
    expect(guestItem(draft).modifierGroups[0].modifierOptions.map((o) => o.id)).toEqual(["g-topping:less", "g-topping:normal"]);
  });

  it("reads an empty price as Rp0 and a broken one as unreadable", () => {
    expect(quickAddDraft("m1", [["name", ""], ["basePrice", ""]], [], null).price).toBe(0);
    expect(quickAddDraft("m1", [["basePrice", "8,5"]], [], null).price).toBeNull();
  });
});
