/**
 * Set by `src/proxy.ts` on Studio requests, because layouts and server helpers cannot see the path:
 * - PLATFORM_PATH_HEADER on the platform console (`/admin/platform…`), so a signed-out visitor there
 *   gets a 404 instead of the login redirect (#508, R-PLT-1-01);
 * - REQUEST_PATH_HEADER with the path and query, so the login redirect can bring the person back to
 *   that page (#501); `safeNext` decides whether it may.
 * A client that sends either itself only changes where it is sent itself.
 */
export const PLATFORM_PATH_HEADER = "x-servana-platform-console";
export const REQUEST_PATH_HEADER = "x-servana-path";
