import { describe, expect, it, vi } from "vitest";
import { configuredSender, senderModes } from "@/server/crm/providers";
import { FakeWabaProvider, WabaWhatsAppSender, wabaConfig, wabaProvider } from "@/server/crm/providers/waba";
import { ProviderError, ProviderNotConfigured, type OutgoingMessage } from "@/server/crm/sender";
import { waGuardConfig } from "@/server/crm/wa-guard";

vi.mock("server-only", () => ({}));
const { liveWhatsAppGuard } = await import("@/server/crm/wa-sender-state");

/* The official WhatsApp adapter (ADR-116) against the fake provider: what is sent, what is kept, how a refusal is classed. */

const config = wabaConfig({});
const message = (overrides: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
  id: "8a0f4b8e-2a0b-4c55-9f55-0c6f1d7b0001",
  channel: "whatsapp",
  to: "+6281234567890",
  subject: null,
  body: "Halo Rani, poinmu 1.200.",
  providerTemplateName: "poin_update",
  providerVariables: ["Rani", "1.200"],
  ...overrides,
});
const officialDev = { WA_PROVIDER: "official", WABA_PROVIDER: "fake", NODE_ENV: "development" };

describe("WabaWhatsAppSender", () => {
  it("sends the named template with its parameters in order", async () => {
    const provider = new FakeWabaProvider();
    const result = await new WabaWhatsAppSender(provider, config).send(message());
    expect(provider.sent).toEqual([{ to: "+6281234567890", template: "poin_update", language: "id", params: ["Rani", "1.200"], idempotencyKey: message().id }]);
    expect(result.providerMessageId).toBe("waba-fake-1");
  });

  it("sends a verification code as the authentication template and keeps the code out of the log", async () => {
    const provider = new FakeWabaProvider();
    const result = await new WabaWhatsAppSender(provider, config).send(message({ providerTemplateName: null, otp: { code: "482913" } }));
    expect(provider.sent[0]).toMatchObject({ template: "servana_otp", params: ["482913"] });
    expect(JSON.stringify(result.log)).not.toContain("482913");
  });

  it("does not send a second time when the same row is retried", async () => {
    const provider = new FakeWabaProvider();
    const sender = new WabaWhatsAppSender(provider, config);
    const first = await sender.send(message());
    const again = await sender.send(message());
    expect(again.providerMessageId).toBe(first.providerMessageId);
    expect(provider.sent).toHaveLength(1);
  });

  it("keeps a message with no approved template queued instead of sending free text", async () => {
    const sender = new WabaWhatsAppSender(new FakeWabaProvider(), config);
    await expect(sender.send(message({ providerTemplateName: null }))).rejects.toBeInstanceOf(ProviderNotConfigured);
    await expect(sender.send(message({ image: { url: "https://x.test/a.png" } }))).rejects.toBeInstanceOf(ProviderNotConfigured);
    await expect(sender.send(message({ providerTemplateName: null, otp: { code: "1", counter: { brand: "B", store: "S", unit: "poin", minutes: 5 } } }))).rejects.toBeInstanceOf(ProviderNotConfigured);
  });

  it("passes the provider's retryable flag through and scrubs the code from the error", async () => {
    const provider = new FakeWabaProvider();
    const sender = new WabaWhatsAppSender(provider, config);
    provider.failNext = new ProviderError("rejected code 482913", false, undefined, 400);
    const refused = await sender.send(message({ providerTemplateName: null, otp: { code: "482913" } })).catch((e) => e);
    expect(refused).toMatchObject({ retryable: false, status: 400 });
    expect(refused.message).not.toContain("482913");
    provider.failNext = new ProviderError("busy", true);
    expect(await sender.send(message()).catch((e) => e)).toMatchObject({ retryable: true });
  });
});

describe("WA_PROVIDER=official", () => {
  it("in production with no provider chosen waits in the queue and never falls back to OpenWA", () => {
    const env = { WA_PROVIDER: "official", NODE_ENV: "production", OPENWA_BASE_URL: "https://wa.test", OPENWA_API_KEY: "k", OPENWA_SESSION_ID: "s" };
    expect(senderModes(env).whatsapp).toBe("off");
    expect(wabaProvider(env)).toBeNull();
    expect(wabaProvider({ ...env, WABA_PROVIDER: "fake" })).toBeNull();
  });

  it("is live with the fake provider outside production and sends through the template sender", async () => {
    expect(senderModes(officialDev).whatsapp).toBe("live");
    const sender = configuredSender({ ...officialDev, RESEND_API_KEY: undefined })!;
    await sender.send(message());
    expect((wabaProvider(officialDev) as FakeWabaProvider).sent.at(-1)).toMatchObject({ template: "poin_update" });
  });

  it("keeps the same promo limits under one key for the Servana number", () => {
    const guard = liveWhatsAppGuard(officialDev)!;
    expect(guard.senderKey).toBe("waba");
    expect(guard.config).toEqual(waGuardConfig(officialDev));
    expect(guard.config.dailyLimit).toBe(200);
  });

  it("leaves OpenWA as it is without the switch", () => {
    const env = { OPENWA_BASE_URL: "https://wa.test", OPENWA_API_KEY: "k", OPENWA_SESSION_ID: "s" };
    expect(senderModes(env).whatsapp).toBe("live");
    expect(liveWhatsAppGuard(env)!.senderKey).toBe("s");
  });
});
