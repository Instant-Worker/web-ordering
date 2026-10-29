import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate, rateAvailable } from "@/server/limits";
import { resolveShortLink } from "@/server/receipts/short-links";

export const dynamic = "force-dynamic";

/** The code is the key to the page behind it: never cache it, pass it on as a referrer, or index it. */
const HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };

/**
 * A struk's short link (#690, ADR-085): a 302 to the status page or receipt page it stands for. A code
 * that is malformed, unknown, another merchant's or gone, and any code from an address past its limit
 * of misses, all get the same redirect to the "link cannot be opened" page, so none says which it was.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ tenantSlug: string; code: string }> }) {
  const { tenantSlug, code } = await params;
  // Relative, like the entry route: behind the proxy the server's own URL is its internal address.
  const go = (location: string) => new Response(null, { status: 302, headers: { ...HEADERS, Location: location } });
  const unknown = () => go(`/order/${encodeURIComponent(tenantSlug)}/s`);
  if (!process.env.DATABASE_URL) return unknown();
  const db = getDb();
  // Without a known address the limiter is skipped, not pooled: one shared bucket would let anyone
  // lock every such guest out across merchants. The 71-bit code is the defence; the limit only adds to it.
  const ip = clientIp((name) => request.headers.get(name));
  if (ip && !(await rateAvailable(db, "short_link_miss_ip", ip))) return unknown();
  const target = await resolveShortLink(db, tenantSlug, code);
  if (target) return go(target);
  if (ip) await consumeRate(db, "short_link_miss_ip", ip);
  return unknown();
}
