import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PickedOptions } from "@/components/ordering/PickedOptions";
import { guestItem, type DishDraft } from "@/lib/menu/dish-preview";
import { pickedTree } from "@/lib/ordering/customization";
import type { ModifierGroup, SelectedModifierOption } from "@/types/ordering";

/*
 * Follow-ups to #364 from Hermes's review of #386: the cart and checkout list nested picks stepped in,
 * and Studio's preview phone shows the levels under an option the way the guest menu does.
 */

const pick = (id: string, name: string, parentOptionIds?: string[]): SelectedModifierOption => ({
  modifierGroupId: `g-${id}`,
  modifierGroupName: "Grup",
  modifierOptionId: id,
  modifierOptionName: name,
  priceDeltaRupiah: 0,
  ...(parentOptionIds ? { parentOptionIds } : {}),
});

// As resolveSelectedModifierOptions lists them: parents before the picks under them, in menu order.
const nested = [
  pick("ayam", "Ayam"),
  pick("paha", "Paha", ["ayam"]),
  pick("matah", "Sambal Matah", ["ayam", "paha"]),
  pick("ijo", "Sambal Ijo", ["ayam", "paha"]),
  pick("teh", "Es Teh"),
  pick("kerupuk", "Kerupuk"),
];
const render = (options: SelectedModifierOption[], as: "p" | "small", empty?: string) =>
  renderToStaticMarkup(createElement(PickedOptions, { options, as, empty }));

describe("nested picks in the cart and at checkout (#364 follow-up)", () => {
  it("builds the tree of picks, each under the option it was picked under", () => {
    expect(pickedTree(nested).map((node) => [node.name, node.children.map((child) => [child.name, child.children.map((c) => c.name)])])).toEqual([
      ["Ayam", [["Paha", ["Sambal Matah", "Sambal Ijo"]]]],
      ["Es Teh", []],
      ["Kerupuk", []],
    ]);
  });

  it("lists picks with choices under them stepped in, and neighbours without choices on one line", () => {
    expect(render(nested, "p")).toBe(
      '<ul class="picked-options"><li>Ayam<ul><li>Paha<ul><li>Sambal Matah, Sambal Ijo</li></ul></li></ul></li><li>Es Teh, Kerupuk</li></ul>',
    );
  });

  it("keeps a line without levels exactly as before, and says when nothing was picked", () => {
    expect(render([pick("teh", "Es Teh"), pick("kerupuk", "Kerupuk")], "p")).toBe("<p>Es Teh, Kerupuk</p>");
    expect(render([pick("teh", "Es Teh")], "small")).toBe("<small>Es Teh</small>");
    expect(render([], "p", "Tanpa pilihan")).toBe("<p>Tanpa pilihan</p>");
    expect(render([], "small")).toBe("");
  });
});

describe("Studio's preview phone below level 1 (#364 follow-up)", () => {
  const sambal: ModifierGroup = {
    id: "g-sambal",
    name: "Sambal",
    helperText: "",
    minSelections: 1,
    maxSelections: 2,
    modifierOptions: [{ id: "o-matah", name: "Sambal Matah", priceDeltaRupiah: 1000 }],
  };
  const draft = (complete: boolean): DishDraft => ({
    id: "d1",
    merchantId: "m1",
    name: "Paket Hemat",
    nameEn: null,
    description: null,
    descriptionEn: null,
    price: 35000,
    isActive: true,
    photoUrl: null,
    groups: [
      {
        id: "g-lauk",
        name: "Lauk",
        nameEn: null,
        minSelect: 1,
        maxSelect: 1,
        options: [
          { id: "o-ayam", name: "Ayam", nameEn: null, priceDelta: 8000, isActive: true, below: { groups: [sambal], complete } },
          { id: "o-tempe", name: "Tempe", nameEn: null, priceDelta: 0, isActive: true, below: { groups: [], complete: true } },
        ],
      },
    ],
  });

  it("carries the saved groups under an option, as the guest menu does", () => {
    const [lauk] = guestItem(draft(true)).modifierGroups;
    expect(lauk.modifierOptions[0].modifierGroups).toEqual([sambal]);
    expect(Object.keys(lauk.modifierOptions[1])).not.toContain("modifierGroups");
  });

  it("hides an option a guest could not finish, as the guest menu does", () => {
    const item = guestItem(draft(false));
    expect(item.modifierGroups[0].modifierOptions.map((o) => o.name)).toEqual(["Tempe"]);
    expect(item.available).toBe(true);
  });
});
