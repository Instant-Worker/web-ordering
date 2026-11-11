# Adapter Singapay sandbox (#1201)

## Problem

Owner mau mulai implementasi pertama Singapay di sandbox. Rencana Servana Pay (`docs/prd/payment-service.md`) belum punya kode: PAY-02 (inti Pay) belum ada. Pembayaran Midtrans hidup di `src/server/payments/midtrans/` dan memang akan dipindah ke Pay (bagian 6.1).

## Research

- Kontrak: `src/lib/integrations/payment-provider.ts` (`PaymentProvider`, `createQrisCharge`, `getStatus`). Adapter Midtrans (`midtrans/adapter.ts`) dan rute notifikasinya jadi pola.
- Dokumen Singapay (dibaca 10 Nov 2026): token v1.1 dengan X-Signature, QRIS dinamis `generate-qr` (tidak idempoten, id numerik sendiri), `inquiry-status/{id}`, webhook `qris-acquirer-transaction` ditandatangani HMAC-SHA512 (string `POST:endpoint:token:sha256(body):timestamp`). IP server harus terdaftar.
- Tidak ada Singapay di matriks 6.2; ditambahkan sebagai kartu PAY-06a.

## Principles that apply

`data-security.md` (kunci hanya dari lingkungan, redaksi log), `testing.md` (transport palsu, tanpa jaringan), CLAUDE.md: uang integer rupiah, order paid hanya dari notifikasi terautentikasi atau cek status server, idempotensi.

## Desain (Figcraft)

No UI.

## Units

1. Kontrak: `QrisCharge.providerTransactionId` dan argumen kedua opsional `getStatus` (Singapay butuh id-nya sendiri). Midtrans tidak berubah.
2. `singapay/` (config, transport, signature, notification, adapter) + `tests/singapay.test.ts`.
3. Rute `POST /api/payments/singapay/notification`: verifikasi tanda tangan, rate limit, log terredaksi. Belum mengubah payment/order.
4. `.env.example`, kartu PAY-06a, ROADMAP.

Mengikuti rencana: kode tetap di web-ordering di sebelah Midtrans (seperti Midtrans, dipindah ke Pay di PAY-03/08), bukan di service baru yang belum ada.

## Definition of Done

- [ ] Token, QRIS, status, dan tanda tangan webhook teruji tanpa jaringan.
- [ ] Production ditolak; tanpa `SINGAPAY_*` rute menjawab 503 dan adapter tidak dibuat.
- [ ] Tidak ada nilai kunci di repo.

## Verification

`npx vitest run tests/singapay.test.ts tests/midtrans*.test.ts`, `tsc --noEmit`, eslint. Uji sandbox sungguhan menunggu IP terdaftar.

## Rollout

Tidak ada migrasi. Env di Coolify: `SINGAPAY_CLIENT_ID`, `SINGAPAY_CLIENT_SECRET`, `SINGAPAY_API_KEY`, `SINGAPAY_HMAC_KEY`, `SINGAPAY_ACCOUNT_ID`. Dashboard Singapay: Transaction (Money In) Notif URL `https://<host>/api/payments/singapay/notification`, IP server didaftarkan. Rollback: revert PR.

## Plan review

Risiko: kunci HMAC webhook (dokumen bilang client secret, dashboard punya "HMAC Validation Key"); keduanya diterima sampai ada pengiriman nyata. Zona tanggal tanda tangan token tidak disebut dokumen; Jakarta dulu, lalu UTC.
