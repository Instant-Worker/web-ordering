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
    expect(getOrderingCopy("id").switchLanguage).toBe("Ganti bahasa: ID EN");
    expect(getOrderingCopy("en").switchLanguage).toBe("Switch language: ID EN");
  });

  it("keeps the menu add button, the menu stepper and the cart stepper at 44x44 px or more (#934)", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    const rule = (selector: string) => {
      const start = css.indexOf(`\n${selector} {`);
      expect(start, selector).toBeGreaterThanOrEqual(0);
      return css.slice(start, css.indexOf("}", start));
    };
    const px = (block: string, property: string) => Number(new RegExp(`\\s${property}:\\s*(\\d+)px`).exec(block)?.[1] ?? 0);

    expect(px(rule(".dish-add"), "height")).toBeGreaterThanOrEqual(44);
    expect(px(rule(".dish-add"), "min-width")).toBeGreaterThanOrEqual(44);
    expect(px(rule(".dish-stepper button"), "height")).toBeGreaterThanOrEqual(44);
    expect(rule(".dish-stepper")).toMatch(/grid-template-columns:\s*44px 28px 44px/);
    // The compact cart stepper takes its buttons from .quantity-control button (44x44); the grid must not squeeze them.
    expect(rule(".quantity-control button")).toMatch(/min-width:\s*44px/);
    expect(rule(".quantity-control--compact")).toMatch(/grid-template-columns:\s*44px 30px 44px/);
    expect(css).not.toContain(".quantity-control--compact button");
  });
});
