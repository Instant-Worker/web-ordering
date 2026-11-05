/**
 * Kirim promo "WhatsApp dan email" in one send (#540, ADR-088) against PostgreSQL: who each channel
 * reaches, one promo for the 7-day cap across channels, one voucher shown on both, an honest result per
 * channel, the comparison group once per guest, and idempotent sending. Nothing is really sent: the
 * sender is a recorder.
 */
import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { recordConsent } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { addTestCustomer } from "@/server/crm/test-customers";
import { suppressAddress } from "@/server/crm/email-suppression";
import {
  cancelCampaign,
  campaignReport,
  dispatchDueMessages,
  enqueueMessage,
  getCampaign,
  runDueCampaigns,
  voidUnusedVouchers,
  type Template,
} from "@/server/crm/messaging";
import { promoAudience } from "@/server/crm/audience";
import { createQuickPromo, oneOffVoucherProgram, promoChannelOff, promoSendState, type QuickPromoInput } from "@/server/crm/quick-promo";
import { lookUpSendAgain } from "@/server/crm/send-again-source";
import { ensureStyleTemplate, promoStyleKey } from "@/server/crm/styles";
import { parseQuickPromoForm } from "@/server/crm/promo-form";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { bothResultLine, campaignStatus, promoChannelName } from "@/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status";
import { promoAudienceNote, promoBothNote } from "@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block";
import { refusedLine } from "@/app/admin/(app)/m/[merchant]/crm/_ui/format";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-10-28T03:00:00Z"); // 10.00 in Jakarta, inside the promo hours
const DAY = 86_400_000;
const later = (ms: number) => new Date(NOW.getTime() + ms);
const env = { CRM_UNSUBSCRIBE_SECRET: "e".repeat(40), SITE_URL: "https://servana.example.id" };

/** Records what it was asked to send instead of sending it. */
class Capture implements MessageSender {
  readonly channels = ["email", "whatsapp"] as const;
  readonly sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: `cap-${message.id}` };
  }
}

describe.skipIf(!testDatabaseUrl)("Kirim promo lewat WhatsApp dan email (#540, ADR-088)", () => {
  let db: Kysely<DB>;
  let c: CrmDb;
  let seq = 0;

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
  });
  afterAll(async () => db?.destroy());

  /** A guest with a number and an email; consent and confirmation as asked (both given and confirmed by default). */
  async function guest(menu: Menu, opts: { whatsapp?: boolean; email?: boolean; confirmed?: boolean } = {}) {
    const n = ++seq;
    const email = `dua${n}@contoh.test`;
    const when = new Date(NOW.getTime() - 30 * DAY);
    const r = await applyOrderSnapshot(
      c,
      orderSnapshot(menu, { phone: `0816${String(n).padStart(8, "0")}`, email, name: `Tamu ${n}`, lines: [{ dish: "Kopi Susu" }], at: when }),
      when,
      { rewardOnSale: ALWAYS_ON_SALE },
    );
    const id = r.customerId!;
    if (opts.confirmed !== false) await c.updateTable("crm_identities").set({ verified_at: new Date(NOW.getTime() - 20 * DAY) }).where("customer_id", "=", id).where("kind", "=", "email").execute();
    if (opts.email !== false) await recordConsent(c, menu.merchantId, id, "email", true, opts.confirmed === false ? "studio" : "email_confirm", null, new Date(NOW.getTime() - 20 * DAY));
    if (opts.whatsapp !== false) await recordConsent(c, menu.merchantId, id, "whatsapp", true, "checkout", null, new Date(NOW.getTime() - 20 * DAY));
    return { id, email };
  }

  const pair = async (menu: Menu) => ({
    whatsapp: await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("everyone", "santai"), "whatsapp"),
    email: await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("everyone", "santai"), "email"),
  });
  const known = { segment: { tierIds: new Set<string>(), dishIds: new Set<string>(), storeIds: new Set<string>() }, dishIds: new Set<string>() };
  const quick = (t: Record<"whatsapp" | "email", Template>, over: Partial<QuickPromoInput> = {}): QuickPromoInput => ({
    creationKey: `kunci-${randomUUID()}`,
    name: "Semua",
    rules: {},
    templateId: t.whatsapp.id,
    emailTemplateId: t.email.id,
    reward: { kind: "none" },
    rewardValidDays: 7,
    holdoutPercent: 0,
    attributionDays: 14,
    sendAt: null,
    ...over,
  });
  const rowsOf = (campaignId: string, customerId: string) =>
    c.selectFrom("crm_messages").select(["id", "channel", "status", "suppressed_reason", "voucher_id", "body", "reward", "subject", "to_address"]).where("campaign_id", "=", campaignId).where("customer_id", "=", customerId).orderBy("channel").execute();
  const byChannel = async (campaignId: string, customerId: string) => Object.fromEntries((await rowsOf(campaignId, customerId)).map((r) => [r.channel, r]));
  /** A promo on `template` that reached `customerId` at `at`, as an earlier send would leave it. */
  async function earlierPromo(menu: Menu, template: Template, customerId: string, at: Date) {
    await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId, template, dedupeKey: `dulu-${randomUUID()}`, now: at }));
    await c.updateTable("crm_messages").set({ status: "sent", sent_at: at }).where("customer_id", "=", customerId).where("status", "=", "queued").execute();
  }

  describe("who each channel reaches", () => {
    it("a guest with no consent for one channel gets the other only; with neither is skipped, each with its reason", async () => {
      const menu = await seedMerchant(db, "dua-siapa");
      const t = await pair(menu);
      const both = await guest(menu);
      const waOnly = await guest(menu, { email: false });
      const emailOnly = await guest(menu, { whatsapp: false });
      const neither = await guest(menu, { whatsapp: false, email: false });
      const unconfirmed = await guest(menu, { confirmed: false });
      const bounced = await guest(menu);
      await suppressAddress(c, menu.merchantId, bounced.email, "hard_bounce", null, NOW);

      // The screen counts people once and says what each channel carries.
      const counted = await promoAudience(c, menu.merchantId, {}, NOW, { purpose: "marketing", channel: "both", capDays: 7, holdoutPercent: 0, seed: "s" });
      // both, waOnly, emailOnly, unconfirmed (WhatsApp only: its email is not confirmed), bounced (WhatsApp only)
      expect(counted).toEqual({ audience: 5, heldOut: 0, tests: 0, byChannel: { whatsapp: 4, email: 2 } });
      expect(promoBothNote(counted.byChannel!)).toBe("Lewat WhatsApp 4 orang, lewat email 2 orang. Yang setuju kedua kanal dapat dua pesan dengan kode voucher yang sama.");

      const made = await createQuickPromo(c, menu.merchantId, quick(t), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      expect(await byChannel(made.campaignId, both.id)).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "queued", to_address: both.email } });
      expect(await byChannel(made.campaignId, waOnly.id)).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "suppressed", suppressed_reason: "no_consent" } });
      expect(await byChannel(made.campaignId, emailOnly.id)).toMatchObject({ whatsapp: { status: "suppressed", suppressed_reason: "no_consent" }, email: { status: "queued" } });
      expect(await byChannel(made.campaignId, neither.id)).toMatchObject({ whatsapp: { status: "suppressed", suppressed_reason: "no_consent" }, email: { status: "suppressed", suppressed_reason: "no_consent" } });
      expect(await byChannel(made.campaignId, unconfirmed.id)).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "suppressed", suppressed_reason: "email_unconfirmed" } });
      expect(await byChannel(made.campaignId, bounced.id)).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "suppressed", suppressed_reason: "email_bounced" } });

      // The toast counts people, not their two messages.
      expect((await promoSendState(c, menu.merchantId, made.campaignId))!.recipients).toBe(5);

      // The result reads per channel: what went, what was skipped and why.
      const campaign = (await getCampaign(c, menu.merchantId, made.campaignId))!;
      expect(campaign.both).toBe(true);
      expect(campaign.byChannel.whatsapp.counts).toMatchObject({ queued: 4, suppressed: 2 });
      expect(campaign.byChannel.email.counts).toMatchObject({ queued: 2, suppressed: 3, unconfirmed: 1 });
      expect(refusedLine(campaign.byChannel.whatsapp.refusedBy)).toBe("Tidak dikirim: 2 tidak setuju terima promo.");
      expect(refusedLine(campaign.byChannel.email.refusedBy)).toBe("Tidak dikirim: 2 tidak setuju terima promo · 1 alamat email menolak pesan.");
    });

    it("says honestly what went by each channel once the senders have run", async () => {
      const menu = await seedMerchant(db, "dua-hasil");
      const t = await pair(menu);
      for (let i = 0; i < 3; i++) await guest(menu);
      await guest(menu, { email: false });
      await guest(menu, { whatsapp: false });
      const made = await createQuickPromo(c, menu.merchantId, quick(t), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      const sender = new Capture();
      await dispatchDueMessages(c, sender, later(120_000), 100, { env });
      const campaign = (await getCampaign(c, menu.merchantId, made.campaignId))!;
      expect(bothResultLine(campaign.byChannel)).toBe("WhatsApp terkirim 4, email terkirim 4.");
      expect(promoChannelName(campaign)).toBe("WhatsApp dan email");
      // Each message went out once, on its own channel, with the promo's own text.
      const mine = new Set((await c.selectFrom("crm_messages").select("id").where("campaign_id", "=", made.campaignId).execute()).map((m) => m.id));
      const ours = sender.sent.filter((m) => mine.has(m.id));
      expect(ours.filter((m) => m.channel === "whatsapp")).toHaveLength(4);
      expect(ours.filter((m) => m.channel === "email")).toHaveLength(4);
    });

    it("states progress in guests, not messages: a guest reached on both channels counts once", async () => {
      const menu = await seedMerchant(db, "dua-orang");
      const t = await pair(menu);
      const [a, b] = [await guest(menu), await guest(menu)];
      await guest(menu);
      const made = await createQuickPromo(c, menu.merchantId, quick(t), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      // A: both messages sent; B: only WhatsApp; the third guest still waits on both.
      await c.updateTable("crm_messages").set({ status: "sent", sent_at: NOW }).where("campaign_id", "=", made.campaignId).where("customer_id", "=", a.id).execute();
      await c.updateTable("crm_messages").set({ status: "sent", sent_at: NOW }).where("campaign_id", "=", made.campaignId).where("customer_id", "=", b.id).where("channel", "=", "whatsapp").execute();
      const campaign = (await getCampaign(c, menu.merchantId, made.campaignId))!;
      expect(campaign.people).toEqual({ reached: 2, total: 3, waiting: 2 });
      const shown = campaignStatus(campaign, true);
      expect(shown.label).toBe("Terjangkau 2 dari 3 orang");
      // B was reached by WhatsApp while the email still waits; the third guest waits on both: said, not hidden.
      expect(shown.detail).toContain("2 orang masih punya pesan yang menunggu dikirim, di salah satu kanal.");
      // Once nothing waits, there is nothing to add.
      await c.updateTable("crm_messages").set({ status: "sent", sent_at: NOW }).where("campaign_id", "=", made.campaignId).execute();
      const done = (await getCampaign(c, menu.merchantId, made.campaignId))!;
      expect(done.people).toEqual({ reached: 3, total: 3, waiting: 0 });
      // One channel alone keeps counting messages, as before.
      expect(campaignStatus({ ...campaign, people: null }, true).label).toBe("Terkirim 3 dari 6");
    });

    it("keeps the rules email already had: a subject without reward words, the unsubscribe footer, a confirmed address", async () => {
      const menu = await seedMerchant(db, "dua-aturan");
      const t = await pair(menu);
      const g = await guest(menu);
      const made = await createQuickPromo(c, menu.merchantId, quick(t, { reward: { kind: "amount", amount: 10_000, minSpend: 0 } }), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      const sender = new Capture();
      await dispatchDueMessages(c, sender, later(120_000), 100, { env });
      const mail = sender.sent.find((m) => m.channel === "email" && m.to === g.email)!;
      expect(mail).toBeDefined();
      expect(mail.email!.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
      expect(mail.subject).not.toMatch(/hadiah|diskon|gratis|voucher|cashback|potongan harga/i);
      expect((await byChannel(made.campaignId, g.id)).email.subject).toBe(mail.subject);
    });

    it("holds the email part of the promo at night while keeping it unclaimed, and does not wait for it to send WhatsApp", async () => {
      const menu = await seedMerchant(db, "dua-malam");
      const t = await pair(menu);
      const g = await guest(menu);
      const night = new Date("2026-10-28T15:00:00Z"); // 22.00 in Jakarta
      const made = await createQuickPromo(c, menu.merchantId, quick(t), known, null, night, null);
      await runDueCampaigns(c, new Date(night.getTime() + 60_000));
      const sender = new Capture();
      await dispatchDueMessages(c, sender, new Date(night.getTime() + 120_000), 100, { env });
      expect(sender.sent.filter((m) => m.channel === "email")).toHaveLength(0);
      expect((await byChannel(made.campaignId, g.id)).email).toMatchObject({ status: "queued" });
    });
  });

  describe("one promo for the 7-day limit, across both channels", () => {
    it.each([["whatsapp"], ["email"]] as const)("skips both messages of a guest who got a %s promo yesterday, and sends both to a guest who did not", async (before) => {
      const menu = await seedMerchant(db, `dua-batas-${before}`);
      const t = await pair(menu);
      const capped = await guest(menu);
      const free = await guest(menu);
      await earlierPromo(menu, t[before], capped.id, new Date(NOW.getTime() - DAY));
      const made = await createQuickPromo(c, menu.merchantId, quick(t), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      expect(await byChannel(made.campaignId, capped.id)).toMatchObject({ whatsapp: { status: "suppressed", suppressed_reason: "promo_cap" }, email: { status: "suppressed", suppressed_reason: "promo_cap" } });
      // The guest's second message of the same promo is not capped by the first.
      expect(await byChannel(made.campaignId, free.id)).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "queued" } });
    });

    it("counts as one promo afterwards: a later promo by either channel skips the guest, and 8 days on it does not", async () => {
      const menu = await seedMerchant(db, "dua-sesudah");
      const t = await pair(menu);
      const g = await guest(menu);
      const made = await createQuickPromo(c, menu.merchantId, quick(t), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      await c.updateTable("crm_messages").set({ status: "sent", sent_at: NOW }).where("campaign_id", "=", made.campaignId).execute();
      for (const channel of ["whatsapp", "email"] as const) {
        const next = await createQuickPromo(c, menu.merchantId, { ...quick(t), emailTemplateId: null, templateId: t[channel].id, name: `Lagi ${channel}` }, known, null, later(DAY), null).catch((e: Error) => e);
        // Nobody left to reach: refused at the screen's own check, which is the same cap.
        expect(next).toBeInstanceOf(Error);
      }
      const week = later(8 * DAY);
      const after = await createQuickPromo(c, menu.merchantId, { ...quick(t), emailTemplateId: null, templateId: t.email.id, name: "Seminggu lebih" }, known, null, week, null);
      await runDueCampaigns(c, new Date(week.getTime() + 60_000));
      expect((await rowsOf(after.campaignId, g.id))[0]).toMatchObject({ channel: "email", status: "queued" });
    });

    it("a Kirim lagi of a WhatsApp dan email promo goes by both, and a request for another channel is refused", async () => {
      const menu = await seedMerchant(db, "dua-lagi");
      const t = await pair(menu);
      const g = await guest(menu);
      const first = new Date(NOW.getTime() - 10 * DAY);
      const source = await createQuickPromo(c, menu.merchantId, quick(t), known, null, first, null);
      await runDueCampaigns(c, new Date(first.getTime() + 60_000));
      await c.updateTable("crm_messages").set({ status: "failed" }).where("campaign_id", "=", source.campaignId).execute();
      await c.updateTable("crm_campaigns").set({ status: "sent" }).where("id", "=", source.campaignId).execute();
      const found = await lookUpSendAgain(c, menu.merchantId, source.campaignId, NOW);
      expect(found.ok && found.source.channel).toBe("both");
      await expect(createQuickPromo(c, menu.merchantId, { ...quick(t), emailTemplateId: null, sourceCampaignId: source.campaignId }, known, null, NOW, null)).rejects.toThrow(/WhatsApp dan email/);
      const again = await createQuickPromo(c, menu.merchantId, quick(t, { sourceCampaignId: source.campaignId }), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      expect(await byChannel(again.campaignId, g.id)).toMatchObject({ whatsapp: { status: "queued" }, email: { status: "queued" } });
    });
  });

  describe("one voucher for both channels", () => {
    it("issues one voucher per guest and shows the same code on WhatsApp and email", async () => {
      const menu = await seedMerchant(db, "dua-voucher");
      const t = await pair(menu);
      const both = await guest(menu);
      const waOnly = await guest(menu, { email: false });
      const emailOnly = await guest(menu, { whatsapp: false });
      await guest(menu, { whatsapp: false, email: false });
      const made = await createQuickPromo(c, menu.merchantId, quick(t, { reward: { kind: "amount", amount: 10_000, minSpend: 0 } }), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));

      const mine = await byChannel(made.campaignId, both.id);
      expect(mine.whatsapp.voucher_id).toBeTruthy();
      expect(mine.email.voucher_id).toBe(mine.whatsapp.voucher_id);
      const voucher = await c.selectFrom("crm_vouchers").select(["code", "status", "customer_id"]).where("id", "=", mine.whatsapp.voucher_id!).executeTakeFirstOrThrow();
      expect(voucher).toMatchObject({ status: "active", customer_id: both.id });
      expect(mine.whatsapp.body).toContain(voucher.code);
      expect((mine.email.reward as unknown as { code: string }).code).toBe(voucher.code);
      // A guest on one channel has one voucher on it; nobody reachable by neither gets one.
      expect((await byChannel(made.campaignId, waOnly.id)).whatsapp.voucher_id).toBeTruthy();
      expect((await byChannel(made.campaignId, emailOnly.id)).email.voucher_id).toBeTruthy();
      const vouchers = await c.selectFrom("crm_vouchers").select("customer_id").where("merchant_id", "=", menu.merchantId).execute();
      expect(vouchers.map((v) => v.customer_id).sort()).toEqual([both.id, waOnly.id, emailOnly.id].sort());
      // The report counts the voucher once, not once per message.
      expect(await campaignReport(c, menu.merchantId, made.campaignId)).toMatchObject({ vouchersIssued: 3, vouchersUsed: 0 });
    });

    it("keeps the voucher while one channel's message is still going when the other is withdrawn", async () => {
      const menu = await seedMerchant(db, "dua-batal");
      const t = await pair(menu);
      const g = await guest(menu);
      const made = await createQuickPromo(c, menu.merchantId, quick(t, { reward: { kind: "amount", amount: 10_000, minSpend: 0 } }), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      const rows = await byChannel(made.campaignId, g.id);
      // The email was taken by the sender already; the WhatsApp message still waits its turn.
      await c.updateTable("crm_messages").set({ status: "sent", claimed_at: NOW, sent_at: NOW }).where("id", "=", rows.email.id).execute();
      await cancelCampaign(c, menu.merchantId, made.campaignId);
      expect((await byChannel(made.campaignId, g.id)).whatsapp).toMatchObject({ status: "suppressed", suppressed_reason: "campaign_cancelled" });
      expect((await c.selectFrom("crm_vouchers").select("status").where("id", "=", rows.email.voucher_id!).executeTakeFirstOrThrow()).status).toBe("active");
    });

    it("still withdraws the voucher when both messages are withdrawn", async () => {
      const menu = await seedMerchant(db, "dua-batal-semua");
      const t = await pair(menu);
      const g = await guest(menu);
      const made = await createQuickPromo(c, menu.merchantId, quick(t, { reward: { kind: "amount", amount: 10_000, minSpend: 0 } }), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      const rows = await byChannel(made.campaignId, g.id);
      await cancelCampaign(c, menu.merchantId, made.campaignId);
      expect((await c.selectFrom("crm_vouchers").select("status").where("id", "=", rows.email.voucher_id!).executeTakeFirstOrThrow()).status).toBe("void");
    });
  });

  describe("the comparison group", () => {
    it("holds a guest back from both channels, once: half of 20 measured, none of them gets either message", async () => {
      const menu = await seedMerchant(db, "dua-pembanding");
      const t = await pair(menu);
      const ids: string[] = [];
      // Half can get both channels, half email only: a held-out email-only guest must not get a WhatsApp row either.
      for (let i = 0; i < 20; i++) ids.push((await guest(menu, { whatsapp: i % 2 === 0 })).id);
      const seed = randomUUID();
      const shown = await promoAudience(c, menu.merchantId, {}, NOW, { purpose: "marketing", channel: "both", capDays: 7, holdoutPercent: 50, seed });
      expect(shown).toMatchObject({ audience: 10, heldOut: 10 });
      const made = await createQuickPromo(c, menu.merchantId, quick(t, { holdoutPercent: 50, holdoutSeed: seed }), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      await c.updateTable("crm_campaigns").set({ status: "sending" }).where("id", "=", made.campaignId).execute();
      await runDueCampaigns(c, later(120_000));
      const rows = await c.selectFrom("crm_messages").select(["customer_id", "channel", "status"]).where("campaign_id", "=", made.campaignId).execute();
      const held = rows.filter((r) => r.status === "holdout");
      expect(held).toHaveLength(10);
      // A held-out guest has that one row and nothing else, whichever channel it was drawn on.
      for (const h of held) expect(rows.filter((r) => r.customer_id === h.customer_id)).toHaveLength(1);
      const heldIds = new Set(held.map((h) => h.customer_id));
      expect(ids.filter((id) => !heldIds.has(id)).every((id) => rows.filter((r) => r.customer_id === id && r.status === "queued").length >= 1)).toBe(true);
      // The result counts guests, not messages, and a guest's order once: 10 treated, 10 held.
      const treated = ids.filter((id) => !heldIds.has(id));
      const bought = treated[0];
      const phone = (await c.selectFrom("crm_identities").select("value").where("customer_id", "=", bought).where("kind", "=", "phone").executeTakeFirstOrThrow()).value;
      await applyOrderSnapshot(c, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: later(DAY) }), later(DAY), { rewardOnSale: ALWAYS_ON_SALE });
      const spend = Number((await c.selectFrom("crm_orders").select((eb) => eb.fn.sum<string>("counted_spend").as("s")).where("customer_id", "=", bought).where("ordered_at", ">=", later(0)).executeTakeFirstOrThrow()).s);
      const report = (await campaignReport(c, menu.merchantId, made.campaignId))!;
      expect(report.treated).toMatchObject({ customers: 10, converted: 1, revenue: spend });
      expect(report.holdout.customers).toBe(10);
    });
  });

  describe("a voucher two messages share", () => {
    it("is withdrawn only when no message that carries it is still going out", async () => {
      const menu = await seedMerchant(db, "dua-bersama");
      const g = await guest(menu);
      const program = await oneOffVoucherProgram(c, menu.merchantId, { kind: "amount", amount: 10_000, minSpend: 0 }, 7, known);
      const voucher = await c.insertInto("crm_vouchers").values({ merchant_id: menu.merchantId, program_id: program!, customer_id: g.id, code: "BERSAMA1", reason: "campaign", issued_at: NOW, expires_at: later(7 * DAY) }).returning("id").executeTakeFirstOrThrow();
      const t = await pair(menu);
      const message = (template: Template, key: string, status: string) =>
        c.insertInto("crm_messages").values({ merchant_id: menu.merchantId, customer_id: g.id, template_id: template.id, channel: template.channel, purpose: "marketing", dedupe_key: key, status, suppressed_reason: status === "suppressed" ? "promo_expired" : null, voucher_id: voucher.id }).execute();
      await message(t.whatsapp, "bersama-wa", "suppressed");
      await message(t.email, "bersama-email", "sent");
      await voidUnusedVouchers(c, menu.merchantId, [voucher.id]);
      expect((await c.selectFrom("crm_vouchers").select("status").where("id", "=", voucher.id).executeTakeFirstOrThrow()).status).toBe("active");
      await c.updateTable("crm_messages").set({ status: "suppressed", suppressed_reason: "promo_expired" }).where("dedupe_key", "=", "bersama-email").execute();
      await voidUnusedVouchers(c, menu.merchantId, [voucher.id]);
      expect((await c.selectFrom("crm_vouchers").select("status").where("id", "=", voucher.id).executeTakeFirstOrThrow()).status).toBe("void");
    });
  });

  describe("sending", () => {
    it("is idempotent: one promo per tap, one message per guest and channel, one send per message, one voucher", async () => {
      const menu = await seedMerchant(db, "dua-sekali");
      const t = await pair(menu);
      const guests = [await guest(menu), await guest(menu), await guest(menu)];
      const input = quick(t, { reward: { kind: "amount", amount: 10_000, minSpend: 0 } });
      const [a, b] = await Promise.all([createQuickPromo(c, menu.merchantId, input, known, null, NOW, null), createQuickPromo(c, menu.merchantId, input, known, null, NOW, null)]);
      expect(a.campaignId).toBe(b.campaignId);
      expect([a.created, b.created].sort()).toEqual([false, true]);
      await Promise.all([runDueCampaigns(c, later(60_000)), runDueCampaigns(c, later(60_000))]);
      await runDueCampaigns(c, later(120_000));
      const queued = await c.selectFrom("crm_messages").select(["id", "customer_id", "channel"]).where("campaign_id", "=", a.campaignId).execute();
      expect(queued).toHaveLength(guests.length * 2);
      expect(await c.selectFrom("crm_vouchers").select("id").where("merchant_id", "=", menu.merchantId).execute()).toHaveLength(guests.length);

      const sender = new Capture();
      await Promise.all([dispatchDueMessages(c, sender, later(120_000), 100, { env }), dispatchDueMessages(c, sender, later(120_000), 100, { env })]);
      await dispatchDueMessages(c, sender, later(180_000), 100, { env });
      const ids = new Set(queued.map((m) => m.id));
      expect(sender.sent.filter((m) => ids.has(m.id)).map((m) => m.id).sort()).toEqual([...ids].sort());
    });

    it("reaches a test customer on each channel the owner set up, with the same code, and counts them in no result", async () => {
      const menu = await seedMerchant(db, "dua-uji");
      const t = await pair(menu);
      const g = await guest(menu);
      const testId = await addTestCustomer(c, menu.merchantId, { name: "Uji", phone: "081200000001", email: "owner@contoh.test", whatsappConsent: true, emailConsent: true }, null, NOW);
      const made = await createQuickPromo(c, menu.merchantId, quick(t, { reward: { kind: "amount", amount: 10_000, minSpend: 0 } }), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      const copies = await byChannel(made.campaignId, testId);
      expect(copies.whatsapp?.status).toBe("queued");
      expect(copies.email?.status).toBe("queued");
      expect(copies.email.voucher_id).toBe(copies.whatsapp.voucher_id);
      // Guests only in the result.
      expect((await getCampaign(c, menu.merchantId, made.campaignId))!.counts.queued).toBe((await rowsOf(made.campaignId, g.id)).length);
    });
  });

  describe("what the form and the choice allow", () => {
    it("refuses a pair that is not one style on its two channels", async () => {
      const menu = await seedMerchant(db, "dua-pasangan");
      const t = await pair(menu);
      const other = await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("everyone", "singkat"), "email");
      await expect(createQuickPromo(c, menu.merchantId, quick(t, { emailTemplateId: other.id }), known, null, NOW, null)).rejects.toThrow(/teks email dari gaya yang sama/);
      await expect(createQuickPromo(c, menu.merchantId, quick(t, { emailTemplateId: t.whatsapp.id }), known, null, NOW, null)).rejects.toThrow(/teks email dari gaya yang sama/);
    });

    it("is refused while either channel cannot send, naming the one that cannot", () => {
      expect(promoChannelOff("both", { NODE_ENV: "production" })).toBe("WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.");
      // WhatsApp can send (test mode) but email has no unsubscribe link: the promise of both is not kept by one.
      expect(promoChannelOff("both", { NODE_ENV: "test" })).toBe("Promo email belum bisa dikirim: tautan berhenti langganan belum diatur. Hubungi tim Servana.");
      expect(promoChannelOff("both", { NODE_ENV: "test", ...env })).toBeNull();
    });

    it("takes 'both' from the form and nothing else new", () => {
      const form = { group: "everyone", reward: { kind: "none" as const }, minSpend: 0, validDays: 7, style: "santai", measure: false, sendAt: null, creationKey: "kunci-12345678", holdoutSeed: randomUUID() };
      expect(parseQuickPromoForm({ ...form, channel: "both" }, true, NOW).channel).toBe("both");
      expect(() => parseQuickPromoForm({ ...form, channel: "sms" }, true, NOW)).toThrow(/WhatsApp dan email/);
    });

    it("words the screen's notes for both channels", () => {
      expect(promoAudienceNote({ audience: 5, heldOut: 0, capDays: 7, measure: false, scheduled: false, channel: "both" })).toBe(
        "5 orang sudah disaring: setuju terima promo, punya nomor atau email yang sudah dikonfirmasi, belum dapat promo 7 hari terakhir.",
      );
      expect(promoChannelName({ channel: "whatsapp", both: false })).toBe("WhatsApp");
    });
  });
});

describe("promoSenderReady (#787 T1)", () => {
  const modes = { whatsapp: "live", email: "off" };
  it("WhatsApp promo is not ready when no number carries it, even if the env mode is on", async () => {
    const { promoSenderReady, campaignStatus } = await import("../src/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status");
    const promo = { channel: "whatsapp", both: false };
    expect(promoSenderReady(promo, modes, null)).toBe(false);
    expect(promoSenderReady(promo, modes, "shared")).toBe(true);
    expect(promoSenderReady(promo, modes, "merchant")).toBe(true);
    // The status then says it waits for WhatsApp.
    const counts = { queued: 3, sent: 0, delivered: 0, read: 0 };
    expect(campaignStatus({ status: "sending", channel: "whatsapp", counts }, promoSenderReady(promo, modes, null)).label).toMatch(/WhatsApp/);
  });
  it("email and both-channel promos keep their own rule", async () => {
    const { promoSenderReady } = await import("../src/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status");
    expect(promoSenderReady({ channel: "email" }, { whatsapp: "live", email: "live" }, null)).toBe(true);
    expect(promoSenderReady({ channel: "email" }, modes, "shared")).toBe(false);
    expect(promoSenderReady({ channel: "whatsapp", both: true }, { whatsapp: "live", email: "live" }, null)).toBe(true);
    expect(promoSenderReady({ channel: "whatsapp", both: true }, modes, null)).toBe(false);
  });
});

describe("campaignStatus names the sender where the number still matters (#787 T1)", () => {
  it("adds 'Pengirim' to a ready WhatsApp promo that waits for send hours, and never to an email promo", async () => {
    const { campaignStatus } = await import("../src/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status");
    const counts = { queued: 3, sent: 0, delivered: 0, read: 0 };
    const gate = { inHours: false, capped: false, paused: false, stoppedForDay: false, resumeAt: "09.00", resumeTomorrow: true } as never;
    expect(campaignStatus({ status: "sending", channel: "whatsapp", counts }, true, gate, null, "merchant").detail).toMatch(/Pengirim: nomor cabang\.$/);
    expect(campaignStatus({ status: "sending", channel: "whatsapp", counts }, true, gate, null, "shared").detail).toMatch(/Pengirim: nomor Servana\.$/);
    expect(campaignStatus({ status: "sending", channel: "whatsapp", counts }, true, gate, null, null).detail).not.toMatch(/Pengirim/);
    expect(campaignStatus({ status: "sending", channel: "email", counts }, true, null, null, "shared").detail ?? "").not.toMatch(/Pengirim/);
  });
});
