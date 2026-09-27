/**
 * The public address of Servana's site, for canonical links, robots.txt and the sitemap: SITE_URL, else
 * ORDER_BASE_URL (the same host serves both today). Null when neither is a valid http(s) address, and
 * then pages fall back to relative links and the sitemap stays empty. Read at build time.
 */
export function siteUrl(env: Record<string, string | undefined> = process.env): URL | null {
  for (const value of [env.SITE_URL, env.ORDER_BASE_URL]) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol === "https:" || url.protocol === "http:") return new URL(url.origin);
    } catch {
      // A malformed setting is treated as missing.
    }
  }
  return null;
}
