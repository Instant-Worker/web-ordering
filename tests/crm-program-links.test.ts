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
