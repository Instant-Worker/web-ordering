import { type NextRequest, NextResponse } from "next/server";
import { encodeEntryRequest, parseEntryRequest } from "@/server/order/menu";
import { ENTRY_COOKIE, entryCookiePath } from "@/server/order/page-data";

const ENTRY_PARAMS = ["t", "store", "channel", "mode"];

/**
 * Where table QR codes and takeaway links land. The link's table or store is kept in a cookie so every
 * guest page knows it, then the guest goes straight to the menu; dine in or takeaway is shown there.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const entry = encodeEntryRequest(parseEntryRequest(request.nextUrl.searchParams));

  const query = new URLSearchParams();
  for (const [key, value] of request.nextUrl.searchParams) {
    if (!ENTRY_PARAMS.includes(key)) query.append(key, value);
  }
  // A relative Location keeps the guest on the host they scanned. Behind a proxy the server's own URL is
  // its internal address (http://localhost:3000), and a redirect there would lose the page and the cookie.
  const target = `/order/${encodeURIComponent(tenantSlug)}/menu${query.size ? `?${query}` : ""}`;
  const response = new NextResponse(null, { status: 303, headers: { Location: target } });
  const path = entryCookiePath(tenantSlug);
  // The plain link clears an earlier scan, so a guest who walks in again is not tied to an old table.
  if (entry) {
    response.cookies.set(ENTRY_COOKIE, entry, {
      path,
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      maxAge: 12 * 60 * 60,
    });
  } else {
    response.cookies.delete({ name: ENTRY_COOKIE, path });
  }
  return response;
}
