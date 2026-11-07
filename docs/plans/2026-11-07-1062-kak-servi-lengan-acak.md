# ROB-06a: pembagian acak tiga lengan untuk tawaran Kak Servi (#1062)

## Problem

ADR-107 menuntut nilai tawaran dibuktikan dengan pembagian acak, bukan sebelum dan sesudah. Semua tamu web kini mendapat tawaran, jadi tidak ada pembanding. Pekerjaan ini membagi tamu ke pembanding, inti dan penuh dan menyimpan lengannya; laporan Hasil adalah ROB-06b.

## Research

- `src/server/robot/offer-service.ts`: `subjectHash` (HMAC dengan `CRM_UNSUBSCRIBE_SECRET`) dan `offerForWeb`, satu-satunya tempat tawaran web dibuat; cookie sesi dari `web-session.ts`, hanya diset oleh route.
- `src/server/robot/offers.ts`: `enabledWays` dan tiga cara yang sudah dibangun (pelengkap, sering bareng, konteks) adalah cara 1, 2 dan 8, jadi inti dan penuh kini sama; beda muncul saat ROB-05b dan seterusnya menambah cara.
- Halaman menu (RSC) tidak bisa mengisi cookie, jadi lengan ditetapkan lewat route baru yang dipanggil tombol Kak Servi.
- Pola penautan: `linkAcceptedOffers` (`src/server/order/offer-link.ts`) menautkan tawaran diterima ke pesanan dari id yang dikirim peramban dan diperiksa server per merchant. Lengan memakai pola yang sama.

## Principles that apply

`CLAUDE.md`: kueri berskop `merchant_id`, validasi di batas, tanpa id sesi atau nomor mentah di log. `data-security.md` (migrasi baru, hash berkunci). `testing.md`.

## Desain (Figcraft)

Tanpa layar baru. Studio: satu pilihan di tab Aturan tawaran. Tamu: tombol Kak Servi tidak tampil untuk pembanding.

## Units

1. **Migrasi 0153**: bobot di `robot_settings` (bawaan 0/0/100 = tanpa pembagian), tabel `robot_arm_assignment` (satu baris per merchant, kanal dan hash, ditulis sekali), kolom `arm` di `robot_offer_log` dan `robot_arm` di `orders`.
2. **Inti** (`src/server/robot/arms.ts`): `armFor` (12 digit heksa pertama hash, per sepuluh ribu), `assignArm` (tulis sekali), `waysForArm`, `splitActive` (tidak berlaku bila tingkat mati), tiga pilihan siap pakai: tidak dibagi, masa pembuktian 50/25/25, pembanding tetap 10/45/45.
3. **Tawaran**: `offerForWeb` memberi pembanding nol tawaran dan inti hanya cara 1, 2, 8; mencatat lengan di log. `armForWeb` dan route `POST /order/<slug>/kak-servi/arm` menetapkan lengan sebelum chat bisa dibuka; tombol tidak tampil untuk pembanding atau bila pencarian gagal.
4. **Pesanan**: peramban mengirim id penetapan; `stampOrderArm` menulis lengannya ke `orders.robot_arm` bila id itu milik merchant yang sama (pesanan uji tidak ditandai).
5. **Studio**: tiga pilihan radio di tab Aturan tawaran, disimpan bersama tingkat.

## Definition of Done

- [ ] Pembagian stabil dan sebaran mendekati bobot (tes pada 20.000 hash).
- [ ] Pembanding tidak melihat tawaran dan tidak ada baris log; inti hanya cara 1, 2, 8.
- [ ] Tanpa efek bila tingkat mati atau pembagian tidak dipilih.
- [ ] Penetapan dan bobot berskop merchant; pesanan merchant lain tidak ditandai.
- [ ] Laporan Hasil tidak dibangun.

## Verification

`tests/robot-arms.test.ts`, `tests/offer-link.test.ts`, `tests/robot-settings.test.ts`, `tests/robot-offer-service.test.ts` dengan `TEST_DATABASE_URL`; `npx tsc --noEmit`; `npx eslint`.

## Rollout

Migrasi 0153 hanya menambah. Bawaan sama dengan perilaku sekarang (tidak dibagi). Nostro dinyalakan dengan memilih «Masa pembuktian» di tab Aturan tawaran setelah tingkat tawaran dinyalakan. Mundur: pilih «Tidak dibagi»; semua tamu kembali mendapat tawaran penuh dan penetapan lama tidak dipakai.

## Plan review

- Pembanding tanpa tombol berarti tidak ada chat sama sekali (sesuai ADR-107: tanpa tombol, tanpa tawaran). Pembagian berlaku per sesi peramban; tamu yang menghapus cookie bisa ditetapkan ulang, batas yang diterima dari desain intention-to-treat per sesi.
- Id penetapan dari peramban dapat dipalsukan; akibatnya hanya salah ukur untuk tamu itu sendiri, tidak ada akses data. Dicatat sebagai asumsi.
- Pesanan lewat jalur WhatsApp belum ditandai (ROB-05g).
