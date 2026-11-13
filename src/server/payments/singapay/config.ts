/*
 * Singapay settings, read only from the environment (never stored in code, tests or docs). Both
 * environments are supported: SINGAPAY_ENVIRONMENT picks the host, and an unknown value is refused
 * rather than silently falling back to sandbox. Hosts are from
 * https://docs.singapay.id/api-reference/introduction.
 */

export const SINGAPAY_HOSTS = {
  sandbox: "https://sandbox-payment-b2b.singapay.id",
  production: "https://payment-b2b.singapay.id",
} as const;

export type SingapayEnvironment = keyof typeof SINGAPAY_HOSTS;

export interface SingapayConfig {
  environment: SingapayEnvironment;
  clientId: string;
  clientSecret: string;
  /** Sent as X-PARTNER-ID. */
  apiKey: string;
  /** The "HMAC Validation Key" of the dashboard. Optional: the docs say webhooks are signed with the client secret. */
  hmacKey: string | null;
  /** ULID of the Singapay account that receives QRIS money (GET /api/v1.0/accounts lists them). */
  accountId: string | null;
}

/** The webhook path to paste into the dashboard's Transaction (Money In) Notif URL. It is part of the signature. */
export const SINGAPAY_WEBHOOK_PATH = "/api/payments/singapay/notification";

const text = (value: string | undefined) => (value?.trim() ? value.trim() : null);

const isEnvironment = (value: string): value is SingapayEnvironment => Object.hasOwn(SINGAPAY_HOSTS, value);

/** The configuration, or null when Singapay is not set up here (the default). Throws on an unknown environment. */
export function singapayConfigFromEnv(env: Record<string, string | undefined> = process.env): SingapayConfig | null {
  const clientId = text(env.SINGAPAY_CLIENT_ID);
  const clientSecret = text(env.SINGAPAY_CLIENT_SECRET);
  const apiKey = text(env.SINGAPAY_API_KEY);
  if (!clientId || !clientSecret || !apiKey) return null;
  const environment = text(env.SINGAPAY_ENVIRONMENT) ?? "sandbox";
  if (!isEnvironment(environment)) throw new Error(`Singapay environment must be sandbox or production, not "${environment}"`);
  return { environment, clientId, clientSecret, apiKey, hmacKey: text(env.SINGAPAY_HMAC_KEY), accountId: text(env.SINGAPAY_ACCOUNT_ID) };
}
