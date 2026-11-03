import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * One hand on a phone: every Studio control is at least 48 px (R-X-1-13, #507). Read from the
 * stylesheet's phone block, the rules that give each control its size.
 */
const css = readFileSync(path.join(process.cwd(), "src/app/admin/studio.css"), "utf8");

function phoneBlock(): string {
  const start = css.indexOf("every Studio control is at least 48 px");
  expect(start).toBeGreaterThan(-1);
  const open = css.indexOf("@media (max-width: 640px) {", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(open, i + 1);
  }
  throw new Error("phone block not closed");
}

function rulesFor(block: string, selector: string): string {
  return [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(",").some((s) => s.trim().endsWith(selector)))
    .map(([, , body]) => body)
    .join(";");
}

describe("Studio touch targets on a phone", () => {
  // QA smoke of #515: the drag handle of Urutan metode bayar was still 40 px.
  it("makes the payment-method drag handle 48 px both ways", () => {
    const rules = rulesFor(phoneBlock(), ".studio-method-order-handle");
    expect(rules).toMatch(/min-width:\s*48px/);
    expect(rules).toMatch(/min-height:\s*48px/);
  });

  it("keeps buttons and switches at 48 px", () => {
    expect(rulesFor(phoneBlock(), ".admin-button")).toMatch(/min-height:\s*48px/);
    expect(rulesFor(phoneBlock(), ".studio-switch")).toMatch(/min-height:\s*48px/);
  });
});

/*
 * QA round 2 of #515 left the merchant/toko switcher out (#507, R-X-1-13 / T-X-1-15). Measured in
 * production at 390x844 with getBoundingClientRect: the summary "Ganti merchant/toko" is 42 px, and
 * every row inside its panel — "Cabang QA Dua", "Grup QA Dua Kemang" — 40 px. QA recorded the branch
 * chip at 32 px, but the chip is a label inside that row, not a control: the row is what a thumb
 * lands on, so the row is what must reach 48 px. Raising `.studio-chip` itself would inflate every
 * label in Studio and fix no touch target.
 */
describe("the merchant/toko switcher on a phone (#507, QA round 2)", () => {
  it("makes the summary that opens the panel 48 px, not 42", () => {
    expect(rulesFor(phoneBlock(), ".admin-shell .studio-switcher > summary")).toMatch(/min-height:\s*48px/);
  });

  it("makes every row in the panel 48 px, not 40", () => {
    expect(rulesFor(phoneBlock(), ".studio-switcher-panel ul a")).toMatch(/min-height:\s*48px/);
    expect(rulesFor(phoneBlock(), ".studio-switcher-console")).toMatch(/min-height:\s*48px/);
  });
});
