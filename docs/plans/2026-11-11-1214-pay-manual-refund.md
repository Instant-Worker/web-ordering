# Refund manual selesai di Servana Pay (#1214)

## Problem

PAY-05a: Singapay tidak punya API refund, jadi setiap refund (otomatis atau diminta klien) menjadi `pending_manual`. Staf mengembalikan uang di dashboard gateway, dan Pay belum punya cara mencatat bahwa itu sudah dilakukan: payment tetap `paid`, ledger tidak mencatat uang keluar.

## Research

PRD bagian 10, aturan 4 dan 6. Penyelesaian refund gateway di `executeRefund` sudah menulis ledger, memindahkan payment, dan mengirim event; langkah itu dipakai bersama (`settleSucceeded`), bukan disalin.

## Keputusan yang dibuat di sini

- `POST /v1/refunds/{id}/complete` dengan `note` wajib (siapa, bagaimana). Hanya refund `pending_manual`; yang sudah selesai manual dijawab 200 tanpa perubahan; status lain 409 `refund_not_manual`.
- Siapa dan kapan masuk `audit_log` (append-only) bersama catatan; tanpa kolom baru, jadi tanpa migrasi.
- Ledger `refund` dengan `source = manual` dan `ref = manual:<refund_id>` (indeks unik ledger menjaga satu entri).
- Payment yang dibatalkan otomatis (bayar telat) tetap `cancelled`; refund payment kedua (bayar ganda) tidak mengubah payment.
- Izin staf (Studio, `finance.*`) belum ada: sementara klien mana pun yang punya hak merchant bisa memanggilnya. Studio (PAY-07) membatasinya ke staf.

## Verification

`services/pay`: `npm run check`, 60 uji (3 baru: penyelesaian sekali dengan ledger/audit/event, penolakan status salah / merchant lain / catatan kosong, payment batal otomatis tetap batal).
