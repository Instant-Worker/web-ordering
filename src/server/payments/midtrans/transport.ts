/*
 * How the Midtrans adapter reaches Midtrans. Production uses plain fetch; tests pass a fake that
 * answers like Midtrans, so no test ever calls the network or needs real keys.
 */

export interface MidtransHttpRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface MidtransHttpResponse {
  status: number;
  /** Parsed JSON, or null when the body was empty or not JSON. */
  body: unknown;
}

export type MidtransTransport = (request: MidtransHttpRequest) => Promise<MidtransHttpResponse>;

/** How long one call to Midtrans may take before it counts as failed. */
export const MIDTRANS_TIMEOUT_MS = 15_000;

export function fetchTransport(timeoutMs: number = MIDTRANS_TIMEOUT_MS): MidtransTransport {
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
