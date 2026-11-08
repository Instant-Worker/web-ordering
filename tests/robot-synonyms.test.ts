import { describe, expect, it, vi } from "vitest";
import type { Catalog, CatalogDish } from "@/server/counter/catalog";

vi.mock("server-only", () => ({}));
const { applySynonyms, normalizeSynonym } = await import("@/server/robot/synonyms");
const { uncoveredParts } = await import("@/server/ai/order-words");

const dish = (id: string, name: string, over: Partial<CatalogDish> = {}): CatalogDish => ({ id, name, kind: "item", isActive: true, notSoldHere: false, ...over }) as CatalogDish;
const catalog = (...dishes: CatalogDish[]) => ({ dishes: new Map(dishes.map((d) => [d.id, d])) }) as unknown as Catalog;
const menu = catalog(dish("d1", "Nasi Goreng"), dish("d2", "Es Teh Manis"), dish("d3", "Mie Setan", { notSoldHere: true }), dish("d4", "Telur", { kind: "modifier" }));

describe("synonyms of a dish (ROB-11)", () => {
  it("reads a synonym the way the words of a text are read", () => {
    expect(normalizeSynonym("  Nás-Gor ")).toBe("nas gor");
  });
  it("swaps a whole-word synonym for the dish name and keeps the quantity", () => {
    expect(applySynonyms("Nasgor 2 sama ice tea", [{ dishId: "d1", synonymNorm: "nasgor" }, { dishId: "d2", synonymNorm: "ice tea" }], menu)).toBe("nasi goreng 2 sama es teh manis");
  });
  it("does not touch a word that only contains the synonym", () => {
    expect(applySynonyms("nasgorengan satu", [{ dishId: "d1", synonymNorm: "nasgor" }], menu)).toBe("nasgorengan satu");
  });
  it("tries the longest synonym first", () => {
    expect(applySynonyms("es tehnya", [{ dishId: "d1", synonymNorm: "es" }, { dishId: "d2", synonymNorm: "es tehnya" }], menu)).toBe("es teh manis");
  });
  it("ignores a dish that is not on this branch's menu, not sold here, or not a dish", () => {
    const text = "mie 1 sama telur";
    const synonyms = [{ dishId: "d3", synonymNorm: "mie" }, { dishId: "d4", synonymNorm: "telur" }, { dishId: "gone", synonymNorm: "sama" }];
    expect(applySynonyms(text, synonyms, menu)).toBe(text);
  });
  // The reader asks about an item it could not place by its own part of the text (`uncoveredParts`), so the separators must survive the swap.
  it.each([
    ["comma", "Nasgor 2, mie ayam"],
    ["semicolon", "Nasgor 2; mie ayam"],
    ["newline", "Nasgor 2\nmie ayam"],
    ["plus", "Nasgor 2 + mie ayam"],
  ])("keeps the %s between items, so an unreadable item is still asked about", (_name, text) => {
    const swapped = applySynonyms(text, [{ dishId: "d1", synonymNorm: "nasgor" }], menu);
    expect(swapped).toContain("nasi goreng 2");
    expect(uncoveredParts(swapped, ["nasi goreng"])).toEqual(["mie ayam"]);
  });
  it("leaves a part without a synonym exactly as written", () => {
    expect(applySynonyms("Nasgor 2, Mie  Ayam!", [{ dishId: "d1", synonymNorm: "nasgor" }], menu)).toBe("nasi goreng 2, Mie  Ayam!");
  });
  it("does not double a word when the guest wrote the whole name and the synonym starts it", () => {
    const synonyms = [{ dishId: "d2", synonymNorm: "es teh" }];
    expect(applySynonyms("es teh manis 2", synonyms, menu)).toBe("es teh manis 2");
    expect(applySynonyms("es teh 2", synonyms, menu)).toBe("es teh manis 2");
  });
  it("returns the text as written when there is nothing to swap", () => {
    expect(applySynonyms("Satu Kopi!", [], menu)).toBe("Satu Kopi!");
  });
});
