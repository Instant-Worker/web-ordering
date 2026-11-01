import { sql } from "kysely";
/**
 * Promo by email (#605, ADR-082) against PostgreSQL: who an email promo reaches (a confirmed address,
 * email consent, not suppressed), that the screen's count and the send agree, the 7-day promo cap
 * counted across WhatsApp and email both ways on every send path (PM CRM note on #605), the email
 * comparison group (19 people: none; 20: drawn once), the send hours, and idempotent sending.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely, KyselyPlugin, PluginTransformQueryArgs, PluginTransformResultArgs, QueryResult, RootOperationNode, UnknownRow } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { recordConsent } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { dispatchDueMessages, enqueueMessage, getCampaign, runDueCampaigns, saveCampaign, saveTemplate, type Template } from "@/server/crm/messaging";
import { MESSAGE_STYLES, ensureStyleTemplate, promoStyleKey, saveStyleText } from "@/server/crm/styles";
import { NEUTRAL_PROMO_SUBJECT, STYLE_VARIABLES, promoSubjectError, promoSubjectRefusal, promoSubjectWord, styleTextError } from "@/lib/crm/style-text";
import { waGuardConfig } from "@/server/crm/wa-guard";
import { emailSendHours, type WhatsAppGuard } from "@/server/crm/wa-sender-state";
import { createQuickPromo, promoChannelOff, type QuickPromoInput } from "@/server/crm/quick-promo";
import { promoAudience, withUnconfirmedEmail, withoutPromoConsent } from "@/server/crm/audience";
import { scheduleCampaign } from "@/server/crm/send-reach";
import { saveSegment } from "@/server/crm/segments";
import { sendSuggestion } from "@/server/crm/suggestions";
import { suppressAddress } from "@/server/crm/email-suppression";
import { applyResendWebhook } from "@/server/crm/email-events";
import { addTestCustomer } from "@/server/crm/test-customers";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { campaignMeterRows, campaignStatus } from "@/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status";
import { EMAIL_UNCONFIRMED_ROW, EMAIL_UNCONFIRMED_SKIP } from "@/lib/crm/promo-copy";
import { promoUnconfirmedNote } from "@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block";
import { SUPPRESSED_REASONS, refusedLine, subjectReplacedNotes } from "@/app/admin/(app)/m/[merchant]/crm/_ui/format";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-10-28T03:00:00Z"); // 10.00 in Jakarta, inside the promo hours
const DAY = 86_400_000;
const later = (ms: number) => new Date(NOW.getTime() + ms);
const env = { CRM_UNSUBSCRIBE_SECRET: "e".repeat(40), SITE_URL: "https://servana.example.id" };

/** Counts the queries that read `crm_orders`, to hold the dispatcher to one per tick (Hermes on #673). */
class OrdersReads implements KyselyPlugin {
  n = 0;
  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    if (JSON.stringify(args.node).includes("crm_orders")) this.n++;
    return args.node;
  }
  async transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
    return args.result;
  }
}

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
  async function guest(menu: Menu, opts: { confirmed?: boolean; email?: boolean; whatsapp?: boolean; storeIndex?: number } = {}) {
    const n = ++seq;
    const email = `tamu${n}@contoh.test`;
    const r = await applyOrderSnapshot(
      c,
      orderSnapshot(menu, { phone: `0815${String(n).padStart(8, "0")}`, email, name: `Tamu ${n}`, lines: [{ dish: "Kopi Susu" }], storeIndex: opts.storeIndex, at: new Date(NOW.getTime() - 30 * DAY) }),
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
      // "Belum setuju" counts a confirmed address without consent only; an unconfirmed one is said apart,
      // and a guest with no email at all is neither (Hermes and PM CRM on #673).
      const noEmail = await guest(menu, { email: false });
      await c.deleteFrom("crm_identities").where("customer_id", "=", noEmail.id).where("kind", "=", "email").execute();
      expect(await withoutPromoConsent(c, menu.merchantId, {}, NOW, "email")).toBe(1);
      // The owner's test customer with an unconfirmed address is not left out for it (ADR-079), so neither count names them (Hermes on #675).
      const testId = await addTestCustomer(c, menu.merchantId, { name: "Uji", phone: "", email: "uji.siapa@contoh.test", whatsappConsent: false, emailConsent: true }, null, NOW);
      await c.updateTable("crm_identities").set({ verified_at: null }).where("customer_id", "=", testId).where("kind", "=", "email").execute();
      expect(await withUnconfirmedEmail(c, menu.merchantId, {}, NOW)).toBe(1);
      expect(await withoutPromoConsent(c, menu.merchantId, {}, NOW, "whatsapp")).toBe(0);

      const made = await createQuickPromo(c, menu.merchantId, quick(t.email.id), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      expect(await message(made.campaignId, ok.id)).toMatchObject({ status: "queued", channel: "email", to_address: ok.email });
      expect(await message(made.campaignId, unconfirmed.id)).toMatchObject({ status: "suppressed", suppressed_reason: "email_unconfirmed" });
      expect(await message(made.campaignId, noConsent.id)).toMatchObject({ status: "suppressed", suppressed_reason: "no_consent" });
      expect(await message(made.campaignId, bounced.id)).toMatchObject({ status: "suppressed", suppressed_reason: "email_bounced" });
      expect(await message(made.campaignId, complained.id)).toMatchObject({ status: "suppressed", suppressed_reason: "email_complained" });
      expect(await message(made.campaignId, noEmail.id)).toMatchObject({ status: "suppressed", suppressed_reason: "no_address" });

      // The result names the unconfirmed guest in the screen's words, apart from "Tidak dikirim" (PM CRM on #673).
      const counts = (await getCampaign(c, menu.merchantId, made.campaignId))!.counts;
      expect(counts).toMatchObject({ queued: 1, unconfirmed: 1, suppressed: 4 });
      const rows = campaignMeterRows("email", counts);
      // The row label is the screen's sentence with its first letter a capital, kept in step (Hermes on #675).
      expect(EMAIL_UNCONFIRMED_ROW).toBe(EMAIL_UNCONFIRMED_SKIP.charAt(0).toUpperCase() + EMAIL_UNCONFIRMED_SKIP.slice(1));
      expect(rows.find((r) => r.key === "unconfirmed")).toEqual({ key: "unconfirmed", label: "Punya email tapi belum dikonfirmasi, tidak dikirimi", value: 1 });
      expect(promoUnconfirmedNote(1)).toBe("1 pelanggan punya email tapi belum dikonfirmasi, tidak dikirimi. Pelanggan mengonfirmasinya sendiri di Poin saya.");
      expect(SUPPRESSED_REASONS.email_unconfirmed).toBe("punya email tapi belum dikonfirmasi");
      // The rest of "Tidak dikirim" by its reason, as the promo screen names them (QA N3 on #673).
      const campaign = (await getCampaign(c, menu.merchantId, made.campaignId))!;
      expect(campaign.refusedBy).toEqual([
        { reason: "email_bounced", n: 1 },
        { reason: "email_complained", n: 1 },
        { reason: "no_address", n: 1 },
        { reason: "no_consent", n: 1 },
      ]);
      expect(refusedLine(campaign.refusedBy)).toBe("Tidak dikirim: 1 alamat email menolak pesan · 1 alamat email menandai kami spam · 1 tanpa nomor atau email · 1 tidak setuju terima promo.");
      // Nobody was emailed to confirm: no confirmation request was made for them.
      expect(await c.selectFrom("crm_email_optins").select("id").where("customer_id", "=", unconfirmed.id).execute()).toHaveLength(0);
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

    it("says when a promo held by the send hours goes, on Kirim pesan and Ringkasan (QA N1 on #673)", () => {
      const night = new Date("2026-10-28T15:00:00Z"); // 22.00 in Jakarta
      const hours = emailSendHours(night, ["Asia/Makassar"], {});
      // Without live WhatsApp the dispatcher reads Jakarta, so the status does too.
      expect(hours).toEqual({ inHours: false, resumeTomorrow: true, resumeAt: "09.00" });
      const waiting = { status: "sent", channel: "email", counts: { queued: 3, sent: 0, delivered: 0, read: 0, failed: 0, expired: 0 } };
      expect(campaignStatus(waiting, true, null, hours)).toEqual({ label: "Menunggu jam kirim", tone: "warn", detail: "Menunggu jam kirim. Mulai besok 09.00." });
      expect(campaignStatus({ ...waiting, counts: { ...waiting.counts, delivered: 2 } }, true, null, hours)).toEqual({ label: "Terkirim 2 dari 5", tone: "accent", detail: "Terkirim 2 dari 5. Sisanya dikirim mulai besok 09.00." });
      expect(campaignStatus(waiting, true, null, emailSendHours(NOW, "Asia/Jakarta", {})).label).toBe("Menunggu dikirim");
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
      // The result in words true for email: taken by the service, accepted by the guest's server, no "Dibaca" (PM CRM on #673).
      const rows = campaignMeterRows("email", campaign.counts);
      expect(rows.map((r) => r.label)).not.toContain("Dibaca");
      expect(rows.find((r) => r.key === "sent")).toEqual({ key: "sent", label: "Terkirim, belum ada kabar diterima", value: 1 });
      expect(rows.find((r) => r.key === "delivered")!.label).toBe("Diterima server email tamu");
      expect(rows.find((r) => r.key === "failed")).toMatchObject({ value: 1 });
      expect(campaignMeterRows("whatsapp", campaign.counts).map((r) => r.label)).toEqual(expect.arrayContaining(["Terkirim", "Sampai", "Dibaca"]));
      // The address is not written to again.
      expect(await promoAudience(c, menu.merchantId, {}, later(8 * DAY), { purpose: "marketing", channel: "email", capDays: 7, holdoutPercent: 0, seed: "s" })).toMatchObject({ audience: 1 });
    });
  });

  describe("the subject of an email promo (PM CRM, 20 Oct; on #673)", () => {
    it("names no reward, discount or gratis in any default subject", () => {
      const promos = MESSAGE_STYLES.filter((style) => style.purpose === "marketing");
      expect(promos.length).toBeGreaterThan(0);
      for (const style of promos) expect(promoSubjectError(style.subject), style.key).toBeNull();
    });

    it("refuses the words in any case or inside a word, and a variable that writes the reward in", () => {
      // Each refusal names the word that was hit, as the rule writes it (#676).
      const named: [string, string][] = [
        ["Diskon 10rb buat {{nama}}", "diskon"], ["Kopi GRATIS hari ini", "gratis"], ["Ada yang berhadiah", "hadiah"], ["Diskonnya nunggu", "diskon"],
        ["Kak {{nama}}, {{hadiah}}", "{{hadiah}}"], ["Pakai {{kode_voucher}}", "{{kode_voucher}}"], ["gra\u200btis", "gratis"], ["Voucher 50rb buat {{nama}}", "voucher"],
        ["Cashback 20%", "cashback"], ["Discount akhir pekan", "discount"], ["Free coffee", "free"], ["Potongan harga 20%", "potongan harga"],
        ["Ada potongan  harga", "potongan harga"], ["FREE!", "free"], ["potongan-harga minggu ini", "potongan harga"], ["Potongan, harga spesial", "potongan harga"],
        ["Potongan 20%", "potongan"], ["Potongan Rp10.000 hari ini", "potongan"], ["Potongan Rp 10.000", "potongan"], ["Potongan: 15 rb", "potongan"],
        ["potongan 50 ribu", "potongan"], ["Potongan 25k", "potongan"], ["Potongan 1 juta", "potongan"], ["Potongan 10.000", "potongan"], ["potongan 1.500.000 hari ini", "potongan"],
      ];
      for (const [subject, word] of named) {
        expect(promoSubjectWord(subject), subject).toBe(word);
        expect(promoSubjectError(subject), subject).toBe(`Subjek menyebut '${word}'. Ganti kata itu.`);
      }
      expect(promoSubjectError("Ada kabar baru dari {{cabang}}")).toBeNull();
      // "potongan" alone and "free" inside a name are not the reward (Hermes on #675).
      for (const subject of ["Potongan ayam kampung", "Kabar dari Freeport", "Menu baru: freezer pop", "Potongan 10 potong ayam", "Potongan 2 kue untuk berdua"]) expect(promoSubjectError(subject), subject).toBeNull();
      // One linking word before the amount still names the reward (Hermes on #675).
      for (const subject of ["Potongan untuk 20%", "Potongan sebesar Rp 10.000", "potongan hingga 50rb", "Potongan sampai 1 juta"]) expect(promoSubjectError(subject), subject).toBe(promoSubjectRefusal("potongan"));
      expect(promoSubjectError("Potongan untuk 2 orang")).toBeNull();
      const promo = (subject: string) => styleTextError({ channel: "email", subject, body: "Halo {{nama}}, {{hadiah}}." }, STYLE_VARIABLES.promo, "promo");
      expect(promo("Diskon buat {{nama}}")).toBe("Subjek menyebut 'diskon'. Ganti kata itu.");
      expect(promo("Kabar buat {{nama}}")).toBeNull();
      // Account messages are not promos: the rule is the promo subject's.
      expect(styleTextError({ channel: "email", subject: "Hadiah level baru", body: "Halo {{nama}}." }, STYLE_VARIABLES.tier_upgraded, "tier_upgraded")).toBeNull();
    });

    it("is refused when an owner saves it, in Isi pesan and in the campaign form's text", async () => {
      const menu = await seedMerchant(db, "subjek-simpan");
      const key = promoStyleKey("everyone", "santai");
      await expect(saveStyleText(c, menu.merchantId, { key, channel: "email", subject: "Gratis kopi, {{nama}}", body: "Halo {{nama}}, {{hadiah}}." }, { provider: "openwa", now: NOW })).rejects.toThrow("Subjek menyebut 'gratis'. Ganti kata itu.");
      await expect(
        saveTemplate(c, menu.merchantId, null, { name: "Promo", channel: "email", purpose: "marketing", subject: "Diskon akhir pekan", body: "Halo {{nama}}.", providerTemplateName: null }),
      ).rejects.toThrow("Subjek menyebut 'diskon'. Ganti kata itu.");
      // An account email may say it.
      await expect(saveTemplate(c, menu.merchantId, null, { name: "Akun", channel: "email", purpose: "transactional", subject: "Hadiah level baru", body: "Halo {{nama}}.", providerTemplateName: null })).resolves.toBeTruthy();
    });

    it("never goes out with the words: a text saved before the rule is sent under a neutral subject", async () => {
      const menu = await seedMerchant(db, "subjek-kirim");
      const t = await templates(menu);
      const g = await guest(menu);
      // Saved before the rule existed, past the editor's check.
      await c.updateTable("crm_message_templates").set({ subject: "Gratis kopi buat {{nama}}", body_edited_at: NOW }).where("id", "=", t.email.id).execute();
      const template = { ...t.email, subject: "Gratis kopi buat {{nama}}" };
      await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId: g.id, template, dedupeKey: "subjek-lama", now: NOW }));
      const sender = new Capture();
      await dispatchDueMessages(c, sender, NOW, 100, { env });
      const sent = sender.sent.filter((m) => m.to === g.email);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.subject).toBe("Kabar dari kami");
      // What went out is what the row says (Hermes on #675).
      const row = (key: string) => c.selectFrom("crm_messages").select(["subject", "subject_replaced_from"]).where("dedupe_key", "=", key).executeTakeFirstOrThrow();
      expect(await row("subjek-lama")).toEqual({ subject: "Kabar dari kami", subject_replaced_from: expect.stringContaining("Gratis kopi buat") });

      // A sender name with one of the words gets the plain subject: the rule holds for the whole line.
      const g2 = await guest(menu);
      await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId: g2.id, template, dedupeKey: "subjek-nama", now: NOW }));
      const named = new Capture();
      await dispatchDueMessages(c, named, NOW, 100, { env, sender: async () => ({ names: { fallback: "Toko Diskon Jaya", byStore: {} }, stores: {}, firstStoreId: null }) });
      expect(named.sent.find((m) => m.to === g2.email)!.subject).toBe(NEUTRAL_PROMO_SUBJECT);
      expect(await row("subjek-nama")).toEqual({ subject: NEUTRAL_PROMO_SUBJECT, subject_replaced_from: expect.stringContaining("Gratis kopi buat") });
    });

    it("says in the promo's result that the subject was replaced, and by which word (#676)", async () => {
      const menu = await seedMerchant(db, "subjek-hasil");
      const t = await templates(menu);
      const g = await guest(menu);
      await c.updateTable("crm_message_templates").set({ subject: "Gratis kopi buat {{nama}}", body_edited_at: NOW }).where("id", "=", t.email.id).execute();
      const made = await createQuickPromo(c, menu.merchantId, quick(t.email.id), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      // Nothing is said before the send: the subject has not been replaced yet.
      expect((await getCampaign(c, menu.merchantId, made.campaignId))!.subjectReplaced).toEqual([]);
      const sender = new Capture();
      await dispatchDueMessages(c, sender, later(60_000), 100, { env });
      expect(sender.sent.find((m) => m.to === g.email)!.subject).toBe("Kabar dari kami");
      const campaign = (await getCampaign(c, menu.merchantId, made.campaignId))!;
      expect(campaign.subjectReplaced).toEqual([{ subject: "Kabar dari kami", word: "gratis", words: ["gratis"], bySender: false }]);
      expect(subjectReplacedNotes(campaign.subjectReplaced)).toEqual(["Subjek diganti jadi 'Kabar dari kami' karena menyebut 'gratis'."]);

      // A clean subject that a sender name with a word turns into the plain one blames the name, not the subject.
      const named = await seedMerchant(db, "subjek-hasil-nama");
      const nt = await templates(named);
      const gn = await guest(named);
      await c.updateTable("crm_message_templates").set({ subject: "Kabar dari Toko Diskon Jaya", body_edited_at: NOW }).where("id", "=", nt.email.id).execute();
      const byName = await createQuickPromo(c, named.merchantId, quick(nt.email.id), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      const cap = new Capture();
      await dispatchDueMessages(c, cap, later(60_000), 100, { env, sender: async () => ({ names: { fallback: "Toko Diskon Jaya", byStore: {} }, stores: {}, firstStoreId: null }) });
      expect(cap.sent.find((m) => m.to === gn.email)!.subject).toBe(NEUTRAL_PROMO_SUBJECT);
      // The row keeps the sender's name behind the mark, not the queued subject (Hermes on #680).
      const stored = await c.selectFrom("crm_messages").select("subject_replaced_from").where("campaign_id", "=", byName.campaignId).where("customer_id", "=", gn.id).executeTakeFirstOrThrow();
      expect(stored.subject_replaced_from).toBe("pengirim: Toko Diskon Jaya");
      const byNameCampaign = (await getCampaign(c, named.merchantId, byName.campaignId))!;
      expect(byNameCampaign.subjectReplaced).toEqual([{ subject: NEUTRAL_PROMO_SUBJECT, word: "diskon", words: ["diskon"], bySender: true }]);
      expect(subjectReplacedNotes(byNameCampaign.subjectReplaced)).toEqual(["Subjek diganti jadi 'Kabar terbaru untuk Anda' karena nama pengirim menyebut 'diskon'."]);

      // The subject names a word itself and the sender's name has another: the row keeps the subject as queued
      // and the note names only the subject's own word (Hermes on #693).
      const both = await seedMerchant(db, "subjek-hasil-kedua");
      const bt = await templates(both);
      const gb = await guest(both);
      await c.updateTable("crm_message_templates").set({ subject: "Gratis kopi di {{cabang}}", body_edited_at: NOW }).where("id", "=", bt.email.id).execute();
      const bothMade = await createQuickPromo(c, both.merchantId, quick(bt.email.id), known, null, NOW, null);
      // The sender's name is known when the promo is queued, as in the app.
      await runDueCampaigns(c, later(60_000), async () => ({ fallback: "Toko Diskon Jaya", byStore: {} }));
      await dispatchDueMessages(c, new Capture(), later(60_000), 100, { env, sender: async () => ({ names: { fallback: "Toko Diskon Jaya", byStore: {} }, stores: {}, firstStoreId: null }) });
      const bothStored = await c.selectFrom("crm_messages").select("subject_replaced_from").where("campaign_id", "=", bothMade.campaignId).where("customer_id", "=", gb.id).executeTakeFirstOrThrow();
      expect(bothStored.subject_replaced_from).toBe("Gratis kopi di Toko Diskon Jaya");
      expect((await getCampaign(c, both.merchantId, bothMade.campaignId))!.subjectReplaced).toEqual([{ subject: NEUTRAL_PROMO_SUBJECT, word: "gratis", words: ["gratis"], bySender: false }]);

      // Guests of two branches queue with different {{cabang}} in their variables; the one subject that went
      // out is noted once, not once per branch (the notes are few).
      const multi = await seedMerchant(db, "subjek-hasil-cabang");
      const mt = await templates(multi);
      await c.updateTable("crm_message_templates").set({ subject: "Gratis kopi", body: "Halo {{nama}}, kabar dari {{cabang}}.", body_edited_at: NOW }).where("id", "=", mt.email.id).execute();
      for (const storeIndex of [0, 0, 0, 1]) await guest(multi, { storeIndex });
      const multiMade = await createQuickPromo(c, multi.merchantId, quick(mt.email.id), known, null, NOW, null);
      const branchNames = { fallback: "Kedai", byStore: { [multi.storeIds[0]]: "Cabang A", [multi.storeIds[1]]: "Cabang B" } };
      await runDueCampaigns(c, later(60_000), async () => branchNames);
      expect(await c.selectFrom("crm_messages").select(sql<string>`variables->>'cabang'`.as("cabang")).distinct().where("campaign_id", "=", multiMade.campaignId).orderBy("cabang").execute()).toEqual([{ cabang: "Cabang A" }, { cabang: "Cabang B" }]);
      await dispatchDueMessages(c, new Capture(), later(60_000), 100, { env, sender: async () => ({ names: branchNames, stores: {}, firstStoreId: null }) });
      expect((await getCampaign(c, multi.merchantId, multiMade.campaignId))!.subjectReplaced).toEqual([{ subject: "Kabar dari Kedai", word: "gratis", words: ["gratis"], bySender: false }]);

      // A promo whose subject went out as written says nothing (the reverse case).
      const clean = await seedMerchant(db, "subjek-hasil-bersih");
      const ct = await templates(clean);
      await guest(clean);
      const own = await createQuickPromo(c, clean.merchantId, quick(ct.email.id), known, null, NOW, null);
      await runDueCampaigns(c, later(60_000));
      await dispatchDueMessages(c, new Capture(), later(60_000), 100, { env });
      expect((await getCampaign(c, clean.merchantId, own.campaignId))!.subjectReplaced).toEqual([]);
      expect(await c.selectFrom("crm_messages").select("id").where("campaign_id", "=", own.campaignId).where("subject_replaced_from", "is not", null).execute()).toHaveLength(0);
    });
  });

  describe("the guest's branch for an email promo's hours (Hermes on #673)", () => {
    it("reads the branch zones once per merchant and the guests' stores in the claim, not once per message", async () => {
      const menu = await seedMerchant(db, "zona-sekali");
      const t = await templates(menu);
      const guests = [await guest(menu), await guest(menu), await guest(menu), await guest(menu)];
      // 19.30 in Jakarta is inside the hours, 20.30 in Makassar is not: the branch decides.
      const at = new Date("2026-10-28T12:30:00Z");
      for (const g of guests) await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId: g.id, template: t.email, dedupeKey: `zona-${g.id}`, now: at }));
      const timeZones = vi.fn(async () => ({ byStore: { [menu.storeIds[0]!]: "Asia/Makassar" }, firstStoreId: menu.storeIds[0]! }));
      const guard: WhatsAppGuard = { config: waGuardConfig({}), senderKey: `zona-${randomUUID()}`, timeZones };
      const reads = new OrdersReads();
      const counted = crmDb(db.withPlugin(reads));
      const emailOnly: MessageSender = { channels: ["email"], send: async (m) => ({ providerMessageId: `z-${m.id}` }) };
      const stores = { [menu.storeIds[0]!]: { address: null, phone: null } };
      await dispatchDueMessages(counted, emailOnly, at, 100, { env, whatsAppGuard: guard, sender: async () => ({ names: { fallback: "Kopi", byStore: {} }, stores, firstStoreId: menu.storeIds[0]! }) });
      expect(timeZones).toHaveBeenCalledTimes(1);
      expect(reads.n).toBe(1);
      const rows = await c.selectFrom("crm_messages").select(["status", "send_after", "claimed_at"]).where("dedupe_key", "in", guests.map((g) => `zona-${g.id}`)).execute();
      expect(rows).toEqual(guests.map(() => ({ status: "queued", send_after: new Date("2026-10-29T01:00:00Z"), claimed_at: null })));
    });
  });
});
