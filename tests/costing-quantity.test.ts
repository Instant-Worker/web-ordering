import { describe, expect, it } from "vitest";
import { costOf, foodCostShare, formatQuantity, formatShare, parseQuantity } from "@/lib/costing/quantity";

const parsed = (input: string, options?: { allowZero?: boolean }) => {
  const result = parseQuantity(input, "Jumlah", options);
  return result.ok ? result.value : result.error;
};

describe("ingredient quantities in thousandths of a unit", () => {
  it("reads whole numbers, comma decimals and dot thousands", () => {
    expect(parsed("18")).toBe(18_000);
    expect(parsed(" 0,5 ")).toBe(500);
    expect(parsed("0,125")).toBe(125);
    expect(parsed("1.000")).toBe(1_000_000);
    expect(parsed("1.000,25")).toBe(1_000_250);
    expect(parsed("2500")).toBe(2_500_000);
  });

  it("refuses what it would have to guess or round", () => {
    expect(parsed("0,0005")).toMatch(/3 angka di belakang koma/);
    expect(parsed("1.5")).toMatch(/harus angka/);
    expect(parsed("1,000.5")).toMatch(/harus angka/);
    expect(parsed("-3")).toMatch(/harus angka/);
    expect(parsed("abc")).toMatch(/harus angka/);
    expect(parsed("")).toMatch(/harus angka/);
    expect(parsed("0")).toMatch(/lebih dari 0/);
    expect(parsed("0", { allowZero: true })).toBe(0);
  });

  it("refuses more than a million units", () => {
    expect(parsed("1.000.000")).toBe(1_000_000_000);
    expect(parsed("1.000.000,001")).toMatch(/terlalu besar/);
    expect(parsed("99999999999999999999")).toMatch(/terlalu besar/);
  });

  it("writes quantities back in the notation staff type", () => {
    expect(formatQuantity(18_000, "g")).toBe("18 g");
    expect(formatQuantity(500, "pcs")).toBe("0,5 pcs");
    expect(formatQuantity(1_000_250, "ml")).toBe("1.000,25 ml");
    expect(formatQuantity(-18_000, "g")).toBe("-18 g");
  });
});

describe("cost in integer rupiah", () => {
  it("prices a quantity from the pack it was bought in", () => {
    // 18 g of coffee bought at Rp250.000 per 1.000 g.
    expect(costOf(18_000, 250_000, 1_000_000)).toBe(4_500);
    // 180 ml of milk at Rp21.000 per litre.
    expect(costOf(180_000, 21_000, 1_000_000)).toBe(3_780);
    // One egg from a tray of 30 at Rp58.000.
    expect(costOf(1_000, 58_000, 30_000)).toBe(1_933);
  });

  it("keeps cheap ingredients that a rupiah-per-unit price would round to nothing", () => {
    // Water at Rp4.000 per 10 litres is Rp0,4 per ml: 250 ml still costs Rp100.
    expect(costOf(250_000, 4_000, 10_000_000)).toBe(100);
    expect(costOf(1_000, 4_000, 10_000_000)).toBe(0);
  });

  it("rounds half up once, exactly, also past the range of a float", () => {
    expect(costOf(1_000, 1, 2_000)).toBe(1); // 0,5 → 1
    expect(costOf(1_000, 1, 3_000)).toBe(0); // 0,33 → 0
    expect(costOf(-1_000, 1, 2_000)).toBe(-1);
    // 10^9 × 10^9 overflows a double's exact range; BigInt keeps it exact.
    expect(costOf(1_000_000_000, 999_999_999, 1_000_000_000)).toBe(999_999_999);
    expect(costOf(999_999_999, 1_000_000_000, 1_000_000_000)).toBe(999_999_999);
  });

  it("refuses fractional input instead of computing with it", () => {
    expect(() => costOf(0.5, 1_000, 1_000)).toThrow(RangeError);
    expect(() => costOf(1_000, 1_000, 0)).toThrow(RangeError);
  });
});

describe("food cost as a share of the price", () => {
  it("is basis points, rounded half up", () => {
    expect(foodCostShare(8_280, 30_000)).toBe(2_760);
    expect(foodCostShare(1, 3)).toBe(3_333);
    expect(foodCostShare(1, 8)).toBe(1_250);
    expect(formatShare(2_760)).toBe("27,6%");
    expect(formatShare(3_333)).toBe("33,3%");
    expect(formatShare(1_255)).toBe("12,6%");
    expect(formatShare(0)).toBe("0,0%");
  });

  it("has no share without a recipe or without a price, so it never reads as 0%", () => {
    expect(foodCostShare(null, 30_000)).toBeNull();
    expect(foodCostShare(4_500, 0)).toBeNull();
    // A recipe whose ingredients cost nothing is a real 0%.
    expect(foodCostShare(0, 30_000)).toBe(0);
  });
});

describe("delivery price preview (#256)", () => {
  it("quotes the new price for the quantity typed, next to the price in use for that quantity", async () => {
    const { deliveryPriceText } = await import("@/lib/costing/badge");
    // In use: Rp75.000 per 5.000 g (Rp15 per g). Typed: Rp50.000 for 1.000 g. The old text said
    // "Harga baru Rp250.000 per 5.000 g", a number nobody typed.
    const text = deliveryPriceText({ packCost: 75_000, packQtyMilli: 5_000_000 }, { packCost: 50_000, packQtyMilli: 1_000_000 }, "g");
    expect(text).toMatch(/^Harga baru Rp\s?50\.000 per 1\.000 g \(sekarang Rp\s?15\.000 per 1\.000 g\)\.$/);
    expect(text).not.toContain("250.000");
    expect(text).not.toContain("5.000 g");
    // Same pack size: both sides read per that size.
    expect(deliveryPriceText({ packCost: 250_000, packQtyMilli: 1_000_000 }, { packCost: 240_000, packQtyMilli: 1_000_000 }, "g")).toMatch(
      /^Harga baru Rp\s?240\.000 per 1\.000 g \(sekarang Rp\s?250\.000 per 1\.000 g\)\.$/,
    );
  });
});

describe("items without a recipe (#254)", () => {
  it("counts menu items with no cost, once each, and leaves customization choices out", async () => {
    const { itemsWithoutRecipe } = await import("@/lib/costing/badge");
    const dishes = [
      { id: "latte", kind: "item" },
      { id: "teh", kind: "item" },
      { id: "nasi", kind: "item" },
      { id: "less-ice", kind: "modifier" },
    ];
    expect(itemsWithoutRecipe(dishes, new Map([["latte", {}]]))).toBe(2);
    expect(itemsWithoutRecipe(dishes, new Set(["latte", "teh", "nasi"]))).toBe(0);
  });
});

describe("channel words in food-cost sentences (review of #265)", () => {
  it("names every order-list channel from its label, lower-cased for own channels", async () => {
    const { readFileSync } = await import("node:fs");
    const { channelWord, priceBasisText } = await import("@/lib/costing/badge");
    const { CHANNEL_LABELS } = await import("@/lib/reports/labels");
    // Every channel the database knows has a label, so none falls through to its raw code. Compared
    // per kind, so a channel put in the wrong group fails (review of #279): an own channel reads as a
    // lower-cased word, a partner keeps its brand exactly.
    const seeded = [...readFileSync("db/migrations/0002_reference_data.sql", "utf8").matchAll(/\('([a-z_]+)', '(own|aggregator)'\)/g)].map((m) => ({
      code: m[1],
      kind: m[2],
    }));
    expect(seeded.filter((c) => c.kind === "own").length).toBeGreaterThan(0);
    expect(seeded.filter((c) => c.kind === "aggregator").length).toBeGreaterThan(0);
    for (const { code, kind } of seeded) {
      expect(CHANNEL_LABELS[code], code).toBeDefined();
      expect(channelWord(code), code).toBe(kind === "own" ? CHANNEL_LABELS[code].toLowerCase() : CHANNEL_LABELS[code]);
    }
    expect(channelWord("takeaway")).toBe("bawa pulang");
    expect(channelWord("dine_in")).toBe("makan di tempat");
    expect(channelWord("gofood")).toBe("GoFood");
    expect(priceBasisText({ price: 30_000, channel: null })).toMatch(/^harga Rp\s?30\.000$/);
  });
});

describe("food-cost note above the menu list (review of #265)", () => {
  it("says the branch's own price, or the base price where the branch sets none", async () => {
    const { foodCostBasisNote } = await import("@/lib/costing/badge");
    expect(foodCostBasisNote("Tebet", 0)).toBe(
      "Food cost dihitung dengan harga beli cabang Tebet dan harga jual cabang ini, atau harga dasar menu bila cabang belum punya harga sendiri.",
    );
    expect(foodCostBasisNote("Tebet", 3)).toMatch(/sendiri\. 3 item menu belum punya resep\.$/);
    expect(foodCostBasisNote(null, 0)).toBe("Food cost dihitung dengan harga beli merchant dan harga dasar menu.");
  });
});

// #455 (PM 19 Okt): one count, no tag per row; the count is a link that filters the Menu list.
describe("items without a recipe on the Menu list", () => {
  it("names the count as a link and keeps only menu items without a recipe", async () => {
    const { WITHOUT_RECIPE_FILTER, menuFilterHref, withoutRecipeLabel, withoutRecipeOnly } = await import("@/lib/costing/badge");
    expect(withoutRecipeLabel(12)).toBe("12 item belum ada resep");
    expect(menuFilterHref("nostro", true)).toBe(`/admin/m/nostro/menu?resep=${WITHOUT_RECIPE_FILTER}`);
    expect(menuFilterHref("nostro", false)).toBe("/admin/m/nostro/menu");
    const dishes = [
      { id: "kopi", kind: "item" },
      { id: "teh", kind: "item" },
      { id: "boba", kind: "modifier" },
    ];
    expect(withoutRecipeOnly(dishes, new Set(["kopi"])).map((d) => d.id)).toEqual(["teh"]);
  });
});
