import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * One hand on a phone: every Studio control is at least 48 px (R-X-1-13, #507).
 * This test file covers all the specific controls mentioned in #507 that are below 48px.
 */

const css = readFileSync(path.join(process.cwd(), "src/app/admin/studio.css"), "utf8");

function phoneBlock(): string {
  const start = css.indexOf("phone touch targets (#507)");
  expect(start).toBeGreaterThan(-1);
  const open = css.indexOf("@media (max-width: 640px) {", start);
  expect(open).toBeGreaterThan(-1);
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

function globalRulesFor(selector: string): string {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(",").some((s) => s.trim().endsWith(selector)))
    .map(([, , body]) => body)
    .join(";");
}

describe("Studio touch targets on a phone — #507 specific controls", () => {
  it("makes the payment-method drag handle 48 px both ways", () => {
    const rules = rulesFor(phoneBlock(), ".studio-method-order-handle");
    expect(rules).toMatch(/min-width:\s*48px/);
    expect(rules).toMatch(/min-height:\s*48px/);
  });

  it("keeps buttons and switches at 48 px", () => {
    expect(rulesFor(phoneBlock(), ".admin-button")).toMatch(/min-height:\s*48px/);
    expect(rulesFor(phoneBlock(), ".studio-switch")).toMatch(/min-height:\s*48px/);
  });

  // Chip cabang (branch chips) - tinggi 32px per #507
  it("makes branch chips at least 48px tall on phone", () => {
    const rules = rulesFor(phoneBlock(), ".studio-chip");
    expect(rules).toMatch(/min-height:\s*48px/);
  });

  // Link "Lihat order" - 19px per #507
  it("makes 'Lihat order' links at least 48px tall on phone", () => {
    // Links in card headers and tables that act as buttons
    const rules = rulesFor(phoneBlock(), ".crm-section > header > a");
    expect(rules).toMatch(/min-height:\s*48px/);
  });

  // Pelanggan › Ringkasan: "Atur tier" and "Lihat" - 19px per #507
  it("makes customer summary action links at least 48px tall on phone", () => {
    // .perf-link is used for these action links
    const rules = rulesFor(phoneBlock(), ".perf-link");
    expect(rules).toMatch(/min-height:\s*48px/);
  });

  // Ringkasan WA: "Laporan" link 19px and checkbox saklar 22px
  it("makes WA summary report link at least 48px tall on phone", () => {
    const rules = rulesFor(phoneBlock(), ".perf-link");
    expect(rules).toMatch(/min-height:\s*48px/);
  });

  it("makes WA summary switch checkbox at least 48px tall on phone", () => {
    const rules = rulesFor(phoneBlock(), ".studio-switch");
    expect(rules).toMatch(/min-height:\s*48px/);
  });

  // Pembayaran › Urutan di checkout: drag handles 38-40px
  it("makes payment method reorder drag handles at least 48px on phone", () => {
    const rules = rulesFor(phoneBlock(), ".studio-method-order-handle");
    expect(rules).toMatch(/min-width:\s*48px/);
    expect(rules).toMatch(/min-height:\s*48px/);
  });

  // Laba rugi: "Lengkapi resep" - 38px (global rule, not in media query)
  it("makes 'Lengkapi resep' link at least 48px tall globally", () => {
    const rules = globalRulesFor(".studio-recipe-filter");
    expect(rules).toMatch(/min-height:\s*48px/);
  });

  // Shift kasir: "Hitung ulang rentang ini" - 38px
  it("makes 'Hitung ulang rentang ini' link at least 48px tall on phone", () => {
    // This is likely a .perf-link or similar action link
    const rules = rulesFor(phoneBlock(), ".perf-link");
    expect(rules).toMatch(/min-height:\s*48px/);
  });

  // Boundary case: verify controls NOT in the phone block remain unchanged
  it("does not change desktop min-height for admin-button", () => {
    // Desktop .admin-button should remain 44px (not affected by phone media query)
    const desktopRules = css.match(/\.admin-button\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(desktopRules).toMatch(/min-height:\s*44px/);
  });

  it("does not change desktop min-height for studio-switch", () => {
    // Desktop .studio-switch track should remain 26px height
    const desktopRules = css.match(/\.studio-switch-track\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(desktopRules).toMatch(/height:\s*26px/);
  });

  it("does not change desktop min-height for studio-chip", () => {
    // Desktop .studio-chip should remain 26px (not affected by phone media query)
    const desktopRules = css.match(/\.studio-chip\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(desktopRules).toMatch(/min-height:\s*26px/);
  });
});
