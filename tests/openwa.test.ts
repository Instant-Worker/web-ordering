import { describe, expect, it, vi } from "vitest";
import type { HttpRequest, HttpResponse, HttpTransport } from "@/server/crm/providers/http";
import { configuredSender, otpSendingAvailable, senderModes, whatsAppProvider } from "@/server/crm/providers";
import { OpenWaSessionDown, OpenWaWhatsAppSender, openWaChatId, openWaConfig, openWaImagePayload, openWaPayload, openWaRetryable, openWaSessionReady, otpText } from "@/server/crm/providers/openwa";
import { ProviderError, type OutgoingMessage } from "@/server/crm/sender";

vi.mock("server-only", () => ({}));
const { whatsAppConnection, connectionNote } = await import("@/server/owner-summary/preview");

/*
 * The OpenWA adapter (ADR-073) against a fake transport: what it sends, what it keeps in the log, and
 * how a refusal is classed for the queue. No request leaves the test.
 */

const KEY = "owa_k1_test_key_not_real";
const env = { CRM_WHATSAPP_PROVIDER: "openwa", OPENWA_BASE_URL: "http://openwa:2785/", OPENWA_API_KEY: KEY, OPENWA_SESSION_ID: "0a941dac-a965-45e7-b318-74ae8be134f0" };
const config = openWaConfig(env)!;

function recorder(answer: HttpResponse | Error): { transport: HttpTransport; calls: HttpRequest[] } {
  const calls: HttpRequest[] = [];
  return {
    calls,
    transport: async (request) => {
      calls.push(request);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

const message = (overrides: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
  id: "8a0f4b8e-2a0b-4c55-9f55-0c6f1d7b0001",
  channel: "whatsapp",
  to: "+6281234567890",
  subject: null,
  body: "Halo Rani, poinmu 1.200.",
  providerTemplateName: null,
  ...overrides,
});

async function refusal(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ProviderError) return error;
    throw error;
  }
  throw new Error("expected a ProviderError");
}

describe("OpenWA adapter", () => {
  it("reads its settings and needs the address, the key and the session", () => {
    expect(config).toEqual({ baseUrl: "http://openwa:2785", apiKey: KEY, sessionId: env.OPENWA_SESSION_ID });
    expect(openWaConfig({ ...env, OPENWA_API_KEY: " " })).toBeNull();
    expect(openWaConfig({ ...env, OPENWA_SESSION_ID: undefined })).toBeNull();
    expect(openWaConfig({ ...env, OPENWA_BASE_URL: "" })).toBeNull();
  });

  it("writes chat ids with the country code", () => {
    expect(openWaChatId("+6281234567890")).toBe("6281234567890@c.us");
    expect(openWaChatId("081234567890")).toBe("6281234567890@c.us");
  });

  it("sends the rendered body as text, with no template and no link preview", () => {
    expect(openWaPayload(message({ providerTemplateName: null }))).toEqual({ chatId: "6281234567890@c.us", text: "Halo Rani, poinmu 1.200.", linkPreview: false });
  });

  it("sends a verification code as its own text, never the body", () => {
    const payload = openWaPayload(message({ body: "Kode verifikasi nomor HP", otp: { code: "482913", senderName: "Nostro Cafe" } }));
    expect(payload.text).toBe(otpText("482913", "Nostro Cafe"));
    expect(payload.text).not.toContain("Kode verifikasi nomor HP");
  });

  it("puts the code first, names the sender and warns against staff too (teks-pesan §5)", () => {
    expect(otpText("482913", "Nostro Cafe")).toBe(
      "*482913* adalah kode verifikasi Nostro Cafe. Berlaku 5 menit. Jangan berikan kode ini ke siapa pun, termasuk staf kami.",
    );
    // A name with a line break or a *bold* mark stays one plain line; no name reads as the guest's own code.
    expect(otpText("482913", "Nostro\n*Cafe*")).toContain("kode verifikasi Nostro Cafe.");
    expect(otpText("482913", "  ")).toBe("*482913* adalah kode verifikasi Anda. Berlaku 5 menit. Jangan berikan kode ini ke siapa pun, termasuk staf kami.");
  });

  it("refuses an empty message for good", () => {
    expect(() => openWaPayload(message({ body: "  " }))).toThrow(ProviderError);
  });

  it("posts to the session's send-text route with the key and the queue id as idempotency key; the log has neither key nor code", async () => {
    const { transport, calls } = recorder({ status: 201, body: JSON.stringify({ messageId: "true_6281234567890@c.us_3EB0", timestamp: 1 }) });
    const result = await new OpenWaWhatsAppSender(config, transport).send(message({ otp: { code: "482913" } }));
    expect(result.providerMessageId).toBe("true_6281234567890@c.us_3EB0");
    expect(calls[0].url).toBe(`http://openwa:2785/api/sessions/${env.OPENWA_SESSION_ID}/messages/send-text`);
    expect(calls[0].headers["x-api-key"]).toBe(KEY);
    expect(calls[0].headers["idempotency-key"]).toBe("8a0f4b8e-2a0b-4c55-9f55-0c6f1d7b0001");
    const log = JSON.stringify(result.log);
    expect(log).not.toContain(KEY);
    expect(log).not.toContain("482913");
  });

  it("sends a picture to the send-image route with the address and the body as caption, and refuses an address that is not https", async () => {
    const { transport, calls } = recorder({ status: 201, body: JSON.stringify({ messageId: "true_6281234567890@c.us_3EB1", timestamp: 1 }) });
    const picture = message({ body: "Ini buku menu", image: { url: "https://img.example.com/menu-books/a-1.png" } });
    const result = await new OpenWaWhatsAppSender(config, transport).send(picture);
    expect(result.providerMessageId).toBe("true_6281234567890@c.us_3EB1");
    expect(calls[0].url).toBe(`http://openwa:2785/api/sessions/${env.OPENWA_SESSION_ID}/messages/send-image`);
    expect(JSON.parse(calls[0].body as string)).toEqual({ chatId: openWaChatId(picture.to), url: "https://img.example.com/menu-books/a-1.png", caption: "Ini buku menu" });
    expect(openWaImagePayload({ ...picture, body: "  ", image: { url: "https://x.test/a.png" } }).caption).toBeUndefined();
    expect(() => openWaImagePayload({ ...picture, image: { url: "http://x.test/a.png" } })).toThrow(ProviderError);
  });

  it("classes refusals: a session not connected (409), 429 and 5xx retry; 400, 401, 403 and an unknown outcome are final", async () => {
    const send = (status: number, body: unknown) => refusal(new OpenWaWhatsAppSender(config, recorder({ status, body: JSON.stringify(body) }).transport).send(message()));
    const down = await send(409, { statusCode: 409, message: "Session not ready" });
    expect(down.retryable).toBe(true);
    // A session that is not connected pauses promos (ADR-071), so it has its own class.
    expect(down).toBeInstanceOf(OpenWaSessionDown);
    expect((await send(503, { statusCode: 503, message: "down" }))).not.toBeInstanceOf(OpenWaSessionDown);
    expect((await send(429, { statusCode: 429, message: "slow down", code: "SEND_PACING_LIMITED" })).retryable).toBe(true);
    expect((await send(503, { statusCode: 503, message: "lookup timed out" })).retryable).toBe(true);
    expect((await send(400, { statusCode: 400, message: ["chatId must be a string"] })).retryable).toBe(false);
    expect((await send(401, { statusCode: 401, message: "bad key" })).retryable).toBe(false);
    expect((await send(403, { statusCode: 403, message: "scope" })).retryable).toBe(false);
    const unknown = await send(409, { statusCode: 409, message: "outcome unknown", code: "IDEMPOTENCY_OUTCOME_UNKNOWN" });
    expect(unknown.retryable).toBe(false);
    expect(unknown).not.toBeInstanceOf(OpenWaSessionDown);
    expect(openWaRetryable(422, "IDEMPOTENCY_KEY_REUSED")).toBe(false);
    expect((await send(201, { timestamp: 1 })).retryable).toBe(false);
  });

  it("retries a network error, and keeps the key out of every refusal message", async () => {
    const network = await refusal(new OpenWaWhatsAppSender(config, recorder(new Error(`connect ECONNREFUSED ${KEY}`)).transport).send(message()));
    expect(network.retryable).toBe(true);
    expect(network.message).not.toContain(KEY);
    const echoed = await refusal(new OpenWaWhatsAppSender(config, recorder({ status: 401, body: JSON.stringify({ message: `unknown key ${KEY}` }) }).transport).send(message()));
    expect(echoed.message).not.toContain(KEY);
  });

  it("refuses an email handed to it", async () => {
    await expect(new OpenWaWhatsAppSender(config, recorder({ status: 201, body: "{}" }).transport).send(message({ channel: "email", subject: "x" }))).rejects.toThrow(ProviderError);
  });
});

describe("choosing OpenWA", () => {
  it("is the only provider, whatever the environment says, and is live once configured", async () => {
    // Owner decision 2026-10-21 (ADR-073 as amended): Qontak and Meta are gone, so no env value can
    // switch the provider any more.
    expect(whatsAppProvider()).toBe("openwa");
    expect(senderModes({ ...env, NODE_ENV: "production" }).whatsapp).toBe("live");
    expect(senderModes({ CRM_WHATSAPP_PROVIDER: "openwa", NODE_ENV: "production" }).whatsapp).toBe("off");
    const { transport, calls } = recorder({ status: 201, body: JSON.stringify({ messageId: "m1", timestamp: 1 }) });
    await configuredSender({ ...env, NODE_ENV: "production" }, transport)!.send(message());
    expect(calls[0].url).toContain("/messages/send-text");
  });

  it("polls no provider for delivery status: the CRM tick has no such step (review of #581)", async () => {
    // OpenWA reports delivery by webhook only, so the sender offers no status check and the tick
    // no longer runs one (ADR-035 as amended).
    const sender = configuredSender({ ...env, NODE_ENV: "production" }, recorder({ status: 201, body: "{}" }).transport)!;
    expect(sender).not.toHaveProperty("checkStatus");
    expect(sender).not.toHaveProperty("statusChannels");
    vi.stubEnv("DATABASE_URL", "postgres://unused");
    const messaging: Record<string, unknown> = await import("@/server/crm/messaging");
    expect(messaging.syncDeliveryStatuses).toBeUndefined();
    vi.unstubAllEnvs();
  });

  it("sends verification codes and summaries without any approved template", () => {
    // Nothing waits for an approved template now that OpenWA is the only sender.
    expect(otpSendingAvailable({ ...env, NODE_ENV: "production" })).toBe(true);
    const connection = whatsAppConnection({ ...env, NODE_ENV: "production" });
    expect(connection).toMatchObject({ mode: "live", provider: "openwa", summaryTemplateReady: true, consentTemplateReady: true, connected: true });
    expect(connectionNote(connection)).toBeNull();
  });
});

describe("asking OpenWA whether the session is connected (ADR-071)", () => {
  it("is ready only when OpenWA says the session's status is ready", async () => {
    const ok = recorder({ status: 200, body: JSON.stringify({ id: config.sessionId, name: "servana", status: "ready" }) });
    expect(await openWaSessionReady(config, ok.transport)).toBe(true);
    expect(ok.calls[0]).toMatchObject({ method: "GET", url: `http://openwa:2785/api/sessions/${config.sessionId}` });
    expect(ok.calls[0].headers["x-api-key"]).toBe(KEY);
    for (const status of ["disconnected", "qr_ready", "authenticating", "failed", "action_required", undefined]) {
      expect(await openWaSessionReady(config, recorder({ status: 200, body: JSON.stringify({ status }) }).transport), String(status)).toBe(false);
    }
  });

  it("counts every other answer as not connected, so promos keep waiting", async () => {
    expect(await openWaSessionReady(config, recorder({ status: 404, body: JSON.stringify({ statusCode: 404, message: "Session not found" }) }).transport)).toBe(false);
    expect(await openWaSessionReady(config, recorder({ status: 200, body: "not json" }).transport)).toBe(false);
    expect(await openWaSessionReady(config, recorder(new Error(`connect ECONNREFUSED ${KEY}`)).transport)).toBe(false);
  });
});
