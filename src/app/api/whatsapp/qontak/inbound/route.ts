import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { handleQontakInbound } from "@/server/owner-summary/reply";
import { captureServerError, systemActor, trackServer } from "@/server/telemetry/posthog";

// Qontak's inbound WhatsApp webhook (ADR-065, #330). The address registered in Qontak carries our
// secret (`?token=`); ASSUMPTION about Qontak's set-up, see src/server/crm/providers/qontak-inbound.ts.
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
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "invalid" }, { status: 400 });
  }
  const token = request.headers.get("x-webhook-token") ?? request.nextUrl.searchParams.get("token");
  try {
    const result = await handleQontakInbound(db, { token, body, raw });
    // What was decided, per outcome, so the first real message can be checked without SQL (review of #347).
    trackServer("crm.whatsapp_inbound", { outcome: result.outcome, status: result.status }, INBOUND);
    return Response.json({ outcome: result.outcome }, { status: result.status });
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { area: "owner_summary", route: "qontak_inbound" } });
    // Nothing was applied (one transaction); Qontak may send it again.
    return Response.json({ error: "retry" }, { status: 500 });
  }
}
