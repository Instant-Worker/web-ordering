import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { advancedOpen, promoCapHref } from "@/app/admin/(app)/m/[merchant]/crm/_lib/program-links";

describe("'Ubah di Poin & hadiah' opens Batas promo (QA smoke of #511, S2)", () => {
  it("asks the programme page to open Pengaturan lanjutan, and points at the field", () => {
    expect(promoCapHref("/admin/m/nostro/crm/program")).toBe("/admin/m/nostro/crm/program?lanjutan=1#promo-cap");
    expect(advancedOpen({ lanjutan: "1" })).toBe(true);
    expect(advancedOpen({ lanjutan: ["1", "0"] })).toBe(true);
  });

  it("keeps the fold closed on an ordinary visit (the reverse case)", () => {
    expect(advancedOpen({})).toBe(false);
    expect(advancedOpen({ lanjutan: "0" })).toBe(false);
    expect(advancedOpen({ lanjutan: "ya" })).toBe(false);
  });

  it("is wired: the promo screen links with it, the fold opens from it, and the field has the id", () => {
    const promo = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/QuickPromo.tsx", "utf8");
    expect(promo).toMatch(/href=\{promoCapHref\(programHref\)\}/);
    const page = readFileSync("src/app/admin/(app)/m/[merchant]/crm/program/page.tsx", "utf8");
    expect(page).toMatch(/<details className="crm-details" open=\{showAdvanced\}>\s*<summary>Pengaturan lanjutan<\/summary>/);
    expect(page).toContain('id="promo-cap"');
  });
});

describe("Batas promo lands below the sticky bars (QA re-smoke of #511, R1)", () => {
  const css = readFileSync("src/app/admin/(app)/m/[merchant]/crm/crm.css", "utf8");
  const px = (rule: string, prop: string) => {
    const body = css.match(new RegExp(`(^|\\n)${rule.replace(/[.#]/g, "\\$&")} \\{([^}]*)\\}`))?.[2] ?? "";
    const value = body.match(new RegExp(`(^|\\s)${prop}:\\s*(\\d+)px`))?.[2];
    return value === undefined ? null : Number(value);
  };

  it("gives #promo-cap a scroll margin taller than the header and the CRM tabs together", () => {
    const tabsTop = px(".crm-tabs", "top");
    const tabLink = px(".crm-tabs a", "min-height");
    expect(tabsTop).not.toBeNull();
    expect(tabLink).not.toBeNull();
    const margin = px("#promo-cap", "scroll-margin-top");
    expect(margin).not.toBeNull();
    // The tabs' own padding is 8px above and below.
    expect(margin!).toBeGreaterThanOrEqual(tabsTop! + tabLink! + 16);
  });

  it("reads no margin for a rule that has none (the reverse case)", () => {
    expect(px(".crm-tabs", "scroll-margin-top")).toBeNull();
  });
});
