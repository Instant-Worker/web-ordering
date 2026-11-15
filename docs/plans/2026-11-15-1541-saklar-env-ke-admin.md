# Pindahkan saklar env yang layak ke pengaturan platform (#1541)

## Problem

Owner lebih suka mengatur saklar dan batas lewat Admin, bukan env di Coolify. Audit #1537 (`docs/ops/env-flags.md`) menandai lima variabel sebagai "pindah". Hasil yang diharapkan: owner mengubahnya di halaman Konfigurasi Servana Admin tanpa deploy, perilaku hari ini tidak berubah saat pindah, dan setiap perubahan tercatat.

## Research

- Tabelnya sudah ada. `db/migrations/0176_platform_settings.sql` membuat `platform_settings (key, value integer, updated_by, updated_at)` dan `platform_settings_history`. `src/server/platform/settings.ts` punya `PLATFORM_SETTINGS` (bawaan, min, max, label), `getSetting`, `changeSetting` (transaksi, riwayat, `platformAudit` aksi `platform_setting_changed`) dan `settingsFor` yang memisahkan peran: `manage` untuk kuota, `seeRate` dan `approve` untuk komisi. Jadi **tidak perlu tabel atau migrasi baru**.
- Nilai berupa integer. Saklar hidup/mati cukup 0 atau 1. Nama model dan daftar teks tidak muat; itu tetap env (keputusan deploy, bukan konfigurasi).
- Pembacaan env hari ini, semuanya sinkron dengan parameter `env` yang bisa disuntik di tes:
  - `EMAIL_RECEIPTS`: `src/server/crm/receipt-email.ts` (`emailReceiptsOpen`).
  - `EMAIL_DAILY_LIMIT`, `EMAIL_RECEIPT_RESERVE`: `src/server/crm/email-budget.ts` (`emailBudget`).
  - `AI_DAILY_LIMIT_PER_MERCHANT`, `AGENT_DAILY_LIMIT_PER_MERCHANT`: `src/server/limits.ts` (aturan batas per jenis).
- Pemanggil sudah punya koneksi DB di tempat yang sama (`messaging.ts`, `consumeRate`), jadi pembacaan jadi async tanpa membuka jalur baru.
- Tidak dipindah: `WA_PROMO_*` (empat variabel, sengaja tidak bisa diubah merchant, ADR-071, bentuknya rentang dan daftar), model AI, `COUNTER_LIVE`, `MIGRATE_ON_START`, `TRUSTED_PROXY_HOPS`, `PAY_ENVIRONMENT`. Saklar per toko di Studio: tidak ada env yang cocok; "Kirim struk lewat email" per merchant sudah ada di Studio.
- Agent: saklar per merchant sudah kolom `merchants.agent_admin_enabled` dan `agent_studio_enabled` (migrasi 0187, #1531). Itu tetap. Yang masuk tabel ini hanya batas harian agent per merchant. Daftar `AGENT_MERCHANT_SLUGS` diurus thread Agentic.
- Tes yang ada: `tests/` untuk `settings`, `email-budget`, `receipt-email`, `limits`. Dicek ulang saat tahap 1.

## Principles that apply

`general.md` (perubahan terkecil yang lengkap), area data dan keamanan (D: audit tiap perubahan, validasi di batas, peran), `testing.md` (T3: jalur gagal), `ponytail.md`.

## Desain (Figcraft)

Tahap 1: no UI. Tahap 2 menunggu board halaman Konfigurasi dari desainer; tautannya ditambahkan di sini begitu ada.

## Units

1. **Jenis saklar di `PLATFORM_SETTINGS`** (tanpa migrasi): tambah `kind: "flag"` (0 atau 1, tampil Hidup/Mati) dan lima kunci: `email_receipts_enabled` (bawaan 0), `email_daily_limit` (100), `email_receipt_reserve` (30), `ai_daily_limit_per_merchant` (100), `agent_daily_limit_per_merchant` (200). `parseSettingValue` dan `displaySetting` menangani jenis baru. Tes: parse, batas min/max, reset ke bawaan.
2. **Pembacaan dengan fallback env**: `getEffectiveSetting(db, key, env)` dengan urutan baris di tabel, lalu env (hanya selama masa peralihan), lalu bawaan kode. Karena env yang sekarang aktif tetap terbaca bila tabel kosong, tidak ada perilaku yang berubah. Env yang tidak valid diabaikan seperti hari ini. Tes: tiga lapis, env rusak, baris terhapus kembali ke env.
3. **Pasang di lima tempat baca** (`receipt-email.ts`, `email-budget.ts`, `limits.ts`) dengan koneksi DB yang sudah ada. Tes lama disesuaikan, ditambah tes bahwa mengubah nilai di tabel langsung berlaku pada panggilan berikutnya.
4. **Izin dan audit**: kelima kunci diedit dengan hak `manage` (owner dan admin); finance dan support tidak melihatnya. Audit memakai `changeSetting` yang sudah ada. Tes: peran tanpa hak ditolak, riwayat tertulis.
5. **UI Konfigurasi** (PR terpisah, menunggu board desainer): daftar per kelompok, jenis Hidup/Mati dan angka, label dan catatan memakai `docs/CONTENT_STANDARDS.md`, tombol "kembali ke bawaan".
6. **Hapus env** (PR terpisah, setelah owner mengisi nilai di Admin dan Hermes menghapus env di Coolify): buang lima variabel dari kode, `.env.example` dan `docs/ops/env-flags.md`.

## Definition of Done

- [ ] Dengan env dan tabel seperti hari ini, kelima nilai efektif sama dengan sebelum perubahan.
- [ ] Mengubah satu nilai lewat `changeSetting` langsung berlaku tanpa restart dan meninggalkan riwayat dan audit.
- [ ] Peran tanpa hak `manage` tidak bisa mengubah atau melihatnya.
- [ ] Setelah unit 6, tidak ada pembacaan env untuk kelima kunci.

## Verification

`npm run check`; berkas tes untuk settings, email-budget, receipt-email, limits; suite database untuk `changeSetting`. Tahap 2: tangkapan layar 360 px dan laptop.

## Rollout

Unit 1 sampai 4: tanpa migrasi, tanpa perubahan env, aman dirilis biasa. Unit 5: setelah desain. Unit 6: owner mengisi nilai di Admin, Hermes menghapus env di Coolify (hanya setelah nilai Admin terkonfirmasi), lalu PR hapus. Rollback tahap 1: revert; baris di tabel diabaikan.

## Plan review

- Koherensi: unit 1 sampai 4 menutup tiga kriteria pertama; unit 6 menutup yang terakhir.
- Kelayakan: tabel, riwayat, audit dan peran sudah ada, jadi rencana awal "tabel baru" diganti memperluas yang ada. Risiko: `email-budget` dan `limits` dipanggil dari jalur panas; satu pembacaan indeks primer per panggilan dianggap wajar, dan bila ukur menunjukkan beban, tambahkan cache beberapa detik di unit 3.
- Aturan: tidak menyentuh uang, pembayaran atau migrasi. Angka divalidasi di batas (min/max); nilai di luar batas ditolak, bukan dipotong.
- Koordinasi Agentic: saklar per merchant tetap kolom #1531; hanya batas harian agent memakai tabel ini.
