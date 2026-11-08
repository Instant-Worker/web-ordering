import { describe, expect, it, vi } from "vitest";
import { DEFAULT_BRAND_COLORS, brandPalette, contrast, textOn } from "@/lib/brand/palette";
import {
  AA_GRAPHIC,
  GUEST_SURFACES,
  RADIUS_MAX,
  RADIUS_MIN,
  THEME_TEMPLATES,
  checkColors,
  getTemplate,
  resolveThemeSelection,
  sanitizeOverrides,
  suggestPassingColor,
  validateTheme,
} from "@/lib/brand/themes";

vi.mock("server-only", () => ({}));

const EXTREMES = ["#ffffff", "#000000", "#ffff00", "#eeeeee", "#777777", "#808080", "#7a7a7a", "#00ff00", "#ff00ff"];

function selectionWith(primary: string, secondary = primary, accent = primary, templateKey = "kafe") {
  return { templateKey, colors: { primary, secondary, accent }, displayFont: "classic" as const };
}

/** Every pair the guest page relies on, read off the resolved palette. */
function expectReadable(r: ReturnType<typeof resolveThemeSelection>) {
  const { palette, contrast: shade } = r;
  for (const surface of Object.values(GUEST_SURFACES)) {
    expect(contrast(shade.primaryText, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(shade.accent, surface)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  }
  expect(contrast(palette.onPrimary, palette.primary)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(palette.onSecondary, palette.secondary)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(shade.onAccent, shade.accent)).toBeGreaterThanOrEqual(4.5);
  expect(r.issues.filter((i) => i.severity === "blocking")).toEqual([]);
}

describe("theme templates", () => {
  it("starts with kustom, the look merchants have today", () => {
    expect(THEME_TEMPLATES.map((t) => t.key)).toEqual(["kustom", "kafe", "warung", "restoran"]);
    expect(THEME_TEMPLATES[0].suggestedColors).toEqual(DEFAULT_BRAND_COLORS);
  });

  it("keeps the guest surfaces equal to the colours in defaultTheme", async () => {
    const { defaultTheme } = await import("@/server/order/menu");
    expect(GUEST_SURFACES).toEqual({ canvas: defaultTheme.canvas, surface: defaultTheme.surface });
  });

  it.each(THEME_TEMPLATES.filter((t) => t.key !== "kustom"))("$key suggests colours that read, the accent only through a variant", (template) => {
    expect(template.structure.radius).toBeGreaterThanOrEqual(RADIUS_MIN);
    expect(template.structure.radius).toBeLessThanOrEqual(RADIUS_MAX);
    expect(template.structure.headerStyle).toBe("sampul");
    // Design (ROB U14): the accent never reads as text or a control line on the canvas; only the accent is adjusted.
    expect(checkColors(template.suggestedColors).issues.map((i) => i.token)).toEqual(["accent"]);
    expect(checkColors(template.suggestedColors).palette.accent).toBe(template.suggestedColors.accent);
    const r = resolveThemeSelection({ templateKey: template.key, colors: template.suggestedColors, displayFont: template.displayFont });
    expect(r.fellBack).toBe(false);
    expectReadable(r);
  });

  it.each([
    ["kafe", 7.5, 7.0, 16.9, 5.8],
    ["warung", 6.1, 5.7, 16.7, 6.9],
    ["restoran", 12.6, 11.8, 17.5, 6.2],
  ])("%s keeps the contrast numbers design published", (key, whiteOnPrimary, primaryOnCanvas, whiteOnSecond, darkOnAccent) => {
    const { primary, secondary, accent } = getTemplate(key).suggestedColors;
    const canvas = "#faf7f2";
    expect(contrast("#ffffff", primary)).toBeCloseTo(whiteOnPrimary, 0);
    expect(contrast(primary, canvas)).toBeCloseTo(primaryOnCanvas, 0);
    expect(contrast("#ffffff", secondary)).toBeCloseTo(whiteOnSecond, 0);
    expect(contrast("#2b2622", accent)).toBeCloseTo(darkOnAccent, 0);
    expect(contrast(accent, canvas)).toBeLessThan(AA_GRAPHIC);
  });

  it("resolves kustom readable, with the accent adjusted for graphics", () => {
    const r = resolveThemeSelection({ templateKey: "kustom", colors: DEFAULT_BRAND_COLORS, displayFont: "classic" });
    expectReadable(r);
    expect(r.issues.map((i) => i.token)).toContain("accent");
  });

  it("never rewrites the saved colours: Nostro's accent stays, only a darker variant is derived", () => {
    const r = resolveThemeSelection({ templateKey: "kustom", colors: DEFAULT_BRAND_COLORS, displayFont: "classic" });
    expect(r.colors).toEqual(DEFAULT_BRAND_COLORS);
    expect(r.palette).toEqual(brandPalette(DEFAULT_BRAND_COLORS));
    expect(r.palette.accent).toBe("#d89245");
    expect(r.contrast.accent).not.toBe("#d89245");
    expect(contrast(r.contrast.accent, GUEST_SURFACES.canvas)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it("treats an unknown key as kustom", () => {
    expect(getTemplate("hilang").key).toBe("kustom");
    expect(resolveThemeSelection({ ...selectionWith("#2f5d50"), templateKey: "hilang" }).templateKey).toBe("kustom");
  });
});

describe("extreme merchant colours", () => {
  it.each(EXTREMES)("%s as every colour still resolves readable", (hex) => {
    for (const template of THEME_TEMPLATES) expectReadable(resolveThemeSelection(selectionWith(hex, hex, hex, template.key)));
  });

  it("adjusts a failing colour and keeps the one the merchant chose", () => {
    const r = resolveThemeSelection(selectionWith("#ffff00"));
    expect(r.colors.primary).toBe("#ffff00");
    expect(r.palette.primary).toBe("#ffff00");
    expect(r.contrast.primaryText).not.toBe("#ffff00");
    expect(r.issues.some((i) => i.token === "primaryText" && i.severity === "adjusted")).toBe(true);
  });

  it("replaces a colour no text reads on with the template's suggestion", () => {
    const r = resolveThemeSelection(selectionWith("#777777"));
    expect(r.fellBack).toBe(true);
    const { primary, secondary } = getTemplate("kafe").suggestedColors;
    expect(r.colors).toMatchObject({ primary, secondary, accent: "#777777" });
    expect(r.issues.map((i) => i.severity)).not.toContain("blocking");
  });

  it("falls to the default when the template's suggestion fails too", () => {
    const broken = { ...getTemplate("kafe"), suggestedColors: { primary: "#777777", secondary: "#777777", accent: "#777777" } };
    const spy = vi.spyOn(THEME_TEMPLATES, "find").mockReturnValue(broken);
    try {
      const r = resolveThemeSelection(selectionWith("#777777"));
      expect(r.colors.primary).toBe(DEFAULT_BRAND_COLORS.primary);
      expectReadable(r);
    } finally {
      spy.mockRestore();
    }
  });

  it("falls back on a value that is not a hex colour", () => {
    const r = resolveThemeSelection(selectionWith("bukan-warna"));
    expect(r.fellBack).toBe(true);
    expectReadable(r);
  });
});

describe("validateTheme", () => {
  it("refuses only what cannot be adjusted, and says which token", () => {
    expect(validateTheme(selectionWith("#ffff00")).ok).toBe(true);
    const bad = validateTheme(selectionWith("#777777"));
    expect(bad.ok).toBe(false);
    expect(bad.issues.filter((i) => i.severity === "blocking").map((i) => i.token)).toEqual(["onPrimary", "onSecondary"]);
  });
});

describe("suggestPassingColor", () => {
  it("returns a colour text reads on, near the one given", () => {
    for (const hex of ["#777777", "#808080", "#7a7a7a", "#8a7f3a", "#3a8a7f", "#c07a30"]) {
      const out = suggestPassingColor(hex);
      expect(out).not.toBeNull();
      expect(contrast(textOn(out as string), out as string)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("leaves a passing colour as it is, and rejects non-hex", () => {
    expect(suggestPassingColor("#2f5d50")).toBe("#2f5d50");
    expect(suggestPassingColor("nope")).toBeNull();
  });
});

describe("layer order and overrides", () => {
  it("applies template, then brand overrides, then store overrides", () => {
    const base = { ...selectionWith("#2f5d50"), templateKey: "warung" };
    expect(resolveThemeSelection(base).structure).toEqual(getTemplate("warung").structure);
    const brand = resolveThemeSelection({ ...base, overrides: { radius: 14, density: "lega" } });
    expect(brand.structure).toMatchObject({ radius: 14, density: "lega", cardLayout: "kisi" });
    const store = resolveThemeSelection({ ...base, overrides: { radius: 14 } }, { overrides: { radius: 5 } });
    expect(store.structure.radius).toBe(5);
  });

  it("lets a store colour win over the brand's, still checked", () => {
    const r = resolveThemeSelection(selectionWith("#2f5d50"), { colors: { accent: "#ffff00" } });
    expect(r.colors.accent).toBe("#ffff00");
    expectReadable(r);
  });

  it("clamps radius and drops unknown or invalid values", () => {
    expect(sanitizeOverrides({ radius: 99 }).radius).toBe(RADIUS_MAX);
    expect(sanitizeOverrides({ radius: 0 }).radius).toBe(RADIUS_MIN);
    expect(sanitizeOverrides({ radius: Number.NaN, density: "padat", cardLayout: "x", headerStyle: 3, extra: 1 })).toEqual({});
    expect(sanitizeOverrides(null)).toEqual({});
  });
});
