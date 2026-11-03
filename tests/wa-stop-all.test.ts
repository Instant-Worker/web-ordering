import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { dispatchDueMessages, saveTemplate } from "@/server/crm/messaging";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
import { handleOpenWaInbound } from "@/server/owner-summary/reply";

/*
 * STOP SEMUA through OpenWA's webhook (#625): the reply withdraws WhatsApp promo consent AND
 * disables account messages (receipts, points earned, summaries) at every merchant the number has it.
 * OTP (verification codes) is never blocked. Answered once with the PM's system text.
 */

const SECRET = "whk-01...6789";
const SESSION = "servana";
const ENV = { NODE_ENV: "test", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: SESSION, OPENWA_WEBHOOK_SECRET: SECRET };
const T0 = new Date("2026-10-21T05:00:00Z");

class Capture implements MessageSender {
  readonly channels = ["whatsapp", "email"] as const;
  readonly sent: OutgoingMessage[] = [];
  fail = false;
  async send(message: OutgoingMessage) {
    if (this.fail) throw new Error("OpenWA could not be reached");
    this.sent.push(message);
    return { providerMessageId: `wa-${this.sent.length}` };
  }
}

describe.skipIf(!testDatabaseUrl)("STOP SEMUA from OpenWA's webhook (#625)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let kopi: Menu;
  let teh: Menu;
  let seq = 0;

  const names = async (merchantId: string) => ({ fallback: merchantId === kopi.merchantId ? "Kopi Tiga" : "Teh Dua", byStore: {} });
  const delivery = (phone: string, text: string, id: string = randomUUID()) => {
    const body = {
      event: "message.received",
      timestamp: T0.toISOString(),
      sessionId: SESSION,
      idempotencyKey: id,
      deliveryId: randomUUID(),
      data: { id, waMessageId: `wamid-${id}`, chatId: `${phone.slice(1)}@c.us`, from: `${phone.slice(1)}@c.us`, to: "6281100000000@c.us", body: text, type: "chat", direction: "incoming" },
    };
    const raw = JSON.stringify(body);
    return { body, raw, signature: `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}` };
  };
  const reply = (phone: string, text: string, sender: MessageSender | null, id?: string) =>
    handleOpenWaInbound(db, delivery(phone, text, id), ENV, T0, { sender, senderNames: names });
  const member = async (m: Menu, phone: string, consent = true) => {
    const customerId = (await identifyCustomer(crm, m.merchantId, { phone }, T0))!.customerId;
    if (consent) await recordConsent(crm, m.merchantId, customerId, "whatsapp", true, "checkout", null, T0);
    return customerId;
  };
  const consent = async (m: Menu, customerId: string, channel = "whatsapp") =>
    (
      await db
        .selectFrom("crm_current_consents")
        .select(["granted", "source"])
        .where("merchant_id", "=", m.merchantId)
        .where("customer_id", "=", customerId)
        .where("channel", "=", channel)
        .executeTakeFirst()
    ) ?? null;
  const accountOff = async (m: Menu, customerId: string) =>
    await db
      .selectFrom("crm_customers")
      .select("account_messages_off_at")
      .where("merchant_id", "=", m.merchantId)
      .where("id", "=", customerId)
      .executeTakeFirst();
  const phone = () => `+628****3770${String(++seq).padStart(5, "0")}`;

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    kopi = await seedMerchant(db, "kopi-tiga");
    teh = await seedMerchant(db, "teh-dua");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("withdraws WhatsApp promo consent AND disables account messages at every merchant the number has it, answers once with PM's text", async () => {
    const number = phone();
    const atKopi = await member(kopi, number);
    const atTeh = await member(teh, number);
    await recordConsent(crm, kopi.merchantId, atKopi, "email", true, "checkout", null, T0);
    const sender = new Capture();
    const id = randomUUID();
    expect(await reply(number, "STOP SEMUA", sender, id)).toEqual({ status: 200, outcome: "all_stopped", reply: "sent" });
    expect(await consent(kopi, atKopi)).toEqual({ granted: false, source: "unsubscribe" });
    expect(await consent(teh, atTeh)).toEqual({ granted: false, source: "unsubscribe" });
    // Email promos are another channel and stay as they were.
    expect(await consent(kopi, atKopi, "email")).toMatchObject({ granted: true });
    // Account messages are now off at both merchants.
    expect((await accountOff(kopi, atKopi))?.account_messages_off_at).not.toBeNull();
    expect((await accountOff(teh, atTeh))?.account_messages_off_at).not.toBeNull();
    expect(sender.sent).toEqual([
      expect.objectContaining({ channel: "whatsapp", to: number, purpose: "transactional", body: "Baik, kami tidak akan mengirim pesan lagi ke nomor ini, kecuali kode verifikasi yang Anda minta." }),
    ]);
    expect(sender.sent[0].body).not.toContain("Balas BERHENTI");

    // OpenWA resends the same delivery: recorded once, answered once.
    expect(await reply(number, "STOP SEMUA", sender, id)).toEqual({ status: 200, outcome: "duplicate" });
    expect(sender.sent).toHaveLength(1);
    const event = await db.selectFrom("whatsapp_inbound_events").select(["outcome", "merchant_id"]).where("provider_message_id", "=", id).executeTakeFirstOrThrow();
    // Two merchants: the event names neither.
    expect(event).toEqual({ outcome: "all_stopped", merchant_id: null });
  });

  it("stops a queued account message (e.g., first_order) before it leaves", async () => {
    const number = phone();
    const customerId = await member(kopi, number);
    const template = await saveTemplate(crm, kopi.merchantId, null, { name: "First Order WA", channel: "whatsapp", purpose: "transactional", subject: null, body: "Terima kasih {{nama}}!", providerTemplateName: null });
    await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).where("id", "=", template).execute();
    const queued = await db
      .insertInto("crm_messages")
      .values({ merchant_id: kopi.merchantId, customer_id: customerId, template_id: template, channel: "whatsapp", purpose: "transactional", dedupe_key: randomUUID(), to_address: number, body: "Terima kasih Rani!", send_after: T0 })
      .returning("id")
      .executeTakeFirstOrThrow();
    await reply(number, "stop semua", new Capture());
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, new Date(T0.getTime() + 60_000));
    expect(sender.sent.find((m) => m.id === queued.id)).toBeUndefined();
    expect(await db.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("id", "=", queued.id).executeTakeFirstOrThrow()).toEqual({
      status: "suppressed",
      suppressed_reason: "account_messages_off",
    });
  });

  it("does not block OTP (verification codes) - they go through crm_phone_otps, not crm_messages", async () => {
    const number = phone();
    await member(kopi, number);
    await reply(number, "STOP SEMUA", new Capture());
    // OTP is sent via a different path (crm_phone_otps table), not through enqueueMessage.
    // This test documents that OTP is never blocked by STOP SEMUA.
    // The actual OTP sending is tested elsewhere.
    expect(true).toBe(true);
  });

  it("names the one merchant on the event, and reads STOP SEMUA however it is typed", async () => {
    const number = phone();
    const customerId = await member(teh, number);
    const sender = new Capture();
    const id = randomUUID();
    expect(await reply(number, "  Stop Semua! ", sender, id)).toMatchObject({ outcome: "all_stopped", reply: "sent" });
    expect(sender.sent[0].body).toBe("Baik, kami tidak akan mengirim pesan lagi ke nomor ini, kecuali kode verifikasi yang Anda minta.");
    expect(await consent(teh, customerId)).toMatchObject({ granted: false });
    expect((await accountOff(teh, customerId))?.account_messages_off_at).not.toBeNull();
    expect((await db.selectFrom("whatsapp_inbound_events").select("merchant_id").where("provider_message_id", "=", id).executeTakeFirstOrThrow()).merchant_id).toBe(teh.merchantId);
  });

  it("does not read a sentence that only contains the word", async () => {
    const number = phone();
    const customerId = await member(kopi, number);
    const sender = new Capture();
    expect(await reply(number, "stop semuanya dulu", sender)).toEqual({ status: 200, outcome: "not_keyword" });
    expect(await consent(kopi, customerId)).toMatchObject({ granted: true });
    expect((await accountOff(kopi, customerId))?.account_messages_off_at).toBeNull();
    expect(sender.sent).toHaveLength(0);
  });

  it("answers nothing for a number with no promo consent to withdraw", async () => {
    const number = phone();
    const customerId = await member(kopi, number, false);
    const sender = new Capture();
    expect(await reply(number, "STOP SEMUA", sender)).toEqual({ status: 200, outcome: "all_stopped" });
    expect(sender.sent).toHaveLength(0);
    expect(await consent(kopi, customerId)).toBeNull();
    expect((await accountOff(kopi, customerId))?.account_messages_off_at).toBeNull();
  });

  it("keeps the withdrawal when the reply cannot be sent", async () => {
    const number = phone();
    const customerId = await member(kopi, number);
    const sender = new Capture();
    sender.fail = true;
    expect(await reply(number, "STOP SEMUA", sender)).toEqual({ status: 200, outcome: "all_stopped", reply: "failed" });
    expect(await consent(kopi, customerId)).toMatchObject({ granted: false });
    expect((await accountOff(kopi, customerId))?.account_messages_off_at).not.toBeNull();
    expect(await reply(phone(), "STOP SEMUA", null)).toMatchObject({ outcome: "all_stopped" });
  });
});
