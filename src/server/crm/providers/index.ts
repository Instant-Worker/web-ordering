import { ChannelSender, FakeMessageSender, type MessageChannel, type MessageSender } from "../sender";
import type { HttpTransport } from "./http";
import { OpenWaWhatsAppSender, openWaConfig } from "./openwa";
import { ResendEmailSender, resendConfig } from "./resend-email";

export type SenderMode = "live" | "fake" | "off";

/*
 * WhatsApp goes only through a self-hosted OpenWA gateway (ADR-073; owner decision of 2026-10-21).
 * Email goes through Resend.
 */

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
    whatsapp: openWaConfig(env) ? "live" : fallback,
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
 * Whether a verification code can be sent by WhatsApp: the development fake, or OpenWA, which sends the
 * code as plain text and needs no approved template.
 */
export function otpSendingAvailable(env: Record<string, string | undefined> = process.env): boolean {
  const mode = senderModes(env).whatsapp;
  return mode === "fake" || mode === "live";
}
