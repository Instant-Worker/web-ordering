import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PROMO_SENTENCE_MAX, promoHref, promoSentence } from "@/app/admin/(app)/m/[merchant]/crm/_lib/promo-links";

const ROOT = process.cwd();
const CRM_UI = "src/app/admin/(app)/m/[merchant]/crm";
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

describe("ways into the promo screen (#544 points 1 and 2)", () => {
  it("opens the promo screen itself, with the owner's sentence when there is one", () => {
    expect(promoHref("/admin/m/kedai/crm")).toBe("/admin/m/kedai/crm/messages/promo");
    expect(promoHref("/admin/m/kedai/crm", "  ")).toBe("/admin/m/kedai/crm/messages/promo");
    expect(promoHref("/admin/m/kedai/crm", "voucher 10 ribu & gratis kopi")).toBe(
      "/admin/m/kedai/crm/messages/promo?kalimat=voucher%2010%20ribu%20%26%20gratis%20kopi",
    );
  });

  it("reads the sentence back trimmed and no longer than the field", () => {
    expect(promoSentence({ kalimat: "  gratis croissant buat pelanggan setia " })).toBe("gratis croissant buat pelanggan setia");
    expect(promoSentence({ kalimat: ["satu", "dua"] })).toBe("satu");
    expect(promoSentence({ kalimat: "   " })).toBeNull();
    expect(promoSentence({})).toBeNull();
    expect(promoSentence({ kalimat: "x".repeat(400) })?.length).toBe(PROMO_SENTENCE_MAX);
  });

  it("sends Ringkasan's Kirim promo to the promo screen, not to Kirim pesan", () => {
    const page = read(`${CRM_UI}/page.tsx`);
    expect(page).toContain("promoHref(base)");
    expect(page).not.toMatch(/href=\{`\$\{base\}\/messages`\}[^<]*>\s*Kirim promo/);
  });

  it("puts the sentence field and the starter pack on Hari ini and on Ringkasan", () => {
    for (const file of [`${CRM_UI}/page.tsx`, "src/app/admin/(app)/m/[merchant]/_home/CustomersCard.tsx"]) {
      const source = read(file);
      expect(source, file).toContain("<PromoAsk");
      expect(source, file).toContain("<StarterPack");
    }
  });
});
