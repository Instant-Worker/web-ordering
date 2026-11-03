# PRD Servana Order dan Studio, Fase 1: uang terlihat

*Diperbarui 3 November 2026. Pemilik dokumen: PM (lihat tiap fitur). Dokumen ini dibaca dan diperbarui oleh manusia dan agent; ikuti bagian "Cara memperbarui".*

## 1. Ringkasan

Fase 1 (epic #149) membuat owner melihat uang dan kecurangan tanpa ke outlet. Semua fitur sudah di main. Yang tersisa: uji persona putaran 2, QA putaran 3, uji akhir ringkasan WhatsApp oleh owner, dan daftar "harus beres sebelum peluncuran Nostro".

## 2. Tujuan dan hasil yang diukur

Owner satu sampai seratus outlet mengetahui laba, food cost, selisih kas, dan anomali kasir langsung dari HP.

| Metrik | Cara ukur |
| --- | --- |
| Owner membuka ringkasan WhatsApp minimal 5 dari 7 hari | Status baca WhatsApp |
| Selisih kas per shift turun dibanding 4 minggu sebelum deteksi aktif | Data shift Counter |
| Persentase item dengan resep lengkap di merchant pilot | Studio |
| Waktu tambah satu item lengkap dari HP | Telemetri Studio (ADR-029) |

## 3. Persona

| Persona | Kebutuhan |
| --- | --- |
| Owner satu outlet (G01) | Warung atau kafe kecil, hanya HP, tanpa POS atau POS dasar (mis. Bayu, Winda). Tidak mau belajar; butuh hasil dalam hitungan klik. |
| Owner jaringan 2 sampai 100 outlet (G05) | Laptop dan HP, punya manajer toko (mis. Sari, Irfan). Butuh salin menu, izin per cabang, laporan lintas cabang. |
| Staf operasional jaringan 100+ (G11, G12) | Menu massal, hak akses per cabang, audit. Bukan fokus Fase 1 dan 2 (484 dari 1000 persona simulasi punya 1 sampai 5 outlet). |
| Kasir baru, 19 tahun | Belum pernah memakai POS; memakai Servana Counter di tablet. |
| Manajer toko | Mengelola satu cabang; izin terbatas (bukan harga, staf, pembayaran, promosi). |
| Tamu | Memesan dari QR meja, QR bawa pulang, e-menu, atau WhatsApp; satu tangan, tanpa akun. |

## 4. Ruang lingkup

**Termasuk**

- Resep dan food cost, laba rugi, anomali kasir, ringkasan WhatsApp, satu alur bayar di kasir, tambah item dari HP, PIN manajer, onboarding, cabang dan salin menu.
- Perbaikan bug order tamu yang berisiko salah cabang atau hilang item.

**Tidak termasuk**

- Fitur Fase 2 dan 3.
- Pesanan ojol.
- Peluncuran Nostro sungguhan (butuh daftar di bagian 9).

## 5. Keputusan yang berlaku

| Tanggal | Keputusan | Dari |
| --- | --- | --- |
| 17 Okt | PRD dari riset 1000 persona (simulasi) jadi dasar roadmap; Fase 1, 2, 3. | Owner, PM ordering |
| 17 Okt | Void dan batal di Counter butuh PIN manajer; diskon di atas 20 persen butuh PIN; batal setelah dapur butuh alasan. | PM ordering |
| 18 Okt | Cabang baru bawaan "bayar di kasir" sampai PG tersambung; pesanan uji tidak masuk laporan, laba rugi, CRM, stok, dan ESB. | PM ordering |
| 19 Okt | Belum ada cabang aktif, jadi PR tidak ditahan demi melindungi toko prod; uji boleh memakai data prod, reset DB butuh persetujuan owner. | Owner |
| 19 Okt | Laba rugi: diskon voucher dan poin satu baris potongan, bukan biaya operasional. | PM ordering, PM CRM |
| 20 Okt | Pesanan ke ESB hanya setelah lunas, termasuk dibayar di kasir; pesanan Rp0 dianggap lunas. Pembayaran telat direfund atau dibatalkan otomatis (#489). | Owner |
| 3 Nov | Rotasi kunci yang pernah tertempel di chat tidak akan dilakukan; kunci yang ada tetap dipakai. | Owner |

## 6. Matriks progres per fitur

Kosakata status (dipakai di semua sel): **Selesai** (di main dan terbukti), **Ada** (artefak ada di main), **Ada di PR** (ada tetapi PR belum merge), **Sebagian**, **Berjalan** (sedang dikerjakan), **Belum**, **Ditunda** (sengaja diparkir, ada syaratnya), **N/A**. Jangan menulis status tanpa bukti: nomor PR, nama berkas tes, atau nama laporan QA.

| ID | Fitur | Status | Kode | Unit | E2E | QA | Desain | Prod |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ORD1-01 | Resep (BOM), stok bahan, food cost otomatis (P8, #150) | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Belum |
| ORD1-02 | Laba rugi per cabang (B7, #151) | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Belum |
| ORD1-03 | Deteksi anomali kasir (A7, #152) | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Belum |
| ORD1-04 | Ringkasan harian ke WhatsApp owner (A13, #153) | Sebagian | Selesai | Ada | Belum | Sebagian | Selesai | Belum |
| ORD1-05 | Satu alur bayar di kasir: tunai, EDC per terminal, QRIS (P12, #154) | Selesai | Selesai | Ada | Sebagian | Sebagian | Selesai | Sebagian |
| ORD1-06 | Tambah item dari HP kurang dari satu menit (U3, U7, #155) | Selesai | Selesai | Ada | Sebagian | Sebagian | Selesai | Belum |
| ORD1-07 | PIN manajer, void, dan refund (#158) | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Belum |
| ORD1-08 | Onboarding terpandu dan pesanan uji (B11, #159) | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Belum |
| ORD1-09 | Tambah cabang satu layar, meja dan QR, salin ke banyak cabang (B3, #160) | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Belum |
| ORD1-10 | Uji persona alur inti (#156) | Sebagian | N/A | N/A | N/A | Sebagian | N/A | Belum |
| ORD1-11 | Layar Jual dan peran Dapur (#688) | Selesai | Selesai | Ada | Belum | Selesai | Sebagian | Selesai |

## 7. Desain di Figcraft

Semua desain aktif ada di Figcraft: https://figcraft.instantserver.dev/ (menu File > Join live session, tempel tautan halaman). Satu file per halaman kanvas; tiap papan adalah satu frame bernama "Judul papan". Tautan hanya-lihat per halaman memuat token, jadi **tidak ditulis di repo**: lihat `/mnt/project-files/servana-design/figcraft-tautan.md` atau salinan PRD ini di `/mnt/project-files/servana-prd/prd/`, yang memuat tautan lengkap. Kanvas Claude lama (arsip, tetap ada sampai owner setuju) memuat papan yang sama.

**Halaman «Fase 1»**

| Frame | Dipakai oleh |
| --- | --- |
| F1 Resep & food cost | ORD1-01 |
| F1 Laba rugi per cabang | ORD1-02 |
| F1 Peringatan anomali kasir | ORD1-03 |
| F1 Ringkasan harian WhatsApp | ORD1-04 |
| F1 Counter: satu layar bayar + state | ORD1-05 |
| F1 Counter: tutup shift per cara bayar dan mesin EDC | ORD1-05 |
| F1 Tambah item cepat dari HP | ORD1-06 |

Tautan hanya-lihat: `{{FIG:Fase 1}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Fase 1»)

**Halaman «Alur inti»**

| Frame | Dipakai oleh |
| --- | --- |
| 3.2 Edit item + pratinjau tamu | ORD1-06 |
| 6.1 Batalkan item + izin manajer | ORD1-07 |
| 6.2 Pesanan lunas: batalkan & kembalikan uang | ORD1-07 |
| 1.1 Daftar | ORD1-08 |
| 1.2 Ceritakan usaha | ORD1-08 |
| 1.3 Masukkan menu dari foto | ORD1-08 |
| 1.4 Periksa hasil baca AI | ORD1-08 |
| 1.5 Daftar siap jualan | ORD1-08 |
| 2.1 Daftar cabang | ORD1-09 |
| 2.2 Cabang baru | ORD1-09 |
| 2.3 Meja & QR satu tempat | ORD1-09 |
| 4.1 Salin ke cabang lain | ORD1-09 |
| 4.2 Periksa perubahan | ORD1-09 |
| 4.3 Selesai + batalkan | ORD1-09 |
| 5.1 Counter: papan pesanan | ORD1-11 |

Tautan hanya-lihat: `{{FIG:Alur inti}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Alur inti»)

## 8. Rincian per fitur

### ORD1-01. Resep (BOM), stok bahan, food cost otomatis (P8, #150)

**Tujuan.** Owner melihat food cost per item dan stok bahan terpotong dari resep.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | Issue #150, ADR-051. Menu stok barang jadi dan bahan. |
| Unit test | Ada | `costing`, `costing-quantity`, `costing-studio`, `recipe-editor`, `stock-soldout`, `studio-stock` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-6: 14 lulus, 3 butuh pengguna, 5 tidak teruji (#455) |
| Desain (Figcraft) | Selesai | «Fase 1» / F1 Resep & food cost (HP) |
| Deploy dan uji prod | Belum | Uji prod khusus resep tidak tercatat; lihat `putaran-2-studio.md`. |
| Dokumen | Selesai | `docs/plans/2026-10-17-150-resep-food-cost.md` |

**Keputusan dan aturan produk**

- Resep disimpan Servana atau dibaca dari ESB untuk merchant ESB: belum diputuskan.

**Risiko**

- Biaya bahan salah memengaruhi laba rugi.

**Pertanyaan terbuka**

- Resep/BOM milik Servana atau ESB (owner, PM ordering).

**Langkah berikutnya**

- QA putaran 3.

**Pemilik.** Engineering; PM ordering.

### ORD1-02. Laba rugi per cabang (B7, #151)

**Tujuan.** Owner melihat laba rugi per cabang tanpa ke outlet.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-052. Diskon voucher dan poin satu baris potongan "Diskon voucher dan poin". |
| Unit test | Ada | `pnl`, `pnl-proration`, `pnl-cost-amount`, `studio-reports` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-12: 14 lulus, 6 tidak teruji (#497) |
| Desain (Figcraft) | Selesai | «Fase 1» / F1 Laba rugi per cabang |
| Deploy dan uji prod | Belum | Tidak tercatat. |
| Dokumen | Selesai | `docs/plans/2026-10-17-151-laba-rugi.md` |

**Keputusan dan aturan produk**

- Nilai poin yang masih beredar tampil di laba rugi atau tidak: belum diputuskan.

**Pertanyaan terbuka**

- Poin beredar di laba rugi sesudah Fase 1 (owner, PM CRM).

**Langkah berikutnya**

- QA putaran 3.

**Pemilik.** Engineering.

### ORD1-03. Deteksi anomali kasir (A7, #152)

**Tujuan.** Owner melihat void, diskon, refund, laci, dan selisih kas yang janggal, dengan bahasa netral.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-053; anomali perolehan poin berulang ditambah #610. |
| Unit test | Ada | `shift-anomalies`, `shift-anomaly-rules`, `shift-anomaly-names` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-13: 3 lulus, 1 gagal, 19 tidak teruji |
| Desain (Figcraft) | Selesai | «Fase 1» / F1 Peringatan anomali kasir |
| Deploy dan uji prod | Belum | Tidak tercatat. |
| Dokumen | Selesai | ADR-053 |

**Keputusan dan aturan produk**

- AI tidak menuduh kasir; owner memberi label; tidak ada tindakan otomatis ke staf. Ambang 3 masih asumsi, ditinjau setelah 30 hari data nyata.

**Risiko**

- Salah menuduh kasir.

**Langkah berikutnya**

- QA putaran 3 untuk 19 kasus yang belum teruji.

**Pemilik.** Engineering; QA.

### ORD1-04. Ringkasan harian ke WhatsApp owner (A13, #153)

**Tujuan.** Owner membuka ringkasan WhatsApp minimal 5 dari 7 hari.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Sebagian | Kode selesai, uji akhir owner menunggu |
| Progres kode | Selesai | ADR-054; #330 kata kunci AKTIFKAN RINGKASAN; LID sender diperbaiki (#563, #582, #596 ditutup). |
| Unit test | Ada | `owner-summary`, `owner-summary-content`, `owner-summary-schedule`, `owner-summary-actions` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-14: 13 lulus, 1 gagal (#501), 10 tidak teruji |
| Desain (Figcraft) | Selesai | «Fase 1» / F1 Ringkasan harian WhatsApp |
| Deploy dan uji prod | Belum | Owner menambah nomor uji sebagai penerima dan mengirim AKTIFKAN RINGKASAN ke nomor pengirim Servana. |
| Dokumen | Selesai | `docs/plans/2026-10-17-153-daily-summary.md` |

**Keputusan dan aturan produk**

- Konsen WA dikunci permanen setelah 4 undangan tanpa jawaban; satu-satunya jalan keluar adalah AKTIFKAN RINGKASAN dari penerima.

**Risiko**

- Nomor pengirim OpenWA tidak resmi.

**Langkah berikutnya**

- Owner menyelesaikan uji akhir; baris settlement ditambah di ORD2-03.

**Pemilik.** Owner; QA.

### ORD1-05. Satu alur bayar di kasir: tunai, EDC per terminal, QRIS (P12, #154)

**Tujuan.** Kasir menerima pembayaran dari satu layar; pesanan yang dibayar di kasir masuk dapur, stok, dan ESB setelah lunas (#442).

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-055; #442 (ADR-028 amandemen); #489 pembayaran telat (ADR-074). |
| Unit test | Ada | `counter-edc-terminals`, `counter-qris`, `counter-pay-first-kitchen`, `counter-till-limit`, `pos-paid-only`, `nothing-due`, `payment-fallback`, `midtrans-payments`, `payments-tick` |
| Automation / E2E | Sebagian | `e2e/order-to-crm.spec.ts`: bayar tunai pas lalu status "Lunas" di halaman tamu. |
| QA manual | Sebagian | CTR-4: 21 lulus, 1 gagal, 4 butuh pengguna, 12 tidak teruji (#404); ORD-5: 15 lulus, 7 tidak teruji |
| Desain (Figcraft) | Selesai | «Fase 1» / F1 Counter: satu layar bayar + state (tunai, QRIS, EDC); «Fase 1» / F1 Counter: tutup shift per cara bayar dan mesin EDC |
| Deploy dan uji prod | Sebagian | QRIS dan refund otomatis perlu uji sandbox Midtrans (#489); belum ada payment gateway disetujui. |
| Dokumen | Selesai | ADR-055 |

**Keputusan dan aturan produk**

- Pesanan ke ESB hanya setelah lunas; pesanan Rp0 dianggap lunas; pembayaran gagal tidak pernah dihidupkan lagi.
- Cabang baru bawaan "bayar di kasir" sampai PG tersambung.

**Risiko**

- PG belum disetujui owner.

**Pertanyaan terbuka**

- Kapan PG disetujui.

**Langkah berikutnya**

- Uji sandbox refund dan cancel otomatis Midtrans saat PG ada.

**Pemilik.** Engineering; INTEGRASI.

### ORD1-06. Tambah item dari HP kurang dari satu menit (U3, U7, #155)

**Tujuan.** Owner menambah item lengkap dari HP dengan pratinjau tamu.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | Tambah cepat; #418 (input harga "25.000,5" salah) ditutup. |
| Unit test | Ada | `menu-quick-add`, `quick-add-double-tap-dom`, `dish-preview`, `dish-preview-phone`, `price-input`, `photo-upload` |
| Automation / E2E | Sebagian | `e2e/studio-photo.spec.ts` (foto besar dari kamera HP, #263), `e2e/studio-autosave.spec.ts` (simpan otomatis, #257) |
| QA manual | Sebagian | STU-4: 14 lulus, 5 gagal, 4 butuh pengguna, 7 tidak teruji (#421, #422) |
| Desain (Figcraft) | Selesai | «Fase 1» / F1 Tambah item cepat dari HP (<1 menit); «Alur inti» / 3.2 Edit item + pratinjau tamu |
| Deploy dan uji prod | Belum | Tidak tercatat. |
| Dokumen | Selesai | `docs/plans/2026-10-17-155-dish-quick-add.md` |

**Keputusan dan aturan produk**

- Metrik: waktu tambah satu dish lengkap dari HP (telemetri ADR-029).

**Langkah berikutnya**

- QA putaran 3.

**Pemilik.** Engineering.

### ORD1-07. PIN manajer, void, dan refund (#158)

**Tujuan.** Void, batal, dan diskon di atas 20 persen butuh PIN manajer; void setelah bayar dengan refund.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-057, 070; #281 PIN diskon pesanan baru; #363 PIN batal. Issue #158 masih terbuka tetapi kodenya di main; cocokkan kriteria lalu tutup. |
| Unit test | Ada | `manager-pin`, `approval-log`, `void-events`, `void-refunds`, `void-tag`, `void-window`, `counter-void-sheet`, `counter-new-order-discount`, `staff-pin` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | CTR-5: 16 lulus, 3 gagal; CTR-6: 17 lulus, 4 gagal (#426 S1 uang) |
| Desain (Figcraft) | Selesai | «Alur inti» / 6.1 Batalkan item + izin manajer; «Alur inti» / 6.2 Pesanan lunas: batalkan & kembalikan uang |
| Deploy dan uji prod | Belum | Tidak tercatat. |
| Dokumen | Selesai | ADR-057, 070 |

**Keputusan dan aturan produk**

- Batal setelah dapur butuh alasan; refund QRIS manual lewat "Refund menunggu" di Studio.

**Risiko**

- Menyentuh uang.

**Langkah berikutnya**

- Tutup issue #158 dengan komentar.

**Pemilik.** Engineering.

### ORD1-08. Onboarding terpandu dan pesanan uji (B11, #159)

**Tujuan.** Merchant baru mendapat toko siap pakai dalam beberapa langkah; pesanan uji tidak masuk laporan, CRM, stok, dan ESB.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-058, 066. Issue #159 masih terbuka tetapi kodenya di main. |
| Unit test | Ada | `onboarding`, `onboarding-profile`, `onboarding-checklist`, `test-orders`, `test-mode-banner-dom` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-1: 25 lulus, 1 gagal, 5 butuh pengguna, 9 tidak teruji |
| Desain (Figcraft) | Selesai | «Alur inti» / 1.1 Daftar; «Alur inti» / 1.2 Ceritakan usaha; «Alur inti» / 1.3 Masukkan menu dari foto; «Alur inti» / 1.4 Periksa hasil baca AI; «Alur inti» / 1.5 Daftar siap jualan |
| Deploy dan uji prod | Belum | Tidak tercatat. |
| Dokumen | Selesai | `docs/plans/2026-10-17-159-onboarding.md` |

**Keputusan dan aturan produk**

- AI hanya membuat draf yang diperiksa owner; tidak menebak harga.

**Langkah berikutnya**

- Tutup issue #159.

**Pemilik.** Engineering.

### ORD1-09. Tambah cabang satu layar, meja dan QR, salin ke banyak cabang (B3, #160)

**Tujuan.** Owner jaringan menambah cabang dan menyalin menu ke banyak cabang, bisa dibatalkan.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-059. |
| Unit test | Ada | `store-duplicate`, `store-copy`, `store-copy-push`, `store-copy-ui`, `store-copy-push-dom`, `store-branch`, `table-qr` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-3: 21 lulus, 2 gagal, 1 butuh pengguna, 8 tidak teruji (#416) |
| Desain (Figcraft) | Selesai | «Alur inti» / 2.1 Daftar cabang; «Alur inti» / 2.2 Cabang baru; «Alur inti» / 2.3 Meja & QR satu tempat; «Alur inti» / 4.1 Salin ke cabang lain; «Alur inti» / 4.2 Periksa perubahan; «Alur inti» / 4.3 Selesai + batalkan |
| Deploy dan uji prod | Belum | Tidak tercatat. |
| Dokumen | Selesai | `docs/plans/2026-10-17-160-cabang.md` |

**Keputusan dan aturan produk**

- Harga khusus di tujuan dipertahankan.

**Langkah berikutnya**

- QA putaran 3.

**Pemilik.** Engineering.

### ORD1-10. Uji persona alur inti (#156)

**Tujuan.** Persona uji memakai alur inti tanpa diajari.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Sebagian | Putaran 1 selesai, putaran 2 belum |
| Progres kode | N/A | - |
| Unit test | N/A | - |
| Automation / E2E | N/A | - |
| QA manual | Sebagian | Putaran 1; putaran 2 belum. Hasil di `/mnt/project-files/servana-prd/uji-persona/` dan `/mnt/project-files/servana-qa/laporan/` |
| Desain (Figcraft) | N/A | - |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Issue #156 |

**Keputusan dan aturan produk**

- Dua kriteria lulus: bisa dipakai tanpa diajari (U) dan benar (B).

**Langkah berikutnya**

- Jalankan putaran 2 sesudah QA putaran 3.

**Pemilik.** QA; PM ordering.

### ORD1-11. Layar Jual dan peran Dapur (#688)

**Tujuan.** Peran Dapur tidak melihat tab Jual; aturan mengikuti izin membuat pesanan, bukan nama peran.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | #719; server tetap menolak pesanan tanpa izin. |
| Unit test | Ada | `counter-dapur-sell-688` |
| Automation / E2E | Belum | - |
| QA manual | Selesai | `uji-prod-719-698-713.md`: Dapur mendarat di Pesanan, Kasir tetap bisa menjual, axe 0 di 390 dan 1024 px |
| Desain (Figcraft) | Sebagian | «Alur inti» / 5.1 Counter: papan pesanan |
| Deploy dan uji prod | Selesai | Teruji di prod. |
| Dokumen | Selesai | Issue #688 |

**Risiko**

- Dialog Nonaktifkan perangkat memakai dialog bawaan peramban (prioritas rendah).

**Langkah berikutnya**

- Tidak ada.

**Pemilik.** Engineering.

## 9. Harus beres sebelum peluncuran Nostro

| Butir | Status | Pemilik |
| --- | --- | --- |
| Uji prod #610 (nomor menempel di pesanan) | Menunggu kode pasang Counter dari owner | QA |
| QA putaran 3: 341 kasus yang terblokir di putaran 2, termasuk Counter untuk PR #533 | Belum | QA |
| Uji persona putaran 2 (#156) | Belum | QA, PM ordering |
| Bug order tamu #417 #409 #390 #376 #487 #520 #547, izin #399, input harga #418 | Issue sudah ditutup di GitHub; tinggal uji ulang di QA putaran 3 | Engineering, QA |
| Izin: #415 aksi tanpa izin jadi jalan buntu | Terbuka | Engineering |
| Uji akhir ringkasan WA oleh owner | Menunggu owner | Owner |
| Uji email di prod | Boleh dijalankan sejak 3 Nov 2026 21:28 UTC (keputusan owner) | QA |
| Uji sandbox refund dan cancel otomatis Midtrans (#489) | Menunggu payment gateway | INTEGRASI |
| Rotasi kunci yang pernah tertempel di chat | Owner memutuskan 3 Nov tidak akan merotasi; kunci yang ada tetap dipakai | Owner |
| Login Studio untuk owner | Hermes menjalankan `npm run admin:create-user` | Hermes |
| ESB API asli (#62) | Menunggu dokumen OMS dari ESB; tetap fake | Owner, INTEGRASI |
| Reset data Nostro di prod | Butuh persetujuan owner | Owner |

Kriteria terima peluncuran satu halaman: `docs/plans/2026-11-01-peluncuran-nostro.md`.

## 10. Risiko

| Risiko | Mitigasi |
| --- | --- |
| AI salah menuduh kasir | Bahasa netral, owner memberi label, tidak ada tindakan otomatis ke staf |
| Hasil simulasi dianggap fakta | Wawancara G1 |
| Bug uang di Counter (S1 #426) | Uji guard untuk setiap bug yang sampai review; QA putaran 3 |

## 11. Pertanyaan terbuka

| Pertanyaan | Siapa |
| --- | --- |
| Poin beredar tampil di laba rugi sesudah Fase 1 atau tidak | Owner, PM CRM |
| Resep/BOM disimpan Servana atau dibaca dari ESB | Owner, PM ordering |
| Menyamakan gerbang deploy dan gerbang merge soal label basi (#541) | Owner, thread CI |

## Cara memperbarui dokumen ini (untuk Hermes, Codex, Claude, dan agent lain)

1. **Saat memulai** sebuah fitur: ubah baris "Status keseluruhan" menjadi Berjalan, isi nomor issue dan PR di "Progres kode".
2. **Saat PR dibuka**: isi sel "Unit test" dengan nama berkas tes yang ikut PR dan sel "Automation / E2E" bila ada spec.
3. **Saat PR merge**: ubah "Progres kode" menjadi Selesai dengan nomor PR, merge commit, migrasi, dan ADR; pindahkan "Langkah berikutnya" ke QA. Tulis fakta (nomor PR, terbuka atau merge, head SHA saat ditulis), bukan label GitHub seperti `review:approved` atau `do-not-merge`, karena label berubah beberapa kali sehari. ADR yang masih di PR terbuka ditulis "ada di PR #N (belum merge)" dan sel Dokumen-nya Sebagian.
4. **Saat QA selesai**: isi "QA manual" dengan nama laporan di `/mnt/project-files/servana-qa/laporan/` dan hasil (lulus, gagal, tidak teruji).
5. **Saat deploy dan uji prod**: isi "Deploy dan uji prod".
6. **Saat desain berubah**: perbarui "Desain (Figcraft)" dengan nama halaman dan frame. Papan baru dibuat langsung di Figcraft.
7. Perbarui juga baris yang sama di `docs/ROADMAP.md` dan tanggal "Diperbarui" di atas. Keputusan arsitektur ditulis lebih dulu di `docs/DECISIONS.md`.
8. Tambahkan satu baris di "Riwayat perubahan" di akhir dokumen.

Aturan yang tetap berlaku: jangan menyalin rahasia atau token (termasuk token tautan Figcraft) ke repo, issue, atau chat; uji email boleh berjalan sejak keputusan owner 3 Nov 2026 21:28 UTC, hanya ke alamat uji owner; uji WhatsApp sungguhan hanya ke nomor uji owner; cek `origin/main` dan PR terbuka sebelum mengambil nomor migrasi atau ADR.

## Riwayat perubahan

| Tanggal | Perubahan |
| --- | --- |
| 3 Nov 2026 (revisi) | Menanggapi review Hermes: status ditulis sebagai fakta dengan head SHA, #761 diperbarui menjadi merge (`d84210bc`), ADR yang masih di PR terbuka ditandai, jalur berkas diberi awalan `/mnt/project-files/`, penanda Figcraft dijelaskan, ADR index ROADMAP diperbarui, CLAUDE.md dan AGENTS.md menunjuk ke `docs/prd/`. |
| 3 Nov 2026 | PRD dirombak menjadi komprehensif: tujuan, persona, ruang lingkup, keputusan, dan kartu per fitur dengan progres kode, unit test, E2E, QA, desain, dan uji prod. Status diambil dari main `4bfa76a`, PR terbuka #758 #761 #765 #768 #769 #778 #779, dan laporan QA. |
