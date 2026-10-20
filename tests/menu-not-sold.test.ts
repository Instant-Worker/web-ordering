import { describe, expect, it } from "vitest";
import { notSoldSentence } from "@/lib/menu/not-sold";

// #522 point 4 (PM, option b): the quick add screen names the branches that do not sell the new item,
// as they were when it was added, instead of "Cabang lain belum menjualnya", which a branch added
// later would make untrue.
describe("notSoldSentence", () => {
  it("says nothing when every branch sells the item", () => {
    expect(notSoldSentence([])).toBeNull();
  });

  it("names one, two or three branches", () => {
    expect(notSoldSentence(["Cabang Tebet"])).toBe("Belum dijual di Cabang Tebet. Nyalakan per cabang di editor item, bagian ketersediaan per cabang.");
    expect(notSoldSentence(["Cabang Tebet", "Cabang Bintaro"])).toBe(
      "Belum dijual di Cabang Tebet dan Cabang Bintaro. Nyalakan per cabang di editor item, bagian ketersediaan per cabang.",
    );
    expect(notSoldSentence(["Tebet", "Bintaro", "Depok"])).toBe("Belum dijual di Tebet, Bintaro, dan Depok. Nyalakan per cabang di editor item, bagian ketersediaan per cabang.");
  });

  it("counts the rest past three, so the line stays short on a phone", () => {
    expect(notSoldSentence(["A", "B", "C", "D", "E"])).toBe("Belum dijual di A, B, dan 3 cabang lain. Nyalakan per cabang di editor item, bagian ketersediaan per cabang.");
  });
});
