import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { applyResendWebhook, pruneEmailEvents } from "@/server/crm/email-events";
import { emailSuppressions } from "@/server/crm/email-suppression";
import { saveTemplate } from "@/server/crm/messaging";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * Resend's webhook events against PostgreSQL (#535). The signature is checked by the route before
 * this runs (tests/crm-resend-webhook.test.ts); here: each event is applied once, to the merchant of
 * the message it names, and stored without its subject.
 */

const T0 = new Date("2026-10-20T03:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

describe.skipIf(!testDatabaseUrl)("Resend webhook events against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  let seq = 0;

  /** A promo email that went out with Resend's id `em_<n>`. */
  const sentEmail = async (merchant: Menu = menu, status = "sent") => {
    const email = `tamu${++seq}@contoh.test`;
    const customerId = (await identifyCustomer(crm, merchant.merchantId, { email }, T0))!.customerId;
    await recordConsent(crm, merchant.merchantId, customerId, "email", true, "checkout", null, T0);
    const templateId = await saveTemplate(crm, merchant.merchantId, null, { name: `Promo ${seq}`, channel: "email", purpose: "marketing", subject: "Promo", body: "Halo", providerTemplateName: null });
    const providerId = `em_${seq}`;
    const message = await db
      .insertInto("crm_messages")
      .values({ merchant_id: merchant.merchantId, customer_id: customerId, template_id: templateId, channel: "email", purpose: "marketing", dedupe_key: randomUUID(), to_address: email, body: "Halo", status, provider_message_id: providerId, sent_at: T0 })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { email, customerId, providerId, messageId: message.id, merchantId: merchant.merchantId };
  };
  const event = (type: string, emailId: string, to: string, extra: Record<string, unknown> = {}) => ({ type, created_at: T0.toISOString(), data: { email_id: emailId, to: [to], subject: "Promo rahasia", ...extra } });
  const status = async (id: string) => (await db.selectFrom("crm_messages").select("status").where("id", "=", id).executeTakeFirstOrThrow()).status;

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
    other = await seedMerchant(db, "kopi-lain");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("marks a sent email delivered, once however often the event comes", async () => {
    const sent = await sentEmail();
    expect(await applyResendWebhook(crm, { eventId: "msg_d1", body: event("email.delivered", sent.providerId, sent.email), now: at(1) })).toBe("delivered");
    expect(await applyResendWebhook(crm, { eventId: "msg_d1", body: event("email.delivered", sent.providerId, sent.email), now: at(2) })).toBe("duplicate");
    expect(await status(sent.messageId)).toBe("delivered");
    const rows = await db.selectFrom("crm_email_events").select(["outcome", "merchant_id", "message_id", "payload"]).where("provider_event_id", "=", "msg_d1").execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "delivered", merchant_id: menu.merchantId, message_id: sent.messageId });
    expect(JSON.stringify(rows[0].payload)).not.toContain("Promo rahasia");
  });

  it("suppresses a hard-bounced address for every email at that merchant only, and fails the message", async () => {
    const sent = await sentEmail();
    expect(await applyResendWebhook(crm, { eventId: "msg_b1", body: event("email.bounced", sent.providerId, sent.email, { bounce: { type: "Permanent" } }), now: at(1) })).toBe("suppressed");
    expect(await status(sent.messageId)).toBe("failed");
    expect(await emailSuppressions(crm, menu.merchantId, sent.email)).toEqual({ hardBounce: true, complaint: false });
    expect(await emailSuppressions(crm, other.merchantId, sent.email)).toEqual({ hardBounce: false, complaint: false });
  });

  it("treats a bounce without a readable type as permanent, and a transient one as nothing", async () => {
    const unknown = await sentEmail();
    expect(await applyResendWebhook(crm, { eventId: "msg_b2", body: event("email.bounced", unknown.providerId, unknown.email), now: at(1) })).toBe("suppressed");
    const soft = await sentEmail();
    expect(await applyResendWebhook(crm, { eventId: "msg_b3", body: event("email.bounced", soft.providerId, soft.email, { bounce: { type: "Transient" } }), now: at(1) })).toBe("soft_bounce");
    expect(await status(soft.messageId)).toBe("sent");
    expect(await emailSuppressions(crm, menu.merchantId, soft.email)).toEqual({ hardBounce: false, complaint: false });
  });

  it("withdraws email promo consent on a complaint, logs it, and suppresses promos to the address", async () => {
    const sent = await sentEmail();
    expect(await applyResendWebhook(crm, { eventId: "msg_c1", body: event("email.complained", sent.providerId, sent.email), now: at(1) })).toBe("suppressed");
    expect(await emailSuppressions(crm, menu.merchantId, sent.email)).toEqual({ hardBounce: false, complaint: true });
    const consent = await db.selectFrom("crm_current_consents").select(["granted", "source"]).where("customer_id", "=", sent.customerId).where("channel", "=", "email").executeTakeFirstOrThrow();
    expect(consent).toEqual({ granted: false, source: "unsubscribe" });
    const log = await db.selectFrom("crm_unsubscribe_log").select(["action", "via", "changed"]).where("customer_id", "=", sent.customerId).execute();
    expect(log).toEqual([{ action: "withdraw", via: "complaint", changed: true }]);
  });

  it("applies an event to the merchant of the message it names, whatever the body says", async () => {
    const theirs = await sentEmail(other);
    await applyResendWebhook(crm, { eventId: "msg_x1", body: event("email.bounced", theirs.providerId, "orang-lain@contoh.test", { bounce: { type: "Permanent" } }), now: at(1) });
    // The message's own address is suppressed, at its own merchant.
    expect(await emailSuppressions(crm, other.merchantId, theirs.email)).toMatchObject({ hardBounce: true });
    expect(await emailSuppressions(crm, menu.merchantId, theirs.email)).toMatchObject({ hardBounce: false });
  });

  it("stores an event for a message it does not know, another type, or another shape, and changes nothing", async () => {
    expect(await applyResendWebhook(crm, { eventId: "msg_u1", body: event("email.bounced", "em_unknown", "a@contoh.test"), now: at(1) })).toBe("unknown_message");
    expect(await applyResendWebhook(crm, { eventId: "msg_u2", body: event("email.opened", "em_1", "a@contoh.test"), now: at(1) })).toBe("ignored");
    expect(await applyResendWebhook(crm, { eventId: "msg_u3", body: ["not", "an", "event"], now: at(1) })).toBe("unrecognised");
    expect(await emailSuppressions(crm, menu.merchantId, "a@contoh.test")).toEqual({ hardBounce: false, complaint: false });
    expect(await db.selectFrom("crm_email_events").select("outcome").where("provider_event_id", "in", ["msg_u1", "msg_u2", "msg_u3"]).orderBy("provider_event_id").execute()).toEqual([
      { outcome: "unknown_message" },
      { outcome: "ignored" },
      { outcome: "unrecognised" },
    ]);
  });

  it("drops events after 90 days and keeps the suppression they caused", async () => {
    const sent = await sentEmail();
    await applyResendWebhook(crm, { eventId: "msg_old", body: event("email.bounced", sent.providerId, sent.email, { bounce: { type: "Permanent" } }), now: at(1) });
    await db.updateTable("crm_email_events").set({ received_at: new Date(T0.getTime() - 91 * 86_400_000) }).where("provider_event_id", "=", "msg_old").execute();
    expect(await pruneEmailEvents(crm, T0)).toBeGreaterThanOrEqual(1);
    expect(await db.selectFrom("crm_email_events").select("id").where("provider_event_id", "=", "msg_old").execute()).toEqual([]);
    expect(await emailSuppressions(crm, menu.merchantId, sent.email)).toMatchObject({ hardBounce: true });
  });
});
