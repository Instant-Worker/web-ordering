import { describe, expect, it } from "vitest";
import { brandPalette } from "@/lib/brand/palette";
import { buildMenuBook, renderMenuBookPage, type BookNode, type MenuBookInput, type MenuBookPage } from "@/server/order/wa/menu-book";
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

/** Every text in a page, in order. */
function texts(node: BookNode | string | undefined): string[] {
  if (node === undefined) return [];
  if (typeof node === "string") return [node];
  const children = node.props.children;
  return (Array.isArray(children) ? children : children === undefined ? [] : [children]).flatMap((child) => texts(child));
}
const all = (pages: MenuBookPage[]) => pages.flatMap((page) => texts(page.tree)).join("\n");
const json = (pages: MenuBookPage[]) => JSON.stringify(pages.map((page) => page.tree));

describe("menu book (ROB-14)", () => {
  it("writes whole rupiah prices and keeps names as plain text", () => {
    const book = buildMenuBook(base([item("a", "Es <b>Teh</b> & Susu", 25000)]));
    expect(all(book.pages)).toMatch(/Rp\s?25\.000/);
    expect(all(book.pages)).toContain("Es <b>Teh</b> & Susu");
    expect(all(book.pages)).toContain("Kedai <Contoh>");
  });

  it("starts with a cover, ends with the last page, and numbers every page", () => {
    const book = buildMenuBook(base([item("a", "Kopi Susu", 20000), item("b", "Nasi Goreng", 30000, { categoryId: "c2" })]));
    expect(book.pages[0].kind).toBe("cover");
    expect(book.pages[book.pages.length - 1].kind).toBe("last");
    book.pages.forEach((page, index) => expect(texts(page.tree)).toContain(`${index + 1}/${book.pages.length}`));
    expect(texts(book.pages[0].tree)).toContain("1 menu");
    expect(all([book.pages[book.pages.length - 1]])).toContain("Setiap hari 08.00-22.00");
  });

  it("marks a sold out item and leaves it out of the customization pages", () => {
    const sizes = group("g", "Ukuran", 1, 1, [option("o1", "Kecil"), option("o2", "Besar", 5000)]);
    const book = buildMenuBook(base([item("a", "Kopi Susu", 20000, { available: false, modifierGroups: [sizes] })]));
    expect(all(book.pages)).toContain("Habis");
    expect(book.pages.some((page) => page.kind === "custom")).toBe(false);
  });

  it("shows required groups, the pick rule, the price delta, and nested levels", () => {
    const sugar = group("g2", "Gula", 0, 1, [option("s1", "Normal"), option("s2", "Less")]);
    const sizes = group("g1", "Ukuran", 1, 1, [option("o1", "Kecil"), option("o2", "Besar", 5000, [sugar])]);
    const toppings = group("g3", "Topping", 0, 3, [option("t1", "Boba", 4000)]);
    const book = buildMenuBook(base([item("a", "Kopi Susu", 20000, { modifierGroups: [sizes, toppings] })]));
    const custom = all(book.pages.filter((page) => page.kind === "custom"));
    expect(custom).toContain("Wajib · Pilih 1");
    expect(custom).toContain("Pilih sampai 3");
    expect(custom).toMatch(/\+Rp\s?5\.000/);
    expect(custom).toContain("Gula");
    expect(json(book.pages.filter((page) => page.kind === "custom"))).toContain(`"marginLeft":${18 * 2}`);
    expect(texts(book.pages[1].tree)).toContain("Pilih Ukuran, Topping");
  });

  it("cuts a long menu into several pages that all fit", () => {
    const many = Array.from({ length: 60 }, (_, i) => item(`i${i}`, `Menu ${i}`, 10000 + i * 500));
    const book = buildMenuBook(base(many));
    const menuPages = book.pages.filter((page) => page.kind === "menu");
    expect(menuPages.length).toBeGreaterThan(2);
    for (const page of menuPages) expect(texts(page.tree).filter((t) => /^Menu \d+$/.test(t)).length).toBeLessThanOrEqual(19);
    expect(all(book.pages)).toContain("Menu 59");
  });

  it("lists every category on the cover, over more pages when there are many", () => {
    const categories = Array.from({ length: 40 }, (_, i) => ({ id: `k${i}`, name: `Kategori ${i + 1}` }));
    const menuItems = categories.map((c, i) => item(`i${i}`, `Menu ${i}`, 10000, { categoryId: c.id }));
    const book = buildMenuBook({ ...base([]), menu: { categories, menuItems } });
    const cover = book.pages.filter((page) => page.kind === "cover");
    expect(cover.length).toBeGreaterThan(1);
    const listed = cover.flatMap((page) => texts(page.tree));
    for (const c of categories) expect(listed).toContain(c.name);
    expect(texts(book.pages[0].tree)).toContain("Buku menu");
    expect(book.pages[0].kind).toBe("cover");
  });

  it("does not leave a category heading alone at the bottom of a page", () => {
    const first = Array.from({ length: 14 }, (_, i) => item(`a${i}`, `Kopi ${i}`, 20000));
    const book = buildMenuBook(base([...first, item("z", "Nasi Goreng", 30000, { categoryId: "c2" })]));
    for (const page of book.pages.filter((p) => p.kind === "menu")) {
      const t = texts(page.tree);
      const last = t.filter((x) => x !== "Kedai <Contoh>" && !/^\d+\/\d+$/.test(x) && x !== "Jl. Contoh 1, Jakarta").pop();
      expect(last).not.toBe("Makanan");
      expect(last).not.toBe("Kopi");
    }
  });

  it("keeps the same fingerprint when nothing changes and changes it when a price or colour does", () => {
    const a = buildMenuBook(base([item("a", "Kopi Susu", 20000)]));
    const same = buildMenuBook(base([item("a", "Kopi Susu", 20000)]));
    const priced = buildMenuBook(base([item("a", "Kopi Susu", 21000)]));
    const recolored = buildMenuBook({ ...base([item("a", "Kopi Susu", 20000)]), palette: brandPalette({ primary: "#1a3a8a", secondary: "#211c18", accent: "#d89245" }) });
    expect(same.fingerprint).toBe(a.fingerprint);
    expect(priced.fingerprint).not.toBe(a.fingerprint);
    expect(recolored.fingerprint).not.toBe(a.fingerprint);
  });

  it("takes the colours from the merchant palette and never hard codes a brand", () => {
    const out = json(buildMenuBook(base([item("a", "Kopi Susu", 20000)])).pages);
    expect(out).toContain(palette.primary);
    expect(out).toContain(palette.accent);
    expect(out.toLowerCase()).not.toContain("nostro");
  });

  it("uses the logo only for a web or data address", () => {
    const withLogo = json(buildMenuBook({ ...base([]), store: { name: "Kedai", address: null, logoUrl: "https://cdn.example/logo.png" } }).pages);
    const bad = json(buildMenuBook({ ...base([]), store: { name: "Kedai", address: null, logoUrl: "javascript:alert(1)" } }).pages);
    expect(withLogo).toContain('"src":"https://cdn.example/logo.png"');
    expect(bad).not.toContain("javascript:");
    expect(bad).not.toContain('"src"');
  });

  it("gives a branch with no menu only the cover and the last page", () => {
    expect(buildMenuBook(base([])).pages.map((page) => page.kind)).toEqual(["cover", "last"]);
  });

  it("draws a page as a 1080x1920 PNG without a browser", async () => {
    const sizes = group("g", "Ukuran", 1, 1, [option("o1", "Kecil"), option("o2", "Besar", 5000)]);
    const book = buildMenuBook(base([item("a", "Kopi Susu", 20000, { modifierGroups: [sizes] })]));
    for (const page of book.pages) {
      const png = await renderMenuBookPage(page);
      expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
      expect(new DataView(png.buffer, png.byteOffset).getUint32(16)).toBe(1080);
      expect(new DataView(png.buffer, png.byteOffset).getUint32(20)).toBe(1920);
    }
  });

  describe("the photo styles (B, C, D)", () => {
    const sizes = group("g", "Ukuran", 1, 1, [option("o1", "Kecil"), option("o2", "Besar", 5000)]);
    const photo = "https://cdn.example/kopi.jpg";
    const items = [
      item("a", "Kopi Susu", 20000, { hasDishPhoto: true, imageSrc: photo, modifierGroups: [sizes] }),
      item("b", "Es Teh", 8000),
      item("c", "Nasi Goreng", 30000, { categoryId: "c2", artKind: "mangkuk", available: false }),
      item("d", "Burger", 35000, { categoryId: "c2", artKind: "burger" }),
    ];

    it("keeps style A free of photos and gives each photo style its own look", () => {
      const a = buildMenuBook(base(items));
      expect(a.photoUrls).toEqual([]);
      expect(json(a.pages)).not.toContain('"slot:');
      const fingerprints = new Set([a.fingerprint]);
      for (const style of ["b", "c", "d"] as const) {
        const book = buildMenuBook({ ...base(items), style, featuredItemId: "a" });
        expect(book.photoUrls).toEqual([photo]);
        expect(all(book.pages)).toContain("Burger");
        fingerprints.add(book.fingerprint);
      }
      expect(fingerprints.size).toBe(4);
    });

    it("shows the featured dish large in D, once, and only when it is sold and has a photo", () => {
      const d = buildMenuBook({ ...base(items), style: "d", featuredItemId: "a" });
      expect(all(d.pages)).toContain("Menu unggulan");
      expect(all(d.pages).match(/Kopi Susu/g)).toHaveLength(2);
      for (const featuredItemId of [null, "zzz", "b", "c"]) expect(all(buildMenuBook({ ...base(items), style: "d", featuredItemId }).pages)).not.toContain("Menu unggulan");
    });

    it("puts a thumbnail on every option and dish of the customization pages", () => {
      const book = buildMenuBook({ ...base(items), style: "c" });
      const custom = json(book.pages.filter((page) => page.kind === "custom"));
      expect(custom.match(/"slot:/g)!.length).toBeGreaterThanOrEqual(3);
    });

    it("draws every style with the photo fetched or the default picture, as a PNG", async () => {
      const dot = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      for (const style of ["b", "c", "d"] as const) {
        const book = buildMenuBook({ ...base(items), style, featuredItemId: "a" });
        for (const page of book.pages) {
          for (const photos of [new Map([[photo, dot]]), new Map<string, string>()]) {
            const png = await renderMenuBookPage(page, { photos, accent: palette.accent });
            expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
          }
        }
      }
    });
  });
});

describe("the book is checked against the menu when a guest asks for it (#1185)", () => {
  it("calls refreshMenuBook before reading the stored pages, and only with storage", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/server/order/wa/conversation.ts", "utf8");
    const refresh = source.indexOf("await refreshMenuBook(");
    expect(refresh).toBeGreaterThan(-1);
    expect(refresh).toBeLessThan(source.indexOf("await getMenuBookPages("));
    expect(source).toMatch(/!recent && conv\.merchantId && conv\.storeId && storage\) await refreshMenuBook/);
  });
});
