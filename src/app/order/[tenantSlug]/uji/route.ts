import { type NextRequest, NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { entryCookiePath } from "@/server/order/page-data";
import { findMerchant } from "@/server/order/place";
import { TEST_COOKIE, findTestPass } from "@/server/order/test-orders";

/**
 * Where Studio's "Coba" lands (ADR-058): `?k=<pass>` puts the guest pages of this merchant in test mode
 * for the pass's store, until the pass ends; `?keluar=1` leaves test mode. An unknown or expired pass
 * changes nothing and opens the plain menu. The pass is kept in an httpOnly cookie, never in the page.
 */
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const path = entryCookiePath(tenantSlug);
  const home = `/order/${encodeURIComponent(tenantSlug)}`;
  const leave = () => {
    const response = new NextResponse(null, { status: 303, headers: { Location: home } });
    response.cookies.delete({ name: TEST_COOKIE, path });
    return response;
  };
  const token = request.nextUrl.searchParams.get("k");
  if (request.nextUrl.searchParams.get("keluar") || !token || !process.env.DATABASE_URL) return leave();

  const db = getDb();
  let merchantId: string;
  try {
    merchantId = (await findMerchant(db, tenantSlug)).id;
  } catch {
    return leave();
  }
  const pass = await findTestPass(db, merchantId, token);
  if (!pass) return leave();
  const store = await db.selectFrom("stores").select("code").where("id", "=", pass.storeId).where("merchant_id", "=", merchantId).executeTakeFirst();
  if (!store) return leave();

  // Through the entry route, so the store's link is set as for any guest; relative, to stay on this host.
  const response = new NextResponse(null, { status: 303, headers: { Location: `${home}?store=${encodeURIComponent(store.code)}` } });
  response.cookies.set(TEST_COOKIE, token, {
    path,
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:",
    expires: pass.expiresAt,
  });
  return response;
}
