import { describe, expect, it } from "vitest";
import { brandCssVars, brandPalette, contrast, darkSurfaces, mix } from "@/lib/brand/palette";

/* Shades for dark surfaces such as the kitchen screen (design «Warna brand di semua sistem»): derived, never stored. */

describe("dark surfaces of the brand palette", () => {
  it("uses a dark secondary as the background and otherwise the primary mixed 82% with black", () => {
    expect(darkSurfaces("#2f5d50", "#211c18").darkBg).toBe("#211c18");
    expect(darkSurfaces("#2f5d50", "#f4e04d").darkBg).toBe(mix("#2f5d50", "#000000", 0.82));
  });

  it("tints the card 22% toward the primary, 14% when the primary is bright, and the line 18% toward white", () => {
    const dark = darkSurfaces("#2f5d50", "#211c18");
    expect(dark.darkCard).toBe(mix("#211c18", "#2f5d50", 0.22));
    expect(dark.darkLine).toBe(mix("#211c18", "#ffffff", 0.18));
    const bright = darkSurfaces("#ffeb3b", "#ffffff");
    expect(bright.darkCard).toBe(mix(bright.darkBg, "#ffeb3b", 0.14));
  });

  it("lightens only the primary's text shade, and leaves a primary that already reads at 7:1 alone", () => {
    expect(darkSurfaces("#ffeb3b", "#ffffff").primaryOnDark).toBe("#ffeb3b");
    const lifted = darkSurfaces("#0b1f4b", "#0b1f4b");
    expect(lifted.primaryOnDark).not.toBe("#0b1f4b");
    expect(contrast(lifted.primaryOnDark, lifted.darkBg)).toBeGreaterThanOrEqual(7);
  });

  it("leaves the existing palette fields as they were and exports the new ones as variables", () => {
    const palette = brandPalette({ primary: "#2f5d50", secondary: "#211c18", accent: "#d89245" });
    expect(palette.primary).toBe("#2f5d50");
    expect(palette.onDark).toBe("#f6f3ec");
    const vars = brandCssVars(palette);
    expect(vars["--brand-dark-bg"]).toBe(palette.darkBg);
    expect(vars["--brand-primary-on-dark"]).toBe(palette.primaryOnDark);
    expect(vars["--brand-primary"]).toBe("#2f5d50");
  });
});
