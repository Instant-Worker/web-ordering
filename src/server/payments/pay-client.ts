/*
 * Servana Pay client for Studio's setup screens (docs/prd/payment-service.md section 12). Server-only:
 * the client secret never reaches the browser. Pay answers in the shapes of services/pay/openapi.yaml;
 * anything else is treated as Pay being unavailable.
 */

export interface PayConfig {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
}

export interface PayMethodSetting {
  method: string;
  store_id: string | null;
  enabled: boolean;
  min_amount: number | null;
  max_amount: number | null;
}

export interface PayGateway {
  provider: string;
  environment: "sandbox";
  /** null until the gateway is connected for this merchant. */
  status: "draft" | "sandbox_ok" | "active" | "degraded" | "disabled" | null;
  verified_at: string | null;
  supported_methods: { method: string; min_amount: number | null; max_amount: number | null }[];
  methods: PayMethodSetting[];
}

export interface PaySetup {
  stores: { store_id: string; name: string }[];
  gateways: PayGateway[];
}

export interface PayTest {
  test_id: string;
  provider: string;
  method: string;
  amount: number;
  instruction: { kind: string; value?: string };
  expires_at: string;
}

export type PayTestState = "pending" | "paid" | "wrong_amount" | "expired" | "failed" | "cancelled" | "not_found";

export class PayError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "PayError";
  }
}

/** Pay's address and Studio's own client from the environment, or null when Pay is not set up here. */
export function payConfigFromEnv(env: Record<string, string | undefined> = process.env): PayConfig | null {
  const baseUrl = env.PAY_URL?.trim().replace(/\/+$/, "");
  const clientId = env.PAY_CLIENT_ID?.trim();
  const clientSecret = env.PAY_CLIENT_SECRET?.trim();
  if (!baseUrl || !clientId || !clientSecret) return null;
  if (!/^https?:\/\//.test(baseUrl)) return null;
  return { baseUrl, clientId, clientSecret };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readSetup(body: unknown): PaySetup {
  if (!isObject(body) || !Array.isArray(body.stores) || !Array.isArray(body.gateways)) throw new PayError("bad_response", "Servana Pay menjawab dengan bentuk yang tidak dikenal.", 502);
  return body as unknown as PaySetup;
}

function readGateway(body: unknown): PayGateway {
  if (!isObject(body) || typeof body.provider !== "string" || !Array.isArray(body.methods) || !Array.isArray(body.supported_methods)) throw new PayError("bad_response", "Servana Pay menjawab dengan bentuk yang tidak dikenal.", 502);
  return body as unknown as PayGateway;
}

export function createPayClient(config: PayConfig, fetchImpl: typeof fetch = fetch, now: () => number = Date.now) {
  let token: { value: string; expiresAt: number } | null = null;

  async function send(method: string, path: string, body?: unknown, retried = false): Promise<unknown> {
    if (!token || token.expiresAt <= now()) {
      const res = await fetchImpl(`${config.baseUrl}/v1/auth/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret }), signal: AbortSignal.timeout(10_000) }).catch(() => null);
      if (!res) throw new PayError("unreachable", "Servana Pay tidak bisa dihubungi.", 503);
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok || !isObject(json) || typeof json.access_token !== "string" || typeof json.expires_in !== "number") throw new PayError("unauthorized", "Studio belum diizinkan masuk ke Servana Pay.", 502);
      token = { value: json.access_token, expiresAt: now() + (json.expires_in - 30) * 1000 };
    }
    const res = await fetchImpl(`${config.baseUrl}${path}`, { method, headers: { authorization: `Bearer ${token.value}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!res) throw new PayError("unreachable", "Servana Pay tidak bisa dihubungi.", 503);
    if (res.status === 401 && !retried) {
      token = null;
      return send(method, path, body, true);
    }
    const json: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const err = isObject(json) && isObject(json.error) ? json.error : {};
      throw new PayError(typeof err.code === "string" ? err.code : "error", typeof err.message === "string" ? err.message : "Servana Pay menolak permintaan.", res.status);
    }
    return json;
  }

  const base = (merchantId: string) => `/v1/merchants/${encodeURIComponent(merchantId)}`;
  return {
    async getSetup(merchantId: string): Promise<PaySetup> {
      return readSetup(await send("GET", `${base(merchantId)}/setup`));
    },
    async putStore(merchantId: string, storeId: string, name: string): Promise<void> {
      await send("PUT", `${base(merchantId)}/stores/${encodeURIComponent(storeId)}`, { name });
    },
    async connectGateway(merchantId: string, provider: string): Promise<PayGateway> {
      return readGateway(await send("PUT", `${base(merchantId)}/gateways/${encodeURIComponent(provider)}`));
    },
    async putMethod(merchantId: string, provider: string, method: string, input: { enabled: boolean; storeId: string | null; minAmount: number | null; maxAmount: number | null }): Promise<void> {
      await send("PUT", `${base(merchantId)}/gateways/${encodeURIComponent(provider)}/methods/${encodeURIComponent(method)}`, { enabled: input.enabled, store_id: input.storeId, min_amount: input.minAmount, max_amount: input.maxAmount });
    },
    async startTest(merchantId: string, provider: string): Promise<PayTest> {
      const body = await send("POST", `${base(merchantId)}/gateways/${encodeURIComponent(provider)}/tests`);
      if (!isObject(body) || typeof body.test_id !== "string" || !isObject(body.instruction)) throw new PayError("bad_response", "Servana Pay menjawab dengan bentuk yang tidak dikenal.", 502);
      return body as unknown as PayTest;
    },
    async checkTest(merchantId: string, provider: string, testId: string): Promise<{ state: PayTestState; paidAmount: number | null }> {
      const body = await send("GET", `${base(merchantId)}/gateways/${encodeURIComponent(provider)}/tests/${encodeURIComponent(testId)}`);
      if (!isObject(body) || typeof body.state !== "string") throw new PayError("bad_response", "Servana Pay menjawab dengan bentuk yang tidak dikenal.", 502);
      return { state: body.state as PayTestState, paidAmount: typeof body.paid_amount === "number" ? body.paid_amount : null };
    },
  };
}

export type PayClient = ReturnType<typeof createPayClient>;

/** Studio's client, or null when PAY_URL, PAY_CLIENT_ID or PAY_CLIENT_SECRET is missing. One per process so the token is reused. */
let shared: PayClient | null | undefined;
export function getPayClient(): PayClient | null {
  if (shared === undefined) {
    const config = payConfigFromEnv();
    shared = config ? createPayClient(config) : null;
  }
  return shared;
}
