import { NextResponse, type NextRequest } from "next/server";
import { configuredSender } from "@/server/crm/messaging";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { publicOrigin } from "@/server/http/public-origin";
import { consumeRate } from "@/server/limits";
import { bookReservation, parseBookingInput, ReservationError } from "@/server/reservations/book";
import { captureServerError } from "@/server/telemetry/posthog";

// A guest books a table (ADR-046). Always reads and writes the database.
export const dynamic = "force-dynamic";

const problem = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
  NextResponse.json({ error: { code, message, details } }, { status });

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Reservasi belum aktif di server ini.");
  // A JSON body cannot be sent cross-site without a preflight, so a form on another site cannot book.
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return problem(415, "invalid_input", "Kirim reservasi sebagai JSON.");
  }
  const { tenantSlug } = await ctx.params;
  const db = getDb();
  const ip = clientIp((name) => request.headers.get(name)) ?? "unknown";
  if (!(await consumeRate(db, "reservation_ip", ip))) {
    return problem(429, "rate_limited", "Terlalu banyak reservasi dari jaringan ini. Coba lagi sebentar lagi.");
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  }
  try {
    const input = parseBookingInput(body);
    if (!(await consumeRate(db, "reservation_store", `${tenantSlug}:${input.storeCode}`))) {
      return problem(429, "rate_limited", "Cabang ini sedang menerima terlalu banyak reservasi. Coba lagi sebentar lagi.");
    }
    const origin = publicOrigin((name) => request.headers.get(name), request.nextUrl);
    const result = await bookReservation(db, tenantSlug, input, new Date(), {
      sender: configuredSender(),
      env: process.env,
      link: (token) => (origin ? `${origin}/order/${encodeURIComponent(tenantSlug)}/reservation/${token}` : null),
    });
    return NextResponse.json(result, { status: result.created ? 201 : 200, headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof ReservationError) return problem(error.status, error.code, error.message, error.field ? { field: error.field } : undefined);
    captureServerError(error, { service: "order", tags: { route: "reservation_book", merchant_slug: tenantSlug } });
    return problem(500, "server_error", "Reservasi belum terkirim. Coba lagi.");
  }
}
