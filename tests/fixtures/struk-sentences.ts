/**
 * Ordinary Indonesian struk and promo sentences that must never read as a link (Hermes on #609, major):
 * a space before the full stop, as a phone keyboard types it, and the struk words that are also web
 * endings (info, menu, promo, cafe, shop, top, web, live, sale, app, coffee, store, online, club, my, to).
 * `tests/wa-receipts.test.ts` runs them through `receiptTextError`, so every link rule reads each one,
 * alone and after a struk's own words. Kept as data so the same rows can be run against another branch.
 */
export const STRUK_SENTENCES: readonly string[] = [
  "Terima kasih . info menu ada di papan",
  "Pesanan siap . menu favorit Anda menunggu",
  "Terima kasih . promo minggu ini berlaku",
  "Terima kasih .info menu ada di papan",
  "Selamat menikmati . cafe kami buka sampai jam 10",
  "Terima kasih . shop kecil kami di lantai 2",
  "Sampai jumpa . top up saldo di kasir",
  "Terima kasih . web kami sedang diperbarui",
  "Terima kasih . live music setiap Jumat",
  "Terima kasih . sale akhir bulan di kasir",
  "Terima kasih . app kami segera hadir",
  "Selamat pagi . coffee of the day: kopi susu",
  "Terima kasih . store kami tutup hari Senin",
  "Terima kasih . online juga bisa pesan",
  "Terima kasih . club member dapat poin",
  "Terima kasih . my favorite: kopi susu",
  "Silakan datang lagi . to go juga bisa",
  "Pesanan Anda sudah siap . info lebih lanjut di kasir.",
  "Terima kasih. menu baru minggu depan.",
  "Terima kasih .menu baru minggu depan.",
  "Pesanan siap.\nmenu favorit Anda menunggu.",
  "Terima kasih . Info promo di kasir.",
  "Terima kasih .Menu baru minggu depan.",
  "Sampai jumpa lagi . sale hari ini 10%",
  // Short forms a sentence starts with, after a spaced full stop (Hermes on #609, re-review).
  "Terima kasih . id pesanan Anda 1042",
  "Terima kasih . ID pesanan Anda 1042",
  "Silakan hubungi kasir . cc bagian keuangan",
  "Terima kasih . co pemilik kedai",
  "Terima kasih . tk pertiwi sudah buka",
  "Terima kasih . net hari ini bersih",
  "Terima kasih . org kami juga hadir",
  // A body in several lines: a line that ends on a spaced full stop, the next starting on a short form
  // (Hermes on #609, 5607208183).
  "Terima kasih .\nID pesanan 123",
  "Terima kasih .\nCo pemilik: Budi",
  "Terima kasih .\nTk pertiwi",
  "Terima kasih .\nCom kami",
  "Terima kasih .\nCc bagian keuangan",
  "Terima kasih .\nid pesanan 123",
  "Terima kasih .\nMenu favorit Anda menunggu",
  "Pesanan siap .\nInfo promo di kasir",
];
