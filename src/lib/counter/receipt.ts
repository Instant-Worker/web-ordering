import { normalizePhone } from "@/lib/contact";

export type ReceiptOutcome = "queued" | "already_sent" | "unavailable";

/** "+6281234567890" → "0812-3456-7890", how a cashier reads a number back to the guest. */
export function nationalPhone(phone: string): string {
  if (!phone.startsWith("+62")) return phone;
  return `0${phone.slice(3)}`.replace(/^(\d{4})(\d{4})(\d+)$/, "$1-$2-$3");
}

/** What the field starts with: the cart's number as the cashier reads it, not "+62…" (#595). */
export const receiptFieldStart = (phone: string | null) => (phone ? nationalPhone(phone) : "");

/**
 * What the server's answer means, said honestly (review of #592): `queued` is in the WhatsApp queue,
 * not delivered yet; `unavailable` with WhatsApp connected means CRM will not message this number.
 */
const OUTCOME_NOTE: Record<ReceiptOutcome, (phone: string, available: boolean) => string> = {
  queued: (phone) => `Struk masuk antrean ke ${nationalPhone(phone)}.`,
  already_sent: () => "Struk ke nomor ini sudah diminta tadi, tidak dikirim lagi.",
  unavailable: (_phone, available) =>
    available ? "Struk tidak bisa dikirim ke nomor ini. Nomor tetap dicatat untuk poin." : "Nomor dicatat untuk poin. Struk WA belum aktif.",
};

/**
 * "Kirim struk ke WA (no. HP)" on the Lunas screen (#402): one field for the receipt and the points.
 * `available` is the snapshot's `whatsappReceipt.available`; without it the button only saves the
 * number. `outcome` is the server's answer for the number in the field: once there is one, Kirim is off
 * until the number changes, so a second tap cannot look like a second receipt (#595).
 */
export function receiptField(input: { typed: string; available: boolean; online: boolean; outcome?: ReceiptOutcome }) {
  const phone = input.typed.trim() ? normalizePhone(input.typed) : null;
  const invalid = input.typed.trim() !== "" && phone === null;
  const note = input.outcome && phone
    ? OUTCOME_NOTE[input.outcome](phone, input.available)
    : !input.online
      ? "Perlu internet untuk kirim struk."
      : input.available
        ? null
        : "Struk WA belum aktif. Nomor tetap dicatat untuk poin.";
  return { phone, invalid, button: input.available ? "Kirim" : "Simpan no. HP", note, disabled: phone === null || !input.online || input.outcome !== undefined };
}
