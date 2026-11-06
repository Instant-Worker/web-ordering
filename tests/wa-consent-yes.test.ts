import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { ensureProgram } from "@/server/crm/program";
import { ensureStyleTemplate } from "@/server/crm/styles";
import { identifyCustomer } from "@/server/crm/customers";
import { FakeMessageSender, type MessageSender } from "@/server/crm/sender";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

/* TUKAR and LANJUT over WhatsApp (#745 part d1): the list, the pick, the code, and what must never happen. */

vi.mock("server-only", () => ({}));
const { handleOpenWaInbound } = await import("@/server/whatsapp/inbound/router");

/* YA over WhatsApp (#745 part e): the struk's request for consent, and what a YA records. */

const T0 = new Date("2026-11-05T03:00:00Z");
const hours = (n: number) => new Date(T0.getTime() + n * 3_600_000);
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const SECRET = "whk-0123456789abcdef0123456789";
const SHARED = "servana-shared";
const ENV = { NODE_ENV: "test", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: SHARED, OPENWA_WEBHOOK_SECRET: SECRET };

class Capture extends FakeMessageSender {
  get bodies() {
    return this.sent.map((m) => m.body);
  }
}

describe.skipIf(!testDatabaseUrl)("YA against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let kopi: Menu;
  let teh: Menu;
  let channelId: string;
  let seq = 0;
  const phone = () => `+62813880${String(++seq).padStart(5, "0")}`;
  const names = async (merchantId: string) => ({ fallback: merchantId === kopi.merchantId ? "Nostro Cafe Tebet" : "Kedai Contoh", byStore: {} });

  const say = async (number: string, text: string, sender: MessageSender, at: Date) => {
    const id = randomUUID();
    const chat = `${number.slice(1)}@c.us`;
    const body = { event: "message.received", timestamp: at.toISOString(), sessionId: SHARED, idempotencyKey: id, deliveryId: randomUUID(), data: { id, chatId: chat, from: chat, to: "6281100000000@c.us", body: text, type: "chat", fromMe: false, timestamp: Math.floor(at.getTime() / 1000) } };
    const raw = JSON.stringify(body);
    const signature = `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
    return handleOpenWaInbound(db, { signature, body, raw }, ENV, at, { sender, senderNames: names }, async () => ({ status: 201, body: JSON.stringify({ messageId: "m" }), headers: {} }) as never);
  };
  const joined = async (m: Menu, number: string, name = "Rani Putri") => (await identifyCustomer(crm, m.merchantId, { phone: number, name }, T0))!.customerId;
  /** A struk that asked for consent, sent `ago` hours before T0, through the shared number. */
  const ask = async (m: Menu, customerId: string, number: string, o: { ago?: number; channel?: string | null; status?: string; asked?: boolean } = {}) => {
    const template = await ensureStyleTemplate(crm, m.merchantId, "receipt.order.santai");
    const id = randomUUID();
    await db
      .insertInto("crm_messages")
      .values({ id, merchant_id: m.merchantId, customer_id: customerId, template_id: template.id, channel: "whatsapp", purpose: "transactional", dedupe_key: `receipt:${id}`, to_address: number, body: "Struk", status: o.status ?? "sent", sent_at: hours(-(o.ago ?? 1)), channel_id: o.channel === undefined ? channelId : o.channel, consent_ask: o.asked ?? true })
      .execute();
    return id;
  };
  const consents = (m: Menu, customerId: string) => db.selectFrom("crm_consents").selectAll().where("merchant_id", "=", m.merchantId).where("customer_id", "=", customerId).orderBy("id").execute();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    kopi = await seedMerchant(db, "kopi-tiga");
    teh = await seedMerchant(db, "teh-dua");
    await ensureProgram(crm, kopi.merchantId);
    await ensureProgram(crm, teh.merchantId);
    channelId = (await db.insertInto("whatsapp_channels").values({ session_id: SHARED, state: "connected" }).returning("id").executeTakeFirstOrThrow()).id;
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("records promo consent for the struk's merchant on YA within 24 hours, with the struk's id and the channel", async () => {
    const number = phone();
    const customerId = await joined(kopi, number);
    const struk = await ask(kopi, customerId, number, { ago: 20 });
    const sender = new Capture();
    await say(number, "YA", sender, T0);
    expect(sender.bodies).toEqual(["Terima kasih, Kak Rani. Kakak akan menerima kabar dan promo dari Nostro Cafe Tebet. Balas BERHENTI kapan saja untuk berhenti."]);
    expect(await consents(kopi, customerId)).toEqual([expect.objectContaining({ channel: "whatsapp", purpose: "marketing", granted: true, source: "whatsapp_reply", message_id: struk, channel_id: channelId })]);
    // A second YA changes nothing more.
    await say(number, "YA", sender, minutes(5));
    expect(await consents(kopi, customerId)).toHaveLength(1);
  });

  it("records nothing and answers with the list when there is no struk, or it is older than 24 hours, or it did not ask", async () => {
    const number = phone();
    const customerId = await joined(kopi, number);
    await ask(kopi, customerId, number, { ago: 25 });
    await ask(kopi, customerId, number, { ago: 2, asked: false });
    await ask(kopi, customerId, number, { ago: 2, status: "failed" });
    const sender = new Capture();
    await say(number, "YA", sender, T0);
    expect(sender.bodies[0]).toMatch(/^Kata YA hanya berlaku sampai 24 jam setelah struk\. Ini yang bisa Kakak kirim:\nPOIN: /);
    expect(await consents(kopi, customerId)).toHaveLength(0);
  });

  it("treats a struk still queued (between queue and send) as never received", async () => {
    const number = phone();
    const customerId = await joined(kopi, number);
    await ask(kopi, customerId, number, { ago: 2, status: "queued" });
    const sender = new Capture();
    await say(number, "YA", sender, T0);
    expect(sender.bodies[0]).toMatch(/^Kata YA hanya berlaku setelah Kakak menerima struk dari kami\./);
    expect(await consents(kopi, customerId)).toHaveLength(0);
  });

  it("treats a struk that failed to send as never received", async () => {
    const number = phone();
    const customerId = await joined(kopi, number);
    await ask(kopi, customerId, number, { ago: 2, status: "failed" });
    const sender = new Capture();
    await say(number, "YA", sender, T0);
    expect(sender.bodies[0]).toMatch(/^Kata YA hanya berlaku setelah Kakak menerima struk dari kami\./);
    expect(await consents(kopi, customerId)).toHaveLength(0);
  });

  it("does not record a YA that came to another number than the struk's, and keeps silent while the switch is off", async () => {
    const number = phone();
    const customerId = await joined(kopi, number);
    await ask(kopi, customerId, number, { channel: randomUUID() });
    const sender = new Capture();
    await say(number, "YA", sender, T0);
    expect(await consents(kopi, customerId)).toHaveLength(0);
    await ask(kopi, customerId, number);
    await db.updateTable("crm_programs").set({ wa_replies_on: false }).where("merchant_id", "=", kopi.merchantId).execute();
    const quiet = new Capture();
    await say(number, "YA", quiet, minutes(1));
    expect(quiet.sent).toHaveLength(0);
    expect(await consents(kopi, customerId)).toHaveLength(0);
    await db.updateTable("crm_programs").set({ wa_replies_on: true }).where("merchant_id", "=", kopi.merchantId).execute();
  });

  it("ignores a YA after BERHENTI with no newer struk, and takes one on a struk sent after it", async () => {
    const number = phone();
    const customerId = await joined(kopi, number);
    await ask(kopi, customerId, number, { ago: 3 });
    await db.insertInto("crm_consents").values({ merchant_id: kopi.merchantId, customer_id: customerId, channel: "whatsapp", purpose: "marketing", granted: false, source: "unsubscribe", recorded_at: hours(-1) }).execute();
    const sender = new Capture();
    await say(number, "YA", sender, T0);
    expect(sender.bodies[0]).toMatch(/^Kata YA hanya berlaku/);
    expect((await consents(kopi, customerId)).filter((c) => c.granted)).toHaveLength(0);
    await ask(kopi, customerId, number, { ago: 0.5 });
    await say(number, "YA", sender, minutes(2));
    expect(sender.bodies[1]).toMatch(/^Terima kasih, Kak Rani\./);
  });

  it("does not guess between two merchants: asks for the cabang, matches a part of its name once, then leaves", async () => {
    const number = phone();
    const a = await joined(kopi, number);
    const b = await joined(teh, number);
    await ask(kopi, a, number, { ago: 2 });
    await ask(teh, b, number, { ago: 1 });
    const sender = new Capture();
    await say(number, "YA", sender, T0);
    expect(sender.bodies[0]).toBe("Kami menemukan lebih dari satu struk. Sebut nama cabangnya, atau balas BANTUAN.");
    expect(await consents(kopi, a)).toHaveLength(0);
    await say(number, "tebet", sender, minutes(1));
    expect(sender.bodies[1]).toBe("Terima kasih, Kak Rani. Kakak akan menerima kabar dan promo dari Nostro Cafe Tebet. Balas BERHENTI kapan saja untuk berhenti.");
    expect(await consents(kopi, a)).toHaveLength(1);
    expect(await consents(teh, b)).toHaveLength(0);

    // A name that matches none: asked again once, then silence, and nothing recorded.
    const other = phone();
    const c = await joined(kopi, other);
    const d = await joined(teh, other);
    await ask(kopi, c, other, { ago: 2 });
    await ask(teh, d, other, { ago: 1 });
    const later = new Capture();
    await say(other, "YA", later, minutes(10));
    await say(other, "yang kemarin", later, minutes(11));
    await say(other, "bingung", later, minutes(12));
    expect(later.bodies).toEqual(["Kami menemukan lebih dari satu struk. Sebut nama cabangnya, atau balas BANTUAN.", "Kami menemukan lebih dari satu struk. Sebut nama cabangnya, atau balas BANTUAN."]);
    expect(await consents(kopi, c)).toHaveLength(0);
    expect(await consents(teh, d)).toHaveLength(0);
  });
});
