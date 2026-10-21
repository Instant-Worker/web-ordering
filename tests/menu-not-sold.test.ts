import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NOT_SOLD_HERE, STORE_PRICES_HEADING, notSoldSentence, stockLine } from "@/lib/menu/not-sold";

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
    // PM on #533: the target keeps its own Habis; only items it starts selling start Tersedia.
    expect(block).toMatch(/Habis di cabang tujuan tetap/);
    expect(block).not.toMatch(/semua item yang dijual mulai Tersedia/);
    expect(block).not.toMatch(/Ketersediaan dan harga khusus mengikuti/);
  });
});

// Hermes on #533: the item editor's per-branch stock list said "0 tersisa" at a branch that does not sell it.
describe("the item editor's stock line", () => {
  it("says the branch does not sell it instead of a count", () => {
    expect(stockLine("not_sold", 0)).toBe(NOT_SOLD_HERE);
    expect(stockLine("out", 0)).toBe("0 tersisa");
    expect(stockLine("ok", 1250)).toBe("1.250 tersisa");
  });

  it("is what the item editor renders", () => {
    const page = readFileSync(path.join(process.cwd(), "src/app/admin/(app)/m/[merchant]/menu/[dishId]/page.tsx"), "utf8");
    expect(page).toContain("stockLine(row.state, row.qtyOnHand)");
    expect(page).not.toMatch(/qtyOnHand\.toLocaleString\("id-ID"\)\}\s*tersisa/);
  });
});

// Hermes on #533 (review 5589418313): the Stok card of a branch that does not sell the item showed
// "0 tersisa" beside the "Tidak dijual di cabang ini" chip, and offered to record stock for it.
describe("the Stok card for an item the branch does not sell", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/admin/(app)/m/[merchant]/stock/page.tsx"), "utf8");
  const card = page.slice(page.indexOf('className="studio-stock-qty"') - 200, page.indexOf("<details", page.indexOf('className="studio-stock-qty"')));

  it("shows no count and no stock form, only the chip", () => {
    expect(card).toMatch(/row\.state !== "not_sold" && \(\s*<p className="studio-stock-qty">/);
    expect(card).toMatch(/row\.state !== "not_sold" && \(\s*<StockEntryForm/);
  });

  // #561: nor "Peringatan dan habis otomatis", which sets a stock warning for a branch that sells none.
  // Stopping the count (for every branch) stays.
  it("has no stock warning settings either", () => {
    expect(page).toMatch(/row\.state === "not_sold" \? \(\s*stopTracking\(row\)\s*\) : \(\s*<details className="admin-details">\s*<summary>Peringatan dan habis otomatis<\/summary>/);
  });
});

// #561: the item editor's stock list offers "Catat stok" only where the branch sells the item.
describe("the item editor's stock list for a branch that does not sell the item", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/admin/(app)/m/[merchant]/menu/[dishId]/page.tsx"), "utf8");

  it("has no Catat stok link", () => {
    expect(page).toMatch(/canStock && row\.state !== "not_sold" && \(\s*<Link href=\{`\/admin\/m\/\$\{slug\}\/stock\?store=\$\{row\.storeId\}`\}>\s*Catat stok/);
  });
});
