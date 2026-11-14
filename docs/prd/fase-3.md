# PRD Servana, Fase 3: jaringan besar (awal)

*Diperbarui 7 November 2026. Pemilik: PM ordering. Issue #1065. Baru dua kandidat ringan yang ditulis; fitur Fase 3 lain ada di `docs/ROADMAP.md` bagian 8.*

## 1. Ringkasan

Fase 3 membuka pasar 100+ outlet. Gerbang G2: Fase 2 terbukti dipakai, yaitu Nostro melayani tamu sungguhan beberapa minggu. Sejak 8 Nov 2026 gerbang itu tidak lagi menahan kode (lihat bagian 2); KDS (FASE3-01) mulai dikerjakan.

## 2. Keputusan yang berlaku

| Tanggal | Keputusan | Dari |
| --- | --- | --- |
| 7 Nov 2026 | Tulis PRD KDS dan prediksi sekarang. | Owner |
| 8 Nov 2026 | Jangan menunggu Nostro; semua jalur jalan paralel, termasuk KDS. G2 tidak lagi menahan kode (#1120). KDS di #1119. | Owner |
| 7 Nov 2026 | Nostro diluncurkan dulu lewat bayar di kasir (ROADMAP bagian 13). | Owner |

## 3. Kartu fitur

### FASE3-01: Layar dapur (KDS) dengan timer (P3, PRD P2)

| Dimensi | Status |
| --- | --- |
| Status keseluruhan | Kode selesai di development (issue #1119); uji di dapur sungguhan belum |
| Kode, unit, E2E, QA, prod | Server (#1128) dan UI (Studio Dapur, `/kds`, kode layar, wake lock, suara, manual `docs/manual/kds-layar-dapur.md`) sudah di `development` (masuk lewat #1164). Unit dan DOM: `tests/kds-*.test.ts`. E2E, QA di tablet dapur Nostro, dan prod belum. Rencana: `docs/plans/2026-11-08-1119-layar-dapur-kds.md` |
| Desain (Figcraft) | Selesai (8 Nov 2026) | File «Refactor UI Order», 4 frame «ROB KDS», asumsi tablet landscape 1280x800; stasiun ditandai ASUMSI; batas menit usulan untuk diuji. Tautan lihat: `servana-design/fase-berikutnya/README.md` |

- **Masalah:** kini dapur menerima tiket cetak dan status per item dari Counter. Dapur ramai butuh layar yang menunjukkan antrean, umur pesanan, dan item yang terlambat.
- **Sudah ada:** status dapur per item di Counter, WebSocket, tiket dapur.
- **Cakupan usulan:** daftar pesanan terbuka per cabang urut waktu, timer per pesanan, tandai item siap, filter per stasiun (ASUMSI: stasiun belum ada di model data).
- **Layar selalu menyala (owner, 8 Nov 2026):** wake lock dengan cadangan, layar penuh, sambung ulang dengan umur data, pulih lewat kode layar per cabang tanpa login ulang (memakai `ordering_devices` bertipe `kitchen_display`, tanpa migrasi baru), pewaktu bersih untuk berhari-hari, suara yang dapat dimatikan. Frame tambahan «menunggu desain»: indikator koneksi, ajakan ketuk awal suara, petunjuk layar tidak tidur, halaman kode layar. Rincian di rencana.
- **Warna brand (owner, 8 Nov 2026):** KDS memakai turunan gelap dari warna brand cabang (`darkBg`, `darkCard`, `darkLine`, `primaryOnDark` 7:1 di `palette.ts`); warna status tetap; struk printer hitam putih. Rincian di rencana.
- **Keputusan rencana (8 Nov 2026):** KDS berupa halaman Studio per cabang dan halaman `/kds` untuk tablet, tanpa tabel tiket baru; stasiun tidak masuk PR pertama (ASUMSI, lihat rencana).
- **Di luar cakupan:** pengurutan otomatis antar stasiun, integrasi printer baru.
- **Pertanyaan terbuka:** apakah Nostro memakai layar tambahan di dapur? Perangkat apa? Perlu jawaban owner sebelum desain.

### FASE3-02: Prediksi penjualan per jam dan saran belanja (A2, PRD P0)

| Dimensi | Status |
| --- | --- |
| Status keseluruhan | Belum |
| Kode, unit, E2E, QA, prod | Belum |
| Desain (Figcraft) | Belum |

- **Masalah:** owner membeli bahan dan menjadwalkan produksi berdasarkan perasaan.
- **Sudah ada:** resep/BOM dan stok bahan (#150), riwayat pesanan per cabang.
- **Cakupan usulan:** perkiraan penjualan per jam per cabang dari riwayat, diterjemahkan lewat resep ke kebutuhan bahan, ditampilkan sebagai saran, bukan perintah.
- **Syarat data:** butuh riwayat pesanan sungguhan. Nostro belum punya, jadi kartu ini tidak bisa dibuktikan sebelum beberapa minggu data masuk. Akurasi yang bisa dicapai belum diketahui (ASUMSI), sehingga metriknya harus ditetapkan setelah data ada.
- **Aturan fitur AI:** saran harus bisa dijelaskan dan tidak boleh mengarang angka (ROADMAP bagian 15).

## 4. Risiko

- Membangun sebelum ada data nyata menghasilkan fitur yang tidak teruji.
- KDS menambah satu perangkat di dapur; biaya dan penerimaan staf belum diketahui.

## 5. Cara memperbarui

Perbarui kartu dan `docs/ROADMAP.md` bersama setiap PR atau keputusan. Tautan Figcraft tidak ditulis di repo (lihat `docs/prd/README.md`).

## 6. Riwayat

- 7 Nov 2026: dokumen dibuat (#1065).
