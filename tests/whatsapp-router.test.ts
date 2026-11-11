import { createHmac, randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { openWaDirectTextChat, openWaMessageTime } from "@/server/crm/providers/openwa-inbound";
import { freshDatabase, seedMerchant, seedPromo, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { handleOpenWaInbound } = await import("@/server/whatsapp/inbound/router");
const { resolveChannel } = await import("@/server/whatsapp/channels");

/*
 * The inbound WhatsApp router (ADR-091, #745 part a): channels, age, duplicates, group shapes and the
 * rate per sender. Group and broadcast bodies are SYNTHETIC: no real OpenWA 0.25.0 group fixture exists
 * yet (assumption A2), so criterion 10 of the CRM spec is not proved by these tests.
 */

const SECRET = "whk-0123456789abcdef0123456789";
const SHARED = "servana";
const OWN = "kopi-own";
const ENV = { NODE_ENV: "test", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: SHARED, OPENWA_WEBHOOK_SECRET: SECRET };
const T0 = new Date("2026-11-03T05:00:00Z");
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

class Capture implements MessageSender {
  readonly channels = ["whatsapp"] as const;
  readonly sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: `wa-${this.sent.length}` };
  }
}

describe.skipIf(!testDatabaseUrl)("inbound router", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let kopi: Menu;
  let teh: Menu;
  let seq = 0;
  const phone = () => `+62813880${String(++seq).padStart(5, "0")}`;
  const names = async (merchantId: string) => ({ fallback: merchantId === kopi.merchantId ? "Kopi Tiga" : "Teh Dua", byStore: {} });

  const delivery = (number: string, text: string, o: { id?: string; session?: string; at?: Date; data?: Record<string, unknown>; top?: Record<string, unknown> } = {}) => {
    const id = o.id ?? randomUUID();
    const when = o.at ?? T0;
    const chat = `${number.slice(1)}@c.us`;
    const body = {
      event: "message.received",
      timestamp: when.toISOString(),
      sessionId: o.session ?? SHARED,
      idempotencyKey: id,
      deliveryId: randomUUID(),
      data: { id, chatId: chat, from: chat, to: "6281100000000@c.us", body: text, type: "chat", fromMe: false, timestamp: Math.floor(when.getTime() / 1000), ...o.data },
      ...o.top,
    };
    return body;
  };
  /** OpenWA stand-in: records the URL of each send and answers like a session that took it. */
  const urls: string[] = [];
  const transport = async (request: { url: string }) => {
    urls.push(request.url);
    return { status: 201, body: JSON.stringify({ messageId: `m-${urls.length}` }), headers: {} };
  };
  const post = (body: unknown, now = T0, sender: MessageSender | null = null) => {
    const raw = JSON.stringify(body);
    const signature = `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
    return handleOpenWaInbound(db, { signature, body, raw }, ENV, now, { sender, senderNames: names }, transport as never);
  };
  const member = async (m: Menu, number: string) => {
    const customerId = (await identifyCustomer(crm, m.merchantId, { phone: number }, T0))!.customerId;
    await recordConsent(crm, m.merchantId, customerId, "whatsapp", true, "checkout", null, T0);
    return customerId;
  };
  const granted = async (m: Menu, customerId: string) =>
    (await db.selectFrom("crm_current_consents").select("granted").where("merchant_id", "=", m.merchantId).where("customer_id", "=", customerId).where("channel", "=", "whatsapp").where("purpose", "=", "marketing").executeTakeFirstOrThrow()).granted;
  const outcomeOf = async (id: string) => (await db.selectFrom("whatsapp_inbound_events").select(["outcome", "channel_id"]).where("provider_message_id", "=", id).executeTakeFirst()) ?? null;

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    kopi = await seedMerchant(db, "kopi-tiga");
    teh = await seedMerchant(db, "teh-dua");
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("makes the Servana channel from the environment once, and knows no other session", async () => {
    const first = await resolveChannel(db, SHARED, ENV);
    expect(first).toMatchObject({ scope: { kind: "shared" }, state: "connected", sessionId: SHARED, senderKey: SHARED, config: { baseUrl: "http://openwa:2785", sessionId: SHARED } });
    expect((await resolveChannel(db, SHARED, ENV))?.channelId).toBe(first!.channelId);
    expect(await resolveChannel(db, "someone-else", ENV)).toBeNull();
    expect(await resolveChannel(db, SHARED, { ...ENV, OPENWA_API_KEY: undefined })).toBeNull();
    expect(await db.selectFrom("whatsapp_channels").select("id").where("session_id", "=", SHARED).execute()).toHaveLength(1);
  });

  it("fills the Servana channel's phone from WHATSAPP_SENDER_NUMBER, so the echo guard works (#1158)", async () => {
    await db.updateTable("whatsapp_channels").set({ phone: null }).where("session_id", "=", SHARED).execute();
    expect((await resolveChannel(db, SHARED, ENV))?.phone).toBeNull(); // not set: nothing is made up
    const filled = await resolveChannel(db, SHARED, { ...ENV, WHATSAPP_SENDER_NUMBER: "087897747283" });
    expect(filled?.phone).toBe("+6287897747283");
    expect((await db.selectFrom("whatsapp_channels").select("phone").where("session_id", "=", SHARED).executeTakeFirstOrThrow()).phone).toBe("+6287897747283");
  });

  it("maps a second session to its merchant, and a session in no row is other_channel", async () => {
    const channel = await db.insertInto("whatsapp_channels").values({ merchant_id: kopi.merchantId, session_id: OWN, state: "connected" }).returning("id").executeTakeFirstOrThrow();
    expect(await resolveChannel(db, OWN, ENV)).toMatchObject({ channelId: channel.id, scope: { kind: "merchant", merchantId: kopi.merchantId } });
    const id = randomUUID();
    expect(await post(delivery(phone(), "halo", { id, session: OWN }))).toEqual({ status: 200, outcome: "not_keyword" });
    expect(await outcomeOf(id)).toEqual({ outcome: "not_keyword", channel_id: channel.id });
    const stranger = randomUUID();
    expect(await post(delivery(phone(), "halo", { id: stranger, session: "unknown" }))).toEqual({ status: 200, outcome: "other_channel" });
    expect(await outcomeOf(stranger)).toEqual({ outcome: "other_channel", channel_id: null });
  });

  it("drops a signed body older than 5 minutes or ahead of the clock, and applies a fresh one", async () => {
    const number = phone();
    const old = randomUUID();
    expect(await post(delivery(number, "halo", { id: old, at: minutes(-6) }))).toEqual({ status: 200, outcome: "stale" });
    expect(await outcomeOf(old)).toMatchObject({ outcome: "stale" });
    // The replay of the same captured body is a duplicate, not a second row.
    expect(await post(delivery(number, "halo", { id: old, at: minutes(-6) }))).toEqual({ status: 200, outcome: "duplicate" });
    expect(await post(delivery(number, "halo", { at: minutes(2) }))).toEqual({ status: 200, outcome: "stale" });
    expect(await post(delivery(number, "halo", { at: minutes(-4) }))).toEqual({ status: 200, outcome: "not_keyword", reply: "no_sender" });
    // No time at all is stale too: nothing proves it is not a replay.
    const noTime = delivery(number, "halo");
    delete (noTime as { timestamp?: string }).timestamp;
    delete (noTime.data as { timestamp?: number }).timestamp;
    expect(await post(noTime)).toEqual({ status: 200, outcome: "stale" });
  });

  it("reads the message time from data.timestamp in seconds or milliseconds, else the body's", () => {
    expect(openWaMessageTime({ data: { timestamp: 1792513569 } })?.toISOString()).toBe("2026-10-20T16:26:09.000Z");
    expect(openWaMessageTime({ data: { timestamp: 1792513569000 } })?.toISOString()).toBe("2026-10-20T16:26:09.000Z");
    expect(openWaMessageTime({ timestamp: "2026-10-20T16:26:09.365Z", data: {} })?.getTime()).toBe(Date.parse("2026-10-20T16:26:09.365Z"));
    expect(openWaMessageTime({ data: { timestamp: "nonsense" }, timestamp: "also" })).toBeNull();
  });

  it("answers an old BERHENTI by withdrawing consent without a reply, and answers a fresh one", async () => {
    const number = phone();
    const customer = await member(kopi, number);
    await seedPromo(db, { merchantId: kopi.merchantId, customerId: customer, phone: number });
    const sender = new Capture();
    expect(await post(delivery(number, "BERHENTI", { at: minutes(-30) }), T0, sender)).toMatchObject({ status: 200, outcome: "promo_stopped" });
    expect(await granted(kopi, customer)).toBe(false);
    expect(sender.sent).toHaveLength(0);
    const other = phone();
    await seedPromo(db, { merchantId: kopi.merchantId, customerId: await member(kopi, other), phone: other });
    expect(await post(delivery(other, "stop", {}), T0, sender)).toEqual({ status: 200, outcome: "promo_stopped", reply: "sent" });
    expect(sender.sent).toHaveLength(1);
    const event = await db.selectFrom("whatsapp_inbound_events").select(["reply_key", "reply_status", "payload"]).where("from_phone", "=", other).executeTakeFirstOrThrow();
    expect(event).toMatchObject({ reply_key: "stop", reply_status: "sent" });
    expect(JSON.stringify(event)).not.toContain("Baik, Anda");
  });

  it("allows 6 messages a minute and 30 an hour per sender, in silence, but never counts BERHENTI", async () => {
    const number = phone();
    const sender = new Capture();
    // The first one is answered with the once-a-day notice; the rest of the flood is silent either way.
    for (let n = 0; n < 6; n++) expect(await post(delivery(number, "halo"), T0, sender)).toEqual(n === 0 ? { status: 200, outcome: "not_keyword", reply: "sent" } : { status: 200, outcome: "not_keyword" });
    const seventh = randomUUID();
    expect(await post(delivery(number, "halo", { id: seventh }), T0, sender)).toEqual({ status: 200, outcome: "rate_limited" });
    expect(await outcomeOf(seventh)).toMatchObject({ outcome: "rate_limited" });
    // A resend of the dropped one costs nothing and is not a second row.
    expect(await post(delivery(number, "halo", { id: seventh }), T0, sender)).toEqual({ status: 200, outcome: "duplicate" });
    // The next minute opens again; the hour keeps its own count.
    for (let m = 1; m <= 4; m++) for (let n = 0; n < 6; n++) await post(delivery(number, "halo", { at: minutes(m) }), minutes(m), sender);
    expect(await post(delivery(number, "halo", { at: minutes(5) }), minutes(5), sender)).toEqual({ status: 200, outcome: "rate_limited" });
    expect(sender.sent).toHaveLength(1);
    // BERHENTI from the same sender, in the same minute, still works and is answered.
    const customer = await member(kopi, number);
    await seedPromo(db, { merchantId: kopi.merchantId, customerId: customer, phone: number });
    expect(await post(delivery(number, "BERHENTI", { at: minutes(5) }), minutes(5), sender)).toEqual({ status: 200, outcome: "promo_stopped", reply: "sent" });
    expect(await granted(kopi, customer)).toBe(false);
    // Another sender, and the same sender on another channel, have their own count.
    expect(await post(delivery(phone(), "halo"), T0)).toEqual({ status: 200, outcome: "not_keyword", reply: "no_sender" });
    expect(await post(delivery(number, "halo", { session: OWN, at: minutes(5) }), minutes(5))).toEqual({ status: 200, outcome: "not_keyword" });
  });

  it("counts a LID sender before asking OpenWA who it is", async () => {
    const lid = "152823694999001@lid";
    let asked = 0;
    const transport = async () => {
      asked += 1;
      return { status: 200, body: JSON.stringify({ phone: null }) };
    };
    const lidMessage = () => delivery("+6287832132821", "halo", { data: { from: lid, chatId: lid, isLidSender: true } });
    const run = (body: unknown) => {
      const raw = JSON.stringify(body);
      return handleOpenWaInbound(db, { signature: `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`, body, raw }, ENV, T0, undefined, transport);
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let n = 0; n < 6; n++) expect(await run(lidMessage())).toEqual({ status: 200, outcome: "unrecognised" });
    expect(await run(lidMessage())).toEqual({ status: 200, outcome: "rate_limited" });
    warn.mockRestore();
    // OpenWA was asked once: the miss is kept 60 seconds, and the seventh never reached it.
    expect(asked).toBe(1);
  });

  it("reads only a one-to-one text chat, whatever shape a group or a broadcast takes (synthetic)", async () => {
    const number = phone();
    const customer = await member(kopi, number);
    const chat = `${number.slice(1)}@c.us`;
    const shapes: Array<[string, Record<string, unknown>]> = [
      ["group id", { from: "120363000000000001@g.us", chatId: "120363000000000001@g.us" }],
      ["group chat, member as sender", { chatId: "120363000000000001@g.us" }],
      ["isGroup", { isGroup: true }],
      ["author", { author: chat }],
      ["participant", { participant: chat }],
      ["broadcast", { from: "status@broadcast", chatId: "status@broadcast" }],
      ["newsletter", { from: "120363000000000002@newsletter", chatId: "120363000000000002@newsletter" }],
      ["no chatId", { chatId: undefined }],
      ["sticker", { type: "sticker" }],
      ["picture with a caption", { type: "image", body: "BERHENTI" }],
    ];
    for (const [name, data] of shapes) {
      const body = delivery(number, "BERHENTI", { data });
      expect(openWaDirectTextChat(body), name).toBe(false);
      const result = await post(body);
      expect(["ignored", "unrecognised"], name).toContain(result.outcome);
      expect(result.reply, name).toBeUndefined();
    }
    // None of them withdrew anything; the plain chat does.
    expect(await granted(kopi, customer)).toBe(true);
    expect(openWaDirectTextChat(delivery(number, "x"))).toBe(true);
    expect(openWaDirectTextChat(delivery(number, "x", { data: { type: "text" } }))).toBe(true);
  });

  it("ignores a message from the channel's own number", async () => {
    const own = phone();
    await db.updateTable("whatsapp_channels").set({ phone: own }).where("session_id", "=", SHARED).execute();
    const id = randomUUID();
    expect(await post(delivery(own, "halo", { id }))).toEqual({ status: 200, outcome: "ignored" });
    await db.updateTable("whatsapp_channels").set({ phone: null }).where("session_id", "=", SHARED).execute();
  });

  it("records that a guest wrote first, and not for our own echo, a stale body or a group (ADR-071)", async () => {
    const guest = phone();
    const echo = phone();
    const contact = (n: string) => db.selectFrom("crm_whatsapp_contacts").select("last_inbound_at").where("phone", "=", n).executeTakeFirst();
    expect(await contact(guest)).toBeUndefined();
    await post(delivery(guest, "halo kak"));
    expect((await contact(guest))?.last_inbound_at).toEqual(T0);
    expect(await post(delivery(echo, "halo", { data: { fromMe: true } }))).toMatchObject({ outcome: "not_customer" });
    expect(await contact(echo)).toBeUndefined();
    // A stale body, a group and a broadcast are not a guest writing.
    const late = phone();
    await post(delivery(late, "halo", { at: minutes(-6) }));
    await post(delivery(late, "halo", { data: { isGroup: true } }));
    await post(delivery(late, "halo", { data: { from: "status@broadcast", chatId: "status@broadcast" } }));
    expect(await contact(late)).toBeUndefined();
  });

  it("stops one merchant only on that merchant's own number, and the merchants that wrote over the shared one", async () => {
    const number = phone();
    const atKopi = await member(kopi, number);
    const atTeh = await member(teh, number);
    await seedPromo(db, { merchantId: teh.merchantId, customerId: atTeh, phone: number });
    expect(await post(delivery(number, "BERHENTI", { session: OWN }))).toMatchObject({ status: 200, outcome: "promo_stopped" });
    expect(await granted(kopi, atKopi)).toBe(false);
    expect(await granted(teh, atTeh)).toBe(true);
    // A merchant's number answers on itself (the sender picker), not through the shared sender.
    const sender = new Capture();
    const again = phone();
    await member(kopi, again);
    urls.length = 0;
    expect(await post(delivery(again, "BERHENTI", { session: OWN }), T0, sender)).toEqual({ status: 200, outcome: "promo_stopped", reply: "sent" });
    expect(sender.sent).toHaveLength(0);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain(`/sessions/${OWN}/`);
    expect(await post(delivery(number, "BERHENTI"))).toMatchObject({ status: 200, outcome: "promo_stopped" });
    expect(await granted(teh, atTeh)).toBe(false);
  });

  it("does not read a blocked or unscanned number, yet still applies BERHENTI and answers it from the Servana number (QA F3)", async () => {
    const number = phone();
    const customerId = await member(kopi, number);
    await db.updateTable("whatsapp_channels").set({ state: "blocked" }).where("session_id", "=", OWN).execute();
    const id = randomUUID();
    expect(await post(delivery(number, "POIN", { id, session: OWN }))).toEqual({ status: 200, outcome: "ignored" });
    expect(await outcomeOf(id)).toMatchObject({ outcome: "ignored" });
    const sender = new Capture();
    urls.length = 0;
    expect(await post(delivery(number, "BERHENTI", { session: OWN }), T0, sender)).toMatchObject({ outcome: "promo_stopped", reply: "sent" });
    expect(await granted(kopi, customerId)).toBe(false);
    expect(sender.sent).toHaveLength(1);
    expect(urls).toHaveLength(0);
    await db.updateTable("whatsapp_channels").set({ state: "connected" }).where("session_id", "=", OWN).execute();
  });

  it("writes nothing for a wrong signature, even from a known channel", async () => {
    const id = randomUUID();
    const body = delivery(phone(), "halo", { id });
    const raw = JSON.stringify(body);
    expect(await handleOpenWaInbound(db, { signature: "sha256=" + "0".repeat(64), body, raw }, ENV, T0)).toEqual({ status: 401, outcome: "unauthorized" });
    expect(await outcomeOf(id)).toBeNull();
  });

  it("does not spend the sender's rate on a resend", async () => {
    const number = phone();
    const id = randomUUID();
    expect(await post(delivery(number, "halo", { id }))).toEqual({ status: 200, outcome: "not_keyword", reply: "no_sender" });
    for (let n = 0; n < 8; n++) expect(await post(delivery(number, "halo", { id }))).toEqual({ status: 200, outcome: "duplicate" });
    for (let n = 0; n < 5; n++) expect(await post(delivery(number, "halo"))).toEqual({ status: 200, outcome: "not_keyword", reply: "no_sender" });
  });

  it("lifts a summary lock only through a number that is the merchant's own, or the shared one", async () => {
    const number = phone();
    const at = (n: number) => minutes(-n);
    const recipient = await db
      .insertInto("owner_summary_recipients")
      .values({ merchant_id: teh.merchantId, name: "Rina", phone: number, status: "pending", consent_token_hash: `hash-${number}`, consent_expires_at: minutes(60 * 24 * 30), created_at: at(0) })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("owner_summary_messages")
      .values(Array.from({ length: 4 }, (_, n) => ({ merchant_id: teh.merchantId, recipient_id: recipient.id, kind: "consent", idempotency_key: `consent:${recipient.id}:${n}`, to_phone: number, body: "Halo", variables: JSON.stringify({}), status: "sent", created_at: at(n * 25), sent_at: at(n * 25) })))
      .execute();
    // Kopi Tiga's own number cannot answer for Teh Dua's recipient.
    expect(await post(delivery(number, "AKTIFKAN RINGKASAN", { session: OWN }))).toEqual({ status: 200, outcome: "not_locked" });
    expect(await post(delivery(number, "AKTIFKAN RINGKASAN"))).toEqual({ status: 200, outcome: "activated" });
  });

  it("keeps the new columns and checks closed (migrations 0114, 0115)", async () => {
    const insert = (outcome: string) => db.insertInto("whatsapp_inbound_events").values({ provider: "openwa", provider_message_id: randomUUID(), outcome }).execute();
    await expect(insert("stale")).resolves.toBeDefined();
    await expect(insert("made_up")).rejects.toThrow();
    await expect(db.insertInto("whatsapp_channels").values({ session_id: "bad-state", state: "gone" }).execute()).rejects.toThrow();
    const live = { merchant_id: teh.merchantId, phone: "+628139990001", state: "connected" };
    await db.insertInto("whatsapp_channels").values({ ...live, session_id: "live-1" }).execute();
    // One number on one live channel (R-WA-16); a disconnected one frees it.
    await expect(db.insertInto("whatsapp_channels").values({ ...live, session_id: "live-2" }).execute()).rejects.toThrow();
    await expect(db.insertInto("whatsapp_channels").values({ ...live, session_id: "live-3", state: "disconnected" }).execute()).resolves.toBeDefined();
    await expect(db.insertInto("whatsapp_inbound_events").values({ provider: "openwa", provider_message_id: randomUUID(), outcome: "stale", reply_status: "wrong" }).execute()).rejects.toThrow();
  });

  it("dedupes a provider message id per channel, not across channels: migration 0135 dropped the old constraint (QA F4)", async () => {
    const old = await sql<{ n: number }>`select count(*)::int as n from pg_constraint where conname = 'whatsapp_inbound_events_provider_provider_message_id_key'`.execute(db);
    expect(old.rows[0]!.n).toBe(0);
    const id = randomUUID();
    const a = phone();
    expect(await post(delivery(a, "halo", { id }))).toEqual({ status: 200, outcome: "not_keyword", reply: "no_sender" });
    expect(await post(delivery(a, "halo", { id }))).toEqual({ status: 200, outcome: "duplicate" });
    expect(await post(delivery(a, "halo", { id, session: OWN }))).toEqual({ status: 200, outcome: "not_keyword" });
    expect(await post(delivery(a, "halo", { id, session: OWN }))).toEqual({ status: 200, outcome: "duplicate" });
    expect(await db.selectFrom("whatsapp_inbound_events").select("id").where("provider_message_id", "=", id).execute()).toHaveLength(2);
  });
});
