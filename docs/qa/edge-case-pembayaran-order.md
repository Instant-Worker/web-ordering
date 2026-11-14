# Edge case pembayaran dan order: daftar kasus dan status guard

Diaudit 14 Nov 2026 dari kode `development`. Status: **Ada** (guard dan tes sudah ada), **Kurang** (celah nyata), **Keputusan** (butuh keputusan pemilik). Kasus keluar dari halaman bayar sudah punya dokumen sendiri (`kasus-tepi-keluar-halaman-bayar.md`, PR #1480/#1482/#1488) dan tidak diulang di sini.

## 1. Double charge

| Kasus | Guard | Status |
|---|---|---|
| Dua tap "Bayar" bersamaan | Kunci advisory per order + satu pembayaran `pending` per order (`startPayment`, `online.ts`) | Ada |
| Kartu dikirim dua kali | Klaim `provider_token: card_sending` lalu kunci idempotensi Pay per payment id (`payWithCard`) | Ada |
| Order sudah lunas lewat kasir lalu bayar online masuk | `duplicate_payment`: baris refund `pending` untuk staf (`applyIn`) | Ada (refund manual, lihat 6) |
| Dua notifikasi atau status check bersamaan | Kunci order lalu kunci payment, status `paid` kedua = `unchanged` | Ada |
| Satu transaksi gateway dipakai dua payment | Pengecekan `provider_transaction_id` + indeks unik | Ada |
| Pay: pembayaran kedua atas payment yang sudah `paid` | `decideConfirmation` → `duplicate_payment`, refund otomatis | Ada |
| Tamu menutup tab lalu memesan ulang dengan metode lain | Tagihan lama tetap hidup sampai kedaluwarsa | Ada sebagian (PR #1488 beri peringatan) |

## 2. Double order

| Kasus | Guard | Status |
|---|---|---|
| Klik ganda dan retry jaringan | Kunci idempotensi per toko, kunci advisory, indeks unik `orders_store_id_idempotency_key_key`; pemenang balapan dikembalikan (`placeGuestOrder`) | Ada |
| Retry setelah gateway gagal | Order yang sama, harga dihitung ulang sebelum payment baru (`resumeOnlineOrder`) | Ada |
| Voucher dipakai dua order | Indeks unik `crm_voucher_redemptions_voucher_uq`, hold selama pembayaran | Ada |

## 3. Double print (struk, KDS, dapur)

| Kasus | Guard | Status |
|---|---|---|
| Tiket dapur dari dua jalur sekaligus (web dan kasir, tick jadwal) | `kitchen_printed_at` diklaim dalam satu statement + `dedupeKey` per station; rilis jadwal diklaim lewat `kitchen_released_at` | Ada |
| Tiket dapur untuk order yang batal atau belum bayar saat tiket dikirim otomatis | Hanya `kitchen_awaits_payment` dicek; status order tidak | **Kurang** (PR guard dapur) |
| Cetak ulang disengaja | Selalu job baru, ditolak untuk order batal atau menunggu bayar | Ada |

## 4. Order gratis padahal harus bayar

| Kasus | Guard | Status |
|---|---|---|
| Total dari browser | Total dihitung ulang server dari menu; `totalHolds` hanya menerima total sama, atau lebih murah bila quote menjanjikannya | Ada |
| Total Rp0 | Tidak membuka pembayaran, tidak pernah `paid` (`nothingDue`, #534/#547) | Ada |
| Harga atau ketersediaan berubah di antara keranjang dan bayar | Validasi ulang sebelum payment baru | Ada |
| Redirect Snap atau callback browser menandai lunas | Status hanya dari notifikasi terverifikasi atau status check server | Ada |
| Jumlah gateway tidak sama dengan payment | `rejected_mismatch`, notifikasi dijawab 500 agar dikirim ulang | Ada |
| Order lunas dobel di kasir dan online | `refuseWhilePayingOnline` menolak kasir selama tamu membayar online | Ada |

## 5. Tidak di-charge sama sekali (uang masuk, order tidak lunas)

| Kasus | Guard | Status |
|---|---|---|
| Webhook hilang, tamu masih di halaman | Polling status page tiap 5 detik | Ada |
| Webhook hilang, **tamu sudah menutup halaman** | Sweep hanya memeriksa payment yang sudah lewat `expires_at`: order lunas baru masuk dapur sampai 15 menit kemudian | **Kurang** (PR rekonsiliasi) |
| Webhook terlambat atau urutan terbalik | Event hanya memicu status check; hasil gateway yang dipakai | Ada |
| Webhook terduplikasi | Idempoten (`unchanged`) | Ada |
| Pembayaran masuk setelah order kedaluwarsa | Order dihidupkan lagi bila toko buka dan harga sama (`revalidateLateOrder`), jika tidak refund | Ada |
| Gateway tidak bisa ditanya (akun hilang) | Payment ditutup lokal setelah masa tenggang, tetap bisa dihidupkan bila gateway lapor lunas kemudian | Ada |
| Callback Singapay langsung ke Order | Hanya diverifikasi dan dicatat; jalur uang lewat Pay | Ada |
| Jumlah dari gateway tidak cocok terus-menerus | Hanya alert Sentry, payment tetap `pending`, tidak ada antrean staf | **Keputusan** (jarang: Pay yang menentukan jumlah) |

## 6. Payment gagal atau kedaluwarsa mendadak

| Kasus | Perilaku | Status |
|---|---|---|
| `failed`, `cancelled`, `expired` dari gateway | Order jadi `cancelled` (gagal) atau `expired`, voucher dan poin dilepas, tidak ke dapur, tamu melihat layar akhir dengan tombol pesan ulang | Ada |
| Bayar masuk setelah pembayaran dinyatakan gagal | Order tidak pernah dihidupkan, refund otomatis lewat gateway (ADR-074) | Ada |
| Refund otomatis tidak dijawab gateway | Baris tetap `pending`, catatan "cek dashboard dulu"; tidak dicoba lagi otomatis meski kunci idempotensi aman diulang | **Keputusan** (retry otomatis aman, belum dibuat) |
| Duplikat dan "order sudah dibayar cara lain" | Refund manual oleh staf, bukan otomatis | **Keputusan** (otomatiskan seperti ADR-074?) |

## 7. Refund ganda atau minus

| Kasus | Guard | Status |
|---|---|---|
| Total refund melebihi pembayaran | Trigger `refunds_total` di database | Ada |
| Refund minus | PR #1491 | Ada |
| Refund otomatis dipanggil dua kali | `auto_attempted_at` diklaim bersyarat, id refund = kunci idempotensi gateway | Ada |
| Tandai selesai dua kali | Kunci baris + status `pending` | Ada |

## 8. Cancel melawan paid

| Kasus | Guard | Status |
|---|---|---|
| Tamu batal sambil sudah bayar | `cancelGuestPayment` menerapkan jawaban gateway dulu; `paid` menang | Ada |
| Kasir batal order yang lalu dibayar | Order `cancelled` tidak dihidupkan; bayar masuk menjadi refund | Ada |
| Order dibatalkan setelah lunas tetapi sebelum tiket dapur masuk antrean | Tiket tetap dicetak | **Kurang** (sama dengan guard dapur di 3) |

## 9. Deteksi fraud (Servana Pay + Singapay)

Yang ada sekarang:

- Rate limit kartu per order (5 per 30 menit) dan per IP (15), pesan per IP (120 per 10 menit) dan per toko (300 per 10 menit), cek status per IP.
- Tanda tangan webhook (HMAC) dan jendela waktu 5 menit; body webhook tidak dipercaya, selalu dicek ke Pay.
- Keputusan uang di Pay: `underpaid`, `late_payment`, `duplicate_payment` selalu refund otomatis dan dicatat di ledger.
- Anomali shift kasir (void, diskon, hitung kas) di `src/server/anomaly/shifts.ts`.

Peringatan fraud (#1492, keputusan pemilik: hanya peringatan, tanpa menahan pembayaran). Singapay tidak mengirim `fraud_status` seperti Midtrans, dan Pay tidak pernah mengisi substatus `review`, jadi sinyal dihitung dari data Order sendiri (`src/server/payments/fraud-signals.ts`, dijalankan oleh tick pembayaran tiap menit):

1. `failed_payments_per_phone`: 3 payment `failed` dari satu nomor dalam satu jam (card testing, kartu curian).
2. `open_orders_per_phone`: 4 order menunggu bayar dari satu nomor dalam satu jam (menahan voucher dan nomor buzzer).
3. `auto_refunds_per_merchant`: 3 refund otomatis untuk satu merchant dalam sehari (pembayaran terlambat atau kode ditutup yang terus dibayar, atau setelan gateway rusak).

Tiap sinyal menjadi peringatan Sentry dan event PostHog `order.payment_fraud_signal`, sekali per subjek per jam. Nomor HP tidak pernah dikirim, hanya hash pendek. Tes order tidak dihitung. Belum ada: tampilan di Studio atau admin platform, dan sinyal per IP (IP tidak disimpan di order). Keduanya langkah lanjutan.
