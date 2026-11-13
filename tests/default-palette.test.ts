import { describe, expect, it, vi } from "vitest";
import { AA_TEXT, brandCssVars, brandPalette, contrast, DEFAULT_BRAND_COLORS } from "@/lib/brand/palette";
import { defaultTheme } from "@/server/order/menu";

vi.mock("server-only", () => ({}));

describe("default palette: Laut Hijau", () => {
  it("is the palette Servana ships without a merchant brand", () => {
    expect(DEFAULT_BRAND_COLORS).toEqual({ primary: "#0b6477", secondary: "#213a57", accent: "#45dfb1" });
    expect(defaultTheme.primary).toBe(DEFAULT_BRAND_COLORS.primary);
    expect(defaultTheme.accent).toBe(DEFAULT_BRAND_COLORS.accent);
  });

  it("keeps white text on the primary button at AA", () => {
    const palette = brandPalette(DEFAULT_BRAND_COLORS);
    expect(palette.onPrimary).toBe("#ffffff");
    expect(contrast(palette.primary, "#ffffff")).toBeGreaterThanOrEqual(AA_TEXT);
    expect(palette.primaryAdjusted).toBe(false);
  });

  it("uses the new palette for a store with no brand override", () => {
    const vars = brandCssVars(brandPalette({ primary: "", secondary: "", accent: "" }));
    expect(vars["--brand-primary"]).toBe("#0b6477");
    expect(vars["--brand-secondary"]).toBe("#213a57");
    expect(vars["--brand-accent"]).toBe("#45dfb1");
  });

  it("lets a merchant brand override every default colour", () => {
    const vars = brandCssVars(brandPalette({ primary: "#b44e2b", secondary: "#211c18", accent: "#d89245" }));
    expect(vars["--brand-primary"]).toBe("#b44e2b");
    expect(vars["--brand-secondary"]).toBe("#211c18");
    expect(vars["--brand-accent"]).toBe("#d89245");
    expect(Object.values(vars).join(" ")).not.toContain("0b6477");
  });
});
