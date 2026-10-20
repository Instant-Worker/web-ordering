import type { NextRequest } from "next/server";
import { crmDb } from "@/server/crm/db";
import { applyResendWebhook } from "@/server/crm/email-events";
import { resendWebhookSecret, verifyResendSignature } from "@/server/crm/providers/resend-webhook";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { captureServerError } from "@/server/telemetry/posthog";

/*
 * Resend's webhook for CRM email (#535): delivered, bounced and complained. A call without a valid
 * Svix signature is answered 401 and stored nowhere, so the public URL cannot fill the table or
 * suppress an address. RESEND_WEBHOOK_SECRET unset keeps it closed.
 */
export const dynamic = "force-dynamic";

/** An event is a small JSON object; anything larger is not one. */
const MAX_BYTES = 256 * 1024;

export async function POST(request: NextRequest) {
  if (!process.env.DATABASE_URL) return Response.json({ error: "unavailable" }, { status: 503 });
  const secret = resendWebhookSecret();
  if (!secret) return Response.json({ error: "not_configured" }, { status: 503 });
  const db = getDb();
  if (!(await consumeRate(db, "email_webhook_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return Response.json({ error: "rate_limited" }, { status: 429 });
  }
  const raw = await request.text();
  if (raw.length > MAX_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
  const id = request.headers.get("svix-id");
  const valid = verifyResendSignature({
    secret,
    id,
    timestamp: request.headers.get("svix-timestamp"),
    signature: request.headers.get("svix-signature"),
    body: raw,
    now: new Date(),
  });
  if (!valid || !id) return Response.json({ error: "unauthorized" }, { status: 401 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "invalid" }, { status: 400 });
  }
  try {
    const outcome = await applyResendWebhook(crmDb(db), { eventId: id, body, now: new Date() });
    return Response.json({ outcome });
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { area: "email", route: "resend_webhook" } });
    // Nothing was applied (one transaction); Resend sends it again.
    return Response.json({ error: "retry" }, { status: 500 });
  }
}
