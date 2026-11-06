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

/* ORD2-15b: the kind of sample picture a category picks, and which option picture follows from it. */

describe("kind of sample picture", () => {
  it("lists the six kinds of the design files and labels each in Indonesian", () => {
    expect([...ART_KINDS].sort()).toEqual(["makanan", "minuman_dingin", "minuman_panas", "paket", "pastry", "umum"]);
    for (const kind of ART_KINDS) expect(ART_KIND_LABELS[kind]).toMatch(/\S/);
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
