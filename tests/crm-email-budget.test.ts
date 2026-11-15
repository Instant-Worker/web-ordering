import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import type { EmailSender } from "@/server/crm/contracts";
import { dispatchDueMessages, saveTemplate } from "@/server/crm/messaging";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * The platform-wide daily email budget (PM CRM, 4 Nov): struks first, a promo only what the struk reserve leaves.
 */

const env = { CRM_UNSUBSCRIBE_SECRET: "d".repeat(40), SITE_URL: "https://servana.example.id" };
/** The platform budget is a Servana Admin setting (#1541); the tick resolves it and passes it in. */
const budget = { limit: 4, reserve: 2 };
const T0 = new Date("2026-11-05T03:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

/** Records what it was asked to send. */
class Capture implements MessageSender {
  readonly channels = ["email", "whatsapp"] as const;
  readonly sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: `cap-${this.sent.length}` };
  }
}

describe.skipIf(!testDatabaseUrl)("The daily email budget", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let promoTemplate: string;
  let accountTemplate: string;
  let waPromoTemplate: string;
  let seq = 0;
  const lookup = (): ((merchantId: string) => Promise<EmailSender>) => async () => ({
    names: { fallback: "Nostro Cafe", byStore: {} },
    stores: {
      [menu.storeIds[0]]: { address: "Jl. Tebet Raya 1", phone: "021-111" },
      [menu.storeIds[1]]: { address: "Jl. Melawai 2", phone: "021-222" },
    },
    firstStoreId: menu.storeIds[0],
  });

  const customer = async (consent = true) => {
    const email = `tamu${++seq}@contoh.test`;
    const customerId = (await identifyCustomer(crm, menu.merchantId, { email }, T0))!.customerId;
    // Confirmed, as through Poin saya: an email promo goes only to a confirmed address (ADR-082).
    await db.updateTable("crm_identities").set({ verified_at: T0 }).where("customer_id", "=", customerId).where("kind", "=", "email").execute();
    if (consent) await recordConsent(crm, menu.merchantId, customerId, "email", true, "checkout", null, T0);
    return { customerId, email };
  };
  const queue = (customerId: string, to: string, purpose: "marketing" | "transactional", templateId = purpose === "marketing" ? promoTemplate : accountTemplate, channel = "email") =>
    db
      .insertInto("crm_messages")
      .values({ merchant_id: menu.merchantId, customer_id: customerId, template_id: templateId, channel, purpose, dedupe_key: randomUUID(), to_address: to, body: "Halo Rani", variables: JSON.stringify({ nama: "Rani\r\nBcc: x@evil.id" }), send_after: T0 })
      .returning("id")
      .executeTakeFirstOrThrow();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
    const save = (name: string, channel: "email" | "whatsapp", purpose: "marketing" | "transactional") =>
      saveTemplate(crm, menu.merchantId, null, { name, channel, purpose, subject: channel === "email" ? "Kabar Nostro untuk {{nama}}" : null, body: "Halo {{nama}}", providerTemplateName: channel === "whatsapp" ? "promo_v1" : null });
    promoTemplate = await save("Promo email", "email", "marketing");
    accountTemplate = await save("Poin email", "email", "transactional");
    waPromoTemplate = await save("Promo WA", "whatsapp", "marketing");
    await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).where("merchant_id", "=", menu.merchantId).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const detail = { orderNo: "A-001", branch: "Nostro Cafe", lines: [{ name: "Kopi", qty: 1, lineTotal: 20_000, depth: 0 }], subtotal: 20_000, discount: 0, total: 20_000, link: "https://servana.example.id/order/nostro/s/ABC" };
  const struk = async (customerId: string, to: string) => {
    const { id } = await queue(customerId, to, "transactional");
    await db.updateTable("crm_messages").set({ receipt: JSON.stringify(detail), subject: "Struk pesanan A-001 di Nostro Cafe" }).where("id", "=", id).execute();
    return id;
  };
  const full = (id: string) => db.selectFrom("crm_messages").select(["status", "error", "send_after", "claimed_at"]).where("id", "=", id).executeTakeFirstOrThrow();
  /** Emails the provider already took today, from any merchant. */
  const sentToday = async (n: number, when = T0) => {
    const { customerId, email } = await customer();
    for (let i = 0; i < n; i++) {
      await db.insertInto("crm_messages").values({ merchant_id: menu.merchantId, customer_id: customerId, template_id: accountTemplate, channel: "email", purpose: "transactional", dedupe_key: randomUUID(), to_address: email, body: "x", status: "sent", sent_at: when }).execute();
    }
  };
  const resetDay = () => db.deleteFrom("crm_messages").where("status", "in", ["sent", "queued", "failed", "suppressed"]).execute();

  it("sends a struk before a promo, and the promo only with what the reserve leaves", async () => {
    await resetDay();
    // Limit 4, reserve 2: a promo may go while fewer than 2 went today; a struk while fewer than 4. The struk goes first, so the promo is still within it.
    const { customerId, email } = await customer();
    const promo = await queue(customerId, email, "marketing");
    const receipt = await struk(customerId, email);
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, at(1), 100, { sender: lookup(), env, budget });
    expect(sender.sent.map((m) => m.id)).toEqual([receipt, promo.id]);
  });

  it("holds a promo for tomorrow once only the struk reserve is left, says why, and sends a struk", async () => {
    await resetDay();
    await sentToday(2);
    const { customerId, email } = await customer();
    const promo = await queue(customerId, email, "marketing");
    const receipt = await struk(customerId, email);
    const sender = new Capture();
    const result = await dispatchDueMessages(crm, sender, at(1), 100, { sender: lookup(), env, budget });
    expect(sender.sent.map((m) => m.id)).toEqual([receipt]);
    expect(result.waiting).toBe(1);
    expect(await full(promo.id)).toMatchObject({ status: "queued", error: "Ditunda: batas email harian platform sudah tercapai. Dikirim otomatis besok.", send_after: new Date("2026-11-06T00:00:00Z"), claimed_at: null });
    // Tomorrow it goes.
    const next = new Capture();
    await dispatchDueMessages(crm, next, new Date("2026-11-06T03:00:00Z"), 100, { sender: lookup(), env, budget });
    expect(next.sent.map((m) => m.id)).toContain(promo.id);
  });

  it("holds a struk for tomorrow when the whole day's budget is spent, and counts every merchant together", async () => {
    await resetDay();
    await sentToday(4);
    const { customerId, email } = await customer();
    const receipt = await struk(customerId, email);
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, at(1), 100, { sender: lookup(), env, budget });
    expect(sender.sent).toEqual([]);
    expect(await full(receipt)).toMatchObject({ status: "queued", send_after: new Date("2026-11-06T00:00:00Z") });
    // Yesterday's emails do not count today.
    await resetDay();
    await sentToday(4, new Date("2026-11-04T20:00:00Z"));
    const again = await struk(customerId, email);
    const next = new Capture();
    await dispatchDueMessages(crm, next, at(2), 100, { sender: lookup(), env, budget });
    expect(next.sent.map((m) => m.id)).toEqual([again]);
  });

  it("keeps a WhatsApp message out of the email count", async () => {
    await resetDay();
    const { customerId, email } = await customer();
    for (let i = 0; i < 5; i++) await db.insertInto("crm_messages").values({ merchant_id: menu.merchantId, customer_id: customerId, template_id: waPromoTemplate, channel: "whatsapp", purpose: "transactional", dedupe_key: randomUUID(), to_address: "+6281300000009", body: "x", status: "sent", sent_at: T0 }).execute();
    const receipt = await struk(customerId, email);
    const sender = new Capture();
    await dispatchDueMessages(crm, sender, at(1), 100, { sender: lookup(), env, budget });
    expect(sender.sent.map((m) => m.id)).toEqual([receipt]);
  });

  it("counts again before each email, so sends from a pass running at the same time are in the count", async () => {
    await resetDay();
    const { customerId, email } = await customer();
    const first = await struk(customerId, email);
    const second = await struk(customerId, email);
    // While the first goes out, another pass sends three more: the day's limit of 4 is then reached with the first.
    const sender = new Capture();
    const original = sender.send.bind(sender);
    sender.send = async (message) => {
      const result = await original(message);
      if (sender.sent.length === 1) await sentToday(3);
      return result;
    };
    const result = await dispatchDueMessages(crm, sender, at(1), 100, { sender: lookup(), env, budget });
    expect(sender.sent).toHaveLength(1);
    expect(result.waiting).toBe(1);
    expect(await full(second)).toMatchObject({ status: "queued", error: "Ditunda: batas email harian platform sudah tercapai. Dikirim otomatis besok." });
    expect(sender.sent[0].id).toBe(first);
  });
});
