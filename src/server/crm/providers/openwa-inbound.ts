import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizePhone } from "@/lib/contact";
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
 *   `data` holds { id, waMessageId, chatId, from, to, body, type, direction: "incoming", timestamp, ... }
 *   and `from` is "<digits>@c.us". `idempotencyKey` is stable per event across retries.
 * - The webhook also carries `message.ack` and `session.status`; those are acknowledged and not read.
 * ASSUMPTION: a contact WhatsApp shows only by its LID (`…@lid`) has no phone number to match, so it is
 * stored as unrecognised. To be checked against the first real messages.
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

/** The message in an OpenWA webhook body, or null when it is not an incoming text from a phone number. */
export function parseOpenWaInbound(body: unknown): InboundWhatsAppMessage | null {
  if (!isRecord(body) || body.event !== "message.received" || !isRecord(body.data)) return null;
  const data = body.data;
  const providerMessageId = openWaEventId(body);
  const sessionId = text(body.sessionId, 200);
  const messageText = typeof data.body === "string" && data.body.length <= 4096 ? data.body : null;
  const from = text(data.from, 64);
  const digits = from?.endsWith("@c.us") ? from.slice(0, -"@c.us".length) : null;
  const fromPhone = digits && /^[0-9]{8,15}$/.test(digits) ? normalizePhone(`+${digits}`) : null;
  if (!providerMessageId || !sessionId || messageText === null || !fromPhone) return null;
  return {
    providerMessageId,
    fromPhone,
    text: messageText,
    channelId: sessionId,
    // Only an explicit incoming message counts; our own sends, echoed back, never read as consent.
    fromCustomer: data.direction === "incoming" && data.fromMe !== true,
  };
}

/**
 * The body as it is stored: secrets removed and every message text masked (redactWhatsAppInbound). An
 * activation keeps its parsed text at the top level (`text`), so the keyword is on record.
 */
export function redactOpenWaInbound(body: unknown, message: InboundWhatsAppMessage | null, { keep }: { keep: "text" | null }): unknown {
  const withText = isRecord(body) && keep && message ? { ...body, text: message.text } : body;
  return redactWhatsAppInbound(withText, { keep });
}
