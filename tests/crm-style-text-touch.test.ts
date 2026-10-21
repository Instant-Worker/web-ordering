import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * QA smoke of #555: the Isi pesan editor's controls were 36–40 px. One hand on a phone needs 44 px at
 * least (Studio's phone block raises admin buttons to 48). Read from the editor's part of crm.css.
 */
const css = readFileSync(path.join(process.cwd(), "src/app/admin/(app)/m/[merchant]/crm/crm.css"), "utf8");
const editor = css.slice(css.indexOf("Isi pesan: editable texts")).replace(/\/\*[\s\S]*?\*\//g, "");

function minHeight(selector: string): number {
  const rules = [...editor.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) => selectors.split(",").some((s) => s.trim() === selector));
  const heights = rules.flatMap(([, , body]) => [...body.matchAll(/min-height:\s*(\d+)px/g)].map((m) => Number(m[1])));
  expect(heights.length, selector).toBeGreaterThan(0);
  return Math.max(...heights);
}

describe("Isi pesan touch targets (#539)", () => {
  it.each([".crm-texts-item", ".crm-seg button", ".crm-texts-chip", ".crm-texts-insert .crm-vars button", ".crm-texts-actions .admin-button", ".crm-texts-toast button", ".crm-texts-pick select"])(
    "%s is at least 44 px",
    (selector) => {
      expect(minHeight(selector)).toBeGreaterThanOrEqual(44);
    },
  );
});
