import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PROGRAM, validateProgram } from "@/server/crm/program";

vi.mock("server-only", () => ({}));

/**
 * Review of #503: the merge left two "redeemRequiresVerified" checkboxes in the programme form.
 * `FormData.get` reads the first value and an unticked box sends none, so unticking the visible one
 * saved nothing. Every field name and element id on the page appears once.
 */
const PAGE = "src/app/admin/(app)/m/[merchant]/crm/program/page.tsx";

function repeated(source: string, attribute: "name" | "id"): string[] {
  const values = [...source.matchAll(new RegExp(`\\b${attribute}="([^"]+)"`, "g"))].map((m) => m[1]);
  return [...new Set(values.filter((value, i) => values.indexOf(value) !== i))];
}

describe("Poin & hadiah programme form (#503 review)", () => {
  const source = readFileSync(PAGE, "utf8");

  it("names each field once, so a switch saves what it shows", () => {
    expect(source).toContain('name="redeemRequiresVerified"');
    expect(repeated(source, "name")).toEqual([]);
  });

  it("gives each element its own id, so aria-describedby points at one help text", () => {
    expect(repeated(source, "id")).toEqual([]);
  });
});

describe("Batas promo on Poin & hadiah (#400 unit 5, #503 review)", () => {
  it("is a field of the programme form, read and saved as whole days", () => {
    const source = readFileSync(PAGE, "utf8");
    expect(source).toContain('name="promoCapDays"');
    const action = readFileSync("src/app/admin/(app)/m/[merchant]/crm/actions.ts", "utf8");
    expect(action).toMatch(/promoCapDays: formData\.has\("promoCapDays"\) \? whole\(formData, "promoCapDays"/);
  });
});

describe("Batas promo bounds", () => {
  it("takes 0 to 90 whole days, and leaves the cap alone when the form does not send it", () => {
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: 0 })).not.toThrow();
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: 90 })).not.toThrow();
    expect(() => validateProgram({ ...DEFAULT_PROGRAM })).not.toThrow();
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: 91 })).toThrow(/Batas promo/);
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: 1.5 })).toThrow(/Batas promo/);
  });
});
