import "server-only";
import { normalizePhone } from "@/lib/contact";
import { whatsAppProvider } from "@/server/crm/providers";
import { openWaConfig } from "@/server/crm/providers/openwa";
import { openWaWebhookSecret } from "@/server/crm/providers/openwa-inbound";
import { qontakConfig } from "@/server/crm/providers/qontak";
import { qontakWebhookSecret } from "@/server/crm/providers/qontak-inbound";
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
 * Whether a reply with the keyword is read (#330, ADR-065): WhatsApp goes through Qontak or OpenWA, it
 * can send, its inbound webhook has a secret, and the sender number is set for the link. Otherwise the link
 * would send a message nobody reads, so Studio shows the lock without the button.
 */
export function activationByReply(env: Env = process.env): boolean {
  if (senderNumber(env) === null) return false;
  const provider = whatsAppProvider(env);
  // OpenWA's webhook is read the same way (ADR-073, #530).
  if (provider === "openwa") return openWaConfig(env) !== null && openWaWebhookSecret(env) !== null;
  return provider === "qontak" && qontakConfig(env) !== null && qontakWebhookSecret(env) !== null;
}

/**
 * The text the link fills in: the keyword and the merchant's slug (PM decision of 19 Oct 2026), so a
 * number locked at two merchants of this deployment can say which one it means.
 */
export function activationText(merchantSlug: string): string {
  return `${ACTIVATION_KEYWORD} ${merchantSlug.toUpperCase()}`;
}

/**
 * Reads a reply as people type it: any case, extra spaces, a full stop or "!" at the end. Null when it
 * is not the keyword; otherwise the slug that follows it, or null for the bare keyword.
 */
export function parseActivation(text: string): { slug: string | null } | null {
  const words = text.trim().replace(/[.!]+$/, "").trim().replace(/\s+/g, " ").toUpperCase();
  if (words === ACTIVATION_KEYWORD) return { slug: null };
  if (!words.startsWith(`${ACTIVATION_KEYWORD} `)) return null;
  const slug = words.slice(ACTIVATION_KEYWORD.length + 1);
  // A slug is one word of letters, digits and hyphens; anything else is not the text the link sent.
  // ASSUMPTION: every merchant slug has that shape. `slugify` (src/server/onboarding/slug.ts) makes
  // only such slugs, but `merchants.slug` has no CHECK yet, so a slug written another way (`kopi_tiga`)
  // would build a link whose reply reads as `not_keyword` (review of #347; the CHECK is a follow-up).
  return /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(slug) ? { slug: slug.toLowerCase() } : null;
}

/** True when the number got its first confirmation and every resend without answering. */
export function isLocked(r: Pick<SummaryRecipient, "status" | "resend">): boolean {
  return r.status !== "active" && r.resend.left === 0 && r.resend.availableAt === null;
}

/**
 * The deployment's WhatsApp sender number: `WHATSAPP_SENDER_NUMBER`, else `QONTAK_WHATSAPP_NUMBER`
 * (the number behind `QONTAK_CHANNEL_INTEGRATION_ID`, kept for deployments set up before ADR-073).
 */
function senderNumber(env: Env): string | null {
  return normalizePhone(env.WHATSAPP_SENDER_NUMBER?.trim() || env.QONTAK_WHATSAPP_NUMBER);
}

/**
 * The wa.me link to the sender number with the merchant's activation text filled in. Null while the
 * number is not set or is not a phone number: no link is made up.
 */
export function activationLink(merchantSlug: string, env: Env = process.env): string | null {
  const phone = senderNumber(env);
  if (!phone) return null;
  return `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(activationText(merchantSlug))}`;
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
