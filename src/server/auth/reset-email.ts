import "server-only";
import { createHash } from "node:crypto";
import { SERVANA_STUDIO_BRAND } from "@/lib/crm/email-html";
import { composeEmail, emailPublicBaseUrl } from "@/server/crm/email-envelope";
import type { MessageSender } from "@/server/crm/sender";

/**
 * The email behind "Lupa password": a transactional email from Servana Studio, no promo consent and no
 * unsubscribe. The link holds the token, so nothing but the outcome is ever kept or logged.
 */

export function buildResetEmail(input: { fullName: string; link: string; minutes: number }) {
  const subject = "Atur ulang kata sandi Servana";
  const body = [
    `Halo ${input.fullName}, ada permintaan atur ulang kata sandi untuk akun Servana Anda.`,
    `Buka tautan di bawah untuk membuat kata sandi baru. Tautan berlaku ${input.minutes} menit dan hanya bisa dipakai sekali. Setelah kata sandi diganti, Anda keluar dari semua perangkat lain.`,
  ].join("\n\n");
  const built = composeEmail({
    purpose: "transactional",
    subject,
    body,
    identity: { senderName: SERVANA_STUDIO_BRAND.name, address: null, contact: null },
    unsubscribe: null,
    brand: SERVANA_STUDIO_BRAND,
    button: { label: "Buat kata sandi baru", url: input.link, fallback: "Tombol tidak bisa ditekan? Buka tautan atur ulang kata sandi" },
    reason: "Email ini dikirim karena seseorang meminta atur ulang kata sandi untuk alamat ini. Kalau bukan Anda, abaikan email ini. Kata sandi Anda tidak berubah.",
  });
  return { subject, ...built };
}

/** Same link, same id: a repeated send of one link is the provider's duplicate, not a second email. */
export function resetEmailId(tokenHash: string): string {
  const hex = createHash("sha256").update(`password-reset:${tokenHash}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Sends the link once. Never throws and says nothing about why: the page answers the same in every case. */
export async function sendResetEmail(
  sender: MessageSender | null,
  input: { tokenHash: string; to: string; fullName: string; token: string; minutes: number },
): Promise<boolean> {
  const baseUrl = emailPublicBaseUrl();
  if (!sender?.channels.includes("email") || !baseUrl) return false;
  try {
    const email = buildResetEmail({ fullName: input.fullName, link: `${baseUrl}/admin/reset/${input.token}`, minutes: input.minutes });
    await sender.send({
      id: resetEmailId(input.tokenHash),
      channel: "email",
      to: input.to.trim().toLowerCase(),
      subject: email.subject,
      body: email.text,
      purpose: "transactional",
      email: { fromName: SERVANA_STUDIO_BRAND.name, headers: email.headers, html: email.html },
    });
    return true;
  } catch {
    return false;
  }
}
