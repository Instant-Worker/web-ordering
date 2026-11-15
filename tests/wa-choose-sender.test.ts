import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { dispatchDueMessages, expireStalePromos, saveCampaign, saveTemplate } from "@/server/crm/messaging";
import { saveSegment } from "@/server/crm/segments";
import { OpenWaSessionDown } from "@/server/crm/providers/openwa";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { waGuardConfig } from "@/server/crm/wa-guard";
import type { WhatsAppGuard } from "@/server/crm/wa-sender-state";
import { campaignStatus, SHARED_NUMBER_NOTE } from "@/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu, allWroteFirst } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { chooseSender, numberView } = await import("@/server/whatsapp/choose-sender");
const { resolveChannel } = await import("@/server/whatsapp/channels");

/*
 * The sender picker and the per-number queue (ADR-091, #745 part b): a merchant's own number when it is
 * connected, otherwise Servana's, for promos too; an automatic pause holds a merchant's promos on its
 * own number; the shared number's day is shared out merchant by merchant. No real WhatsApp: OpenWA is a
 * recording transport and the shared number a scripted sender.
 */

const SHARED = "servana";
const ENV = { NODE_ENV: "test", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: SHARED };
const T0 = new Date("2026-11-03T03:00:00Z"); // 10.00 WIB
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

class Scripted implements MessageSender {
  readonly channels = ["whatsapp", "email"] as const;
  sent: OutgoingMessage[] = [];
  down = false;
  async send(message: OutgoingMessage) {
    if (this.down) throw new OpenWaSessionDown("session not ready");
    this.sent.push(message);
    return { providerMessageId: `s-${this.sent.length}` };
  }
}

describe.skipIf(!testDatabaseUrl)("sender picker and per-number queue", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let a: Menu;
  let b: Menu;
  let sharedId: string;
  const templates: Record<string, { promo: string; account: string }> = {};
  let sessions: string[] = [];
  const transport = async (request: { url: string }) => {
    sessions.push(/sessions\/([^/]+)\//.exec(request.url)?.[1] ?? "?");
    return { status: 201, body: JSON.stringify({ messageId: `o-${sessions.length}` }), headers: {} };
  };
  let seq = 0;
  const guard = (config = waGuardConfig({})): WhatsAppGuard => ({ config, senderKey: SHARED, random: () => 0.5 });
  const own = async (m: Menu, state: string, session = `own-${m.merchantId.slice(0, 8)}`) => {
    await db.deleteFrom("whatsapp_channels").where("merchant_id", "=", m.merchantId).execute();
    return (await db.insertInto("whatsapp_channels").values({ merchant_id: m.merchantId, session_id: session, state }).returning(["id", "session_id"]).executeTakeFirstOrThrow());
  };
  const queue = async (m: Menu, purpose: "marketing" | "transactional") => {
    const phone = `+62812770${String(++seq).padStart(5, "0")}`;
    const customerId = (await identifyCustomer(crm, m.merchantId, { phone }, T0))!.customerId;
    await recordConsent(crm, m.merchantId, customerId, "whatsapp", true, "checkout", null, T0);
    await allWroteFirst(crm, T0);
    const t = templates[m.merchantId];
    return (
      await db
        .insertInto("crm_messages")
        .values({ merchant_id: m.merchantId, customer_id: customerId, template_id: purpose === "marketing" ? t.promo : t.account, channel: "whatsapp", purpose, dedupe_key: randomUUID(), to_address: phone, body: "Halo Kak", send_after: new Date(T0.getTime() + seq) })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  };
  const row = (id: string) => db.selectFrom("crm_messages").select(["status", "channel_id"]).where("id", "=", id).executeTakeFirstOrThrow();
  const tick = (sender: Scripted, seconds: number, g = guard()) => dispatchDueMessages(crm, sender, at(seconds), 100, { whatsAppGuard: g, env: ENV, transport: transport as never });
  const pick = (m: Menu | null, kind: "promo" | "otp" | "keyword_reply", purpose: "marketing" | "transactional", sender = new Scripted(), extra: { replyTo?: string } = {}) =>
    chooseSender(db, { merchantId: m?.merchantId ?? null, purpose, kind, now: at(1), ...extra }, { shared: { sender, guard: guard() }, env: ENV, transport: transport as never });

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    a = await seedMerchant(db, "kopi-a");
    b = await seedMerchant(db, "teh-b");
    sharedId = (await resolveChannel(db, SHARED, ENV))!.channelId;
    for (const m of [a, b]) {
      const save = (name: string, purpose: "marketing" | "transactional") => saveTemplate(crm, m.merchantId, null, { name, channel: "whatsapp", purpose, subject: null, body: "Halo {{nama}}", providerTemplateName: null });
      templates[m.merchantId] = { promo: await save("Promo", "marketing"), account: await save("Struk", "transactional") };
    }
    await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).execute();
  });
  beforeEach(async () => {
    await db.deleteFrom("crm_messages").execute();
    await db.deleteFrom("crm_whatsapp_senders").execute();
    await db.deleteFrom("crm_whatsapp_offline_periods").execute();
    await db.updateTable("whatsapp_channels").set({ state: "connected" }).where("id", "=", sharedId).execute();
    await db.deleteFrom("whatsapp_channels").where("merchant_id", "is not", null).execute();
    sessions = [];
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("picks the merchant's own number when connected, for every kind", async () => {
    const channel = await own(a, "connected");
    for (const [kind, purpose] of [["promo", "marketing"], ["otp", "transactional"]] as const) {
      expect(await pick(a, kind, purpose)).toMatchObject({ ok: true, via: "merchant", channelId: channel.id, senderKey: channel.session_id, reason: "merchant_connected" });
    }
    // Another merchant is not touched by it.
    expect(await pick(b, "promo", "marketing")).toMatchObject({ ok: true, via: "shared", channelId: sharedId, reason: "merchant_none" });
  });

  it("falls to Servana's number for every kind, promos included, when the own number is disconnected or blocked", async () => {
    for (const state of ["disconnected", "blocked"] as const) {
      await own(a, state);
      for (const [kind, purpose] of [["promo", "marketing"], ["otp", "transactional"]] as const) {
        expect(await pick(a, kind, purpose)).toMatchObject({ ok: true, via: "shared", channelId: sharedId, reason: `merchant_${state}` });
      }
      expect(await numberView(db, a.merchantId, at(1), ENV)).toMatchObject({ via: "shared", fellBack: true });
    }
    // A number never scanned is "none", not "terputus": no label.
    await own(a, "pending");
    expect(await pick(a, "promo", "marketing")).toMatchObject({ via: "shared", reason: "merchant_none" });
    expect(await numberView(db, a.merchantId, at(1), ENV)).toMatchObject({ via: "shared", fellBack: false });
  });

  it("has no sender only when neither number is connected, and the label goes when the own number is back", async () => {
    await own(a, "disconnected");
    await db.updateTable("whatsapp_channels").set({ state: "disconnected" }).where("id", "=", sharedId).execute();
    expect(await pick(a, "promo", "marketing")).toEqual({ ok: false, reason: "no_connected_channel" });
    expect(await numberView(db, a.merchantId, at(1), ENV)).toEqual({ via: null, fellBack: false });
    await db.updateTable("whatsapp_channels").set({ state: "connected" }).where("merchant_id", "=", a.merchantId).execute();
    expect(await numberView(db, a.merchantId, at(1), ENV)).toMatchObject({ via: "merchant", fellBack: false });
  });

  it("holds a promo on a paused own number instead of moving it, and lets a receipt through", async () => {
    const channel = await own(a, "connected");
    await db.insertInto("crm_whatsapp_senders").values({ sender_key: channel.session_id, paused_until: at(3600), paused_reason: "failure_rate", paused_at: at(0) }).execute();
    expect(await pick(a, "promo", "marketing")).toEqual({ ok: false, reason: "paused" });
    expect(await pick(a, "otp", "transactional")).toMatchObject({ ok: true, via: "merchant" });
    // In the queue: A's promo waits, B's goes by Servana's number, A's receipt by A's own.
    const promoA = await queue(a, "marketing");
    const promoB = await queue(b, "marketing");
    const receiptA = await queue(a, "transactional");
    const shared = new Scripted();
    await tick(shared, 1);
    expect((await row(promoA)).status).toBe("queued");
    expect(shared.sent.map((m) => m.id)).toEqual([promoB]);
    expect(sessions).toEqual([channel.session_id]);
    expect(await row(receiptA)).toMatchObject({ status: "sent", channel_id: channel.id });
    expect(await row(promoB)).toMatchObject({ status: "sent", channel_id: sharedId });
  });

  it("sends A's promo by A's own number once it is connected, by Servana's while it is not, and the pause on Servana's holds only what falls there", async () => {
    const channel = await own(a, "disconnected");
    const first = await queue(a, "marketing");
    const shared = new Scripted();
    await tick(shared, 1);
    expect(shared.sent.map((m) => m.id)).toEqual([first]);
    expect((await row(first)).channel_id).toBe(sharedId);
    await db.updateTable("whatsapp_channels").set({ state: "connected" }).where("id", "=", channel.id).execute();
    const second = await queue(a, "marketing");
    await tick(shared, 5);
    expect(shared.sent).toHaveLength(1);
    expect(sessions).toEqual([channel.session_id]);
    expect((await row(second)).channel_id).toBe(channel.id);
    // Servana's number paused: B's promo (shared) waits; A's own number still sends.
    await db.updateTable("crm_whatsapp_senders").set({ paused_until: at(7200), paused_reason: "failure_rate", paused_at: at(0) }).where("sender_key", "=", SHARED).execute();
    const promoB = await queue(b, "marketing");
    const third = await queue(a, "marketing");
    await tick(shared, 70);
    expect((await row(promoB)).status).toBe("queued");
    expect((await row(third)).status).toBe("sent");
  });

  it("shares Servana's day between merchants turn by turn, so one with a long queue does not starve the other", async () => {
    const config = waGuardConfig({ WA_PROMO_DAILY_LIMIT: "4", WA_PROMO_WARMUP: "4" });
    const mine = new Set<string>();
    for (let n = 0; n < 6; n++) mine.add(await queue(a, "marketing"));
    for (let n = 0; n < 6; n++) await queue(b, "marketing");
    const shared = new Scripted();
    for (let n = 0; n < 6; n++) await tick(shared, 1 + n * 61, guard(config));
    expect(shared.sent).toHaveLength(4);
    const fromA = shared.sent.filter((m) => mine.has(m.id)).length;
    expect([fromA, shared.sent.length - fromA]).toEqual([2, 2]);
  });

  it("still reaches the 23rd merchant in Servana's turn order when 22 before it have nothing to send (review of #769)", async () => {
    let n = 0;
    const idle = async () => {
      const m = await seedMerchant(db, `idle-${++n}-${randomUUID().slice(0, 6)}`);
      const template = await saveTemplate(crm, m.merchantId, null, { name: "Promo", channel: "whatsapp", purpose: "marketing", subject: null, body: "Halo {{nama}}", providerTemplateName: null });
      await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).where("id", "=", template).execute();
      const phone = `+62812880${String(++seq).padStart(5, "0")}`;
      const customerId = (await identifyCustomer(crm, m.merchantId, { phone }, T0))!.customerId;
      // Consented, queued, but the guest's branch is at midnight: the merchant's page has rows and none may go now.
      await recordConsent(crm, m.merchantId, customerId, "whatsapp", true, "checkout", null, T0);
      await db.insertInto("crm_messages").values({ merchant_id: m.merchantId, customer_id: customerId, template_id: template, channel: "whatsapp", purpose: "marketing", dedupe_key: randomUUID(), to_address: phone, body: "Halo", send_after: new Date(T0.getTime() + seq) }).execute();
    };
    for (let i = 0; i < 22; i++) await idle();
    const last = await queue(b, "marketing");
    // b sent most recently on Servana's number, so it comes after the 22 that never sent.
    await db.insertInto("crm_messages").values({ merchant_id: b.merchantId, customer_id: (await db.selectFrom("crm_messages").select("customer_id").where("id", "=", last).executeTakeFirstOrThrow()).customer_id, template_id: templates[b.merchantId].promo, channel: "whatsapp", purpose: "marketing", dedupe_key: randomUUID(), to_address: "+628128800000", body: "Halo", status: "sent", sent_at: at(-3600), send_after: at(-3700) }).execute();
    const shared = new Scripted();
    // Everyone but b is at midnight in their branch's zone (São Paulo), while b has none: Jakarta, ten in the morning.
    const timeZones = async (merchantId: string): Promise<{ byStore: Record<string, string>; firstStoreId: string | null }> => (merchantId === b.merchantId ? { byStore: {}, firstStoreId: null } : { byStore: { s: "America/Sao_Paulo" }, firstStoreId: "s" });
    await tick(shared, 1, { ...guard(), timeZones });
    expect(shared.sent.map((m) => m.id)).toEqual([last]);
  });

  it("leaves a message queued, without using an attempt, when neither number is connected", async () => {
    await db.updateTable("whatsapp_channels").set({ state: "disconnected" }).where("id", "=", sharedId).execute();
    const receipt = await queue(a, "transactional");
    const shared = new Scripted();
    expect(await tick(shared, 1)).toMatchObject({ sent: 0, waiting: 1 });
    expect(shared.sent).toHaveLength(0);
    expect(await db.selectFrom("crm_messages").select(["status", "attempts"]).where("id", "=", receipt).executeTakeFirstOrThrow()).toEqual({ status: "queued", attempts: 0 });
  });

  it("expires a promo after 24 hours only when the merchant's own number is down too (D15)", async () => {
    const segmentId = await saveSegment(crm, a.merchantId, null, { name: "Semua", description: null, rules: { minOrders: 0 } }, T0);
    const bSegment = await saveSegment(crm, b.merchantId, null, { name: "Semua", description: null, rules: { minOrders: 0 } }, T0);
    const promoOf = async (m: Menu, seg: string) => {
      const campaignId = await saveCampaign(crm, m.merchantId, null, { name: "Promo", segmentId: seg, templateId: templates[m.merchantId].promo, voucherProgramId: null, holdoutPercent: 0, attributionDays: 7 });
      const id = await queue(m, "marketing");
      await db.updateTable("crm_messages").set({ campaign_id: campaignId, created_at: at(0) }).where("id", "=", id).execute();
      return id;
    };
    await own(a, "connected");
    const kept = await promoOf(a, segmentId);
    const lost = await promoOf(b, bSegment);
    await db.insertInto("crm_whatsapp_offline_periods").values({ started_at: at(0) }).execute();
    await expireStalePromos(crm, at(25 * 3600));
    expect((await row(kept)).status).toBe("queued");
    expect((await row(lost)).status).toBe("suppressed");
    await db.updateTable("whatsapp_channels").set({ state: "disconnected" }).where("merchant_id", "=", a.merchantId).execute();
    await expireStalePromos(crm, at(25 * 3600));
    expect((await row(kept)).status).toBe("suppressed");
  });

  it("answers a keyword on the number the guest wrote to, and falls to Servana's when that one is down", async () => {
    const channel = await own(a, "connected");
    expect(await pick(a, "keyword_reply", "transactional", new Scripted(), { replyTo: channel.id })).toMatchObject({ via: "merchant", reason: "reply_channel" });
    await db.updateTable("whatsapp_channels").set({ state: "blocked" }).where("id", "=", channel.id).execute();
    expect(await pick(a, "keyword_reply", "transactional", new Scripted(), { replyTo: channel.id })).toMatchObject({ via: "shared", reason: "reply_channel_down" });
  });

  it("answers a keyword on the shared number when the own session was reported down, though its state still says connected (review of #769)", async () => {
    const channel = await own(a, "connected");
    await db.insertInto("crm_whatsapp_senders").values({ sender_key: channel.session_id, paused_until: at(3600), paused_reason: "session_down", paused_at: at(0) }).execute();
    expect(await pick(a, "keyword_reply", "transactional", new Scripted(), { replyTo: channel.id })).toMatchObject({ via: "shared", reason: "reply_channel_down" });
  });

  it("keeps a connected channel ahead of a newer one that is not, so the order of the route is not redundant (review of #769)", async () => {
    const old = await own(a, "connected", "own-live");
    await db.updateTable("whatsapp_channels").set({ created_at: at(-3600) }).where("id", "=", old.id).execute();
    await db.insertInto("whatsapp_channels").values({ merchant_id: a.merchantId, session_id: "own-replaced", state: "disconnected", created_at: at(60) }).execute();
    expect(await pick(a, "otp", "transactional")).toMatchObject({ via: "merchant", senderKey: "own-live" });
  });

  it("gives a merchant with two connected channels one turn, on the newest (review of #769)", async () => {
    const old = await own(a, "connected", "own-old");
    await db.updateTable("whatsapp_channels").set({ created_at: at(-3600) }).where("id", "=", old.id).execute();
    await db.insertInto("whatsapp_channels").values({ merchant_id: a.merchantId, session_id: "own-new", state: "connected", created_at: at(60) }).execute();
    const { upOwnChannels } = await import("@/server/whatsapp/channels");
    const mine = (await upOwnChannels(db, at(1))).filter((c) => c.merchantId === a.merchantId);
    expect(mine.map((c) => c.sessionId)).toEqual(["own-new"]);
  });

  it("does not spend a style-test allowance when no number can send (review of #769)", async () => {
    await db.updateTable("whatsapp_channels").set({ state: "disconnected" }).where("id", "=", sharedId).execute();
    const { sendStyleTest } = await import("@/server/crm/style-test");
    const spend = vi.fn(async () => ({ allowed: true }));
    await expect(
      sendStyleTest(crm, new Scripted(), { merchantSlug: "x", merchantId: a.merchantId, key: "auto.first_order.santai", channel: "whatsapp", to: "+6281234567890", firstName: "Rani", nonce: "n0nce-abcdefghijklmnop", now: at(1), emailSender: null, spend, env: ENV }),
    ).rejects.toThrow("belum tersambung");
    expect(spend).not.toHaveBeenCalled();
  });

  it("names the number a waiting promo waits for, and keeps the Studio texts the owner wrote", () => {
    const campaign = { status: "sent", channel: "whatsapp", counts: { queued: 2, sent: 0, delivered: 0, read: 0 } };
    // No number carries it: waits for WhatsApp, and there is no number to name (#787 T1).
    expect(campaignStatus(campaign, false, null, null, null)).toEqual({ label: "Menunggu WhatsApp tersambung", tone: "warn" });
    // A number that will carry it is named where the promo waits for its hours.
    const gate = { inHours: false, capped: false, paused: false, stoppedForDay: false, resumeAt: "09.00", resumeTomorrow: false } as never;
    expect(campaignStatus(campaign, true, gate, null, "shared").detail).toContain("Pengirim: nomor Servana.");
    expect(campaignStatus(campaign, true, gate, null, "merchant").detail).toContain("nomor cabang");
    expect(SHARED_NUMBER_NOTE).toBe("Sementara dikirim lewat nomor Servana. Nomor WhatsApp toko terputus.");
  });
});

describe("one way out for WhatsApp (guard, QA T4)", () => {
  const files = (readdirSync("src", { recursive: true }) as string[]).map((f) => `src/${String(f).split("\\").join("/")}`).filter((f) => /\.tsx?$/.test(f));
  const text = (f: string) => readFileSync(f, "utf8");
  // Adapters and email-only senders; everything else that calls `.send(` for WhatsApp must ask chooseSender.
  const EMAIL_ONLY = new Set(["src/server/crm/email-optin.ts", "src/server/crm/sender.ts", "src/app/admin/(app)/m/[merchant]/staff/actions.ts", "src/server/staff/invite-email.ts", "src/server/auth/reset-email.ts", "src/server/platform/gateway-alerts.ts"]);

  it("builds an OpenWA sender only in the provider factory and the picker", () => {
    const builders = files.filter((f) => /new OpenWaWhatsAppSender\(/.test(text(f))).sort();
    expect(builders).toEqual(["src/server/crm/providers/index.ts", "src/server/whatsapp/choose-sender.ts"]);
  });

  it("tells the owner a paused promo is paused, not disconnected (review of #769)", () => {
    expect(text("src/server/crm/messaging.ts")).toMatch(/chosen\.reason === "paused" \? PROMO_PAUSED/);
  });

  it("lets the picker read no process-wide environment (review of #769)", () => {
    expect(text("src/server/whatsapp/choose-sender.ts")).not.toMatch(/process\.env/);
  });

  it("asks chooseSender in every file that sends a message", () => {
    const senders = files.filter((f) => /\bsender\.send\(|options\.sender\.send\(/.test(text(f)) && !EMAIL_ONLY.has(f));
    expect(senders.length).toBeGreaterThanOrEqual(6);
    expect(senders.filter((f) => !text(f).includes("chooseSender("))).toEqual([]);
  });
});
