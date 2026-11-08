import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { decodeEntryRequest } from "@/server/order/menu";
import { ENTRY_COOKIE } from "@/server/order/page-data";
import { TableServiceError, getTableService, isTableServiceType, requestTableService } from "@/server/order/table-service";
import { captureServerError } from "@/server/telemetry/posthog";

// The guest's table: GET reads its requests and open bill, POST calls a waiter or asks for the bill.
// The table is the one in the guest's entry cookie (the scanned QR), never one named in the request.
export const dynamic = "force-dynamic";

const problem = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });

function failed(error: unknown, tenantSlug: string, route: string) {
  if (error instanceof TableServiceError) return problem(error.status, error.code, error.message);
  console.error("table service failed", error);
  captureServerError(error, { service: "order", tags: { route, merchant_slug: tenantSlug } });
  return problem(500, "server_error", "Permintaan belum terkirim. Coba lagi.");
}

async function entry() {
  return decodeEntryRequest((await cookies()).get(ENTRY_COOKIE)?.value);
}

/**
 * A flood stop per address. Without a known address (no trusted proxy header) it is skipped rather than
 * putting every guest of every merchant into one shared "unknown" bucket; the per-table limits, keyed on
 * the table the QR resolves to, still hold.
 */
async function addressAllowed(db: ReturnType<typeof getDb>, kind: "table_service_ip" | "table_service_read_ip", request: NextRequest) {
  const ip = clientIp((name) => request.headers.get(name));
  return ip === null ? true : consumeRate(db, kind, ip);
}

export async function GET(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Layanan meja belum aktif di server ini.");
  const { tenantSlug } = await ctx.params;
  const db = getDb();
  if (!(await addressAllowed(db, "table_service_read_ip", request))) {
    return problem(429, "rate_limited", "Terlalu banyak permintaan dari jaringan ini. Coba lagi sebentar lagi.");
  }
  try {
    const service = await getTableService(db, tenantSlug, await entry());
    return NextResponse.json({ service }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return failed(error, tenantSlug, "table_service_read");
  }
}

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Layanan meja belum aktif di server ini.");
  // A JSON body cannot be sent cross-site without a preflight, so a page on another site cannot ring a table.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return problem(415, "invalid_input", "Kirim permintaan sebagai JSON.");
  const { tenantSlug } = await ctx.params;
  const db = getDb();
  if (!(await addressAllowed(db, "table_service_ip", request))) {
    return problem(429, "rate_limited", "Terlalu banyak permintaan dari jaringan ini. Coba lagi sebentar lagi.");
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  }
  const type = typeof body === "object" && body !== null ? (body as { type?: unknown }).type : undefined;
  if (!isTableServiceType(type)) return problem(400, "invalid_input", "Permintaan tidak dikenal.");
  try {
    const result = await requestTableService(db, tenantSlug, await entry(), type, new Date(), (body as { note?: unknown }).note);
    return NextResponse.json({ request: result }, { status: result.created ? 201 : 200 });
  } catch (error) {
    return failed(error, tenantSlug, "table_service_request");
  }
}
