/*
 * What an integration job keeps of a POS call (`integration_jobs.request/response`) must help someone
 * debug a failed push without handing them a credential or a guest's contact details (AGENTS.md:
 * never store POS secrets or raw authorization headers). Values under these keys are replaced,
 * at any depth, before a request or response is written to the job row.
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

/** Removes every occurrence of a secret from text, for replies that might echo it back. */
export function scrubSecret(text: string, secret: string | null | undefined): string {
  return secret ? text.split(secret).join(REDACTED) : text;
}
