import "server-only";
import { normalizePhone } from "@/lib/contact";
import { whatsAppProvider } from "@/server/crm/providers";
import { qontakConfig } from "@/server/crm/providers/qontak";
import { qontakWebhookSecret } from "@/server/crm/providers/qontak-inbound";
import type { SummaryRecipient } from "./settings";

type Env = Record<string, string | undefined>;

/**
 * A number that has not answered after the first confirmation and every resend is locked for good
 * (ADR-054, PM decision of 18 Oct 2026). Nobody in Studio can lift it, the owner included, and nothing
 * resends it on a timer. The only exit is the recipient: the owner shares a wa.me link to the merchant's
 * WhatsApp sender number with this text, outside Servana, and a message with it from that number counts
 * as consent.
 */
export const ACTIVATION_KEYWORD = "AKTIFKAN RINGKASAN";

/**
 * Whether a reply with the keyword is read (#330, ADR-065): WhatsApp goes through Qontak, Qontak can
 * send, its inbound webhook has a secret, and the sender number is set for the link. Otherwise the link
 * would send a message nobody reads, so Studio shows the lock without the button.
 */
export function activationByReply(env: Env = process.env): boolean {
  return whatsAppProvider(env) === "qontak" && qontakConfig(env) !== null && qontakWebhookSecret(env) !== null && activationLink(env) !== null;
}

/** The keyword as people type it: any case, extra spaces, a full stop or "!" at the end. */
export function isActivationKeyword(text: string): boolean {
  return text.trim().replace(/[.!]+$/, "").trim().replace(/\s+/g, " ").toUpperCase() === ACTIVATION_KEYWORD;
}

/** True when the number got its first confirmation and every resend without answering. */
export function isLocked(r: Pick<SummaryRecipient, "status" | "resend">): boolean {
  return r.status !== "active" && r.resend.left === 0 && r.resend.availableAt === null;
}

/**
 * The wa.me link to the merchant's WhatsApp sender number (`QONTAK_WHATSAPP_NUMBER`, the number behind
 * `QONTAK_CHANNEL_INTEGRATION_ID`) with the keyword filled in. Null while the number is not set or is
 * not a phone number: no link is made up.
 */
export function activationLink(env: Env = process.env): string | null {
  const phone = normalizePhone(env.QONTAK_WHATSAPP_NUMBER);
  if (!phone) return null;
  return `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(ACTIVATION_KEYWORD)}`;
}
