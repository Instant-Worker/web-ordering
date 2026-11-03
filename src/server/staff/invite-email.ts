import "server-only";
import { createHash } from "node:crypto";
import { SERVANA_STUDIO_BRAND } from "@/lib/crm/email-html";
import { composeEmail, emailPublicBaseUrl } from "@/server/crm/email-envelope";
import type { MessageSender } from "@/server/crm/sender";

/**
 * The email that carries a staff invite link (#630 part c, ADR-092). A transactional email from Servana
 * Studio through the app's own sender: not a CRM campaign, so no promo consent, no unsubscribe and no
 * crm_* rows. The token is already in the link, so nothing about the email is stored except its outcome.
 */

export type InviteEmailStatus = "sent" | "failed" | "off";

const longDate = (date: Date) =>
  new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" }).format(date);

export function buildInviteEmail(input: { merchantName: string; fullName: string | null; link: string; expiresAt: Date }) {
  const subject = `Undangan staf ${input.merchantName} di Servana Studio`;
  const body = [
    `${input.fullName ? `Halo ${input.fullName}, ` : ""}Anda diundang menjadi staf ${input.merchantName} di Servana Studio.`,
    `Buka tautan di bawah untuk membuat kata sandi dan masuk. Tautan berlaku sampai ${longDate(input.expiresAt)} dan hanya bisa dipakai sekali.`,
  ].join("\n\n");
  const built = composeEmail({
    purpose: "transactional",
    subject,
    body,
    identity: { senderName: SERVANA_STUDIO_BRAND.name, address: null, contact: null },
    unsubscribe: null,
    brand: SERVANA_STUDIO_BRAND,
    button: { label: "Terima undangan", url: input.link, fallback: "Tombol tidak bisa ditekan? Buka tautan undangan" },
    reason: `Email ini dikirim karena alamat ini diundang menjadi staf ${input.merchantName}. Kalau Anda tidak merasa diundang, abaikan email ini. Tidak ada yang berubah.`,
  });
  return { subject, ...built };
}

/** Same link, same id: a repeated send of one link is the provider's duplicate, not a second email. */
export function inviteEmailId(inviteId: string, tokenHash: string): string {
  const hex = createHash("sha256").update(`staff-invite:${inviteId}:${tokenHash}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Sends the invite email once. Never throws: an invite must still be created and its link shown when
 * the email cannot go ('off' without a sender or an https address, 'failed' when the provider errs).
 */
export async function sendInviteEmail(
  sender: MessageSender | null,
  input: { inviteId: string; tokenHash: string; to: string; merchantName: string; fullName: string | null; path: string; expiresAt: Date },
  baseUrl: string | null = emailPublicBaseUrl(),
): Promise<InviteEmailStatus> {
  // A relative link in an email goes nowhere, so without a public https origin nothing is sent.
  if (!sender?.channels.includes("email") || !baseUrl) return "off";
  const email = buildInviteEmail({ merchantName: input.merchantName, fullName: input.fullName, link: `${baseUrl}${input.path}`, expiresAt: input.expiresAt });
  try {
    await sender.send({
      id: inviteEmailId(input.inviteId, input.tokenHash),
      channel: "email",
      to: input.to.trim().toLowerCase(),
      subject: email.subject,
      body: email.text,
      purpose: "transactional",
      email: { fromName: SERVANA_STUDIO_BRAND.name, headers: email.headers, html: email.html },
    });
    return "sent";
  } catch {
    // The provider log would hold the link; only the outcome is kept.
    return "failed";
  }
}
