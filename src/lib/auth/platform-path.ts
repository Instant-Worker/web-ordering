/**
 * Set by `src/proxy.ts` on requests for the platform console (`/admin/platform…`), so the Studio
 * layout, which cannot see the path, answers a signed-out visitor there with a 404 instead of the
 * login redirect (#508, R-PLT-1-01). A client that sends it itself only gets a 404 for itself.
 */
export const PLATFORM_PATH_HEADER = "x-servana-platform-console";
