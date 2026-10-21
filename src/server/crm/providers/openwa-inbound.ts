import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizePhone } from "@/lib/contact";
import { fetchTransport, type HttpTransport } from "./http";
import type { OpenWaConfig } from "./openwa";
import { redactWhatsAppInbound, type InboundWhatsAppMessage } from "./whatsapp-inbound";

type Env = Record<string, string | undefined>;

/*
 * Inbound WhatsApp messages through OpenWA's webhook (ADR-073, #530). Only the daily summary's
 * activation keyword is read (ADR-054, ADR-065).
 *
 * From the owner's instance (OpenWA 0.25.0, checked by Hermes on 2026-10-20, issue #527):
 * - Every delivery is a JSON POST signed with `X-OpenWA-Signature: sha256=<hex>`, the HMAC-SHA256 of
 *   the raw body with the webhook's secret (`OPENWA_WEBHOOK_SECRET`).
 * - Body: { event, timestamp, sessionId, idempotencyKey, deliveryId, data }. For `message.received`,
 *   `data` holds { id, chatId, from, fromMe, to, body, type, isLidSender, timestamp, ... } and `from` is
 *   "<digits>@c.us". There is no `direction` field (seen on every production delivery, #596); our own
 *   sends carry `fromMe: true`. `idempotencyKey` is stable per event across retries.
 * - The webhook also carries `message.ack` and `session.status`; those are acknowledged and not read.
 * - A sender WhatsApp addresses by LID arrives as `from: "<digits>@lid"` (`isLidSender: true`); the
 *   owner's first real reply did (#563). OpenWA resolves it with
 *   `GET /api/sessions/{session}/contacts/{lid}/phone` → `{ contactId, phone }`, where `phone` is null
 *   while the engine has not learned the mapping. The contact's `number` holds the LID digits, not the
 *   phone, so it is never read.
 */

/** The webhook's HMAC secret; null while it is unset or too short, which keeps the webhook closed. */
export function openWaWebhookSecret(env: Env = process.env): string | null {
  const secret = env.OPENWA_WEBHOOK_SECRET?.trim();
  return secret && secret.length >= 24 ? secret : null;
}

/** Checks `sha256=<hex>` against the raw body, in constant time. */
export function verifyOpenWaSignature(env: Env, raw: string, header: string | null): boolean {
  const secret = openWaWebhookSecret(env);
  const match = header?.trim().match(/^sha256=([0-9a-f]{64})$/i);
  if (!secret || !match) return false;
  const expected = createHmac("sha256", secret).update(raw, "utf8").digest();
  return timingSafeEqual(expected, Buffer.from(match[1], "hex"));
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null);

/** A stable id for the event, for dedupe: OpenWA's idempotency key, else the WhatsApp message id. */
export function openWaEventId(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const data = isRecord(body.data) ? body.data : {};
  return text(body.idempotencyKey, 200) ?? text(data.waMessageId, 200) ?? text(data.id, 200);
}

const LID = /^[0-9]{6,20}@lid$/;
const PHONE_DIGITS = /^[0-9]{8,15}$/;

/** The sender's LID when WhatsApp addressed the sender by LID instead of by phone, else null. */
export function openWaLidSender(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.data)) return null;
  const from = text(body.data.from, 64);
  return from && LID.test(from) ? from : null;
}

/** Resolved LIDs per session for the life of the process; a LID does not change its phone. Only hits are kept. */
const lidPhones = new Map<string, string>();
const MAX_CACHED_LIDS = 5_000;

/**
 * The phone digits behind a LID, asked of OpenWA. Never throws: a failed or empty lookup is null, and
 * the message is then stored as unrecognised with the LID kept in its payload. A throw here would turn
 * the webhook into a 500 and OpenWA would redeliver a message that was already handled.
 */
export async function resolveOpenWaLid(config: OpenWaConfig, lid: string, transport: HttpTransport = fetchTransport(5_000)): Promise<string | null> {
  const key = `${config.sessionId}:${lid}`;
  const cached = lidPhones.get(key);
  if (cached) return cached;
  try {
    const response = await transport({
      method: "GET",
      url: `${config.baseUrl}/api/sessions/${encodeURIComponent(config.sessionId)}/contacts/${encodeURIComponent(lid)}/phone`,
      headers: { "x-api-key": config.apiKey, accept: "application/json" },
      body: null,
    });
    if (response.status !== 200) return null;
    const json: unknown = JSON.parse(response.body);
    const phone = isRecord(json) && typeof json.phone === "string" ? json.phone.replace(/^\+/, "").replace(/@c\.us$/, "") : null;
    if (!phone || !PHONE_DIGITS.test(phone)) return null;
    // Oldest first: a Map keeps insertion order.
    if (lidPhones.size >= MAX_CACHED_LIDS) lidPhones.delete(lidPhones.keys().next().value!);
    lidPhones.set(key, phone);
    return phone;
  } catch {
    return null;
  }
}

/** Empties the LID cache. For tests. */
export function forgetResolvedLids(): void {
  lidPhones.clear();
}

/**
 * The message in an OpenWA webhook body, or null when it is not an incoming text from a phone number.
 * A LID sender counts only with `lidPhone`, the digits resolveOpenWaLid found for it.
 */
export function parseOpenWaInbound(body: unknown, lidPhone: string | null = null): InboundWhatsAppMessage | null {
  if (!isRecord(body) || body.event !== "message.received" || !isRecord(body.data)) return null;
  const data = body.data;
  const providerMessageId = openWaEventId(body);
  const sessionId = text(body.sessionId, 200);
  const messageText = typeof data.body === "string" && data.body.length <= 4096 ? data.body : null;
  const from = text(data.from, 64);
  const digits = from?.endsWith("@c.us") ? from.slice(0, -"@c.us".length) : from && LID.test(from) ? lidPhone : null;
  const fromPhone = digits && PHONE_DIGITS.test(digits) ? normalizePhone(`+${digits}`) : null;
  if (!providerMessageId || !sessionId || messageText === null || !fromPhone) return null;
  return {
    providerMessageId,
    fromPhone,
    text: messageText,
    channelId: sessionId,
    // Our own sends, echoed back, never read as consent. OpenWA marks them `fromMe`; it sends no
    // `direction`, so that field can only veto (#596).
    fromCustomer: data.fromMe !== true && data.direction !== "outgoing",
  };
}

/**
 * The body as it is stored: secrets removed and every message text masked. An activation keeps its
 * parsed text at the top level (`text`), so the keyword is on record.
 */
export function redactOpenWaInbound(body: unknown, message: InboundWhatsAppMessage | null, { keep }: { keep: "text" | null }): unknown {
  const withText = isRecord(body) && keep && message ? { ...body, text: message.text } : body;
  return redactWhatsAppInbound(withText, { keep });
}
