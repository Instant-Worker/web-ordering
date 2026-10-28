/**
 * Email promo pause (#674, ADR-083) against PostgreSQL: a merchant whose last day of promo email
 * refused too much stops sending promos, while receipts and account email keep going, queued promos
 * are neither lost nor counted failed, and the pause ends by itself when the window clears.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "kysely";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { EMAIL_PAUSE_COMPLAINTS, emailPromoPaused, pausedEmailPromoMerchants } from "@/server/crm/email-pause";
import { dispatchDueMessages, saveTemplate } from "@/server/crm/messaging";
import { reachRefusal } from "@/server/crm/send-reach";
import type { EmailSender } from "@/server/crm/contracts";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { EMAIL_PROMO_PAUSED } from "@/lib/crm/promo-copy";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const env = { CRM_UNSUBSCRIBE_SECRET: "p".repeat(40), SITE_URL: "https://servana.example.id" };
const NOW = new Date("2026-10-28T03:00:00Z"); // 10.00 in Jakarta, inside the promo hours
const HOUR = 3_600_000;

class Capture implements MessageSender {
  readonly channels = ["email"] as const;
  readonly sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: `cap-${this.sent.length}` };
  }
}

describe.skipIf(!testDatabaseUrl)("email promo pause (#674, ADR-083)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let promoTemplate: string;
  let accountTemplate: string;
  let customerId: string;
  let address: string;
  let seq = 0;
  const lookup = (): ((merchantId: string) => Promise<EmailSender>) => async () => ({
    names: { fallback: "Nostro Cafe", byStore: {} },
    stores: { [menu.storeIds[0]]: { address: "Jl. Tebet Raya 1", phone: "021-111" } },
    firstStoreId: menu.storeIds[0],
  });

  /** `n` promo emails that already left, one hour ago. */
  const sentPromos = (n: number, at = new Date(NOW.getTime() - HOUR)) =>
    db
      .insertInto("crm_messages")
      .values(
        Array.from({ length: n }, (_, i) => ({
          merchant_id: menu.merchantId,
          customer_id: customerId,
          template_id: promoTemplate,
          channel: "email",
          purpose: "marketing",
          dedupe_key: `sent-${++seq}-${i}`,
          to_address: `lama${i}@contoh.test`,
          body: "Halo",
          status: "sent",
          sent_at: at,
          send_after: at,
        })),
      )
      .execute();

  /** `n` events Resend reported for this merchant an hour ago. */
  const event = (type: "email.bounced" | "email.complained", n = 1, at = new Date(NOW.getTime() - HOUR)) =>
    db
      .insertInto("crm_email_events")
      .values(
        Array.from({ length: n }, () => ({
          provider: "resend" as const,
          provider_event_id: `ev-${++seq}`,
          event_type: type,
          outcome: "suppressed" as const,
          merchant_id: menu.merchantId,
          received_at: at,
        })),
      )
      .execute();

  const queue = (purpose: "marketing" | "transactional") =>
    db
      .insertInto("crm_messages")
      .values({
        merchant_id: menu.merchantId,
        customer_id: customerId,
        template_id: purpose === "marketing" ? promoTemplate : accountTemplate,
        channel: "email",
        purpose,
        dedupe_key: randomUUID(),
        to_address: address,
        body: "Halo Rani",
        send_after: NOW,
      })
      .returning("id")
      .executeTakeFirstOrThrow();

  const row = (id: string) =>
    db.selectFrom("crm_messages").select(["status", "suppressed_reason", "claimed_at"]).where("id", "=", id).executeTakeFirstOrThrow();

  const reset = async () => {
    await db.deleteFrom("crm_email_events").execute();
    await db.deleteFrom("crm_messages").execute();
  };

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "pausetest");
    const save = (name: string, purpose: "marketing" | "transactional") =>
      saveTemplate(crm, menu.merchantId, null, { name, channel: "email", purpose, subject: "Kabar {{nama}}", body: "Halo {{nama}}" });
    promoTemplate = await save("Promo email", "marketing");
    accountTemplate = await save("Poin email", "transactional");
    await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).where("merchant_id", "=", menu.merchantId).execute();
    address = "tamu1@contoh.test";
    customerId = (await identifyCustomer(crm, menu.merchantId, { email: address }, NOW))!.customerId;
    // Confirmed and consented, as through Poin saya: only the pause decides the cases below.
    await db.updateTable("crm_identities").set({ verified_at: NOW }).where("customer_id", "=", customerId).where("kind", "=", "email").execute();
    await recordConsent(crm, menu.merchantId, customerId, "email", true, "checkout", null, NOW);
  });

  afterAll(async () => db?.destroy());

  it("says nothing while the day stays under the thresholds", async () => {
    await reset();
    await sentPromos(50);
    await event("email.bounced", 1); // 2%: at the line, not over it
    expect(await emailPromoPaused(crm, menu.merchantId, NOW)).toBeNull();
    expect(await pausedEmailPromoMerchants(crm, NOW)).toEqual([]);
  });

  it("pauses a merchant whose day of hard bounces is over 2%", async () => {
    await reset();
    await sentPromos(50);
    await event("email.bounced", 2); // 4%
    expect(await emailPromoPaused(crm, menu.merchantId, NOW)).toEqual({ sent: 50, bounces: 2, complaints: 0 });
    expect(await pausedEmailPromoMerchants(crm, NOW)).toEqual([menu.merchantId]);
  });

  it("counts complaints first: three pause any volume, while a rate on a handful of sends says nothing", async () => {
    await reset();
    await sentPromos(50);
    await event("email.complained", EMAIL_PAUSE_COMPLAINTS);
    expect(await emailPromoPaused(crm, menu.merchantId, NOW)).not.toBeNull();
    // Two complaints in ten sends is 20%, but ten sends cannot carry a rate.
    await reset();
    await sentPromos(10);
    await event("email.complained", 2);
    expect(await emailPromoPaused(crm, menu.merchantId, NOW)).toBeNull();
  });

  it("holds the queued promo back while account email still goes, and counts nothing as failed", async () => {
    await reset();
    await sentPromos(50);
    await event("email.complained", EMAIL_PAUSE_COMPLAINTS);
    const promo = await queue("marketing");
    const account = await queue("transactional");
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, NOW, 100, { sender: lookup(), env });
    expect(sender.sent.map((m) => m.id)).toEqual([account.id]);
    // The promo waits unclaimed: "Batalkan" still withdraws it and it is not counted as a failure.
    expect(await row(promo.id)).toEqual({ status: "queued", suppressed_reason: null, claimed_at: null });
    expect((await row(account.id)).status).toBe("sent");
    const sent = await db
      .selectFrom("crm_messages")
      .select(sql<string>`count(*)`.as("n"))
      .where("merchant_id", "=", menu.merchantId)
      .where("purpose", "=", "marketing")
      .where("status", "in", ["sent", "delivered", "read"])
      .executeTakeFirstOrThrow();
    expect(Number(sent.n)).toBe(50);
  });

  it("ends by itself once the window clears, and the promo then goes", async () => {
    await reset();
    await sentPromos(50);
    await event("email.complained", EMAIL_PAUSE_COMPLAINTS);
    const promo = await queue("marketing");
    const later = new Date(NOW.getTime() + 25 * HOUR); // the day of refusals is behind us
    expect(await emailPromoPaused(crm, menu.merchantId, later)).toBeNull();
    await db.updateTable("crm_messages").set({ send_after: later }).where("id", "=", promo.id).execute();
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, later, 100, { sender: lookup(), env });
    expect(sender.sent.map((m) => m.id)).toEqual([promo.id]);
  });

  it("tells the owner why in Kirim pesan, and only for promos", async () => {
    await reset();
    await sentPromos(50);
    await event("email.complained", EMAIL_PAUSE_COMPLAINTS);
    const base = { rules: {}, holdoutPercent: 0, seed: "s", sourceCampaignId: null, voucherDays: null, sendAt: NOW, now: NOW, whatsApp: null };
    expect(await reachRefusal(crm, menu.merchantId, { ...base, channel: "email", purpose: "marketing" })).toBe(EMAIL_PROMO_PAUSED);
    expect(await reachRefusal(crm, menu.merchantId, { ...base, channel: "email", purpose: "transactional" })).toBeNull();
  });
});
