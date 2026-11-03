/**
 * The channel column of Pesan otomatis (#540): each automatic message with the channel CRM recorded for it,
 * as an icon and a word, read-only. Real PostgreSQL for the list; the markup is rendered as the page does.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { recordConsent } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { addTestCustomer } from "@/server/crm/test-customers";
import { enqueueMessage, listAutomationMessages, saveAutomation } from "@/server/crm/messaging";
import { automationStyleKey, ensureStyleTemplate } from "@/server/crm/styles";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-10-28T03:00:00Z");
const DAY = 86_400_000;

describe.skipIf(!testDatabaseUrl)("Pesan otomatis: kolom kanal (#540)", () => {
  let db: Kysely<DB>;
  let c: CrmDb;
  let seq = 0;

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
  });
  afterAll(async () => db?.destroy());

  async function guest(menu: Menu) {
    const n = ++seq;
    const when = new Date(NOW.getTime() - 30 * DAY);
    const r = await applyOrderSnapshot(
      c,
      orderSnapshot(menu, { phone: `0817${String(n).padStart(8, "0")}`, email: `oto${n}@contoh.test`, name: `Tamu Oto ${n}`, lines: [{ dish: "Kopi Susu" }], at: when }),
      when,
      { rewardOnSale: ALWAYS_ON_SALE },
    );
    const id = r.customerId!;
    await c.updateTable("crm_identities").set({ verified_at: when }).where("customer_id", "=", id).execute();
    for (const channel of ["whatsapp", "email"] as const) await recordConsent(c, menu.merchantId, id, channel, true, "checkout", null, when);
    return id;
  }

  async function automationOn(menu: Menu) {
    const template = await ensureStyleTemplate(c, menu.merchantId, automationStyleKey("birthday", "santai"), "whatsapp");
    const email = await ensureStyleTemplate(c, menu.merchantId, automationStyleKey("birthday", "santai"), "email");
    const id = await saveAutomation(c, menu.merchantId, null, { name: "Ucapan ulang tahun", trigger: "birthday", days: 0, templateId: template.id, voucherProgramId: null, cooldownDays: 300, isActive: true, sendBy: "whatsapp_then_email" });
    return { id, whatsapp: template, email };
  }
  const queue = (menu: Menu, automationId: string, customerId: string, template: Awaited<ReturnType<typeof automationOn>>["whatsapp"], key: string, now: Date) =>
    inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId, template, dedupeKey: key, now, automationId, skipPromoCap: true }));

  it("lists the channel each message really went by, newest first, for this merchant's guests only", async () => {
    const menu = await seedMerchant(db, "kolom-kanal");
    const other = await seedMerchant(db, "kolom-kanal-lain");
    const a = await automationOn(menu);
    const b = await automationOn(other);
    const one = await guest(menu);
    const two = await guest(menu);
    const stranger = await guest(other);
    await queue(menu, a.id, one, a.whatsapp, "oto-1", new Date(NOW.getTime() - 2 * DAY));
    await queue(menu, a.id, two, a.email, "oto-2", new Date(NOW.getTime() - DAY));
    await queue(other, b.id, stranger, b.email, "oto-3", NOW);
    // The owner's own test customer is not a guest (ADR-079).
    const testId = await addTestCustomer(c, menu.merchantId, { name: "Uji", phone: "", email: "owner@contoh.test", whatsappConsent: false, emailConsent: true }, null, NOW);
    await queue(menu, a.id, testId, a.email, "oto-uji", NOW);

    const rows = await listAutomationMessages(c, menu.merchantId);
    expect(rows.map((r) => [r.customer, r.channel, r.status])).toEqual([
      [expect.stringContaining("Tamu Oto"), "email", "queued"],
      [expect.stringContaining("Tamu Oto"), "whatsapp", "queued"],
    ]);
    expect(rows.map((r) => r.automation)).toEqual(["Ucapan ulang tahun", "Ucapan ulang tahun"]);
  });

  it("shows the channel as an icon and a word in a Kanal column, with a name for screen readers", async () => {
    const menu = await seedMerchant(db, "kolom-kanal-tampil");
    const a = await automationOn(menu);
    const g = await guest(menu);
    await queue(menu, a.id, g, a.whatsapp, "tampil-1", NOW);
    await c.updateTable("crm_customers").set({ full_name: null }).where("id", "=", g).execute();
    const g2 = await guest(menu);
    await queue(menu, a.id, g2, a.email, "tampil-2", new Date(NOW.getTime() + 1000));
    const { AutomationMessages } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/AutomationMessages");
    const html = renderToStaticMarkup(createElement(AutomationMessages, { messages: await listAutomationMessages(c, menu.merchantId) }));
    expect(html).toContain('<th scope="col">Kanal</th>');
    expect(html).toContain("<caption");
    // Each cell: a decorative icon and the channel's word.
    const cells = [...html.matchAll(/<span class="crm-channel" data-channel="(\w+)">(.*?)<\/span>/g)];
    expect(cells.map((m) => m[1])).toEqual(["email", "whatsapp"]);
    expect(cells[0][2]).toMatch(/^<svg[^>]*aria-hidden="true"[^>]*>.*<\/svg>Email$/);
    expect(cells[1][2]).toMatch(/^<svg[^>]*aria-hidden="true"[^>]*>.*<\/svg>WhatsApp$/);
    // A guest with no name is not shown as a blank.
    expect(html).toContain("Tanpa nama");
    // Read-only: nothing to press.
    expect(html).not.toMatch(/<(button|select|input)/);
  });

  it("says so when no automatic message was sent", async () => {
    const { AutomationMessages } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/AutomationMessages");
    expect(renderToStaticMarkup(createElement(AutomationMessages, { messages: [] }))).toContain("Belum ada pesan otomatis yang dikirim.");
  });

  it("is on the page only for staff who manage every store, since it names customers", () => {
    const page = readFileSync("src/app/admin/(app)/m/[merchant]/crm/messages/page.tsx", "utf8");
    expect(page).toContain("storeScope ? [] : listAutomationMessages(crm, merchantId)");
    expect(page).toMatch(/\{!storeScope && \(\s*<>\s*<h3 className="crm-texts-own">Pesan terkirim terakhir<\/h3>\s*<AutomationMessages messages=\{autoMessages\} \/>/);
  });
});
