import { createHmac, randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
import { handleOpenWaInbound, pruneInboundEvents } from "@/server/owner-summary/reply";
import { listRecipients } from "@/server/owner-summary/settings";

const SECRET = "whk-0123456789abcdef0123456789";
const SESSION = "11111111-2222-4333-8444-555555555555";
const ENV = { NODE_ENV: "test", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "owa_test", OPENWA_SESSION_ID: SESSION, OPENWA_WEBHOOK_SECRET: SECRET };
const sign = (raw: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
const T0 = new Date("2026-10-20T03:00:00Z");
const at = (hours: number) => new Date(T0.getTime() + hours * 3_600_000);

/**
 * A locked number lifts its lock by sending AKTIFKAN RINGKASAN (ADR-054, ADR-065, #330). Recipients are
 * written directly with the confirmations they got, so each case states its own history.
 */
describe.skipIf(!testDatabaseUrl)("daily summary: the activation keyword from OpenWA's webhook", () => {
  let db: Kysely<DB>;
  const m = { kopi: "", teh: "" };
  let seq = 0;

  /** A recipient with `sent` confirmations delivered and `queued` still waiting. Four sent is the lock. */
  async function recipient(merchant: string, phone: string, opts: { sent?: number; queued?: number; status?: "pending" | "declined" | "active" } = {}) {
    const row = await db
      .insertInto("owner_summary_recipients")
      .values({ merchant_id: merchant, name: "Rina", phone, status: opts.status ?? "pending", consent_token_hash: `hash-${++seq}`, consent_expires_at: at(24 * 30), created_at: T0 })
      .returning("id")
      .executeTakeFirstOrThrow();
    const message = (n: number, status: "sent" | "queued") => ({
      merchant_id: merchant,
      recipient_id: row.id,
      kind: "consent",
      idempotency_key: `consent:${row.id}:${n}`,
      to_phone: phone,
      body: "Halo Rina",
      variables: JSON.stringify({}),
      status,
      created_at: at(n * 25),
      sent_at: status === "sent" ? at(n * 25) : null,
    });
    const rows = [
      ...Array.from({ length: opts.sent ?? 0 }, (_, i) => message(i, "sent")),
      ...Array.from({ length: opts.queued ?? 0 }, (_, i) => message((opts.sent ?? 0) + i, "queued")),
    ];
    if (rows.length) await db.insertInto("owner_summary_messages").values(rows).execute();
    return row.id;
  }

  /** Signed with the secret unless `signature` says otherwise (null: no header). */
  const send = (body: unknown, signature?: string | null, env: Record<string, string | undefined> = ENV) => {
    const raw = JSON.stringify(body);
    return handleOpenWaInbound(db, { signature: signature === undefined ? sign(raw) : signature, body, raw }, env, at(200));
  };
  /** One incoming text as OpenWA delivers it (`message.received`); `id` is its idempotency key. */
  const text = (phone: string, words = "AKTIFKAN RINGKASAN", id: string = randomUUID(), over: { session?: string; data?: Record<string, unknown> } = {}) => ({
    event: "message.received",
    timestamp: "2026-10-20T16:26:09.365Z",
    sessionId: over.session ?? SESSION,
    idempotencyKey: id,
    deliveryId: randomUUID(),
    data: { id: randomUUID(), from: `${phone.slice(1)}@c.us`, to: "6287800000000@c.us", body: words, type: "text", direction: "incoming", ...over.data },
  });
  const status = async (merchant: string, id: string) => (await listRecipients(db, merchant)).find((r) => r.id === id)!;
  const event = (id: string) => db.selectFrom("whatsapp_inbound_events").selectAll().where("provider_message_id", "=", id).executeTakeFirstOrThrow();

  beforeAll(async () => {
    db = await freshDatabase();
    const merchant = async (name: string, slug: string) => (await sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES (${name}, ${slug}) RETURNING id`.execute(db)).rows[0].id;
    m.kopi = await merchant("Kopi Tiga", "kopi-tiga");
    m.teh = await merchant("Teh Dua", "teh-dua");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("lifts the lock of a number that sends the keyword, and drops the confirmation still waiting", async () => {
    const id = await recipient(m.kopi, "+6281200000101", { sent: 4, queued: 1 });
    expect((await status(m.kopi, id)).resend).toEqual({ left: 0, availableAt: null });
    const messageId = randomUUID();
    expect(await send(text("+6281200000101", "  aktifkan ringkasan ", messageId))).toEqual({ status: 200, outcome: "activated" });
    expect(await status(m.kopi, id)).toMatchObject({ status: "active", answeredAt: at(200) });
    const rows = await db.selectFrom("owner_summary_messages").select(["status", "error"]).where("recipient_id", "=", id).orderBy("idempotency_key").execute();
    expect(rows.at(-1)).toEqual({ status: "failed", error: "Penerima sudah menjawab sebelum pesan terkirim." });
    expect(await event(messageId)).toMatchObject({ provider: "openwa", from_phone: "+6281200000101", outcome: "activated", merchant_id: m.kopi, recipient_id: id });

    // OpenWA delivers the same event again: stored once, nothing changes twice.
    expect(await send(text("+6281200000101", "AKTIFKAN RINGKASAN", messageId))).toEqual({ status: 200, outcome: "duplicate" });
    expect(await db.selectFrom("whatsapp_inbound_events").select("id").where("provider_message_id", "=", messageId).execute()).toHaveLength(1);
  });

  it("refuses a call without a valid signature before storing anything, and stays closed without a secret", async () => {
    const id = await recipient(m.kopi, "+6281200000102", { sent: 4 });
    const body = text("+6281200000102");
    expect(await send(body, sign(JSON.stringify(body), "wrong-secret-0123456789abcdef"))).toEqual({ status: 401, outcome: "unauthorized" });
    expect(await send(body, null)).toEqual({ status: 401, outcome: "unauthorized" });
    expect(await send(body, undefined, { ...ENV, OPENWA_WEBHOOK_SECRET: undefined })).toEqual({ status: 503, outcome: "not_configured" });
    expect(await send(body, undefined, { ...ENV, OPENWA_API_KEY: undefined })).toEqual({ status: 503, outcome: "not_configured" });
    expect(await db.selectFrom("whatsapp_inbound_events").select("id").where("provider_message_id", "=", body.idempotencyKey).executeTakeFirst()).toBeUndefined();
    expect((await status(m.kopi, id)).status).toBe("pending");
  });

  it("changes nothing for a number that is not locked, other words, or a message we sent", async () => {
    // Pending with resends left: the keyword is not consent; the link in the confirmation is.
    const fresh = await recipient(m.kopi, "+6281200000103", { sent: 1 });
    const freshMessage = text("+6281200000103");
    expect(await send(freshMessage)).toEqual({ status: 200, outcome: "not_locked" });
    expect((await status(m.kopi, fresh)).status).toBe("pending");
    // A number nobody added.
    expect(await send(text("+6281200000199"))).toEqual({ status: 200, outcome: "not_locked" });

    const locked = await recipient(m.kopi, "+6281200000104", { sent: 4 });
    const chat = text("+6281200000104", "Halo, besok buka jam berapa?");
    expect(await send(chat)).toEqual({ status: 200, outcome: "not_keyword" });
    // Other people's chats with the business are not kept.
    expect(JSON.stringify((await event(chat.idempotencyKey)).payload)).not.toContain("besok buka");
    // Our own send echoed back is not the number's consent.
    expect(await send(text("+6281200000104", "AKTIFKAN RINGKASAN", randomUUID(), { data: { fromMe: true } }))).toEqual({ status: 200, outcome: "not_customer" });
    // Review of #347: only an explicit incoming message counts, so the keyword without a direction lifts nothing.
    expect(await send(text("+6281200000104", "AKTIFKAN RINGKASAN", "no-direction", { data: { direction: undefined } }))).toEqual({ status: 200, outcome: "not_customer" });
    expect((await status(m.kopi, locked)).status).toBe("pending");
  });

  it("reads only the OpenWA session this deployment sends from", async () => {
    const locked = await recipient(m.kopi, "+6281200000105", { sent: 4 });
    expect(await send(text("+6281200000105", "AKTIFKAN RINGKASAN", randomUUID(), { session: "another-session" }))).toEqual({ status: 200, outcome: "other_channel" });
    expect((await status(m.kopi, locked)).status).toBe("pending");
  });

  it("activates neither when the number is locked at two merchants", async () => {
    const atKopi = await recipient(m.kopi, "+6281200000106", { sent: 4 });
    const atTeh = await recipient(m.teh, "+6281200000106", { sent: 4, status: "declined" });
    const message = text("+6281200000106");
    expect(await send(message)).toEqual({ status: 200, outcome: "ambiguous" });
    expect((await status(m.kopi, atKopi)).status).toBe("pending");
    expect((await status(m.teh, atTeh)).status).toBe("declined");
    expect(await event(message.idempotencyKey)).toMatchObject({ outcome: "ambiguous", merchant_id: null, recipient_id: null });
  });

  it("lets the merchant's slug in the text choose, and changes nothing for a slug that matches none", async () => {
    const atKopi = await recipient(m.kopi, "+6281200000108", { sent: 4 });
    const atTeh = await recipient(m.teh, "+6281200000108", { sent: 4 });
    // The link's text for Teh Dua: only that row is activated.
    const chosen = text("+6281200000108", "Aktifkan Ringkasan TEH-DUA");
    expect(await send(chosen)).toEqual({ status: 200, outcome: "activated" });
    expect((await status(m.teh, atTeh)).status).toBe("active");
    expect((await status(m.kopi, atKopi)).status).toBe("pending");
    expect(await event(chosen.idempotencyKey)).toMatchObject({ merchant_id: m.teh, recipient_id: atTeh });

    // A slug that is not a merchant this number is locked at: nothing, even with only one lock left.
    expect(await send(text("+6281200000108", "AKTIFKAN RINGKASAN NOSTRO"))).toEqual({ status: 200, outcome: "unknown_merchant" });
    expect((await status(m.kopi, atKopi)).status).toBe("pending");
    // With one lock left, the bare keyword is enough.
    expect(await send(text("+6281200000108"))).toEqual({ status: 200, outcome: "activated" });
    expect((await status(m.kopi, atKopi)).status).toBe("active");
  });

  it("keeps raw events 90 days, and a consent record while the number receives summaries plus 90 days", async () => {
    const day = 86_400_000;
    const old = new Date(at(200).getTime() - 91 * day);
    const recent = new Date(at(200).getTime() - 10 * day);
    const keeping = await recipient(m.kopi, "+6281200000110", { status: "active" });
    const stopped = await recipient(m.kopi, "+6281200000111", { status: "active" });
    const stoppedRecently = await recipient(m.kopi, "+6281200000112", { status: "active" });
    await db.updateTable("owner_summary_recipients").set({ removed_at: old }).where("id", "=", stopped).execute();
    await db.updateTable("owner_summary_recipients").set({ removed_at: recent }).where("id", "=", stoppedRecently).execute();
    const row = (id: string, outcome: string, receivedAt: Date, recipientId: string | null = null) => ({
      provider: "openwa",
      provider_message_id: id,
      from_phone: "+6281200000110",
      payload: JSON.stringify({ id, text: "AKTIFKAN RINGKASAN" }),
      outcome,
      merchant_id: recipientId ? m.kopi : null,
      recipient_id: recipientId,
      received_at: receivedAt,
    });
    await db
      .insertInto("whatsapp_inbound_events")
      .values([
        row("ret-old-chat", "not_keyword", old),
        row("ret-new-chat", "not_keyword", recent),
        row("ret-old-consent", "activated", old, keeping),
        row("ret-new-consent", "activated", recent, keeping),
        row("ret-stopped", "activated", old, stopped),
        row("ret-stopped-recently", "activated", old, stoppedRecently),
      ])
      .execute();

    expect(await pruneInboundEvents(db, at(200))).toEqual({ deleted: 2, trimmed: 2 });
    const left = await db.selectFrom("whatsapp_inbound_events").select(["provider_message_id", "payload", "from_phone", "merchant_id", "received_at"]).where("provider_message_id", "like", "ret-%").orderBy("provider_message_id").execute();
    expect(left.map((e) => [e.provider_message_id, e.payload === null])).toEqual([
      ["ret-new-chat", false],
      ["ret-new-consent", false],
      // The consent record outlives its raw body: number, merchant, when and the message id stay.
      ["ret-old-consent", true],
      ["ret-stopped-recently", true],
    ]);
    expect(left.find((e) => e.provider_message_id === "ret-old-consent")).toMatchObject({ from_phone: "+6281200000110", merchant_id: m.kopi, received_at: old });
    // Running again changes nothing.
    expect(await pruneInboundEvents(db, at(200))).toEqual({ deleted: 0, trimmed: 0 });
  });

  it("keeps a body it cannot read, once, so the real shape can be checked", async () => {
    // A contact known only by its LID has no phone number to match.
    const odd = { event: "message.received", sessionId: SESSION, data: { from: "123456789@lid", body: "AKTIFKAN RINGKASAN", direction: "incoming" }, token: SECRET };
    expect(await send(odd)).toEqual({ status: 200, outcome: "unrecognised" });
    expect(await send(odd)).toEqual({ status: 200, outcome: "duplicate" });
    const rows = await db.selectFrom("whatsapp_inbound_events").selectAll().where("outcome", "=", "unrecognised").execute();
    expect(rows).toHaveLength(1);
    expect(rows[0].provider_message_id).toMatch(/^body:[0-9a-f]{64}$/);
    // The secret never lands in the table; what someone wrote is masked, as it may not be the keyword.
    expect(JSON.stringify(rows[0].payload)).not.toContain(SECRET);
    expect(JSON.stringify(rows[0].payload)).not.toContain("AKTIFKAN");
  });
});
