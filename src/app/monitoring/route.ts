import { NextResponse, type NextRequest } from "next/server";
import { readCapped, sentryTarget, TUNNEL_MAX_BYTES, tunnelDestination } from "@/lib/telemetry/tunnel";

// Forwards browser error reports to our own Sentry project only (see src/lib/telemetry/tunnel.ts).
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const allowed = sentryTarget(process.env.NEXT_PUBLIC_SENTRY_DSN ?? process.env.SENTRY_DSN);
  if (!allowed) return new NextResponse(null, { status: 404 });
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > TUNNEL_MAX_BYTES) return new NextResponse(null, { status: 413 });

  // A chunked upload declares no length, so the cap is applied while reading, never after.
  const body = await readCapped(request.body, TUNNEL_MAX_BYTES);
  if (!body) return new NextResponse(null, { status: 413 });
  const destination = tunnelDestination(new TextDecoder().decode(body), allowed);
  if (!destination) return new NextResponse(null, { status: 400 });

  try {
    const upstream = await fetch(destination, {
      method: "POST",
      body,
      headers: { "content-type": "application/x-sentry-envelope" },
      signal: AbortSignal.timeout(5_000),
    });
    return new NextResponse(null, { status: upstream.status });
  } catch {
    // Losing one browser error report is better than holding the guest's request open.
    return new NextResponse(null, { status: 502 });
  }
}
