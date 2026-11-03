import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { dishNotes } from "@/components/admin/DishPreview";
import { PickedOptions } from "@/components/ordering/PickedOptions";
import type { DishDraft } from "@/lib/menu/dish-preview";
import { placedPicks } from "@/lib/ordering/customization";

/*
 * Hermes's minors on #430 (#364): the order's own success and status pages step nested picks in, as the
 * cart and checkout do, and Studio's preview says why it hides an option a guest could not finish.
 */

const render = (names: string[], parents?: (number | null)[]) =>
  renderToStaticMarkup(createElement(PickedOptions, { options: placedPicks(names, parents), as: "small" }));

describe("nested picks on the placed order (#364)", () => {
  it("steps each option in under the one it was picked under, from the order's own rows", () => {
    // As the server lists them: by depth, so parents come first.
    expect(render(["Ayam", "Es Teh", "Paha", "Sambal Matah", "Sambal Ijo"], [null, null, 0, 2, 2])).toBe(
      '<ul class="picked-options"><li>Ayam<ul><li>Paha<ul><li>Sambal Matah, Sambal Ijo</li></ul></li></ul></li><li>Es Teh</li></ul>',
    );
  });

  it("prints an order without levels, or from a page before this change, as it always did", () => {
    expect(render(["Gula Aren", "Oat Milk"], [null, null])).toBe("<small>Gula Aren, Oat Milk</small>");
    expect(render(["Gula Aren", "Oat Milk"])).toBe("<small>Gula Aren, Oat Milk</small>");
    expect(render([])).toBe("");
  });

  it("writes an option taken more than once as 3× A, and one taken once as before (#526)", () => {
    const withQtys = (names: string[], parents: (number | null)[], qtys: number[]) =>
      renderToStaticMarkup(createElement(PickedOptions, { options: placedPicks(names, parents, qtys), as: "small" }));
    expect(withQtys(["Boba", "Jelly"], [null, null], [3, 1])).toBe("<small>3× Boba, Jelly</small>");
    expect(withQtys(["Boba"], [null], [])).toBe("<small>Boba</small>");
  });

  it("treats a parent index it cannot follow as level 1 rather than loop or drop the pick", () => {
    expect(render(["A", "B"], [1, 0])).toContain("A");
    expect(render(["A"], [5])).toBe("<small>A</small>");
  });
});

describe("Studio's preview notes (#364)", () => {
  it("names an option hidden because a required choice below it cannot be filled, and its group", () => {
    const draft: DishDraft = {
      id: "d1", merchantId: "m1", name: "Paket Hemat", nameEn: null, description: null, descriptionEn: null, price: 35000, isActive: true,
      photoUrl: "https://img.test/paket.webp",
      groups: [{
        id: "g-lauk", name: "Lauk", nameEn: null, minSelect: 1, maxSelect: 1,
        options: [
          { id: "o-ayam", name: "Ayam", nameEn: null, priceDelta: 8000, isActive: true, below: { groups: [], complete: false } },
          { id: "o-tempe", name: "Tempe", nameEn: null, priceDelta: 0, isActive: true },
        ],
      }],
    };
    expect(dishNotes(draft)).toEqual(["Ayam di grup Lauk tidak tampil untuk tamu: ada pilihan wajib di bawahnya yang belum bisa dipilih."]);
  });
});
