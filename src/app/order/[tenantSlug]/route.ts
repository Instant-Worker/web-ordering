import { type NextRequest, NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { encodeEntryRequest, entryLanding, parseEntryRequest } from "@/server/order/menu";
import { ENTRY_COOKIE, entryCookiePath } from "@/server/order/page-data";

/** `via=picker` marks a store chosen in the store picker; it only steers this redirect. */
const ENTRY_PARAMS = ["t", "store", "channel", "mode", "via"];

/**
 * Where table QR codes, takeaway links and the merchant's own link land. The link's table or store is
 * kept in a cookie so every guest page knows it. A table QR goes straight to the menu; other links open
 * the welcome page first when the store asks for it in Studio, else the menu, where dine in or takeaway
 * is shown.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const parsed = parseEntryRequest(request.nextUrl.searchParams);
  const entry = encodeEntryRequest(parsed);
  // Without a database (the demo menu outside production) there is no setting to read.
  const landing = process.env.DATABASE_URL
    ? await entryLanding(getDb(), tenantSlug, parsed, request.nextUrl.searchParams.get("via") === "picker")
    : "menu";

  const query = new URLSearchParams();
  for (const [key, value] of request.nextUrl.searchParams) {
    if (!ENTRY_PARAMS.includes(key)) query.append(key, value);
  }
  // A relative Location keeps the guest on the host they scanned. Behind a proxy the server's own URL is
  // its internal address (http://localhost:3000), and a redirect there would lose the page and the cookie.
  const target = `/order/${encodeURIComponent(tenantSlug)}/${landing}${query.size ? `?${query}` : ""}`;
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
