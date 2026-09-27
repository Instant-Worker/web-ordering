import { describe, expect, it } from "vitest";
import { clientIp } from "@/server/http/client-ip";
import { readCapped, sentryTarget, tunnelDestination } from "@/lib/telemetry/tunnel";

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

describe("reading a tunnel body with a cap", () => {
  const stream = (sizes: number[]) => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled < sizes.length) controller.enqueue(new Uint8Array(sizes[pulled++]).fill(1));
        else controller.close();
      },
    });
    return { body, pulled: () => pulled };
  };

  it("returns the whole body when it fits", async () => {
    const { body } = stream([3, 4]);
    expect((await readCapped(body, 10))?.byteLength).toBe(7);
    expect((await readCapped(null, 10))?.byteLength).toBe(0);
  });

  it("stops reading as soon as a body without a declared length passes the cap", async () => {
    const s = stream([6, 6, 6, 6]);
    expect(await readCapped(s.body, 10)).toBeNull();
    expect(s.pulled()).toBeLessThan(4);
  });
});
