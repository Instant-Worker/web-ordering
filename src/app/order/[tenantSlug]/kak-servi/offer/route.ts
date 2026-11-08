import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { decodeEntryRequest } from "@/server/order/menu";
import { ENTRY_COOKIE } from "@/server/order/page-data";
import { GuestOrderError, findEntry, findMerchant } from "@/server/order/place";
import { CHAT_OFFER_WAYS } from "@/lib/ordering/kak-servi-offer";
import { MEMBER_COOKIE } from "@/server/order/loyalty";
import { verifiedCustomerOfSession } from "@/server/robot/guest-history";
import { MAX_CART_DISHES, MAX_LINE_OPTIONS, answerHeadcount, offerForWeb, recordOfferEvent } from "@/server/robot/offer-service";
import { MAX_LINE_QUANTITY, type CartLineInput, type LineOption } from "@/server/robot/offers";
import { resolveSession, SESSION_COOKIE, setSessionCookie } from "@/server/robot/web-session";
import { captureServerError } from "@/server/telemetry/posthog";

// Kak Servi's offers in the web chat (ROB-05a, ADR-107). No model: the server picks one dish from the database and
// logs it. The browser sends only ids and the chat's own state, and can make the engine offer less, never more.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EVENTS = ["accepted", "declined", "not_fit"] as const;

const problem = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });
const uuids = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && UUID.test(v)).slice(0, MAX_CART_DISHES) : []);

/** What the chat remembers as shown: a dish id, `way:dish id` for a change to a line, or the name of a way with no dish. Anything else is dropped. */
function shownKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys = value.filter((v): v is string => {
    if (typeof v !== "string") return false;
    const [way, id, ...rest] = v.split(":");
    return rest.length === 0 && (id === undefined ? UUID.test(way!) || way === "threshold" : CHAT_OFFER_WAYS.some((known) => known === way) && UUID.test(id));
  });
  return keys.slice(0, MAX_CART_DISHES);
}

/** The options picked on a line: an option id, the ids it was picked under (at most 6 deep), how many of it (1 to 99). Anything else is dropped. */
function lineOptions(value: unknown): LineOption[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_LINE_OPTIONS).flatMap((option): LineOption[] => {
    const raw = typeof option === "object" && option !== null ? (option as Record<string, unknown>) : {};
    const id = typeof raw.id === "string" && UUID.test(raw.id) ? raw.id : null;
    const qty = typeof raw.qty === "number" && Number.isInteger(raw.qty) && raw.qty >= 1 && raw.qty <= MAX_LINE_QUANTITY ? raw.qty : null;
    return id && qty ? [{ id, parents: uuids(raw.parents).slice(0, 6), qty }] : [];
  });
}

/** Lines of the cart as sent: a dish id, the options picked, a quantity of 1 to 99. Anything else in a line is dropped. */
function cartLines(value: unknown): CartLineInput[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_CART_DISHES).flatMap((line): CartLineInput[] => {
    const raw = typeof line === "object" && line !== null ? (line as Record<string, unknown>) : {};
    const dishId = typeof raw.dishId === "string" && UUID.test(raw.dishId) ? raw.dishId : null;
    const quantity = typeof raw.quantity === "number" && Number.isInteger(raw.quantity) && raw.quantity >= 1 && raw.quantity <= MAX_LINE_QUANTITY ? raw.quantity : null;
    return dishId && quantity ? [{ dishId, options: lineOptions(raw.options), quantity, noted: raw.noted !== false }] : [];
  });
}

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
    const offerRequest = {
      merchantId: merchant.id,
      storeId: entry.storeId,
      channel,
      sessionId: session.sessionId,
      cartDishIds: uuids(raw.cartDishIds),
      cartLines: cartLines(raw.cartLines),
      shown: shownKeys(raw.shown),
      stopped: raw.stopped === true,
      notFit: CHAT_OFFER_WAYS.filter((way) => Array.isArray(raw.notFit) && raw.notFit.includes(way)),
      lang: raw.lang === "en" ? ("en" as const) : ("id" as const),
      // Favourites and new dishes read the guest's orders, so only a member cookie whose session a code verified is looked up (ROB-05f); nothing the browser sends can name a guest.
      verifiedCustomer: () => verifiedCustomerOfSession(db, merchant.id, jar.get(MEMBER_COOKIE)?.value, new Date()),
    };
    if (raw.op === "headcount") {
      const offerId = typeof raw.offerId === "string" && UUID.test(raw.offerId) ? raw.offerId : null;
      const people = typeof raw.people === "number" && Number.isInteger(raw.people) && raw.people >= 1 && raw.people <= 5 ? raw.people : null;
      if (!offerId || !people) return problem(400, "invalid_input", "Permintaan tidak valid.");
      return setSessionCookie(NextResponse.json({ offer: await answerHeadcount(db, { ...offerRequest, offerId, people }) }), session, tenantSlug);
    }
    const offer = await offerForWeb(db, offerRequest);
    return setSessionCookie(NextResponse.json({ offer }), session, tenantSlug);
  } catch (error) {
    if (error instanceof GuestOrderError) return problem(error.status, error.code, error.message);
    console.error("kak servi offer failed", error);
    captureServerError(error, { service: "order", tags: { route: "kak_servi_offer", merchant_slug: tenantSlug } });
    return problem(500, "server_error", "Tawaran belum bisa dimuat.");
  }
}
