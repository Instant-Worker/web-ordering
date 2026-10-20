import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { STORE_PRICES_HEADING, notSoldSentence } from "@/lib/menu/not-sold";

// #522 point 4 (PM, option b): the quick add screen names the branches that do not sell the new item,
// as they were when it was added, instead of "Cabang lain belum menjualnya", which a branch added
// later would make untrue.
describe("notSoldSentence", () => {
  it("says nothing when every branch sells the item", () => {
    expect(notSoldSentence([])).toBeNull();
  });

  it("names one, two or three branches", () => {
    expect(notSoldSentence(["Cabang Tebet"])).toBe("Belum dijual di Cabang Tebet. Nyalakan per cabang di editor item, bagian Harga dan ketersediaan per cabang.");
    expect(notSoldSentence(["Cabang Tebet", "Cabang Bintaro"])).toBe(
      "Belum dijual di Cabang Tebet dan Cabang Bintaro. Nyalakan per cabang di editor item, bagian Harga dan ketersediaan per cabang.",
    );
    expect(notSoldSentence(["Tebet", "Bintaro", "Depok"])).toBe("Belum dijual di Tebet, Bintaro, dan Depok. Nyalakan per cabang di editor item, bagian Harga dan ketersediaan per cabang.");
  });

  it("counts the rest past three, so the line stays short on a phone", () => {
    expect(notSoldSentence(["A", "B", "C", "D", "E"])).toBe("Belum dijual di A, B, dan 3 cabang lain. Nyalakan per cabang di editor item, bagian Harga dan ketersediaan per cabang.");
  });
});

// PM on #533: the sentence names the editor's section by its exact heading, so the two cannot drift.
describe("the section the sentence points to", () => {
  it("is the item editor's heading for an item, word for word", () => {
    expect(notSoldSentence(["Tebet"])).toContain(`bagian ${STORE_PRICES_HEADING.item}.`);
  });

  it("is the heading the editor renders, from the same constant", () => {
    const page = readFileSync(path.join(process.cwd(), "src/app/admin/(app)/m/[merchant]/menu/[dishId]/page.tsx"), "utf8");
    expect(page).toMatch(/<h2 id="store-prices-title">\s*\{showPrice \? STORE_PRICES_HEADING\.item : STORE_PRICES_HEADING\.modifier\}\s*<\/h2>/);
    expect(page).not.toContain(`"${STORE_PRICES_HEADING.item}"`);
  });
});

// PM, #421: "Salin dari" copies prices and which items the branch sells, not Habis.
describe("the Salin dari group for prices", () => {
  const source = readFileSync(path.join(process.cwd(), "src/server/stores/duplicate.ts"), "utf8");
  const block = source.slice(source.indexOf("  prices: {"), source.indexOf("  menu: {"));

  it("is named Harga dan item yang dijual and says Habis is not copied", () => {
    expect(block).toContain('label: "Harga dan item yang dijual"');
    expect(block).toMatch(/Habis tidak ikut disalin/);
    expect(block).not.toMatch(/Ketersediaan dan harga khusus mengikuti/);
  });
});
