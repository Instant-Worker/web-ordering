/**
 * Pesan otomatis by email (#540, ADR-084) against PostgreSQL: the channel the owner picks, the default
 * only a new merchant gets, one message per occasion with WhatsApp first and email only when WhatsApp
 * cannot reach the guest or fails, an email only to a confirmed address with email promo consent, the
 * promo cap across both channels (birthday exempt, account messages not counted), the send hours, the
 * subject rule and the email pause (#678).
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { recordConsent } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { AUTOMATION_SWITCHES, listAutomationSwitches, setAutomationSendBy, switchAutomation } from "@/server/crm/automation-switches";
import { promoSubjectError } from "@/lib/crm/style-text";
import {
  dispatchDueMessages,
  enqueueMessage,
  fire,
  listAutomations,
  runScheduledAutomations,
  saveAutomation,
  saveTemplate,
  sentSubject,
  type AutomationSendBy,
  type AutomationTrigger,
} from "@/server/crm/messaging";
import { automationStyleKey, ensureStyleTemplate, findStyle, promoStyleKey, saveStyleText } from "@/server/crm/styles";
import { saveVoucherProgram } from "@/server/crm/vouchers";
import { waGuardConfig } from "@/server/crm/wa-guard";
import type { WhatsAppGuard } from "@/server/crm/wa-sender-state";
import { ProviderError, type MessageSender, type OutgoingMessage } from "@/server/crm/sender";
import type { EmailSender } from "@/server/crm/contracts";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-10-28T03:00:00Z"); // 10.00 in Jakarta, inside the send hours
const NIGHT = new Date("2026-10-28T15:00:00Z"); // 22.00 in Jakarta
const DAY = 86_400_000;
const env = { CRM_UNSUBSCRIBE_SECRET: "a".repeat(40), SITE_URL: "https://servana.example.id" };

/** Records what it sends; WhatsApp can be told to refuse for good. */
class Capture implements MessageSender {
  readonly channels = ["email", "whatsapp"] as const;
  readonly sent: OutgoingMessage[] = [];
  whatsappFails = false;
  async send(message: OutgoingMessage) {
    if (message.channel === "whatsapp" && this.whatsappFails) throw new ProviderError("nomor tidak terdaftar di WhatsApp", false);
    this.sent.push(message);
    return { providerMessageId: `cap-${message.id}` };
  }
}

describe("automatic email subjects (#540)", () => {
  it("every default subject of an automatic message, as it goes out, passes the promo subject rule", () => {
    // The dispatcher checks the subject as rendered at queueing (`outgoingPromoSubject`); {{berlaku_sampai}}
    // is a date there, not a voucher's.
    const sample = { nama: "Rani", cabang: "Kedai Uji", poin_hangus: "120", berlaku_sampai: "30 Okt 2026", tier: "Gold" };
    const keys = AUTOMATION_SWITCHES.flatMap((s) => (["santai", "formal"] as const).map((style) => automationStyleKey(s.trigger, style)));
    for (const key of keys) expect([key, promoSubjectError(sentSubject(findStyle(key)!.subject, sample))]).toEqual([key, null]);
  });
});

describe.skipIf(!testDatabaseUrl)("pesan otomatis by email (#540, ADR-084)", () => {
  let db: Kysely<DB>;
  let c: CrmDb;
  let seq = 0;

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
  });
  afterAll(async () => db?.destroy());

  const lookup = (menu: Menu) => async (): Promise<EmailSender> => ({
    names: { fallback: "Kedai Uji", byStore: {} },
    stores: { [menu.storeIds[0]]: { address: "Jl. Uji 1", phone: "021-1" } },
    firstStoreId: menu.storeIds[0],
  });

  /** A guest who last ordered 40 days ago, with a number and an email; each permission as asked. */
  async function guest(menu: Menu, opts: { whatsapp?: boolean; email?: boolean; confirmed?: boolean; phone?: boolean } = {}) {
    const n = ++seq;
    const at = new Date(NOW.getTime() - 40 * DAY);
    const r = await applyOrderSnapshot(
      c,
      orderSnapshot(menu, {
        phone: opts.phone === false ? null : `0816${String(n).padStart(8, "0")}`,
        email: `otomatis${n}@contoh.test`,
        name: `Tamu ${n}`,
        lines: [{ dish: "Kopi Susu" }],
        at,
      }),
      at,
      { rewardOnSale: ALWAYS_ON_SALE },
    );
    const id = r.customerId!;
    if (opts.confirmed !== false) await c.updateTable("crm_identities").set({ verified_at: new Date(NOW.getTime() - 20 * DAY) }).where("customer_id", "=", id).where("kind", "=", "email").execute();
    if (opts.email !== false) await recordConsent(c, menu.merchantId, id, "email", true, "email_confirm", null, new Date(NOW.getTime() - 20 * DAY));
    if (opts.whatsapp !== false && opts.phone !== false) await recordConsent(c, menu.merchantId, id, "whatsapp", true, "checkout", null, new Date(NOW.getTime() - 20 * DAY));
    return id;
  }

  /** The merchant's switch for `trigger`, on, going by `sendBy`. */
  async function automation(menu: Menu, trigger: AutomationTrigger, sendBy: AutomationSendBy) {
    await setAutomationSendBy(c, menu.merchantId, trigger, sendBy);
    await switchAutomation(c, menu.merchantId, trigger, true);
    return (await listAutomations(c, menu.merchantId, true)).find((a) => a.trigger === trigger)!;
  }

  /** What the sender took for this guest; other tests' guests share the queue. */
  const sentTo = async (sender: Capture, customerId: string) => {
    const ids = new Set((await messages(customerId)).map((m) => m.id));
    return sender.sent.filter((m) => ids.has(m.id));
  };

  const messages = (customerId: string) =>
    c
      .selectFrom("crm_messages")
      .select(["id", "channel", "status", "suppressed_reason", "dedupe_key", "subject", "purpose", "send_after", "claimed_at"])
      .where("customer_id", "=", customerId)
      .where("automation_id", "is not", null)
      .orderBy("created_at")
      .orderBy("channel", "desc")
      .execute();

  describe("the channel the owner picks", () => {
    it("starts a new merchant on WhatsApp then email, and keeps a merchant from before #540 on WhatsApp", async () => {
      const fresh = await seedMerchant(db, "otomatis-baru");
      const old = await seedMerchant(db, "otomatis-lama");
      // What migration 0105 writes for every merchant that existed when it ran (replayed on real rows below).
      await c.insertInto("crm_automation_defaults").values({ merchant_id: old.merchantId, send_by: "whatsapp" }).execute();
      expect((await listAutomationSwitches(c, fresh.merchantId)).every((s) => s.sendBy === "whatsapp_then_email")).toBe(true);
      expect((await listAutomationSwitches(c, old.merchantId)).every((s) => s.sendBy === "whatsapp")).toBe(true);
      await switchAutomation(c, fresh.merchantId, "birthday", true);
      await switchAutomation(c, old.merchantId, "birthday", true);
      expect((await listAutomations(c, fresh.merchantId)).map((a) => a.sendBy)).toEqual(["whatsapp_then_email"]);
      expect((await listAutomations(c, old.merchantId)).map((a) => a.sendBy)).toEqual(["whatsapp"]);
    });

    it("migration 0105 moves an email-text automation to email and keeps a merchant from before it on WhatsApp (Hermes on #685)", async () => {
      // The migration's two data statements, as written, on a merchant and an automation that exist first.
      const statements = readFileSync("db/migrations/0105_crm_automation_send_by.sql", "utf8")
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n")
        .split(";")
        .map((s) => s.trim())
        .filter((s) => /^(UPDATE|INSERT)\b/.test(s));
      expect(statements).toHaveLength(2);
      const menu = await seedMerchant(db, "otomatis-migrasi");
      const own = await saveTemplate(c, menu.merchantId, null, { name: "Kabar", channel: "email", purpose: "transactional", subject: "Kabar poin", body: "Halo {{nama}}." });
      const automation = await saveAutomation(c, menu.merchantId, null, { name: "Kabar", trigger: "tier_upgraded", days: 0, templateId: own, voucherProgramId: null, cooldownDays: 0, isActive: true });
      const rollback = new Error("rollback");
      await expect(
        db.transaction().execute(async (trx) => {
          // As the row was before 0105: every automation on WhatsApp, and no defaults yet.
          await trx.updateTable("crm_automations").set({ send_by: "whatsapp" }).where("id", "=", automation).execute();
          await trx.deleteFrom("crm_automation_defaults").execute();
          for (const statement of statements) await sql.raw(statement).execute(trx);
          const row = await trx.selectFrom("crm_automations").select("send_by").where("id", "=", automation).executeTakeFirstOrThrow();
          expect(row.send_by).toBe("email");
          const defaults = await trx.selectFrom("crm_automation_defaults").select("send_by").where("merchant_id", "=", menu.merchantId).executeTakeFirst();
          expect(defaults?.send_by).toBe("whatsapp");
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      // The defaults row belongs to a real merchant: one for no merchant is refused.
      await expect(db.insertInto("crm_automation_defaults").values({ merchant_id: randomUUID(), send_by: "whatsapp" }).execute()).rejects.toThrow(/foreign key/);
    });

    it("keeps a pick made before the switch is on, and changes every automation of that kind in one tap", async () => {
      const menu = await seedMerchant(db, "otomatis-pilih");
      await setAutomationSendBy(c, menu.merchantId, "inactive", "email");
      expect((await listAutomationSwitches(c, menu.merchantId)).find((s) => s.trigger === "inactive")).toMatchObject({ on: false, sendBy: "email" });
      await switchAutomation(c, menu.merchantId, "inactive", true);
      expect((await listAutomationSwitches(c, menu.merchantId)).find((s) => s.trigger === "inactive")).toMatchObject({ on: true, sendBy: "email" });
      await setAutomationSendBy(c, menu.merchantId, "inactive", "whatsapp");
      expect((await listAutomations(c, menu.merchantId)).filter((a) => a.trigger === "inactive").map((a) => a.sendBy)).toEqual(["whatsapp"]);
      await expect(setAutomationSendBy(c, menu.merchantId, "inactive", "sms")).rejects.toThrow("Pilihan kanal tidak dikenal.");
    });

    it("refuses another channel for a text of the owner's own, which exists on one channel only", async () => {
      const menu = await seedMerchant(db, "otomatis-sendiri");
      const own = await saveTemplate(c, menu.merchantId, null, { name: "Kangen", channel: "whatsapp", purpose: "marketing", subject: null, body: "Halo {{nama}}, kangen nih." });
      await saveAutomation(c, menu.merchantId, null, { name: "Kangen", trigger: "inactive", days: 30, templateId: own, voucherProgramId: null, cooldownDays: 60, isActive: true });
      expect((await listAutomations(c, menu.merchantId)).map((a) => a.sendBy)).toEqual(["whatsapp"]);
      expect((await listAutomationSwitches(c, menu.merchantId)).find((s) => s.trigger === "inactive")!.canChooseChannel).toBe(false);
      await expect(setAutomationSendBy(c, menu.merchantId, "inactive", "whatsapp_then_email")).rejects.toThrow("hanya ada untuk satu kanal");
    });

    it("gives Studio the email text the guest gets: the style's default, the owner's edited one, none for a WhatsApp-only text", async () => {
      const menu = await seedMerchant(db, "otomatis-pratinjau");
      const key = automationStyleKey("birthday", "santai");
      const birthday = async () => (await listAutomationSwitches(c, menu.merchantId)).find((s) => s.trigger === "birthday")!;
      expect((await birthday()).email).toEqual({ subject: findStyle(key)!.subject, body: findStyle(key)!.body });
      await switchAutomation(c, menu.merchantId, "birthday", true);
      expect((await birthday()).email).toEqual({ subject: findStyle(key)!.subject, body: findStyle(key)!.body });
      await saveStyleText(c, menu.merchantId, { key, channel: "email", subject: "Selamat ulang tahun, {{nama}}", body: "Selamat ulang tahun dari kami, {{nama}}." }, { provider: "openwa" });
      expect((await birthday()).email).toEqual({ subject: "Selamat ulang tahun, {{nama}}", body: "Selamat ulang tahun dari kami, {{nama}}." });
      const own = await saveTemplate(c, menu.merchantId, null, { name: "Kangen", channel: "whatsapp", purpose: "marketing", subject: null, body: "Halo {{nama}}, kangen nih." });
      await saveAutomation(c, menu.merchantId, null, { name: "Kangen", trigger: "inactive", days: 30, templateId: own, voucherProgramId: null, cooldownDays: 60, isActive: true });
      expect((await listAutomationSwitches(c, menu.merchantId)).find((s) => s.trigger === "inactive")!.email).toBeNull();
    });
  });

  describe("one message per occasion, WhatsApp first", () => {
    it("sends WhatsApp only to a guest WhatsApp can reach, once, however often the tick runs", async () => {
      const menu = await seedMerchant(db, "otomatis-wa-dulu");
      const id = await guest(menu);
      await automation(menu, "inactive", "whatsapp_then_email");
      expect(await runScheduledAutomations(c, NOW)).toBe(1);
      expect(await runScheduledAutomations(c, NOW)).toBe(0);
      expect(await runScheduledAutomations(c, new Date(NOW.getTime() + DAY))).toBe(0);
      expect((await messages(id)).map((m) => [m.channel, m.status])).toEqual([["whatsapp", "queued"]]);
    });

    it("sends the email instead when the guest gave WhatsApp no promo consent or has no number, once", async () => {
      const menu = await seedMerchant(db, "otomatis-email-ganti");
      const noWhatsApp = await guest(menu, { whatsapp: false });
      const noNumber = await guest(menu, { phone: false });
      const a = await automation(menu, "inactive", "whatsapp_then_email");
      expect(await runScheduledAutomations(c, NOW)).toBe(2);
      expect(await runScheduledAutomations(c, NOW)).toBe(0);
      const rows = await messages(noWhatsApp);
      expect(rows.map((m) => [m.channel, m.status, m.suppressed_reason])).toEqual([
        ["whatsapp", "suppressed", "no_consent"],
        ["email", "queued", null],
      ]);
      expect(rows[1].dedupe_key).toBe(`${rows[0].dedupe_key}:email`);
      expect((await messages(noNumber)).map((m) => [m.channel, m.status, m.suppressed_reason])).toEqual([
        ["whatsapp", "suppressed", "no_address"],
        ["email", "queued", null],
      ]);
      // fire() itself is idempotent per occasion too, on either key, with no cooldown in the way.
      await c.updateTable("crm_automations").set({ cooldown_days: 0 }).where("id", "=", a.id).execute();
      const key = rows[0].dedupe_key.split(":").slice(3).join(":");
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, { ...a, cooldownDays: 0 }, noWhatsApp, key, NOW))).toBe("duplicate");
      expect(await messages(noWhatsApp)).toHaveLength(2);
    });

    it("sends the account message by email when the number was never proven, and not twice once it is", async () => {
      const menu = await seedMerchant(db, "otomatis-belum-terbukti");
      const id = await guest(menu);
      const a = await automation(menu, "first_order", "whatsapp_then_email");
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, a, id, "first", NOW))).toBe("queued");
      expect((await messages(id)).map((m) => [m.channel, m.status, m.purpose])).toEqual([["email", "queued", "transactional"]]);
      await c.updateTable("crm_identities").set({ verified_at: NOW }).where("customer_id", "=", id).where("kind", "=", "phone").execute();
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, a, id, "first", NOW))).toBe("duplicate");
      expect(await messages(id)).toHaveLength(1);
    });

    it("sends the email once when WhatsApp gives up at send, and voids the WhatsApp message's voucher", async () => {
      const menu = await seedMerchant(db, "otomatis-wa-gagal");
      const id = await guest(menu);
      const a = await automation(menu, "birthday", "whatsapp_then_email");
      const program = await saveVoucherProgram(c, menu.merchantId, null, {
        name: "Ulang tahun",
        discountType: "amount",
        value: 15_000,
        maxDiscount: null,
        minSpend: 0,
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
      await c.updateTable("crm_automations").set({ voucher_program_id: program }).where("id", "=", a.id).execute();
      await c.updateTable("crm_customers").set({ birth_date: "1990-10-28" }).where("id", "=", id).execute();
      expect(await runScheduledAutomations(c, NOW)).toBe(1);
      const sender = new Capture();
      sender.whatsappFails = true;
      await dispatchDueMessages(c, sender, NOW, 100, { env, sender: lookup(menu) });
      expect((await messages(id)).map((m) => [m.channel, m.status])).toEqual([
        ["whatsapp", "failed"],
        ["email", "queued"],
      ]);
      await dispatchDueMessages(c, sender, NOW, 100, { env, sender: lookup(menu) });
      await dispatchDueMessages(c, sender, NOW, 100, { env, sender: lookup(menu) });
      expect(await runScheduledAutomations(c, NOW)).toBe(0);
      expect((await messages(id)).map((m) => [m.channel, m.status])).toEqual([
        ["whatsapp", "failed"],
        ["email", "sent"],
      ]);
      expect((await sentTo(sender, id)).map((m) => m.channel)).toEqual(["email"]);
      // The failed WhatsApp message's code is withdrawn; the email carries a live one of its own.
      const vouchers = await c
        .selectFrom("crm_messages as m")
        .innerJoin("crm_vouchers as v", "v.id", "m.voucher_id")
        .select(["m.channel", "v.status"])
        .where("m.customer_id", "=", id)
        .orderBy("m.channel", "desc")
        .execute();
      expect(vouchers).toEqual([
        { channel: "whatsapp", status: "void" },
        { channel: "email", status: "active" },
      ]);
    });

    it("sends the email when the guest withdraws WhatsApp promo consent while the WhatsApp message waits", async () => {
      const menu = await seedMerchant(db, "otomatis-wa-tarik");
      const id = await guest(menu);
      await automation(menu, "inactive", "whatsapp_then_email");
      await runScheduledAutomations(c, NOW);
      await recordConsent(c, menu.merchantId, id, "whatsapp", false, "studio", null, NOW);
      await dispatchDueMessages(c, new Capture(), NOW, 100, { env, sender: lookup(menu) });
      expect((await messages(id)).map((m) => [m.channel, m.status, m.suppressed_reason])).toEqual([
        ["whatsapp", "suppressed", "no_consent"],
        ["email", "queued", null],
      ]);
    });

    // #686 (QA smoke of #685): with OpenWA live, the number's promo turn passes a row whose consent was
    // withdrawn, so dispatch never saw it and it stayed queued for good, with no email.
    it("with OpenWA live, closes a WhatsApp promo whose consent was withdrawn and sends its email once, never the WhatsApp", async () => {
      const menu = await seedMerchant(db, "otomatis-wa-tarik-live");
      const id = await guest(menu);
      await automation(menu, "inactive", "whatsapp_then_email");
      await runScheduledAutomations(c, NOW);
      await recordConsent(c, menu.merchantId, id, "whatsapp", false, "studio", null, NOW);
      const live: WhatsAppGuard = { config: waGuardConfig({}), senderKey: `uji-${randomUUID()}`, random: () => 0.5 };
      const sender = new Capture();
      for (let i = 0; i < 3; i++) await dispatchDueMessages(c, sender, new Date(NOW.getTime() + i * 120_000), 100, { env, sender: lookup(menu), whatsAppGuard: live });
      expect((await messages(id)).map((m) => [m.channel, m.status, m.suppressed_reason])).toEqual([
        ["whatsapp", "suppressed", "no_consent"],
        ["email", "sent", null],
      ]);
      expect((await sentTo(sender, id)).map((m) => m.channel)).toEqual(["email"]);
    });

    it("with OpenWA live, closes a withdrawn WhatsApp-only promo as no_consent instead of leaving it queued", async () => {
      const menu = await seedMerchant(db, "otomatis-wa-tarik-live-saja");
      const id = await guest(menu);
      await automation(menu, "inactive", "whatsapp");
      await runScheduledAutomations(c, NOW);
      await recordConsent(c, menu.merchantId, id, "whatsapp", false, "studio", null, NOW);
      const live: WhatsAppGuard = { config: waGuardConfig({}), senderKey: `uji-${randomUUID()}`, random: () => 0.5 };
      const sender = new Capture();
      await dispatchDueMessages(c, sender, NOW, 100, { env, sender: lookup(menu), whatsAppGuard: live });
      expect((await messages(id)).map((m) => [m.channel, m.status, m.suppressed_reason])).toEqual([["whatsapp", "suppressed", "no_consent"]]);
      expect(await sentTo(sender, id)).toEqual([]);
    });

    it("with OpenWA live, leaves a claimed WhatsApp promo alone: it may already have reached WhatsApp (Hermes on #685)", async () => {
      const menu = await seedMerchant(db, "otomatis-wa-tarik-klaim");
      const id = await guest(menu);
      await automation(menu, "inactive", "whatsapp_then_email");
      await runScheduledAutomations(c, NOW);
      await c.updateTable("crm_messages").set({ claimed_at: new Date(NOW.getTime() - 60_000) }).where("customer_id", "=", id).execute();
      await recordConsent(c, menu.merchantId, id, "whatsapp", false, "studio", null, NOW);
      const live: WhatsAppGuard = { config: waGuardConfig({}), senderKey: `uji-${randomUUID()}`, random: () => 0.5 };
      const sender = new Capture();
      await dispatchDueMessages(c, sender, NOW, 100, { env, sender: lookup(menu), whatsAppGuard: live });
      expect((await messages(id)).map((m) => [m.channel, m.status, m.suppressed_reason])).toEqual([["whatsapp", "queued", null]]);
      expect(await sentTo(sender, id)).toEqual([]);
    });

    it("sends nothing by email when the automation goes by WhatsApp only", async () => {
      const menu = await seedMerchant(db, "otomatis-wa-saja");
      const id = await guest(menu, { whatsapp: false });
      await automation(menu, "inactive", "whatsapp");
      await runScheduledAutomations(c, NOW);
      expect((await messages(id)).map((m) => [m.channel, m.status, m.suppressed_reason])).toEqual([["whatsapp", "suppressed", "no_consent"]]);
    });
  });

  describe("an email only with permission", () => {
    it("holds the email for an unconfirmed address or no email promo consent, and holds account messages the same way", async () => {
      const menu = await seedMerchant(db, "otomatis-izin");
      const unconfirmed = await guest(menu, { confirmed: false });
      const noConsent = await guest(menu, { email: false });
      const welcome = await automation(menu, "first_order", "email");
      await automation(menu, "inactive", "email");
      await runScheduledAutomations(c, NOW);
      expect((await messages(unconfirmed)).map((m) => [m.channel, m.suppressed_reason])).toEqual([["email", "email_unconfirmed"]]);
      expect((await messages(noConsent)).map((m) => [m.channel, m.suppressed_reason])).toEqual([["email", "no_consent"]]);
      // The thank-you is an account message, still held to a confirmed address with consent by email.
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, welcome, unconfirmed, "first", NOW))).toBe("suppressed");
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, welcome, noConsent, "first", NOW))).toBe("suppressed");
    });

    it("holds a queued email when the guest withdraws email promo consent before it goes", async () => {
      const menu = await seedMerchant(db, "otomatis-tarik");
      const id = await guest(menu);
      await automation(menu, "inactive", "email");
      await runScheduledAutomations(c, NOW);
      await recordConsent(c, menu.merchantId, id, "email", false, "unsubscribe", null, NOW);
      const sender = new Capture();
      await dispatchDueMessages(c, sender, NOW, 100, { env, sender: lookup(menu) });
      expect((await messages(id)).map((m) => [m.status, m.suppressed_reason])).toEqual([["suppressed", "no_consent"]]);
      expect(await sentTo(sender, id)).toEqual([]);
    });
  });

  describe("the promo cap across channels", () => {
    it("holds a win-back email after a WhatsApp promo within 7 days, and does not fall back to email when WhatsApp is held by the cap", async () => {
      const menu = await seedMerchant(db, "otomatis-batas");
      const byEmail = await guest(menu);
      const fallback = await guest(menu);
      const promo = await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("everyone", "santai"), "whatsapp");
      for (const id of [byEmail, fallback]) {
        await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId: id, template: promo, dedupeKey: `dulu-${randomUUID()}`, now: new Date(NOW.getTime() - 3 * DAY) }));
      }
      await c.updateTable("crm_messages").set({ status: "sent" }).where("merchant_id", "=", menu.merchantId).execute();
      const email = await automation(menu, "inactive", "email");
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, email, byEmail, "lapse:x", NOW))).toBe("suppressed");
      expect((await messages(byEmail)).map((m) => [m.channel, m.suppressed_reason])).toEqual([["email", "promo_cap"]]);
      await setAutomationSendBy(c, menu.merchantId, "inactive", "whatsapp_then_email");
      const both = (await listAutomations(c, menu.merchantId, true)).find((a) => a.trigger === "inactive")!;
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, both, fallback, "lapse:x", NOW))).toBe("suppressed");
      expect((await messages(fallback)).map((m) => [m.channel, m.suppressed_reason])).toEqual([["whatsapp", "promo_cap"]]);
    });

    it("counts a win-back email against a later WhatsApp promo, but not the birthday greeting or an account email", async () => {
      const menu = await seedMerchant(db, "otomatis-batas-balik");
      const id = await guest(menu, { whatsapp: false });
      const winback = await automation(menu, "inactive", "email");
      const birthday = await automation(menu, "birthday", "email");
      const welcome = await automation(menu, "first_order", "email");
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, welcome, id, "first", NOW))).toBe("queued");
      // An account email is not a promo: the win-back still goes.
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, winback, id, "lapse:x", NOW))).toBe("queued");
      // The greeting is exempt from the cap.
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, birthday, id, "2026", NOW))).toBe("queued");
      await recordConsent(c, menu.merchantId, id, "whatsapp", true, "checkout", null, NOW);
      const promo = await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("everyone", "santai"), "whatsapp");
      const outcome = await inTransaction(c, (trx) => enqueueMessage(trx, { merchantId: menu.merchantId, customerId: id, template: promo, dedupeKey: "promo-wa", now: new Date(NOW.getTime() + DAY) }));
      expect(outcome).toBe("suppressed");
      expect(await c.selectFrom("crm_messages").select("suppressed_reason").where("dedupe_key", "=", "promo-wa").executeTakeFirst()).toEqual({ suppressed_reason: "promo_cap" });
    });
  });

  describe("at send", () => {
    it("keeps automatic emails, account ones too, to 09.00 to 20.00 in the branch's time", async () => {
      const menu = await seedMerchant(db, "otomatis-jam");
      const id = await guest(menu);
      const welcome = await automation(menu, "first_order", "email");
      await inTransaction(c, (trx) => fire(trx, menu.merchantId, welcome, id, "first", NIGHT));
      const sender = new Capture();
      await dispatchDueMessages(c, sender, NIGHT, 100, { env, sender: lookup(menu) });
      expect(await sentTo(sender, id)).toEqual([]);
      const [row] = await messages(id);
      expect(row).toMatchObject({ status: "queued", claimed_at: null, send_after: new Date("2026-10-29T02:00:00Z") });
      await dispatchDueMessages(c, sender, new Date("2026-10-29T02:00:00Z"), 100, { env, sender: lookup(menu) });
      expect(await sentTo(sender, id)).toHaveLength(1);
    });

    it("sends a subject naming a reward as the neutral one, with the unsubscribe link of a promo", async () => {
      const menu = await seedMerchant(db, "otomatis-subjek");
      const id = await guest(menu);
      await saveStyleText(c, menu.merchantId, { key: automationStyleKey("tier_upgraded", "santai"), channel: "email", subject: "Selamat naik level", body: "Halo {{nama}}, selamat." }, { provider: "openwa", now: NOW });
      const tier = await automation(menu, "tier_upgraded", "email");
      // A subject saved before the rule, or edited in the database, still never goes out naming a reward.
      await c
        .updateTable("crm_message_templates")
        .set({ subject: "Hadiah naik level untuk {{nama}}" })
        .where("merchant_id", "=", menu.merchantId)
        .where("style_key", "=", automationStyleKey("tier_upgraded", "santai"))
        .where("channel", "=", "email")
        .execute();
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, tier, id, "tier:x", NOW))).toBe("queued");
      const sender = new Capture();
      await dispatchDueMessages(c, sender, NOW, 100, { env, sender: lookup(menu) });
      const [mail] = await sentTo(sender, id);
      expect(mail.subject).toBe("Kabar dari Kedai Uji");
      expect(mail.email?.headers["List-Unsubscribe"]).toContain("https://servana.example.id");
    });

    it("leaves automatic emails queued while the merchant's email promos are paused (#678)", async () => {
      const menu = await seedMerchant(db, "otomatis-jeda");
      const id = await guest(menu);
      const winback = await automation(menu, "inactive", "email");
      const promo = await ensureStyleTemplate(c, menu.merchantId, promoStyleKey("everyone", "santai"), "email");
      const sentIds = await db
        .insertInto("crm_messages")
        .values(
          [1, 2, 3].map((i) => ({
            merchant_id: menu.merchantId,
            customer_id: id,
            template_id: promo.id,
            channel: "email",
            purpose: "marketing",
            dedupe_key: `lama-${i}`,
            to_address: `lama${i}@contoh.test`,
            body: "Halo",
            status: "sent",
            sent_at: new Date(NOW.getTime() - 3_600_000),
            send_after: new Date(NOW.getTime() - 3_600_000),
            created_at: new Date(NOW.getTime() - 10 * DAY),
          })),
        )
        .returning("id")
        .execute();
      await db
        .insertInto("crm_email_events")
        .values(
          sentIds.map((m, i) => ({
            provider: "resend",
            provider_event_id: `keluhan-${i}`,
            event_type: "email.complained",
            outcome: "suppressed",
            merchant_id: menu.merchantId,
            message_id: m.id,
            received_at: new Date(NOW.getTime() - 3_600_000),
          })),
        )
        .execute();
      expect(await inTransaction(c, (trx) => fire(trx, menu.merchantId, winback, id, "lapse:x", NOW))).toBe("queued");
      const sender = new Capture();
      await dispatchDueMessages(c, sender, NOW, 100, { env, sender: lookup(menu) });
      expect(await sentTo(sender, id)).toEqual([]);
      expect((await messages(id)).map((m) => [m.status, m.claimed_at])).toEqual([["queued", null]]);
    });
  });
});
