import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { decodeEntryRequest } from "@/server/order/menu";
import { ENTRY_COOKIE } from "@/server/order/page-data";
import { GuestOrderError, findEntry, findMerchant } from "@/server/order/place";
import { MAX_CART_DISHES, offerForWeb, recordOfferEvent } from "@/server/robot/offer-service";
import type { OfferWay } from "@/server/robot/offers";
import { resolveSession, SESSION_COOKIE, setSessionCookie } from "@/server/robot/web-session";
import { captureServerError } from "@/server/telemetry/posthog";

// Kak Servi's offers in the web chat (ROB-05a, ADR-107). No model: the server picks one dish from the database and
// logs it. The browser sends only ids and the chat's own state, and can make the engine offer less, never more.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WAYS: readonly OfferWay[] = ["complement", "together", "context"];
const EVENTS = ["accepted", "declined", "not_fit"] as const;

const problem = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });
const uuids = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && UUID.test(v)).slice(0, MAX_CART_DISHES) : []);

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Pemesanan online belum aktif di server ini.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) return problem(415, "invalid_input", "Kirim permintaan sebagai JSON.");
  const { tenantSlug } = await ctx.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  }
  const raw = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const db = getDb();
  try {
    const jar = await cookies();
    const merchant = await findMerchant(db, tenantSlug);
    const entry = await findEntry(db, merchant.id, decodeEntryRequest(jar.get(ENTRY_COOKIE)?.value));
    const channel = entry.channels.find((c) => c === raw.channel) ?? entry.channels[0] ?? "takeaway";
    const session = resolveSession(jar.get(SESSION_COOKIE)?.value);
    const ip = clientIp((name) => request.headers.get(name));
    if (!(await consumeRate(db, "kak_servi_offer_session", `${merchant.id}:${session.sessionId}`)) || (ip && !(await consumeRate(db, "kak_servi_offer_ip", ip)))) {
      return problem(429, "rate_limited", "Terlalu banyak permintaan. Coba lagi nanti.");
    }
    if (raw.op === "event") {
      const offerId = typeof raw.offerId === "string" && UUID.test(raw.offerId) ? raw.offerId : null;
      const event = EVENTS.find((e) => e === raw.event);
      if (!offerId || !event) return problem(400, "invalid_input", "Permintaan tidak valid.");
      const ok = await recordOfferEvent(db, { merchantId: merchant.id, storeId: entry.storeId, sessionId: session.sessionId, offerId, event });
      return setSessionCookie(ok ? NextResponse.json({ ok: true }) : problem(404, "not_found", "Tawaran tidak ditemukan."), session, tenantSlug);
    }
    const offer = await offerForWeb(db, {
      merchantId: merchant.id,
      storeId: entry.storeId,
      channel,
      sessionId: session.sessionId,
      cartDishIds: uuids(raw.cartDishIds),
      shown: uuids(raw.shown),
      stopped: raw.stopped === true,
      notFit: WAYS.filter((way) => Array.isArray(raw.notFit) && raw.notFit.includes(way)),
      lang: raw.lang === "en" ? "en" : "id",
    });
    return setSessionCookie(NextResponse.json({ offer }), session, tenantSlug);
  } catch (error) {
    if (error instanceof GuestOrderError) return problem(error.status, error.code, error.message);
    console.error("kak servi offer failed", error);
    captureServerError(error, { service: "order", tags: { route: "kak_servi_offer", merchant_slug: tenantSlug } });
    return problem(500, "server_error", "Tawaran belum bisa dimuat.");
  }
}
