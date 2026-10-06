import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { cancelReservation, ReservationError } from "@/server/reservations/book";
import { captureServerError } from "@/server/telemetry/posthog";

// A guest cancels from their reservation link, until the deadline set at booking (ADR-046).
export const dynamic = "force-dynamic";

const problem = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string; token: string }> }) {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Reservasi belum aktif di server ini.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) return problem(415, "invalid_input", "Kirim sebagai JSON.");
  const { tenantSlug, token } = await ctx.params;
  const db = getDb();
  const ip = clientIp((name) => request.headers.get(name)) ?? "unknown";
  if (!(await consumeRate(db, "reservation_cancel_ip", ip))) {
    return problem(429, "rate_limited", "Terlalu banyak percobaan dari jaringan ini. Coba lagi sebentar lagi.");
  }
  try {
    const reservation = await cancelReservation(db, tenantSlug, token, new Date());
    return NextResponse.json({ reservation }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof ReservationError) return problem(error.status, error.code, error.message);
    captureServerError(error, { service: "order", tags: { route: "reservation_cancel", merchant_slug: tenantSlug } });
    return problem(500, "server_error", "Pembatalan belum terkirim. Coba lagi.");
  }
}
