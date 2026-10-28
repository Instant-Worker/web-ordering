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
/** Why "Kirim lagi" opened a new promo instead, by `lookUpSendAgain`'s reason (#593 audit). */
export const SEND_AGAIN_REFUSALS = {
  missing: SEND_AGAIN_MISSING,
  not_sent: "Promo ini belum selesai terkirim, jadi belum bisa dikirim lagi ke kelompok yang sama; ini promo baru.",
  cancelled: "Promo ini dibatalkan, jadi tidak bisa dikirim lagi ke kelompok yang sama; ini promo baru.",
} as const;
/** The server's refusal when the promo sent again went away between opening and sending. */
export const SEND_AGAIN_REFUSED = "Promo ini tidak bisa dikirim lagi ke kelompok yang sama. Muat ulang halaman.";

/**
 * Email promos wait while the last day refused too much (#674, ADR-083): said where the owner sends,
 * with how it ends, so a paused merchant is not left guessing.
 */
export const EMAIL_PROMO_PAUSED =
  "Promo email sedang dijeda karena banyak alamat menolak atau menandai kami spam. Pesan yang belum terkirim tidak hilang: promo email lanjut sendiri begitu penolakan dalam 24 jam terakhir mereda. Struk dan email akun tetap dikirim.";

/** A queued promo without a voucher stops this many days after it was queued (#593, PM CRM). */
export const PROMO_NO_VOUCHER_DAYS = 7;
/** The longest a promo voucher can last; the spread note looks this far ahead. */
export const PROMO_MAX_VALID_DAYS = 90;

/**
 * Why an email promo leaves a guest out whose address was never confirmed (ADR-082): the promo screen
 * counts them in these words and the promo's result names them the same way (PM CRM on #673).
 */
export const EMAIL_UNCONFIRMED_SKIP = "punya email tapi belum dikonfirmasi, tidak dikirimi";
/** The same reason as a row of the promo's result, with its own capital (Hermes on #675). */
export const EMAIL_UNCONFIRMED_ROW = "Punya email tapi belum dikonfirmasi, tidak dikirimi";

/**
 * Words an email promo's subject may not carry (PM CRM, 20 Oct): any way of naming the reward, in
 * Indonesian or English (Hermes on #675). Matched in any case and inside a longer word, so a sender
 * name with one of them ("Toko Diskon Jaya") is refused there too; the reward belongs in the text.
 * "potongan" alone names a dish ("Potongan ayam kampung"), so only "potongan harga" counts.
 */
export const PROMO_SUBJECT_WORDS = ["hadiah", "diskon", "gratis", "voucher", "cashback", "discount", "potongan harga"] as const;
/** The same, matched only as a whole word: "free" is inside names such as "Freeport" (Hermes on #675). */
export const PROMO_SUBJECT_WHOLE_WORDS = ["free"] as const;
/** Words that name the reward when an amount follows ("Potongan 20%", "Potongan Rp10.000"), and a dish otherwise. */
export const PROMO_SUBJECT_BEFORE_AMOUNT = ["potongan"] as const;
