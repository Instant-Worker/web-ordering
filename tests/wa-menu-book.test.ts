import { describe, expect, it } from "vitest";
import { brandPalette } from "@/lib/brand/palette";
import { PAGE_HEIGHT, PAGE_WIDTH, buildMenuBook, type MenuBookInput } from "@/server/order/wa/menu-book";
import type { MenuItem, ModifierGroup } from "@/types/ordering";

const palette = brandPalette({ primary: "#2f5d50", secondary: "#211c18", accent: "#d89245" });

const option = (id: string, name: string, priceDeltaRupiah = 0, modifierGroups?: ModifierGroup[]) => ({ id, name, priceDeltaRupiah, ...(modifierGroups ? { modifierGroups } : {}) });
const group = (id: string, name: string, min: number, max: number, options: ReturnType<typeof option>[]): ModifierGroup => ({ id, name, helperText: "", minSelections: min, maxSelections: max, modifierOptions: options });

function item(id: string, name: string, priceRupiah: number, over: Partial<MenuItem> = {}): MenuItem {
  return {
    id, tenantId: "m", categoryId: "c1", section: "Foods", name, priceRupiah, artworkTone: "sage", imageSrc: "", imageAlt: "", imageSource: "GENERATED",
    hasDishPhoto: false, animationVariant: "drift", available: true, modifierGroups: [], ...over,
  };
}

const base = (menuItems: MenuItem[]): MenuBookInput => ({
  store: { name: "Kedai <Contoh>", address: "Jl. Contoh 1, Jakarta", logoUrl: null },
  palette,
  menu: { categories: [{ id: "c1", name: "Kopi" }, { id: "c2", name: "Makanan" }], menuItems },
  orderModes: ["Makan di tempat", "Bawa pulang"],
  hoursText: "Setiap hari 08.00-22.00",
});

describe("menu book (ROB-14)", () => {
  it("writes whole rupiah prices and escapes names", () => {
    const book = buildMenuBook(base([item("a", "Es <b>Teh</b> & Susu", 25000)]));
    const html = book.pages.map((page) => page.html).join("");
    expect(html).toMatch(/Rp\s?25\.000/);
    expect(html).toContain("Es &lt;b&gt;Teh&lt;/b&gt; &amp; Susu");
    expect(html).toContain("Kedai &lt;Contoh&gt;");
    expect(html).not.toContain("<b>Teh</b>");
  });

  it("starts with a cover, ends with the last page, and numbers every page", () => {
    const book = buildMenuBook(base([item("a", "Kopi Susu", 20000), item("b", "Nasi Goreng", 30000, { categoryId: "c2" })]));
    expect(book.pages[0].kind).toBe("cover");
    expect(book.pages[book.pages.length - 1].kind).toBe("last");
    book.pages.forEach((page, index) => expect(page.html).toContain(`${index + 1}/${book.pages.length}`));
    expect(book.pages[0].html).toContain("1 menu");
    expect(book.pages[book.pages.length - 1].html).toContain("Setiap hari 08.00-22.00");
    expect(book.pages[0].html).toContain(`${PAGE_WIDTH}px`);
    expect(book.pages[0].html).toContain(`${PAGE_HEIGHT}px`);
  });

  it("marks a sold out item and leaves it out of the customization pages", () => {
    const sizes = group("g", "Ukuran", 1, 1, [option("o1", "Kecil"), option("o2", "Besar", 5000)]);
    const book = buildMenuBook(base([item("a", "Kopi Susu", 20000, { available: false, modifierGroups: [sizes] })]));
    expect(book.pages.some((page) => page.html.includes("Habis"))).toBe(true);
    expect(book.pages.some((page) => page.kind === "custom")).toBe(false);
  });

  it("shows required groups, the pick rule, the price delta, and nested levels", () => {
    const sugar = group("g2", "Gula", 0, 1, [option("s1", "Normal"), option("s2", "Less")]);
    const sizes = group("g1", "Ukuran", 1, 1, [option("o1", "Kecil"), option("o2", "Besar", 5000, [sugar])]);
    const toppings = group("g3", "Topping", 0, 3, [option("t1", "Boba", 4000)]);
    const book = buildMenuBook(base([item("a", "Kopi Susu", 20000, { modifierGroups: [sizes, toppings] })]));
    const custom = book.pages.filter((page) => page.kind === "custom").map((page) => page.html).join("");
    expect(custom).toContain("Wajib");
    expect(custom).toContain("Pilih 1");
    expect(custom).toContain("Pilih sampai 3");
    expect(custom).toMatch(/\+Rp\s?5\.000/);
    expect(custom).toContain("Gula");
    expect(custom).toContain("margin-left:18px");
    expect(book.pages[1].html).toContain("Pilih Ukuran, Topping");
  });

  it("cuts a long menu into several pages that all fit", () => {
    const many = Array.from({ length: 60 }, (_, i) => item(`i${i}`, `Menu ${i}`, 10000 + i * 500));
    const book = buildMenuBook(base(many));
    const menuPages = book.pages.filter((page) => page.kind === "menu");
    expect(menuPages.length).toBeGreaterThan(2);
    for (const page of menuPages) expect((page.html.match(/class="row/g) ?? []).length).toBeLessThanOrEqual(19);
    expect(book.pages.map((page) => page.html).join("")).toContain("Menu 59");
  });

  it("does not leave a category heading alone at the bottom of a page", () => {
    const first = Array.from({ length: 14 }, (_, i) => item(`a${i}`, `Kopi ${i}`, 20000));
    const book = buildMenuBook(base([...first, item("z", "Nasi Goreng", 30000, { categoryId: "c2" })]));
    for (const page of book.pages.filter((p) => p.kind === "menu")) {
      const afterHeading = page.html.split("</h2>");
      expect(afterHeading[afterHeading.length - 1]).toContain("class=\"row");
    }
  });

  it("keeps the same fingerprint when nothing changes and changes it when a price does", () => {
    const a = buildMenuBook(base([item("a", "Kopi Susu", 20000)]));
    const same = buildMenuBook(base([item("a", "Kopi Susu", 20000)]));
    const priced = buildMenuBook(base([item("a", "Kopi Susu", 21000)]));
    const recolored = buildMenuBook({ ...base([item("a", "Kopi Susu", 20000)]), palette: brandPalette({ primary: "#1a3a8a", secondary: "#211c18", accent: "#d89245" }) });
    expect(same.fingerprint).toBe(a.fingerprint);
    expect(priced.fingerprint).not.toBe(a.fingerprint);
    expect(recolored.fingerprint).not.toBe(a.fingerprint);
  });

  it("takes the colours from the merchant palette and never hard codes a brand", () => {
    const html = buildMenuBook(base([item("a", "Kopi Susu", 20000)])).pages[0].html;
    expect(html).toContain(palette.primary);
    expect(html).toContain(palette.accent);
    expect(html.toLowerCase()).not.toContain("nostro");
  });

  it("uses the logo only for a web or data address", () => {
    const withLogo = buildMenuBook({ ...base([]), store: { name: "Kedai", address: null, logoUrl: "https://cdn.example/logo.png" } }).pages[0].html;
    const bad = buildMenuBook({ ...base([]), store: { name: "Kedai", address: null, logoUrl: "javascript:alert(1)" } }).pages[0].html;
    expect(withLogo).toContain('src="https://cdn.example/logo.png"');
    expect(bad).not.toContain("javascript:");
    expect(bad).toContain("initial");
  });

  it("gives a branch with no menu only the cover and the last page", () => {
    const book = buildMenuBook(base([]));
    expect(book.pages.map((page) => page.kind)).toEqual(["cover", "last"]);
  });
});
