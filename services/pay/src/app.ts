import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { checkGatewayTest, clearMethod, connectGateway, getSetup, putGatewayAccount, putMethod, putStore, startGatewayTest } from "./admin.ts";
import { assertMerchant, signTicket, signToken, verifySecret, verifyTicket, verifyToken, type AuthClaims, type TokenKeys } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { ApiError } from "./errors.ts";
import { EVENT_TYPES } from "./events.ts";
import { cancelPayment, confirmCashier, createPayment, getPayment, listEvents, listPayments } from "./payments.ts";
import { eventStream } from "./stream.ts";
import { createStreamGuard, type StreamGuard } from "./stream-guard.ts";
import { completeManualRefund, createRefund, listMerchantRefunds, listRefunds } from "./refunds.ts";
import { createSubscription, disableSubscription, listDeliveries, listSubscriptions, replayDelivery } from "./subscriptions.ts";
import { handleSingapayWebhook, type SingapayWebhookConfig } from "./webhooks.ts";

export type Env = { Variables: { requestId: string; claims: AuthClaims } };

/** The stable error body of every non-2xx answer (openapi.yaml, Error). */
export function errorBody(code: string, message: string, requestId: string, param?: string, details?: Record<string, number | string>) {
  return { error: { code, message, ...(param ? { param } : {}), ...(details ? { details } : {}), request_id: requestId } };
}

const uuid = z.string().uuid();
const rupiah = z.number().int().safe().positive();

const createPaymentBody = z.object({
  merchant_id: uuid,
  store_id: uuid.nullish(),
  reference: z.string().min(1).max(128),
  purpose: z.string().min(1).max(32).default("order"),
  amount: rupiah,
  method: z.string().min(1).max(64),
  expires_in: z.number().int().min(60).max(86_400).default(900),
  description: z.string().max(200).nullish(),
  metadata: z.record(z.string(), z.string().max(200)).refine((m) => Object.keys(m).length <= 20, "At most 20 keys").default({}),
  /** Only with method `card`. The messages below never repeat a value, so a rejected card is not echoed back or logged. */
  card: z
    .object({
      number: z.string().regex(/^\d{12,19}$/, "card.number must be 12 to 19 digits"),
      expiry: z.string().regex(/^(0[1-9]|1[0-2])\d{2}$/, "card.expiry must be MMYY"),
      cvv: z.string().regex(/^\d{3,4}$/, "card.cvv must be 3 or 4 digits"),
      holder_name: z.string().trim().min(1).max(100),
      holder_email: z.string().trim().email().max(200),
      billing: z.object({
        name: z.string().trim().min(1).max(100),
        email: z.string().trim().email().max(200),
        phone: z.string().trim().min(6).max(20),
        address: z.string().trim().min(1).max(200),
        city: z.string().trim().min(1).max(100),
        state: z.string().trim().min(1).max(100),
        postal_code: z.string().trim().min(1).max(12),
        country: z.string().regex(/^[A-Z]{2}$/, "card.billing.country must be two capital letters"),
      }),
    })
    .strict()
    .optional(),
});
const confirmCashierBody = z.object({ amount: rupiah, confirmed_by: z.string().trim().min(1).max(120).nullish() });
const createRefundBody = z.object({ amount: rupiah.optional(), reason: z.string().min(1).max(200) });
const completeRefundBody = z.object({ note: z.string().trim().max(500).default(""), actor_name: z.string().trim().min(1).max(120).optional() });
const createSubscriptionBody = z.object({ url: z.string().max(2000), event_types: z.array(z.enum(EVENT_TYPES)).max(EVENT_TYPES.length).default([]) });
const storeBody = z.object({ name: z.string().trim().min(1).max(200) });
const accountBody = z.object({ account_id: z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, "account_id may hold letters, digits, _ and -").nullable() });
const methodBody = z
  .object({ enabled: z.boolean(), store_id: uuid.nullish(), min_amount: z.number().int().safe().min(0).nullish(), max_amount: rupiah.nullish() })
  .refine((b) => b.min_amount == null || b.max_amount == null || b.min_amount <= b.max_amount, { message: "min_amount must not be above max_amount", path: ["min_amount"] });
const tokenBody = z.object({ client_id: uuid, client_secret: z.string().min(1).max(200) });

/** At most `max` failed token requests per client and address in a window; then 429 until it passes. */
function createFailureLimiter(max: number, windowMs: number, maxKeys = 10_000) {
  const seen = new Map<string, { count: number; resetAt: number }>();
  return {
    blocked(key: string, now: number) {
      const e = seen.get(key);
      return Boolean(e && e.resetAt > now && e.count >= max);
    },
    fail(key: string, now: number) {
      const e = seen.get(key);
      if (e && e.resetAt > now) e.count += 1;
      else {
        seen.delete(key);
        seen.set(key, { count: 1, resetAt: now + windowMs });
        if (seen.size > maxKeys) seen.delete(seen.keys().next().value!);
      }
    },
    clear(key: string) {
      seen.delete(key);
    },
  };
}

export function createApp(deps: Deps, keys: TokenKeys, webhooks: { singapay?: SingapayWebhookConfig } = {}, stream: { pollMs: number; keepaliveMs: number; maxPerClient?: number; guard?: StreamGuard } = { pollMs: 1_000, keepaliveMs: 25_000 }): Hono<Env> {
  const app = new Hono<Env>();

  app.use(async (c, next) => {
    c.set("requestId", c.req.header("x-request-id") ?? crypto.randomUUID());
    await next();
  });
  app.use("/v1/*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json(errorBody("payload_too_large", "Body is too large", c.get("requestId")), 413) }));

  app.get("/healthz", (c) => c.json({ ok: true }));

  async function parse<T extends z.ZodType>(c: Context<Env>, schema: T): Promise<z.output<T>> {
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      throw new ApiError(400, "invalid_json", "Body must be JSON");
    }
    const result = schema.safeParse(json);
    if (!result.success) {
      const issue = result.error.issues[0]!;
      throw new ApiError(400, "invalid_request", issue.message, issue.path.join(".") || undefined);
    }
    return result.data;
  }
  const idempotencyKey = (c: Context<Env>) => {
    const key = c.req.header("idempotency-key");
    if (!key) throw new ApiError(400, "invalid_idempotency_key", "Idempotency-Key header is required", "Idempotency-Key");
    return key;
  };
  const pathId = (c: Context<Env>) => {
    const id = c.req.param("id");
    if (!id || !uuid.safeParse(id).success) throw new ApiError(404, "payment_not_found", "No such payment");
    return id;
  };

  const tokenFailures = createFailureLimiter(10, 60_000);
  app.post("/v1/auth/token", async (c) => {
    const body = await parse(c, tokenBody);
    const who = `${body.client_id}|${c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "-"}`;
    if (tokenFailures.blocked(who, deps.now().getTime())) throw new ApiError(429, "too_many_attempts", "Too many failed attempts, try again in a minute");
    const client = await deps.db.selectFrom("clients").selectAll().where("client_id", "=", body.client_id).executeTakeFirst();
    const ok = await verifySecret(body.client_secret, client?.secret_hash ?? "scrypt$00$00");
    if (!client || !ok || client.status !== "active") {
      tokenFailures.fail(who, deps.now().getTime());
      throw new ApiError(401, "unauthorized", "Wrong client id or secret");
    }
    tokenFailures.clear(who);
    const grants = await deps.db.selectFrom("client_grants").select("merchant_id").where("client_id", "=", client.client_id).execute();
    const { token, expiresIn } = signToken(keys, client.client_id, grants.map((g) => g.merchant_id), deps.now());
    return c.json({ access_token: token, expires_in: expiresIn });
  });

  // Single-use is per instance; a ticket lives 60 seconds, so this stays small.
  const guard = stream.guard ?? createStreamGuard(stream.maxPerClient);

  app.use("/v1/*", async (c, next) => {
    // Gateways call the webhook routes with their own signature, not a client token.
    if (c.req.path === "/v1/auth/token" || c.req.path.startsWith("/v1/webhooks/")) return next();
    // A stream may open with a one-use ticket instead of the bearer token (PRD 11.2).
    const ticket = c.req.path === "/v1/stream" ? c.req.query("ticket") : undefined;
    if (ticket) {
      const claims = verifyTicket(keys, ticket, deps.now());
      guard.redeem(claims, deps.now());
      c.set("claims", claims);
      return next();
    }
    const header = c.req.header("authorization") ?? "";
    if (!header.startsWith("Bearer ")) throw new ApiError(401, "unauthorized", "Missing or invalid token");
    c.set("claims", verifyToken(keys, header.slice(7), deps.now()));
    await next();
  });

  const singapay = webhooks.singapay;
  if (singapay) {
    app.post("/v1/webhooks/singapay", async (c) => {
      const result = await handleSingapayWebhook(deps, singapay, { rawBody: await c.req.text(), headers: Object.fromEntries(c.req.raw.headers) });
      return c.json(result.body, result.status);
    });
  }

  app.post("/v1/payments", async (c) => {
    const b = await parse(c, createPaymentBody);
    if (b.card && b.method !== "card") throw new ApiError(400, "invalid_request", "card is only for method card", "card");
    const answer = await createPayment(deps, c.get("claims"), idempotencyKey(c), {
      merchantId: b.merchant_id,
      storeId: b.store_id ?? null,
      reference: b.reference,
      purpose: b.purpose,
      amount: b.amount,
      method: b.method,
      expiresIn: b.expires_in,
      description: b.description ?? null,
      metadata: b.metadata,
    }, b.card && { number: b.card.number, expiry: b.card.expiry, cvv: b.card.cvv, holderName: b.card.holder_name, holderEmail: b.card.holder_email, billing: { name: b.card.billing.name, email: b.card.billing.email, phone: b.card.billing.phone, address: b.card.billing.address, city: b.card.billing.city, state: b.card.billing.state, postalCode: b.card.billing.postal_code, country: b.card.billing.country } });
    return c.json(answer.body, answer.status as 200 | 201);
  });

  app.get("/v1/payments", async (c) => {
    const when = z.string().datetime({ offset: true }).optional();
    const q = z.object({ merchant_id: uuid, reference: z.string().optional(), status: z.string().optional(), store_id: uuid.optional(), method: z.string().max(40).optional(), created_from: when, created_to: when, updated_since: when, order: z.enum(["asc", "desc"]).default("asc"), cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(c.req.query());
    if (!q.success) throw new ApiError(400, "invalid_request", q.error.issues[0]!.message, q.error.issues[0]!.path.join("."));
    const date = (v?: string) => (v ? new Date(v) : undefined);
    return c.json(await listPayments(deps, c.get("claims"), { merchantId: q.data.merchant_id, reference: q.data.reference, status: q.data.status, storeId: q.data.store_id, method: q.data.method, createdFrom: date(q.data.created_from), createdTo: date(q.data.created_to), updatedSince: date(q.data.updated_since), order: q.data.order, cursor: q.data.cursor, limit: q.data.limit }));
  });

  app.get("/v1/payments/:id", async (c) => c.json(await getPayment(deps, c.get("claims"), pathId(c), c.req.query("refresh") === "true")));
  app.post("/v1/payments/:id/cancel", async (c) => c.json(await cancelPayment(deps, c.get("claims"), idempotencyKey(c), pathId(c))));

  app.post("/v1/payments/:id/confirm-cashier", async (c) => {
    const body = await parse(c, confirmCashierBody);
    return c.json(await confirmCashier(deps, c.get("claims"), idempotencyKey(c), pathId(c), { amount: body.amount, confirmedBy: body.confirmed_by ?? null }));
  });

  app.post("/v1/payments/:id/refunds", async (c) => {
    const answer = await createRefund(deps, c.get("claims"), pathId(c), idempotencyKey(c), await parse(c, createRefundBody));
    return c.json(answer.body, answer.status as 200 | 201);
  });
  app.get("/v1/payments/:id/refunds", async (c) => c.json(await listRefunds(deps, c.get("claims"), pathId(c))));

  app.get("/v1/refunds", async (c) => {
    const q = z.object({ merchant_id: uuid, status: z.enum(["pending", "succeeded", "failed", "pending_manual"]).optional(), mode: z.enum(["provider", "manual"]).optional(), order: z.enum(["asc", "desc"]).default("asc"), cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(c.req.query());
    if (!q.success) throw new ApiError(400, "invalid_request", q.error.issues[0]!.message, q.error.issues[0]!.path.join("."));
    return c.json(await listMerchantRefunds(deps, c.get("claims"), { merchantId: q.data.merchant_id, status: q.data.status, mode: q.data.mode, order: q.data.order, cursor: q.data.cursor, limit: q.data.limit }));
  });
  app.post("/v1/refunds/:id/complete", async (c) => {
    idempotencyKey(c);
    const id = c.req.param("id");
    if (!uuid.safeParse(id).success) throw new ApiError(404, "refund_not_found", "No such refund");
    const body = await parse(c, completeRefundBody);
    return c.json(await completeManualRefund(deps, c.get("claims"), id, body.note, body.actor_name ?? null));
  });

  app.get("/v1/events", async (c) => {
    const q = z.object({ merchant_id: uuid, after: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(100) }).safeParse(c.req.query());
    if (!q.success) throw new ApiError(400, "invalid_request", q.error.issues[0]!.message, q.error.issues[0]!.path.join("."));
    assertMerchant(c.get("claims"), q.data.merchant_id);
    return c.json(await listEvents(deps, c.get("claims"), { merchantId: q.data.merchant_id, after: q.data.after, limit: q.data.limit }));
  });

  const subscriptionId = (c: Context<Env>) => {
    const id = c.req.param("id");
    if (!id || !uuid.safeParse(id).success) throw new ApiError(404, "subscription_not_found", "No such subscription");
    return id;
  };
  app.post("/v1/subscriptions", async (c) => {
    const b = await parse(c, createSubscriptionBody);
    return c.json(await createSubscription(deps, c.get("claims"), { url: b.url, eventTypes: b.event_types }), 201);
  });
  app.get("/v1/subscriptions", async (c) => c.json(await listSubscriptions(deps, c.get("claims"))));
  app.delete("/v1/subscriptions/:id", async (c) => c.json(await disableSubscription(deps, c.get("claims"), subscriptionId(c))));
  app.get("/v1/subscriptions/:id/deliveries", async (c) => {
    const q = z.object({ status: z.enum(["pending", "delivered", "dead"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(c.req.query());
    if (!q.success) throw new ApiError(400, "invalid_request", q.error.issues[0]!.message, q.error.issues[0]!.path.join("."));
    return c.json(await listDeliveries(deps, c.get("claims"), subscriptionId(c), q.data));
  });
  app.post("/v1/deliveries/:id/replay", async (c) => {
    const id = c.req.param("id");
    if (!uuid.safeParse(id).success) throw new ApiError(404, "delivery_not_found", "No such delivery");
    return c.json(await replayDelivery(deps, c.get("claims"), id));
  });

  app.post("/v1/stream/tickets", (c) => {
    const { ticket, expiresIn } = signTicket(keys, c.get("claims"), deps.now());
    return c.json({ ticket, expires_in: expiresIn });
  });

  const csv = (max: number, item: z.ZodString) => z.string().transform((s) => s.split(",").filter(Boolean)).pipe(z.array(item).max(max)).default([]);
  const eventType = z.string().regex(/^[a-z_]+(\.([a-z_]+|\*))?$/, "Not an event type");
  app.get("/v1/stream", async (c) => {
    const lastEventId = c.req.header("last-event-id");
    const q = z.object({ merchant_id: uuid, types: csv(20, eventType), payment_ids: csv(50, uuid), store_ids: csv(50, uuid), ticket: z.string().optional(), after: z.coerce.number().int().min(0).optional() }).safeParse(c.req.query());
    if (!q.success) throw new ApiError(400, "invalid_request", q.error.issues[0]!.message, q.error.issues[0]!.path.join("."));
    if (lastEventId !== undefined && !/^\d{1,15}$/.test(lastEventId)) throw new ApiError(400, "invalid_request", "Last-Event-ID must be a seq", "Last-Event-ID");
    assertMerchant(c.get("claims"), q.data.merchant_id);
    // Resume from Last-Event-ID, else ?after=, else follow from now.
    const resume = lastEventId !== undefined ? Number(lastEventId) : q.data.after;
    const after = resume ?? (await deps.db.selectFrom("merchant_event_cursors").select("last_seq").where("merchant_id", "=", q.data.merchant_id).executeTakeFirst())?.last_seq ?? 0;
    const client = c.get("claims").sub;
    const onClose = guard.acquire(client);
    return new Response(eventStream(deps, { merchantId: q.data.merchant_id, after, types: q.data.types, paymentIds: q.data.payment_ids, storeIds: q.data.store_ids }, { pollMs: stream.pollMs, keepaliveMs: stream.keepaliveMs, signal: c.req.raw.signal, onClose }), {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
    });
  });

  // Setup of a merchant (PRD section 12): stores, gateways, methods, and the sandbox test.
  const merchantParam = (c: Context<Env>) => {
    const id = c.req.param("merchant_id");
    if (!id || !uuid.safeParse(id).success) throw new ApiError(404, "merchant_not_found", "No such merchant");
    return id;
  };
  const uuidParam = (c: Context<Env>, name: string, code: string) => {
    const id = c.req.param(name);
    if (!id || !uuid.safeParse(id).success) throw new ApiError(404, code, "Not found");
    return id;
  };
  app.get("/v1/merchants/:merchant_id/setup", async (c) => c.json(await getSetup(deps, c.get("claims"), merchantParam(c))));
  app.put("/v1/merchants/:merchant_id/stores/:store_id", async (c) => {
    const merchantId = merchantParam(c);
    const storeId = uuidParam(c, "store_id", "store_not_found");
    return c.json(await putStore(deps, c.get("claims"), merchantId, storeId, (await parse(c, storeBody)).name));
  });
  app.put("/v1/merchants/:merchant_id/gateways/:provider", async (c) => c.json(await connectGateway(deps, c.get("claims"), merchantParam(c), c.req.param("provider"))));
  app.put("/v1/merchants/:merchant_id/gateways/:provider/account", async (c) => {
    const merchantId = merchantParam(c);
    return c.json(await putGatewayAccount(deps, c.get("claims"), merchantId, c.req.param("provider"), (await parse(c, accountBody)).account_id));
  });
  app.put("/v1/merchants/:merchant_id/gateways/:provider/methods/:method", async (c) => {
    const merchantId = merchantParam(c);
    const b = await parse(c, methodBody);
    return c.json(await putMethod(deps, c.get("claims"), merchantId, c.req.param("provider"), c.req.param("method"), { enabled: b.enabled, storeId: b.store_id ?? null, minAmount: b.min_amount ?? null, maxAmount: b.max_amount ?? null }));
  });
  app.delete("/v1/merchants/:merchant_id/gateways/:provider/methods/:method", async (c) => {
    const merchantId = merchantParam(c);
    const storeId = c.req.query("store_id");
    if (!storeId || !uuid.safeParse(storeId).success) throw new ApiError(422, "store_not_found", "store_id (a store uuid) is required", "store_id");
    return c.json(await clearMethod(deps, c.get("claims"), merchantId, c.req.param("provider"), c.req.param("method"), storeId));
  });
  app.post("/v1/merchants/:merchant_id/gateways/:provider/tests", async (c) => c.json(await startGatewayTest(deps, c.get("claims"), merchantParam(c), c.req.param("provider")), 201));
  app.get("/v1/merchants/:merchant_id/gateways/:provider/tests/:test_id", async (c) => {
    const merchantId = merchantParam(c);
    return c.json(await checkGatewayTest(deps, c.get("claims"), merchantId, c.req.param("provider"), uuidParam(c, "test_id", "test_not_found")));
  });

  app.notFound((c) => c.json(errorBody("not_found", "No such route", c.get("requestId")), 404));
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message, c.get("requestId"), error.param, error.details), error.status as 400);
    console.error("unhandled", error instanceof Error ? error.message : "unknown");
    return c.json(errorBody("internal_error", "Something went wrong", c.get("requestId")), 500);
  });
  return app;
}
