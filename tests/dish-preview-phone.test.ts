import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DishPhone, dishNotes } from "@/components/admin/DishPreview";
import { brandCssVars, brandPalette, displayFontVar } from "@/lib/brand/palette";
import type { DishDraft } from "@/lib/menu/dish-preview";

const palette = brandPalette({ primary: "#b44e2b", secondary: "#211c18", accent: "#d89245" });
const look = {
  name: "Nostro",
  theme: { primary: palette.primaryText, primaryStrong: palette.primaryStrong, accent: palette.accent, canvas: "#f6f1e9", surface: "#fffdf8", ink: "#2b241f", mutedInk: "#6f655d" },
  brand: {
    tagline: null,
    logoUrl: null,
    markUrl: null,
    displayFont: "warm" as const,
    salutation: "Kak",
    instagram: null,
    tiktok: null,
    whatsapp: null,
    websiteUrl: null,
    mapsUrl: null,
    cssVars: { ...brandCssVars(palette), ...displayFontVar("warm") },
  },
};

const latte: DishDraft = {
  id: "d1",
  merchantId: "m1",
  name: "Ice Cafe Latte",
  nameEn: null,
  description: null,
  descriptionEn: null,
  price: 35000,
  isActive: true,
  photoUrl: null,
  groups: [
    {
      id: "g1",
      name: "Ukuran",
      nameEn: "Size",
      minSelect: 1,
      maxSelect: 1,
      options: [
        { id: "o1", name: "Reguler", nameEn: null, priceDelta: 0, isActive: true },
        { id: "o2", name: "Large", nameEn: null, priceDelta: 5000, isActive: true },
      ],
    },
  ],
};

const render = (draft: DishDraft, screen: "sheet" | "list", locale: "id" | "en" = "id") =>
  renderToStaticMarkup(createElement(DishPhone, { merchantSlug: "nostro-cafe", look, draft, screen, locale }));

describe("DishPhone", () => {
  it("draws Servana Order's own dish sheet in place, under the merchant's brand", () => {
    const html = render(latte, "sheet");
    expect(html).toContain("item-sheet item-sheet--inline");
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain("Ice Cafe Latte");
    expect(html).toContain("Rp5.000");
    expect(html).toContain(`--brand-primary:${palette.primary}`);
  });

  it("shows the list row, and the group's English name for guests on EN", () => {
    expect(render(latte, "list")).toContain("dish-row");
    expect(render(latte, "sheet", "en")).toContain("Size");
  });

  it("says what the phone cannot: an unreadable price, a required group with no choice left, an item hidden from guests", () => {
    const broken = { ...latte, price: null, isActive: false, groups: [{ ...latte.groups[0], options: [] }] };
    expect(dishNotes(broken)).toEqual([
      "Harga belum terbaca. Isi angka rupiah, misalnya 25000 atau 25.000.",
      "Ada grup wajib yang pilihannya kurang, jadi tamu melihat menu ini habis.",
    ]);
    expect(render(broken, "sheet")).toContain("Tidak tampil di menu");
  });
});
