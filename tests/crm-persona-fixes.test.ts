import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WAITING_FOR_WHATSAPP, campaignStatus } from "@/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status";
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

describe("honest promo status and Kirim lagi on Ringkasan (#544 points 3 and 6)", () => {
  const counts = (over: Partial<Record<"queued" | "sent" | "delivered" | "read", number>> = {}) => ({ queued: 0, sent: 0, delivered: 0, read: 0, ...over });

  it("never calls a promo with nothing sent Terkirim", () => {
    // The persona test: the old form's "Sekarang" without WhatsApp, 0 sent and 2 waiting.
    expect(campaignStatus({ status: "sent", counts: counts({ queued: 2 }) }, false)).toEqual({ label: WAITING_FOR_WHATSAPP, tone: "warn" });
    expect(campaignStatus({ status: "sent", counts: counts({ queued: 2 }) }, true).label).toBe("Menunggu dikirim");
    expect(campaignStatus({ status: "sending", counts: counts({ queued: 5 }) }, false).label).toBe(WAITING_FOR_WHATSAPP);
  });

  it("keeps Terkirim once a message went out, and the other statuses as they were", () => {
    expect(campaignStatus({ status: "sent", counts: counts({ sent: 1, queued: 1 }) }, false).label).toBe("Terkirim");
    // Everyone suppressed or held back: nothing waits, nothing to wait for.
    expect(campaignStatus({ status: "sent", counts: counts() }, false).label).toBe("Terkirim");
    expect(campaignStatus({ status: "cancelled", counts: counts({ delivered: 1 }) }, true).label).toBe("Dihentikan, sebagian terkirim");
    expect(campaignStatus({ status: "draft", counts: counts() }, false).label).toBe("Draf");
  });

  it("refuses the old form's Sekarang and Jadwalkan without a sender, before saving anything", () => {
    const actions = read(`${CRM_UI}/actions.ts`);
    const body = actions.slice(actions.indexOf("export async function saveCampaignAction"), actions.indexOf("export async function scheduleCampaignAction"));
    expect(body.indexOf('senderModes()[template.channel] === "off"')).toBeGreaterThan(-1);
    expect(body.indexOf('senderModes()[template.channel] === "off"')).toBeLessThan(body.indexOf("saveCampaign("));
  });

  it("shows the newest sent promo with Kirim lagi on Ringkasan", () => {
    const page = read(`${CRM_UI}/page.tsx`);
    expect(page).toContain("Promo terakhir");
    expect(page).toContain("<SendAgain slug={slug} campaignId={lastPromo.id} />");
  });
});
