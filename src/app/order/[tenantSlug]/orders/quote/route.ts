import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { decodeEntryRequest } from "@/server/order/menu";
import { MEMBER_COOKIE } from "@/server/order/loyalty";
import { TEST_COOKIE } from "@/server/order/test-orders";
import { ENTRY_COOKIE } from "@/server/order/page-data";
import { GuestOrderError, parseGuestQuoteInput, quoteGuestOrder } from "@/server/order/place";
import { captureServerError } from "@/server/telemetry/posthog";

// Checkout asks for the server's total (charges and rounding included) before the guest sends the order.
export const dynamic = "force-dynamic";

const problem = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
  NextResponse.json({ error: { code, message, details } }, { status });

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Pemesanan online belum aktif di server ini.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return problem(415, "invalid_input", "Kirim keranjang sebagai JSON.");
  }
  const { tenantSlug } = await ctx.params;
  const db = getDb();
  if (!(await consumeRate(db, "guest_quote_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return problem(429, "rate_limited", "Terlalu banyak permintaan dari jaringan ini. Coba lagi sebentar lagi.");
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  }
  try {
    const cart = parseGuestQuoteInput(body);
    const jar = await cookies();
    const entry = decodeEntryRequest(jar.get(ENTRY_COOKIE)?.value);
    return NextResponse.json({ quote: await quoteGuestOrder(db, tenantSlug, entry, cart, new Date(), jar.get(MEMBER_COOKIE)?.value ?? null, jar.get(TEST_COOKIE)?.value ?? null) });
  } catch (error) {
    if (error instanceof GuestOrderError) return problem(error.status, error.code, error.message, error.details);
    console.error("guest quote failed", error);
    captureServerError(error, { service: "order", tags: { route: "guest_quote", merchant_slug: tenantSlug } });
    return problem(500, "server_error", "Total belum bisa dihitung. Coba lagi.");
  }
}
