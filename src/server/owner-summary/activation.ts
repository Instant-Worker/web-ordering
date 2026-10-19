import "server-only";
import { normalizePhone } from "@/lib/contact";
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
 * Off until the Qontak inbound webhook reads the keyword (#330). Until then the link would send a message
 * nobody reads, so Studio shows the lock without the button.
 */
export const ACTIVATION_BY_REPLY = false;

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
