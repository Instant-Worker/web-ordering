# Uji sandbox Singapay untuk Servana Pay (#1262)

## Problem

Singapay sudah disetujui (owner, 12 Nov 2026). Adapter Singapay di Servana Pay (`services/pay/src/adapters/singapay/`) dan webhook-nya baru diuji dengan tes unit dan transport palsu. Belum ada satu pun QRIS sandbox nyata dan webhook nyata yang tertangkap. Rencana ini dijalankan Hermes dari server dev; Claude tidak bisa, karena sesi cloud tidak punya kunci dan IP-nya tidak terdaftar di Singapay.

## Research

- Adapter Pay: `services/pay/src/adapters/singapay/adapter.ts`. Hanya QRIS dinamis. Kemampuan: `cancel: "none"`, `refund: { full: false, partial: false, unsupportedMethods: ["qris"] }`, `lateSettlement: true` (baris `capabilities`).
- **Webhook Pay: `POST /v1/webhooks/singapay`** (`services/pay/src/app.ts`, `main.ts`). Rute `/api/payments/singapay/notification` di Order (`src/app/api/payments/singapay/notification/route.ts`) adalah slice lama: hanya memverifikasi dan mencatat. Notif URL di dashboard Singapay harus menunjuk ke **host Pay**, bukan ke Order, supaya pembayaran ikut berubah status. Host Pay dev belum tercatat di repo (asumsi: Hermes tahu).
- Tanda tangan webhook ikut path (`endpoint: "/v1/webhooks/singapay"`). Bila ada reverse proxy yang menulis ulang path, tanda tangan gagal: Notif URL harus berakhir tepat di path itu.
- Pay mengonfirmasi pembayaran dari status check ke Singapay, bukan dari isi webhook (`webhooks.ts`). Dedupe: `qris:{transactionId}:paid` di `webhook_events_in`.
- Bayar telat: `state.ts` memutuskan `auto_cancel` (`late_payment`, `underpaid`, `duplicate_payment`) dan `payments.ts` mengirim `payment.auto_cancelled`. Karena Singapay QRIS tidak punya API refund, refund otomatis jatuh ke `pending_manual` (`refunds.ts`, `planRefund`). Ini sesuai desain (Pay tetap mencatat uang yang harus kembali), tetapi artinya "auto-refund" untuk Singapay = baris refund manual, bukan uang kembali otomatis. Owner perlu tahu.
- Yang belum pasti sampai webhook nyata tertangkap: kunci penanda tangan (client secret atau HMAC Validation Key; keduanya diterima), satuan timestamp (detik atau ms; keduanya diterima), status webhook `paid` atau `success` (keduanya diterima), zona tanggal tanda tangan token (Jakarta lalu UTC), ULID akun penerima.
- Tes yang sudah ada: `services/pay/tests/singapay.test.ts`, `webhooks`-related di `app.test.ts`, `payments.test.ts`; Order: `tests/singapay.test.ts`, `tests/singapay-notification-route.test.ts`.

## Principles that apply

`CLAUDE.md`: jangan tandai bayar dari isi webhook; rupiah integer; rahasia tidak masuk chat, log, atau GitHub; tidak menyentuh produksi atau DB prod tanpa kartu persetujuan owner. ADR-112 (Pay tidak jalan di production tanpa gateway nyata disetujui).

## Desain (Figcraft)

Tidak ada UI.

## Units

Semua dijalankan Hermes di **dev**. Tulis hasil tiap langkah (status HTTP, id, potongan log yang sudah disamarkan) di komentar issue #1262. Jangan tempel kunci, token, atau body webhook mentah.

### Unit 0. Prasyarat (satu kali)

1. Dari server `5.223.60.108`: `curl -s https://api.ipify.org` harus sama dengan IP yang terdaftar di dashboard Singapay.
2. Env di Coolify dev untuk service **Pay**: `SINGAPAY_CLIENT_ID`, `SINGAPAY_CLIENT_SECRET`, `SINGAPAY_API_KEY`, `SINGAPAY_HMAC_KEY` (opsional), `SINGAPAY_ACCOUNT_ID`, `PAY_SECRETS_KEY`, `PAY_DATABASE_URL` (DB **dev**), tanpa `NODE_ENV=production`. Jalankan `npm run migrate` (migrasi 0004 dan 0005 harus sudah berlaku).
3. Ambil `SINGAPAY_ACCOUNT_ID`: di `services/pay` jalankan `npm run singapay:sandbox` (daftar akun; tambah `-- --qris` untuk satu QRIS Rp10.000 uji, butuh `SINGAPAY_ACCOUNT_ID` sudah diisi). Simpan di env, bukan di chat.
4. Dashboard Singapay sandbox, Transaction (Money In) Notif URL: `https://<host-pay-dev>/v1/webhooks/singapay`. Kolom lain kosong. Tekan tombol tes: harus dibalas 200 `test_ping`.
5. Dari luar: `curl -i -X POST https://<host-pay-dev>/v1/webhooks/singapay -d '{}'` harus 200 `test_ping`; dengan header palsu harus 401 `invalid_signature` (baris tercatat di `webhook_events_in` dengan `verified=false`).
6. Buat merchant uji dan client Pay (id + secret) lewat API admin Pay; grant ke merchant itu saja. Catat `merchant_id` uji. Buat provider config `singapay` untuk merchant itu.

### Unit 1. Buat QRIS dan lihat statusnya

1. Dapatkan token klien Pay. `POST /v1/payments` dengan `Idempotency-Key`, method `qris`, provider `singapay`, amount **10000**, `expires_in` **600**.
2. Harapan: 201, ada `qr_string`, attempt `provider_ref` = id pembayaran kita, `provider_transaction_id` numerik.
3. Ulangi request yang sama dengan `Idempotency-Key` yang sama: jawaban sama, **tidak** ada QR kedua (cek `attempts`: satu baris).
4. `GET /v1/payments/{id}`: status `pending`.

### Unit 2. Bayar sukses

1. Bayar QR dari Unit 1 lewat simulator pembayaran sandbox Singapay (dashboard sandbox atau aplikasi simulator yang mereka sediakan; **asumsi**: dokumen QRIS tidak menyebut cara simulasi, tanya Singapay bila tidak ketemu).
2. Harapan di Pay: satu baris `webhook_events_in` `verified=true`, dedupe `qris:{id}:paid`; Pay memanggil status check; payment `paid`; event `payment.paid` terkirim ke langganan webhook keluar uji (Unit 5).
3. **Catat untuk dokumentasi** (menutup ketidakpastian): header apa yang datang, satuan `X-Timestamp`, nilai `status` di body, kunci mana yang cocok (client secret atau HMAC key; cukup catat "client secret" atau "hmac key", bukan nilainya), bentuk `merchant_reff_no`.
4. Jika 401: simpan hanya nama header yang datang (log sudah begitu), cocokkan satuan timestamp dan path endpoint, lalu perbaiki di `signature.ts`.

### Unit 3. Idempotensi webhook

1. Kirim ulang webhook yang sama: dari dashboard Singapay (tombol kirim ulang bila ada), atau tangkap body+header sah dari log permintaan proxy di dev dan kirim ulang dengan `curl` dalam 5 menit (batas replay 300 detik). Tanpa penangkapan, cukup andalkan retry Singapay.
2. Harapan: jawaban 200 `duplicate`; payment tetap `paid`; **tidak** ada event `payment.paid` kedua; `webhook_events_in` tetap satu baris untuk dedupe key itu.
3. Kirim webhook dengan `merchant_reff_no` yang tidak dikenal: 200 dengan `unknown payment` di kolom `error`, tidak ada payment yang berubah.

### Unit 4. Gagal dan kedaluwarsa

1. Buat QRIS baru, `expires_in` **60**, jangan dibayar. Tunggu lewat `expired_at`, lalu `GET /v1/payments/{id}` (atau tunggu pekerjaan pemeriksa Pay): status `expired` setelah status check Singapay mengembalikan `expired`.
2. Buat QRIS lain, lalu coba batalkan: `POST /v1/payments/{id}/cancel`. Harapan: Pay tetap membatalkan secara internal (Singapay `cancel: "none"`), payment `cancelled`, tidak ada panggilan cancel ke Singapay.
3. Status `failed`: tidak ada cara memicunya dari sisi kita. Catat sebagai tidak teruji di sandbox kecuali Singapay menyediakan simulasi gagal. Tes unit `singapay.test.ts` sudah memetakan `failed`.

### Unit 5. Bayar telat

1. Buat langganan webhook keluar uji (`POST /v1/subscriptions`) ke penerima sementara (mis. endpoint di Order dev atau `webhook.site`) untuk mencatat event.
2. Buat QRIS dengan `expires_in` **60**; masa tenggang merchant 180 detik (default). Bayar **setelah** 60 + 180 detik lewat. Karena QR Singapay sendiri kedaluwarsa pada `expired_at`, kemungkinan besar bayar telat tidak bisa dilakukan lewat QR yang sudah mati. Cara menguji yang masuk akal:
   - a. Bayar di detik 70 sampai 230 (di dalam tenggang): harapan payment `paid`, `within_grace: true`.
   - b. Untuk benar-benar telat: set `grace_seconds` merchant uji ke 0 (API admin), bayar tepat setelah `expires_in` tetapi sebelum Singapay menutup QR (QR dibuat dengan `expired_at` = `expires_in`, jadi jendela ini sangat sempit; kalau tidak bisa, catat dan andalkan tes unit `state.test.ts`).
3. Harapan bila telat terjadi: payment `cancelled`, event `payment.auto_cancelled` dengan `reason: late_payment`, satu baris `refunds` berstatus **`pending_manual`**, `automatic=true`, jumlah penuh. Uang kembali **manual**; catat langkah staf (Singapay dashboard).
4. Bayar dua kali pada QR yang sama (kalau sandbox mengizinkan): harapan `duplicate_payment`, refund manual untuk selisih.

### Unit 6. Order terhubung ke Pay (opsional, setelah 0 sampai 5 hijau)

Hanya bila PAY-08b sudah merge. Di Order dev: aktifkan integrasi `servana_pay` untuk satu merchant uji, buat pesanan dengan bayar online QRIS, bayar di simulator, pastikan pesanan jadi `paid` hanya setelah event Pay. Jangan aktifkan di produksi.

## Definition of Done

- [ ] Unit 0 sampai 5 dijalankan dan hasilnya tercatat di #1262 (lulus, gagal, atau "tidak bisa disimulasikan" dengan alasan).
- [ ] Ketidakpastian di bagian Research (kunci, timestamp, status, zona token) terjawab dan dicatat di kode atau `docs/prd/payment-service.md`.
- [ ] Setiap perbaikan kode yang dibutuhkan jadi PR sendiri ke `main`, dengan tes yang gagal tanpa perbaikan.
- [ ] Tidak ada rahasia di log, komentar, atau commit.
- [ ] Owner diberi tahu bahwa refund Singapay QRIS manual.

## Verification

- `cd services/pay && TEST_DATABASE_URL=... npm run check` sebelum dan sesudah perbaikan apa pun.
- Query `webhook_events_in`, `attempts`, `payments`, `refunds` di DB dev setelah tiap unit (hanya DB dev).
- Log Pay: satu baris per webhook, hanya nama header, body sudah disamarkan.

## Rollout

Hanya dev. Tidak ada migrasi baru. Produksi dan DB prod tidak disentuh; ADR-112 menahan Pay jalan di production sampai ada keputusan owner. Rollback: hapus Notif URL di dashboard dan env `SINGAPAY_*` di Coolify dev.

Langkah yang hanya bisa dilakukan owner: mengisi Notif URL di dashboard Singapay (Unit 0.4) dan memastikan IP `5.223.60.108` terdaftar.

## Plan review

Satu pass terhadap kode. Temuan: Notif URL di catatan awal menunjuk ke rute Order; yang benar untuk Servana Pay adalah rute Pay `/v1/webhooks/singapay`. Refund otomatis untuk Singapay QRIS tidak bisa otomatis (tidak ada API); rencana menguji perilaku `pending_manual` yang memang dirancang. Bayar telat sulit diuji murni di sandbox karena QR mati di `expired_at`; rencana mengakui itu dan memakai tes unit sebagai cadangan.
