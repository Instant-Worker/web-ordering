import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { AA_TEXT, DEFAULT_BRAND_COLORS, contrast } from "@/lib/brand/palette";
import { GUEST_SURFACES, THEME_TEMPLATES, checkColors, resolveThemeSelection, themeCssVars, type ThemeSelection } from "@/lib/brand/themes";
import { brandThemeVars } from "@/server/brand/theme-vars";
import type { Brand } from "@/server/brand/read";

const base = (templateKey: string, overrides: ThemeSelection["overrides"] = {}): ThemeSelection => ({
  templateKey,
  colors: DEFAULT_BRAND_COLORS,
  displayFont: "classic",
  overrides,
});

describe("themeCssVars", () => {
  it("emits nothing for kustom without overrides, so existing merchants keep today's markup", () => {
    expect(themeCssVars(resolveThemeSelection(base("kustom")))).toEqual({});
  });

  it("emits radius and button radius for every template, and only --theme-* names", () => {
    for (const t of THEME_TEMPLATES.filter((x) => x.key !== "kustom")) {
      const vars = themeCssVars(resolveThemeSelection(base(t.key)));
      expect(vars["--theme-radius"]).toBe(`${t.structure.radius}px`);
      expect(Object.keys(vars).every((k) => k.startsWith("--theme-"))).toBe(true);
    }
  });

  it("two-column cards set the grid, the daftar layout does not", () => {
    const kisi = themeCssVars(resolveThemeSelection(base("kustom", { cardLayout: "kisi" })));
    expect(kisi["--theme-list-cols"]).toBeDefined();
    const daftar = themeCssVars(resolveThemeSelection(base("kustom", { radius: 8 })));
    expect(daftar["--theme-list-cols"]).toBeUndefined();
    expect(daftar["--theme-radius"]).toBe("8px");
  });

  it("never carries a colour, so the merchant's colours cannot be rewritten by a template", () => {
    for (const t of THEME_TEMPLATES) {
      const vars = themeCssVars(resolveThemeSelection(base(t.key)));
      expect(Object.entries(vars).filter(([k]) => k !== "--theme-card-shadow").some(([, v]) => /#[0-9a-f]{3,6}/i.test(v))).toBe(false);
    }
  });
});

describe("brandThemeVars", () => {
  const brand = (over: Partial<Brand>) => ({ stored: true, colors: DEFAULT_BRAND_COLORS, displayFont: "classic", ...over }) as Brand;

  it("is empty for a brand never saved or without a stored theme", () => {
    expect(brandThemeVars(brand({ stored: false, theme: { key: "kafe", templateVersion: 1, overrides: {} } }))).toEqual({});
    expect(brandThemeVars(brand({ theme: undefined }))).toEqual({});
  });

  it("is empty for kustom and filled for a published template", () => {
    expect(brandThemeVars(brand({ theme: { key: "kustom", templateVersion: 1, overrides: {} } }))).toEqual({});
    expect(brandThemeVars(brand({ theme: { key: "warung", templateVersion: 1, overrides: {} } }))["--theme-radius"]).toBeDefined();
  });
});

describe("colours that follow the brand stay readable (Studio, guest, kitchen)", () => {
  const extremes = ["#000000", "#ffffff", "#ffff00", "#ff00ff", "#00ffff", "#808080", "#d89245", "#1a1a80"];

  it("small coloured text reads on the guest surfaces whatever the brand colour", () => {
    for (const hex of extremes) {
      const { contrast: shade } = checkColors({ primary: hex, secondary: hex, accent: hex });
      expect(contrast(shade.primaryText, GUEST_SURFACES.surface)).toBeGreaterThanOrEqual(AA_TEXT);
      expect(contrast(shade.primaryText, GUEST_SURFACES.canvas)).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it("button text reads on the button fill", () => {
    for (const hex of extremes) {
      const { contrast: shade } = checkColors({ primary: hex, secondary: hex, accent: hex });
      expect(contrast(shade.onPrimary, shade.primary)).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });
});
