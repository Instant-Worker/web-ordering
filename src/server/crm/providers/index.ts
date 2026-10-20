import { ChannelSender, FakeMessageSender, type MessageChannel, type MessageSender } from "../sender";
import type { HttpTransport } from "./http";
import { OpenWaWhatsAppSender, openWaConfig } from "./openwa";
import { QontakWhatsAppSender, qontakConfig } from "./qontak";
import { ResendEmailSender, resendConfig } from "./resend-email";
import { WhatsAppCloudSender, whatsAppCloudConfig } from "./whatsapp-cloud";

export type SenderMode = "live" | "fake" | "off";

/**
 * The WhatsApp provider (ADR-035, ADR-073): Qontak unless CRM_WHATSAPP_PROVIDER picks Meta's Cloud
 * API (`meta`) or a self-hosted OpenWA gateway (`openwa`).
 */
export type WhatsAppProvider = "qontak" | "meta" | "openwa";

export function whatsAppProvider(env: Record<string, string | undefined> = process.env): WhatsAppProvider {
  const value = env.CRM_WHATSAPP_PROVIDER?.trim().toLowerCase();
  return value === "meta" || value === "openwa" ? value : "qontak";
}

/**
 * Whether the provider sends only templates approved by WhatsApp (Qontak, Meta). OpenWA sends the
 * rendered text, so nothing waits for a provider template id with it.
 */
export function whatsAppNeedsTemplate(env: Record<string, string | undefined> = process.env): boolean {
  return whatsAppProvider(env) !== "openwa";
}

/**
 * Who sends WhatsApp, as the text editor needs it (#539): OpenWA (#527) sends free text, so the
 * owner may edit WhatsApp texts; Qontak and Meta send only approved templates.
 */
export function styleTextProvider(env: Record<string, string | undefined> = process.env): "qontak" | "meta" | "openwa" {
  return env.CRM_WHATSAPP_PROVIDER?.trim().toLowerCase() === "openwa" ? "openwa" : whatsAppProvider(env);
}

function whatsAppConfigured(env: Record<string, string | undefined>): boolean {
  const provider = whatsAppProvider(env);
  if (provider === "meta") return whatsAppCloudConfig(env) !== null;
  if (provider === "openwa") return openWaConfig(env) !== null;
  return qontakConfig(env) !== null;
}

function whatsAppSender(env: Record<string, string | undefined>, transport?: HttpTransport): MessageSender {
  const provider = whatsAppProvider(env);
  if (provider === "meta") return new WhatsAppCloudSender(whatsAppCloudConfig(env)!, transport);
  if (provider === "openwa") return new OpenWaWhatsAppSender(openWaConfig(env)!, transport);
  return new QontakWhatsAppSender(qontakConfig(env)!, transport);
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
 * Whether a verification code can be sent by WhatsApp: the development fake, or the live provider
 * with its verification template (QONTAK_OTP_TEMPLATE_ID for Qontak, CRM_WHATSAPP_OTP_TEMPLATE for Meta).
 * OpenWA needs none: the code goes as plain text.
 */
export function otpSendingAvailable(env: Record<string, string | undefined> = process.env): boolean {
  const mode = senderModes(env).whatsapp;
  if (mode === "fake") return true;
  if (mode !== "live") return false;
  const provider = whatsAppProvider(env);
  if (provider === "openwa") return true;
  return provider === "meta" ? Boolean(whatsAppCloudConfig(env)?.otpTemplate) : Boolean(qontakConfig(env)?.otpTemplateId);
}
