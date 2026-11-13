import type { ProviderLog } from "../sender";

/**
 * The HTTP call a provider adapter makes, behind a function so tests hand in a fake and no SDK is
 * needed. A POST body is JSON text (a GET has none); the response body is kept as text and parsed by
 * the adapter.
 */
export interface HttpRequest {
  method: "POST" | "GET" | "DELETE";
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

export interface HttpResponse {
  status: number;
  body: string;
}

export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;

/** `fetch` with a time limit. A provider that does not answer in time counts as a network failure. */
export function fetchTransport(timeoutMs = 15_000): HttpTransport {
  return async (request) => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body ?? undefined,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    return { status: response.status, body: await response.text() };
  };
}

const REDACTED = "[redacted]";
const SECRET_HEADERS = new Set(["authorization", "x-api-key", "api-key", "cookie"]);
/** Longest provider body kept in a log. */
const MAX_BODY = 4000;

/**
 * Replaces every occurrence of each secret in a string. Empty secrets are ignored. Adapters run every
 * ProviderError message built from provider or transport text through this, because the queue stores
 * that message (crm_messages.error, crm_phone_otps.error) outside the scrubbed log.
 */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join(REDACTED);
  return out;
}

/** A body as it is kept: JSON when it parses, else text, with secrets replaced and long text cut. */
function keepBody(text: string, secrets: readonly string[]): unknown {
  const clean = scrubSecrets(text, secrets);
  try {
    return JSON.parse(clean) as unknown;
  } catch {
    return clean.length > MAX_BODY ? `${clean.slice(0, MAX_BODY)}…` : clean;
  }
}

/**
 * The call as it may be stored: secret headers dropped to "[redacted]", and every secret (API key,
 * access token, verification code) replaced wherever it appears in the URL or the bodies.
 */
export function providerLog(
  provider: string,
  request: HttpRequest,
  response: HttpResponse | null,
  secrets: readonly string[],
  error?: string,
  at: Date = new Date(),
): ProviderLog {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    headers[name] = SECRET_HEADERS.has(name.toLowerCase()) ? REDACTED : scrubSecrets(value, secrets);
  }
  return {
    provider,
    request: { method: request.method, url: scrubSecrets(request.url, secrets), headers, body: request.body === null ? null : keepBody(request.body, secrets) },
    response: response ? { status: response.status, body: keepBody(response.body, secrets) } : null,
    ...(error ? { error: scrubSecrets(error, secrets).slice(0, 500) } : {}),
    at: at.toISOString(),
  };
}

/** Whether sending the same request again can help: a timeout, a clash with the same request still running, throttling or a server fault. */
export function retryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

export function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
