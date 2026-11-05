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
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";
import { WAITING_FOR_EMAIL, WAITING_FOR_WHATSAPP, campaignStatus, promoSenderReady, senderOffMessage } from "@/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status";
import { PROMO_SENTENCE_MAX, promoAgainHref, promoAgainId, promoHref, promoSentence } from "@/app/admin/(app)/m/[merchant]/crm/_lib/promo-links";
import { customerExportHref, customerListHref, panelCustomerId } from "@/app/admin/(app)/m/[merchant]/crm/_lib/customer-links";
import { CampaignSendChoice } from "@/app/admin/(app)/m/[merchant]/crm/_ui/CampaignSendChoice";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { crmTabs } from "@/lib/studio/crm-tabs";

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
  const counts = (over: Partial<Record<"queued" | "sent" | "delivered" | "read" | "failed", number>> = {}) => ({ queued: 0, sent: 0, delivered: 0, read: 0, failed: 0, ...over });

  it("never calls a promo with nothing sent Terkirim", () => {
    // The persona test: the old form's "Sekarang" without WhatsApp, 0 sent and 2 waiting.
    expect(campaignStatus({ status: "sent", counts: counts({ queued: 2 }) }, false)).toEqual({ label: WAITING_FOR_WHATSAPP, tone: "warn" });
    expect(campaignStatus({ status: "sent", counts: counts({ queued: 2 }) }, true).label).toBe("Menunggu dikirim");
    expect(campaignStatus({ status: "sending", counts: counts({ queued: 5 }) }, false).label).toBe(WAITING_FOR_WHATSAPP);
  });

  it("never calls a promo whose messages failed Terkirim (review of #559)", () => {
    expect(campaignStatus({ status: "sent", counts: counts({ failed: 5 }) }, true)).toEqual({ label: "Gagal terkirim", tone: "bad" });
    expect(campaignStatus({ status: "sending", counts: counts({ failed: 2 }) }, false)).toEqual({ label: "Gagal terkirim", tone: "bad" });
    expect(campaignStatus({ status: "sent", counts: counts({ sent: 3, failed: 2 }) }, true)).toEqual({ label: "Sebagian gagal", tone: "warn" });
    expect(campaignStatus({ status: "sent", counts: counts({ delivered: 1, read: 1, failed: 1 }) }, true).label).toBe("Sebagian gagal");
  });

  it("shows lost messages before waiting ones: some failed and the rest still queued is Sebagian gagal (review of #559)", () => {
    expect(campaignStatus({ status: "sent", counts: counts({ failed: 3, queued: 2 }) }, true)).toEqual({ label: "Sebagian gagal", tone: "warn" });
    expect(campaignStatus({ status: "sent", channel: "email", counts: counts({ failed: 1, queued: 4 }) }, false).label).toBe("Sebagian gagal");
  });

  it("lets Kirim lagi send an email promo while WhatsApp is off, and refuses it on its own channel (review of #559)", () => {
    expect(senderOffMessage("email", { whatsapp: "off", email: "live" })).toBeNull();
    expect(senderOffMessage("whatsapp", { whatsapp: "live", email: "off" })).toBeNull();
    expect(senderOffMessage("email", { whatsapp: "live", email: "off" })).toBe("Email belum tersambung. Hubungi tim Servana untuk menyambungkannya.");
    expect(senderOffMessage("whatsapp", { whatsapp: "off", email: "live" })).toBe("WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.");
  });

  it("opens the promo screen from Kirim lagi with the old group picked, and never sends by itself (#587 item 6)", () => {
    const button = read(`${CRM_UI}/_ui/SendAgain.tsx`);
    expect(button).toContain("promoAgainHref(");
    expect(button).not.toMatch(/sendPromoAgain|use client|onClick/);
    expect(read(`${CRM_UI}/promo-actions.ts`)).not.toContain("sendPromoAgain");
    expect(promoAgainHref("/admin/m/kedai/crm", "0f1e2d3c-aaaa-4bbb-8ccc-000000000001")).toBe("/admin/m/kedai/crm/messages/promo?lagi=0f1e2d3c-aaaa-4bbb-8ccc-000000000001");
    expect(promoAgainId({ lagi: "0f1e2d3c-aaaa-4bbb-8ccc-000000000001" })).toBe("0f1e2d3c-aaaa-4bbb-8ccc-000000000001");
    expect(promoAgainId({ lagi: "x' or 1=1" })).toBeNull();
    const page = read(`${CRM_UI}/messages/promo/page.tsx`);
    expect(page).toContain("loadPromoScreen(access, storeScope, new Date(), againId, promoAgainGiven(query))");
    const ui = read(`${CRM_UI}/_ui/QuickPromo.tsx`);
    // The source's own group, fixed; the send always carries the source (#593 review 5600304483).
    expect(ui).toContain("const group = again ? again.group :");
    expect(ui).toContain("sourceCampaignId: again?.campaignId ?? null");
    expect(ui).toContain("{screen.againRefusal}");
    const loader = read(`${CRM_UI}/_lib/promo.ts`);
    expect(loader).toContain("lookUpSendAgain(crm, merchantId, againId, now)");
    expect(loader).toContain("    againRefusal,");
    expect(loader).not.toMatch(/promoGroupForRules|g\.label === /);
    // The server reads the group from the source promo too, not from the form's chip.
    const action = read(`${CRM_UI}/promo-actions.ts`);
    expect(action).toContain("const rules = source ? source.rules : input.group.rules(now);");
  });

  it("names the channel each automatic message waits for, not always WhatsApp (review of #559)", () => {
    const ui = read(`${CRM_UI}/_ui/AutomationSwitches.tsx`);
    expect(ui).not.toContain("setelah WhatsApp tersambung");
    // Each switch waits for every channel it may send on (#540): "WhatsApp, lalu email" waits for neither alone.
    expect(ui).toContain("sendByChannels(s.sendBy).every((c) => offChannels.includes(c))");
    expect(read(`${CRM_UI}/messages/page.tsx`)).toContain("<AutomationSwitches slug={slug} switches={switches} canSend={canSend} offChannels={offChannels} emailPaused={emailPause !== null} />");
  });

  it("waits on the promo's own channel: an email promo never waits for WhatsApp (review of #559)", () => {
    expect(campaignStatus({ status: "sent", channel: "email", counts: counts({ queued: 3 }) }, false).label).toBe(WAITING_FOR_EMAIL);
    expect(campaignStatus({ status: "sent", channel: "email", counts: counts({ queued: 3 }) }, true).label).toBe("Menunggu dikirim");
    expect(read(`${CRM_UI}/page.tsx`)).toMatch(/senderModes\(\)\[lastPromo\.channel\]|modes\[c\.channel\]/);
    // The messages page asks promoSenderReady (#787 T1), which keeps an email promo off WhatsApp's state.
    expect(read(`${CRM_UI}/messages/page.tsx`)).toMatch(/promoSenderReady\(c, modes, numbers\.via\)/);
    expect(promoSenderReady({ channel: "email" }, { whatsapp: "live", email: "live" }, null)).toBe(true);
    expect(promoSenderReady({ channel: "email" }, { whatsapp: "live", email: "off" }, "shared")).toBe(false);
  });

  it("gates the old form's Sekarang and Jadwalkan on the chosen message's channel, and names it (review of #559)", () => {
    const render = (channel: string, off: string[]) =>
      renderToStaticMarkup(createElement(CampaignSendChoice, { templates: [{ id: "t1", name: "Promo", channel }], offChannels: off }));
    const radio = (html: string, value: string) => html.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`))![0];
    // WhatsApp not connected, email connected: an email promo can go out now or later.
    const email = render("email", ["whatsapp"]);
    expect(radio(email, "now")).not.toContain("disabled");
    expect(radio(email, "later")).not.toContain("disabled");
    expect(email).not.toContain("belum tersambung");
    const whatsapp = render("whatsapp", ["whatsapp"]);
    expect(radio(whatsapp, "now")).toContain("disabled");
    expect(radio(whatsapp, "later")).toContain("disabled");
    expect(whatsapp).toContain("WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya. Sementara itu promo bisa disimpan sebagai draf.");
    expect(render("email", ["email"])).toContain("Email belum tersambung. Hubungi tim Servana untuk menyambungkannya. Sementara itu promo bisa disimpan sebagai draf.");
    expect(read(`${CRM_UI}/messages/page.tsx`)).not.toContain('disabled={modes.whatsapp === "off"}');
  });

  it("leaves Ukur hasilnya and the return window off the old form (QA of #559)", () => {
    const page = read(`${CRM_UI}/messages/page.tsx`);
    expect(page).not.toContain('name="holdoutPercent"');
    expect(page).not.toContain('name="attributionDays"');
  });

  it("keeps Terkirim once a message went out, and the other statuses as they were", () => {
    // Some still queued: never a bare Terkirim, but how many of how many (ADR-071, guard 10).
    expect(campaignStatus({ status: "sent", counts: counts({ sent: 1, queued: 1 }) }, false).label).toBe("Terkirim 1 dari 2");
    expect(campaignStatus({ status: "sent", counts: counts({ sent: 2 }) }, true).label).toBe("Terkirim");
    // Everyone suppressed or held back: nothing waits, nothing to wait for.
    expect(campaignStatus({ status: "sent", counts: counts() }, false).label).toBe("Terkirim");
    expect(campaignStatus({ status: "cancelled", counts: counts({ delivered: 1 }) }, true).label).toBe("Dihentikan, sebagian terkirim");
    expect(campaignStatus({ status: "draft", counts: counts() }, false).label).toBe("Draf");
  });

  it("refuses the old form's Sekarang and Jadwalkan without a sender, before saving anything", () => {
    const actions = read(`${CRM_UI}/actions.ts`);
    const body = actions.slice(actions.indexOf("export async function saveCampaignAction"), actions.indexOf("export async function scheduleCampaignAction"));
    expect(body.indexOf('promoSenderOffText(template.channel)')).toBeGreaterThan(-1);
    expect(body.indexOf('promoSenderOffText(template.channel)')).toBeLessThan(body.indexOf("saveCampaign("));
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
    expect(read(`${CRM_UI}/customers/[customerId]/page.tsx`)).toContain("guestCanUse={(await numberView(getDb(), access.merchantId, new Date(), process.env)).via !== null}");
  });

  it("reads the points badge from the saved programme, and folds Hadiah lainnya", () => {
    const page = read(`${CRM_UI}/program/page.tsx`);
    // In the programme's unit since #405: "Stempel aktif" for a stamp card, "Poin aktif" otherwise.
    expect(page).toContain("saved ? (saved.isActive ? `${words.title} aktif` : `${words.title} berhenti`) : `${words.title} belum dimulai`");
    expect(page).not.toMatch(/program\.isActive \? ["`]/);
    expect(page).not.toMatch(/<details[^>]*open=\{othersInUse\}/);
  });

  it("names the first level Pelanggan for new merchants", () => {
    expect(DEFAULT_TIERS[0].name).toBe("Pelanggan");
  });

  it("says who a promo leaves out for no consent, and where to record it", () => {
    expect(promoConsentNote(0)).toBeNull();
    expect(promoConsentNote(5)).toBe("5 pelanggan belum setuju terima promo, jadi tidak dihitung. Catat persetujuannya di detail pelanggan, lewat tombol “Catat mau terima promo”.");
    // A campaign-only owner cannot record consent, so the note says who can (review of #559).
    expect(promoConsentNote(5, false)).toBe("5 pelanggan belum setuju terima promo, jadi tidak dihitung. Minta staf yang boleh mengubah data pelanggan mencatat persetujuannya.");
    // Email consent comes only from the guest's own confirmation (ADR-080): no Studio button to point at.
    for (const canRecord of [true, false]) {
      const note = promoConsentNote(5, canRecord, "email");
      expect(note).toBe(
        "5 pelanggan belum setuju terima promo lewat email, jadi tidak dihitung. Persetujuan ini hanya dari pelanggan sendiri: isi email di Poin saya, centang kotak promo, lalu buka tautan konfirmasinya.",
      );
      expect(note).not.toContain("Catat mau terima promo");
    }
  });
});

describe("focus, tabs and the customer beside the list (#544 point 11)", () => {
  const css = read("src/app/admin/studio.css");
  const token = (name: string) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))![1];
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  it("draws the focus ring in solid primary, at least 3:1 on the page and on a card", () => {
    const rule = css.slice(css.indexOf(".admin :focus-visible {"), css.indexOf("}", css.indexOf(".admin :focus-visible {")));
    expect(rule).toContain("outline: 3px solid var(--studio-primary);");
    expect(rule).not.toContain("color-mix");
    expect(contrast(token("studio-primary"), token("studio-bg"))).toBeGreaterThanOrEqual(3);
    expect(contrast(token("studio-primary"), token("studio-surface"))).toBeGreaterThanOrEqual(3);
  });

  it("gives a focused field a solid ring, not only a pale shadow", () => {
    expect(css).toContain("box-shadow: 0 0 0 2px var(--studio-primary);");
    expect(read(`${CRM_UI}/crm.css`)).toContain("box-shadow: 0 0 0 2px var(--crm-accent);");
  });

  it("has no second row of sub-tabs", () => {
    const tabs = read(`${CRM_UI}/_ui/CrmTabs.tsx`);
    expect(tabs).not.toContain("crm-subtabs");
    expect(tabs).not.toContain("sections.map");
  });

  it("still links every page under a tab from that tab's own page", () => {
    const BASE = "/admin/m/kedai/crm";
    const pageOf: Record<string, string> = {
      [`${BASE}/customers`]: `${CRM_UI}/customers/page.tsx`,
      [`${BASE}/program`]: `${CRM_UI}/program/page.tsx`,
      [`${BASE}/messages`]: `${CRM_UI}/messages/page.tsx`,
    };
    for (const tab of crmTabs(BASE).filter((t) => t.sections.length)) {
      const source = read(pageOf[tab.href]);
      for (const section of tab.sections.filter((s) => s.href !== tab.href)) {
        // Either the shared "Lihat juga" line or a link of the page's own.
        const linked = source.includes("<TabPages") || source.includes(`\${base}${section.href.slice(BASE.length)}\``);
        expect(linked, `${section.label} from ${tab.label}`).toBe(true);
      }
    }
  });

  it("opens a customer beside the list on a wide screen, keeping the list's query", () => {
    const id = "0f6c5e9e-0000-4000-8000-000000000001";
    expect(customerListHref("/c", { q: "rani", filter: "all", page: 2, panel: id })).toBe(`/c?q=rani&page=2&pelanggan=${id}`);
    expect(customerListHref("/c", { q: "rani", page: 2 })).toBe("/c?q=rani&page=2");
    expect(panelCustomerId(id)).toBe(id);
    expect(panelCustomerId("1; drop table")).toBeNull();
    expect(panelCustomerId(undefined)).toBeNull();
  });

  it("keeps the panel open across paging and filters, and focuses it only after a click (review of #559)", () => {
    const page = read(`${CRM_UI}/customers/page.tsx`);
    expect(page).toContain("page: p, panel: panel?.id");
    expect(page).toContain("filter: key, panel: panel?.id");
    const row = read(`${CRM_UI}/_ui/CustomerRowLink.tsx`);
    expect(row).toMatch(/if \(!focusPanelOnOpen\) return;/);
  });

  it("makes the customer row and the card links tap targets of 48 px (QA of #559)", () => {
    const css = read(`${CRM_UI}/crm.css`);
    const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`), css.indexOf("}", css.indexOf(`${selector} {`)));
    expect(rule(".crm-person")).toContain("min-height: 48px");
    expect(rule(".crm-tap")).toContain("min-height: 48px");
    expect(read(`${CRM_UI}/page.tsx`)).toMatch(/saran-tambahan`\} className="crm-tap"/);
  });

  it("downloads the owner's list with the full contact the list shows (#551, review of #559)", () => {
    expect(customerExportHref("/admin/m/kedai/crm/customers", { fullContact: true })).toBe("/admin/m/kedai/crm/reports/export?report=members&contact=full");
    expect(customerExportHref("/admin/m/kedai/crm/customers", {})).toBe("/admin/m/kedai/crm/reports/export?report=members");
  });

  it("reads the panel's customer with the list's branch scope and contact masking", () => {
    const page = read(`${CRM_UI}/customers/page.tsx`);
    expect(page).toContain("getCustomer(crm, access.merchantId, panelId, new Date(), storeScope, view)");
    expect(page).toContain("<CustomerRowLink");
    expect(page).toContain("Buka detail lengkap");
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
      const r = await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, name: `Tamu ${i}`, lines: [{ dish: "Kopi Susu" }], at: NOW }), NOW, { rewardOnSale: ALWAYS_ON_SALE });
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

  it("tells the save whether the birthday or the consent changed, so only those recount suggestions (review of #559)", async () => {
    expect(await updateProfile(crm, menu.merchantId, ids[0], { name: "Tamu Satu", birthDate: null })).toEqual({ birthDateChanged: false });
    expect(await updateProfile(crm, menu.merchantId, ids[0], { name: "Tamu Satu", birthDate: "1991-01-02" })).toEqual({ birthDateChanged: true });
    expect(await updateProfile(crm, menu.merchantId, ids[0], { name: "Tamu 1", birthDate: "1991-01-02" })).toEqual({ birthDateChanged: false });
    expect(await updateProfile(crm, menu.merchantId, ids[0], { name: "Tamu 1", birthDate: null })).toEqual({ birthDateChanged: true });
    // Consented in the test above: the same answer again records nothing.
    expect(await recordConsent(crm, menu.merchantId, ids[0], "whatsapp", true, "studio", null, NOW)).toBe(false);
    expect(await recordConsent(crm, menu.merchantId, ids[0], "whatsapp", false, "studio", null, NOW)).toBe(true);
    expect(await recordConsent(crm, menu.merchantId, ids[0], "whatsapp", true, "studio", null, NOW)).toBe(true);
    const actions = read(`${CRM_UI}/actions.ts`);
    expect(actions).toContain("if (saved.birthDateChanged) await refreshReadySuggestions(crm, merchantId);");
    expect(actions).toContain("if (changed) await refreshReadySuggestions(crm, merchantId);");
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
