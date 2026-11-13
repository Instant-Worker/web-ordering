# PRD: Servana Pay, service pembayaran mandiri lintas payment gateway

Status: **rencana, belum ada kode** (10 Nov 2026, issue #1195, ID PAY-00). Peminta: owner. Tidak ada uji pembayaran nyata dalam rencana ini: payment gateway belum disetujui untuk Servana (legalitas masih diurus, aplikasi doit.id berjalan; lihat `docs/ROADMAP.md`).

Desain UI: papan **PAY** di Figcraft https://figcraft.instantserver.dev/ (belum digambar; bagian 12 menyebut frame yang harus ada sebelum UI ditulis).

## 1. Ringkasan

Hari ini pembayaran online hidup di dalam web-ordering: `src/server/payments/` (Midtrans Snap, ADR-034, ADR-074) dan tabel `payments`, `integrations`, `integration_secrets`. Setiap gateway baru berarti kode baru di dalam aplikasi order, dan Counter serta layanan lain tidak bisa memakainya tanpa lewat web-ordering.

Servana Pay memindahkan semua itu ke satu service sendiri:

- Merchant memilih **gateway** mana yang aktif (Xendit, doit.id, Midtrans, berikutnya) dan **jenis pembayaran** apa yang dinyalakan di tiap gateway.
- Service lain (Order, Counter, WhatsApp, nanti yang lain) hanya mengirim **metode dan nominal**, lalu membuat, mengecek, membatalkan, dan me-refund pembayaran **ke Servana Pay**. Mereka tidak pernah memanggil API gateway dan tidak memegang kunci gateway.
- Servana Pay menyimpan semua data (pembayaran, percobaan, refund, event mentah, jejak audit), memanggil gateway sendiri, memverifikasi webhook gateway, dan **mengabari** service lain lewat WebSocket, SSE, dan webhook keluar.

Dana tidak pernah singgah di Servana: tiap merchant memakai akun gateway miliknya sendiri (keputusan 26 Sep 2026: Servana hanya agregator, tidak ada split settlement; biaya platform 2% ditagih bulanan, bukan dipotong dari dana). Servana Pay hanya mengatur dan mencatat. Apakah peran ini butuh izin tambahan dari Bank Indonesia adalah pertanyaan terbuka untuk legal (bagian 18).

## 2. Tujuan dan ukuran

| Tujuan                                                        | Ukuran                                                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Menambah gateway baru tanpa mengubah kode Order atau Counter  | Adapter baru = satu folder + satu daftar kemampuan; 0 berkas di luar service Pay berubah                                        |
| Satu cara membayar untuk semua layanan                        | Order dan Counter memakai API yang sama; 0 pemanggilan langsung ke domain gateway di luar Pay                                   |
| Merchant menyiapkan pembayaran sendiri tanpa bantuan engineer | Waktu dari "pilih gateway" sampai "uji bayar sandbox berhasil" di bawah 10 menit (telemetri Studio, ADR-029)                    |
| Tidak ada pembayaran yang hilang atau ganda                   | Rekonsiliasi harian: 0 pembayaran `pending` yang lewat batas tanpa status akhir; 0 webhook ganda yang menggeser status dua kali |
| Layanan klien tahu status dalam detik                         | Median webhook gateway sampai event diterima klien di bawah 2 detik (ukuran yang harus diuji; angka ini target, bukan hasil)    |

## 3. Persona (simulasi sampai diuji pengguna nyata)

- **Pemilik merchant kecil** (Nostro): ingin "nyalakan QRIS", tidak tahu beda VA dan e-wallet. Butuh pilihan bawaan yang aman dan uji coba satu klik.
- **Manajer/Finance**: butuh daftar pembayaran, status refund, dan angka yang cocok dengan dashboard gateway.
- **Engineer klien** (kita sendiri hari ini, mitra nanti): butuh API kecil, contoh, event yang bisa diputar ulang.
- **Operator Servana**: butuh melihat kesehatan tiap gateway lintas merchant tanpa melihat kunci.
- **Tamu**: tidak berhubungan dengan Pay langsung (keputusan PAY-D9); ia melihat halaman Order.

## 4. Ruang lingkup

Termasuk: abstraksi gateway, katalog metode, pembuatan dan pelacakan pembayaran, refund, webhook masuk, rekonsiliasi, protokol realtime dan webhook keluar, API admin untuk Studio, penyimpanan kunci terenkripsi, migrasi web-ordering.

Tidak termasuk (sekarang):

- Memegang atau menyalurkan dana, split settlement, dompet, saldo (butuh izin BI; lihat backlog di ROADMAP).
- Langganan berulang dan tokenisasi kartu tersimpan (`PAY_AND_SAVE` Xendit, recurring doit.id): ditunda.
- Terminal kartu fisik (Cashlez, Xendit Terminal, EDC ECR): hanya disiapkan tempatnya lewat jenis `terminal` di adapter; riset ada di memori "counter-card-payments-research".
- Pencairan ke merchant (payout/disbursement): urusan gateway dan merchant.
- Penagihan langganan Servana (Silver/Emas): memakai Pay kelak, tapi bukan lingkup rencana ini.

## 5. Keputusan (gaya ADR)

Keputusan arsitektur ini dicatat ringkas sebagai **ADR-112** di `docs/DECISIONS.md`; rincian di sini. Semua masih **usulan** sampai owner menyetujui PR ini.

| ID      | Keputusan                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Alasan                                                                                                                                                                           |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PAY-D1  | Servana Pay adalah service dan repositori sendiri, dengan database PostgreSQL sendiri. Order, Counter, dan layanan lain tidak membaca tabelnya; hanya lewat API.                                                                                                                                                                                                                                                                                                                                                              | Siklus rilis dan keamanan kunci terpisah; surface PCI dan rahasia tetap kecil.                                                                                                   |
| PAY-D2  | Merchant memakai akun gateway miliknya; kunci disimpan di Pay, dienkripsi, tidak pernah dikirim ke klien. Servana tidak memegang dana.                                                                                                                                                                                                                                                                                                                                                                                        | Keputusan 26 Sep 2026; menghindari status penampung dana.                                                                                                                        |
| PAY-D3  | Satu kontrak adapter berbasis **kemampuan** (capability), bukan satu antarmuka yang dipaksakan sama. Pay menolak operasi yang tidak didukung adapter sebelum menghubungi gateway.                                                                                                                                                                                                                                                                                                                                             | Gateway berbeda nyata (doit.id tak punya pembatalan, Midtrans tak bisa refund VA).                                                                                               |
| PAY-D4  | Metode memakai **kode metode Servana** yang ternormalisasi (`qris`, `va_bca`, `ewallet_gopay`, `retail_alfamart`, `card`, `cashier`), dipetakan adapter ke kode gateway.                                                                                                                                                                                                                                                                                                                                                      | Klien tidak perlu tahu kode gateway.                                                                                                                                             |
| PAY-D5  | `payment` (niat membayar nominal tertentu untuk satu referensi klien) dipisah dari `attempt` (satu muatan ke satu gateway). Ganti metode atau gateway membuat attempt baru; satu payment hanya boleh punya satu attempt yang berhasil.                                                                                                                                                                                                                                                                                        | Gagal/kedaluwarsa tidak menghapus riwayat; pembayaran telat dan ganda bisa dikenali.                                                                                             |
| PAY-D6  | Status dibawa **hanya** dari webhook yang lolos verifikasi atau dari pengecekan status server ke server. Callback browser tidak pernah dipercaya. Webhook yang ambigu atau tanpa tanda tangan kuat (Xendit) selalu diikuti pengecekan status.                                                                                                                                                                                                                                                                                 | CLAUDE.md dan ADR-034 sudah mewajibkan; berlaku untuk semua gateway.                                                                                                             |
| PAY-D7  | Uang adalah integer rupiah (`bigint`, `currency` kolom terpisah). Konversi ke format gateway hanya di dalam adapter.                                                                                                                                                                                                                                                                                                                                                                                                          | CLAUDE.md.                                                                                                                                                                       |
| PAY-D8  | Antar-service memakai kredensial klien (client id + secret) yang ditukar menjadi token JWT berumur pendek dan dibatasi ke merchant tertentu. Setiap `POST` wajib `Idempotency-Key`.                                                                                                                                                                                                                                                                                                                                           | Meniru pola yang sudah terbukti (doit.id wajib `Idempotency-Key`; Midtrans `refund_key`).                                                                                        |
| PAY-D9  | Tamu (browser) tidak terhubung ke Pay. Order menerima event lewat koneksi server ke server lalu meneruskan ke halaman tamu.                                                                                                                                                                                                                                                                                                                                                                                                   | Tidak membuka permukaan serangan publik; Pay tak perlu tahu sesi tamu.                                                                                                           |
| PAY-D10 | Realtime: **event log** berurut dengan kursor (`seq`) per tenant adalah satu-satunya sumber; WebSocket, SSE, dan webhook keluar hanyalah tiga cara membaca log itu. Pengiriman minimal sekali (at-least-once); klien menghapus duplikat dengan `event_id`.                                                                                                                                                                                                                                                                    | Satu model mudah diuji dan diputar ulang.                                                                                                                                        |
| PAY-D11 | Stack: TypeScript strict, Node 22, PostgreSQL, Kysely (ADR-008), antrean di PostgreSQL (pg-boss) tanpa Redis di awal, HTTP dengan Hono atau Fastify (pilih di PAY-01 dengan pembanding singkat), WebSocket dengan `ws`.                                                                                                                                                                                                                                                                                                       | Satu bahasa dengan tim; sedikit komponen untuk dioperasikan di Coolify.                                                                                                          |
| PAY-D12 | Studio tetap satu-satunya antarmuka merchant. Pay menyediakan API admin; layar "Pembayaran" di Studio memanggilnya. Tidak ada portal merchant kedua.                                                                                                                                                                                                                                                                                                                                                                          | Merchant tidak perlu akun baru.                                                                                                                                                  |
| PAY-D13 | Pay menyimpan ID dan status; **Order tetap pemilik pesanan**. Pay tidak tahu isi keranjang selain `reference` dan deskripsi pendek.                                                                                                                                                                                                                                                                                                                                                                                           | Batas domain jelas; PII minimal (UU PDP).                                                                                                                                        |
| PAY-D14 | **Bayar telat = batal otomatis + refund + alasan** (owner, 11 Nov 2026). Bila pembayaran tidak terkonfirmasi dalam batas waktu ditambah masa tenggang 3 menit (bagian 8.4) lalu konfirmasinya datang terlambat, Pay membatalkan payment secara otomatis, mengembalikan dana lewat refund otomatis, dan mengirim event `payment.auto_cancelled` yang memuat **alasan**. Klien tidak bisa menerima pembayaran telat.                                                                                                            | Order sudah dibatalkan atau kedaluwarsa dan stok sudah dilepas; menerima uang telat membuat order hidup lagi tanpa kendali. Alasan jelas supaya staf dan tamu tahu kenapa batal. |
| PAY-D15 | **Akuntansi dan komisi digabung di Studio sebagai modul Keuangan**, bukan service baru; batas dijaga (hanya lewat API/event Pay, tabel `acct_`, tanpa kueri silang) supaya bisa dipisah nanti. Izin keuangan `finance.*` terpisah, dikecualikan dari jalan pintas admin platform, hanya untuk owner dan staf akunting. Komisi dinamis per kesepakatan (owner menyebut 5% sampai 10%; angka belum pasti, sama dengan biaya transaksi 2%) dalam basis poin integer, tidak berlaku mundur, ditagih bulanan, tanpa memotong dana. | Studio sudah punya RBAC, audit, dan cakupan toko; keuangan butuh pemisahan akses, bukan pemisahan sistem, saat ini.                                                              |

## 6. Abstraksi adapter dan matriks kemampuan

### 6.1 Kontrak adapter

Dibuat dari `PaymentProvider` yang sudah ada (`src/lib/integrations/payment-provider.ts`, ADR-034 dan ADR-074), diperluas supaya tiap gateway menyatakan apa yang bisa dilakukannya.

```ts
interface ProviderAdapter {
  readonly id: "midtrans" | "xendit" | "doit" | string;
  capabilities(cfg: ProviderConfig): ProviderCapabilities; // metode, batas, fitur
  createCharge(i: ChargeInput): Promise<ChargeResult>; // satu attempt
  getCharge(ref: ProviderRef): Promise<ChargeSnapshot>; // cek status ke gateway
  cancelCharge?(ref: ProviderRef): Promise<CancelResult>; // hanya bila cap.cancel
  refund?(i: RefundInput): Promise<RefundResult>; // hanya bila cap.refund
  getRefund?(ref: RefundRef): Promise<RefundSnapshot>;
  parseWebhook(req: RawRequest, cfg): VerifiedEvent | Rejected; // verifikasi tanda tangan
  listCharges?(q: ListQuery): AsyncIterable<ChargeSnapshot>; // untuk rekonsiliasi
}

type ProviderCapabilities = {
  methods: MethodCap[]; // kode metode Servana yang bisa dilayani + batas nominal
  cancel: "api" | "expire_only" | "none";
  refund: {
    full: boolean;
    partial: boolean;
    window?: string;
    unsupportedMethods: string[];
  };
  webhookAuth: "hmac" | "shared_token" | "signature_key_hash";
  statusPoll: boolean;
  idempotency: "header" | "reference" | "none"; // bagaimana Pay mencegah ganda ke gateway
  lateSettlement: boolean; // bisa menerima bayar setelah expired
};
```

`ChargeResult` selalu mengembalikan **instruksi pembayaran yang ternormalisasi** supaya klien merender tanpa tahu gateway:

```ts
type PaymentInstruction =
  | { kind: "qr_string"; value: string; expiresAt?: string }
  | { kind: "va_number"; bank: string; number: string; expiresAt: string }
  | { kind: "redirect_url"; url: string } // Snap redirect, hosted page
  | { kind: "snap_token"; token: string; clientKey: string } // khusus Midtrans Snap
  | { kind: "deeplink"; url: string }
  | { kind: "payment_code"; code: string; outlet: string; expiresAt: string }
  | { kind: "cashier" }; // bayar di kasir, tanpa gateway
```

`PaymentProvider` yang sudah ada dipertahankan sebagai bentuk awal: `createCheckout` menjadi `createCharge`, `getStatus` menjadi `getCharge`, `cancel` dan `refund` sama. Kode di `src/server/payments/midtrans/` dipindah hampir apa adanya ke adapter Midtrans Pay (itu aset terbesar kita).

### 6.2 Matriks kemampuan (dari dokumentasi resmi, dibaca 10 Nov 2026)

Sumber: docs.midtrans.com, docs.xendit.co, doit.id/docs. Sel bertanda **(?)** belum dikonfirmasi dari dokumentasi dan harus diuji di sandbox atau ditanyakan ke gateway sebelum diandalkan.

| Kemampuan                       | Midtrans                                                                                | Xendit                                                                                | doit.id                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| API pembuatan                   | Snap (token/redirect) atau Core API (`/v2/charge`)                                      | Payment Requests v3 (`POST /v3/payment_requests`, header `api-version: 2024-11-11`)   | `POST /v1/payments`                                                                     |
| Auth                            | HTTP Basic, server key                                                                  | HTTP Basic, secret key                                                                | `Authorization: Bearer pb_live_…` / `pb_test_…`                                         |
| QRIS                            | Ya (Core API `qris`; QRIS via GoPay/ShopeePay)                                          | Ya (`QRIS`)                                                                           | Ya (`rail=qris`, QR dinamis ±10 menit)                                                  |
| Virtual account                 | Ya (bank transfer: BCA, BNI, BRI, Permata, Mandiri bill)                                | Ya (BCA, BNI, BRI, BSI, Mandiri, Permata, dll.)                                       | Ya (BNI, BSI, Mandiri; BCA VA belum tersedia)                                           |
| E-wallet                        | GoPay, ShopeePay, DANA, OVO                                                             | OVO, DANA, ShopeePay, GoPay, LinkAja                                                  | Tidak ada                                                                               |
| Kartu                           | Ya (3DS)                                                                                | Ya (3DS2)                                                                             | Tidak ada                                                                               |
| Gerai ritel                     | Alfamart, Indomaret                                                                     | Alfamart, Indomaret                                                                   | Tidak ada                                                                               |
| Pay later                       | Akulaku, Kredivo                                                                        | **(?)**                                                                               | Tidak ada                                                                               |
| Transfer bank kode unik         | Tidak                                                                                   | Tidak                                                                                 | Ya (`rail=transfer`, butuh langganan Mutasi Rekening)                                   |
| Batas waktu bayar               | Beda per metode (halaman "Default Expiry Time")                                         | `expires_at` di `channel_properties` untuk sebagian kanal; belum ada kedaluwarsa umum | `expires_in` (detik, min 60; bawaan QRIS 3600, VA 86400)                                |
| Cek status                      | `GET /v2/{order_id}/status`                                                             | Ambil payment request / payment                                                       | `GET /v1/payments/{id}`, `?reference=`                                                  |
| Batalkan                        | Ya: cancel (pending/capture), expire sesi Snap                                          | Ya: batalkan payment request **(?)**                                                  | **Tidak ada** endpoint batal; hanya mode kompat Xendit `invoices/{id}/expire`           |
| Refund                          | Ya, lihat 6.3                                                                           | Ya, `POST /v3/refunds`                                                                | Ya, `POST /v1/payments/{id}/refunds`, hanya status `paid`                               |
| Refund parsial                  | Per metode (OVO hanya penuh)                                                            | Bergantung kanal (`PARTIAL_REFUND_NOT_SUPPORTED`)                                     | Ya, boleh berulang sampai total sama                                                    |
| Webhook                         | HTTP notification                                                                       | `payment.capture`, `payment.authorization`, `payment.failure`, refund                 | `payment.paid`, `payment.expired`, `refund.succeeded`, `refund.failed`, dll.            |
| Verifikasi webhook              | `signature_key` = SHA512(`order_id`+`status_code`+`gross_amount`+server key)            | Header `x-callback-token` (token statis dari dashboard)                               | Header `PayBridge-Signature: t=…,v1=…`; `v1` = HMAC-SHA256(`t.` + body, signing secret) |
| Retry webhook                   | Maks 5 kali, ±2, 10, 30, 90, 210 menit; respons 2xx menghentikan; batas tunggu 15 detik | Maks 6 kali; bisa picu ulang dari dashboard                                           | 1m, 5m, 15m, 1j, 3j, 6j, 12j, 24j lalu dead-letter yang bisa diputar ulang              |
| Idempotensi ke gateway          | `order_id` unik; `refund_key`                                                           | `reference_id` (kartu wajib unik); header idempotency **(?)**                         | Header `Idempotency-Key` wajib di tiap POST                                             |
| Bayar telat setelah expired     | Ada (settlement tertunda; sudah ditangani ADR-074)                                      | **(?)**                                                                               | Ya: `expired` → `paid` dengan flag `bayar_telat`, webhook tetap dikirim                 |
| Biaya terlihat di respons       | Tidak                                                                                   | **(?)**                                                                               | Ya: `fee_amount`, `total_amount`                                                        |
| Daftar transaksi (rekonsiliasi) | Laporan di dashboard; API status per transaksi                                          | List payments **(?)**                                                                 | `GET /v1/payments?status=&limit=`                                                       |
| Batas laju                      | **(?)**                                                                                 | **(?)**                                                                               | 120 permintaan/menit/kunci                                                              |
| Sandbox                         | Ya (Core API aktif bawaan; produksi perlu persetujuan)                                  | Ya                                                                                    | Ya, ada simulasi pembayaran                                                             |

Pelajaran untuk desain:

1. **Pembatalan tidak universal.** doit.id tidak punya batal. Maka `cancel` di API Pay berarti "Pay berhenti menunggu": Pay menandai `cancelled` dan, bila gateway tidak bisa dibatalkan, tetap mengawasi attempt sampai kedaluwarsa. Bila bayar telat tiba, Pay membatalkan otomatis dan me-refund (PAY-D14, bagian 7.1).
2. **Verifikasi webhook tidak sekuat itu di semua gateway.** Token statis Xendit tidak mengikat isi pesan. Karena itu Pay **selalu** mengambil status dari gateway sebelum memindah status ke `paid` untuk gateway dengan `webhookAuth = shared_token`.
3. **Refund terbatas per metode**, jadi Pay perlu jalur refund manual yang tercatat (bagian 10).

## 7. Model data

Semua tabel punya `merchant_id` dan, bila relevan, `store_id`; setiap kueri dibatasi `merchant_id` (CLAUDE.md). Migrasi di `db/migrations`, Kysely. Uang `bigint` rupiah. Kunci utama `uuid` (v7 supaya berurut).

| Tabel                 | Isi utama                                                                                                                                                                                                                                                                                                                                                                                                    | Aturan penting                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `clients`             | layanan klien (`order`, `counter`, …): id, nama, hash secret, status                                                                                                                                                                                                                                                                                                                                         | secret hanya ditampilkan sekali                                                                                                    |
| `client_grants`       | `client_id`, `merchant_id`                                                                                                                                                                                                                                                                                                                                                                                   | klien hanya melihat merchant yang diberikan                                                                                        |
| `merchants`           | cermin ringan `merchant_id` dari Order/Studio (id, slug, nama)                                                                                                                                                                                                                                                                                                                                               | sumber kebenaran tetap di Studio                                                                                                   |
| `provider_configs`    | `merchant_id`, `provider`, `environment` (`sandbox`/`live`), `status`, `config` (jsonb tak rahasia), `secret_ref`, `webhook_secret_ref`, `verified_at`                                                                                                                                                                                                                                                       | unik (`merchant_id`, `provider`, `environment`); kunci tidak pernah dikembalikan API                                               |
| `provider_secrets`    | ciphertext, `dek_id`, `key_version`, `created_at`                                                                                                                                                                                                                                                                                                                                                            | amplop enkripsi (bagian 13)                                                                                                        |
| `enabled_methods`     | `merchant_id`, `store_id` (null = semua), `provider_config_id`, `method` (kode Servana), `enabled`, `priority`, `min_amount`, `max_amount`, `fee_payer`                                                                                                                                                                                                                                                      | satu metode hanya aktif di satu gateway per toko pada satu waktu, kecuali ada `priority` untuk cadangan                            |
| `payments`            | `id`, `merchant_id`, `store_id`, `client_id`, `reference` (ID klien, mis. id order), `amount`, `currency`, `method` terpilih, `status`, `version`, `livemode`, `description`, `metadata` (jsonb, dibatasi), `paid_at`, `expires_at`, `cancelled_at`, `cancel_reason` (kode, bagian 7.1), `cancelled_by` (`system`/`client`/`staff`), `cancel_detail` (jsonb: nominal dan waktu bayar telat, attempt terkait) | unik (`client_id`, `reference`, `purpose`); satu payment aktif per referensi                                                       |
| `attempts`            | `id`, `payment_id`, `provider_config_id`, `provider`, `provider_ref` (id/ order id gateway), `method`, `status`, `instruction` (jsonb), `provider_fee`, `request_hash`, `failure_code`, `created_at`                                                                                                                                                                                                         | unik (`provider_config_id`, `provider_ref`); `provider_ref` dibuat Pay dan tidak pernah dipakai ulang (aturan Midtrans `order_id`) |
| `refunds`             | `id`, `payment_id`, `attempt_id`, `amount`, `reason`, `status`, `provider_refund_ref`, `mode` (`provider`/`manual`), `automatic` (bool; "mode = auto" di bagian 7.1 berarti `automatic = true`), `idempotency_key`, `requested_by`, `failure_code`                                                                                                                                                                                                                                       | jumlah kumulatif tidak boleh melebihi nominal yang dibayar                                                                         |
| `webhook_events_in`   | `id`, `provider`, `provider_config_id`, `dedupe_key`, `headers_redacted`, `body_redacted`, `verified` (bool), `error`, `received_at`, `processed_at`                                                                                                                                                                                                                                                         | unik (`provider`, `dedupe_key`); mentah disimpan untuk audit, rahasia dihapus                                                      |
| `events`              | `seq` (bigint, urutan per tenant), `event_id` (uuid), `merchant_id`, `payment_id`, `type`, `payment_version`, `data` (jsonb), `created_at`                                                                                                                                                                                                                                                                   | tulis di transaksi yang sama dengan perubahan status (outbox)                                                                      |
| `subscriptions_out`   | `client_id`, `url`, `signing_secret_ref`, `event_types`, `status`                                                                                                                                                                                                                                                                                                                                            | kunci tanda tangan berbeda per klien                                                                                               |
| `deliveries_out`      | `event_id`, `subscription_id`, `attempt`, `status`, `next_attempt_at`, `response_code`                                                                                                                                                                                                                                                                                                                       | jadwal retry (bagian 11.4)                                                                                                         |
| `idempotency_keys`    | `client_id`, `key`, `request_hash`, `response`, `created_at`                                                                                                                                                                                                                                                                                                                                                 | simpan 7 hari; kunci sama + isi beda = 422                                                                                         |
| `ledger_entries`      | `payment_id`, `entry_type` (`charge`, `fee`, `refund`, `adjustment`), `amount`, `source` (`webhook`, `status_check`, `manual`), `ref`                                                                                                                                                                                                                                                                        | hanya tambah, tidak ubah; dasar rekonsiliasi                                                                                       |
| `audit_log`           | siapa, apa, kapan, objek (ganti kunci, aktifkan metode, refund manual)                                                                                                                                                                                                                                                                                                                                       | hanya tambah                                                                                                                       |
| `reconciliation_runs` | `merchant_id`, `provider_config_id`, rentang, jumlah dicek, jumlah selisih, hasil                                                                                                                                                                                                                                                                                                                            |                                                                                                                                    |

### 7.1 State machine

Status `payment` (diturunkan dari attempt terbaru dan refund):

```
                 ┌──────────────→ cancelled
                 │ (cancel)
created ─→ pending ─┬─→ paid ─┬─→ partially_refunded ─→ refunded
                    │         └─→ refunded
                    ├─→ failed        (semua attempt gagal; boleh attempt baru
                    └─→ expired        selama payment belum kedaluwarsa)
expired/cancelled ─(konfirmasi bayar tiba telat)─→ cancelled (cancel_reason = late_payment)
                                                   + refund otomatis + event payment.auto_cancelled
```

Aturan:

- `payment` baru: `created` lalu `pending` begitu attempt pertama dibuat. Attempt baru boleh dibuat selama payment `pending`/`failed` dan belum lewat `expires_at`; attempt lama yang masih terbuka dibatalkan atau dibiarkan kedaluwarsa (bergantung kemampuan gateway).
- Final: `paid` (hanya bergeser ke `*refunded`), `refunded`, `cancelled`, `expired`. Pembayaran yang dikonfirmasi gateway **setelah `accept_until`** (`expires_at` + masa tenggang 3 menit, bagian 8.4), atau setelah payment `cancelled`/`expired`, **tidak pernah menjadi `paid`** (PAY-D14), kecuali gateway menyertakan jam bayar tepercaya yang jatuh **sebelum** `expires_at`: pembayaran itu tetap diterima walau kabarnya tiba setelah `accept_until` (aturan lengkap di bagian 8.4). Dalam satu transaksi Pay: (1) mencatat uang masuk di `ledger_entries` (`entry_type = charge`, `source` webhook/status_check), (2) mengisi `cancel_reason = late_payment` dan `cancelled_by = system` (payment `expired` menjadi `cancelled`, `expired_at` tetap tersimpan), (3) membuat refund otomatis penuh (`mode = auto`, `reason = late_payment`, kunci idempotensi dari id attempt), dan (4) menulis event `payment.auto_cancelled`. Bila gateway tidak bisa me-refund metode itu (bagian 10), refund jatuh ke `pending_manual` dan tampil di Studio. Pay tidak menunggu keputusan klien.
- **Alasan batal** (`cancel_reason`, kode tetap; teks tampil dibuat dari kode, bukan teks bebas):
  - `expired_unpaid`: tidak dibayar dalam batas waktu (menjadi status `expired`, bukan `cancelled`; alasannya tetap dicatat dan dikirim di event `payment.expired`);
  - `late_payment`: konfirmasi datang setelah `accept_until` (tanpa jam bayar tepercaya sebelum `expires_at`) atau setelah batal;
  - `duplicate_payment`: dibayar dua kali (lewat dua attempt/instrumen); yang kedua di-refund otomatis;
  - `underpaid`: nominal yang diterima **kurang** dari nominal payment (pembayaran sebagian); payment tidak menjadi `paid`, uang yang masuk di-refund otomatis dan ditandai agar staf memeriksa. **Kelebihan bayar** (VA dan gerai ritel bisa membayar lebih) bukan alasan batal: payment menjadi `paid` sebesar nominalnya dan kelebihan dicatat di `ledger_entries` sebagai `overpaid` untuk di-refund atau ditinjau (penanda, bukan tambahan uang: entri `charge` sudah memuat semua yang masuk, jadi laporan tidak boleh menjumlahkan `overpaid` ke uang masuk) (aturan ini diambil dari `isUnderpaid` di repo UMKMall, bagian 19.7);
  - `client_cancelled`: klien memanggil batal (mis. order dibatalkan kasir);
  - `staff_cancelled`: staf di Studio;
  - `provider_cancelled`: gateway membatalkan sendiri (mis. ditolak, kartu `deny`/`fraud`);
  - `replaced_by_other_attempt`: diganti metode lain dan attempt lama tidak dipakai.
    Yang memicu refund otomatis: `late_payment`, `duplicate_payment`, `underpaid` (hanya bila uang sudah masuk).
- **Isi event `payment.auto_cancelled`:** `reason` (kode), `reason_text` (kalimat tampil dalam bahasa Indonesia, mis. "Pembayaran masuk pukul 19.42, setelah batas waktu pukul 19.30, jadi dibatalkan otomatis dan dananya dikembalikan"), `expires_at`, `paid_at`, `amount`, `refund_id`, `refund_status`. Klien menampilkan `reason_text` ke staf dan tamu.
- Status attempt: `created`, `requires_action`, `pending`, `succeeded`, `failed`, `expired`, `cancelled`. Pemetaan gateway ke status ini ada di tabel adapter dan diuji dengan fixture (kasus: kartu `capture` + `fraud_status` selain `accept` = `requires_review`, bukan `paid`).
- Setiap pergeseran menaikkan `payments.version` dan menulis satu baris `events` di transaksi yang sama. Pergeseran mundur (mis. `succeeded` ke `pending`) ditolak dan dilaporkan.
- Kunci konkurensi: advisory lock `payment:<id>` lalu baris payment lalu attempts (sama polanya dengan `order:<id>` hari ini).
- `requires_review` (kartu, fraud) tampil ke klien sebagai `pending` dengan `substatus = review`, bukan `paid`.

## 8. API publik untuk service klien

Dasar: REST JSON, `https://pay.<domain>/v1`, OpenAPI 3.1 sebagai kontrak, dari sana dibuat klien TypeScript yang dipakai Order dan Counter.

### 8.1 Autentikasi dan tenant

- Klien menukar `client_id` + `client_secret` di `POST /v1/auth/token` dengan JWT (ES256, umur 10 menit, klaim `client`, `merchants[]`, `scope`). Kunci publik di `/.well-known/jwks.json` untuk rotasi.
- Setiap permintaan menyebut `merchant_id` (di path/badan); Pay menolak merchant di luar `client_grants`.
- Pilihan lain (mTLS, kunci API statis) dikaji di PAY-01; usulan di atas dipilih karena rotasi mudah dan token yang bocor cepat mati.
- Admin (Studio) memakai scope `admin` dengan token yang diterbitkan Studio atas nama staf yang punya izin `integration.manage` (nama izin yang sudah ada); `staff_id` ikut ke `audit_log`.

### 8.2 Titik akhir

| Metode dan jalur                                                                                             | Fungsi                                         | Catatan                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/merchants/{m}/methods?store_id=&amount=`                                                            | metode yang aktif dan layak untuk nominal itu  | memakai `enabled_methods`; mengembalikan biaya bila gateway memberi tahu                                                                                         |
| `POST /v1/payments`                                                                                          | buat payment + attempt pertama                 | `Idempotency-Key` wajib; badan: `merchant_id`, `store_id`, `reference`, `amount`, `method`, `expires_in`, `description`, `customer?`, `metadata?`, `return_url?` |
| `GET /v1/payments/{id}`                                                                                      | status terkini + instruksi pembayaran + refund | `?refresh=true` memaksa cek ke gateway (dibatasi laju)                                                                                                           |
| `GET /v1/payments?merchant_id=&reference=&status=&updated_since=&cursor=`                                    | daftar                                         | dasar rekonsiliasi di klien                                                                                                                                      |
| `POST /v1/payments/{id}/attempts`                                                                            | ganti metode (attempt baru)                    | payment harus `pending`/`failed`                                                                                                                                 |
| `POST /v1/payments/{id}/cancel`                                                                              | batal                                          | menjawab `cancelled` atau `cancelling` bila menunggu gateway                                                                                                     |
| `POST /v1/payments/{id}/refunds`                                                                             | refund penuh/parsial                           | `amount` opsional (penuh bila kosong); `reason` wajib; `Idempotency-Key` wajib                                                                                   |
| `GET /v1/payments/{id}/refunds` dan `/v1/refunds/{id}`                                                       | status refund                                  |                                                                                                                                                                  |
| `POST /v1/payments/{id}/confirm-cashier`                                                                     | catat bayar di kasir (tunai/EDC)               | hanya untuk metode `cashier`; klien Counter                                                                                                                      |
| `GET /v1/events?after=<seq>&limit=`                                                                          | membaca log event                              | dasar replay                                                                                                                                                     |
| `GET /v1/stream` (SSE) dan `wss://…/v1/stream`                                                               | realtime                                       | bagian 11                                                                                                                                                        |
| `POST /v1/subscriptions`, `GET`, `DELETE`                                                                    | daftar webhook keluar                          |                                                                                                                                                                  |
| Webhook masuk gateway: `POST /hooks/{provider}/{provider_config_id}`                                         | untuk gateway                                  | tanpa token klien; diverifikasi per adapter                                                                                                                      |
| Admin: `PUT /v1/admin/merchants/{m}/providers/{p}`, `POST …/verify`, `PUT …/methods`, `GET /v1/admin/health` | setup Studio                                   | bagian 12                                                                                                                                                        |

### 8.3 Aturan umum

- **Idempotensi.** `POST` yang membuat sesuatu butuh `Idempotency-Key` (1–128 karakter). Kunci sama + isi sama = jawaban pertama (HTTP 200, bukan 201), kunci sama + isi beda = 422. Pay lalu mengubah kunci itu menjadi kunci gateway (header `Idempotency-Key` doit.id, `refund_key` Midtrans, `reference_id` Xendit) sehingga percobaan ulang di dalam Pay tidak menggandakan transaksi di gateway.
- **Versi.** Jalur `/v1`; kolom tambahan boleh muncul tanpa naik versi; klien harus mengabaikan kolom asing.
- **Galat.** Badan `{ "error": { "code", "message", "param?", "request_id" } }`; kode stabil seperti `method_not_enabled`, `amount_out_of_range`, `provider_unavailable`, `refund_not_supported`, `refund_exceeds_paid`, `payment_not_cancellable`.
- **Batas laju.** Per klien dan per merchant, dengan `Retry-After` (meniru 429 doit.id).
- **Mode uji.** `livemode` mengikuti `provider_configs.environment`; payment sandbox tidak pernah tampil di daftar live dan sebaliknya.
- **Waktu dan uang.** ISO 8601 UTC; `amount` integer rupiah.
- **Ketahanan Order.** Bila Pay tidak terjangkau, Order tidak membuat payment lain secara diam-diam; ia menampilkan "bayar di kasir" bila toko mengizinkannya (perilaku yang sudah ada).

### 8.4 Batas waktu dan masa tenggang (owner, 11 Nov 2026)

- **Siapa menentukan.** Order menentukan batas waktu dari konfigurasi toko (15 menit untuk bayar online, keputusan 26 Sep 2026) dan mengirimnya sebagai `expires_in` saat membuat payment. Klien yang tidak mengirimnya memakai bawaan merchant di Studio. Pay memperpendek atau menolak (`expires_in_out_of_range`) bila melewati batas gateway dan metode, misalnya QR dinamis doit.id sekitar 10 menit.
- **Dua waktu di payment.** `expires_at` adalah batas yang dilihat tamu dan klien. `accept_until` = `expires_at` + **masa tenggang 3 menit** (bawaan; disimpan per merchant di Studio supaya bisa diubah tanpa deploy). Hanya Pay yang memutuskan dari jam server; jam gateway hanya menjadi bukti.
- **Aturan terima.** Pembayaran yang dikonfirmasi gateway **sampai `accept_until`** diterima dan menjadi `paid`, walau lewat `expires_at`. Tanda `within_grace = true` dikirim di event `payment.paid` supaya klien tahu. Bila gateway menyertakan jam bayar yang tepercaya dan jam itu **sebelum** `expires_at`, pembayaran tetap diterima walaupun kabarnya baru tiba setelah `accept_until` (tamu tidak salah). Yang dikonfirmasi setelah itu dibatalkan otomatis (`late_payment`) dan di-refund (PAY-D14).
- **Ke gateway.** Pay meminta gateway kedaluwarsa pada `accept_until`, bukan `expires_at`, kalau tidak gateway sendiri menolak pembayaran yang masuk di masa tenggang. Tamu tetap melihat `expires_at`.
- **Status.** Antara `expires_at` dan `accept_until` payment masih `pending` dengan `substatus = grace` dan menjadi `expired` pada `accept_until`. Klien harus **menunggu event** `payment.expired` atau `payment.auto_cancelled`, bukan menutup order dari timernya sendiri; Order yang menutup order tepat di `expires_at` akan menolak pembayaran yang seharusnya diterima.

## 9. Konfirmasi pembayaran

Tiga lapis, urut dari yang utama:

1. **Webhook masuk.** `POST /hooks/{provider}/{config_id}` membaca badan mentah (byte asli), menjalankan `adapter.parseWebhook`:
   - Midtrans: hitung SHA512(`order_id`+`status_code`+`gross_amount`+server key), bandingkan dengan `signature_key` memakai perbandingan waktu-konstan.
   - doit.id: HMAC-SHA256 atas `t + "." + body` dengan signing secret; periksa `t` tidak lebih tua dari 5 menit (cegah replay; angka ini keputusan kita, bukan dari dokumentasi).
   - Xendit: bandingkan `x-callback-token` dengan token merchant (waktu-konstan), lalu **wajib** ambil status dari API sebelum percaya.
   - Tanpa tanda tangan sah: balas 401 dan jangan simpan (seperti route Midtrans hari ini).
2. **Dedupe dan simpan.** Simpan mentah (rahasia dihapus) dengan `dedupe_key` (Midtrans: `transaction_id`+`transaction_status`+`status_code`; Xendit: `payment_id` + event + status; doit.id: `id` event). Duplikat dijawab 200 tanpa memproses ulang dan tidak dihitung ke batas laju (sama dengan aturan Midtrans hari ini).
3. **Verifikasi dan terapkan.** Cocokkan `provider_ref` ke satu attempt, bandingkan nominal (`gross_amount` Midtrans / `request_amount` Xendit / `amount` doit.id) dengan attempt, status memenuhi kebijakan final, id transaksi belum dipakai payment lain, dan `fraud_status` bila ada. Cocok: satu transaksi database menggeser attempt dan payment, menulis `ledger_entries` dan satu baris `events`. Tidak cocok: balas 500 supaya gateway mengirim ulang, simpan `error = status_mismatch`, laporkan sekali (perilaku yang sudah ada).
4. **Balas cepat.** Jawab 2xx lebih dulu setelah langkah 1–2 dan kerjakan penerapan dari antrean bila lama; Midtrans menunggu maksimal 15 detik dan menyarankan balasan di bawah 5 detik.

**Cadangan: polling dan rekonsiliasi.**

- Setiap attempt `pending` dicek ke gateway pada selang yang bertambah (mis. 30 detik, 2, 5, 15 menit, lalu tiap 15 menit sampai `expires_at` + 2 jam untuk menangkap bayar telat, yang lalu dibatalkan otomatis dan di-refund). Jika `getCharge` melaporkan status akhir, diterapkan lewat jalur yang sama dengan webhook, bertanda `source = status_check`.
- Rekonsiliasi harian per `provider_config`: ambil transaksi sehari terakhir lewat `listCharges` (doit.id punya daftar; gateway lain lewat laporan/cek per transaksi **(?)**), bandingkan dengan `payments`, tulis `reconciliation_runs`, dan kirim selisih ke Sentry serta ke Studio. Rekonsiliasi **penyelesaian dana (settlement)** dengan laporan bank tetap memakai fitur rekonsiliasi QRIS yang ada (ADR-089); Pay hanya menyediakan datanya.
- Tidak ada status `paid` dari callback browser atau `return_url` (aturan CLAUDE.md).

## 10. Refund

Alur: `POST /v1/payments/{id}/refunds` → Pay memeriksa kemampuan (`capabilities.refund`, jendela waktu, metode) → buat baris `refunds` (`pending`) dengan `Idempotency-Key` → adapter memanggil gateway → hasil gateway menjadi `succeeded`, `failed`, atau tetap `pending` sampai webhook refund.

Perbedaan yang ditangani adapter:

|                     | Midtrans                                                                                                                               | Xendit                                                                            | doit.id                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------ |
| Panggilan           | `POST /v2/{order_id}/refund` (juga `…/refund/online/direct`; langsung hanya untuk `settlement`; selain itu pakai cancel)               | `POST /v3/refunds` (`payment_id` = id `py-…`, `reference_id` unik, `reason` enum) | `POST /v1/payments/{id}/refunds`           |
| Idempotensi         | `refund_key`; ulang dengan kunci sama hanya dalam 7 hari; kunci terpakai = 406                                                         | `reference_id` baru tiap refund; duplikat = 409; perilaku ulang **(?)**           | `Idempotency-Key`                          |
| Penuh/parsial       | Penuh dan parsial, kecuali OVO hanya penuh                                                                                             | Parsial tergantung kanal                                                          | Parsial berulang sampai total sama         |
| Status              | 200 disetujui bank, 202 ditolak bank; notifikasi `refund`/`partial_refund`, dua kali (tanpa dan dengan `bank_confirmed_at`)            | `PENDING`, `SUCCEEDED`, `FAILED`; webhook `refund.succeeded`/`refund.failed`      | webhook `refund.succeeded`/`refund.failed` |
| Tidak bisa direfund | Transfer bank/VA, Alfamart, Indomaret, QRIS ShopeePay off-us (BCA/BNI/BRI)                                                             | `REFUND_NOT_SUPPORTED` per kanal                                                  | hanya `paid`                               |
| Jendela dan lama    | GoPay 45 hari (sejak settlement), kartu 6 bulan, ShopeePay 365 hari, OVO 7 hari; lama masuk dana dari 1x24 jam sampai 15–20 hari kerja | jendela per kanal                                                                 | **(?)**                                    |

Aturan Pay:

1. Refund tidak pernah dianggap selesai dari jawaban sinkron saja. Status `succeeded` datang dari jawaban akhir gateway atau webhook refund; Midtrans memakai notifikasi kedua (`bank_confirmed_at`) sebagai konfirmasi bank, dan Pay menyimpan keduanya (`submitted`, `bank_confirmed`).
2. Status refund: `pending` → `succeeded` | `failed`; `failed` menyimpan `failure_code` dan tidak mengubah nominal yang tersisa.
3. Nominal: jumlah refund aktif + berhasil tidak boleh melebihi yang dibayar; diperiksa di dalam transaksi dengan kunci payment.
4. **Jalur manual.** Metode atau jendela yang tidak didukung gateway (VA Midtrans, retail, lewat jendela) menghasilkan `mode = manual`: baris refund `pending_manual` yang muncul di Studio (menggantikan "Refund menunggu" yang ada hari ini), staf mengembalikan dana di dashboard gateway lalu menandai selesai dengan catatan siapa dan kapan. Pay tidak pernah menolak mencatat uang yang memang perlu dikembalikan.
5. Refund otomatis hanya untuk uang yang masuk di luar jalur normal: `late_payment`, `duplicate_payment`, `underpaid` (PAY-D14, bagian 7.1). Refund selain itu butuh orang (aturan AI: keputusan uang tetap dari manusia). Refund otomatis tetap tunduk pada kemampuan gateway; yang tidak bisa jatuh ke `pending_manual`.
6. Refund memengaruhi order sesuai kebijakan Order (poin, stok); Pay hanya mengirim event `refund.succeeded`.

## 11. Protokol realtime dan webhook keluar

### 11.1 Model event

Setiap perubahan penting menulis satu baris `events` di transaksi yang sama dengan perubahan datanya (outbox). Kursor `seq` naik monoton per tenant (satu urutan per `merchant_id`; keputusan: per merchant supaya replay satu merchant tidak membaca merchant lain dan angka tetap kecil). Tipe event:

`payment.created`, `payment.requires_action`, `payment.pending`, `payment.paid`, `payment.failed`, `payment.expired`, `payment.cancelled`, `payment.auto_cancelled`, `refund.created`, `refund.succeeded`, `refund.failed`, `provider.degraded`, `provider.recovered`, `config.changed`.

Bentuk event (sama di WebSocket, SSE, webhook, dan `GET /v1/events`):

```json
{
  "event_id": "evt_01JC…",
  "seq": 18452,
  "type": "payment.paid",
  "created_at": "2026-11-10T17:45:03Z",
  "merchant_id": "mer_…",
  "livemode": false,
  "data": {
    "payment_id": "pay_…",
    "reference": "order_8f3…",
    "status": "paid",
    "version": 4,
    "amount": 54500,
    "currency": "IDR",
    "method": "qris",
    "paid_at": "2026-11-10T17:45:02Z"
  }
}
```

Event `payment.expired`, `payment.cancelled`, dan `payment.auto_cancelled` selalu membawa `reason` dan `reason_text` (bagian 7.1). `data` adalah **potret** payment saat event itu terjadi. Klien yang menerima event dengan `version` lebih kecil dari yang ia simpan mengabaikannya; `GET /v1/payments/{id}` selalu sumber kebenaran.

### 11.2 WebSocket

1. Klien meminta tiket: `POST /v1/stream/tickets` (token klien; hasil: tiket sekali pakai berumur 60 detik). Token tidak dikirim di URL.
2. Sambung ke `wss://pay.<domain>/v1/stream`; bingkai pertama dari klien:
   `{"op":"hello","ticket":"…","resume_from":18400,"filter":{"merchant_ids":["mer_…"],"store_ids":[],"types":["payment.*","refund.*"],"payment_ids":[]}}`
3. Server menjawab `{"op":"ready","session_id":"…","heartbeat_ms":25000,"head_seq":18452}` lalu memutar ulang event dengan `seq > resume_from` secara berurut, kemudian beralih ke langsung. Bingkai `{"op":"event","event":{…}}`.
4. Ping/pong tiap 25 detik; tanpa pong dalam 2 interval, server menutup (kode 4408). Klien menyambung ulang dengan _exponential backoff_ + jitter dan mengirim `resume_from` = `seq` terakhir yang **sudah ia proses**.
5. `{"op":"ack","seq":18452}` opsional: menyimpan kursor di sisi server untuk **konsumen bernama** (`consumer` pada hello). Tanpa konsumen bernama, klien memegang kursornya sendiri.
6. Jika `resume_from` lebih tua dari masa simpan (14 hari, usulan), server menjawab `{"op":"resync_required","oldest_seq":…}` dan klien melakukan `GET /v1/payments?updated_since=` lalu lanjut dari `head_seq`.
7. Kode tutup: 4401 tiket tidak sah/kedaluwarsa, 4403 filter di luar hak, 4408 heartbeat, 4429 terlalu banyak sambungan, 4500 galat server (boleh sambung ulang).
8. Tekanan balik: antrean kirim per sambungan dibatasi; bila klien lambat sampai batas, sambungan ditutup 4413 dan klien memulihkan dari kursor.

### 11.3 SSE (cadangan sederhana)

`GET /v1/stream` dengan `Accept: text/event-stream`, header `Last-Event-ID: <seq>` untuk resume, `id:` = `seq`, `event:` = tipe, `data:` = JSON event, komentar `:keepalive` tiap 25 detik. Isi dan filter sama dengan WebSocket (lewat parameter kueri). SSE dipilih bagi klien yang tidak perlu dua arah dan mudah di balik proxy.

### 11.4 Webhook keluar

- Untuk klien yang tidak punya koneksi terus-menerus atau sebagai jalur yang paling tahan banting. Daftar lewat `POST /v1/subscriptions`.
- `POST` JSON event ke URL klien dengan header `Pay-Signature: t=<unix>,v1=<hex>`; `v1` = HMAC-SHA256(`t.` + badan, signing secret per langganan) (bentuk sama dengan doit.id supaya klien kita mengenalnya). Klien menolak bila `t` lebih dari 5 menit.
- Anggap sukses hanya bila 2xx dalam 10 detik. Retry: 1m, 5m, 15m, 1j, 3j, 6j, 12j, 24j; sesudahnya `dead` dan dapat diputar ulang dari Studio atau `POST /v1/deliveries/{id}/replay`.
- Urutan **tidak dijamin** antar pengiriman; klien memakai `version` dan `GET` status. Pengiriman minimal sekali; `event_id` kunci dedupe.
- Pay menyetel pengiriman satu per `payment_id` secara berurut (event berikutnya menunggu event sebelumnya selesai atau mati), sebagai upaya terbaik, bukan jaminan.

### 11.5 Jaminan

| Jaminan                   | Cara                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Tidak ada event hilang    | Outbox satu transaksi; log disimpan 14 hari; replay lewat kursor                                                                         |
| Minimal sekali            | Retry webhook; resume WebSocket/SSE dari kursor; klien dedupe `event_id`                                                                 |
| Urutan per payment        | `seq` urut di log; `version` per payment; webhook upaya terbaik                                                                          |
| Skala banyak instance Pay | Penyiaran antar-instance lewat PostgreSQL `LISTEN/NOTIFY` (hanya sinyal "ada seq baru"; isi dibaca dari tabel); naik ke Redis bila perlu |
| Kebenaran akhir           | `GET /v1/payments/{id}`                                                                                                                  |

## 12. Setup merchant di Studio

Desain: Figcraft (PAY-07: https://figcraft.instantserver.dev/ (halaman "Desain PR 11 Nov", frame "STUDIO SERVANA PAY (1)-(5)"; PNG di servana-design/pr-ui-11nov/); sisanya belum digambar). Gerbang kesiapan di `docs/prd/README.md` berlaku: UI tidak ditulis sebelum alur per persona, kasus tepi, panduan, dan rencana lengkap. Kerangka layar:

1. **Pembayaran → Gateway.** Kartu per gateway (Midtrans, Xendit, doit.id) dengan status (belum disambung, uji sandbox, aktif, bermasalah). Tombol "Sambungkan".
2. **Sambungkan gateway** (satu halaman per gateway, bahasa sederhana): pilih lingkungan (Sandbox dulu), tempel kunci (label menjelaskan di mana mengambilnya di dashboard gateway, tanpa istilah teknis), tampilkan **URL webhook** yang harus disalin ke dashboard gateway dengan tombol salin, simpan, lalu **Uji sambungan**: Pay memanggil gateway dengan kunci itu (mis. membaca daftar metode/jumlah kecil) dan menampilkan hasil dalam bahasa biasa. Kunci tidak pernah ditampilkan lagi setelah disimpan (hanya 4 karakter terakhir).
3. **Pembayaran → Metode.** Daftar metode Servana (QRIS, Virtual Account, E-wallet, Kartu, Gerai ritel, Bayar di kasir) dengan sakelar per gateway; hanya metode yang didukung gateway dan sudah disetujui akunnya yang bisa diaktifkan; tiap baris menunjukkan biaya bila ada, batas nominal, dan urutan tampil. Aturan lama tetap: toko dengan kanal bayar-dulu harus punya sedikitnya satu metode online yang aktif.
4. **Uji bayar sandbox**: tombol "Coba bayar Rp 10.000" membuat payment sandbox dan menunjukkan QR/VA serta statusnya berubah langsung (memakai WebSocket sendiri). Lulus uji ini menjadi syarat tombol "Aktifkan di produksi".
5. **Riwayat pembayaran dan refund**: daftar dengan penyaringan, status, tombol refund (dengan konfirmasi dan alasan), antrean **refund manual**, dan daftar **Dibatalkan otomatis** (bayar telat, bayar ganda, bayar kurang) dengan kolom alasan, jam bayar, batas waktu, dan status refund.
6. **Sehat atau tidak**: bila gateway gagal berulang, banner "Pembayaran [gateway] sedang bermasalah" dan tamu diarahkan ke metode lain atau bayar di kasir.
7. Mode produksi: peralihan sandbox ke live butuh kunci live baru (kunci sandbox tidak dipakai di live), konfirmasi dua langkah, dan dicatat di `audit_log`.

Izin: `integration.manage` untuk gateway dan kunci, `payment.config` untuk metode dan refund manual (izin yang sudah dipakai hari ini).

## 13. Keamanan, kepatuhan, biaya

- **Rahasia.** Enkripsi amplop: kunci data (DEK) per merchant dienkripsi dengan kunci utama (KEK) yang disimpan di luar database (variabel lingkungan sekarang; KMS/secret manager bila tersedia). Meneruskan pola `PAYMENT_SECRETS_KEY` yang ada (ADR-034) dengan `key_version` untuk rotasi. Tidak ada kunci di log, Sentry, atau respons API. Pemindaian rahasia di CI.
- **PCI DSS.** Servana Pay tidak menyentuh nomor kartu: kartu hanya lewat halaman/frame hosted gateway (Snap, hosted checkout), sehingga lingkup mendekati SAQ A. Tidak ada kolom kartu di skema. **Keputusan: tidak ada API Core kartu langsung (browser mengirim ke server kita).** Status SAQ ini adalah asumsi sampai dikonfirmasi penilai.
- **UU PDP.** Data pribadi dikurangi: nama/telepon pembeli opsional dan hanya bila gateway membutuhkannya; `metadata` tanpa isi bebas pribadi; penghapusan mengikuti kebijakan penghapusan nomor yang ada (ADR-109) untuk data yang kita pegang; masa simpan event mentah ditentukan (usulan 13 bulan, lalu dianonimkan; catatan transaksi keuangan mungkin punya kewajiban simpan yang lebih panjang, tanyakan legal). Lokasi data di Indonesia atau wilayah yang disetujui legal.
- **Bank Indonesia.** Pay mengarahkan transaksi ke akun gateway **milik merchant** dan tidak menampung dana. Gateway berizin yang memegang dana (mis. doit.id mengorkestrasi, diproses PJP berizin). Apakah orkestrasi multi-gateway sebagai layanan perlu izin atau pemberitahuan khusus adalah **pertanyaan terbuka untuk legal**; rencana ini tidak membuat klaim kepatuhan.
- **Webhook.** Waktu-konstan untuk semua perbandingan rahasia; batas ukuran badan (mis. 256 KB); batas laju per alamat sebelum badan dibaca (pola Midtrans hari ini); tidak ada URL redirect dari data tak tepercaya (SSRF pada webhook keluar: tolak IP privat dan loopback, hanya HTTPS, tanpa mengikuti pengalihan ke host lain).
- **Peran.** Staf Servana tidak bisa membaca kunci merchant; akses produksi ke database dicatat.
- **Biaya dan penyelesaian.** Biaya gateway dibebankan ke merchant sesuai kontraknya; Pay mencatat `provider_fee` bila gateway melaporkannya (doit.id memberi `fee_amount`; Midtrans dan Xendit **(?)** dari laporan) dan menampilkannya sebagai informasi, bukan perhitungan resmi. Penyelesaian dana (H+1 dll.) urusan gateway; rekonsiliasi ke mutasi bank tetap ADR-089. Biaya platform Servana 2% atas nilai yang dibayar online ditagih bulanan dari `ledger_entries` (bruto, tanpa refund; keputusan owner 9 Nov 2026).
- **Ketersediaan.** Migrasi berjalan saat mulai (ADR-033 pola yang sama); pemeriksaan kesehatan; cadangan basis data harian; target ketersediaan ditetapkan setelah ada trafik sungguhan.

## 14. Stack, deploy, pengujian

- **Stack:** lihat PAY-D11. Repositori `servana-pay` terpisah; klien TypeScript dihasilkan dari OpenAPI dan diterbitkan sebagai paket privat atau berkas yang disalin ke web-ordering.
- **Deploy:** Coolify (app baru), PostgreSQL sendiri, dua proses dari satu image: `api` (HTTP + WebSocket + SSE) dan `worker` (antrean: polling status, retry webhook keluar, rekonsiliasi).
- **Pengujian (wajib sebelum dan bersama kode, CLAUDE.md):** konversi uang; verifikasi tanda tangan tiap gateway (fixture sah dan rusak); dedupe webhook; idempotensi (kunci sama, isi sama/beda); pemetaan status tiap gateway; mesin status (urutan sah dan tak sah, bayar telat dibatalkan otomatis dengan alasan dan refund, bayar ganda, nominal tidak cocok); refund (penuh, parsial, melebihi, gagal, manual); protokol realtime (resume, `resync_required`, heartbeat, tutup tiket); retry webhook keluar; isolasi merchant (klien A tidak bisa membaca merchant B); uji kontrak adapter yang sama dijalankan terhadap tiap adapter dengan transport tiruan; uji sandbox hanya setelah gateway disetujui.
- **Observabilitas:** Sentry untuk galat, PostHog untuk corong pembayaran (seperti sekarang), metrik per gateway (laju sukses, latensi, jumlah mismatch).

## 15. Fase dan kartu

Kartu mengikuti format PRD (`docs/prd/README.md`). Semua kartu bergantung pada persetujuan owner untuk rencana ini; kode yang membutuhkan akun gateway nyata menunggu persetujuan gateway.

| ID     | Isi                                                                                                                                                                                                                                                                                                                                                                   | Bergantung pada                                                                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| PAY-00 | Rencana ini (dokumen, ADR-112)                                                                                                                                                                                                                                                                                                                                        | issue #1195                                                                                |
| PAY-01 | **Berjalan (#1203)**: Spesifikasi OpenAPI, perbandingan Hono/Fastify (dipilih Hono), skema database (migrasi), kerangka paket `services/pay`, CI                                                                                                                                                                                                                                                                     | PAY-00 disetujui                                                                           |
| PAY-02 | **PR dibuka (#1204)**: Inti: payment, attempt, mesin status, idempotensi, log event, auth klien (tanpa gateway; adapter palsu untuk uji)                                                                                                                                                                                                                                                     | PAY-01                                                                                     |
| PAY-03 | **PAY-03a berjalan (#1210)**; polling terjadwal PAY-03b (#1216): adapter Singapay QRIS di Pay dan webhook masuk (sandbox). Midtrans menunggu persetujuan gateway. Semula: Adapter Midtrans (memindahkan `src/server/payments/midtrans/`), webhook masuk, polling, rekonsiliasi                                                                                                                                                                                                                                                                  | PAY-02; sandbox Midtrans                                                                   |
| PAY-04 | **PAY-04a berjalan (#1225)**: SSE `GET /v1/stream` (resume `Last-Event-ID`, filter tipe dan payment). **PAY-04b**: `POST /v1/stream/tickets` (tiket sekali pakai 60 detik, `?ticket=`), filter `store_ids`, batas 20 stream terbuka per klien (429 `too_many_streams`). **PAY-04c webhook keluar (#1227, migrasi 0004 menunggu persetujuan owner)**: langganan, `Pay-Signature`, retry, replay. WebSocket sendiri belum. Semula: Realtime: WebSocket, SSE, webhook keluar, replay                                                                                                                                                                                                                                                                                                                      | PAY-02                                                                                     |
| PAY-05 | **PAY-05a berjalan (#1214)**: tandai refund manual selesai (`POST /v1/refunds/{id}/complete`). Semula: Refund (alur, jalur manual, webhook refund)                                                                                                                                                                                                                                                                                                                           | PAY-03                                                                                     |
| PAY-06 | Adapter doit.id dan Xendit                                                                                                                                                                                                                                                                                                                                            | PAY-02; sandbox masing-masing; persetujuan gateway                                         |
| PAY-06a | Adapter Singapay (sandbox): QRIS dinamis, cek status, verifikasi webhook uang masuk. Irisan pertama, di `src/server/payments/singapay/` di belakang `PaymentProvider`; belum terhubung ke `payments`/`online.ts` (menunggu PAY-02/PAY-08). **Status: PR dibuka, issue #1201**. **13 Nov 2026:** akun penerima Singapay diambil dari `config.accountId` merchant, atau dari env `SINGAPAY_ACCOUNT_ID` bila kosong (sebelumnya harus diisi lewat SQL). **Mode live (13 Nov 2026):** `PAY_ENVIRONMENT=live` membuat satu deployment Pay melayani hanya config gateway `live` dengan host produksi Singapay; produksi (`NODE_ENV=production`) menolak start tanpa itu, dan live tidak memuat adapter palsu (ADR-112) | sandbox Singapay; IP server terdaftar di dashboard |
| PAY-07 | **Validasi `store_id` berjalan**: tabel `stores` (migrasi 0005), `POST /v1/payments` menolak toko yang bukan milik merchant dengan 422 `store_not_found`. **Layar Studio berjalan (issue #1236)**: Pembayaran > Servana Pay (daftar toko, sambungkan Singapay sandbox, sakelar metode untuk seluruh merchant, uji bayar Rp10.000 yang membuat gateway `sandbox_ok`); API `/v1/merchants/{id}/...` di Pay; desain Figcraft: https://figcraft.instantserver.dev/ (halaman "Desain PR 11 Nov", frame "STUDIO SERVANA PAY (1)-(5)"; PNG di servana-design/pr-ui-11nov/). Kolom ID akun Singapay di Studio (14 Nov 2026): kartu "Akun Singapay" di Pembayaran > Servana Pay, disimpan lewat `PUT /v1/merchants/{id}/gateways/{provider}/account` (bukan rahasia; kosong = akun bawaan deployment; mengubahnya mengembalikan gateway ke draft sampai uji bayar lulus lagi). Hitungan kesehatan: polling gagal dihitung sekali per attempt, dan saat sudah bermasalah hanya satu baris galat per menit yang ditulis. Sakelar metode per toko (14 Nov 2026): di layar toko, tiap metode punya pilihan "Ikuti semua toko" / "Aktif di toko ini" / "Nonaktif di toko ini". Pengaturan toko memutuskan untuk toko itu, aktif atau nonaktif (sebelumnya baris toko yang nonaktif tidak menimpa baris merchant yang aktif); tanpa pengaturan toko, baris merchant berlaku. `DELETE /v1/merchants/{id}/gateways/{provider}/methods/{method}?store_id=` menghapus pengaturan toko. Bayar di kasir (`cashier`) bukan metode gateway dan selalu aktif. API untuk riwayat dan antrean refund (14 Nov 2026): `GET /v1/payments` menerima `store_id`, `method`, `created_from`, `created_to`, dan `order=desc` (terbaru dulu; bawaan `asc` untuk klien sinkron); `GET /v1/refunds?merchant_id=&status=` mendaftar refund merchant beserta pembayarannya (`status=pending_manual` = antrean). Belum: layar riwayat, detail dengan refund, dan antrean refund manual di Studio mengikuti papan desain 13 Nov 2026; kolom Tujuan dan tombol Minta nomor di papan butuh data tujuan refund yang belum disimpan di Pay maupun Order (perlu keputusan). **Kesehatan gateway, sisi Pay (13 Nov 2026):** gateway dianggap bermasalah setelah 3 charge ditolak gateway dalam 5 menit tanpa satu pun diterima sesudahnya (dibaca dari `audit_log` dan `attempts`, tanpa migrasi); `GET /v1/merchants/{id}/setup` memuat `health` (`ok`/`degraded`) dan `degraded_since`, dan Pay mengirim event `provider.degraded` satu kali per episode. Pulih sendiri saat charge berhasil atau galat lewat 5 menit. **Sisi Order (13 Nov 2026):** keputusan admin ADM-03/04 menyangkut staf Servana, bukan merchant: banner merah di dasbor Servana Admin (`/admin/platform`, dibaca langsung dari `setup.health` tiap merchant di Pay; juga merah bila Pay tidak bisa dihubungi) dan email ke peran platform `owner` dan `finance` saat Pay mengirim `provider.degraded` atau `provider.recovered` (webhook `POST /api/payments/pay/events`, email diberi id dari event supaya tidak ganda). Pay kini juga mengirim `provider.recovered` sekali bila charge diterima lagi setelah episode bermasalah. **Tindak lanjut review Hermes (13 Nov 2026):** galat tak dikenal saat membaca Pay dihitung `unreachable` (dasbor tidak 500), bacaan dasbor di-cache semenit, dan `provider.recovered` juga terkirim saat episode habis karena waktu (dikirim saat setup dibaca, sekali per episode). Polling status yang gagal (worker, galat yang bisa diulang) kini dihitung sebagai galat gateway (14 Nov 2026), galat tak dikenal di dasbor dicatat di log, dan cache dasbor tidak menempel saat jam mundur. Migrasi index `audit_log` dan `attempts` (`0006_health_indexes.sql`, #1341) sudah di development; butuh kartu migrasi Pay saat rilis (daftar migrasi rilis). Hermes: langganan webhook Pay ke Order harus memuat `provider.degraded` dan `provider.recovered` (atau kosong = semua event). Batas laju `POST .../tests` (satu uji per 30 detik per merchant, 429 `test_too_soon`) sudah ada (13 Nov 2026); pembayaran `cashier` kini `livemode` mengikuti mode deployment. Semula: Studio: layar gateway, metode, uji sandbox, riwayat, refund manual                                                                                                                                                                                                                                                                                                    | gerbang desain; PAY-03                                                                     |
| PAY-08 | **PAY-08a berjalan (#1237)**: klien Pay (`src/server/payments/pay/`), integrasi `servana_pay` (migrasi 0171, menunggu persetujuan owner), webhook `POST /api/payments/pay/events`; layar QR untuk tamu (PAY-08b), pindah Studio dan hapus Midtrans menyusul. Migrasi web-ordering ke Pay (bagian 16)                                                                                                                                                                                                                                                                                                                               | PAY-03, PAY-04, PAY-05                                                                     |
| PAY-09 | **PAY-09a berjalan (#1251)**: QRIS dinamis di Counter lewat klien Pay (uji DB, teks netral gateway). **PAY-09b (#1279)**: metode `cashier` dan `confirm-cashier` di Pay (tunai/EDC, jumlah persis, idempoten, audit log); **PAY-09d (#1288)**: tunai/EDC di Counter dicatat ke Pay lewat outbox `pay_cashier_records` (migrasi 0174) dan tick pembayaran; Order tetap catatan kasir. **PAY-09e (#1290)**: uang yang kembali di kasir sesudah tercatat di Pay diberitahukan ke Pay sebagai refund `pending_manual` (migrasi 0175), selisih kumulatif, idempoten, diulang bila Pay mati. **PAY-09c (#1285)**: layar Refund manual di Counter (Kelola > Refund, izin `payment.config`, konfirmasi sekali, audit). Semula: Metode `cashier` dan Counter lewat Pay; QRIS dinamis di Counter                                                                                                                                                                                                                                                                                                       | PAY-08                                                                                     |
| PAY-10 | Terminal kartu (adapter jenis `terminal`)                                                                                                                                                                                                                                                                                                                             | riset Cashlez/Xendit Terminal                                                              |
| PAY-10 (channel) | **Atur channel pembayaran di Studio dan pilihan bayar tamu** (permintaan pemilik 13 Nov 2026; nomor ini bentrok dengan baris "Terminal kartu" di atas, yang tetap riset). Kartu: PAY-10a data dan API (#1274, #1281 merge, migrasi 0173 `store_pay_channels`). **PAY-10a sampai d selesai (kode, 13 Nov 2026)**; tinggal QA dan prod, PAY-10b Studio UI Pembayaran > Pilihan bayar (#1275, #1287 merge), PAY-10c pilihan bayar tamu (#1276, #1294 merge: pengaturan Studio berlaku di halaman tamu dan saat membuat pesanan), PAY-10d panduan "Cara bayar" di tiap kartu tamu (#1277, #1310 merge; teks statis per channel di `copy.ts`, tanpa nama gateway). Komisi hanya ditanggung toko, tidak tampil ke tamu. **Aturan pemilik 13 Nov:** "Bayar di kasir" (CASHAC, Cash At Counter) wajib aktif sebagai cadangan dan tidak bisa dimatikan (server, Studio, dan bawaan onboarding); channel lain bebas aktif atau nonaktif. Menggantikan aturan "minimal satu channel aktif" di spek R-PCH-03. Tamu bisa memilih Bayar di kasir di samping QRIS (keputusan pemilik 13 Nov); CASHAC muncul untuk semua toko (toko tanpa daftar tersimpan: di urutan terakhir, supaya pilihan awal tidak berubah) selama gateway online aktif dan kasir bisa menerima uang. Spek dan desain: Figcraft "Servana Pay", frame PAY-10a..d | PAY-08b |
| PAY-11 | Modul Keuangan: izin `finance.*` (migrasi, peran Akuntan, pengecualian admin platform), perjanjian komisi, entri komisi dari event Pay, pernyataan bulanan, tagihan, ekspor, audit. **Aturan sumber kode:** pola dari UMKMall ditulis ulang atau dipindahkan dengan sumber berkas disebut di PR, lisensi pustaka pihak ketiga dicek, paket `@umkmall/*` tidak diimpor | PAY-04 (event), PAY-02; persetujuan owner untuk migrasi; keputusan pertanyaan 11 sampai 13 |
| PAY-12 | Layar Studio Keuangan dan Keuangan platform (gerbang desain)                                                                                                                                                                                                                                                                                                          | PAY-11; Figcraft                                                                           |

Urutan kerja: PAY-01 → 02 → (03 ∥ 04) → 05 → 07 → 08 → 06 → 09. Adapter Midtrans lebih dulu karena kodenya sudah ada dan teruji; doit.id dan Xendit menyusul begitu akun disetujui. Setiap PR kecil, ke `main`, "Closes #N", ditugaskan ke `jamalbaharun-umk`.

## 16. Migrasi web-ordering

Pendekatan bertahap tanpa mematikan yang berjalan (belum ada cabang aktif di produksi, jadi risiko data rendah; tetap dikerjakan bertahap):

1. **Lapisan klien.** Tambah `src/server/payments/pay/client.ts` yang mengimplementasikan kontrak `PaymentProvider` yang sudah ada, tetapi memanggil Pay. `gateway.ts` memilih antara adapter Midtrans lokal dan klien Pay per merchant lewat integrasi `servana_pay` yang aktif untuk merchant itu (PAY-08a: dipilih ini, bukan kolom `payment_backend`, karena `payments.integration_id` sudah menandai pembayaran gateway di seluruh kode; Pay menang bila Midtrans juga aktif). Pengaturan sementara per merchant yang dihapus di langkah 5. Server memakai satu klien Pay dari env (`PAY_API_URL`, `PAY_CLIENT_ID`, `PAY_CLIENT_SECRET`, `PAY_WEBHOOK_SECRET`); `merchant_id` Pay sama dengan merchant Order.
2. **Pindah kepemilikan.** Pay membuat dan menerima webhook; route `POST /api/payments/midtrans/notification` di web-ordering dimatikan setelah URL webhook di dashboard gateway diganti ke Pay (langkah manual merchant, dengan panduan di Studio).
3. **Data.** Tabel `payments`, `webhook_events`, `refunds` lama di web-ordering tetap sebagai catatan sejarah; payment baru menyimpan `pay_payment_id`. Tidak ada impor massal kecuali merchant yang sudah punya transaksi live (saat ini tidak ada); bila ada, skrip impor sekali jalan dengan penjagaan idempoten.
4. **Studio.** Layar Pembayaran memanggil API admin Pay; `integrations`/`integration_secrets` untuk gateway dipindah ke Pay (kunci diimpor dengan dekripsi lalu enkripsi ulang di Pay, tanpa lewat log atau chat; langkah ini butuh kartu persetujuan owner karena menyentuh data produksi).
5. **Hapus.** Setelah satu siklus stabil: hapus `src/server/payments/midtrans/`, `gateway.ts` lokal, kolom/tabel gateway lama lewat migrasi baru (tidak mengedit migrasi yang sudah berlaku), dan pengaturan `payment_backend`. Kode mati dihapus (aturan owner 5 Nov 2026).
6. **Order tetap pemilik pesanan.** Pindah dari polling server-side ke langganan event: Order berlangganan stream Pay (atau menerima webhook) dan memanggil lagi `online.ts` untuk menerapkan status ke order dengan kunci `order:<id>` yang sama. Aturan Counter (menolak tunai saat ada pembayaran terbuka, poin dan voucher ditahan) tidak berubah. **Satu perubahan perilaku:** hari ini ADR-074 menerima settlement telat bila nilainya menutup sisa tagihan order; untuk merchant di Pay, bayar telat selalu dibatalkan otomatis dan di-refund (PAY-D14), dan order tidak dihidupkan lagi. ADR-074 diubah saat PAY-08.
7. **Counter Android.** Tetap bicara ke API Counter di web-ordering (`docs/COUNTER_API.md`); web-ordering yang menghubungi Pay. Counter langsung ke Pay baru dipertimbangkan di PAY-09.

## 17. Risiko

| Risiko                                                                                   | Mitigasi                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway belum disetujui; rencana dibangun di atas dokumentasi, bukan uji nyata           | Semua sel **(?)** diuji di sandbox sebelum dianggap benar; kartu PAY-06 menunggu persetujuan                                                  |
| Abstraksi terlalu rata (menyembunyikan beda nyata, mis. tanpa batal, VA tak bisa refund) | Kontrak berbasis kemampuan dan jalur manual (PAY-D3, bagian 10)                                                                               |
| Satu titik gagal baru: Pay turun = semua pembayaran turun                                | Order jatuh ke "bayar di kasir"; Pay stateless di belakang `api`, banyak instance; pemeriksaan kesehatan; polling dan rekonsiliasi memulihkan |
| Kebocoran kunci merchant                                                                 | Enkripsi amplop, tanpa kunci di respons/log, audit, peran terbatas, pemindaian rahasia                                                        |
| Webhook palsu (Xendit token statis)                                                      | Wajib cek status ke gateway sebelum `paid`                                                                                                    |
| Status ganda atau mundur                                                                 | Mesin status ketat, kunci advisory, versi per payment, uji properti                                                                           |
| Replay/kehilangan event realtime                                                         | Outbox + kursor + `resync_required` + webhook sebagai jalur andal                                                                             |
| Perubahan API gateway                                                                    | Adapter terisolasi, `api-version` Xendit dikunci, uji kontrak dengan fixture, pemantauan kesalahan parse                                      |
| Skala pekerjaan besar untuk tim kecil                                                    | Fase kecil (bagian 15), mulai dari Midtrans yang sudah ada kodenya; tidak membangun fitur lanjutan (langganan, token kartu) dulu              |
| Izin BI/legal                                                                            | Pertanyaan terbuka nomor 1; tidak ada klaim kepatuhan sebelum legal menjawab                                                                  |

## 18. Pertanyaan terbuka

Keputusan yang menunggu owner atau pihak lain (tidak menghalangi PAY-01 sampai PAY-05):

1. **Legal:** apakah Servana Pay sebagai orkestrator multi-gateway butuh izin/pemberitahuan ke Bank Indonesia, dan bagaimana masa simpan data transaksi (UU PDP dan kewajiban keuangan)? Siapa: legal PT. Sakina Sejahtera Sentosa.
2. **Nama:** "Servana Pay" nama kerja; cek DJKI sama seperti merek lain.
3. **Repositori terpisah atau paket di monorepo web-ordering?** Rekomendasi: terpisah (PAY-D1). Alasan menunda: CI dan aturan repositori (satu pipeline, aturan merge) perlu disalin. **Diputuskan sementara (11 Nov 2026, #1203):** mulai sebagai paket `services/pay` di repo ini (akses proyek hanya ke satu repo), terisolasi supaya bisa dipindah dengan `git subtree split`.
4. **Gateway mana yang disetujui lebih dulu** (doit.id sedang diajukan; Midtrans dan Xendit belum). Menentukan urutan PAY-06.
5. **Satu metode, beberapa gateway sekaligus (cadangan otomatis ke gateway kedua)?** Rencana mendukung `priority`, tetapi perilaku "jatuh ke gateway lain bila gagal" ditunda sampai dua gateway nyata ada.
6. **Fee yang ditampilkan ke tamu** (doit.id mendukung `fee_payer` pelanggan): apakah Order boleh menampilkan biaya layanan ke tamu? Keputusan produk.
7. Konfirmasi dari dokumentasi/sandbox untuk semua sel **(?)** di bagian 6.2.
8. **Masa simpan log event** (usulan 14 hari) dan event mentah (usulan 13 bulan).
9. **Satu atau dua kunci per merchant** (satu gateway, dua toko, dua akun)? Skema mendukung per merchant; per toko ditunda sampai ada kasusnya.
10. **Selesai (owner, 11 Nov 2026):** komisi ini adalah biaya transaksi 2% yang sama dengan keputusan 9 Nov; angka per kesepakatan, tidak ditulis di kode. **Angka bawaan untuk merchant tanpa perjanjian: 2%.** **Masa tenggang pembayaran: 3 menit** (bagian 8.4).
11. **Dasar hitung komisi:** bruto pembayaran online setelah refund (usulan, sesuai 9 Nov) atau termasuk tunai/kasir? Apakah biaya gateway ikut dikurangi?
12. **Perjanjian per brand atau per toko?** Skema mendukung keduanya (`store_id` kosong = brand); perlu dipastikan yang dipakai.
13. **Siapa staf keuangan Servana dan apakah perlu dua orang** (pengusul dan penyetuju) sejak awal, mengingat tim kecil?
14. **Pajak atas komisi** dan bentuk faktur: akuntan (bagian 19.6).
15. **Autentikasi dua faktor** untuk peran keuangan, wajib atau anjuran? Kata sandi saja sekarang (tanpa "lupa kata sandi" mandiri, ADR-033).

## 19. Akuntansi dan komisi pembayaran

Permintaan owner (11 Nov 2026): Servana membuat perjanjian dengan brand atau pemilik toko soal komisi pembayaran yang **dinamis menurut kesepakatan** (owner menyebut 5% sampai 10%; belum tahu dealnya, dan angkanya sama dengan biaya transaksi 2% yang sudah diputuskan 9 Nov, jadi tarifnya tidak dipatok di kode). Karena itu perlu pembukuan, dan hanya owner serta staf akunting yang boleh melihat. Pertanyaan: service sendiri atau digabung di Studio dengan RBAC?

### 19.1 Keputusan: gabung di Studio sebagai modul Keuangan, dengan batas yang bersih (PAY-D15)

Rekomendasi: **jangan buat service ketiga sekarang**. Buat modul `src/server/accounting` dan bagian "Keuangan" di Studio. Alasannya ada di kode hari ini:

- Studio sudah punya RBAC yang dibutuhkan: tabel `permissions`, `roles`, `role_permissions` per merchant, peran Owner, peran awal yang bisa diubah (`src/server/staff/roles.ts`), cakupan per toko, PIN, catatan audit platform (`platform_audit_log`), dan grup menu "Uang" yang dibuka per izin (`src/lib/studio/nav.ts`). Service terpisah harus menyalin semua itu atau bergantung pada Studio juga.
- Merchant tidak perlu login kedua (PAY-D12 berlaku sama).
- Data dasarnya sudah dimiliki Pay: `ledger_entries` yang hanya bisa ditambah (bagian 7). Modul Keuangan **membaca fakta dari Pay** dan menyimpan yang bukan fakta pembayaran: perjanjian komisi, perhitungan, tagihan.
- Servana belum punya tim keuangan atau auditor eksternal yang menuntut pemisahan sistem. Satu service tambahan berarti satu deploy, satu database, dan satu jalur keamanan lagi untuk tim kecil.

**Kapan dipisah:** bila ada konsumen kedua di luar Studio, ada kewajiban audit yang menuntut sistem dan akses terpisah, atau volume membuat beban laporan mengganggu Studio. Karena itu batasnya dijaga: modul hanya bicara ke Pay lewat API/event, tidak membaca tabel Pay; tabelnya sendiri berawalan `acct_`; tidak ada kueri Studio lain yang menyentuh tabel itu. Memindahkannya nanti berarti memindahkan satu folder dan satu kelompok tabel.

Yang **tidak** dibangun: buku besar umum (general ledger) atau aplikasi akuntansi penuh. Yang dibangun adalah sub-ledger komisi dan laporan pembayaran. Sinkron ke Jurnal, Accurate, atau SAP tetap kartu B8 di Fase 3 (ROADMAP bagian 8).

### 19.2 Dua pihak, dua pandangan

| Pihak                                | Melihat                                                                                            | Mengubah                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **Merchant** (owner, staf akunting)  | pembayaran per toko dan metode, refund, komisi yang dikenakan, pernyataan bulanan, tagihan, ekspor | tidak ada tarif; hanya mengunduh dan menandai tagihan sudah dibayar (opsional) |
| **Servana** (staf keuangan platform) | komisi lintas merchant, piutang, tagihan, selisih                                                  | membuat dan mengubah perjanjian komisi, menerbitkan tagihan                    |

**Yang dilihat owner dan staf akunting merchant (semua di bawah `finance.read`, owner 11 Nov 2026):**

1. **Pemasukan:** daftar pembayaran berhasil per toko, metode, gateway, hari, dengan total, biaya gateway bila ada, dan selisih terhadap yang dicairkan (rekonsiliasi, ADR-089).
2. **Komisi:** tarif berlaku, entri komisi per pembayaran, pembalikan karena refund, pernyataan bulanan, tagihan dan statusnya.
3. **Refund:** semua refund (penuh, parsial, otomatis, manual), statusnya, alasan, siapa yang memulai, dan antrean refund manual yang belum selesai.
4. **Batal dan kedaluwarsa:** pembayaran yang dibatalkan oleh klien, staf, atau sistem, yang kedaluwarsa tanpa dibayar, dan yang **dibatalkan otomatis** (bayar telat, bayar ganda, bayar kurang), masing-masing dengan alasan (kode dan kalimat) dan nasib dananya.
5. **Masalah pembukuan:** pembayaran bermasalah (`status_mismatch`, perlu tinjauan kartu, refund gagal), selisih rekonsiliasi, dan penyesuaian, supaya semua yang perlu ditindaklanjuti ada di satu daftar "Perlu dicek".
6. **Jejak per pembayaran:** garis waktu satu pembayaran (dibuat, dibayar, dibatalkan, refund) lengkap dengan sumber (webhook atau cek status) dan siapa yang bertindak.
7. **Ekspor** semua daftar di atas (CSV), dengan verifikasi ulang dan tercatat di audit.

Tarif tidak pernah bisa diubah oleh merchant. Merchant melihat tarif dan sejak kapan berlaku, tanpa catatan internal Servana.

### 19.3 Model komisi

- **Tarif dalam basis poin, integer** (200 = 2%, 1000 = 10%), bukan angka desimal (aturan uang CLAUDE.md). Tarif tidak ditulis di kode: selalu dari perjanjian. Database hanya menjaga batas waras (0 sampai 2000 basis poin, yaitu 0% sampai 20%) supaya salah ketik tidak menagih berlebihan; rentang yang diharapkan owner (5% sampai 10%) dan angka bawaan tanpa perjanjian dipilih di server dan mudah diubah, tidak di migrasi.
- **Perjanjian** (`acct_commission_agreements`): `merchant_id`, `store_id` (kosong = semua toko brand), `rate_bps`, `basis` (usulan: nilai bruto yang dibayar online, tanpa tunai/kasir, sesuai keputusan 9 Nov 2026), `effective_from`, `effective_to`, `note`, `document_ref` (berkas perjanjian), `proposed_by`, `approved_by`. Berlaku berdasarkan tanggal; tidak ada tumpang tindih untuk cakupan yang sama.
- **Perubahan tarif tidak berlaku mundur.** Perjanjian baru hanya berlaku dari `effective_from` ke depan; riwayat tidak diubah. Perubahan butuh dua orang platform (pengusul dan penyetuju, pola maker-checker).
- **Entri komisi** (`acct_commission_entries`): dibuat saat Pay mengirim `payment.paid`, satu per payment (kunci idempotensi `payment_id`), **menyimpan tarif yang berlaku saat itu** (`rate_bps`, `agreement_id`) dan jumlahnya dibulatkan dengan aturan tetap (usulan: bulatkan ke rupiah terdekat, setengah ke atas). Refund membuat entri pembalik sebanding (`refund.succeeded`). Pembayaran yang dibatalkan otomatis (PAY-D14) dan di-refund dibalik penuh.
- **Sumber data:** modul Keuangan berlangganan event Pay (kursor `seq`, bagian 11) dan bisa memutar ulang bila ada selang. Pay tidak tahu soal komisi dan tetap agnostik; satu-satunya tambahan di sisi Pay adalah data dasar di event (nominal, metode, toko, `paid_at`, `provider_fee` bila ada).
- **Pernyataan bulanan** (`acct_statements`): per merchant dan bulan, mengumpulkan entri, dibekukan saat ditutup; koreksi sesudahnya berupa entri penyesuaian pada bulan berikut, bukan ubah angka lama. **Tagihan** diterbitkan dari pernyataan dan ditagihkan bersama langganan (keputusan 9 Nov 2026: bulanan, bukan dipotong dari dana).
- **Tidak ada pemotongan dana.** Dana masuk ke akun gateway milik merchant (PAY-D2); komisi ditagih lewat tagihan. Memotong komisi dari penyelesaian berarti Servana menyalurkan dana, yang butuh izin dan sudah dikecualikan di ROADMAP.

### 19.4 RBAC untuk data keuangan

Prinsip: data pembayaran dan komisi adalah izin tersendiri, tidak ikut peran lain, dan tidak ikut jalan pintas administrator.

**Temuan di kode:** `hasPermission` (`src/server/auth/policy.ts`) menjawab benar untuk **setiap** izin bila pengguna adalah administrator platform, dan staf dukungan platform bekerja lewat keanggotaan tersembunyi (ADR-033). Artinya hari ini siapa pun admin platform otomatis bisa melihat semua isi Studio, termasuk nanti data keuangan. Untuk keuangan itu tidak boleh: izin `finance.*` harus **dikecualikan dari jalan pintas ini**, dan staf dukungan hanya melihat keuangan bila diberi izin platform keuangan secara eksplisit.

Izin baru (migrasi tersendiri, persetujuan owner karena menyentuh data produksi):

| Kode                       | Arti                                                                                                  | Dimiliki secara bawaan oleh              |
| -------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `finance.read`             | melihat pembayaran, refund, komisi, pernyataan, tagihan                                               | peran Owner; peran awal baru **Akuntan** |
| `finance.export`           | mengunduh ekspor                                                                                      | Owner; Akuntan                           |
| `finance.refund`           | memulai refund dan menandai refund manual selesai (menggantikan `payment.config` untuk bagian refund) | Owner                                    |
| `platform.finance.read`    | komisi lintas merchant                                                                                | hanya staf keuangan Servana              |
| `platform.finance.manage`  | membuat perjanjian dan menerbitkan tagihan                                                            | hanya staf keuangan Servana              |
| `platform.finance.approve` | menyetujui perubahan tarif (orang berbeda dari pengusul)                                              | hanya staf keuangan Servana              |

Aturan:

1. **Hanya owner dan staf akunting.** Peran Manajer toko, Kasir, dan Dapur tidak mendapat `finance.*` (peran awal tidak berubah; peran Akuntan ditambahkan hanya untuk merchant baru dan lewat migrasi untuk yang sudah ada, tanpa menulis ulang peran yang ada, mengikuti pola 0014).
2. **Cakupan toko.** Akuntan bisa dibatasi ke toko tertentu seperti staf lain; yang tidak punya cakupan semua toko tidak melihat ringkasan gabungan (aturan yang sama dengan `summaryAllowed`).
3. **Pengecualian admin platform** untuk `finance.*` (temuan di atas); uji yang memastikan admin platform tanpa izin keuangan ditolak.
4. **Langkah verifikasi ulang** (kata sandi atau PIN) sebelum ekspor dan sebelum refund; sesi keuangan lebih pendek dari sesi biasa (usulan, bisa diubah).
5. **Catatan audit** untuk setiap lihat-ekspor-ubah: siapa, kapan, toko, rentang. Ekspor dicatat dengan jumlah baris. Catatan tidak bisa diubah.
6. **Penyamaran:** data pelanggan di daftar pembayaran disamarkan seperti CRM (nomor tersamar); keuangan tidak butuh identitas tamu.
7. **Tidak keluar lewat saluran lain:** angka komisi dan pembayaran tidak masuk ringkasan WhatsApp harian atau log analitik (PostHog) dan tidak ke Sentry.
8. **Autentikasi dua faktor** untuk peran keuangan: usulan, pertanyaan terbuka.
9. Pay tetap tidak peduli peran Studio: Studio memeriksa `finance.*` lalu memanggil API admin Pay dengan token yang membawa `staff_id` (bagian 8.1). Pay juga menolak pemanggil yang scope-nya tidak mencakup merchant itu.

### 19.5 Layar Studio (grup "Uang")

Desain di papan **PAY** di Figcraft https://figcraft.instantserver.dev/ (belum digambar; gerbang kesiapan berlaku). Daftar: **Pembayaran** (riwayat dan filter), **Refund**, **Komisi** (tarif berlaku, pernyataan bulanan, tagihan, unduh), dan untuk staf Servana **Keuangan platform** (merchant, perjanjian, tagihan, selisih). Menu hanya muncul bila izinnya ada.

### 19.6 Pajak dan pembukuan: ditunda ke akuntan, praktik sementara

Owner memutuskan pajak dan faktur dibahas belakangan (11 Nov 2026). Sementara dipakai praktik yang tidak perlu dibongkar nanti: dokumen bernama «Tagihan layanan» (bukan faktur pajak), jumlah disimpan tanpa pajak dengan kolom pajak kosong (`tax_rate_bps` null, `tax_amount` 0), nomor urut tunggal per tahun tanpa celah dan tidak bisa diubah, koreksi lewat tagihan penyesuaian, hitungan dibekukan saat bulan ditutup. Perlakuan PPN atas komisi dan bentuk faktur pajak tetap ditanyakan ke akuntan PT. Sakina Sejahtera Sentosa sebelum tagihan pertama diterbitkan sebagai dokumen pajak. Rincian: `docs/prd/servana-admin.md` bagian 6.

### 19.7 Yang sudah ada di repo UMKMall dan yang kita ambil (irisan fitur, owner 11 Nov 2026)

Owner minta tidak membangun dari nol dan boleh melihat UMKMall sebagai **contoh implementasi** (owner 11 Nov 2026). Repo ini satu-satunya yang terlihat selain web-ordering di akun GitHub proyek ini: `UMKMall/umkmall` (privat, monorepo; dibaca 11 Nov 2026 pada commit `ce75cfb`; repo ini privat dan hanya bisa dibuka pemiliknya, jadi pembaca lain tidak bisa memeriksanya langsung). Saya tidak menemukan repo bernama akunting; yang ada adalah potongan akunting dan pembayaran di dalamnya. Dibaca: dokumen fitur, skema, dan berkas utama; belum dibaca baris demi baris (terutama `packages/billing`).

**Cara mengambil:** tulis ulang atau pindahkan logika dan pola ke repo ini; **jangan** mengimpor paketnya `@umkmall/*` (stack berbeda dan repo terpisah). Stack berbeda (di sana Drizzle, Hono, Next, paket `@umkmall/*`; di sini Kysely dan PostgreSQL, ADR-008), dan aturan proses repo itu tidak berlaku di sini.

| Dari UMKMall                                                                                                                                                                                                                       | Lokasi                                                                                                           | Keputusan                                                                                     | Dipakai untuk                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Model RBAC**: registri fitur dan aksi di kode, peran di database, tiap route dan server function wajib dibuka dengan guard                                                                                                       | `packages/access`, `docs/features/rbac.md`                                                                       | **Ambil polanya**                                                                             | Izin `finance.*` terdaftar di satu daftar; guard di setiap aksi keuangan                                                                                                                                                                         |
| **Uji guard-coverage**: build gagal bila ada route atau aksi tanpa guard pada pasangan terdaftar                                                                                                                                   | `apps/admin-dashboard/.../guard-coverage.test.ts`                                                                | **Ambil** (versi kecil untuk route keuangan Studio)                                           | Inilah yang membuat "hanya owner dan akunting" bisa dibuktikan oleh tes, bukan janji. Catatan dari repo itu: tes ini membuktikan siapa yang boleh memanggil, bukan baris mana yang dijangkau; cakupan merchant dan toko tetap diperiksa di kueri |
| **Aturan eskalasi (subset)**: pemberi izin hanya boleh memberi yang ia pegang; izin "dicadangkan" (`coins.unlimited`) hanya untuk Super Admin                                                                                      | `authorizeRoleWrite`, `authorizeRoleAssignment`                                                                  | **Ambil**                                                                                     | Hanya yang memegang `finance.*` yang boleh memberikannya; Owner tidak bisa kehilangan akses karena salah ubah peran                                                                                                                              |
| **Pagar super admin terakhir**                                                                                                                                                                                                     | `assertSuperAdminRemains`                                                                                        | **Ambil** (versi: merchant selalu punya satu Owner; platform selalu punya satu staf keuangan) | Mencegah kunci keluar                                                                                                                                                                                                                            |
| **Ledger yang atomik**: satu transaksi menulis pembalikan dan status, hanya tambah, kunci advisory                                                                                                                                 | `packages/credit`, `docs/features/ai-billing/spend-record.md`, `credit-ledger.md`                                | **Ambil polanya**                                                                             | `ledger_entries` Pay, `acct_commission_entries`, refund otomatis (PAY-D14)                                                                                                                                                                       |
| **Klien Xendit**: batas waktu per panggilan, pemulihan setelah time-out lewat pencarian `external_id` (bukan membuat tagihan kedua), galat tanpa data pribadi di log, token webhook dibandingkan waktu-konstan                     | `packages/payments/src/xendit/client.ts`, `utils/webhook.ts`                                                     | **Ambil sebagai acuan adapter Xendit** (PAY-06)                                               | Catatan: repo itu memakai Invoice API, rencana ini Payment Requests v3; pola pemulihan dan batas waktu tetap berlaku                                                                                                                             |
| **`isUnderpaid`**: kurang bayar ditolak, lebih bayar diterima                                                                                                                                                                      | `utils/amount.ts`                                                                                                | **Ambil aturannya**                                                                           | Diterapkan di bagian 7.1 (`underpaid` dan `overpaid`); membandingkan `paid_amount` gateway, bukan nominal tagihan                                                                                                                                |
| **Refund admin**: hanya `paid` yang bisa di-refund, refund yang sudah ada menghentikan panggilan kedua, `SUCCEEDED` langsung selesai dan `PENDING` menunggu webhook, kegagalan langkah lanjutan menjadi peringatan bukan kegagalan | `refunds/execute-refund.ts`                                                                                      | **Ambil aturannya**                                                                           | Alur refund bagian 10                                                                                                                                                                                                                            |
| **Ekspor laporan**: penulis PDF (pdfkit) dan XLSX (exceljs) untuk pernyataan, dengan uji golden                                                                                                                                    | `apps/api/src/journeys/finance/render-statement-pdf.ts`, `render-statement-xlsx.ts`, `statement-goldens.test.ts` | **Contoh penulis dan pola golden test** (tulis ulang)                                         | Ekspor Pembayaran, Komisi, dan pernyataan bulanan (PAY-11); dua pustaka itu sudah terbukti di sana                                                                                                                                               |
| **Tagihan dan langganan**: penggunaan ulang invoice, penyelesaian paket                                                                                                                                                            | `packages/billing`                                                                                               | **Kaji dulu** (belum dibaca dalam)                                                            | Tagihan komisi bulanan dan langganan Emas; cek kecocokan sebelum memutuskan                                                                                                                                                                      |
| **Alat Rapikan Catatan Keuangan**: buku kas pemilik UMKM (masuk keluar, kategori, bacaan foto dan CSV oleh AI), laporan Laba Rugi dan Arus Kas                                                                                     | `packages/journeys/src/finance-reports`, `tool-finance-ledger.ts`, `docs/features/tools/finance-ledger.md`       | **Tidak diambil sekarang**                                                                    | Itu pencatatan milik pemilik usaha, bukan pembukuan komisi Servana dan bukan data pembayaran Pay. Laporan Laba Rugi merchant sudah ada di Studio (`src/server/pnl`). Bisa menjadi ide fitur nanti (ekspor pembayaran Pay ke alat itu)            |
| Journeys, lapisan AI, koin dan kredit, flag                                                                                                                                                                                        |                                                                                                                  | **Tidak**                                                                                     | Tidak terkait                                                                                                                                                                                                                                    |

**Yang masih harus dibangun baru** (belum ada di mana pun): perjanjian komisi dan tarif berjenjang waktu, entri komisi dari event Pay, pernyataan dan tagihan komisi, daftar pembayaran, refund, dan pembatalan untuk akunting merchant, serta penyamaran data pelanggan.

**Kepemilikan dan penggunaan:** repo itu milik perusahaan UMKMall (organisasi GitHub `UMKMall`); owner membuatnya dan menyatakan boleh memakainya (11 Nov 2026). Kode yang nanti dipindahkan ke repo ini ditulis di PR dengan sumber berkasnya, dan pustaka pihak ketiga yang ikut (mis. pdfkit, exceljs) dicek lisensinya. Sampai kartu PAY-11 dikerjakan, tidak ada kode yang disalin.

## 20. Cara memperbarui

Perbarui kartu PAY-xx di sini dan `docs/ROADMAP.md` bersama setiap PR dibuka, digabung, atau keputusan berubah (aturan PRD). Perubahan arsitektur ditulis lebih dulu di `docs/DECISIONS.md`.

Riwayat: 10 Nov 2026, rencana pertama (PAY-00, issue #1195), berdasarkan dokumentasi resmi Midtrans, Xendit, dan doit.id yang dibaca pada tanggal itu.

Riwayat: 11 Nov 2026, irisan PAY-06a (issue #1201): Singapay dipilih owner untuk uji sandbox lebih dulu. Hanya URL notifikasi Transaction (Money In) yang dipakai; kedaluwarsa lewat `expires_at` kita dan cek status. Kunci hanya dari variabel lingkungan `SINGAPAY_*`. Singapay mewajibkan IP server terdaftar dan QRIS-nya tidak idempoten (satu panggilan generate = satu QR), jadi kegagalan generate tidak diulang otomatis.
