import { NextResponse, type NextRequest } from "next/server";
import { PLATFORM_PATH_HEADER, REQUEST_PATH_HEADER } from "@/lib/auth/platform-path";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { receiptNotFoundPage } from "@/lib/receipts/not-found-page";
import { getReceipt } from "@/server/receipts/read";

/**
 * Tells Studio's layout and session helpers which page a request is for (they cannot see the path):
 * the platform console is a 404 for anyone who is not a platform admin, signed out included (#508),
 * and the login redirect keeps the page to come back to (#501). Nothing else runs here.
 */
export async function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const { pathname, search } = request.nextUrl;
  headers.set(REQUEST_PATH_HEADER, `${pathname}${search}`);
  if (pathname === "/admin/platform" || pathname.startsWith("/admin/platform/")) headers.set(PLATFORM_PATH_HEADER, "1");
  else headers.delete(PLATFORM_PATH_HEADER);

  // A receipt's token is its key (#402): a wrong one must answer 404. The page alone cannot: its
  // segment's loading.tsx streams the shell first, so notFound() there is still a 200 (#635).
  const struk = /^\/order\/([^/]+)\/struk\/([^/]+)\/?$/.exec(pathname);
  if (struk && process.env.DATABASE_URL) {
    try {
      if (!(await getReceipt(getDb(), struk[1], struk[2]))) {
        return new NextResponse(receiptNotFoundPage(struk[1]), { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
      }
    } catch {
      // The page reports its own failure; a database hiccup must not hide a valid receipt.
    }
  }

  // Studio order detail: a missing order must answer 404, not 200 with "Halaman tidak ditemukan" (#507).
  // The page's loading.tsx streams the shell before notFound() runs, so the proxy must intercept.
  const orderDetail = /^\/admin\/m\/([^/]+)\/orders\/([^/]+)\/?$/.exec(pathname);
  if (orderDetail && process.env.DATABASE_URL) {
    const [, merchantSlug, orderId] = orderDetail;
    if (!isUuid(orderId)) {
      return new NextResponse(null, { status: 404 });
    }
    try {
      const db = getDb();
      const merchant = await db.selectFrom("merchants").select("id").where("slug", "=", merchantSlug).executeTakeFirst();
      if (!merchant) {
        return new NextResponse(null, { status: 404 });
      }
      const order = await db.selectFrom("orders").select("id").where("id", "=", orderId).where("merchant_id", "=", merchant.id).executeTakeFirst();
      if (!order) {
        return new NextResponse(null, { status: 404 });
      }
    } catch {
      // Database hiccup: let the page handle it (it will show its own error)
    }
  }

  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/admin/:path*", "/order/:tenantSlug/struk/:token"],
};
