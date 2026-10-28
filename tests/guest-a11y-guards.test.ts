import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";

// Guards for the two QA minors of #661, which jsdom cannot measure: they check the rule and the words.
describe("guest accessibility guards (#661)", () => {
  it("dims only the photo of a sold-out dish, never its text (it measured 2.8:1)", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    const dimmed = [...css.matchAll(/([^{}]+)\{[^}]*opacity:\s*0?\.\d+[^}]*\}/g)].map((m) => m[1]);
    const soldOut = dimmed.filter((selector) => selector.includes("dish-row--sold-out"));
    expect(soldOut.length).toBeGreaterThan(0);
    for (const selector of soldOut) expect(selector).not.toMatch(/dish-row__copy/);
  });

  it("names the language button in the page's language and with its visible text", () => {
    expect(getOrderingCopy("id").switchLanguage).toBe("Ganti bahasa ke Inggris (EN)");
    expect(getOrderingCopy("en").switchLanguage).toBe("Switch language to Indonesian (ID)");
  });
});
