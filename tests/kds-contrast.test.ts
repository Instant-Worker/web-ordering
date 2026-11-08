import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { brandCssVars, brandPalette, contrast, luminance, normalizeHex } from "@/lib/brand/palette";

/*
 * The kitchen screen follows the merchant's brand through shades derived for dark surfaces (palette.ts), is read from
 * a metre away, and keeps its status colours (HAMPIR, TERLAMBAT) fixed. Text reaches 7:1 on the derived surfaces and
 * 4.5:1 on the fixed status surfaces for any brand, including the hard ones (white, black, yellow, status-like red).
 */

const css = readFileSync("src/components/kds/kds.css", "utf8");
const fixed = (name: string) => new RegExp(`--kds-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css)?.[1] ?? "";

const BRANDS: [string, { primary: string; secondary: string; accent: string }][] = [
  ["default", { primary: "#2f5d50", secondary: "#211c18", accent: "#d89245" }],
  ["white", { primary: "#ffffff", secondary: "#ffffff", accent: "#ffffff" }],
  ["black", { primary: "#000000", secondary: "#000000", accent: "#000000" }],
  ["yellow", { primary: "#ffeb3b", secondary: "#fff8c5", accent: "#ffc107" }],
  ["status red", { primary: "#ff0000", secondary: "#ff1a1a", accent: "#ff0000" }],
  ["status green", { primary: "#1f7a4d", secondary: "#e1f3e8", accent: "#1f7a4d" }],
  ["navy", { primary: "#0b1f4b", secondary: "#0b1f4b", accent: "#f2c14e" }],
  ["mid grey", { primary: "#808080", secondary: "#808080", accent: "#808080" }],
  ["two near-equal colours", { primary: "#3a5a40", secondary: "#3b5b41", accent: "#3a5a40" }],
  ["bright secondary", { primary: "#7b2d8b", secondary: "#f4e04d", accent: "#00bcd4" }],
];

describe("KDS follows the brand, with readable shades", () => {
  describe.each(BRANDS)("%s", (_name, colors) => {
    const p = brandPalette(colors);
    it("reads at 7:1 for text and primary on the dark background and card", () => {
      for (const surface of [p.darkBg, p.darkCard]) {
        expect(contrast(p.onDark, surface)).toBeGreaterThanOrEqual(7);
        expect(contrast(p.mutedOnDark, surface)).toBeGreaterThanOrEqual(7);
        expect(contrast(p.primaryOnDark, surface)).toBeGreaterThanOrEqual(7);
      }
    });
    it("keeps the background dark and the line visible", () => {
      expect(luminance(p.darkBg)).toBeLessThan(0.06);
      expect(contrast(p.darkLine, p.darkBg)).toBeGreaterThan(1.2);
    });
    it("keeps the status colours readable on the derived surfaces, and the fixed late ticket readable with brand text", () => {
      for (const surface of [p.darkBg, p.darkCard]) {
        expect(contrast(fixed("warn"), surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(fixed("late"), surface)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(fixed("late"), fixed("late-bg"))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.onDark, fixed("late-bg"))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fixed("warn"), fixed("late-bg"))).toBeGreaterThanOrEqual(4.5);
    });
    it("reads the dark button text on the lightened brand, and never rewrites the stored colours", () => {
      expect(contrast(fixed("on-action"), p.primaryOnDark)).toBeGreaterThanOrEqual(4.5);
      expect(contrast("#ffffff", fixed("action-armed"))).toBeGreaterThanOrEqual(4.5);
      expect(p.primary).toBe(normalizeHex(colors.primary));
      expect(p.secondary).toBe(normalizeHex(colors.secondary));
      expect(p.accent).toBe(normalizeHex(colors.accent));
    });
  });

  it("takes the secondary as the background only when it is dark enough", () => {
    expect(brandPalette({ primary: "#2f5d50", secondary: "#211c18", accent: "#d89245" }).darkBg).toBe("#211c18");
    expect(brandPalette({ primary: "#2f5d50", secondary: "#f4e04d", accent: "#d89245" }).darkBg).not.toBe("#f4e04d");
  });

  it("hands the surfaces to the board as --brand-* variables, which kds.css reads", () => {
    const vars = brandCssVars(brandPalette(BRANDS[0][1]));
    for (const name of ["dark-bg", "dark-card", "dark-line", "on-dark", "primary-on-dark", "muted-on-dark"]) {
      expect(vars[`--brand-${name}`]).toMatch(/^#[0-9a-f]{6}$/);
      expect(css).toContain(`var(--brand-${name}`);
    }
    expect(css).toMatch(/--kds-action:\s*var\(--brand-primary-on-dark/);
    expect(css).toMatch(/color:\s*var\(--kds-on-action\)/);
    expect(css).toMatch(/data-level="late"\][^}]*--kds-muted:\s*var\(--kds-ink\)/);
  });

  it("keeps the status colours out of the brand", () => {
    for (const name of ["warn", "late", "late-bg", "ok", "action-armed", "on-action"]) expect(css).toMatch(new RegExp(`--kds-${name}:\\s*#`));
  });

  it("sizes the action button for a touch (56 px) and the tools for 44 px or more", () => {
    expect(/\.kds-action\s*\{[^}]*min-height:\s*56px/.test(css)).toBe(true);
    expect(/\.kds-tool\s*\{[^}]*min-height:\s*48px/.test(css)).toBe(true);
  });

  it("writes no animation or timing of its own, only the shared motion token", () => {
    expect(css).not.toMatch(/animation|@keyframes|\d+ms|\d+s\b/);
    expect(css).toContain("prefers-reduced-motion: no-preference");
  });
});
