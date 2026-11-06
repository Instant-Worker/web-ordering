import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { loadQueue } from "@/server/order/queue";
import { openQueueScreen } from "@/server/order/queue-screens";

// The queue screen asks this every few seconds (ORD2-13b): numbers and codes only, read-only, never cached.
// It answers only to a paired screen's token (`?k=`, ADR-104); every other case is the same 401, so nothing says whether a store exists.
export const dynamic = "force-dynamic";
const NO_STORE = { "cache-control": "no-store" };

export async function GET(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string; storeCode: string }> }) {
  const { tenantSlug, storeCode } = await ctx.params;
  const denied = () => NextResponse.json({ error: { code: "unauthorized" } }, { status: 401, headers: NO_STORE });
  if (!process.env.DATABASE_URL) return denied();
  const db = getDb();
  const opened = await openQueueScreen(db, clientIp((name) => request.headers.get(name)) ?? "unknown", tenantSlug, storeCode, request.nextUrl.searchParams.get("k"));
  if (opened.status === "limited") return NextResponse.json({ error: { code: "rate_limited" } }, { status: 429, headers: NO_STORE });
  if (opened.status === "denied") return denied();
  const { store } = opened;
  const now = new Date();
  return NextResponse.json({ entries: await loadQueue(db, store.merchant_id, store.store_id, store.timezone, now), at: now.toISOString() }, { headers: NO_STORE });
}
