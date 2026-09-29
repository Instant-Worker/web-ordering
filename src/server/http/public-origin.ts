/*
 * The address a guest used to reach this server, for links that must come back to the same host (the
 * payment gateway's return link). Behind a proxy the request URL is the server's internal address, so
 * the forwarded host and protocol win. Null when the host does not look like one.
 */
const HOST = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;

export function publicOrigin(header: (name: string) => string | null, fallback: URL): string | null {
  const host = (header("x-forwarded-host") ?? header("host") ?? fallback.host).split(",")[0].trim();
  const forwardedProto = header("x-forwarded-proto")?.split(",")[0].trim();
  const proto = forwardedProto === "http" || forwardedProto === "https" ? forwardedProto : fallback.protocol.replace(":", "");
  if (!HOST.test(host) || (proto !== "http" && proto !== "https")) return null;
  return `${proto}://${host}`;
}
