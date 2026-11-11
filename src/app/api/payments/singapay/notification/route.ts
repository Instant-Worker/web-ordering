import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { singapayConfigFromEnv } from "@/server/payments/singapay/config";
import { SingapayNotificationError, parseSingapayNotification, redactSingapayPayload } from "@/server/payments/singapay/notification";
import { verifyWebhook } from "@/server/payments/singapay/signature";
import { captureServerError, systemActor, trackServer } from "@/server/telemetry/posthog";

// Singapay "Transaction (Money In) Notif URL" (sandbox, off unless SINGAPAY_* is set). Authenticity
// comes from the HMAC-SHA512 signature. This first slice only verifies and records that a signed
// notification arrived: no order or payment changes from it. Applying it to a payment (a server-to-server
// status check, as for Midtrans) comes with the Servana Pay wiring (docs/prd/payment-service.md, PAY-03).
export const dynamic = "force-dynamic";

const MAX_BYTES = 64 * 1024;

export async function POST(request: NextRequest) {
  let config;
  try {
    config = singapayConfigFromEnv();
  } catch {
    config = null;
  }
  if (!config || !process.env.DATABASE_URL) return Response.json({ error: "unavailable" }, { status: 503 });
  const ip = clientIp((name) => request.headers.get(name)) ?? "unknown";
  if (!(await consumeRate(getDb(), "payment_notification_ip", ip))) return Response.json({ error: "rate_limited" }, { status: 429 });

  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BYTES) return Response.json({ status: "error", message: "too large" }, { status: 413 });
  const { pathname, search } = request.nextUrl;
  const signature = request.headers.get("x-signature");
  const timestamp = request.headers.get("x-timestamp");
  const authorization = request.headers.get("authorization");
  // The dashboard's "test notification" button posts a canned body with no signature headers. Acknowledge
  // it so the dashboard shows success and act on nothing: a real delivery always carries all three headers
  // and an `event`, so an unsigned body that does carry an event still fails below and Singapay retries it.
  if (!signature && !timestamp && !authorization && !text.includes('"event"')) {
    // Only the size is logged: the caller is unauthenticated, so its body is never written to the log.
    console.info(`singapay notification test ping (unsigned): ${Buffer.byteLength(text)} bytes`);
    return Response.json({ status: "success", outcome: "test_ping" });
  }
  const valid = verifyWebhook({
    rawBody: text,
    endpoint: `${pathname}${search}`,
    signature,
    timestamp,
    authorization,
    keys: [config.hmacKey, config.clientSecret].filter((key): key is string => Boolean(key)),
  });
  if (!valid) {
    // Which headers arrived, never their values: a dashboard test and a real delivery differ here.
    console.warn(
      `singapay notification rejected: signature=${Boolean(signature)} timestamp=${Boolean(timestamp)} authorization=${Boolean(authorization)} event=${text.includes('"event"')}`,
    );
    trackServer("order.payment_notification_rejected", { provider: "singapay", reason: "bad_signature" }, systemActor("payments"));
    return Response.json({ status: "error", message: "Invalid signature" }, { status: 401 });
  }
  try {
    const body: unknown = JSON.parse(text);
    const notification = parseSingapayNotification(body);
    // Only the redacted body is logged; the money is checked by the status call that comes with PAY-03.
    console.info(`singapay notification verified: ${JSON.stringify(redactSingapayPayload(body))}`);
    return Response.json({ status: "success", outcome: notification.kind });
  } catch (error) {
    if (error instanceof SingapayNotificationError) return Response.json({ status: "error", message: "invalid" }, { status: 400 });
    captureServerError(error, { service: "order", tags: { area: "payments", route: "singapay_notification" } });
    return Response.json({ status: "error", message: "retry" }, { status: 500 });
  }
}
