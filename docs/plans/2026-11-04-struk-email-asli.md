# Struk lewat email untuk pesanan sungguhan (lanjutan #834/#835)

Owner memilih (a): email struk sungguhan dibuat. Aturan dari PM CRM ada di bagian Research. Berdiri di atas `ReceiptDetail` dari #835 (PR itu harus merge dulu; PR hygiene menolak PR bertumpuk).

## Problem

Struk asli hanya terkirim lewat WhatsApp. Tamu yang punya email terkonfirmasi tidak mendapat salinan dengan rincian pesanan, dan owner bertanya mengapa tidak ada detail dan tautan struk. Email tes sudah memuat rincian (#835), tetapi jalur asli belum membuatnya.

## Research

- Struk WhatsApp dirakit oleh `queueReceipts` (`src/server/crm/receipts.ts`), dari `OrderSnapshot.receipts` yang dibangun sisi pemesanan (`dueReceipts`, `buildOrderSnapshot`). CRM tidak membaca tabel pesanan (ADR-018); rincian email harus datang dari snapshot.
- Pesan email transaksional tidak butuh izin promo (`needsPromoConsent` hanya untuk promo atau pesan otomatis). Alamat harus terkonfirmasi: aturan PM CRM, jadi dipilih sendiri dari `crm_identities.verified_at`, bukan dari alamat pesanan.
- `crm_messages.reward` sudah menyimpan kartu kode untuk email; struk memakai pola yang sama dengan kolom `receipt` (jsonb) agar bentuk email dirakit saat kirim dan rincian tersimpan sebagai catatan audit.
- Bill meja: satu struk per bill, dibawa pesanan pertama yang punya nomor tamu (`billCarrierOf`). Email mengikuti: satu email per bill berisi semua pesanan bill, biaya, dan total bill dari `table_sessions`.
- Kuota Resend (keputusan PM CRM, 4 Nov): 100 email per hari berlaku untuk seluruh platform, bukan per merchant. Satu anggaran harian bersama: `EMAIL_DAILY_LIMIT` (bawaan 100) dan cadangan struk `EMAIL_RECEIPT_RESERVE` (bawaan 30). Struk didahulukan dan boleh memakai seluruh anggaran; email lain (promo dan pesan otomatis) hanya sisa dikurangi cadangan. Anggaran habis: email menunggu hari berikutnya (batas hari 00.00 UTC, asumsi), `send_after` ke tengah malam UTC dengan alasan di riwayat pesan ("Ditunda: batas email harian platform sudah tercapai. Dikirim otomatis besok.") dan status "Menunggu dikirim" di Studio. Hanya email dari `crm_messages` yang dihitung; email akun lain (undangan staf, konfirmasi alamat) belum.
- Migrasi: 0127 bebas (dicek 4 Nov; 0125 dan 0126 dipakai bagian e CRM-WA, 0131 oleh PR lain).

## Principles that apply

`process.md` (migrasi, jalur kirim pesan), `testing.md`, `data-security.md` (alamat email tamu tidak masuk log), CLAUDE.md (idempotensi, `merchant_id`, rupiah integer, validasi di batas).

## Desain (Figcraft)

Tata letak email mengikuti kanvas email #539 dan blok struk dari #835. Tinjauan desainer atas email struk sudah dilakukan (gambar di folder review `struk-email-838-*`); temuannya dikerjakan di #835 dan #838. **Syarat sebelum `EMAIL_RECEIPTS` dinyalakan: tinjauan desainer di lebar HP atas versi terakhir** (diminta PM CRM). Tidak ada token atau URL pribadi yang disalin ke dokumen ini.

## Units

1. **Migrasi 0127** `crm_messages.receipt jsonb` dan tipe `db:types`.
2. **Snapshot**: `OrderSnapshot.emailReceipt` (`ReceiptDetail`) dibangun di sisi pemesanan: item pesanan (tanpa yang dibatalkan), diskon, biaya tidak inklusif, pembulatan, total; bill meja: semua pesanan bill dan total bill.
3. **Antrean** `queueEmailReceipts` (`src/server/crm/receipt-email.ts`), dipanggil sesudah `queueReceipts` di transaksi yang sama.
   - Hanya bila `EMAIL_RECEIPTS=on` (saklar induk; bawaan mati) dan merchant tidak mematikan "Kirim struk lewat email" di Studio (diubah 6 Nov 2026, issue #923; ambang 5 Nov 2026 09.00 WIB dihapus karena sudah lewat). `send_after` = sekarang + 2 menit.
   - Hanya bila struk WhatsApp jatuh tempo untuk pesanan ini (WA kanal utama dan lebih dulu: email menunggu 2 menit).
   - Hanya ke alamat terkonfirmasi terbaru pelanggan; bukan pelanggan uji; tanpa izin promo; tanpa baris promo.
   - Kunci idempotensi: `receipt-email:<orderId>` atau `receipt-email:bill:<billId>`.
   - Anggaran email harian bersama dipakai saat kirim (`email-budget.ts`), bukan saat antre.
4. **Kirim**: dispatcher membaca `receipt`, memakai `composeEmail({ receipt })`; rincian rusak (tanpa nomor, total, tautan) tidak terkirim.
4a. **Isi (ulasan desainer)**: judul "Pesanan #A-133" (bill: "Pesanan Meja 7"), tanpa nama toko; dua baris kecil "Cara pesan" dan "Bayar" hanya bila datanya ada di pesanan; tautan polos "Buka struk" di bawah tombol (URL penuh hanya di teks plain); garis di atas Total; jarak bawah item. Jumlah baris sama dengan subtotal: `line_total` induk tidak memuat pilihan berbayar (`place.ts` menjumlahkannya untuk halaman tamu), jadi pilihan ditampilkan sebagai baris sendiri dan tidak dihitung dua kali; ada tes penjaga.
5. **Tes penjaga**: satu per aturan di atas (`tests/crm-receipt-email-flow.test.ts`).
6. Dokumen: ADR-071 catatan, kartu PRD, ROADMAP, `docs/TELEMETRY.md` bila ada peristiwa baru.

## Keputusan: tanpa List-Unsubscribe

Struk adalah pesan transaksional (bukti pembayaran), bukan promo. `buildEmail` hanya memasang `List-Unsubscribe` dan `List-Unsubscribe-Post` (RFC 8058) pada promo, dan itu tetap: tombol "berhenti" di klien email akan membuat tamu mengira berhenti dari struk, padahal berhenti dari promo tidak menghentikan struk. Tamu yang meminta berhenti dari pesan akun tetap dihormati (`accountMessagesStopped`). Footer memuat alasan "Email ini dikirim karena kamu pelanggan ..." tanpa tautan berhenti promo.

## Tidak termasuk

Tamu dengan email terkonfirmasi tetapi tanpa nomor HP: tidak perlu jalur khusus, karena nomor HP wajib di checkout (keputusan PM CRM, 4 Nov). Tombol "Kirim ulang struk ke email" di Counter.
