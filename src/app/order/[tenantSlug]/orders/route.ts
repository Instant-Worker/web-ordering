import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { publicOrigin } from "@/server/http/public-origin";
import { consumeRate } from "@/server/limits";
import { decodeEntryRequest } from "@/server/order/menu";
import { MEMBER_COOKIE } from "@/server/order/loyalty";
import { ENTRY_COOKIE } from "@/server/order/page-data";
import { GuestOrderError, parseGuestOrderInput, placeGuestOrder } from "@/server/order/place";
import { TEST_COOKIE } from "@/server/order/test-orders";
import { captureServerError, systemActor, trackServer } from "@/server/telemetry/posthog";

// Guest checkout: saves the order and sends it to the kitchen, or, for a store paid online first, opens
// its payment and answers with the gateway token. Always reads and writes the database.
export const dynamic = "force-dynamic";

const problem = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
  NextResponse.json({ error: { code, message, details } }, { status });

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Pemesanan online belum aktif di server ini.");
  // A JSON body cannot be sent cross-site without a preflight, so a plain form on another site cannot place orders.
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return problem(415, "invalid_input", "Kirim pesanan sebagai JSON.");
  }
  const { tenantSlug } = await ctx.params;
  const db = getDb();
  const ip = clientIp((name) => request.headers.get(name)) ?? "unknown";
  if (!(await consumeRate(db, "guest_order_ip", ip))) {
    return problem(429, "rate_limited", "Terlalu banyak pesanan dari jaringan ini. Coba lagi sebentar lagi.");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  }
  try {
    const input = parseGuestOrderInput(body);
    const jar = await cookies();
    const entry = decodeEntryRequest(jar.get(ENTRY_COOKIE)?.value);
    const origin = publicOrigin((name) => request.headers.get(name), request.nextUrl);
    const result = await placeGuestOrder(db, tenantSlug, entry, input, new Date(), {
      // The gateway returns the guest to the order's status page, which only asks the server to check.
      finishUrl: (orderId) => (origin ? `${origin}/order/${encodeURIComponent(tenantSlug)}/status/${orderId}` : null),
      memberToken: jar.get(MEMBER_COOKIE)?.value ?? null,
      testToken: jar.get(TEST_COOKIE)?.value ?? null,
    });
    const { order } = result;
    trackServer(
      "order.order_saved",
      {
        order_id: order.id,
        merchant_slug: tenantSlug,
        channel: order.channel,
        payment_status: order.paymentStatus,
        item_count: order.items.reduce((sum, item) => sum + item.qty, 0),
        total_rupiah: order.grandTotal,
        replay: !result.created,
        test: order.isTest,
      },
      { distinctId: `anonymous:${order.id}` },
    );
    return NextResponse.json({ order: result.order, created: result.created }, { status: result.created ? 201 : 200 });
  } catch (error) {
    if (error instanceof GuestOrderError) {
      trackServer("order.order_refused", { merchant_slug: tenantSlug, error_code: error.code }, systemActor("order"));
      return problem(error.status, error.code, error.message, error.details);
    }
    console.error("guest order failed", error);
    captureServerError(error, { service: "order", tags: { route: "guest_order", merchant_slug: tenantSlug } });
    return problem(500, "server_error", "Pesanan belum terkirim. Coba lagi.");
  }
}
