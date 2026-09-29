import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { notificationOrderId } from "@/server/payments/midtrans/notification";
import { handleMidtransNotification } from "@/server/payments/midtrans/notify";
import { captureServerError } from "@/server/telemetry/posthog";

// Midtrans HTTP notifications for every merchant (ADR-034). Each merchant sets this address as the
// Payment Notification URL in its own Midtrans dashboard. Authenticity comes from the signature, checked
// with that merchant's server key; the payment then changes only through a server-to-server status check.
export const dynamic = "force-dynamic";

/** Notifications are small; anything larger is not one. */
const MAX_BYTES = 64 * 1024;

export async function POST(request: NextRequest) {
  if (!process.env.DATABASE_URL) return Response.json({ error: "unavailable" }, { status: 503 });
  const db = getDb();
  // A backstop per address: every merchant's notifications come from Midtrans's own few addresses.
  if (!(await consumeRate(db, "payment_notification_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return Response.json({ error: "rate_limited" }, { status: 429 });
  }
  const text = await request.text();
  if (text.length > MAX_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "invalid" }, { status: 400 });
  }
  // The real limit is per payment, read from the body before the signature is checked (a forged
  // order_id only spends its own budget). Midtrans resends a notification that is refused.
  if (!(await consumeRate(db, "payment_notification_order", notificationOrderId(body)))) {
    return Response.json({ error: "rate_limited" }, { status: 429 });
  }
  try {
    const result = await handleMidtransNotification(db, body);
    return Response.json({ outcome: result.outcome }, { status: result.status });
  } catch (error) {
    captureServerError(error, { service: "order", tags: { area: "payments", route: "midtrans_notification" } });
    // Midtrans sends it again; nothing was applied.
    return Response.json({ error: "retry" }, { status: 500 });
  }
}
