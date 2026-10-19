import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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
