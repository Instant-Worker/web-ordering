import type { NextRequest } from "next/server";
import { loadSenderNames } from "@/server/crm-bridge";
import { configuredSender } from "@/server/crm/messaging";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { handleOpenWaInbound } from "@/server/owner-summary/reply";
import { captureServerError, systemActor, trackServer } from "@/server/telemetry/posthog";

// OpenWA's webhook (ADR-073, #530), signed with HMAC-SHA256 of the raw body (`X-OpenWA-Signature`).
export const dynamic = "force-dynamic";

const INBOUND = systemActor("whatsapp_inbound");

/** A text message is small; anything larger is not one. Counted in UTF-8 bytes, not characters. */
const MAX_BYTES = 64 * 1024;

export async function POST(request: NextRequest) {
  if (!process.env.DATABASE_URL) return Response.json({ error: "unavailable" }, { status: 503 });
  const db = getDb();
  if (!(await consumeRate(db, "whatsapp_inbound_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return Response.json({ error: "rate_limited" }, { status: 429 });
  }
  // The signature covers the bytes as sent, so the body is read as text before it is parsed.
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "invalid" }, { status: 400 });
  }
  try {
    // A BERHENTI reply is answered once, by the same sender the queue uses (ADR-071).
    const replyDeps = { sender: configuredSender(), senderNames: (merchantId: string) => loadSenderNames(db, merchantId) };
    const result = await handleOpenWaInbound(db, { signature: request.headers.get("x-openwa-signature"), body, raw }, process.env, new Date(), replyDeps);
    trackServer("crm.whatsapp_inbound", { provider: "openwa", outcome: result.outcome, status: result.status, ...(result.reply ? { reply: result.reply } : {}) }, INBOUND);
    return Response.json({ outcome: result.outcome }, { status: result.status });
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { area: "owner_summary", route: "openwa_inbound" } });
    // Nothing was applied (one transaction); OpenWA retries the delivery.
    return Response.json({ error: "retry" }, { status: 500 });
  }
}
