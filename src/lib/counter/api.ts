/*
 * The Counter app's client for /api/counter/v1. Every write carries an idempotency key; the caller
 * keeps the key when it retries the same action, so a lost answer never runs the action twice.
 */

export class CounterApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details: Record<string, unknown> | undefined,
  ) {
    super(message);
    this.name = "CounterApiError";
  }

  /** No answer from the server: the action may or may not have run, so retry with the same key. */
  get isNetwork() {
    return this.code === "network";
  }
}

/**
 * A v4 UUID. crypto.randomUUID only exists in secure contexts (HTTPS or localhost), so a Counter
 * opened over plain HTTP on the shop's network (a dev server on the LAN) builds one from
 * crypto.getRandomValues, which every context has.
 */
export function newUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface CounterClientOptions {
  baseUrl?: string;
  deviceToken: string | null;
  sessionToken: string | null;
  fetch?: typeof fetch;
  newId?: () => string;
}

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export class CounterClient {
  deviceToken: string | null;
  sessionToken: string | null;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  readonly newId: () => string;

  constructor(opts: CounterClientOptions) {
    this.baseUrl = (opts.baseUrl ?? "/api/counter/v1").replace(/\/$/, "");
    this.deviceToken = opts.deviceToken;
    this.sessionToken = opts.sessionToken;
    this.fetchImpl = opts.fetch ?? ((input, init) => fetch(input, init));
    this.newId = opts.newId ?? newUuid;
  }

  /** Called when the device pairs or is reset. */
  setDeviceToken(token: string | null) {
    this.deviceToken = token;
  }

  /** Called when a cashier signs in or out. */
  setSessionToken(token: string | null) {
    this.sessionToken = token;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>("GET", path);
  }

  /** A write. Pass the same `key` when retrying the same action. */
  send<T>(method: Exclude<Method, "GET">, path: string, body?: unknown, key: string = this.newId()): Promise<T> {
    return this.request<T>(method, path, body, key);
  }

  private async request<T>(method: Method, path: string, body?: unknown, key?: string): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.deviceToken) headers["x-device-token"] = this.deviceToken;
    if (this.sessionToken) headers.authorization = `Bearer ${this.sessionToken}`;
    if (key) headers["idempotency-key"] = key;

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/${path.replace(/^\//, "")}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
      });
    } catch {
      throw new CounterApiError("network", "Tidak ada koneksi ke server.", 0, undefined);
    }

    let payload: { data?: T; error?: { code: string; message: string; details?: Record<string, unknown> } } | null = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (response.ok && payload && "data" in payload) return payload.data as T;
    if (payload?.error) throw new CounterApiError(payload.error.code, payload.error.message, response.status, payload.error.details);
    if (response.status >= 500) throw new CounterApiError("network", "Server sedang bermasalah. Coba lagi.", response.status, undefined);
    throw new CounterApiError("unknown", "Jawaban server tidak dikenali.", response.status, undefined);
  }
}

/**
 * The message for a refusal that means the till's cart is priced from a stale menu, or null for any other
 * error. The caller drops the checkout and refreshes the menu, so the next send goes with new prices. A
 * basket that no longer matches a manager's approval is one of them (#401): asking for the PIN again for
 * the same stale cart would be refused again.
 */
export function staleCartMessage(error: unknown): string | null {
  if (!(error instanceof CounterApiError)) return null;
  if (error.code === "price_changed") return "Harga berubah. Keranjang sudah dihitung ulang; periksa total lalu kirim lagi.";
  if (error.code === "unavailable") return error.message;
  if (error.details?.reason === "approval_basket_changed") return "Harga atau isi pesanan berubah. Keranjang sudah dihitung ulang; periksa total lalu kirim lagi.";
  return null;
}
