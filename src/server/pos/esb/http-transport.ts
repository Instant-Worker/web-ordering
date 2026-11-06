// ESB: dihapus permanen nanti
import "server-only";
import { REDACTED, scrubSecret, scrubSecretDeep } from "../redact";
import type { EsbRequest, EsbResponse, EsbTransport } from "./adapter";

/*
 * Sends ESB requests over HTTPS (docs/INTEGRATIONS.md, "ESB POS / OMS").
 *
 * ASSUMPTION: ESB has not supplied the OMS contract. The base URL comes from the integration's config,
 * and the auth header name, the auth scheme and the idempotency header name below are placeholders
 * (a bearer token in `Authorization`, the order id in `Idempotency-Key`). Only this file and the
 * paths in `adapter.ts` should change once the OMS documentation and sandbox arrive.
 *
 * The token is read on the server from the environment (see `factory.ts`) and never leaves this class:
 * `describe` shows the header as redacted, and a reply that echoes the token has it cut out after it
 * is parsed (so a JSON escape such as "\/" or "\u0041" cannot hide it) from every string at any depth.
 */

export interface EsbHttpConfig {
  /** https origin plus any base path, without a trailing slash. */
  baseUrl: string;
  token: string;
  /** ASSUMPTION: header that carries the credential. */
  authHeader: string;
  /** ASSUMPTION: prefix before the token ("Bearer"); empty sends the token alone. */
  authScheme: string;
  /** ASSUMPTION: header that carries the idempotency key. */
  idempotencyHeader: string;
  /** How long one request may take. Kept under the job's own timeout so the transport fails first. */
  timeoutMs: number;
}

export const DEFAULT_HTTP_CONFIG = {
  authHeader: "Authorization",
  authScheme: "Bearer",
  idempotencyHeader: "Idempotency-Key",
  timeoutMs: 30_000,
} as const;

/** Longest reply body read; the rest is dropped. */
const MAX_BODY_BYTES = 256 * 1024;

type Fetch = typeof fetch;

export class EsbTimeoutError extends Error {
  constructor(ms: number) {
    super(`no reply within ${ms / 1000} s`);
    this.name = "EsbTimeoutError";
  }
}

export class HttpEsbTransport implements EsbTransport {
  constructor(
    private readonly config: EsbHttpConfig,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  private url(path: string): string {
    return `${this.config.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  }

  private headers(request: EsbRequest, token: string): Record<string, string> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (request.body !== undefined) headers["content-type"] = "application/json";
    headers[this.config.authHeader] = this.config.authScheme ? `${this.config.authScheme} ${token}` : token;
    if (request.idempotencyKey) headers[this.config.idempotencyHeader] = request.idempotencyKey;
    return headers;
  }

  /** The request's own abort; the job's lease is derived from it (jobs.ts, runLeaseMs). */
  get timeoutMs(): number {
    return this.config.timeoutMs;
  }

  /** The value with the token, and its JSON-escaped forms, cut out of every string. */
  scrub<T>(value: T): T {
    return scrubSecretDeep(value, this.config.token);
  }

  describe(request: EsbRequest): Record<string, unknown> {
    return { url: this.url(request.path), headers: this.headers(request, REDACTED) };
  }

  async send(request: EsbRequest): Promise<EsbResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new EsbTimeoutError(this.config.timeoutMs)), this.config.timeoutMs);
    try {
      const response = await this.fetchImpl(this.url(request.path), {
        method: request.method,
        headers: this.headers(request, this.config.token),
        body: request.body === undefined ? undefined : JSON.stringify(request.body),
        signal: controller.signal,
        // A redirect could carry the credential to another host.
        redirect: "error",
        cache: "no-store",
      });
      // Parse first, then scrub: parsing decodes escapes that would hide the token from a scrub of the raw text.
      return { status: response.status, body: this.scrub(parseBody(await readCapped(response))) };
    } catch (error) {
      if (controller.signal.aborted) throw new EsbTimeoutError(this.config.timeoutMs);
      // Network errors carry no headers, but strip the token in case a library ever puts it in a message.
      throw new Error(scrubSecret((error as Error).message ?? "request failed", this.config.token));
    } finally {
      clearTimeout(timer);
    }
  }
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_BODY_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  if (size >= MAX_BODY_BYTES) await reader.cancel().catch(() => undefined);
  const bytes = new Uint8Array(Math.min(size, MAX_BODY_BYTES));
  let offset = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, bytes.length - offset);
    bytes.set(part, offset);
    offset += part.length;
    if (offset >= bytes.length) break;
  }
  return new TextDecoder().decode(bytes);
}

/** JSON when the reply is JSON; otherwise the text, so a proxy's HTML error page is still visible. */
function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { text };
  }
}
