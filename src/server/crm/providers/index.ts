import { ChannelSender, FakeMessageSender, type MessageChannel, type MessageSender } from "../sender";
import type { HttpTransport } from "./http";
import { OpenWaWhatsAppSender, openWaConfig } from "./openwa";
import { ResendEmailSender, resendConfig } from "./resend-email";

export type SenderMode = "live" | "fake" | "off";

/**
 * WhatsApp goes through a self-hosted OpenWA gateway, and only through it (owner decision 2026-10-21,
 * ADR-073 as amended). There is no provider switch: the Qontak and Meta Cloud adapters are removed, so
 * `CRM_WHATSAPP_PROVIDER`, `QONTAK_*` and `WHATSAPP_CLOUD_*` are no longer read anywhere.
 */
export type WhatsAppProvider = "openwa";

export function whatsAppProvider(): WhatsAppProvider {
  return "openwa";
}

/**
 * Whether the provider sends only templates WhatsApp approved. OpenWA sends the rendered text, so
 * nothing waits for a provider template id. Kept as a function because the owner summary and the CRM
 * screens branch on it; a future approved-template provider would restore the distinction here.
 */
export function whatsAppNeedsTemplate(): boolean {
  return false;
}

function whatsAppConfigured(env: Record<string, string | undefined>): boolean {
  return openWaConfig(env) !== null;
}

function whatsAppSender(env: Record<string, string | undefined>, transport?: HttpTransport): MessageSender {
  return new OpenWaWhatsAppSender(openWaConfig(env)!, transport);
}

/**
 * How each channel is sent with these settings (ADR-035):
 * - "live": the provider's credentials are set, so the real adapter sends.
 * - "fake": no credentials, outside production. Messages are marked sent without leaving the server.
 * - "off": production without credentials, or CRM_MESSAGE_SENDER=off. Messages wait in the queue and
 *   verification codes cannot be sent.
 */
export function senderModes(env: Record<string, string | undefined> = process.env): Record<MessageChannel, SenderMode> {
  // The fake would mark real members' messages as sent, so production never uses it.
  const fallback: SenderMode = env.NODE_ENV === "production" || env.CRM_MESSAGE_SENDER === "off" ? "off" : "fake";
  return {
    whatsapp: whatsAppConfigured(env) ? "live" : fallback,
    email: resendConfig(env) ? "live" : fallback,
  };
}

let devFake: FakeMessageSender | null = null;

/**
 * The sender for the configured channels, or null when no channel can send (messages then wait in
 * the queue). One process shares the development fake, so its record of sent messages is kept.
 */
export function configuredSender(env: Record<string, string | undefined> = process.env, transport?: HttpTransport): MessageSender | null {
  const modes = senderModes(env);
  const fake = () => (devFake ??= new FakeMessageSender({ logCodes: true }));
  const pick = (channel: MessageChannel): MessageSender | undefined => {
    if (modes[channel] === "fake") return fake();
    if (modes[channel] === "off") return undefined;
    if (channel === "email") return new ResendEmailSender(resendConfig(env)!, transport);
    return whatsAppSender(env, transport);
  };
  const byChannel = { whatsapp: pick("whatsapp"), email: pick("email") };
  if (!byChannel.whatsapp && !byChannel.email) return null;
  return new ChannelSender(byChannel);
}

/**
 * Whether a verification code can be sent by WhatsApp: the development fake, or a live OpenWA, which
 * needs no template — the code goes as plain text.
 */
export function otpSendingAvailable(env: Record<string, string | undefined> = process.env): boolean {
  const mode = senderModes(env).whatsapp;
  return mode === "fake" || mode === "live";
}
