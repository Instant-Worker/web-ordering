import type { CancelReason } from "./state.ts";

const clock = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta", hour12: false });
/** 19.42, in Jakarta time. */
const hhmm = (d: Date) => clock.format(d).replace(":", ".");

/** The sentence staff and guests see for a reason code. Built from the code, never free text. */
export function reasonText(reason: CancelReason, ctx: { paidAt?: Date | null; expiresAt?: Date; amount?: number } = {}): string {
  switch (reason) {
    case "expired_unpaid":
      return "Pembayaran tidak diterima sebelum batas waktu, jadi pesanan kedaluwarsa";
    case "late_payment":
      return ctx.paidAt && ctx.expiresAt
        ? `Pembayaran masuk pukul ${hhmm(ctx.paidAt)}, setelah batas waktu pukul ${hhmm(ctx.expiresAt)}, jadi dibatalkan otomatis dan dananya dikembalikan`
        : "Pembayaran masuk setelah batas waktu, jadi dibatalkan otomatis dan dananya dikembalikan";
    case "duplicate_payment":
      return "Pesanan ini sudah dibayar, jadi pembayaran kedua dibatalkan otomatis dan dananya dikembalikan";
    case "underpaid":
      return "Nominal yang masuk kurang dari tagihan, jadi dibatalkan otomatis dan dananya dikembalikan";
    case "client_cancelled":
      return "Pembayaran dibatalkan oleh pesanan";
    case "staff_cancelled":
      return "Pembayaran dibatalkan oleh staf";
    case "provider_cancelled":
      return "Pembayaran dibatalkan oleh penyedia pembayaran";
    case "replaced_by_other_attempt":
      return "Diganti dengan cara pembayaran lain";
  }
}
