// ESB: dihapus permanen nanti
/*
 * What an integration job keeps of a POS call (`integration_jobs.request/response`) must help someone
 * debug a failed push without handing them a credential or a guest's contact details (AGENTS.md:
 * never store POS secrets or raw authorization headers). Values under these keys are replaced,
 * at any depth, before a request or response is written to the job row. Keys only catch what is
 * labelled as a secret; a transport that holds a credential also scrubs every string for it
 * (`scrubSecretDeep`), since a POS can echo it inside a message, an array or a header value.
 */

export const REDACTED = "[redacted]";

/** Keys whose values are never stored: credentials, and the phone or email a guest gave for points. */
const SECRET_KEY = /(authorization|cookie|token|secret|password|passwd|api[-_]?key|signature|credential|phone|msisdn|e-?mail)/i;

/** Longest string kept; a POS that answers with an HTML error page should not fill the table. */
const MAX_STRING = 4_000;
const MAX_DEPTH = 12;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return REDACTED;
  if (typeof value === "string") return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEY.test(key) && inner !== null && inner !== undefined ? REDACTED : redact(inner, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * The ways a secret can appear in JSON text: as is, with "/" written "\/", with "+" written "\+",
 * and with every character written as a \uXXXX escape (lower- and upper-case hex). A parsed body
 * has its escapes decoded already; these forms cover text that could not be parsed.
 */
export function jsonEscapedForms(secret: string): string[] {
  // JSON escapes UTF-16 code units, so a character outside the BMP is two \uXXXX escapes.
  const unicode = (upper: boolean) =>
    Array.from({ length: secret.length }, (_, i) => {
      const hex = secret.charCodeAt(i).toString(16).padStart(4, "0");
      return `\\u${upper ? hex.toUpperCase() : hex}`;
    }).join("");
  const forms = new Set([
    secret,
    secret.replace(/\//g, "\\/"),
    secret.replace(/\+/g, "\\+"),
    secret.replace(/\//g, "\\/").replace(/\+/g, "\\+"),
    unicode(false),
    unicode(true),
  ]);
  // Longest first, so a form that contains another is replaced whole.
  return [...forms].sort((a, b) => b.length - a.length);
}

/** Removes every occurrence of a secret, and of its JSON-escaped forms, from text that might echo it back. */
export function scrubSecret(text: string, secret: string | null | undefined): string {
  if (!secret) return text;
  let out = text;
  for (const form of jsonEscapedForms(secret)) out = out.split(form).join(REDACTED);
  return out;
}

/** `scrubSecret` over every string in a value at any depth: object keys and values, array items, header values. */
export function scrubSecretDeep<T>(value: T, secret: string | null | undefined, depth = 0): T {
  if (!secret) return value;
  if (typeof value === "string") return scrubSecret(value, secret) as T;
  if (depth > MAX_DEPTH) return REDACTED as T;
  if (Array.isArray(value)) return value.map((item) => scrubSecretDeep(item, secret, depth + 1)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[scrubSecret(key, secret)] = scrubSecretDeep(inner, secret, depth + 1);
    }
    return out as T;
  }
  return value;
}
