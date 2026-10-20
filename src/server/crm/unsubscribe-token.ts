import { createHmac, timingSafeEqual } from "node:crypto";
import type { MessageChannel } from "./sender";

type Env = Record<string, string | undefined>;

/*
 * The token in a promo email's unsubscribe link (#535, RFC 8058). The link works without a login,
 * so the token itself says whose consent it changes and proves the server wrote it:
 * `v1.<base64url(JSON {m, c, ch})>.<base64url(HMAC-SHA256)>`, signed with CRM_UNSUBSCRIBE_SECRET.
 *
 * It does not expire: an unsubscribe link has to work for as long as the email sits in an inbox. It is
 * not enumerable: the ids are random uuids and any change to them breaks the signature. Rotating the
 * secret ends every link already sent, so it is rotated only when it leaked.
 */

export interface UnsubscribeScope {
  merchantId: string;
  customerId: string;
  channel: MessageChannel;
}

const VERSION = "v1";
/** Far longer than any real token; anything bigger is refused before decoding. */
const MAX_TOKEN = 512;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** The signing secret; a value under 32 characters is guessable and counts as unset. */
export function unsubscribeSecret(env: Env = process.env): string | null {
  const secret = env.CRM_UNSUBSCRIBE_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

function mac(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(`${VERSION}.${payload}`).digest();
}

/** The token for one customer's channel at one merchant; null while the secret is not set. */
export function signUnsubscribeToken(scope: UnsubscribeScope, env: Env = process.env): string | null {
  const secret = unsubscribeSecret(env);
  if (!secret) return null;
  const payload = Buffer.from(JSON.stringify({ m: scope.merchantId, c: scope.customerId, ch: scope.channel })).toString("base64url");
  return `${VERSION}.${payload}.${mac(secret, payload).toString("base64url")}`;
}

/** What a token was signed for, or null when it is malformed, forged or the secret is not set. */
export function readUnsubscribeToken(token: string, env: Env = process.env): UnsubscribeScope | null {
  const secret = unsubscribeSecret(env);
  if (!secret || token.length > MAX_TOKEN) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== VERSION || !BASE64URL.test(parts[1]) || !BASE64URL.test(parts[2])) return null;
  const given = Buffer.from(parts[2], "base64url");
  const expected = mac(secret, parts[1]);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const { m, c, ch } = data as Record<string, unknown>;
  if (typeof m !== "string" || typeof c !== "string" || !UUID.test(m) || !UUID.test(c) || (ch !== "email" && ch !== "whatsapp")) return null;
  return { merchantId: m, customerId: c, channel: ch };
}
