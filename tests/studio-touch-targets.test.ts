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
 * QA round 2, X-1 (#507, R-X-1-13 / T-X-1-15). Measured in production at 390x844 with
 * getBoundingClientRect: the branch chips on Ringkasan - "Cabang QA Dua", "Grup QA Dua Kemang" - were
 * 32 px, because `.studio-chip` sets `min-height: 26px` and the 48 px phone block never named it. A
 * chip carrying a branch name is what the owner taps to switch context, so on a phone it is a target
 * like the buttons beside it.
 */
describe("branch chips on a phone (#507, QA round 2)", () => {
  it("make a chip 48 px tall, not 26", () => {
    expect(rulesFor(phoneBlock(), ".studio-chip")).toMatch(/min-height:\s*48px/);
  });

  it("keeps the 48 px the controls around it already have, so nothing else changed", () => {
    expect(rulesFor(phoneBlock(), ".studio-method-order-handle")).toMatch(/min-height:\s*48px/);
    expect(rulesFor(phoneBlock(), ".studio-switch")).toMatch(/min-height:\s*48px/);
  });
});
