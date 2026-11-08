# Layar periksa pengaturan Kak Servi, ROB-12 (#1109)

## Problem

Kak Servi punya pengaturan di Web, WhatsApp, Kuota, dan Cabang > Cara pesan. Saklar «Panggil staf» menyala tetapi tombol tidak tampil bila «Panggil pelayan» mati; merchant baru mudah salah konfigurasi. Yang menyadari: pemilik kafe baru (persona simulasi, bukan uji pengguna).

## Research

- `src/server/order/wa/readiness.ts` sudah menghitung `number` dan `stores` per muat, tanpa menyimpan apa pun; dipakai ulang.
- `listStoreWeb` (`src/server/robot/settings.ts`) sudah menghitung `tableCall` (ready, mode, service, no_channel) dari saluran Makan di tempat; dipakai ulang untuk baris «Panggil staf».
- Kuota: `getWebQuotaStatus`, `getQuotaStatus`, `listStoreQuotas`. Tidak ada migrasi: semua kolom ada.
- Komentar issue benar: tidak ada tab Info cabang di Kak Servi, jadi baris itu menunjuk ke menu Cabang. Tidak dibuat layar kedua dari kartu «Siap menerima pesanan» di tab WhatsApp (isinya khusus WhatsApp: pembayaran dan menu); tab baru memakai ulang fungsi yang sama.

## Principles that apply

`docs/prd/README.md` gerbang kesiapan; `CLAUDE.md` (query scoped `merchant_id`, tanpa migrasi, teks Indonesia sehari-hari); `docs/CONTENT_STANDARDS.md`.

## Desain (Figcraft)

Spesifikasi `servana-design/fase-berikutnya/README.md` bagian «Kak Servi #1109 periksa pengaturan» (alur Pemilik baru, kasus tepi, panduan, ukur); frame «ROB PANDUAN» dan «ROB TINJAUAN persona». Persona adalah simulasi.

## Units

1. `src/server/robot/check.ts`: `getKakServiChecks`, lima baris (Info cabang, Kak Servi di halaman pesan, «Panggil staf», Nomor WhatsApp opsional, Kuota). Tes: `tests/kak-servi-check.test.ts`.
2. Tab «Periksa» (`kak-servi/periksa/page.tsx`): ringkasan, daftar, tautan 48 px, keadaan gagal muat (`role="alert"`). Hanya membaca; mengikuti izin `wa_order.manage`.
3. Teks bantuan di layar dan `docs/manual/ordering/kak-servi-periksa.md`.

## Definition of Done

- [x] Satu daftar: saklar web, «Panggil staf», nomor WhatsApp, kuota, Info cabang; tiap baris Siap atau apa yang kurang, dengan tautan.
- [x] Tidak menulis apa pun (tes «reads only»).
- [x] Semua siap menampilkan ringkasan; gagal muat menampilkan pesan dan langkah; tanpa izin `wa_order.manage` halaman tidak ditemukan seperti tab lain.
- [ ] Ukur (setelah rilis, tanpa instrumen baru): merchant baru dari buka Kak Servi sampai baris wajib Periksa Siap dalam 10 menit tanpa bantuan, dicatat dengan stopwatch pada sesi QA dengan pemilik nyata; jumlah pertanyaan ke staf Servana soal Kak Servi yang tidak tampil. Ambang masih usulan.

## Verification

`npx tsc --noEmit`, `npx eslint`, `TEST_DATABASE_URL=... npx vitest run kak-servi-check wa-order-readiness`. Tangkapan layar 390 px belum ada.
