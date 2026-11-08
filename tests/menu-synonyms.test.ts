import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { parseSynonyms, MAX_SYNONYMS } = await import("@/server/menu/synonyms");

describe("other names of a dish, as typed in Studio (ROB-11)", () => {
  it("splits on commas, semicolons and new lines and keeps the words as typed", () => {
    expect(parseSynonyms("Nasgor, nasi goreng biasa;\n  Nasi  Gor ").map((p) => p.synonym)).toEqual(["Nasgor", "nasi goreng biasa", "Nasi Gor"]);
  });
  it("drops empty entries and repeats of the same words, whatever the case", () => {
    expect(parseSynonyms(" , Nasgor,, NASGOR ,nasgor").map((p) => p.norm)).toEqual(["nasgor"]);
  });
  it("reads the words the way the server does", () => {
    expect(parseSynonyms("Nás-Gor")[0]!.norm).toBe("nas gor");
  });
  it("refuses a name that is too short or too long, with the name in the message", () => {
    expect(() => parseSynonyms("a")).toThrow(/"a"/);
    expect(() => parseSynonyms("x".repeat(41))).toThrow(/2 sampai 40/);
  });
  it("refuses more than the limit and says how many to remove", () => {
    const nine = Array.from({ length: MAX_SYNONYMS + 1 }, (_, i) => `nama${i}`).join(",");
    expect(() => parseSynonyms(nine)).toThrow(/Hapus 1/);
  });
  it("accepts an empty field, which clears the names", () => {
    expect(parseSynonyms("  ")).toEqual([]);
  });
});
