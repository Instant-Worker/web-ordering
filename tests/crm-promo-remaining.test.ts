/**
 * The rest of #540 (#737, ADR-093) against PostgreSQL: "WhatsApp dan email" on the suggestion sheet and on
 * the campaign form (a group the owner made), each path sending one promo with one voucher and one
 * comparison group. Nothing is really sent: the dispatcher is never given a real sender.
 */
import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { recordConsent } from "@/server/crm/customers";
import { enqueueMessage, getCampaign, getTemplate, runDueCampaigns, saveCampaign, saveTemplate, type CampaignInput } from "@/server/crm/messaging";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { scheduleCampaign } from "@/server/crm/send-reach";
import { saveSegment } from "@/server/crm/segments";
import { ensureStyleTemplate, promoStyleKey } from "@/server/crm/styles";
import { SUGGESTION_PROMO_KIND, listSuggestions, refreshSuggestions, sendSuggestion, suggestionBothReach } from "@/server/crm/suggestions";
import { NO_AUDIENCE } from "@/lib/crm/promo-copy";
import { NONE_BEFORE_END_VOUCHER } from "@/lib/crm/promo-spread";
import { saveVoucherProgram } from "@/server/crm/vouchers";
import { waGuardConfig } from "@/server/crm/wa-guard";
import type { WhatsAppGuard } from "@/server/crm/wa-sender-state";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const DAY = 86_400_000;
const T0 = new Date("2026-03-02T04:00:00Z");
const at = (days: number) => new Date(T0.getTime() + days * DAY);
const NOW = at(40); // 11.00 in Jakarta, inside the promo hours

describe.skipIf(!testDatabaseUrl)("Kirim promo lewat WhatsApp dan email: saran harian dan form kampanye (#737, ADR-093)", () => {
  let db: Kysely<DB>;
  let c: CrmDb;
  let seq = 0;

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
  });
  afterAll(async () => db?.destroy());

  /** A loyal guest (three orders, days 0 to 2) with a number and an email; consent and confirmation as asked. */
  async function guest(menu: Menu, opts: { whatsapp?: boolean; email?: boolean; confirmed?: boolean } = {}) {
    const n = ++seq;
    let id = "";
    for (const d of [0, 1, 2]) {
      const r = await applyOrderSnapshot(
        c,
        orderSnapshot(menu, { phone: `0817${String(n).padStart(8, "0")}`, email: `saran${n}@contoh.test`, name: `Tamu ${n}`, lines: [{ dish: "Kopi Susu" }], at: at(d) }),
        at(d),
        { rewardOnSale: ALWAYS_ON_SALE },
      );
      id = r.customerId!;
    }
    if (opts.confirmed !== false) await c.updateTable("crm_identities").set({ verified_at: at(1) }).where("customer_id", "=", id).where("kind", "=", "email").execute();
    if (opts.email !== false) await recordConsent(c, menu.merchantId, id, "email", true, "email_confirm", null, at(1));
    if (opts.whatsapp !== false) await recordConsent(c, menu.merchantId, id, "whatsapp", true, "checkout", null, at(1));
    return id;
  }

  const rows = (campaignId: string, customerId: string) =>
    c.selectFrom("crm_messages").select(["channel", "status", "suppressed_reason", "voucher_id"]).where("campaign_id", "=", campaignId).where("customer_id", "=", customerId).orderBy("channel").execute();
  const byChannel = async (campaignId: string, customerId: string) => Object.fromEntries((await rows(campaignId, customerId)).map((r) => [r.channel, r]));

  describe("the suggestion sheet", () => {
    async function today(slug: string) {
      const menu = await seedMerchant(db, slug);
      const both = await guest(menu);
      const waOnly = await guest(menu, { email: false });
      const emailOnly = await guest(menu, { whatsapp: false });
      const neither = await guest(menu, { whatsapp: false, email: false });
      await refreshSuggestions(c, menu.merchantId, NOW);
      const suggestion = (await listSuggestions(c, menu.merchantId, NOW)).find((s) => SUGGESTION_PROMO_KIND[s.kind] === "lapsed")!;
      const key = promoStyleKey("lapsed", "santai");
      const texts = {
        whatsapp: await ensureStyleTemplate(c, menu.merchantId, key, "whatsapp"),
        email: await ensureStyleTemplate(c, menu.merchantId, key, "email"),
      };
      return { menu, suggestion, texts, ids: { both, waOnly, emailOnly, neither } };
    }

    it("counts people once with what each channel carries, and the WhatsApp count stays WhatsApp's", async () => {
      const { menu, suggestion } = await today("saran-dua-hitung");
      // Suggestions are prepared for WhatsApp: the guest with email alone is not in its count.
      expect(suggestion.audience).toBe(2);
      // "WhatsApp dan email": both, waOnly and emailOnly are people; neither is nobody.
      expect(await suggestionBothReach(c, menu.merchantId, suggestion, NOW)).toEqual({ audience: 3, whatsapp: 2, email: 2 });
    });

    it("sends one promo by both channels: each guest by the channel they agreed to, one voucher where both go", async () => {
      const { menu, suggestion, texts, ids } = await today("saran-dua-kirim");
      const input = { suggestionId: suggestion.id, creationKey: "saran-bersama01", templateId: texts.whatsapp.id, emailTemplateId: texts.email.id, name: "Ajak kembali pelanggan setia" };
      const [a, b] = await Promise.all([sendSuggestion(c, menu.merchantId, input, null, NOW), sendSuggestion(c, menu.merchantId, input, null, NOW)]);
      // Two taps are one promo.
      expect(a.campaignId).toBe(b.campaignId);
      const campaign = await c.selectFrom("crm_campaigns").select(["email_template_id", "holdout_seed"]).where("id", "=", a.campaignId).executeTakeFirstOrThrow();
      expect(campaign.email_template_id).toBe(texts.email.id);
      expect(campaign.holdout_seed).toBe(suggestion.holdoutSeed);

      await runDueCampaigns(c, new Date(NOW.getTime() + 60_000));
      const both = await byChannel(a.campaignId, ids.both);
      expect(both).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "queued" } });
      expect(both.whatsapp.voucher_id).not.toBeNull();
      expect(both.email.voucher_id).toBe(both.whatsapp.voucher_id);
      expect(await byChannel(a.campaignId, ids.waOnly)).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "suppressed", suppressed_reason: "no_consent" } });
      expect(await byChannel(a.campaignId, ids.emailOnly)).toMatchObject({ whatsapp: { status: "suppressed", suppressed_reason: "no_consent" }, email: { status: "queued" } });
      expect(await byChannel(a.campaignId, ids.neither)).toMatchObject({ whatsapp: { status: "suppressed" }, email: { status: "suppressed" } });
      expect((await getCampaign(c, menu.merchantId, a.campaignId))!.both).toBe(true);

      // A repeated tick queues nothing twice.
      const before = (await c.selectFrom("crm_messages").select("id").where("campaign_id", "=", a.campaignId).execute()).length;
      await c.updateTable("crm_campaigns").set({ status: "sending" }).where("id", "=", a.campaignId).execute();
      await runDueCampaigns(c, new Date(NOW.getTime() + 120_000));
      expect((await c.selectFrom("crm_messages").select("id").where("campaign_id", "=", a.campaignId).execute()).length).toBe(before);
    });

    it("keeps WhatsApp alone as it was: without an email text, one channel and one message per guest", async () => {
      const { menu, suggestion, texts, ids } = await today("saran-dua-satu");
      const made = await sendSuggestion(c, menu.merchantId, { suggestionId: suggestion.id, creationKey: "saran-satukanal1", templateId: texts.whatsapp.id, name: "Ajak kembali" }, null, NOW);
      await runDueCampaigns(c, new Date(NOW.getTime() + 60_000));
      expect((await getCampaign(c, menu.merchantId, made.campaignId))!.both).toBe(false);
      expect(await rows(made.campaignId, ids.both)).toHaveLength(1);
    });

    it("refuses a pair that is not one style on its two channels, and an email text of another merchant", async () => {
      const { menu, suggestion, texts } = await today("saran-dua-salah");
      const other = await seedMerchant(db, "saran-dua-tetangga");
      const theirs = await ensureStyleTemplate(c, other.merchantId, promoStyleKey("lapsed", "santai"), "email");
      const formal = await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("lapsed", "formal"), "email");
      const send = (emailTemplateId: string, key: string) =>
        sendSuggestion(c, menu.merchantId, { suggestionId: suggestion.id, creationKey: key, templateId: texts.whatsapp.id, emailTemplateId, name: "Ajak" }, null, NOW);
      await expect(send(theirs.id, "saran-tetangga01")).rejects.toThrow(/tidak ditemukan/);
      await expect(send(formal.id, "saran-gayabeda01")).rejects.toThrow(/teks email dari gaya yang sama/);
      // Nothing was made and the suggestion is still open.
      expect((await listSuggestions(c, menu.merchantId, NOW)).some((s) => s.id === suggestion.id)).toBe(true);
    });
  });

  describe("the campaign form (a group the owner made)", () => {
    async function setup(slug: string) {
      const menu = await seedMerchant(db, slug);
      const segmentId = await saveSegment(c, menu.merchantId, null, { name: "Semua tamu", description: null, rules: {}, oneOff: false }, NOW);
      const wa = await saveTemplate(c, menu.merchantId, null, { name: "Promo WA", channel: "whatsapp", purpose: "marketing", subject: null, body: "Halo {{nama}}, ada kabar dari {{cabang}}.", providerTemplateName: "promo_wa_v1" });
      const email = await saveTemplate(c, menu.merchantId, null, { name: "Promo email", channel: "email", purpose: "marketing", subject: "Kabar dari {{cabang}}", body: "Halo {{nama}}, ada kabar dari {{cabang}}." });
      const input = (over: Partial<CampaignInput> = {}): CampaignInput => ({
        name: "Promo gajian",
        segmentId,
        templateId: wa,
        emailTemplateId: email,
        voucherProgramId: null,
        holdoutPercent: 0,
        attributionDays: 7,
        ...over,
      });
      return { menu, segmentId, wa, email, input };
    }

    it("saves a draft with an email text and sends it as one promo to each guest by the channel they agreed to", async () => {
      const s = await setup("form-dua-kirim");
      const both = await guest(s.menu);
      const waOnly = await guest(s.menu, { email: false });
      const emailOnly = await guest(s.menu, { whatsapp: false });
      const id = await saveCampaign(c, s.menu.merchantId, null, s.input());
      expect((await getCampaign(c, s.menu.merchantId, id))!.both).toBe(true);
      await scheduleCampaign(c, s.menu.merchantId, id, NOW, NOW, null);
      await runDueCampaigns(c, new Date(NOW.getTime() + 60_000));
      expect(await byChannel(id, both)).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "queued" } });
      expect(await byChannel(id, waOnly)).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "suppressed", suppressed_reason: "no_consent" } });
      expect(await byChannel(id, emailOnly)).toMatchObject({ whatsapp: { status: "suppressed", suppressed_reason: "no_consent" }, email: { status: "queued" } });
      // Repeated ticks queue nothing twice.
      const n = (await rows(id, both)).length;
      await c.updateTable("crm_campaigns").set({ status: "sending" }).where("id", "=", id).execute();
      await runDueCampaigns(c, new Date(NOW.getTime() + 120_000));
      expect(await rows(id, both)).toHaveLength(n);
    });

    it("asks reachRefusal on both channels: a group only email reaches is sent, and a group nobody reaches is refused", async () => {
      const s = await setup("form-dua-jangkau");
      await guest(s.menu, { whatsapp: false });
      const both = await saveCampaign(c, s.menu.merchantId, null, s.input({ name: "Dua kanal" }));
      // WhatsApp alone would reach nobody here; with the email text it reaches the guest.
      await expect(scheduleCampaign(c, s.menu.merchantId, both, NOW, NOW, null)).resolves.toBeUndefined();
      const single = await saveCampaign(c, s.menu.merchantId, null, s.input({ name: "Satu kanal", emailTemplateId: null }));
      await expect(scheduleCampaign(c, s.menu.merchantId, single, NOW, NOW, null)).rejects.toThrow(NO_AUDIENCE);

      const empty = await setup("form-dua-kosong");
      await guest(empty.menu, { whatsapp: false, email: false });
      const none = await saveCampaign(c, empty.menu.merchantId, null, empty.input());
      await expect(scheduleCampaign(c, empty.menu.merchantId, none, NOW, NOW, null)).rejects.toThrow(NO_AUDIENCE);
    });

    it("counts one promo for the 7-day limit across channels, in both directions", async () => {
      const s = await setup("form-dua-batas");
      const earlierByEmail = await guest(s.menu);
      const fresh = await guest(s.menu);
      // An earlier promo by email alone caps this guest on WhatsApp too.
      const tpl = (await getTemplate(c, s.menu.merchantId, s.email))!;
      await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: s.menu.merchantId, customerId: earlierByEmail, template: tpl, dedupeKey: `dulu-${randomUUID()}`, now: at(38) }));
      await c.updateTable("crm_messages").set({ status: "sent", sent_at: at(38) }).where("customer_id", "=", earlierByEmail).where("status", "=", "queued").execute();

      const id = await saveCampaign(c, s.menu.merchantId, null, s.input());
      await scheduleCampaign(c, s.menu.merchantId, id, NOW, NOW, null);
      await runDueCampaigns(c, new Date(NOW.getTime() + 60_000));
      expect(await byChannel(id, earlierByEmail)).toMatchObject({ whatsapp: { status: "suppressed", suppressed_reason: "promo_cap" }, email: { status: "suppressed", suppressed_reason: "promo_cap" } });
      // The other guest got both: the first message of the send does not cap the second.
      expect(await byChannel(id, fresh)).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "queued" } });
    });

    it("refuses a both send now that no WhatsApp guest gets before the voucher ends, and lets email-only reach through (review on #768)", async () => {
      const s = await setup("form-dua-tak-sampai");
      const now = NOW;
      // Today's WhatsApp quota is spent: a one-day voucher ends before tomorrow's sending.
      const capped: WhatsAppGuard = { config: { ...waGuardConfig({}), dailyLimit: 1, warmup: [1] }, senderKey: "uji-dua-batas" };
      await c.insertInto("crm_whatsapp_senders").values({ sender_key: "uji-dua-batas", first_promo_on: now, promo_day: now, promo_count: 999, updated_at: now }).onConflict((oc) => oc.column("sender_key").doUpdateSet({ promo_count: 999, promo_day: now })).execute();
      const voucher = await saveVoucherProgram(c, s.menu.merchantId, null, {
        name: "Sehari", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 0, freeDishId: null, storeIds: null, channels: null,
        sharedCode: null, validDays: 1, startsAt: null, endsAt: null, usageLimit: null, perCustomerLimit: 1, pointsCost: null, minTierRank: 0, isActive: true,
      });
      await guest(s.menu); // reached by both channels
      const refused = await saveCampaign(c, s.menu.merchantId, null, s.input({ name: "Dua kanal penuh", voucherProgramId: voucher }));
      await expect(scheduleCampaign(c, s.menu.merchantId, refused, NOW, NOW, capped)).rejects.toThrow(NONE_BEFORE_END_VOUCHER);
      expect((await c.selectFrom("crm_campaigns").select("status").where("id", "=", refused).executeTakeFirstOrThrow()).status).toBe("draft");

      // Reverse cases: a schedule is not held to today's quota, and a guest only email reaches takes no WhatsApp slot.
      const later = await saveCampaign(c, s.menu.merchantId, null, s.input({ name: "Dua kanal nanti", voucherProgramId: voucher }));
      await expect(scheduleCampaign(c, s.menu.merchantId, later, new Date(NOW.getTime() + 2 * 3_600_000), NOW, capped)).resolves.toBeUndefined();
      const only = await setup("form-dua-hanya-email");
      await guest(only.menu, { whatsapp: false });
      const mail = await saveCampaign(c, only.menu.merchantId, null, only.input({ name: "Hanya email", voucherProgramId: await saveVoucherProgram(c, only.menu.merchantId, null, {
        name: "Sehari", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 0, freeDishId: null, storeIds: null, channels: null,
        sharedCode: null, validDays: 1, startsAt: null, endsAt: null, usageLimit: null, perCustomerLimit: 1, pointsCost: null, minTierRank: 0, isActive: true,
      }) }));
      await expect(scheduleCampaign(c, only.menu.merchantId, mail, NOW, NOW, capped)).resolves.toBeUndefined();
    });

    it("holds a guest back from both channels, once, when a comparison group is set", async () => {
      const s = await setup("form-dua-pembanding");
      const ids: string[] = [];
      for (let i = 0; i < 20; i++) ids.push(await guest(s.menu));
      const id = await saveCampaign(c, s.menu.merchantId, null, s.input({ holdoutPercent: 50 }));
      await scheduleCampaign(c, s.menu.merchantId, id, NOW, NOW, null);
      await runDueCampaigns(c, new Date(NOW.getTime() + 60_000));
      await c.updateTable("crm_campaigns").set({ status: "sending" }).where("id", "=", id).execute();
      await runDueCampaigns(c, new Date(NOW.getTime() + 120_000));
      const all = await c.selectFrom("crm_messages").select(["customer_id", "status"]).where("campaign_id", "=", id).execute();
      const held = all.filter((r) => r.status === "holdout");
      expect(held).toHaveLength(10);
      // One comparison group for both channels: a held-out guest has that one row and neither message.
      for (const h of held) expect(all.filter((r) => r.customer_id === h.customer_id)).toHaveLength(1);
      expect(ids.filter((g) => !held.some((h) => h.customer_id === g)).every((g) => all.filter((r) => r.customer_id === g).length === 2)).toBe(true);
    });

    it("refuses a pair that is not a WhatsApp text and an email text of this merchant, and an email text that is not a promo", async () => {
      const s = await setup("form-dua-pasangan");
      const other = await setup("form-dua-tetangga");
      const wa2 = await saveTemplate(c, s.menu.merchantId, null, { name: "WA lain", channel: "whatsapp", purpose: "marketing", subject: null, body: "Halo {{nama}}." });
      const info = await saveTemplate(c, s.menu.merchantId, null, { name: "Info email", channel: "email", purpose: "transactional", subject: "Info", body: "Halo {{nama}}." });
      await expect(saveCampaign(c, s.menu.merchantId, null, s.input({ emailTemplateId: wa2 }))).rejects.toThrow(/satu isi pesan WhatsApp dan satu isi pesan email/);
      await expect(saveCampaign(c, s.menu.merchantId, null, s.input({ templateId: s.email, emailTemplateId: s.email }))).rejects.toThrow(/satu isi pesan WhatsApp dan satu isi pesan email/);
      await expect(saveCampaign(c, s.menu.merchantId, null, s.input({ emailTemplateId: info }))).rejects.toThrow(/satu isi pesan WhatsApp dan satu isi pesan email/);
      await expect(saveCampaign(c, s.menu.merchantId, null, s.input({ emailTemplateId: other.email }))).rejects.toThrow(/tidak ditemukan/);
    });
  });
});
