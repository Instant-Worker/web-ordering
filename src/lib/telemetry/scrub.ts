/*
 * Personal data never leaves Servana for Sentry or PostHog (docs/TELEMETRY.md). The event catalogue
 * keeps names, phone numbers and emails out by type; these functions are the second line, for text
 * nobody typed on purpose: an error message that quotes a customer, a URL with a table token, a
 * property added in a hurry.
 */

export const REDACTED = "[redacted]";

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// Indonesian mobile and landline numbers as people type them: +62 812-3456-7890, 0812 3456 7890, 628123456789.
const PHONE = /(?<![\w-])(?:\+?62|0)[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,5}(?![\w-])/g;

/** Property names that hold a person's details or a credential, whatever the value looks like. */
const PERSONAL_KEY =
  /(^|_)(e?mail|email_address|phone|phone_number|whatsapp|msisdn|address|birth(day|date)?|password|passcode|pin|token|secret|authorization|cookie|full_name|first_name|last_name|customer_name|guest_name|cashier_name|note|notes)$/i;
/** `name` alone is a person in most payloads; dish, store and merchant names use a prefix. */
const BARE_NAME = /^name$/i;

/** Query parameters that grant access (table QR token, pairing code) or carry contact details. */
const SENSITIVE_PARAMS = new Set(["t", "token", "code", "pairing", "pairingcode", "email", "phone", "wa", "key", "secret", "session"]);

export function scrubText(value: string): string {
  return value.replace(EMAIL, REDACTED).replace(PHONE, REDACTED);
}

export function isPersonalKey(key: string): boolean {
  // `has_note`, `has_phone`: a yes/no about a field, never its value.
  if (/^has_/i.test(key)) return false;
  return PERSONAL_KEY.test(key) || BARE_NAME.test(key);
}

/** Replaces sensitive query values in an absolute or relative URL, keeping its shape for grouping. */
export function scrubUrl(value: string): string {
  const [head, hash = ""] = value.split("#", 2);
  const queryAt = head.indexOf("?");
  if (queryAt < 0) return scrubText(value);
  const params = new URLSearchParams(head.slice(queryAt + 1));
  for (const key of [...params.keys()]) {
    if (SENSITIVE_PARAMS.has(key.toLowerCase()) || isPersonalKey(key)) params.set(key, REDACTED);
  }
  const query = params.toString().replaceAll(encodeURIComponent(REDACTED), REDACTED);
  return scrubText(`${head.slice(0, queryAt)}${query ? `?${query}` : ""}${hash ? `#${hash}` : ""}`);
}

const URL_KEYS = new Set(["$current_url", "$referrer", "$initial_current_url", "$initial_referrer", "$pathname", "url", "href"]);

/** PostHog's own envelope fields: `token` is the public project key, which every event must carry. */
const SDK_KEYS = new Set(["token", "distinct_id"]);

type Plain = string | number | boolean | null | undefined | Plain[] | { [key: string]: Plain };

/**
 * Drops personal properties and redacts contact details from values, recursively. Keys PostHog
 * sets itself (`$…`) keep their values except URLs, which lose their sensitive query parameters.
 */
export function scrubProperties<T extends Record<string, unknown>>(properties: T): T {
  return scrubValue(properties as Plain, 0) as T;
}

function scrubValue(value: Plain, depth: number): Plain {
  if (typeof value === "string") return scrubText(value);
  if (value === null || typeof value !== "object" || depth > 6) return value;
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));
  const out: Record<string, Plain> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!key.startsWith("$") && !SDK_KEYS.has(key) && isPersonalKey(key)) continue;
    out[key] = URL_KEYS.has(key) && typeof item === "string" ? scrubUrl(item) : scrubValue(item, depth + 1);
  }
  return out;
}

/** The parts of a Sentry event this module touches, so it works for browser, server and edge events alike. */
export interface ScrubbableSentryEvent {
  message?: string;
  user?: { id?: string | number; [key: string]: unknown };
  request?: { url?: string; query_string?: unknown; cookies?: unknown; data?: unknown; headers?: Record<string, string> };
  exception?: { values?: { value?: string }[] };
  breadcrumbs?: { message?: string; data?: Record<string, unknown> }[];
  extra?: Record<string, unknown>;
  contexts?: Record<string, Record<string, unknown> | undefined>;
}

/** Context keys that hold a request URL or path, such as `contexts.nextjs.request_path` from onRequestError. */
const CONTEXT_URL_KEY = /(^|_)(url|path|href)$/i;

const DROP_HEADERS = new Set(["authorization", "cookie", "set-cookie", "x-device-token", "idempotency-key", "x-forwarded-for", "x-real-ip"]);

/**
 * Removes what Sentry would otherwise keep about a person: form bodies (passwords), cookies, auth
 * headers, the user's email and IP, and contact details inside messages and breadcrumbs. Only the
 * user id stays, so an error can be tied to a staff account without naming them.
 */
export function scrubSentryEvent<T extends ScrubbableSentryEvent>(event: T): T {
  if (event.message) event.message = scrubText(event.message);
  if (event.user) event.user = event.user.id === undefined ? {} : { id: event.user.id };
  if (event.request) {
    const request = event.request;
    delete request.cookies;
    delete request.data;
    if (typeof request.query_string === "string") request.query_string = scrubUrl(`?${request.query_string}`).slice(1);
    else delete request.query_string;
    if (request.url) request.url = scrubUrl(request.url);
    if (request.headers) {
      request.headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !DROP_HEADERS.has(name.toLowerCase())));
    }
  }
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
  }
  for (const crumb of event.breadcrumbs ?? []) {
    if (crumb.message) crumb.message = scrubText(crumb.message);
    if (crumb.data) crumb.data = scrubProperties(crumb.data);
  }
  // Contexts (os, browser, runtime, trace) keep their `name` keys, which are software, not people.
  // Request URLs in them lose sensitive query values, as request.url does.
  for (const context of Object.values(event.contexts ?? {})) {
    if (!context) continue;
    for (const [key, value] of Object.entries(context)) {
      if (typeof value === "string" && CONTEXT_URL_KEY.test(key)) context[key] = scrubUrl(value);
    }
  }
  if (event.extra) event.extra = scrubProperties(event.extra);
  return event;
}
