import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { findQueueStore, loadQueue } from "@/server/order/queue";

// TEMPORARY (ADR-099): no device token yet; 13c must require one before production use.
// The queue screen asks this every few seconds (ORD2-13b): numbers and codes only, read-only, never cached.
export const dynamic = "force-dynamic";
const NO_STORE = { "cache-control": "no-store" };

export async function GET(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string; storeCode: string }> }) {
  const { tenantSlug, storeCode } = await ctx.params;
  const notFound = () => NextResponse.json({ error: { code: "not_found" } }, { status: 404, headers: NO_STORE });
  if (!process.env.DATABASE_URL) return notFound();
  const db = getDb();
  if (!(await consumeRate(db, "queue_display_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return NextResponse.json({ error: { code: "rate_limited" } }, { status: 429, headers: NO_STORE });
  }
  const store = await findQueueStore(db, tenantSlug, storeCode);
  if (!store) return notFound();
  const now = new Date();
  return NextResponse.json({ entries: await loadQueue(db, store.merchant_id, store.store_id, store.timezone, now), at: now.toISOString() }, { headers: NO_STORE });
}
