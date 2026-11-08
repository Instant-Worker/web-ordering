# ROB-06b: laporan Hasil per lengan di Studio (#1072)

## Problem

ROB-06a (#1062) membagi tamu web ke pembanding, inti dan penuh dan menandai pesanan dan log tawaran dengan lengannya, tetapi tidak ada tempat untuk membaca hasilnya. Tanpa laporan, aturan keputusan R3 (`kak-servi-riset-benchmark.md`) tidak bisa dipakai dan pembagian acak tidak ada gunanya.

## Research

- Data: `robot_arm_assignment` (sesi per lengan, `assigned_at`), `orders.robot_arm`, `is_test`, `payment_status`, `status`, `grand_total`; `robot_offer_log` (`way`, `arm`, `event` shown/accepted/declined/not_fit, satu baris per peristiwa, `UNIQUE (offer_id, event)`).
- Penetapan lengan tidak punya `store_id`, jadi sesi tidak bisa difilter per cabang tanpa migrasi (0155, tidak dibuat di PR ini).
- Pola Studio: `kak-servi/<tab>/page.tsx`, `requireWaOrderAccess`, `crm-tabs`, `crm-table`, `crm-kpi`.
- Tidak ada tabel keranjang; konversi keranjang ke pesanan tidak bisa diukur. Pengganti: pesanan per sesi.

## Principles that apply

`CLAUDE.md` (kueri berskop `merchant_id`, uang bilangan bulat rupiah), `testing.md` (hitungan uang dan aturan diuji), no-ai-slop untuk teks (kalimat netral, tidak mengklaim hasil).

## Desain

Tanpa desain baru: tab Hasil memakai tabel dan kartu `crm-*` yang ada, pilihan periode 7 atau 30 hari berupa tautan `?hari=`. Kosong yang jelas bila belum ada data, dengan penjelasan «Tidak dibagi».

## Units

1. `results-stats.ts` (murni): `welchLift`, `tCritical95`, `decide` (R3), ambang 250 pesanan lunas per kelompok dan batas 2 poin.
2. `results.ts`: satu pembacaan hanya-baca berskop merchant (sesi, pesanan, log tawaran).
3. Halaman `kak-servi/hasil` dan tab «Hasil».
4. Catatan #1069: `splitKeyOf` mengembalikan `custom`; tab Aturan tawaran menampilkan «Kustom» tanpa mengubah bobot.

## Definition of Done

- [ ] Rentang Welch cocok dengan contoh yang diketahui; R3 memberi tiga kalimat sesuai aturan.
- [ ] Pesanan uji, pesanan belum dibayar, pesanan batal dan merchant lain tidak masuk hitungan.
- [ ] Kosong yang jelas; tanpa migrasi.

## Verification

`tests/robot-results.test.ts` (dengan `TEST_DATABASE_URL`), `tests/robot-arms.test.ts`; `npx tsc --noEmit`; `npx eslint`.

## Rollout

Tidak ada migrasi dan tidak ada perubahan perilaku tamu. Mundur: revert PR.

## Plan review

- Bootstrap tidak dipakai (butuh pesanan mentah dan seed); Welch dari agregat SQL. Nilai pesanan condong ke kanan; syarat 250 pesanan per kelompok membuat rata-rata cukup mendekati normal.
- Ambang 250 diambil dari PRD (kenaikan 20 persen); memakainya sebagai syarat minimum adalah asumsi.
- Pesanan per sesi bukan konversi keranjang; dicatat di laporan dan PRD.
