import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ART_KINDS,
  ART_KIND_LABELS,
  OPTION_ART_BY_KIND,
  OPTION_ART_KINDS,
  artKindOfCategories,
  optionArtOf,
  parseArtKind,
  toArtKind,
} from "@/lib/menu/art-kind";
import { DISH_ART_MARKUP, OPTION_ART_MARKUP } from "@/lib/menu/default-art-motifs";

/* ORD2-15b: the kind of sample picture a category picks, and which option picture follows from it. */

describe("kind of sample picture", () => {
  it("lists the ten kinds of the design files and labels each in Indonesian", () => {
    expect([...ART_KINDS].sort()).toEqual(["burger", "dessert", "makanan", "mangkuk", "minuman_dingin", "minuman_panas", "paket", "pastry", "snack", "umum"]);
    for (const kind of ART_KINDS) expect(ART_KIND_LABELS[kind]).toMatch(/\S/);
  });

  it("has a motif for every kind and option kind, and the database check names the same kinds", () => {
    for (const kind of ART_KINDS) expect(DISH_ART_MARKUP[kind], kind).toMatch(/</);
    for (const kind of OPTION_ART_KINDS) expect(OPTION_ART_MARKUP[kind], kind).toMatch(/</);
    const check = readFileSync("db/migrations/0169_menu_book_styles.sql", "utf8").match(/art_kind IN \(([^)]*)\)/)![1];
    expect(check.match(/'([a-z_]+)'/g)!.map((value) => value.slice(1, -1)).sort()).toEqual([...ART_KINDS].sort());
  });

  it("reads a form field: empty is the default, a listed kind passes, anything else is refused", () => {
    expect(parseArtKind("")).toEqual({ ok: true, value: "umum" });
    expect(parseArtKind(null)).toEqual({ ok: true, value: "umum" });
    for (const kind of ART_KINDS) expect(parseArtKind(kind)).toEqual({ ok: true, value: kind });
    for (const bad of ["Makanan", "bakso", "umum ", "__proto__", "1", 1, {}]) expect(parseArtKind(bad).ok).toBe(false);
  });

  it("reads a stored value, an unknown row as the default", () => {
    expect(toArtKind("pastry")).toBe("pastry");
    expect(toArtKind("lama")).toBe("umum");
  });

  it("points every category kind at one option picture, the plain one for no kind", () => {
    for (const kind of ART_KINDS) expect(OPTION_ART_KINDS).toContain(OPTION_ART_BY_KIND[kind]);
    expect(optionArtOf(undefined)).toBe("umum");
    expect(optionArtOf("umum")).toBe("umum");
    expect(optionArtOf("minuman_dingin")).toBe("ukuran");
    expect(optionArtOf("makanan")).toBe("topping");
  });

  it("takes the first category of a dish that picked a kind", () => {
    expect(artKindOfCategories([])).toBe("umum");
    expect(artKindOfCategories(["umum", "pastry", "paket"])).toBe("pastry");
    expect(artKindOfCategories(["umum"])).toBe("umum");
  });
});
