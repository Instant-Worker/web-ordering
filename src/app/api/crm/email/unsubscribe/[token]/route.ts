import { createHash } from "node:crypto";
import type { NextRequest } from "next/server";
import { crmDb } from "@/server/crm/db";
import { changeConsentByToken } from "@/server/crm/unsubscribe";
import { getDb } from "@/server/db/client";
import { consumeRate } from "@/server/limits";
import { captureServerError } from "@/server/telemetry/posthog";

/*
 * The List-Unsubscribe target of a promo email (#535, RFC 8058). A mail app's one-click "Unsubscribe"
 * POSTs `List-Unsubscribe=One-Click` here: no cookie, no login, no redirect; the signed token says
 * whose consent it is. A GET only opens the page, because link scanners fetch every link in an email
 * and must not unsubscribe anyone.
 */
export const dynamic = "force-dynamic";

/** The one-click body is a few bytes. */
const MAX_BYTES = 1024;

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  if (!process.env.DATABASE_URL) return Response.json({ error: "unavailable" }, { status: 503 });
  const db = getDb();
  const { token } = await params;
  // Per token, never per address: mail providers post every recipient's one-click from shared addresses (#562).
  if (!(await consumeRate(db, "unsubscribe_token", createHash("sha256").update(token).digest("hex")))) {
    return Response.json({ error: "rate_limited" }, { status: 429 });
  }
  if ((await request.text()).length > MAX_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
  try {
    const state = await changeConsentByToken(crmDb(db), token, "withdraw", "one_click", new Date());
    // The same answer for a malformed, forged or erased link: nothing tells a caller which it was.
    if (!state) return Response.json({ error: "not_found" }, { status: 404 });
    return Response.json({ unsubscribed: true });
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { area: "email", route: "unsubscribe" } });
    return Response.json({ error: "retry" }, { status: 500 });
  }
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // A relative Location: behind the proxy the request's own origin is the internal address.
  return new Response(null, { status: 303, headers: { location: `/admin/email/berhenti/${encodeURIComponent(token)}`, "cache-control": "no-store" } });
}
