import { describe, expect, it, vi } from "vitest";
import { DEFAULT_BRAND_COLORS, brandPalette } from "@/lib/brand/palette";
import type { Brand } from "@/server/brand/read";

vi.mock("server-only", () => ({}));

const { withStoreColors } = await import("@/server/brand/read");
const { guestColors, readTheme } = await import("@/server/order/menu");
const { StoreColorsError, parseStoreColor } = await import("@/server/stores/colors");

const brandColors = { primary: "#b44e2b", secondary: "#211c18", accent: "#d89245" };
const brand = (colors = brandColors, stored = true): Brand =>
  ({ colors, palette: brandPalette(colors), stored, storeColors: null }) as Brand;

describe("a store's own colours over its brand's", () => {
  it("keeps the brand untouched when the store sets nothing", () => {
    const b = brand();
    expect(withStoreColors(b, {})).toBe(b);
    // The same colour set on purpose changes no colour.
    expect(withStoreColors(b, { primary: b.colors.primary }).colors).toEqual(b.colors);
  });

  it("replaces only the colours the store set", () => {
    const merged = withStoreColors(brand(), { primary: "#0b6477" });
    expect(merged.colors).toEqual({ ...brandColors, primary: "#0b6477" });
    expect(merged.palette).toEqual(brandPalette(merged.colors));
    expect(merged.storeColors).toEqual({ primary: "#0b6477" });
  });

  it("beats a brand, and a brand beats the default", () => {
    const base = readTheme(undefined);
    expect(guestColors(withStoreColors(brand(), { primary: "#0b6477" }), base).palette.primary).toBe("#0b6477");
    expect(guestColors(brand(), base).palette.primary).toBe("#b44e2b");
    // A store with neither a saved brand nor its own colours wears the default palette.
    expect(guestColors(brand(DEFAULT_BRAND_COLORS, false), base).palette.primary).toBe(DEFAULT_BRAND_COLORS.primary);
  });

  it("lets a store override an unsaved main brand and keeps the colours it did not set", () => {
    // The merchant's older settings theme: terracotta primary and amber accent, no merchant_brand row.
    const base = { ...readTheme(undefined), primary: "#b44e2b", accent: "#d89245" };
    const merged = withStoreColors(brand(DEFAULT_BRAND_COLORS, false), { accent: "#123456" });
    const { palette } = guestColors(merged, base);
    expect(palette.accent).toBe("#123456");
    expect(palette.primary).toBe("#b44e2b");
    expect(palette.secondary).toBe("#211c18");
  });
});

describe("the store colour form", () => {
  it("reads empty as 'follow the brand' and normalizes hex", () => {
    expect(parseStoreColor("", "Warna utama")).toBeNull();
    expect(parseStoreColor("  ", "Warna utama")).toBeNull();
    expect(parseStoreColor("0B6477", "Warna utama")).toBe("#0b6477");
  });

  it("refuses anything that is not a colour", () => {
    expect(() => parseStoreColor("teal", "Warna utama")).toThrow(StoreColorsError);
  });
});
