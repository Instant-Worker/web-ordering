import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { handleCounterRequest } from "@/server/counter/http";

// Servana Counter API v1 (ADR-017). Every request reads and writes the database; nothing is cached.
export const dynamic = "force-dynamic";

async function handle(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  // Table QR codes point at Servana Order. Production needs ORDER_BASE_URL; development falls back to this server.
  const orderBaseUrl = process.env.ORDER_BASE_URL || (process.env.NODE_ENV === "production" ? null : request.nextUrl.origin);
  return handleCounterRequest(getDb(), request, path, { orderBaseUrl });
}

export { handle as GET, handle as POST, handle as PATCH, handle as PUT, handle as DELETE };
