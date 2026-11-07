import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { decodeEntryRequest } from "@/server/order/menu";
import { ENTRY_COOKIE } from "@/server/order/page-data";
import { GuestOrderError, findEntry, findMerchant } from "@/server/order/place";
import { armForWeb } from "@/server/robot/offer-service";
import { resolveSession, SESSION_COOKIE, setSessionCookie } from "@/server/robot/web-session";
import { captureServerError } from "@/server/telemetry/posthog";

// The guest's arm of Kak Servi's random split (ROB-06a, ADR-107), settled before the chat can open. The session comes
// from the cookie, never from the body; the answer is the arm and the id of its assignment, which the order carries.
export const dynamic = "force-dynamic";

const problem = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Pemesanan online belum aktif di server ini.");
  const { tenantSlug } = await ctx.params;
  const db = getDb();
  try {
    const jar = await cookies();
    const merchant = await findMerchant(db, tenantSlug);
    const entry = await findEntry(db, merchant.id, decodeEntryRequest(jar.get(ENTRY_COOKIE)?.value));
    const session = resolveSession(jar.get(SESSION_COOKIE)?.value);
    const ip = clientIp((name) => request.headers.get(name));
    if (!(await consumeRate(db, "kak_servi_offer_session", `${merchant.id}:${session.sessionId}`)) || (ip && !(await consumeRate(db, "kak_servi_offer_ip", ip)))) {
      return problem(429, "rate_limited", "Terlalu banyak permintaan. Coba lagi nanti.");
    }
    const result = await armForWeb(db, { merchantId: merchant.id, storeId: entry.storeId, sessionId: session.sessionId });
    // Without a split every guest is in "full", as before the split existed, and nothing is stored.
    return setSessionCookie(NextResponse.json(result.split ? { arm: result.arm, assignmentId: result.assignmentId } : { arm: "full" }), session, tenantSlug);
  } catch (error) {
    if (error instanceof GuestOrderError) return problem(error.status, error.code, error.message);
    console.error("kak servi arm failed", error);
    captureServerError(error, { service: "order", tags: { route: "kak_servi_arm", merchant_slug: tenantSlug } });
    return problem(500, "server_error", "Pembagian belum bisa dimuat.");
  }
}
