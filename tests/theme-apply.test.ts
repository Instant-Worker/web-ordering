import { describe, expect, it } from "vitest";
import { DEFAULT_BRAND_COLORS } from "@/lib/brand/palette";
import {
  applyTemplateToSelection,
  checkColors,
  getTemplate,
  normalizeSelection,
  previewApply,
  type ThemeSelection,
} from "@/lib/brand/themes";

const NOSTRO: ThemeSelection = { templateKey: "kustom", colors: DEFAULT_BRAND_COLORS, displayFont: "classic" };

describe("applying a template", () => {
  it("leaves the merchant's colours alone by default and takes the template's structure and font", () => {
    const next = applyTemplateToSelection({ ...NOSTRO, colors: { primary: "#112233", secondary: "#223344", accent: "#334455" } }, "warung", "struktur-font");
    expect(next).toMatchObject({ templateKey: "warung", displayFont: "bold", colors: { primary: "#112233", secondary: "#223344", accent: "#334455" }, overrides: {} });
  });

  it("takes the suggested colours only when asked", () => {
    expect(applyTemplateToSelection(NOSTRO, "restoran", "struktur-font-warna").colors).toEqual(getTemplate("restoran").suggestedColors);
  });

  it("previews before and after, and flags a visible change", () => {
    const preview = previewApply(NOSTRO, "restoran", "struktur-font");
    expect(preview.before.structure).toEqual(getTemplate("kustom").structure);
    expect(preview.after.structure).toEqual(getTemplate("restoran").structure);
    expect(preview.changed).toBe(true);
    expect(preview.before.colors).toEqual(preview.after.colors);
  });

  it("previews no change for the look the merchant already has", () => {
    expect(previewApply(NOSTRO, "kustom", "struktur-font").changed).toBe(false);
  });

  it("shows the contrast variant beside the saved colour, never instead of it (Nostro accent)", () => {
    const { after } = previewApply(NOSTRO, "kafe", "struktur-font-warna");
    expect(after.colors.accent).toBe("#d89245");
    expect(after.contrast.accent).not.toBe("#d89245");
  });
});

describe("changing a structure token after choosing a template", () => {
  it("moves the selection to kustom, starting from the template's values", () => {
    const next = normalizeSelection({ ...NOSTRO, templateKey: "kafe", overrides: { radius: 10 } });
    expect(next.templateKey).toBe("kustom");
    expect(next.overrides).toMatchObject({ ...getTemplate("kafe").structure, radius: 10 });
  });

  it("keeps the template when the values match it, and drops junk", () => {
    const next = normalizeSelection({ ...NOSTRO, templateKey: "kafe", overrides: { radius: 16, density: "padat", extra: 1 } });
    expect(next.templateKey).toBe("kafe");
    expect(next.overrides).toEqual({});
  });
});

describe("a colour no text can be read on", () => {
  it("is blocking and comes with a suggestion that passes", () => {
    const blocking = checkColors({ ...DEFAULT_BRAND_COLORS, primary: "#777777" }).issues.find((i) => i.severity === "blocking");
    expect(blocking?.token).toBe("onPrimary");
    expect(blocking?.suggestion).toMatch(/^#[0-9a-f]{6}$/);
    expect(checkColors({ ...DEFAULT_BRAND_COLORS, primary: blocking?.suggestion as string }).issues.filter((i) => i.severity === "blocking")).toEqual([]);
  });
});
