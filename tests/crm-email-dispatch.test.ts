import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import type { EmailSender } from "@/server/crm/contracts";
import { suppressAddress } from "@/server/crm/email-suppression";
import { dispatchDueMessages, enqueueMessage, getTemplate, saveTemplate } from "@/server/crm/messaging";
import { ResendEmailSender, resendConfig } from "@/server/crm/providers/resend-email";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { readUnsubscribeToken } from "@/server/crm/unsubscribe-token";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { saveVoucherProgram } from "@/server/crm/vouchers";
import type { EmailBrand } from "@/lib/crm/email-html";
import { emailOrderUrl, loadEmailSender } from "@/server/crm-bridge";
import { ensureStyleTemplate, findStyle, promoStyleKey } from "@/server/crm/styles";

vi.mock("server-only", () => ({}));

/*
 * Sending CRM email (#535) against PostgreSQL: consent and suppression are checked again just before
 * a message leaves, and every email carries the footer, a promo also the one-click headers.
 */

const env = { CRM_UNSUBSCRIBE_SECRET: "d".repeat(40), SITE_URL: "https://servana.example.id" };
const T0 = new Date("2026-10-20T03:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

/** Records what it was asked to send. */
class Capture implements MessageSender {
  readonly channels = ["email", "whatsapp"] as const;
  readonly sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: `cap-${this.sent.length}` };
  }
}

describe.skipIf(!testDatabaseUrl)("CRM email sending against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let promoTemplate: string;
  let accountTemplate: string;
  let waPromoTemplate: string;
  let seq = 0;
  const lookup = (): ((merchantId: string) => Promise<EmailSender>) => async () => ({
    names: { fallback: "Nostro Cafe", byStore: {} },
    stores: {
      [menu.storeIds[0]]: { address: "Jl. Tebet Raya 1", phone: "021-111" },
      [menu.storeIds[1]]: { address: "Jl. Melawai 2", phone: "021-222" },
    },
    firstStoreId: menu.storeIds[0],
  });

  const customer = async (consent = true) => {
    const email = `tamu${++seq}@contoh.test`;
    const customerId = (await identifyCustomer(crm, menu.merchantId, { email }, T0))!.customerId;
    // Confirmed, as through Poin saya: an email promo goes only to a confirmed address (ADR-082).
    await db.updateTable("crm_identities").set({ verified_at: T0 }).where("customer_id", "=", customerId).where("kind", "=", "email").execute();
    if (consent) await recordConsent(crm, menu.merchantId, customerId, "email", true, "checkout", null, T0);
    return { customerId, email };
  };
  const queue = (customerId: string, to: string, purpose: "marketing" | "transactional", templateId = purpose === "marketing" ? promoTemplate : accountTemplate, channel = "email") =>
    db
      .insertInto("crm_messages")
      .values({ merchant_id: menu.merchantId, customer_id: customerId, template_id: templateId, channel, purpose, dedupe_key: randomUUID(), to_address: to, body: "Halo Rani", variables: JSON.stringify({ nama: "Rani\r\nBcc: x@evil.id" }), send_after: T0 })
      .returning("id")
      .executeTakeFirstOrThrow();
  const row = (id: string) => db.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("id", "=", id).executeTakeFirstOrThrow();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
    const save = (name: string, channel: "email" | "whatsapp", purpose: "marketing" | "transactional") =>
      saveTemplate(crm, menu.merchantId, null, { name, channel, purpose, subject: channel === "email" ? "Kabar Nostro untuk {{nama}}" : null, body: "Halo {{nama}}", providerTemplateName: channel === "whatsapp" ? "promo_v1" : null });
    promoTemplate = await save("Promo email", "email", "marketing");
    accountTemplate = await save("Poin email", "email", "transactional");
    waPromoTemplate = await save("Promo WA", "whatsapp", "marketing");
    await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).where("merchant_id", "=", menu.merchantId).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("sends a promo with the one-click headers and a footer from the store the customer last ordered at", async () => {
    const { customerId, email } = await customer();
    await applyOrderSnapshot(crm, orderSnapshot(menu, { email, lines: [{ dish: "Kopi Susu" }], storeIndex: 1, at: T0 }), T0, { rewardOnSale: ALWAYS_ON_SALE });
    const promo = await queue(customerId, email, "marketing");
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, at(1), 100, { sender: lookup(), env });
    const sent = sender.sent.find((m) => m.id === promo.id)!;
    expect(sent.purpose).toBe("marketing");
    // {{nama}} in the subject is filled from the message's variables, on one line (QA #546 S3-2).
    expect(sent.subject).toBe("Kabar Nostro untuk Rani Bcc: x@evil.id");
    expect(sent.email?.fromName).toBe("Nostro Cafe");
    const oneClick = /^<https:\/\/servana\.example\.id\/api\/crm\/email\/unsubscribe\/(v1\.[^>]+)>$/.exec(sent.email!.headers["List-Unsubscribe"]);
    expect(oneClick).not.toBeNull();
    expect(readUnsubscribeToken(oneClick![1], env)).toEqual({ merchantId: menu.merchantId, customerId, channel: "email" });
    expect(sent.email!.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(sent.body).toContain("Halo Rani\n\n-- \nNostro Cafe\nJl. Melawai 2\n021-222\n");
    expect(sent.body).toContain(`Berhenti terima email promo: https://servana.example.id/admin/email/berhenti/${oneClick![1]}`);
    expect((await row(promo.id)).status).toBe("sent");
  });

  it("uses the oldest active store for a customer who never ordered, and gives an account email no unsubscribe", async () => {
    const { customerId, email } = await customer();
    const account = await queue(customerId, email, "transactional");
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, at(2), 100, { sender: lookup(), env });
    const sent = sender.sent.find((m) => m.id === account.id)!;
    expect(sent.email?.headers).toEqual({});
    expect(sent.body).toBe("Halo Rani\n\n-- \nNostro Cafe\nJl. Tebet Raya 1\n021-111\nEmail ini dikirim karena kamu pelanggan Nostro Cafe.");
  });

  it("does not send a promo whose consent was withdrawn after it was queued, by email or WhatsApp", async () => {
    const { customerId, email } = await customer();
    const promo = await queue(customerId, email, "marketing");
    await recordConsent(crm, menu.merchantId, customerId, "whatsapp", true, "checkout", null, T0);
    const wa = await queue(customerId, "+6281300000001", "marketing", waPromoTemplate, "whatsapp");
    await recordConsent(crm, menu.merchantId, customerId, "email", false, "unsubscribe", null, at(1));
    await recordConsent(crm, menu.merchantId, customerId, "whatsapp", false, "studio", null, at(1));
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, at(3), 100, { sender: lookup(), env });
    expect(sender.sent.map((m) => m.id)).not.toContain(promo.id);
    expect(sender.sent.map((m) => m.id)).not.toContain(wa.id);
    expect(await row(promo.id)).toEqual({ status: "suppressed", suppressed_reason: "no_consent" });
    expect(await row(wa.id)).toEqual({ status: "suppressed", suppressed_reason: "no_consent" });
  });

  it("sends nothing to a hard-bounced address, and only account email to one that complained", async () => {
    const bounced = await customer();
    const complained = await customer();
    await suppressAddress(crm, menu.merchantId, bounced.email.toUpperCase(), "hard_bounce", null, at(1));
    await suppressAddress(crm, menu.merchantId, complained.email, "complaint", null, at(1));
    const ids = {
      bouncedPromo: (await queue(bounced.customerId, bounced.email, "marketing")).id,
      bouncedAccount: (await queue(bounced.customerId, bounced.email, "transactional")).id,
      complainedPromo: (await queue(complained.customerId, complained.email, "marketing")).id,
      complainedAccount: (await queue(complained.customerId, complained.email, "transactional")).id,
    };
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, at(4), 100, { sender: lookup(), env });
    expect(await row(ids.bouncedPromo)).toEqual({ status: "suppressed", suppressed_reason: "email_bounced" });
    expect(await row(ids.bouncedAccount)).toEqual({ status: "suppressed", suppressed_reason: "email_bounced" });
    expect(await row(ids.complainedPromo)).toEqual({ status: "suppressed", suppressed_reason: "email_complained" });
    expect((await row(ids.complainedAccount)).status).toBe("sent");
    // Another merchant's suppression does not reach this one.
    const other = await seedMerchant(db, "kopi-lain");
    await suppressAddress(crm, other.merchantId, "bersih@contoh.test", "hard_bounce", null, at(1));
    const clean = (await identifyCustomer(crm, menu.merchantId, { email: "bersih@contoh.test" }, T0))!.customerId;
    const account = await queue(clean, "bersih@contoh.test", "transactional");
    await dispatchDueMessages(crm, sender, at(5), 100, { sender: lookup(), env });
    expect((await row(account.id)).status).toBe("sent");
  });

  it("keeps a promo queued with the live sender until the unsubscribe secret is set, while account email goes", async () => {
    const { customerId, email } = await customer();
    const promo = await queue(customerId, email, "marketing");
    const account = await queue(customerId, email, "transactional");
    const bodies: string[] = [];
    const resend = new ResendEmailSender(resendConfig({ RESEND_API_KEY: "re_test_key_not_real", CRM_EMAIL_FROM: "Servana <halo@mail.servana.id>" })!, async (request) => {
      bodies.push(request.body ?? "");
      return { status: 200, body: JSON.stringify({ id: `em_${bodies.length}` }) };
    });
    const live: MessageSender = { channels: ["email"], send: (m) => resend.send(m) };
    const result = await dispatchDueMessages(crm, live, at(6), 100, { sender: lookup(), env: { SITE_URL: env.SITE_URL } });
    expect(result.waiting).toBeGreaterThanOrEqual(1);
    expect((await row(promo.id)).status).toBe("queued");
    expect((await row(account.id)).status).toBe("sent");
    expect(bodies.some((b) => b.includes("List-Unsubscribe"))).toBe(false);
  });

  it("suppresses at queueing an email to an address that bounced", async () => {
    const { customerId, email } = await customer();
    await suppressAddress(crm, menu.merchantId, email, "hard_bounce", null, at(1));
    const template = (await getTemplate(crm, menu.merchantId, promoTemplate))!;
    const outcome = await inTransaction(crm, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId, template, dedupeKey: `bounce:${customerId}`, now: at(7), skipPromoCap: true }));
    expect(outcome).toBe("suppressed");
    const message = await db.selectFrom("crm_messages").select("suppressed_reason").where("dedupe_key", "=", `bounce:${customerId}`).executeTakeFirstOrThrow();
    expect(message.suppressed_reason).toBe("email_bounced");
  });

  it("greets a customer with no name, or a name of spaces, as Kak once (#692)", async () => {
    const id = await saveTemplate(crm, menu.merchantId, null, { name: "Salam", channel: "email", purpose: "marketing", subject: "Halo Kak {{nama}}", body: "Halo Kak {{nama}}, ada kabar.", providerTemplateName: null });
    const template = (await getTemplate(crm, menu.merchantId, id))!;
    for (const fullName of [null, "   ", "Kak"]) {
      const { customerId } = await customer();
      await db.updateTable("crm_customers").set({ full_name: fullName }).where("id", "=", customerId).execute();
      const key = `kak:${customerId}`;
      expect(await inTransaction(crm, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId, template, dedupeKey: key, now: at(12), skipPromoCap: true }))).toBe("queued");
      const queued = await db.selectFrom("crm_messages").select(["body", "subject"]).where("dedupe_key", "=", key).executeTakeFirstOrThrow();
      expect(queued, String(fullName)).toEqual({ body: "Halo Kak, ada kabar.", subject: "Halo Kak" });
    }
    const { customerId } = await customer();
    await db.updateTable("crm_customers").set({ full_name: "Rani Putri" }).where("id", "=", customerId).execute();
    await inTransaction(crm, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId, template, dedupeKey: `kak:${customerId}`, now: at(12), skipPromoCap: true }));
    expect((await db.selectFrom("crm_messages").select("body").where("dedupe_key", "=", `kak:${customerId}`).executeTakeFirstOrThrow()).body).toBe("Halo Kak Rani, ada kabar.");
  });

  describe("the branded HTML email (#539 PR 2)", () => {
    const brand: EmailBrand = {
      name: "Nostro Cafe",
      logoUrl: null,
      primary: "#b44e2b",
      primaryText: "#9a3f20",
      instagram: "nostrocafe",
      tiktok: null,
      whatsapp: null,
      websiteUrl: null,
      mapsUrl: null,
    };
    const branded = (): ((merchantId: string) => Promise<EmailSender>) => async (merchantId) => ({
      ...(await lookup()(merchantId)),
      brand,
      orderUrl: "https://pesan.servana.example.id/order/nostro",
    });
    const rewardTemplate = async (subject: string) => {
      const id = await saveTemplate(crm, menu.merchantId, null, { name: `Kabar ${randomUUID().slice(0, 6)}`, channel: "email", purpose: "marketing", subject, body: "Halo {{nama}}, {{hadiah}}.", providerTemplateName: null });
      await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).where("id", "=", id).execute();
      return (await getTemplate(crm, menu.merchantId, id))!;
    };
    const program = () =>
      saveVoucherProgram(crm, menu.merchantId, null, {
        name: "Balik",
        discountType: "amount",
        value: 10_000,
        maxDiscount: null,
        minSpend: 50_000,
        freeDishId: null,
        storeIds: null,
        channels: null,
        sharedCode: null,
        validDays: 14,
        startsAt: null,
        endsAt: null,
        usageLimit: null,
        perCustomerLimit: 1,
        pointsCost: null,
        minTierRank: 0,
        isActive: true,
      });

    it("sends the subject the message was queued with, not one edited after", async () => {
      const { customerId } = await customer();
      const template = await rewardTemplate("Kabar untuk {{nama}}");
      await inTransaction(crm, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId, template, dedupeKey: `subject:${customerId}`, now: at(8), skipPromoCap: true }));
      const queued = await db.selectFrom("crm_messages").select(["id", "subject"]).where("dedupe_key", "=", `subject:${customerId}`).executeTakeFirstOrThrow();
      expect(queued.subject).toBe("Kabar untuk Kak");
      await db.updateTable("crm_message_templates").set({ subject: "Subjek baru {{nama}}", body_edited_at: at(9) }).where("id", "=", template.id).execute();
      const sender = new Capture();
      await dispatchDueMessages(crm, sender, at(10), 100, { sender: branded(), env });
      expect(sender.sent.find((m) => m.id === queued.id)?.subject).toBe("Kabar untuk Kak");
    });

    it("puts the voucher on a code card, a Pesan sekarang button and the same unsubscribe page as the text", async () => {
      const { customerId } = await customer();
      const template = await rewardTemplate("Kabar untuk {{nama}}");
      const programId = await program();
      await inTransaction(crm, (trx) =>
        enqueueMessage(trx, { merchantId: menu.merchantId, customerId, template, dedupeKey: `card:${customerId}`, now: at(11), skipPromoCap: true, voucherProgramId: programId }),
      );
      const queued = await db.selectFrom("crm_messages").select(["id", "reward"]).where("dedupe_key", "=", `card:${customerId}`).executeTakeFirstOrThrow();
      const reward = queued.reward as { sentence: string; code: string; summary: string };
      expect(reward.code).toMatch(/^[A-Z0-9-]{4,}$/);
      expect(reward.sentence).toBe(`Gunakan kode ${reward.code} untuk potongan Rp10.000 (min. belanja Rp50.000), berlaku sampai ${reward.summary.split("sampai ")[1]}`);
      expect(reward.summary).toMatch(/^Potongan Rp10\.000 · min\. belanja Rp50\.000 · sampai \d+ \S+ 2026$/);
      const sender = new Capture();
      await dispatchDueMessages(crm, sender, at(12), 100, { sender: branded(), env });
      const sent = sender.sent.find((m) => m.id === queued.id)!;
      const html = sent.email!.html!;
      // The text part keeps the sentence; the HTML shows it as the card instead.
      expect(sent.body).toContain(reward.sentence);
      expect(html).toContain(`>${reward.code}</div>`);
      expect(html).not.toContain(reward.sentence);
      expect(html).toContain('href="https://pesan.servana.example.id/order/nostro"');
      expect(html).toContain("Pesan sekarang");
      const page = /Berhenti terima email promo: (\S+)/.exec(sent.body)![1];
      expect(html).toContain(`href="${page}"`);
      expect(html).toContain("<title>Kabar untuk Kak</title>");
    });

    it("gives an account email the HTML too, with no unsubscribe link and no order button", async () => {
      const { customerId, email } = await customer();
      const account = await queue(customerId, email, "transactional");
      const sender = new Capture();
      await dispatchDueMessages(crm, sender, at(13), 100, { sender: branded(), env });
      const html = sender.sent.find((m) => m.id === account.id)!.email!.html!;
      expect(html).toContain("Email ini dikirim karena kamu pelanggan Nostro Cafe.");
      expect(html).not.toContain("/admin/email/berhenti/");
      expect(html).not.toContain("Pesan sekarang");
    });

    it("escapes what the customer's own data brings into the HTML", async () => {
      const { customerId, email } = await customer();
      const id = (
        await db
          .insertInto("crm_messages")
          .values({ merchant_id: menu.merchantId, customer_id: customerId, template_id: accountTemplate, channel: "email", purpose: "transactional", dedupe_key: randomUUID(), to_address: email, body: "Halo <script>alert(1)</script>", subject: "Hai <b>", send_after: T0 })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      const sender = new Capture();
      await dispatchDueMessages(crm, sender, at(14), 100, { sender: branded(), env });
      const sent = sender.sent.find((m) => m.id === id)!;
      expect(sent.subject).toBe("Hai <b>");
      expect(sent.email!.html).not.toContain("<script>");
      expect(sent.email!.html).toContain("&lt;script&gt;");
    });

    it("sends the style's default instead of an empty text when a promo without a voucher drops every word (Hermes on #594)", async () => {
      const { customerId } = await customer();
      const key = promoStyleKey("lapsed", "santai");
      const row = await ensureStyleTemplate(crm, menu.merchantId, key, "email");
      // Saved before the editor refused it: only voucher variables.
      await db.updateTable("crm_message_templates").set({ body: "{{kode_voucher}}\n{{berlaku_sampai}}", body_edited_at: T0, approval_status: "approved" }).where("id", "=", row.id).execute();
      const template = (await getTemplate(crm, menu.merchantId, row.id))!;
      expect(template.body).toBe("{{kode_voucher}}\n{{berlaku_sampai}}");
      await inTransaction(crm, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId, template, dedupeKey: `empty:${customerId}`, now: at(15), skipPromoCap: true }));
      const queued = await db.selectFrom("crm_messages").select(["status", "body"]).where("dedupe_key", "=", `empty:${customerId}`).executeTakeFirstOrThrow();
      expect(queued.status).toBe("queued");
      expect(queued.body).toContain("Kunjungi kami kapan saja");
      expect(queued.body).not.toContain("{{");
      expect(findStyle(key)!.body).toContain("{{hadiah}}");
    });

    it("sends a text the owner wrote without letters as written, and the default only for one that renders empty (Hermes on #600)", async () => {
      const key = "auto.first_order.santai";
      const row = await ensureStyleTemplate(crm, menu.merchantId, key, "email");
      const rows: { case: string; body: string; sent: (body: string) => boolean }[] = [
        { case: "emoji only, no voucher variable", body: "🎉🎉🎉", sent: (b) => b.startsWith("🎉🎉🎉") },
        { case: "a variable with no value", body: "{{poin_hangus}}", sent: (b) => b !== "" && !b.includes("{{") && b !== "{{poin_hangus}}" },
      ];
      for (const [i, r] of rows.entries()) {
        const { customerId } = await customer();
        await db.updateTable("crm_message_templates").set({ body: r.body, body_edited_at: T0, approval_status: "approved" }).where("id", "=", row.id).execute();
        const template = (await getTemplate(crm, menu.merchantId, row.id))!;
        await inTransaction(crm, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId, template, dedupeKey: `emoji:${i}:${customerId}`, now: at(16), skipPromoCap: true }));
        const queued = await db.selectFrom("crm_messages").select("body").where("dedupe_key", "=", `emoji:${i}:${customerId}`).executeTakeFirstOrThrow();
        expect(r.sent(queued.body ?? ""), `${r.case}: ${queued.body}`).toBe(true);
      }
    });

    it("reads the main brand and the https ordering page from the merchant", async () => {
      await db.insertInto("merchant_brand").values({ merchant_id: menu.merchantId, brand_name: "Nostro Coffee" }).onConflict((oc) => oc.column("merchant_id").doUpdateSet({ brand_name: "Nostro Coffee" })).execute();
      const info = await loadEmailSender(db, menu.merchantId, { ORDER_BASE_URL: "https://pesan.servana.example.id/" });
      expect(info.brand?.name).toBe("Nostro Coffee");
      expect(info.brand?.primary).toMatch(/^#[0-9a-f]{6}$/i);
      expect(info.orderUrl).toBe("https://pesan.servana.example.id/order/nostro");
      expect((await loadEmailSender(db, menu.merchantId, { ORDER_BASE_URL: "http://localhost:3000" })).orderUrl).toBeNull();
    });
  });
});

describe("the ordering page an email links to, as the QR codes build it", () => {
  it("is the merchant's slug on an https ORDER_BASE_URL, and nothing otherwise", () => {
    // A path in the base is kept, as the QR codes keep it (Hermes nit on #594).
    expect(emailOrderUrl("nostro", { ORDER_BASE_URL: "https://pesan.example.id/x/" })).toBe("https://pesan.example.id/x/order/nostro");
    expect(emailOrderUrl("nostro", { ORDER_BASE_URL: "https://pesan.example.id" })).toBe("https://pesan.example.id/order/nostro");
    expect(emailOrderUrl("nostro", { ORDER_BASE_URL: "http://pesan.example.id" })).toBeNull();
    expect(emailOrderUrl("nostro", { ORDER_BASE_URL: "bukan url" })).toBeNull();
    expect(emailOrderUrl("nostro", {})).toBeNull();
    expect(emailOrderUrl(null, { ORDER_BASE_URL: "https://pesan.example.id" })).toBeNull();
  });
});
