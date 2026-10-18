import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { RecipeEditor, type RecipePriceSet } from "@/components/admin/RecipeEditor";

/*
 * The recipe editor's own arithmetic and its wording (#150). The client recomputes the same integer
 * costOf the server uses, so a wrong sum here is a wrong food cost on screen.
 */

const action = async () => ({});

const ingredients = [
  { id: "beans", name: "Biji kopi", unit: "g" as const },
  { id: "milk", name: "Susu", unit: "ml" as const },
];

const priceSet: RecipePriceSet = {
  storeId: "store-1",
  storeName: "Tebet",
  timezone: "Asia/Jakarta",
  prices: {
    beans: { packCost: 250_000, packQtyMilli: 1_000_000, pricedAt: new Date("2026-10-01T00:00:00Z"), source: "merchant", stale: false },
    milk: { packCost: 21_000, packQtyMilli: 1_000_000, pricedAt: new Date("2026-10-01T00:00:00Z"), source: "merchant", stale: false },
  },
  optionCosts: {},
  sellingPrice: null,
};

const lines = [
  { ingredientId: "beans", qtyMilli: 18_000 },
  { ingredientId: "milk", qtyMilli: 180_000 },
];

function render(props: Partial<Parameters<typeof RecipeEditor>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(RecipeEditor, {
      action,
      dishName: "Cafe Latte",
      ingredients,
      lines,
      price: 30_000,
      canEdit: true,
      priceSets: [priceSet],
      options: [],
      menuHref: "/admin/m/cafe/menu",
      ...props,
    }),
  );
}

describe("recipe editor costs", () => {
  it("costs each line, sums the portion, and shows its share of the price", () => {
    const html = render();
    // 18 g at Rp250/g is Rp4.500; 180 ml at Rp21/l is Rp3.780; Rp8.280 of Rp30.000 is 27,6%.
    expect(html).toContain("4.500");
    expect(html).toContain("3.780");
    expect(html).toContain("8.280");
    expect(html).toContain("27,6%");
    // What is left for other costs and profit: 30.000 − 8.280.
    expect(html).toContain("21.720");
    expect(html).toContain("Modal per porsi");
  });

  it("keeps an open-price item a per-portion cost, with no share to compare against", () => {
    // An open-price item has no price, so there is no share and nothing "left over", but the cost is
    // still what one portion costs: it is a menu item, not a guest option.
    const html = render({ price: null });
    expect(html).toContain("Modal per porsi");
    expect(html).toContain("8.280");
    expect(html).not.toContain("Biaya per pilihan");
    expect(html).not.toContain("Ditambahkan ke modal item menu");
    expect(html).not.toContain("dari harga");
  });

  it("calls a guest option's cost per option, added to the items that offer it", () => {
    const html = render({ price: null, perOption: true });
    expect(html).toContain("Biaya per pilihan");
    expect(html).toContain("Ditambahkan ke modal item menu yang memakai pilihan ini.");
    expect(html).not.toContain("Modal per porsi");
  });

  it("names the base price when the branch has no price of its own", () => {
    const html = render();
    expect(html).toMatch(/27,6% dari harga Rp\s?30\.000/);
  });

  it("reads a price date and its source without a stray space before the comma (#256)", () => {
    const html = render();
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toContain(", harga merchant");
    expect(text).not.toMatch(/\s,\s?harga merchant/);
  });

  it("sends no cost or purchase price to a role that may not see them", () => {
    const html = render({ priceSets: [], canEdit: false });
    expect(html).not.toContain("Modal per porsi");
    expect(html).not.toContain("4.500");
    expect(html).not.toContain("8.280");
  });

  it("divides by the chosen branch's own price, as the menu list's badge does (review of #186)", () => {
    // The branch sells the item at Rp38.000, not the base Rp30.000: Rp8.280 of Rp38.000 is 21,8%.
    const html = render({ priceSets: [{ ...priceSet, sellingPrice: { price: 38_000, channel: "takeaway" } }] });
    expect(html).toContain("21,8%");
    // It names the price it is a share of (#256), so the owner does not divide by the base price.
    expect(html).toContain("21,8% dari harga bawa pulang Rp");
    expect(html).toMatch(/dari harga bawa pulang Rp\s?38\.000/);
    expect(html).not.toContain("27,6%");
    expect(html).toContain("29.720");
  });

  it("calls a cost above the price a loss per portion, not what is left", () => {
    const html = render({ priceSets: [{ ...priceSet, sellingPrice: { price: 8_000, channel: "dine_in" } }] });
    expect(html).toContain("Rugi per porsi");
    expect(html).not.toContain("Sisa untuk biaya lain dan laba");
    // 8.280 − 8.000, shown without a minus sign next to the word that says it is a loss.
    expect(html).toContain("280");
  });
});
