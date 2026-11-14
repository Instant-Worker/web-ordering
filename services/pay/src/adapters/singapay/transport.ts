/*
 * How the Singapay adapter reaches Singapay. Production uses plain fetch; tests pass a fake that
 * answers like Singapay, so no test calls the network or needs real keys.
 */

export interface SingapayHttpRequest {
  method: "GET" | "POST" | "PATCH";
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface SingapayHttpResponse {
  status: number;
  /** Parsed JSON, or null when the body was empty or not JSON. */
  body: unknown;
}

export type SingapayTransport = (request: SingapayHttpRequest) => Promise<SingapayHttpResponse>;

const TIMEOUT_MS = 15_000;

export function fetchTransport(timeoutMs: number = TIMEOUT_MS): SingapayTransport {
  return async (request) => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: response.status, body };
  };
}
