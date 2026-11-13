import { describe, expect, it, vi } from "vitest";
import type { HttpRequest, HttpResponse } from "@/server/crm/providers/http";

vi.mock("server-only", () => ({}));
const { OpenWaSessionProvider, openWaSessionsConfig } = await import("@/server/whatsapp/openwa-sessions");

/* OpenWA's sessions API behind WaSessionProvider, against a fake transport (ORD2-08 part e2). */

const KEY = "k".repeat(32);
const SECRET = "s".repeat(24);
const base = { baseUrl: "http://openwa:2785", apiKey: KEY };

function provider(answers: Record<string, HttpResponse>, webhook = true) {
  const calls: HttpRequest[] = [];
  const p = new OpenWaSessionProvider(
    { ...base, webhook: webhook ? { url: "https://order.test/api/whatsapp/openwa/inbound", secret: SECRET } : null },
    async (request) => {
      calls.push(request);
      const answer = answers[`${request.method} ${new URL(request.url).pathname}`];
      if (!answer) throw new Error(`unexpected ${request.method} ${request.url}`);
      return answer;
    },
  );
  return { p, calls };
}
const ok = (body: unknown, status = 200): HttpResponse => ({ status, body: JSON.stringify(body) });

describe("openWaSessionsConfig", () => {
  it("needs the base URL and key, and registers the webhook only with a long secret and an https address", () => {
    expect(openWaSessionsConfig({})).toBeNull();
    expect(openWaSessionsConfig({ OPENWA_BASE_URL: "http://openwa:2785/", OPENWA_API_KEY: KEY })).toEqual({ ...base, webhook: null });
    expect(openWaSessionsConfig({ OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: KEY, OPENWA_WEBHOOK_SECRET: SECRET, SITE_URL: "http://plain.test" })?.webhook).toBeNull();
    expect(openWaSessionsConfig({ OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: KEY, OPENWA_WEBHOOK_SECRET: SECRET, ORDER_BASE_URL: "https://order.test/" })?.webhook).toEqual({ url: "https://order.test/api/whatsapp/openwa/inbound", secret: SECRET });
  });
});

describe("OpenWaSessionProvider", () => {
  it("creates a session with the inbound webhook and returns only its id", async () => {
    const { p, calls } = provider({ "POST /api/sessions": ok({ id: "sess-1" }, 201), "POST /api/sessions/sess-1/webhooks": ok({}, 201) });
    expect(await p.createSession()).toEqual({ sessionId: "sess-1" });
    expect(calls[0].headers["x-api-key"]).toBe(KEY);
    expect(JSON.parse(calls[1].body!)).toMatchObject({ events: ["message.received"], secret: SECRET });
  });

  it("drops a session whose webhook could not be set, so no number sends without hearing BERHENTI", async () => {
    const { p, calls } = provider({ "POST /api/sessions": ok({ id: "sess-2" }, 201), "POST /api/sessions/sess-2/webhooks": { status: 500, body: "{}" }, "DELETE /api/sessions/sess-2": { status: 200, body: "{}" } });
    await expect(p.createSession()).rejects.toMatchObject({ retryable: true });
    expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
  });

  it("maps the session status and the linked phone", async () => {
    for (const [status, state] of [["initializing", "created"], ["qr_ready", "awaiting_scan"], ["ready", "connected"], ["disconnected", "disconnected"], ["action_required", "disconnected"]] as const) {
      const { p } = provider({ "GET /api/sessions/s": ok({ status, phone: status === "ready" ? "6281234567890" : null }) });
      expect(await p.state("s")).toEqual({ state, phone: status === "ready" ? "+6281234567890" : null });
    }
    await expect(provider({ "GET /api/sessions/s": ok({ status: "weird" }) }).p.state("s")).rejects.toThrow();
  });

  it("returns a QR only when it is a PNG data URL, and no error text names the key", async () => {
    expect(await provider({ "GET /api/sessions/s/qr": ok({ qrCode: "data:image/png;base64,iVBOR=" }) }).p.qr("s")).toBe("data:image/png;base64,iVBOR=");
    expect(await provider({ "GET /api/sessions/s/qr": ok({ qrCode: "javascript:alert(1)" }) }).p.qr("s")).toBeNull();
    expect(await provider({ "GET /api/sessions/s/qr": { status: 409, body: "{}" } }).p.qr("s")).toBeNull();
    const down = new OpenWaSessionProvider({ ...base, webhook: null }, async () => { throw new Error(`refused ${KEY}`); });
    await expect(down.start("s")).rejects.toThrow(/^(?!.*k{32})/);
  });

  it("treats a session that is already gone as deleted", async () => {
    await expect(provider({ "DELETE /api/sessions/s": { status: 404, body: "{}" } }).p.deleteSession("s")).resolves.toBeUndefined();
  });
});
