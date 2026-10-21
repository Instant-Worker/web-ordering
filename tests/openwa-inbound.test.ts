import { createHmac, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { sql, type Kysely } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import type { HttpRequest, HttpTransport } from "@/server/crm/providers/http";
import { forgetResolvedLids, openWaEventId, openWaLidSender, parseOpenWaInbound, redactOpenWaInbound, resolveOpenWaLid, verifyOpenWaSignature } from "@/server/crm/providers/openwa-inbound";
import { MASKED } from "@/server/crm/providers/whatsapp-inbound";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { handleOpenWaInbound } = await import("@/server/owner-summary/reply");
const { activationByReply, activationLink } = await import("@/server/owner-summary/activation");

/*
 * OpenWA's webhook (ADR-073, #530): the HMAC signature, the body shape Hermes checked on the owner's
 * instance (issue #527), and the activation keyword through the same path as Qontak's.
 */

const SECRET = "c0ffee".repeat(10) + "abcd";
const SESSION = "fa061b0d-ae30-435e-81bb-c80f0a57c412";
const ENV = { NODE_ENV: "test", CRM_WHATSAPP_PROVIDER: "openwa", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "owa_test", OPENWA_SESSION_ID: SESSION, OPENWA_WEBHOOK_SECRET: SECRET };
const sign = (raw: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;

const delivery = (phone: string, words = "AKTIFKAN RINGKASAN", overrides: { key?: string; event?: string; session?: string; data?: Record<string, unknown> } = {}) => ({
  event: overrides.event ?? "message.received",
  timestamp: "2026-10-20T16:26:09.365Z",
  sessionId: overrides.session ?? SESSION,
  idempotencyKey: overrides.key ?? randomUUID(),
  deliveryId: randomUUID(),
  data: {
    id: randomUUID(),
    waMessageId: `false_${phone.slice(1)}@c.us_3EB0${Math.random().toString(16).slice(2, 8)}`,
    chatId: `${phone.slice(1)}@c.us`,
    chatName: "Rina",
    from: `${phone.slice(1)}@c.us`,
    to: "6287800000000@c.us",
    body: words,
    type: "text",
    fromMe: false,
    timestamp: 1792513569,
    ...overrides.data,
  },
});

describe("OpenWA webhook: signature and shape", () => {
  it("accepts only the HMAC of the raw body with the secret", () => {
    const raw = JSON.stringify(delivery("+6281200000201"));
    expect(verifyOpenWaSignature(ENV, raw, sign(raw))).toBe(true);
    expect(verifyOpenWaSignature(ENV, raw, sign(raw).toUpperCase().replace("SHA256=", "sha256="))).toBe(true);
    expect(verifyOpenWaSignature(ENV, `${raw} `, sign(raw))).toBe(false);
    expect(verifyOpenWaSignature(ENV, raw, sign(raw, "another-secret-0123456789abcdef"))).toBe(false);
    expect(verifyOpenWaSignature(ENV, raw, sign(raw).slice("sha256=".length))).toBe(false);
    expect(verifyOpenWaSignature(ENV, raw, null)).toBe(false);
    // A short or missing secret keeps the webhook closed.
    expect(verifyOpenWaSignature({ ...ENV, OPENWA_WEBHOOK_SECRET: "short" }, raw, sign(raw, "short"))).toBe(false);
  });

  it("reads an incoming text from a phone number, and nothing else", () => {
    const body = delivery("+6281200000202", "aktifkan ringkasan kopi-tiga", { key: "idem-1" });
    expect(parseOpenWaInbound(body)).toEqual({ providerMessageId: "idem-1", fromPhone: "+6281200000202", text: "aktifkan ringkasan kopi-tiga", channelId: SESSION, fromCustomer: true });
    expect(parseOpenWaInbound(delivery("+6281200000202", "x", { event: "message.ack" }))).toBeNull();
    // A LID sender counts only once OpenWA resolved it to a phone (#563).
    expect(parseOpenWaInbound(delivery("+6281200000202", "x", { data: { from: "123456789@lid" } }))).toBeNull();
    expect(parseOpenWaInbound(delivery("+6281200000202", "x", { data: { from: "123456789@lid" } }), "6287832132821")?.fromPhone).toBe("+6287832132821");
    // A resolved phone never replaces a @c.us sender.
    expect(parseOpenWaInbound(delivery("+6281200000202", "x"), "6287832132821")?.fromPhone).toBe("+6281200000202");
    expect(parseOpenWaInbound(delivery("+6281200000202", "x", { data: { direction: "outgoing" } }))?.fromCustomer).toBe(false);
    expect(parseOpenWaInbound(delivery("+6281200000202", "x", { data: { fromMe: true } }))?.fromCustomer).toBe(false);
    // OpenWA sends no `direction` at all (#596): an incoming message without one still counts.
    expect(parseOpenWaInbound(delivery("+6281200000202", "x", { data: { fromMe: false } }))?.fromCustomer).toBe(true);
    expect(parseOpenWaInbound(delivery("+6281200000202", "x", { data: { direction: "incoming" } }))?.fromCustomer).toBe(true);
    expect(openWaEventId({ data: { waMessageId: "wa-1" } })).toBe("wa-1");
  });

  it("masks what people wrote, and keeps the keyword of an activation at the top", () => {
    const chat = delivery("+6281200000203", "Halo, besok buka?");
    const stored = JSON.stringify(redactOpenWaInbound(chat, parseOpenWaInbound(chat), { keep: null }));
    expect(stored).not.toContain("besok buka");
    expect(stored).toContain(MASKED);
    const keyword = delivery("+6281200000203");
    expect(redactOpenWaInbound(keyword, parseOpenWaInbound(keyword), { keep: "text" })).toMatchObject({ text: "AKTIFKAN RINGKASAN", data: { body: MASKED } });
  });

  it("shows the activation button with OpenWA once the secret and the sender number are set", () => {
    expect(activationByReply(ENV)).toBe(false);
    expect(activationByReply({ ...ENV, WHATSAPP_SENDER_NUMBER: "087800000000" })).toBe(true);
    expect(activationByReply({ ...ENV, WHATSAPP_SENDER_NUMBER: "087800000000", OPENWA_WEBHOOK_SECRET: undefined })).toBe(false);
    expect(activationLink("kopi-tiga", { WHATSAPP_SENDER_NUMBER: "087800000000" })).toBe("https://wa.me/6287800000000?text=AKTIFKAN%20RINGKASAN%20KOPI-TIGA");
    // Deployments set up for Qontak keep their number.
    expect(activationLink("kopi-tiga", { QONTAK_WHATSAPP_NUMBER: "+6287800000001" })).toBe("https://wa.me/6287800000001?text=AKTIFKAN%20RINGKASAN%20KOPI-TIGA");
  });
});

const route = vi.hoisted(() => ({ handle: vi.fn() }));

describe("POST /api/whatsapp/openwa/inbound", () => {
  beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "postgres://unused");
    vi.resetModules();
    vi.doMock("@/server/owner-summary/reply", () => ({ handleOpenWaInbound: route.handle }));
    vi.doMock("@/server/db/client", () => ({ getDb: () => ({}) }));
    vi.doMock("@/server/limits", () => ({ consumeRate: async () => true }));
    route.handle.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock("@/server/owner-summary/reply");
    vi.doUnmock("@/server/db/client");
    vi.doUnmock("@/server/limits");
  });

  it("hands the raw body and the signature header to the handler, and answers its status", async () => {
    const { POST } = await import("@/app/api/whatsapp/openwa/inbound/route");
    route.handle.mockResolvedValueOnce({ status: 200, outcome: "activated" });
    const raw = JSON.stringify(delivery("+6281200000204"));
    const response = await POST(new NextRequest("https://servana.test/api/whatsapp/openwa/inbound", { method: "POST", body: raw, headers: { "x-openwa-signature": sign(raw) } }));
    expect(response.status).toBe(200);
    expect(route.handle.mock.calls[0][1]).toMatchObject({ signature: sign(raw), raw });
    const invalid = await POST(new NextRequest("https://servana.test/api/whatsapp/openwa/inbound", { method: "POST", body: "{not json" }));
    expect(invalid.status).toBe(400);
  });

  it("caps the body in bytes, so multi-byte text under the character count is still refused", async () => {
    const { POST } = await import("@/app/api/whatsapp/openwa/inbound/route");
    // 30,000 characters of three bytes each: 90 KB, over the 64 KB cap.
    const raw = JSON.stringify({ event: "message.received", data: { body: "€".repeat(30_000) } });
    const response = await POST(new NextRequest("https://servana.test/api/whatsapp/openwa/inbound", { method: "POST", body: raw }));
    expect(response.status).toBe(413);
    expect(route.handle).not.toHaveBeenCalled();
  });
});

// The owner's first real reply (production, 2026-10-20 22:43 UTC, #563), text replaced.
const LID = "152823694114987@lid";
const lidDelivery = (words: string, key: string) =>
  delivery("+6287832132821", words, { key, data: { from: LID, chatId: LID, isLidSender: true, to: "6287897747283@c.us", fromMe: false } });
const CONFIG = { baseUrl: "http://openwa:2785", apiKey: "owa_test", sessionId: SESSION };

/** OpenWA's contacts route, answering `{ contactId, phone }` as the owner's instance did (#563). */
function contacts(phone: string | null, status = 200) {
  const calls: HttpRequest[] = [];
  const transport: HttpTransport = async (request) => {
    calls.push(request);
    return { status, body: JSON.stringify({ contactId: LID, phone }) };
  };
  return { calls, transport };
}

describe("OpenWA webhook: a sender addressed by LID (#563)", () => {
  beforeEach(() => forgetResolvedLids());

  it("finds the LID in the live body, and only there", () => {
    expect(openWaLidSender(lidDelivery("Ini balasan saya", "k"))).toBe(LID);
    expect(openWaLidSender(delivery("+6281200000202"))).toBeNull();
  });

  it("asks OpenWA's phone route with the API key, and keeps the answer", async () => {
    const api = contacts("6287832132821");
    expect(await resolveOpenWaLid(CONFIG, LID, api.transport)).toBe("6287832132821");
    expect(api.calls[0]).toMatchObject({ method: "GET", url: `http://openwa:2785/api/sessions/${SESSION}/contacts/152823694114987%40lid/phone`, headers: { "x-api-key": "owa_test" } });
    expect(await resolveOpenWaLid(CONFIG, LID, api.transport)).toBe("6287832132821");
    expect(api.calls).toHaveLength(1);
  });

  it("keeps a resolved LID per session, so another session asks again", async () => {
    const api = contacts("6287832132821");
    await resolveOpenWaLid(CONFIG, LID, api.transport);
    expect(await resolveOpenWaLid({ ...CONFIG, sessionId: "another-session" }, LID, contacts(null).transport)).toBeNull();
    expect(await resolveOpenWaLid(CONFIG, LID, api.transport)).toBe("6287832132821");
    expect(api.calls).toHaveLength(1);
  });

  it("answers null, never throws, when OpenWA cannot say", async () => {
    expect(await resolveOpenWaLid(CONFIG, LID, contacts(null).transport)).toBeNull();
    expect(await resolveOpenWaLid(CONFIG, LID, contacts("6287832132821", 409).transport)).toBeNull();
    expect(await resolveOpenWaLid(CONFIG, LID, contacts("152823694114987@lid").transport)).toBeNull();
    expect(await resolveOpenWaLid(CONFIG, LID, async () => ({ status: 200, body: "<html>" }))).toBeNull();
    expect(await resolveOpenWaLid(CONFIG, LID, async () => Promise.reject(new Error("timeout")))).toBeNull();
    // A miss is not kept: the next message asks again.
    expect(await resolveOpenWaLid(CONFIG, LID, contacts("6287832132821").transport)).toBe("6287832132821");
  });
});

describe.skipIf(!testDatabaseUrl)("daily summary: the activation keyword from OpenWA's webhook", () => {
  let db: Kysely<DB>;
  let merchant = "";
  const T0 = new Date("2026-10-20T03:00:00Z");
  const at = (hours: number) => new Date(T0.getTime() + hours * 3_600_000);

  async function locked(phone: string) {
    const row = await db
      .insertInto("owner_summary_recipients")
      .values({ merchant_id: merchant, name: "Rina", phone, status: "pending", consent_token_hash: `hash-${phone}`, consent_expires_at: at(24 * 30), created_at: T0 })
      .returning("id")
      .executeTakeFirstOrThrow();
    // Four confirmations delivered without an answer: the lock (ADR-054).
    await db
      .insertInto("owner_summary_messages")
      .values(
        Array.from({ length: 4 }, (_, n) => ({
          merchant_id: merchant,
          recipient_id: row.id,
          kind: "consent",
          idempotency_key: `consent:${row.id}:${n}`,
          to_phone: phone,
          body: "Halo Rina",
          variables: JSON.stringify({}),
          status: "sent",
          created_at: at(n * 25),
          sent_at: at(n * 25),
        })),
      )
      .execute();
    return row.id;
  }

  const send = (body: unknown, signature?: string | null, env: Record<string, string | undefined> = ENV) => {
    const raw = JSON.stringify(body);
    return handleOpenWaInbound(db, { signature: signature === undefined ? sign(raw) : signature, body, raw }, env, at(200));
  };
  const recipientStatus = async (id: string) => (await db.selectFrom("owner_summary_recipients").select("status").where("id", "=", id).executeTakeFirstOrThrow()).status;

  beforeAll(async () => {
    db = await freshDatabase();
    merchant = (await sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES ('Kopi Tiga', 'kopi-tiga') RETURNING id`.execute(db)).rows[0].id;
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("lifts the lock of a number that sends the keyword, once", async () => {
    const id = await locked("+6281200000301");
    const body = delivery("+6281200000301", "AKTIFKAN RINGKASAN KOPI-TIGA", { key: "idem-301" });
    expect(await send(body)).toEqual({ status: 200, outcome: "activated" });
    expect(await recipientStatus(id)).toBe("active");
    const row = await db.selectFrom("whatsapp_inbound_events").selectAll().where("provider_message_id", "=", "idem-301").executeTakeFirstOrThrow();
    expect(row).toMatchObject({ provider: "openwa", from_phone: "+6281200000301", outcome: "activated", merchant_id: merchant, recipient_id: id });
    // OpenWA retries the delivery: same idempotency key, stored once.
    expect(await send({ ...body, deliveryId: randomUUID() })).toEqual({ status: 200, outcome: "duplicate" });
  });

  it("stores nothing for an unsigned or wrongly signed call, and stays closed without a secret", async () => {
    const id = await locked("+6281200000302");
    const body = delivery("+6281200000302", "AKTIFKAN RINGKASAN", { key: "idem-302" });
    expect(await send(body, null)).toEqual({ status: 401, outcome: "unauthorized" });
    expect(await send(body, sign("something else"))).toEqual({ status: 401, outcome: "unauthorized" });
    expect(await send(body, undefined, { ...ENV, OPENWA_WEBHOOK_SECRET: undefined })).toEqual({ status: 503, outcome: "not_configured" });
    expect(await db.selectFrom("whatsapp_inbound_events").select("id").where("provider_message_id", "=", "idem-302").executeTakeFirst()).toBeUndefined();
    expect(await recipientStatus(id)).toBe("pending");
  });

  it("acknowledges acks and session events without a row, and reads only Servana's session", async () => {
    expect(await send(delivery("+6281200000303", "x", { event: "message.ack", key: "idem-303a" }))).toEqual({ status: 200, outcome: "ignored" });
    expect(await db.selectFrom("whatsapp_inbound_events").select("id").where("provider_message_id", "=", "idem-303a").executeTakeFirst()).toBeUndefined();
    const id = await locked("+6281200000303");
    expect(await send(delivery("+6281200000303", "AKTIFKAN RINGKASAN", { session: "another-session" }))).toEqual({ status: 200, outcome: "other_channel" });
    expect(await send(delivery("+6281200000303", "AKTIFKAN RINGKASAN", { data: { fromMe: true } }))).toEqual({ status: 200, outcome: "not_customer" });
    expect(await recipientStatus(id)).toBe("pending");
  });

  // The payload is the shape production sends: no `direction` (#596).
  it("activates a number WhatsApp addressed by LID, once OpenWA resolves it (#563)", async () => {
    forgetResolvedLids();
    const id = await locked("+6287832132821");
    const lidSend = (body: unknown, transport: HttpTransport) => {
      const raw = JSON.stringify(body);
      return handleOpenWaInbound(db, { signature: sign(raw), body, raw }, ENV, at(200), undefined, transport);
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // OpenWA has not learned the mapping yet: stored as today, the LID kept, nothing changed, one trace.
    expect(await lidSend(lidDelivery("AKTIFKAN RINGKASAN", "idem-lid-1"), contacts(null).transport)).toEqual({ status: 200, outcome: "unrecognised" });
    expect(await recipientStatus(id)).toBe("pending");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toHaveLength(2);
    expect(warn.mock.calls[0][1]).toEqual({ sessionId: SESSION, lid: LID });
    expect(JSON.stringify(warn.mock.calls[0])).not.toContain("AKTIFKAN");
    const api = contacts("6287832132821");
    expect(await lidSend(lidDelivery("AKTIFKAN RINGKASAN", "idem-lid-2"), api.transport)).toEqual({ status: 200, outcome: "activated" });
    // A resolved LID leaves no trace.
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(await recipientStatus(id)).toBe("active");
    const row = await db.selectFrom("whatsapp_inbound_events").selectAll().where("provider_message_id", "=", "idem-lid-2").executeTakeFirstOrThrow();
    expect(row).toMatchObject({ from_phone: "+6287832132821", outcome: "activated", recipient_id: id });
    // An unsigned call never reaches OpenWA.
    const raw = JSON.stringify(lidDelivery("AKTIFKAN RINGKASAN", "idem-lid-3"));
    const probe = contacts("6287832132821");
    expect(await handleOpenWaInbound(db, { signature: null, body: JSON.parse(raw), raw }, ENV, at(200), undefined, probe.transport)).toEqual({ status: 401, outcome: "unauthorized" });
    expect(probe.calls).toHaveLength(0);
  });
});
