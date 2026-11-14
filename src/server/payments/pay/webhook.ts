import { createHmac, timingSafeEqual } from "node:crypto";
import type { Kysely } from "kysely";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { syncCounterQris } from "@/server/counter/qris";
import type { DB } from "@/server/db/types";
import type { MessageSender } from "@/server/crm/sender";
import { sendGatewayAlert } from "@/server/platform/gateway-alerts";
import { captureServerError } from "@/server/telemetry/posthog";
import { defaultProviderFactory, gatewayFrom, loadCredentials, type ProviderFactory } from "../gateway";
import { syncPayment } from "../online";
import { SERVANA_PAY } from "../providers";

/*
 * Servana Pay's outgoing webhook (openapi.yaml, createSubscription): `Pay-Signature: t=<unix>,v1=<hex>`,
 * v1 = HMAC-SHA256 of `<t>.<raw body>` under the subscription's signing secret, t within 5 minutes.
 * The event only prompts a check: the payment changes from Pay's answer to a status call (server to
 * server), never from the event body, and applying it twice is a no-op, so a resent event is safe.
 * Pay keeps the event log, so nothing is stored here.
 */

const TOLERANCE_SECONDS = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function verifyPaySignature(header: string | null, rawBody: string, secret: string, nowMs: number = Date.now()): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((part) => part.trim().split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(nowMs / 1000 - t) > TOLERANCE_SECONDS || !parts.v1) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  const actual = Buffer.from(parts.v1, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export interface PayEventResult {
  status: 200 | 400 | 500;
  outcome: string;
}

/** Handles one verified event body. 200 when handled or safely ignored; 500 asks Pay to send it again. */
export async function handlePayEvent(db: Kysely<DB>, body: unknown, deps: { providerFactory?: ProviderFactory; sender?: MessageSender | null } = {}, now: Date = new Date()): Promise<PayEventResult> {
  const event = (body && typeof body === "object" ? body : {}) as { type?: unknown; event_id?: unknown; merchant_id?: unknown; data?: { reference?: unknown; provider?: unknown } };
  // Gateway health is about no payment: it only tells Servana's staff (ADM-03/04).
  if (event.type === "provider.degraded" || event.type === "provider.recovered") {
    if (typeof event.event_id !== "string" || typeof event.merchant_id !== "string" || typeof event.data?.provider !== "string" || !UUID.test(event.merchant_id)) return { status: 400, outcome: "invalid" };
    const sent = await sendGatewayAlert(db, deps.sender ?? null, { eventId: event.event_id, kind: event.type === "provider.degraded" ? "degraded" : "recovered", merchantId: event.merchant_id.toLowerCase(), provider: event.data.provider });
    return { status: 200, outcome: sent > 0 ? "alert_sent" : "alert_not_sent" };
  }
  const reference = event.data?.reference;
  if (typeof event.type !== "string" || typeof event.merchant_id !== "string" || typeof reference !== "string") return { status: 400, outcome: "invalid" };
  // Our Pay reference is a payment id. Anything else (another client of Pay) is acknowledged and left alone.
  if (!UUID.test(reference) || !UUID.test(event.merchant_id)) return { status: 200, outcome: "unknown_payment" };
  const payment = await db
    .selectFrom("payments as p")
    .innerJoin("integrations as i", "i.id", "p.integration_id")
    .select(["p.id", "p.device_id", "p.integration_id", "i.merchant_id"])
    .where("p.id", "=", reference.toLowerCase())
    .where("i.provider_code", "=", SERVANA_PAY)
    .where("i.merchant_id", "=", event.merchant_id.toLowerCase())
    .executeTakeFirst();
  if (!payment?.integration_id) return { status: 200, outcome: "unknown_payment" };
  try {
    const credentials = await loadCredentials(db, payment.merchant_id, payment.integration_id);
    if (!credentials) return { status: 500, outcome: "no_credentials" };
    const gateway = gatewayFrom(payment.integration_id, credentials, deps.providerFactory ?? defaultProviderFactory);
    const outcome = payment.device_id
      ? await syncCounterQris(db, gateway, payment.merchant_id, payment.id, "notification", now)
      : await syncPayment(db, gateway, payment.merchant_id, payment.id, "notification", now);
    // Pay says paid but what it reports does not match this payment: not dropped as handled.
    if (outcome === "rejected_mismatch") return { status: 500, outcome };
    return { status: 200, outcome };
  } catch (error) {
    if (!(error instanceof PaymentProviderError && error.retryable)) captureServerError(error, { service: "order", tags: { area: "payments", payment_id: payment.id } });
    return { status: 500, outcome: "retry" };
  }
}
