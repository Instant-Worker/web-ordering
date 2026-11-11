import { BlockList, isIP } from "node:net";
import { lookup, type LookupAddress } from "node:dns";
import { request } from "node:https";

// Two lists: Node maps IPv4 into ::ffff:0:0/96, so one list holding that range would block every IPv4 address.
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  blocked4.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  blocked6.addSubnet(net, bits, "ipv6");

/** False for loopback, private, link-local, multicast and IPv4-mapped addresses: a webhook never goes there. */
export function isPublicIp(address: string): boolean {
  const family = isIP(address);
  return family === 4
    ? !blocked4.check(address, "ipv4")
    : family === 6 && !blocked6.check(address, "ipv6");
}

/** Shape check at subscription time: HTTPS, no credentials, not a literal private address. DNS is checked again at send time. */
export function publicWebhookUrl(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal")
  )
    return null;
  if (isIP(host) && !isPublicIp(host)) return null;
  return url;
}

export interface DeliveryRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * One POST over HTTPS. The address is checked where the connection is made, so a name that points inside
 * is refused at that moment (no rebinding gap); redirects are not followed; 10 seconds in all.
 */
export function httpsPost(req: DeliveryRequest): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const safeLookup = (
      host: string,
      opts: object,
      cb: (
        err: Error | null,
        address?: string | LookupAddress[],
        family?: number,
      ) => void,
    ) =>
      lookup(host, { ...opts, all: true }, (err, addresses) => {
        if (err) return cb(err);
        const ok = addresses.filter((a) => isPublicIp(a.address));
        if (ok.length === 0) return cb(new Error("Address is not public"));
        const first = ok[0]!;
        return (opts as { all?: boolean }).all
          ? cb(null, ok)
          : cb(null, first.address, first.family);
      });
    const r = request(
      req.url,
      {
        method: "POST",
        headers: {
          ...req.headers,
          "content-length": String(Buffer.byteLength(req.body)),
        },
        lookup: safeLookup as never,
        timeout: 10_000,
      },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0 });
      },
    );
    r.on("timeout", () => r.destroy(new Error("Timed out")));
    r.on("error", reject);
    r.end(req.body);
  });
}
