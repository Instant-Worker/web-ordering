import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { crmDb } from "@/server/crm/db";
import { getRecommendations, recordOfferOutcome } from "@/server/crm/recommendations";
import { loadCatalog } from "@/server/crm-bridge";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { decodeEntryRequest } from "@/server/order/menu";
import { ENTRY_COOKIE } from "@/server/order/page-data";
import { findEntry, findMerchant, GuestOrderError } from "@/server/order/place";
import { captureServerError } from "@/server/telemetry/posthog";

// One add-on offer for the guest's cart, picked on the server (ADR-107): the menu, availability and prices
// come from the database, never from the browser. The guest's answer is recorded here too.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const problem = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Pemesanan online belum aktif di server ini.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) return problem(415, "invalid_input", "Kirim sebagai JSON.");
  const { tenantSlug } = await ctx.params;
  const db = getDb();
  if (!(await consumeRate(db, "guest_offer_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return problem(429, "rate_limited", "Terlalu banyak permintaan. Coba lagi sebentar lagi.");
  }
  let body: { placement?: unknown; dishIds?: unknown; impressionId?: unknown; outcome?: unknown };
  try {
    body = await request.json();
  } catch {
    return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  }
  try {
    const merchant = await findMerchant(db, tenantSlug);
    const crm = crmDb(db);
    if (typeof body.impressionId === "string") {
      if (body.outcome !== "accepted" && body.outcome !== "dismissed") return problem(400, "invalid_input", "Jawaban tidak dikenal.");
      await recordOfferOutcome(crm, merchant.id, body.impressionId, body.outcome);
      return NextResponse.json({ ok: true });
    }
    const placement = body.placement === "checkout" ? "checkout" : "cart";
    const ids = Array.isArray(body.dishIds) ? body.dishIds.filter((id): id is string => typeof id === "string" && UUID.test(id)).slice(0, 40) : [];
    if (!ids.length) return NextResponse.json({ offer: null });
    const entry = await findEntry(db, merchant.id, decodeEntryRequest((await cookies()).get(ENTRY_COOKIE)?.value));
    const catalog = await loadCatalog(db, merchant.id, entry.storeId, entry.channels[0]);
    const price = new Map(catalog.map((d) => [d.id, d.price]));
    const cart = ids.filter((id) => price.has(id)).map((dishId) => ({ dishId, qty: 1, lineTotal: price.get(dishId)!, optionIds: [] }));
    const [offer] = await getRecommendations(crm, {
      merchantId: merchant.id,
      storeId: entry.storeId,
      source: entry.table ? "qr_table" : "web",
      placement,
      catalog,
      cart,
      limit: 1,
    });
    return NextResponse.json({ offer: offer ?? null });
  } catch (error) {
    if (error instanceof GuestOrderError) return problem(error.status, error.code, error.message);
    console.error("guest offer failed", error);
    captureServerError(error, { service: "order", tags: { route: "guest_offer", merchant_slug: tenantSlug } });
    return problem(500, "server_error", "Tawaran belum bisa dimuat.");
  }
}
