import { NextResponse, type NextRequest } from "next/server";
import { PLATFORM_PATH_HEADER } from "@/lib/auth/platform-path";

/**
 * Marks a platform console request for the Studio layout (#508): the console must be a 404 for
 * anyone who is not a platform admin, signed out included, so its pages cannot be told apart from
 * addresses that do not exist. Nothing else runs here.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set(PLATFORM_PATH_HEADER, "1");
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/admin/platform", "/admin/platform/:path*"],
};
