import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { handleCounterRequest } from "@/server/counter/http";
import { resolveOrderBaseUrl } from "@/server/stores/qr";
import { withServerSpan } from "@/server/telemetry/posthog";

// Servana Counter API v1 (ADR-017). Every request reads and writes the database; nothing is cached.
export const dynamic = "force-dynamic";

/** Method plus the fixed words of the path (ids and numbers dropped), so a cart read and a bill close are told apart without one span name per order. */
function spanName(method: string, path: string[]) {
  const words = path.filter((segment) => /^[a-z][a-z-]*$/.test(segment)).slice(0, 3);
  return ["counter.api", method.toLowerCase(), ...words].join(".");
}

async function handle(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  // Table QR codes point at Servana Order, resolved the same way as the Studio QR page.
  const orderBaseUrl = resolveOrderBaseUrl(process.env, request.nextUrl.origin);
  return withServerSpan(spanName(request.method, path), () => handleCounterRequest(getDb(), request, path, { orderBaseUrl }));
}

export { handle as GET, handle as POST, handle as PATCH, handle as PUT, handle as DELETE };
