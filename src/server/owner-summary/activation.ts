import "server-only";
import { normalizePhone } from "@/lib/contact";
import { MAX_RESENDS, type SummaryRecipient } from "./settings";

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

/**
 * Why a staff member cannot send the sample to their own number yet, and what they can do about it
 * (#259, review of #344). Each state names the action the page really offers: a pending number has a
 * confirmation waiting in WhatsApp, a declined one asks again with "Ikut lagi", and a locked one gets
 * nothing more by message, so only the activation link opens it. Until the link can be shown
 * (`activationShown`), a locked number has no way out to point at.
 */
export function ownNumberGuidance(r: Pick<SummaryRecipient, "status" | "resend">, activationShown: boolean): string {
  if (isLocked(r)) {
    const locked = `Nomor Anda terkunci karena belum menjawab ${MAX_RESENDS + 1} undangan.`;
    return activationShown ? `${locked} Buka "Bagikan link aktivasi" di nomor Anda, lalu kirim pesannya dari WhatsApp Anda.` : locked;
  }
  if (r.status === "declined") return 'Nomor Anda menolak ringkasan. Tekan "Ikut lagi" untuk meminta konfirmasi baru.';
  return "Nomor Anda belum setuju. Setujui lewat pesan konfirmasi di WhatsApp Anda dulu.";
}
