import { normalizeMobilePhone } from "@/lib/contact";

export type ReceiptOutcome = "queued" | "already_sent" | "unavailable" | "table_bill" | "failed";
export type ReceiptRefusal = "test_order" | "not_paid" | "refunded" | "cancelled" | "expired";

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
const OUTCOME_NOTE: Record<ReceiptOutcome, (shown: string, available: boolean) => string> = {
  queued: (shown) => `Struk masuk antrean ke ${shown}.`,
  already_sent: () => "Struk ke nomor ini sudah diminta tadi, tidak dikirim lagi.",
  unavailable: (_phone, available) =>
    available ? "Struk tidak bisa dikirim ke nomor ini. Nomor tetap dicatat untuk poin." : "Nomor dicatat untuk poin. Struk WA belum aktif.",
  // The server's fault, not the number's: Kirim stays on for another try.
  table_bill: () => "Pesanan di bill meja tidak dikirimi struk dari sini. Struk bill dikirim ke nomor yang diisi tamu di meja, setelah bill lunas. Nomor tetap dicatat untuk poin.",
  failed: () => "Struk belum bisa dikirim, coba lagi. Nomor tetap dicatat untuk poin.",
};

/** Why the server refused a struk (orderReceiptGate): mapped to the cashier's text per #603. */
const REFUSAL_NOTE: Record<ReceiptRefusal, (shown: string) => string> = {
  test_order: () => "Pesanan uji tidak mengirim struk.",
  not_paid: () => "Struk dikirim setelah pesanan lunas.",
  refunded: () => "Pesanan sudah di-refund, struk tidak dikirim.",
  cancelled: () => "Pesanan dibatalkan, struk tidak dikirim.",
  expired: () => "Pesanan kedaluwarsa, struk tidak dikirim.",
};

/**
 * The struk went to a number typed, but the order kept its own (proved by the guest, or completed with its
 * points earned; QA M1 on #610): "dicatat untuk poin" would not be true, so it says where the points are.
 */
export const KEPT_NOTE = "Poin tetap di nomor pesanan.";
const keptNote = (note: string, kept: boolean | undefined) => (kept ? `${note.replace(/ ?Nomor (tetap )?dicatat untuk poin\./, "").trim()} ${KEPT_NOTE}`.trim() : note);

/**
 * "Kirim struk ke WA (no. HP)" on the Lunas screen (#402): one field for the receipt and the points.
 * `available` is the snapshot's `whatsappReceipt.available`; without it the button only saves the
 * number. `outcome` is the server's answer for the number in the field: once there is one, Kirim is off
 * until the number changes, so a second tap cannot look like a second receipt (#595). After `failed`
 * Kirim stays on, so the cashier can try again.
 * `reason` is the server's refusal reason when the order cannot carry a struk at all (orderReceiptGate).
 */
export function receiptField(input: {
  typed: string;
  available: boolean;
  online: boolean;
  outcome?: ReceiptOutcome;
  numberKept?: boolean;
  reason?: ReceiptRefusal;
}) {
  const phone = input.typed.trim() ? normalizeMobilePhone(input.typed) : null;
  const invalid = input.typed.trim() !== "" && phone === null;
  const note = input.reason && phone
    ? keptNote(REFUSAL_NOTE[input.reason](nationalPhone(phone)), input.numberKept)
    : input.outcome && phone
      ? keptNote(OUTCOME_NOTE[input.outcome](nationalPhone(phone), input.available), input.numberKept)
      : !input.online
        ? "Perlu internet untuk kirim struk."
        : input.available
          ? null
          : "Struk WA belum aktif. Nomor tetap dicatat untuk poin.";
  return { phone, invalid, button: input.available ? "Kirim" : "Simpan no. HP", note, disabled: phone === null || !input.online || (input.outcome !== undefined && input.outcome !== "failed") };
}

/**
 * The same field for the number already on the order, which the till has only masked (#606): one tap
 * sends to it. Without WhatsApp there is nothing to do, since the number is already on the order.
 */
export function orderPhoneReceipt(input: {
  masked: string;
  available: boolean;
  online: boolean;
  outcome?: ReceiptOutcome;
  reason?: ReceiptRefusal;
}) {
  const note = input.reason
    ? REFUSAL_NOTE[input.reason](input.masked)
    : input.outcome
      ? OUTCOME_NOTE[input.outcome](input.masked, input.available)
      : !input.online
        ? "Perlu internet untuk kirim struk."
        : null;
  return { note, disabled: !input.available || !input.online || (input.outcome !== undefined && input.outcome !== "failed") };
}
