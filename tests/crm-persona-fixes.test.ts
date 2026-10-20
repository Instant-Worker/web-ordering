import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { promoConsentNote } from "@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block";
import { withoutPromoConsent } from "@/server/crm/audience";
import { recordConsent, updateProfile } from "@/server/crm/customers";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { DEFAULT_TIERS } from "@/server/crm/program";
import { listSuggestions, refreshSuggestions } from "@/server/crm/suggestions";
import { freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";
import { WAITING_FOR_WHATSAPP, campaignStatus } from "@/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status";
import { PROMO_SENTENCE_MAX, promoHref, promoSentence } from "@/app/admin/(app)/m/[merchant]/crm/_lib/promo-links";

vi.mock("server-only", () => ({}));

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

describe("honest copy (#544 points 7 to 10)", () => {
  it("promises the guest a voucher only when they can see it", () => {
    const give = read(`${CRM_UI}/_ui/GiveVoucher.tsx`);
    expect(give).toContain('"Voucher tersimpan. Tamu bisa memakainya setelah WhatsApp tersambung."');
    expect(give).toContain("guestCanUse ? GIVEN : GIVEN_WAITING");
    expect(read(`${CRM_UI}/customers/[customerId]/page.tsx`)).toContain("guestCanUse={otpSendingAvailable()}");
  });

  it("reads the points badge from the saved programme, and folds Hadiah lainnya", () => {
    const page = read(`${CRM_UI}/program/page.tsx`);
    expect(page).toContain('saved ? (saved.isActive ? "Poin aktif" : "Poin berhenti") : "Poin belum dimulai"');
    expect(page).not.toMatch(/program\.isActive \? "Poin aktif"/);
    expect(page).not.toMatch(/<details[^>]*open=\{othersInUse\}/);
  });

  it("names the first level Pelanggan for new merchants", () => {
    expect(DEFAULT_TIERS[0].name).toBe("Pelanggan");
  });

  it("says who a promo leaves out for no consent, and where to record it", () => {
    expect(promoConsentNote(0)).toBeNull();
    expect(promoConsentNote(5)).toBe("5 pelanggan belum setuju terima promo, jadi tidak dihitung. Catat persetujuannya di detail pelanggan, lewat tombol “Catat mau terima promo”.");
  });
});

describe.skipIf(!testDatabaseUrl)("five customers against PostgreSQL (#544 point 10 and the suggestions question)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  // 21 Oct 2026, 10:00 WIB: the persona test's day.
  const NOW = new Date("2026-10-21T03:00:00Z");
  const ids: string[] = [];

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "kedai-lima");
    // Five new guests, one order each today, as on the persona test's merchant.
    for (let i = 1; i <= 5; i++) {
      const phone = `0812000123${String(i).padStart(2, "0")}`;
      const r = await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, name: `Tamu ${i}`, lines: [{ dish: "Kopi Susu" }], at: NOW }), NOW);
      ids.push(r.customerId!);
    }
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("counts the five as left out until they agree to receive promos", async () => {
    expect(await withoutPromoConsent(crm, menu.merchantId, {}, NOW)).toBe(5);
    await recordConsent(crm, menu.merchantId, ids[0], "whatsapp", true, "studio", null, NOW);
    expect(await withoutPromoConsent(crm, menu.merchantId, {}, NOW)).toBe(4);
  });

  it("has no ready suggestion for five new customers: none is lapsed, has a birthday on file or expiring points", async () => {
    for (const id of ids) await recordConsent(crm, menu.merchantId, id, "whatsapp", true, "studio", null, NOW);
    expect(await refreshSuggestions(crm, menu.merchantId, NOW)).toBe(0);
    expect(await listSuggestions(crm, menu.merchantId, NOW)).toEqual([]);
  });

  it("prepares the birthday suggestion once consented customers have a birthday within the week", async () => {
    // Birthdays three days ahead. Five of them, so the 10% control group cannot keep everyone back.
    for (const id of ids) await updateProfile(crm, menu.merchantId, id, { name: null, birthDate: "1990-10-24" });
    expect(await refreshSuggestions(crm, menu.merchantId, NOW)).toBe(1);
    const [card] = await listSuggestions(crm, menu.merchantId, NOW);
    expect(card).toMatchObject({ kind: "birthday_week" });
    expect(card.audience + card.heldOut).toBe(5);
  });
});
