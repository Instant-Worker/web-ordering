import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadKeys } from "./auth.ts";
import { createDb } from "./db.ts";
import { createFakeAdapter } from "./adapters/fake.ts";
import { expireDue } from "./payments.ts";
import { retryPendingRefunds } from "./refunds.ts";

const url = process.env.PAY_DATABASE_URL;
if (!url) throw new Error("PAY_DATABASE_URL is not set");
// No gateway is approved yet (ADR-112): only the fake adapter exists, and only outside production.
if (process.env.NODE_ENV === "production") throw new Error("Servana Pay has no real gateway adapter yet; do not run it in production");

const deps = { db: createDb(url), adapters: { fake: createFakeAdapter().adapter }, now: () => new Date() };
const port = Number(process.env.PORT ?? 8080);
serve({ fetch: createApp(deps, loadKeys(process.env.PAY_JWT_PRIVATE_KEY)).fetch, port });
console.log(`servana-pay listening on :${port}`);

// The worker, in the same process for now: expire unpaid payments and retry refunds the gateway did not answer.
setInterval(() => {
  void expireDue(deps).catch((e: unknown) => console.error("expireDue", e instanceof Error ? e.message : "unknown"));
  void retryPendingRefunds(deps).catch((e: unknown) => console.error("retryPendingRefunds", e instanceof Error ? e.message : "unknown"));
}, 15_000);
