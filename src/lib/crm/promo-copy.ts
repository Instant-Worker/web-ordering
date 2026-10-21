/**
 * What Studio says when a promo would reach nobody (QA re-smoke of #511, R4). One copy for the promo
 * screen (client) and the server's refusal. No imports, so client code can read it.
 */
export const NO_AUDIENCE = "Belum ada pelanggan di kelompok ini yang bisa dikirimi.";
export const NO_AUDIENCE_AGAIN =
  "Tidak ada pelanggan yang bisa dikirimi promo ini lagi: semuanya sudah datang lagi, masih memegang vouchernya, atau baru menerima promo.";

/** A group under this many people gets no comparison group: everyone gets the promo (#587 item 5, PM decision). */
export const HOLDOUT_MIN_GROUP = 20;

/** "Kirim lagi" opened on a promo that is gone, not sent yet, or lost its group: said, never a silent other group (#593 review 5600304483). */
export const SEND_AGAIN_MISSING = "Promo ini tidak bisa dikirim lagi ke kelompok yang sama; ini promo baru.";
/** The server's refusal when the promo sent again went away between opening and sending. */
export const SEND_AGAIN_REFUSED = "Promo ini tidak bisa dikirim lagi ke kelompok yang sama. Muat ulang halaman.";
