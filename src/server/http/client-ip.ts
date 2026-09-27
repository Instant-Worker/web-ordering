/**
 * The client's address as seen by our own reverse proxy. A client can put anything in
 * X-Forwarded-For, but each proxy appends the address it saw on the right. With TRUSTED_PROXY_HOPS
 * proxies in front of the app (Coolify's Traefik is one), the entry that many places from the right
 * is the first one written by a proxy we run. Set TRUSTED_PROXY_HOPS=0 when the app is reached directly.
 */
export function clientIp(
  header: (name: string) => string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const hops = trustedHops(env.TRUSTED_PROXY_HOPS);
  if (hops === 0) return null;
  const entries = (header("x-forwarded-for") ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (entries.length === 0) return header("x-real-ip")?.trim() || null;
  // Fewer entries than proxies means every entry came from a proxy; the leftmost is the client.
  return entries[Math.max(0, entries.length - hops)];
}

function trustedHops(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 1;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 10 ? parsed : 1;
}
