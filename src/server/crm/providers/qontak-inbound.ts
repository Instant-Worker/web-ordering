import { createHash, timingSafeEqual } from "node:crypto";
import { normalizePhone } from "@/lib/contact";

type Env = Record<string, string | undefined>;

/*
 * Inbound WhatsApp messages through Mekari Qontak's webhook (ADR-065, #330). Only the daily summary's
 * activation keyword is read today (ADR-054).
 *
 * ASSUMPTION: Qontak's inbound webhook is not in any documentation we could reach, so everything below
 * about it is a guess to confirm against the merchant's Qontak account with one captured event before
 * the feature is switched on (docs/INTEGRATIONS.md):
 * - Authentication: Qontak is not known to sign its webhook, so we authenticate the call ourselves. The
 *   webhook URL registered in Qontak carries our secret, `?token=<QONTAK_WEBHOOK_SECRET>`; an
 *   `x-webhook-token` header with the same value is accepted too, in case Qontak lets us set headers.
 *   A query string can show up in proxy logs, which is why a header is preferred when available.
 * - Body: one JSON object per message, with
 *   `id` (the message id), `text` (the message text), `participant_type` ("customer" for the contact,
 *   anything else for agents and bots), and `room` with `channel_integration_id` (the WhatsApp number it
 *   reached) and `account_uniq_id` (the contact's number, digits with the country code).
 * Anything that does not have that shape is stored as "unrecognised" and acknowledged, so the real
 * shape can be read from `whatsapp_inbound_events` without Qontak resending it for ever.
 */

/** A message someone sent to our WhatsApp number, whichever provider carried it. */
export interface InboundWhatsAppMessage {
  providerMessageId: string;
  /** E.164. */
  fromPhone: string;
  text: string;
  /** The provider's id of the number the message reached (Qontak's channel integration id). */
  channelId: string;
  /** False for a message written by an agent or a bot in the provider's inbox. */
  fromCustomer: boolean;
}

/** The shared secret in the webhook URL; null while it is not set, which keeps the webhook closed. */
export function qontakWebhookSecret(env: Env = process.env): string | null {
  const secret = env.QONTAK_WEBHOOK_SECRET?.trim();
  // A short secret is guessable; it is treated as unset rather than accepted.
  return secret && secret.length >= 24 ? secret : null;
}

/** Compares in constant time, over digests so the lengths never leak. */
export function verifyQontakWebhookToken(env: Env, token: string | null): boolean {
  const secret = qontakWebhookSecret(env);
  if (!secret || !token) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(secret), digest(token));
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() && value.length <= max ? value : null);

/** The message in a Qontak webhook body, or null when the body is not one (see the assumptions above). */
export function parseQontakInbound(body: unknown): InboundWhatsAppMessage | null {
  if (!isRecord(body) || !isRecord(body.room)) return null;
  const providerMessageId = text(body.id, 200);
  const messageText = typeof body.text === "string" && body.text.length <= 4096 ? body.text : null;
  const channelId = text(body.room.channel_integration_id, 200);
  const account = text(body.room.account_uniq_id, 32);
  // The contact's number arrives as digits with the country code; "+" makes normalizePhone keep it.
  const fromPhone = account ? normalizePhone(account.startsWith("+") ? account : `+${account}`) : null;
  if (!providerMessageId || messageText === null || !channelId || !fromPhone) return null;
  return {
    providerMessageId: providerMessageId.trim(),
    fromPhone,
    text: messageText,
    channelId: channelId.trim(),
    // Only an explicit "customer" counts: the shape is assumed, and an agent's or a bot's message that
    // leaves the field out must not read as consent (review of #347).
    fromCustomer: body.participant_type === "customer",
  };
}

const SECRET_KEY = /token|secret|signature|authorization|password|api[_-]?key/i;
/** Fields that may carry what someone wrote; their content is masked wherever they appear. */
const MESSAGE_KEY = /^(text|body|caption|content|message)$/i;
export const MASKED = "[disembunyikan]";

/**
 * The body as it is stored: keys that look like secrets are removed, and what someone wrote is masked
 * wherever it appears. `keep` names the one top-level field to keep as written: the parsed `text` of an
 * activation, so the keyword is on record. Every other message field, nested ones included (a room's
 * last message, earlier messages), is masked: other people's chats with the business are not ours to
 * keep (review of #347).
 */
export function redactQontakInbound(body: unknown, { keep }: { keep: "text" | null }): unknown {
  const walk = (value: unknown, depth: number): unknown => {
    if (depth > 6) return "[nested]";
    if (Array.isArray(value)) return value.slice(0, 20).map((item) => walk(item, depth + 1));
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEY.test(key)) continue;
      const kept = depth === 0 && key === keep;
      out[key] = !kept && MESSAGE_KEY.test(key) && typeof item === "string" ? MASKED : walk(item, depth + 1);
    }
    return out;
  };
  return walk(body, 0);
}
