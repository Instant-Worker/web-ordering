import { normalizePhone } from "@/lib/contact";

export type ReceiptOutcome = "queued" | "already_sent" | "unavailable";

/** "+6281234567890" → "0812-3456-7890", how a cashier reads a number back to the guest. */
function nationalPhone(phone: string): string {
  if (!phone.startsWith("+62")) return phone;
  return `0${phone.slice(3)}`.replace(/^(\d{4})(\d{4})(\d+)$/, "$1-$2-$3");
}

const OUTCOME_NOTE: Record<ReceiptOutcome, (phone: string) => string> = {
  queued: (phone) => `Struk dikirim ke ${nationalPhone(phone)}.`,
  already_sent: () => "Struk sudah dikirim ke nomor ini.",
  unavailable: () => "Nomor dicatat untuk poin. Struk WA belum aktif.",
};

/**
 * "Kirim struk ke WA (no. HP)" on the Lunas screen (#402): one field for the receipt and the points.
 * `available` is the snapshot's `whatsappReceipt.available`; without it the button only saves the
 * number. `outcome` is the server's answer to the last tap.
 */
export function receiptField(input: { typed: string; available: boolean; online: boolean; outcome?: ReceiptOutcome }) {
  const phone = input.typed.trim() ? normalizePhone(input.typed) : null;
  const invalid = input.typed.trim() !== "" && phone === null;
  const note = input.outcome && phone
    ? OUTCOME_NOTE[input.outcome](phone)
    : !input.online
      ? "Perlu internet untuk kirim struk."
      : input.available
        ? null
        : "Struk WA belum aktif. Nomor tetap dicatat untuk poin.";
  return { phone, invalid, button: input.available ? "Kirim" : "Simpan no. HP", note, disabled: phone === null || !input.online };
}
