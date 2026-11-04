import { NextResponse, type NextRequest } from "next/server";
import { PLATFORM_PATH_HEADER, REQUEST_PATH_HEADER } from "@/lib/auth/platform-path";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { receiptNotFoundPage } from "@/lib/receipts/not-found-page";
import { getReceipt } from "@/server/receipts/read";
import { orderNotFoundPage } from "@/lib/admin/order-not-found-page";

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

  // A Studio order detail that does not exist must answer 404, not 200 with "Halaman tidak ditemukan":
  // the segment's loading.tsx streams the shell before notFound() runs (#507, same reason as #635).
  // `orders/export` is a real sibling route, not an id. Deliberately looser than getStudioOrder (no
  // stores join): a page that still 404s after this check keeps its own answer.
  const detail = /^\/admin\/m\/([^/]+)\/orders\/(?!export\/?$)([^/]+)\/?$/.exec(pathname);
  if (detail && process.env.DATABASE_URL) {
    const gone = () => new NextResponse(orderNotFoundPage(detail[1]), { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
    if (!isUuid(detail[2])) return gone();
    try {
      const order = await getDb()
        .selectFrom("orders")
        .innerJoin("merchants", "merchants.id", "orders.merchant_id")
        .select("orders.id")
        .where("merchants.slug", "=", detail[1])
        .where("orders.id", "=", detail[2])
        .executeTakeFirst();
      if (!order) return gone();
    } catch {
      // A database hiccup must not hide a page that exists; the page reports its own failure.
    }
  }
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/admin/:path*", "/order/:tenantSlug/struk/:token"],
};
