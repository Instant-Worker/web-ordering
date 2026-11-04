import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { getCustomer, identifyCustomer, recordConsent } from "@/server/crm/customers";
import { dispatchDueMessages, saveTemplate } from "@/server/crm/messaging";
import { PROGRAM_DEFAULTS, ensureProgram, saveProgram } from "@/server/crm/program";
import { FakeMessageSender, type MessageSender, type OutgoingMessage } from "@/server/crm/sender";
import { MESSAGE_STYLES } from "@/server/crm/styles";
import { PROMO_STOP_LINE, isStopKeyword } from "@/server/crm/wa-guard";
import { identifyGuest } from "@/server/order/loyalty";
import { freshDatabase, seedMerchant, seedPromo, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
import { handleOpenWaInbound } from "@/server/owner-summary/reply";

/*
 * Kasus uji #625 (PM CRM, 28 Okt): BERHENTI hanya promo; STOP SEMUA mematikan promo dan pesan akun
 * selain OTP; WA poin pesanan pertama tidak memuat penawaran. Ditulis sebelum kode: merah di main.
 */

const STOP_ALL_REPLY = "Baik, Kakak tidak akan menerima pesan WhatsApp dari Servana untuk akun di Kopi Tiga dan Teh Dua lagi (struk, poin, promo), kecuali kode verifikasi yang Kakak minta.";
const SECRET = "whk-0123456789abcdef0123456789";
const SESSION = "servana";
const ENV = { NODE_ENV: "test", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: SESSION, OPENWA_WEBHOOK_SECRET: SECRET };
const T0 = new Date("2026-10-21T05:00:00Z");

class Capture implements MessageSender {
  readonly channels = ["whatsapp", "email"] as const;
  readonly sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: `wa-${this.sent.length}` };
  }
}

describe("kata kunci berhenti (#625)", () => {
  it("membaca STOP SEMUA sebagai kata kunci tersendiri", () => {
    expect(isStopKeyword("STOP SEMUA")).toBe(true);
    expect(isStopKeyword("  stop semua!  ")).toBe(true);
  });

  it("menjaga WA poin pesanan pertama tanpa promo atau penawaran", () => {
    for (const key of ["auto.first_order.santai", "auto.first_order.formal"]) {
      const style = MESSAGE_STYLES.find((s) => s.key === key)!;
      expect(style.body, key).not.toContain("{{hadiah}}");
      expect(style.body, key).not.toContain(PROMO_STOP_LINE);
      expect(style.body, key).not.toMatch(/promo|diskon|voucher|potongan|gratis|%/i);
    }
  });
});

describe.skipIf(!testDatabaseUrl)("STOP SEMUA lewat webhook OpenWA (#625)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let kopi: Menu;
  let teh: Menu;
  let seq = 0;

  const names = async (merchantId: string) => ({ fallback: merchantId === kopi.merchantId ? "Kopi Tiga" : "Teh Dua", byStore: {} });
  const delivery = (phone: string, text: string) => {
    const id = randomUUID();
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
  const reply = (phone: string, text: string, sender: MessageSender) => handleOpenWaInbound(db, delivery(phone, text), ENV, T0, { sender, senderNames: names });
  const member = async (m: Menu, phone: string) => {
    const customerId = (await identifyCustomer(crm, m.merchantId, { phone }, T0))!.customerId;
    await recordConsent(crm, m.merchantId, customerId, "whatsapp", true, "checkout", null, T0);
    // A stop reaches the merchants that wrote to this number over Servana's (ADR-091, D14).
    await seedPromo(db, { merchantId: m.merchantId, customerId, phone });
    return customerId;
  };
  const consent = async (m: Menu, customerId: string) =>
    (await db.selectFrom("crm_current_consents").select(["granted"]).where("merchant_id", "=", m.merchantId).where("customer_id", "=", customerId).where("channel", "=", "whatsapp").where("purpose", "=", "marketing").executeTakeFirst()) ?? null;
  const phone = () => `+62811377${String(++seq).padStart(5, "0")}`;
  /** A WhatsApp row already in the queue, as a receipt or a point message would be. */
  const queue = async (m: Menu, customerId: string, number: string, purpose: "marketing" | "transactional") => {
    const template = await saveTemplate(crm, m.merchantId, null, { name: `WA ${purpose}`, channel: "whatsapp", purpose, subject: null, body: "Halo {{nama}}", providerTemplateName: null });
    await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).where("id", "=", template).execute();
    return (
      await db
        .insertInto("crm_messages")
        .values({ merchant_id: m.merchantId, customer_id: customerId, template_id: template, channel: "whatsapp", purpose, dedupe_key: randomUUID(), to_address: number, body: "Halo Rani", send_after: T0 })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  };
  const statusOf = async (id: string) => db.selectFrom("crm_messages").select("status").where("id", "=", id).executeTakeFirstOrThrow();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    kopi = await seedMerchant(db, "kopi-tiga");
    teh = await seedMerchant(db, "teh-dua");
    // The guest link needs a store channel that takes takeaway orders.
    await db
      .insertInto("store_channels")
      .values(kopi.storeIds.map((storeId) => ({ store_id: storeId, channel: "takeaway", is_enabled: true, guest_ordering: true })))
      .execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("mencabut promo di semua merchant dan membalas sekali dengan teks PM", async () => {
    const number = phone();
    const atKopi = await member(kopi, number);
    const atTeh = await member(teh, number);
    const sender = new Capture();
    expect(await reply(number, "STOP SEMUA", sender)).toMatchObject({ status: 200, outcome: "promo_stopped", reply: "sent" });
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0].body).toBe(STOP_ALL_REPLY);
    expect(await consent(kopi, atKopi)).toMatchObject({ granted: false });
    expect(await consent(teh, atTeh)).toMatchObject({ granted: false });
  });

  it("menahan pesan akun yang sudah antre setelah STOP SEMUA", async () => {
    const number = phone();
    const customerId = await member(kopi, number);
    await reply(number, "STOP SEMUA", new Capture());
    const receipt = await queue(kopi, customerId, number, "transactional");
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, new Date(T0.getTime() + 60_000));
    expect(sender.sent.find((m) => m.id === receipt)).toBeUndefined();
    expect((await statusOf(receipt)).status).toBe("suppressed");
    expect(await db.selectFrom("crm_messages").select("suppressed_reason").where("id", "=", receipt).executeTakeFirstOrThrow()).toEqual({ suppressed_reason: "account_stopped" });
  });

  it("Studio: kartu persetujuan promo tidak membaca baris pesan akun, dan penahanan pesan akun terlihat (review #740)", async () => {
    const number = phone();
    const customerId = await member(kopi, number);
    await reply(number, "STOP SEMUA", new Capture());
    // The owner records promo consent again in Studio; the card must show that, not the account row.
    await recordConsent(crm, kopi.merchantId, customerId, "whatsapp", true, "studio", null, new Date(T0.getTime() + 5 * 60_000));
    const card = await getCustomer(crm, kopi.merchantId, customerId, new Date(T0.getTime() + 10 * 60_000));
    const promo = card!.consents.filter((c) => c.channel === "whatsapp");
    expect(promo).toHaveLength(1);
    expect(promo[0]).toMatchObject({ granted: true, source: "studio" });
    expect(card!.accountStoppedAt).not.toBeNull();
  });

  it("tetap mengirim kode verifikasi setelah STOP SEMUA", async () => {
    const number = phone();
    await member(kopi, number);
    await reply(number, "STOP SEMUA", new Capture());
    await ensureProgram(crm, kopi.merchantId);
    await saveProgram(crm, kopi.merchantId, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: true });
    const whatsapp = new FakeMessageSender({ channels: ["whatsapp"] });
    const sent = await identifyGuest(db, "kopi-tiga", { kind: "store", storeCode: "TEBET", channel: "takeaway" }, { phone: number, ip: "203.0.113.61" }, whatsapp, new Date(T0.getTime() + 60_000));
    expect(sent.state).toBe("code_sent");
    expect(whatsapp.sent.at(-1)!.otp).toBeTruthy();
  });

  it("BERHENTI tidak menahan pesan akun, hanya promo", async () => {
    const number = phone();
    const customerId = await member(kopi, number);
    await reply(number, "BERHENTI", new Capture());
    const receipt = await queue(kopi, customerId, number, "transactional");
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, new Date(T0.getTime() + 60_000));
    expect(sender.sent.find((m) => m.id === receipt)).toBeDefined();
  });
});
