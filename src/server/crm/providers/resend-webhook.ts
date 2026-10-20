import { createHmac, timingSafeEqual } from "node:crypto";

type Env = Record<string, string | undefined>;

/*
 * Resend's webhook (#535): delivery, bounces and complaints for the emails CRM sent.
 *
 * Signing, from Resend's documentation (it delivers webhooks through Svix): each call carries
 * `svix-id`, `svix-timestamp` (Unix seconds) and `svix-signature`, a space-separated list of `v1,<base64>`.
 * The signature is HMAC-SHA256 over `<svix-id>.<svix-timestamp>.<raw body>` with the key that is the
 * base64 part of the `whsec_…` secret Resend shows for the endpoint. Calls more than five minutes away
 * from our clock are refused, so a captured call cannot be replayed later; `svix-id` is the event's id
 * for deduplication.
 *
 * ASSUMPTION, to confirm against one captured event before relying on it (docs/INTEGRATIONS.md):
 * - the body is `{type, created_at, data: {email_id, to: [address], subject, …}}`;
 * - a bounce carries `data.bounce.type` of `Permanent` or `Transient`. A bounce without a readable type
 *   is kept as `unknown` and treated like a permanent one only by the caller's choice.
 */

export const RESEND_TOLERANCE_SECONDS = 5 * 60;

/** The endpoint's signing secret in Resend's `whsec_<base64>` form; null keeps the webhook closed. */
export function resendWebhookSecret(env: Env = process.env): string | null {
  const secret = env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret?.startsWith("whsec_")) return null;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  return key.length >= 16 ? secret : null;
}

export function verifyResendSignature(input: {
  secret: string | null;
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  body: string;
  now: Date;
}): boolean {
  const { secret, id, timestamp, signature, body, now } = input;
  if (!secret?.startsWith("whsec_") || !id || !timestamp || !signature) return false;
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > RESEND_TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  if (key.length < 16) return false;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  return signature.split(" ").some((entry) => {
    const [version, value] = entry.split(",", 2);
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export type ResendEventType = "email.delivered" | "email.bounced" | "email.complained";

export interface ResendEvent {
  type: ResendEventType;
  /** Resend's email id: the message's provider_message_id. */
  emailId: string;
  /** The recipient, lowercased. */
  to: string;
  bounce: "permanent" | "transient" | "unknown" | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const TYPES: readonly string[] = ["email.delivered", "email.bounced", "email.complained"];

/** The event we act on, or null for another type or a body without the assumed shape. */
export function parseResendEvent(body: unknown): ResendEvent | null {
  if (!isRecord(body) || typeof body.type !== "string" || !TYPES.includes(body.type) || !isRecord(body.data)) return null;
  const { email_id: emailId, to } = body.data;
  if (typeof emailId !== "string" || !emailId.trim() || emailId.length > 200) return null;
  if (!Array.isArray(to) || typeof to[0] !== "string" || to[0].length > 320) return null;
  const type = body.type as ResendEventType;
  let bounce: ResendEvent["bounce"] = null;
  if (type === "email.bounced") {
    const kind = isRecord(body.data.bounce) && typeof body.data.bounce.type === "string" ? body.data.bounce.type.toLowerCase() : null;
    bounce = kind === "permanent" ? "permanent" : kind === "transient" ? "transient" : "unknown";
  }
  return { type, emailId: emailId.trim(), to: to[0].trim().toLowerCase(), bounce };
}

export const MASKED = "[disembunyikan]";
/** Kept as they are: what an audit needs to trace the event to a message. The message id leads to the address. */
const KEEP = new Set(["type", "created_at", "data", "email_id", "bounce", "subType", "sub_type"]);
/** Masked: addresses (personal data) and free text. */
const MASK = new Set(["to", "from", "subject", "message"]);

/**
 * The body as it is stored: ids, types and times stay; the addresses, subject and bounce message are
 * masked, and fields we do not know (headers, content) are dropped.
 */
export function redactResendEvent(body: unknown): unknown {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.slice(0, 20).map(walk);
    if (isRecord(value)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        if (KEEP.has(k)) out[k] = walk(v);
        else if (MASK.has(k)) out[k] = Array.isArray(v) ? v.slice(0, 20).map(() => MASKED) : MASKED;
      }
      return out;
    }
    if (typeof value === "string") return value.slice(0, 320);
    return typeof value === "number" || typeof value === "boolean" || value === null ? value : null;
  };
  return walk(body);
}
