import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createStreamGuard } from "./stream-guard.ts";
import { attachWebSocket } from "./ws.ts";
import { loadKeys } from "./auth.ts";
import { createDb } from "./db.ts";
import { createFakeAdapter } from "./adapters/fake.ts";
import { createSingapayAdapter, singapayCredentialsFromEnv } from "./adapters/singapay/adapter.ts";
import { fetchTransport } from "./adapters/singapay/transport.ts";
import { deliverDue } from "./deliveries.ts";
import { httpsPost } from "./outbound.ts";
import { parseSecretsKey } from "./secrets.ts";
import { expireDue, pollOpenAttempts } from "./payments.ts";
import { retryPendingRefunds } from "./refunds.ts";

const url = process.env.PAY_DATABASE_URL;
if (!url) throw new Error("PAY_DATABASE_URL is not set");
// No gateway is approved for production (ADR-112): the fake and the Singapay sandbox adapters exist, and only outside production.
if (process.env.NODE_ENV === "production") throw new Error("Servana Pay has no approved gateway yet; do not run it in production");

// Singapay is on only when its sandbox credentials are in the environment.
const singapayCredentials = singapayCredentialsFromEnv();
const adapters = { fake: createFakeAdapter().adapter, ...(singapayCredentials ? { singapay: createSingapayAdapter({ credentials: singapayCredentials, transport: fetchTransport() }) } : {}) };
const deps = { db: createDb(url), adapters, now: () => new Date(), deliver: httpsPost, secretsKey: parseSecretsKey(process.env.PAY_SECRETS_KEY), gatewayEnvironment: singapayCredentials?.environment === "production" ? ("live" as const) : ("sandbox" as const) };
const webhooks = singapayCredentials ? { singapay: { keys: [singapayCredentials.clientSecret, ...(singapayCredentials.hmacKey ? [singapayCredentials.hmacKey] : [])], endpoint: "/v1/webhooks/singapay" } } : {};
const port = Number(process.env.PORT ?? 8080);
const keys = loadKeys(process.env.PAY_JWT_PRIVATE_KEY);
const guard = createStreamGuard();
const server = serve({ fetch: createApp(deps, keys, webhooks, { pollMs: 1_000, keepaliveMs: 25_000, guard }).fetch, port });
attachWebSocket(server as Server, deps, keys, guard);
console.log(`servana-pay listening on :${port}`);

// The worker, in the same process for now: expire unpaid payments, ask gateways about open attempts, and retry refunds the gateway did not answer.
setInterval(() => {
  void expireDue(deps).catch((e: unknown) => console.error("expireDue", e instanceof Error ? e.message : "unknown"));
  void deliverDue(deps).catch((e: unknown) => console.error("deliverDue", e instanceof Error ? e.message : "unknown"));
  void pollOpenAttempts(deps).catch((e: unknown) => console.error("pollOpenAttempts", e instanceof Error ? e.message : "unknown"));
  void retryPendingRefunds(deps).catch((e: unknown) => console.error("retryPendingRefunds", e instanceof Error ? e.message : "unknown"));
}, 15_000);
