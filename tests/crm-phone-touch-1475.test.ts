import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// #1475, Studio CRM on a 390 px phone: 44 px targets, an off send button that looks off, one input style.
const css = readFileSync(path.join(process.cwd(), "src/app/admin/(app)/m/[merchant]/crm/crm.css"), "utf8");
const rule = (selector: string) => {
  const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
  expect(m, selector).not.toBeNull();
  return m![1];
};

describe("CRM on a phone (#1475)", () => {
  it("makes the test customer's name and Hapus data links 44 px tall, one under the other", () => {
    expect(rule(".crm-test-row a")).toMatch(/min-height:\s*44px/);
    expect(rule(".crm-test-row")).toMatch(/display:\s*grid/);
  });

  it("makes links in an empty card, like Mulai program stempel, 44 px tall", () => {
    expect(rule(".crm-empty a")).toMatch(/min-height:\s*44px/);
  });

  it("draws an off send button flat and grey, not as a live teal one", () => {
    const body = rule(".crm-sheet-send:disabled");
    expect(body).toMatch(/background:\s*var\(--crm-line\)/);
    expect(body).toMatch(/opacity:\s*1/);
  });

  it("gives Mau kirim apa? the rounded border and focus ring of the cards and chips around it", () => {
    const body = rule(".crm-promo-ask input");
    expect(body).toMatch(/border:\s*1px solid var\(--crm-line\)/);
    expect(body).toMatch(/border-radius:\s*var\(--crm-radius\)/);
    expect(body).not.toMatch(/\d+ms/);
    expect(rule(".crm-promo-ask input:focus-visible")).toMatch(/outline:\s*3px solid var\(--crm-accent\)/);
  });
});
