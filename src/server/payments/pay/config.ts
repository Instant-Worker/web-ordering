/*
 * Servana Pay settings, read only from the environment. Pay is the platform's own service
 * (services/pay): one client for every merchant, so no per-merchant secret is stored here.
 */

export interface PayConfig {
  /** Base URL including /v1, no trailing slash. */
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** Signing secret of the subscription that points at /api/payments/pay/events. */
  webhookSecret: string | null;
}

const text = (value: string | undefined) => (value?.trim() ? value.trim() : null);

/** The configuration, or null when this server is not set up to reach Pay (the default). */
export function payConfigFromEnv(env: Record<string, string | undefined> = process.env): PayConfig | null {
  const baseUrl = text(env.PAY_API_URL);
  const clientId = text(env.PAY_CLIENT_ID);
  const clientSecret = text(env.PAY_CLIENT_SECRET);
  if (!baseUrl || !clientId || !clientSecret) return null;
  return { baseUrl: baseUrl.replace(/\/+$/, ""), clientId, clientSecret, webhookSecret: text(env.PAY_WEBHOOK_SECRET) };
}
