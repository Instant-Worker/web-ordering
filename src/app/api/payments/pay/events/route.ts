import type { NextRequest } from "next/server";
import { configuredSender } from "@/server/crm/messaging";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { payConfigFromEnv } from "@/server/payments/pay/config";
import { handlePayEvent, verifyPaySignature } from "@/server/payments/pay/webhook";
import { systemActor, trackServer } from "@/server/telemetry/posthog";

// Servana Pay's outgoing webhook (PAY-08). Authenticity is the Pay-Signature HMAC; the event only
// prompts a server-to-server status check, so a forged or replayed body cannot mark anything paid.
export const dynamic = "force-dynamic";

const MAX_BYTES = 64 * 1024;

export async function POST(request: NextRequest) {
  const secret = payConfigFromEnv()?.webhookSecret;
  if (!secret || !process.env.DATABASE_URL) return Response.json({ error: "unavailable" }, { status: 503 });
  const ip = clientIp((name) => request.headers.get(name)) ?? "unknown";
  if (!(await consumeRate(getDb(), "payment_notification_ip", ip))) return Response.json({ error: "rate_limited" }, { status: 429 });
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
  if (!verifyPaySignature(request.headers.get("pay-signature"), text, secret)) {
    trackServer("order.payment_notification_rejected", { provider: "servana_pay", reason: "bad_signature" }, systemActor("payments"));
    return Response.json({ error: "bad_signature" }, { status: 401 });
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "invalid" }, { status: 400 });
  }
  const result = await handlePayEvent(getDb(), body, { sender: configuredSender() });
  return Response.json({ outcome: result.outcome }, { status: result.status });
}
