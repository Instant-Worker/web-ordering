/**
 * Promo by email (#605, ADR-082) against PostgreSQL: who an email promo reaches (a confirmed address,
 * email consent, not suppressed), that the screen's count and the send agree, the 7-day promo cap
 * counted across WhatsApp and email both ways on every send path (PM CRM note on #605), the email
 * comparison group (19 people: none; 20: drawn once), the send hours, and idempotent sending.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { recordConsent } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { dispatchDueMessages, enqueueMessage, getCampaign, runDueCampaigns, saveCampaign, type Template } from "@/server/crm/messaging";
import { ensureStyleTemplate, promoStyleKey } from "@/server/crm/styles";
import { createQuickPromo, promoChannelOff, type QuickPromoInput } from "@/server/crm/quick-promo";
import { promoAudience, withoutPromoConsent } from "@/server/crm/audience";
import { scheduleCampaign } from "@/server/crm/send-reach";
import { saveSegment } from "@/server/crm/segments";
import { sendSuggestion } from "@/server/crm/suggestions";
import { suppressAddress } from "@/server/crm/email-suppression";
import { applyResendWebhook } from "@/server/crm/email-events";
import { addTestCustomer } from "@/server/crm/test-customers";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { campaignStatus } from "@/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-10-28T03:00:00Z"); // 10.00 in Jakarta, inside the promo hours
const DAY = 86_400_000;
const later = (ms: number) => new Date(NOW.getTime() + ms);
const env = { CRM_UNSUBSCRIBE_SECRET: "e".repeat(40), SITE_URL: "https://servana.example.id" };

/** Records what it was asked to send; the id it gets is the provider's idempotency key. */
class Capture implements MessageSender {
  readonly channels = ["email", "whatsapp"] as const;
  readonly sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: `cap-${message.id}` };
  }
}

describe.skipIf(!testDatabaseUrl)("promo by email (#605, ADR-082)", () => {
  let db: Kysely<DB>;
  let c: CrmDb;
  let seq = 0;

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
  });
  afterAll(async () => db?.destroy());

  /** A guest with a number and an email; the email confirmed (as in Poin saya) unless said otherwise. */
  async function guest(menu: Menu, opts: { confirmed?: boolean; email?: boolean; whatsapp?: boolean } = {}) {
    const n = ++seq;
    const email = `tamu${n}@contoh.test`;
    const r = await applyOrderSnapshot(
      c,
      orderSnapshot(menu, { phone: `0815${String(n).padStart(8, "0")}`, email, name: `Tamu ${n}`, lines: [{ dish: "Kopi Susu" }], at: new Date(NOW.getTime() - 30 * DAY) }),
      new Date(NOW.getTime() - 30 * DAY),
      { rewardOnSale: ALWAYS_ON_SALE },
    );
    const id = r.customerId!;
    if (opts.confirmed !== false) await c.updateTable("crm_identities").set({ verified_at: new Date(NOW.getTime() - 20 * DAY) }).where("customer_id", "=", id).where("kind", "=", "email").execute();
    if (opts.email !== false) await recordConsent(c, menu.merchantId, id, "email", true, opts.confirmed === false ? "studio" : "email_confirm", null, new Date(NOW.getTime() - 20 * DAY));
    if (opts.whatsapp !== false) await recordConsent(c, menu.merchantId, id, "whatsapp", true, "checkout", null, new Date(NOW.getTime() - 20 * DAY));
    return { id, email };
  }

  const templates = async (menu: Menu) => ({
    whatsapp: await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("everyone", "santai"), "whatsapp"),
    email: await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("everyone", "santai"), "email"),
  });
  const message = (campaignId: string, customerId: string) =>
    c.selectFrom("crm_messages").select(["id", "status", "suppressed_reason", "to_address", "channel"]).where("campaign_id", "=", campaignId).where("customer_id", "=", customerId).executeTakeFirst();
  const known = { segment: { tierIds: new Set<string>(), dishIds: new Set<string>(), storeIds: new Set<string>() }, dishIds: new Set<string>() };
  const quick = (templateId: string, over: Partial<QuickPromoInput> = {}): QuickPromoInput => ({
    creationKey: `kunci-${randomUUID()}`,
    name: "Semua",
    rules: {},
    templateId,
    reward: { kind: "none" },
    rewardValidDays: 7,
    holdoutPercent: 0,
    attributionDays: 14,
    sendAt: null,
    ...over,
  });
  /** A promo on `template` that reached `customerId` at `at`, as an earlier send would leave it. */
  async function earlierPromo(menu: Menu, template: Template, customerId: string, at: Date) {
    await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId, template, dedupeKey: `dulu-${randomUUID()}`, now: at }));
    await c.updateTable("crm_messages").set({ status: "sent", sent_at: at }).where("customer_id", "=", customerId).where("status", "=", "queued").execute();
  }

  describe("who an email promo reaches", () => {
    it("goes only to a confirmed address with email consent and no suppression; the screen counts exactly who is queued", async () => {
      const menu = await seedMerchant(db, "email-siapa");
      const t = await templates(menu);
      const ok = await guest(menu);
      const unconfirmed = await guest(menu, { confirmed: false });
      const noConsent = await guest(menu, { email: false });
      const bounced = await guest(menu);
      const complained = await guest(menu);
      await suppressAddress(c, menu.merchantId, bounced.email, "hard_bounce", null, NOW);
      await suppressAddress(c, menu.merchantId, complained.email, "complaint", null, NOW);

      const options = { purpose: "marketing" as const, channel: "email" as const, capDays: 7, holdoutPercent: 0, seed: "s" };
      // Before #605 the count read any address and no suppression: 4 here, for 1 email that goes.
      expect(await promoAudience(c, menu.merchantId, {}, NOW, options)).toEqual({ audience: 1, heldOut: 0, tests: 0 });
      // Both are fixed by the guest in Poin saya, so the note counts both.
      expect(await withoutPromoConsent(c, menu.merchantId, {}, NOW, "email")).toBe(2);
      expect(await withoutPromoConsent(c, menu.merchantId, {}, NOW, "whatsapp")).toBe(0);

      const made = await createQuickPromo(c, menu.merchantId, quick(t.email.id), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      expect(await message(made.campaignId, ok.id)).toMatchObject({ status: "queued", channel: "email", to_address: ok.email });
      expect(await message(made.campaignId, unconfirmed.id)).toMatchObject({ status: "suppressed", suppressed_reason: "email_unconfirmed" });
      expect(await message(made.campaignId, noConsent.id)).toMatchObject({ status: "suppressed", suppressed_reason: "no_consent" });
      expect(await message(made.campaignId, bounced.id)).toMatchObject({ status: "suppressed", suppressed_reason: "email_bounced" });
      expect(await message(made.campaignId, complained.id)).toMatchObject({ status: "suppressed", suppressed_reason: "email_complained" });
    });

    it("goes to the newest confirmed address, even one stored long before it was confirmed", async () => {
      const menu = await seedMerchant(db, "email-terbaru");
      const t = await templates(menu);
      const g = await guest(menu);
      // An address stored earlier (an old order) and confirmed today, after the first one.
      const older = "lama@contoh.test";
      await c.insertInto("crm_identities").values({ merchant_id: menu.merchantId, customer_id: g.id, kind: "email", value: older, created_at: new Date(NOW.getTime() - 60 * DAY), verified_at: new Date(NOW.getTime() - DAY) }).execute();
      await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId: g.id, template: t.email, dedupeKey: "terbaru", now: NOW }));
      expect((await c.selectFrom("crm_messages").select("to_address").where("dedupe_key", "=", "terbaru").executeTakeFirstOrThrow()).to_address).toBe(older);
    });

    it("queues a test customer's email at the owner's own address, which delivery holds to the owner's test list", async () => {
      const menu = await seedMerchant(db, "email-uji");
      const t = await templates(menu);
      const testId = await addTestCustomer(c, menu.merchantId, { name: "Uji", phone: "", email: "owner@contoh.test", whatsappConsent: false, emailConsent: true }, null, NOW);
      await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId: testId, template: t.email, dedupeKey: "uji", now: NOW, skipPromoCap: true }));
      expect((await c.selectFrom("crm_messages").select("status").where("dedupe_key", "=", "uji").executeTakeFirstOrThrow()).status).toBe("queued");
      const sender = new Capture();
      const list = { phones: new Set<string>(), emails: new Set<string>() };
      await dispatchDueMessages(c, sender, NOW, 100, { env, testList: async () => list });
      expect((await c.selectFrom("crm_messages").select("suppressed_reason").where("dedupe_key", "=", "uji").executeTakeFirstOrThrow()).suppressed_reason).toBe("test_customer");
      expect(sender.sent.filter((m) => m.to === "owner@contoh.test")).toHaveLength(0);
    });

    it("stops a queued email promo whose address is no longer a confirmed one when it is sent", async () => {
      const menu = await seedMerchant(db, "email-lepas");
      const t = await templates(menu);
      const g = await guest(menu);
      await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId: g.id, template: t.email, dedupeKey: "lepas", now: NOW }));
      await c.updateTable("crm_identities").set({ verified_at: null }).where("customer_id", "=", g.id).where("kind", "=", "email").execute();
      const sender = new Capture();
      await dispatchDueMessages(c, sender, NOW, 100, { env });
      expect(await c.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("dedupe_key", "=", "lepas").executeTakeFirstOrThrow()).toEqual({ status: "suppressed", suppressed_reason: "email_unconfirmed" });
      expect(sender.sent.filter((m) => m.to === g.email)).toHaveLength(0);
    });

    it("refuses Email on Kirim promo while email cannot send or carry its unsubscribe link", () => {
      expect(promoChannelOff("email", { NODE_ENV: "production" })).toBe("Email belum tersambung. Hubungi tim Servana untuk menyambungkannya.");
      expect(promoChannelOff("email", { NODE_ENV: "test" })).toBe("Promo email belum bisa dikirim: tautan berhenti langganan belum diatur. Hubungi tim Servana.");
      expect(promoChannelOff("email", { NODE_ENV: "test", ...env })).toBeNull();
      expect(promoChannelOff("whatsapp", { NODE_ENV: "test" })).toBeNull();
    });
  });

  describe("one promo per customer per 7 days, WhatsApp and email together (PM CRM note on #605)", () => {
    type Channel = "whatsapp" | "email";
    type Path = (menu: Menu, t: Record<Channel, Template>, channel: Channel, others: string[]) => Promise<{ campaignId: string; runAt: Date }>;

    const paths: Record<string, Path> = {
      "Kirim promo": async (menu, t, channel) => ({ campaignId: (await createQuickPromo(c, menu.merchantId, quick(t[channel].id), known, null, NOW, null)).campaignId, runAt: later(60_000) }),
      "Kirim lagi": async (menu, t, channel, others) => {
        // The first send, 10 days ago, beyond the cap, reached everyone by the same channel.
        const first = new Date(NOW.getTime() - 10 * DAY);
        const source = await createQuickPromo(c, menu.merchantId, quick(t[channel].id), known, null, first, null);
        await runDueCampaigns(c, new Date(first.getTime() + 60_000));
        await c.updateTable("crm_messages").set({ status: "sent", sent_at: first }).where("campaign_id", "=", source.campaignId).where("customer_id", "in", others).execute();
        return { campaignId: (await createQuickPromo(c, menu.merchantId, quick(t[channel].id, { sourceCampaignId: source.campaignId }), known, null, NOW, null)).campaignId, runAt: later(60_000) };
      },
      "sheet saran": async (menu, t, channel) => {
        const suggestion = await c
          .insertInto("crm_suggestions")
          .values({ merchant_id: menu.merchantId, kind: "lapsed_loyal", day: "2026-10-28", holdout_seed: randomUUID(), rules: JSON.stringify({}), audience: 2, held_out: 0, holdout_percent: 0, reward_amount: 10_000, reward_min_spend: 0, reward_valid_days: 7, expires_at: later(DAY), created_at: NOW, updated_at: NOW })
          .returning("id")
          .executeTakeFirstOrThrow();
        const sent = await sendSuggestion(c, menu.merchantId, { suggestionId: suggestion.id, creationKey: `saran-${randomUUID()}`, templateId: t[channel].id, name: "Ajak balik" }, null, NOW);
        return { campaignId: sent.campaignId, runAt: later(60_000) };
      },
      "form kampanye": async (menu, t, channel) => {
        const segmentId = await saveSegment(c, menu.merchantId, null, { name: `Semua ${randomUUID()}`, description: null, rules: {} }, NOW);
        const campaignId = await saveCampaign(c, menu.merchantId, null, { name: "Kabar", segmentId, templateId: t[channel].id, voucherProgramId: null, holdoutPercent: 0, attributionDays: 14 });
        await scheduleCampaign(c, menu.merchantId, campaignId, NOW, NOW, null);
        return { campaignId, runAt: later(60_000) };
      },
      "kampanye terjadwal jatuh tempo": async (menu, t, channel) => {
        const segmentId = await saveSegment(c, menu.merchantId, null, { name: `Nanti ${randomUUID()}`, description: null, rules: {} }, NOW);
        const campaignId = await saveCampaign(c, menu.merchantId, null, { name: "Kabar nanti", segmentId, templateId: t[channel].id, voucherProgramId: null, holdoutPercent: 0, attributionDays: 14 });
        await scheduleCampaign(c, menu.merchantId, campaignId, later(3 * 3_600_000), NOW, null);
        return { campaignId, runAt: later(3 * 3_600_000 + 60_000) };
      },
    };

    const cases = Object.keys(paths).flatMap((path) => [
      { path, before: "whatsapp" as Channel, now: "email" as Channel },
      { path, before: "email" as Channel, now: "whatsapp" as Channel },
    ]);

    it.each(cases)("$path by $now skips a guest who got a $before promo yesterday", async ({ path, before, now }) => {
      const menu = await seedMerchant(db, `batas-${++seq}`);
      const t = await templates(menu);
      const capped = await guest(menu);
      const free = await guest(menu);
      const { campaignId, runAt } = await paths[path](menu, t, now, [capped.id, free.id]);
      await earlierPromo(menu, t[before], capped.id, new Date(NOW.getTime() - DAY));
      await runDueCampaigns(c, runAt);
      expect(await message(campaignId, capped.id)).toMatchObject({ status: "suppressed", suppressed_reason: "promo_cap" });
      expect(await message(campaignId, free.id)).toMatchObject({ status: "queued", channel: now });
    });
  });

  describe("an email promo's comparison group (PM CRM note on #605)", () => {
    async function sendTo(size: number) {
      const menu = await seedMerchant(db, `banding-${size}`);
      const t = await templates(menu);
      for (let i = 0; i < size; i++) await guest(menu);
      const shown = await promoAudience(c, menu.merchantId, {}, NOW, { purpose: "marketing", channel: "email", capDays: 7, holdoutPercent: 10, seed: "layar" });
      const made = await createQuickPromo(c, menu.merchantId, quick(t.email.id, { holdoutPercent: 10 }), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      const rows = () => c.selectFrom("crm_messages").select(["customer_id", "status"]).where("campaign_id", "=", made.campaignId).execute();
      return { shown, campaignId: made.campaignId, rows };
    }

    it("19 recipients: no comparison group, everyone gets it", async () => {
      const { shown, rows } = await sendTo(19);
      expect(shown).toEqual({ audience: 19, heldOut: 0, tests: 0 });
      const all = await rows();
      expect(all.filter((r) => r.status === "queued")).toHaveLength(19);
      expect(all.filter((r) => r.status === "holdout")).toHaveLength(0);
    });

    it("20 recipients: a group of 2, drawn once, kept when the send resumes", async () => {
      const { shown, campaignId, rows } = await sendTo(20);
      expect(shown).toEqual({ audience: 18, heldOut: 2, tests: 0 });
      const first = await rows();
      const held = first.filter((r) => r.status === "holdout").map((r) => r.customer_id).sort();
      expect(held).toHaveLength(2);
      expect(first.filter((r) => r.status === "queued")).toHaveLength(18);
      // A tick that resumes the send never draws again.
      await c.updateTable("crm_campaigns").set({ status: "sending" }).where("id", "=", campaignId).execute();
      await runDueCampaigns(c, later(120_000));
      const again = await rows();
      expect(again).toHaveLength(20);
      expect(again.filter((r) => r.status === "holdout").map((r) => r.customer_id).sort()).toEqual(held);
    });
  });

  describe("sending", () => {
    it("is idempotent: one promo per tap, one message per guest, one send per message", async () => {
      const menu = await seedMerchant(db, "email-sekali");
      const t = await templates(menu);
      const guests = [await guest(menu), await guest(menu), await guest(menu)];
      const input = quick(t.email.id);
      const [a, b] = await Promise.all([
        createQuickPromo(c, menu.merchantId, input, known, null, NOW, null),
        createQuickPromo(c, menu.merchantId, input, known, null, NOW, null),
      ]);
      expect(a.campaignId).toBe(b.campaignId);
      expect([a.created, b.created].sort()).toEqual([false, true]);
      await Promise.all([runDueCampaigns(c, later(60_000)), runDueCampaigns(c, later(60_000))]);
      await runDueCampaigns(c, later(120_000));
      const queued = await c.selectFrom("crm_messages").select(["id", "customer_id"]).where("campaign_id", "=", a.campaignId).execute();
      expect(queued.map((m) => m.customer_id).sort()).toEqual(guests.map((g) => g.id).sort());

      const sender = new Capture();
      await Promise.all([dispatchDueMessages(c, sender, later(120_000), 100, { env }), dispatchDueMessages(c, sender, later(120_000), 100, { env })]);
      await dispatchDueMessages(c, sender, later(180_000), 100, { env });
      const ids = new Set(queued.map((m) => m.id));
      const ours = sender.sent.filter((m) => ids.has(m.id));
      expect(ours.map((m) => m.id).sort()).toEqual([...ids].sort());
      // Every promo email carries the one-click unsubscribe (ADR-076).
      for (const sent of ours) expect(sent.email!.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    });

    it("keeps the promo hours: a promo due at night waits, unclaimed, for 09.00", async () => {
      const menu = await seedMerchant(db, "email-malam");
      const t = await templates(menu);
      const g = await guest(menu);
      const night = new Date("2026-10-28T15:00:00Z"); // 22.00 in Jakarta
      await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId: g.id, template: t.email, dedupeKey: "malam", now: night }));
      const sender = new Capture();
      await dispatchDueMessages(c, sender, night, 100, { env });
      expect(sender.sent.filter((m) => m.to === g.email)).toHaveLength(0);
      const waiting = await c.selectFrom("crm_messages").select(["status", "claimed_at", "send_after"]).where("dedupe_key", "=", "malam").executeTakeFirstOrThrow();
      expect(waiting).toEqual({ status: "queued", claimed_at: null, send_after: new Date("2026-10-29T02:00:00Z") });
      await dispatchDueMessages(c, sender, new Date("2026-10-29T02:00:00Z"), 100, { env });
      expect(sender.sent.filter((m) => m.to === g.email)).toHaveLength(1);
    });

    it("counts a bounced promo as failed, never as Terkirim", async () => {
      const menu = await seedMerchant(db, "email-pantul");
      const t = await templates(menu);
      const [kept, gone] = [await guest(menu), await guest(menu)];
      const made = await createQuickPromo(c, menu.merchantId, quick(t.email.id), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      await dispatchDueMessages(c, new Capture(), later(60_000), 100, { env });
      const bounced = (await message(made.campaignId, gone.id))!;
      const body = { type: "email.bounced", created_at: NOW.toISOString(), data: { email_id: `cap-${bounced.id}`, to: [gone.email], subject: "Promo", bounce: { type: "Permanent" } } };
      expect(await applyResendWebhook(c, { eventId: "pantul-1", body, now: later(120_000) })).toBe("suppressed");
      const campaign = (await getCampaign(c, menu.merchantId, made.campaignId))!;
      expect(campaign.counts).toMatchObject({ sent: 1, failed: 1 });
      expect(campaignStatus(campaign, true)).toEqual({ label: "Sebagian gagal", tone: "warn" });
      expect((await message(made.campaignId, kept.id))!.status).toBe("sent");
      // The address is not written to again.
      expect(await promoAudience(c, menu.merchantId, {}, later(8 * DAY), { purpose: "marketing", channel: "email", capDays: 7, holdoutPercent: 0, seed: "s" })).toMatchObject({ audience: 1 });
    });
  });
});
