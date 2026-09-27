import { describe, expect, it } from "vitest";
import { clientIp } from "@/server/http/client-ip";
import { sentryTarget, tunnelDestination } from "@/lib/telemetry/tunnel";

const headers = (values: Record<string, string>) => (name: string) => values[name] ?? null;

describe("client address for rate limits", () => {
  it("takes the address our proxy appended, not one the client wrote", () => {
    expect(clientIp(headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" }), {})).toBe("203.0.113.9");
    expect(clientIp(headers({ "x-forwarded-for": "203.0.113.9" }), {})).toBe("203.0.113.9");
  });

  it("counts extra proxies from the right", () => {
    const h = headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.9, 10.0.0.2" });
    expect(clientIp(h, { TRUSTED_PROXY_HOPS: "2" })).toBe("203.0.113.9");
    expect(clientIp(headers({ "x-forwarded-for": "203.0.113.9" }), { TRUSTED_PROXY_HOPS: "3" })).toBe("203.0.113.9");
  });

  it("ignores forwarding headers when no proxy is trusted, and falls back to X-Real-IP", () => {
    expect(clientIp(headers({ "x-forwarded-for": "6.6.6.6" }), { TRUSTED_PROXY_HOPS: "0" })).toBeNull();
    expect(clientIp(headers({ "x-real-ip": "203.0.113.9" }), {})).toBe("203.0.113.9");
    expect(clientIp(headers({}), {})).toBeNull();
  });
});

describe("the /monitoring tunnel", () => {
  const ours = sentryTarget("https://pub@o123.ingest.us.sentry.io/456")!;
  const envelope = (dsn: string) => `${JSON.stringify({ event_id: "x", dsn })}\n{"type":"event"}\n{}`;

  it("forwards envelopes for our own project", () => {
    expect(tunnelDestination(envelope("https://pub@o123.ingest.us.sentry.io/456"), ours)).toBe(
      "https://o123.ingest.us.sentry.io/api/456/envelope/",
    );
  });

  it("refuses another project, another host, or a malformed header", () => {
    expect(tunnelDestination(envelope("https://pub@o123.ingest.us.sentry.io/999"), ours)).toBeNull();
    expect(tunnelDestination(envelope("https://pub@o9.ingest.sentry.io/456"), ours)).toBeNull();
    expect(tunnelDestination("not json\n{}", ours)).toBeNull();
    expect(tunnelDestination(`${JSON.stringify({ event_id: "x" })}\n{}`, ours)).toBeNull();
  });

  it("reads only https DSNs with a numeric project", () => {
    expect(sentryTarget("http://k@o1.ingest.sentry.io/2")).toBeNull();
    expect(sentryTarget("https://k@o1.ingest.sentry.io/abc")).toBeNull();
    expect(sentryTarget("")).toBeNull();
  });
});
