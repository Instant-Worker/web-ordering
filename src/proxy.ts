import { NextResponse, type NextRequest } from "next/server";
import { PLATFORM_PATH_HEADER, REQUEST_PATH_HEADER } from "@/lib/auth/platform-path";

/**
 * Tells Studio's layout and session helpers which page a request is for (they cannot see the path):
 * the platform console is a 404 for anyone who is not a platform admin, signed out included (#508),
 * and the login redirect keeps the page to come back to (#501). Nothing else runs here.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const { pathname, search } = request.nextUrl;
  headers.set(REQUEST_PATH_HEADER, `${pathname}${search}`);
  if (pathname === "/admin/platform" || pathname.startsWith("/admin/platform/")) headers.set(PLATFORM_PATH_HEADER, "1");
  else headers.delete(PLATFORM_PATH_HEADER);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/admin/:path*"],
};
