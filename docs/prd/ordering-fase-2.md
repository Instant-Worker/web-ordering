# PRD Servana Order dan Studio, Fase 2: semua kanal

*Diperbarui 6 November 2026. Pemilik dokumen: PM (lihat tiap fitur). Dokumen ini dibaca dan diperbarui oleh manusia dan agent; ikuti bagian "Cara memperbarui".*

## 1. Ringkasan

Fase 2 dimulai **3 Nov 2026** atas keputusan owner, tanpa menunggu gerbang G1 (20 sampai 40 wawancara owner sungguhan); wawancara berjalan paralel dan bisa mengubah urutan item berikutnya. Isi: rekonsiliasi pembayaran QRIS, order lewat WhatsApp dengan agen AI, ulasan Google (lihat PRD CRM Fase 2), edit menu massal, template tema, dan laporan PB1. **Payment gateway belum disetujui owner**, jadi bagian yang butuh uang sungguhan diparkir dan jalur bayar di kasir menjadi jalur utama order WhatsApp.

## 2. Tujuan dan hasil yang diukur

Menyatukan kanal WhatsApp ke Counter yang sama dan merapikan uang. Fase ini berhasil bila order WhatsApp masuk Counter tanpa diketik ulang dan settlement QRIS tercocokkan.

| Metrik | Cara ukur |
| --- | --- |
| Order WhatsApp yang masuk Counter tanpa diketik ulang | Sumber order di tabel `orders` (`source = whatsapp`) |
| Hari sampai settlement tercocokkan | Laporan rekonsiliasi |
| Persentase balasan AI yang memakai kuota dan jumlah pesanan yang diserahkan ke staf | Tabel `wa_ai_quota_events` |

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

- Rekonsiliasi QRIS lewat Midtrans (tahap pertama) dan peringatan di ringkasan harian.
- Order WhatsApp dengan agen AI, nomor WhatsApp per merchant, kuota AI.
- Satu router pesan masuk bersama CRM (lihat PRD CRM Fase 2).
- Edit menu massal, template tema, PB1 (belum direncanakan).

**Tidak termasuk**

- Pesanan ojol satu layar (backlog, owner 18 Okt).
- Pencocokan mutasi bank dan unggah CSV bank (ditunda sampai tahap berikutnya).
- Pesanan WhatsApp ke meja (tahap ini tanpa pesanan ke meja).
- Pemakaian poin dan voucher lewat pesanan WhatsApp (pesan masuk tidak membuktikan pengirim).
- Fase 3 (jaringan besar).

## 5. Keputusan yang berlaku

| Tanggal | Keputusan | Dari |
| --- | --- | --- |
| 3 Nov | Fase 2 dimulai; urutan kerja: diskusi atau spesifikasi PM, desain, kasus uji, lalu engineering. | Owner |
| 3 Nov | Rekonsiliasi tahap pertama hanya QRIS lewat Midtrans; "Pakai QR aja, nanti PG menyusul". | Owner |
| 3 Nov | Payment gateway belum disetujui: pekerjaan bergantung PG diparkir (rekonsiliasi b dan c, uji uang sungguhan); order WhatsApp jalan dengan bayar di kasir sebagai jalur utama, tautan Snap sandbox saja, refund otomatis sandbox saja. | Owner |
| 3 Nov | Satu nomor WhatsApp Servana dulu; model data dan konfigurasi per merchant disiapkan sekarang; pesan keluar merchant memakai nomor merchant bila aktif, kalau tidak nomor Servana. | Owner |
| 3 Nov | Kuota agen AI 5.000 balasan per merchant per bulan, direset admin Servana, peringatan di 80 persen. | PM CRM atas delegasi owner |
| 3 Nov | Pesan masuk WhatsApp tidak membuktikan pengirim (ADR-091); nomor pemesan dicatat sebagai nomor yang diketik. | PM ordering dan PM CRM |
| 3 Nov | Pembayaran Midtrans lunas lewat cek status server tanpa notifikasi tersimpan berstatus Cocok dengan keterangan. | PM ordering |
| 3 Nov | Batas 5 PR terbuka dicabut; tetap kelompokkan per tujuan (sekitar 2.500 baris), PR langsung di-merge saat CI hijau dan review Hermes terbaru APPROVED; tanpa uji cepat QA sebelum merge. QA uji prod sesudah merge dan temuan jadi issue. | Owner |
| 3 Nov | Desain baru dibuat di Figcraft; setiap PRD memuat tautan Figcraft. | Owner |

## 6. Matriks progres per fitur

Kosakata status (dipakai di semua sel): **Selesai** (di main dan terbukti), **Ada** (artefak ada di main), **Ada di PR** (ada tetapi PR belum merge), **Sebagian**, **Berjalan** (sedang dikerjakan), **Belum**, **Ditunda** (sengaja diparkir, ada syaratnya), **N/A**. Jangan menulis status tanpa bukti: nomor PR, nama berkas tes, atau nama laporan QA.

| ID | Fitur | Status | Kode | Unit | E2E | QA | Desain | Prod |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ORD2-01 | Rekonsiliasi QRIS Midtrans, tingkat 1 (bagian a) | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Belum |
| ORD2-02 | Rekonsiliasi: unggah laporan transaksi dan payout Midtrans (bagian b) | Ditunda | Belum | Belum | Belum | Belum | Selesai | Belum |
| ORD2-03 | Ringkasan harian: baris settlement yang belum cocok dan peringatan (bagian c, A13 baris 2) | Ditunda | Belum | Belum | Belum | Belum | Belum | Belum |
| ORD2-04 | Order WhatsApp, bagian a: draf dan pesanan di server | Berjalan | Selesai | Selesai | Belum | Belum | Selesai | Belum |
| ORD2-05 | Order WhatsApp, bagian b: percakapan tanpa AI | Berjalan | Selesai | Selesai | Belum | Belum | Selesai | Belum |
| ORD2-06 | Order WhatsApp, bagian c: agen AI dan kuota | Berjalan | Selesai | Selesai | Belum | Belum | Selesai | Belum |
| ORD2-07 | Order WhatsApp, bagian d: Studio dan staf | Berjalan | Sebagian | Sebagian | Belum | Belum | Selesai | Belum |
| ORD2-08 | Order WhatsApp, bagian e: nomor WhatsApp per merchant dan daftar siap-pakai | Belum | Belum | Belum | Belum | Belum | Selesai | Belum |
| ORD2-09 | Edit menu massal seperti spreadsheet (U1) | Selesai | Selesai | Ada | Belum | Belum | Selesai | Belum |
| ORD2-10 | Template tema per jenis usaha (U14) | Selesai | Selesai | Ada | Belum | Belum | Selesai | Belum |
| ORD2-11 | Laporan pajak PB1 (B10) | Sebagian | Ada | Ada | Belum | Belum | Sebagian | Belum |
| ORD2-13 | Nomor buzzer (13a: saklar, checkout, validasi, Studio; 13b: layar antrean, batas per pesanan, penanda Studio) | Selesai | Selesai | Ada | Belum | Belum | Sebagian | Belum |
| ORD2-12 | Refactor UI Servana Order (v2), satu-satunya UI tamu | Berjalan | Sebagian | Sebagian | Belum | Belum | Selesai | Belum |
| ORD2-12c | Refactor UI Order tamu, R5(c): data kustomisasi berjenjang | Berjalan | Sebagian | Sebagian | Belum | Belum | Tidak berlaku | Belum |
| ORD2-14 | Pemilih metode bayar v2 (kasir tap kartu, QRIS, virtual account, kartu) | Berjalan | Sebagian | Sebagian | Belum | Belum | Selesai | Belum |
| ORD2-16 | Halaman setelah masuk Studio (`/admin`) | Selesai | Selesai | Ada | Belum | Belum | Selesai | Belum |
| ORD2-17 | Logo Servana «Lengkung» (17a Studio, favicon, manifest, situs; 17b email, struk; 17c Counter; 17d WhatsApp) | Berjalan | Sebagian | Sebagian | Belum | Belum | Selesai | Belum |
| ORD2-19 | Riwayat pesanan tamu di HP dan tampilan baru status pesanan | Berjalan | Ada | Ada | Belum | Belum | Selesai | Belum |
| ORD2-20 | Nama dan nomor HP tamu di checkout bisa disembunyikan dari Studio | Berjalan | Ada | Ada | Belum | Belum | Selesai | Belum |
| ORD2-22 | Keranjang dan checkout jadi satu halaman Pesanan | Berjalan | Ada | Ada | Belum | Belum | Selesai | Belum |
| ORD2-23 | Tombol «Pesan lagi» di Riwayat pesanan tamu | Berjalan | Ada | Ada | Belum | Belum | Selesai | Belum |
| ORD2-21 | Redesain halaman checkout tamu (satu kolom, empat kartu) | Berjalan | Ada | Ada | Belum | Belum | Selesai | Belum |

### Urutan kerja yang disarankan

1. ORD2-01 rekonsiliasi (a): merged lewat #758 (3 Nov 2026, `c88798cb`); tinggal uji prod QA.
2. CRM2-01 sampai CRM2-02 (router dan `chooseSender`): selesai, merged lewat #761 (`d84210bc`) dan #769 (`0346a641`); order WhatsApp memakai router yang sama, jadi langkah berikutnya mulai dari langkah 3.
3. ORD2-04 sampai ORD2-08 order WhatsApp a sampai e, berurutan.
4. CRM2-06 ajakan ulasan, lalu ORD2-09 sampai ORD2-11 sesuai hasil wawancara G1.
5. ORD2-12 refactor UI Order, potongan (a) sampai (e), disetujui owner 5 Nov 2026; jalan paralel karena memakai bendera, bukan urutan fitur lain.
6. ORD2-02 dan ORD2-03 setelah payment gateway disetujui.

### Kandidat Fase 2 yang belum diputuskan (butuh keputusan owner atau PM ordering)

- U2 seret-lepas urutan menu
- U19 pesan ulang satu ketukan
- U21 tombol kasir besar per kategori
- O4 pesan antar sendiri dengan kurir
- A1 tanya-jawab data bisnis
- A3 menu engineering
- A4 foto menu jadi menu digital penuh
- Midtrans refund otomatis di prod
- Xendit sebagai PG kedua
- Cashlez untuk kartu

## 7. Desain di Figcraft

Semua desain aktif ada di Figcraft: https://figcraft.instantserver.dev/ (menu File > Join live session, tempel tautan halaman). Satu file per halaman kanvas; tiap papan adalah satu frame bernama "Judul papan". Tautan hanya-lihat per halaman memuat token, jadi **tidak ditulis di repo**: lihat `/mnt/project-files/servana-design/figcraft-tautan.md` atau salinan PRD ini di `/mnt/project-files/servana-prd/prd/`, yang memuat tautan lengkap. Kanvas Claude lama (arsip, tetap ada sampai owner setuju) memuat papan yang sama.

**Halaman «Fase 2»**

| Frame | Dipakai oleh |
| --- | --- |
| Studio desktop: Uang > Rekonsiliasi | ORD2-01 |
| Studio HP: Rekonsiliasi QRIS, daftar dan detail | ORD2-01 |
| Studio HP: unggah laporan Midtrans | ORD2-02 |
| Order lewat WhatsApp: alur dari pesan pertama sampai bayar | ORD2-04 |
| Order lewat WhatsApp: pilihan wajib, habis, tutup, tautan berakhir | ORD2-04 |
| Order lewat WhatsApp: alergi, staf, penolakan, kuota habis | ORD2-04 |
| Order lewat WhatsApp: kode toko salah, nomor staf kosong, bahasa lain, pesan panjang | ORD2-04 |
| Order WA | ORD2-05 |
| Order lewat WhatsApp: alergi, staf, penolakan, kuota habis | ORD2-06 |
| Servana Admin: reset kuota AI merchant | ORD2-06 |
| Studio HP: saklar "Balas pesan tamu" dan angka di Ringkasan | ORD2-07 |
| Studio HP: Pengaturan > WhatsApp | ORD2-07 |
| Studio HP: Pengaturan > WhatsApp, tautan pesan dan QR per cabang | ORD2-07 |
| Studio HP: tamu minta staf | ORD2-07 |
| Servana Admin: reset kuota AI merchant | ORD2-07 |
| Tujuh status nomor WhatsApp: kalimat dan langkah berikutnya | ORD2-08 |
| Studio HP: Pengaturan > WhatsApp | ORD2-08 |
| Studio HP: label "dikirim lewat nomor Servana" saat nomor toko terputus | ORD2-08 |

Tautan hanya-lihat: `{{FIG:Fase 2}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Fase 2»)

**Halaman «Fase 1»**

| Frame | Dipakai oleh |
| --- | --- |
| F1 Ringkasan harian WhatsApp. | ORD2-03 |

Tautan hanya-lihat: `{{FIG:Fase 1}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Fase 1»)

**Halaman «Refactor UI Order»** (frame berawalan «DISETUJUI ORD2-12x»)

| Frame | Dipakai oleh |
| --- | --- |
| 12a: token, gerak, matriks | ORD2-12 (a) |
| 12b: galeri dan detail dish | ORD2-12 (b) |
| 12g: menu, cabang, tambah cepat, desktop | ORD2-12 (a) sampai (e) |
| 12d: kustomisasi dan galatnya | ORD2-12 (c) |
| 12e: keranjang, ubah pilihan, pembayaran, galat pesanan | ORD2-12 (d), ORD2-14 |
| 12f: status | ORD2-12 (e) |

Tautan hanya-lihat: `{{FIG:Refactor UI Order}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Refactor UI Order (usulan, draf 5 Nov)»)

**Halaman «Alur inti»**

| Frame | Dipakai oleh |
| --- | --- |
| 3.4 Mode tabel | ORD2-09 |

Tautan hanya-lihat: `{{FIG:Alur inti}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Alur inti»)

## 8. Rincian per fitur

### ORD2-01. Rekonsiliasi QRIS Midtrans, tingkat 1 (bagian a)

**Tujuan.** Owner melihat pembayaran QRIS Midtrans mana yang cocok dengan notifikasi bertanda tangan yang sudah kita simpan, dan mana yang selisih atau perlu dicek, tanpa mencocokkan manual.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Bagian (a) merged 3 Nov 2026 (`c88798cb`); smoke QA lulus; tinggal uji prod QA. Bagian (b) dan (c) belum |
| Progres kode | Selesai | PR #758 merged 3 Nov 2026 (`c88798cb`, cabang `feat/fase2-rekonsiliasi-a`, Closes #742 bagian a): migrasi `0112_recon_level1.sql`, izin `recon.read` dan `recon.upload`, `src/lib/recon`, `src/server/recon/level1.ts`, halaman Studio > Uang > Rekonsiliasi, ADR-089. Rencana teknis #744 merged 3 Nov (`716ac930`). |
| Unit test | Ada | `recon-money`, `recon-level1`, `recon-ui`, `recon-level1-db` (PostgreSQL nyata), `studio-nav`, `telemetry`, `db-migrations`; guard dirusak dan terbukti gagal. |
| Automation / E2E | Belum | Tidak ada spec Playwright. Tambahkan satu alur di `e2e/` (#758 sudah merge): pesanan QRIS lunas dengan notifikasi, lalu status Cocok di halaman. |
| QA manual | Sebagian | STU-18: 51 kasus tertulis (4 ditunda ke tahap bank), belum dijalankan penuh. Smoke #758 (`/mnt/project-files/servana-qa/laporan/smoke-758.md`): LULUS dengan 3 temuan, tanpa yang kritis (F1 filter "Termasuk pesanan uji" belum ada, F2 tandai-dijelaskan, F3 `recon.read` tidak ada di bawaan Manajer). |
| Desain (Figcraft) | Selesai | «Fase 2» / Studio desktop: Uang > Rekonsiliasi (QRIS Midtrans); «Fase 2» / Studio HP: Rekonsiliasi QRIS, daftar dan detail |
| Deploy dan uji prod | Belum | Sudah di main (#758); deploy dan uji prod belum tercatat. Tangkapan layar 390 px belum ada; QA wajib cek. |
| Dokumen | Sebagian | `docs/plans/2026-11-03-fase2-rekonsiliasi.md` (di main); ADR-089 di main (#758), `/mnt/project-files/servana-fase2/02-rekonsiliasi-pembayaran.md`, `/mnt/project-files/servana-integrasi/02-rekonsiliasi-midtrans.md` |

**Keputusan dan aturan produk**

- Tahap pertama hanya QRIS lewat Midtrans; pencocokan mutasi bank ditunda (owner 3 Nov: "Pakai QR aja, nanti PG menyusul").
- Pembayaran lunas yang terkonfirmasi lewat cek status server tanpa notifikasi tersimpan berstatus **Cocok** dengan keterangan kecil; **Perlu dicek** hanya bila tidak ada notifikasi dan tidak ada hasil cek status (PM ordering 3 Nov).
- Layar harus jujur: tanpa mutasi bank, rekonsiliasi membuktikan uang sudah dicairkan Midtrans, bukan sudah tiba di rekening.
- Pesanan uji tidak ikut. Uang integer rupiah. Semua query berkunci `merchant_id`.

**Risiko**

- Pembayaran tagihan meja belum ikut dicocokkan.
- Tampilan 390 px belum diperiksa.

**Pertanyaan terbuka**

- Berkas contoh laporan transaksi dan payout Midtrans dari owner (untuk bagian b).
- CSV saja atau juga Excel.
- Jadwal pencairan per metode dari PIC Midtrans.

**Langkah berikutnya**

- Jalankan CI, minta review Hermes pada head terbaru, perbaiki temuan F1 sampai F3, merge.
- Sesudah merge: QA uji prod, perbarui baris ini dan `docs/ROADMAP.md` bagian 7.

**Pemilik.** Engineering; PM ordering memutuskan aturan; QA menguji.

### ORD2-02. Rekonsiliasi: unggah laporan transaksi dan payout Midtrans (bagian b)

**Tujuan.** Mencocokkan pembayaran dengan laporan settlement dan payout Midtrans yang diunggah owner, termasuk MDR dan status belum dicairkan.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Ditunda | Menunggu payment gateway disetujui |
| Progres kode | Belum | Cabang `feat/fase2-rekonsiliasi-b` (migrasi 0113) diparkir, belum ada PR. Rencana: `recon_uploads`, `recon_settlement_lines`, `recon_column_maps`, pembaca CSV, `parseRupiah`, pencocokan tingkat 2, batas terlambat per metode. |
| Unit test | Belum | Daftar tes di rencana: idempotensi berkas dan baris, baris rusak, biaya kosong. |
| Automation / E2E | Belum | - |
| QA manual | Belum | Kasus STU-18 yang bergantung unggahan menunggu kode. |
| Desain (Figcraft) | Selesai | «Fase 2» / Studio HP: unggah laporan Midtrans |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Rencana #744, bagian "Format CSV Midtrans (ASUMSI)" |

**Keputusan dan aturan produk**

- Midtrans tidak punya API laporan; unggah berkas adalah satu-satunya jalur. Payout report memuat MDR; `payments.fee_amount` bukan MDR.
- Pengguna dengan izin unggah (bawaan Owner) mengunduh dan mengekstrak laporan sendiri. Studio mengingatkan bila 7 hari tanpa unggahan.
- Berkas mentah tidak disimpan; hanya baris yang dinormalisasi dan sidik berkas. Biaya kosong bila tidak ada laporan.
- Owner 3 Nov: payment gateway belum disetujui, jadi pekerjaan yang bergantung PG dilewati dulu dan ditambal nanti.

**Risiko**

- Nama kolom CSV Midtrans masih ASUMSI sampai ada berkas contoh. Jangan menebak.

**Pertanyaan terbuka**

- Kapan payment gateway disetujui owner.
- Berkas contoh asli.

**Langkah berikutnya**

- Tunggu keputusan PG dan berkas contoh; sesudah itu buka PR (b) dari cabang yang diparkir.

**Pemilik.** Engineering (diparkir); INTEGRASI menyediakan berkas contoh.

### ORD2-03. Ringkasan harian: baris settlement yang belum cocok dan peringatan (bagian c, A13 baris 2)

**Tujuan.** Ringkasan WhatsApp harian ke owner menambah baris ketujuh bersyarat bila ada selisih settlement, tanpa pesan terpisah.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Ditunda | Bergantung ORD2-02 |
| Progres kode | Belum | Belum ada cabang. Rencana: `recon_alerts` (satu baris per kejadian), kolom ambang di `recon_settings`. |
| Unit test | Belum | Daftar tes di rencana: baris hanya saat ada selisih, tetap enam baris tanpa selisih, 1.024 karakter, satu peringatan per kejadian, tick ulang tidak mengirim ganda. |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Belum | Tidak ada papan khusus; baris ikut papan «Fase 1» / F1 Ringkasan harian WhatsApp. |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Rencana #744 bagian (c) |

**Keputusan dan aturan produk**

- Hanya satu baris tambahan, tidak ada pesan WA baru.

**Risiko**

- Bergantung pada data unggahan; tanpa ORD2-02 baris ini tidak bisa terisi.

**Pertanyaan terbuka**

- Ambang selisih bawaan.

**Langkah berikutnya**

- Mulai setelah ORD2-02 merge.

**Pemilik.** Engineering.

### ORD2-04. Order WhatsApp, bagian a: draf dan pesanan di server

**Tujuan.** Fondasi server order lewat WhatsApp tanpa WhatsApp dan tanpa AI: draf pesanan, validasi harga dan kustomisasi dari database, pesanan `source = whatsapp`.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Rencana merged; kode bagian a merged lewat #807 (4 Nov 2026, `017c4561`) |
| Progres kode | Selesai | Issue #764 (lima PR berurutan a sampai e). Rencana: PR #763 merged 3 Nov. Migrasi 0129 (`wa_order_drafts`, `orders.source` + `whatsapp`, `customer_phone_origin` + `wa_inbound`, kedua CHECK NOT VALID) dan 0130 (VALIDATE). Kode di `src/server/order/wa/` (`startWaDraft`, `applyWaLines`, `confirmWaDraft`, `cancelUnpaidWaOrder`). Semua pembaca `orders.source` diperluas; kampanye undian sengaja tidak (nomor tidak terbukti). ADR-090. |
| Unit test | Selesai | `tests/wa-order-draft.test.ts` (24 tes, PostgreSQL nyata): draf satu per nomor, tanpa harga, aturan kustomisasi dan stok dari database, BENAR sekali (serentak), versi usang, harga berubah, item habis, toko tutup, kanal mati, kasir sebagai jalur satu-satunya, pesanan uji, ganti dan batal tanpa bayar dua kali, ESB hanya setelah lunas, penjaga daftar `source` dan modul tanpa Midtrans, POS atau float. |
| Automation / E2E | Belum | Rencana: satu alur uji server tanpa WhatsApp sungguhan. |
| QA manual | Belum | ORD-12: 109 kasus tertulis (`/mnt/project-files/servana-qa/flow/ORD-12-order-whatsapp-agen-ai.md`), belum ada hasil. |
| Desain (Figcraft) | Selesai | «Fase 2» / Order lewat WhatsApp: alur dari pesan pertama sampai bayar; «Fase 2» / Order lewat WhatsApp: pilihan wajib, habis, tutup, tautan berakhir; «Fase 2» / Order lewat WhatsApp: alergi, staf, penolakan, kuota habis; «Fase 2» / Order lewat WhatsApp: kode toko salah, nomor staf kosong, bahasa lain, pesan panjang |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | `docs/plans/2026-11-03-fase2-order-wa.md`, ADR-090, `/mnt/project-files/servana-fase2/01-order-whatsapp-agen-ai.md`, `/mnt/project-files/servana-fase2/03-jawaban-pm-untuk-qa.md`, `/mnt/project-files/servana-fase2/jawaban-order-wa.md` |

**Keputusan dan aturan produk**

- Pesan masuk tidak membuktikan pengirim: nomor pemesan dicatat sebagai nomor yang diketik, poin masuk, tidak ada pemakaian poin atau voucher lewat pesanan WA (PM ordering 3 Nov).
- Semua harga, stok, dan aturan kustomisasi dari database; AI tidak pernah mengarang harga, menu, atau alergi.
- Revalidasi ketersediaan dan harga tepat sebelum pesanan dibuat; pesanan ke ESB hanya setelah lunas.
- Tahap ini tanpa pesanan ke meja.

**Risiko**

- Menyentuh `src/server/order` dan migrasi (jalur berisiko).
- Semua pembaca `orders.source` harus diperluas; ada tes penjaga.

**Pertanyaan terbuka**

- Nama izin baru (Q-ORD-14), diputuskan di bagian d.

**Langkah berikutnya**

- Bagian b (percakapan tanpa AI) memakai `startWaDraft`, `applyWaLines` dan `confirmWaDraft` dari bagian a; kode toko dan templat balasan dari desain dibangun di sana. Draf bagian a belum punya `channel_id` dan status `awaiting_choice`; keduanya ditambah bagian b bersama percakapan.
- Cek nomor migrasi dan ADR di main dan PR terbuka tepat sebelum membuat berkas.

**Pemilik.** Engineering; PM ordering untuk aturan.

### ORD2-05. Order WhatsApp, bagian b: percakapan tanpa AI

**Tujuan.** Mesin percakapan deterministik: kode toko `PESAN <kode>`, perintah BENAR, GANTI, TAMBAH, BATAL, STAF (alias English), jalur bayar di kasir, antrean pesan dengan jeda wajar, dan kabar ke staf. Tautan Snap sandbox (K2) ditunda ke PR kecil sendiri (b2), lihat Pertanyaan terbuka.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Kode bagian b merged lewat #827 (5 Nov 2026, `9dfc570e`). Dua catatan review Hermes (indeks pembersihan 90 hari, satu muat menu per pesan) di PR tindak lanjut #855. Semua mati bawaan: tidak ada merchant yang menyalakan `wa_order_settings.enabled` sampai Studio bagian d ada. |
| Progres kode | Selesai | Migrasi 0131: `wa_order_settings` (saklar, nada, awalan kode), `wa_staff_contacts`, `wa_order_conversations`, `wa_order_messages` (jejak sekaligus antrean), dan draf bertambah `channel_id`, `shown_lines`, status `awaiting_choice`. Kode di `src/server/order/wa/` (`conversation.ts`, `queue.ts`, `texts.ts`, `interpreter.ts`); router: kata perintah order di `keywords.ts` dan satu langkah di `decide`; `order_reply` pada `chooseSender`; pekerja dipicu `after()` di webhook dan tick CRM menit. |
| Unit test | Selesai | `tests/wa-order-conversation.test.ts` (PostgreSQL nyata, penerima OpenWA palsu): alur 4 pesan sampai pesanan, pilihan wajib, batas maks, habis, tutup, kode salah dan merchant lain, saklar mati, BENAR dua kali dan serentak, harga berubah, GANTI/TAMBAH/BATAL atas pesanan belum dibayar, STAF dan tiga pesan tak terpahami, antrean (kiriman ulang, gagal lalu dicoba lagi, jendela 24 jam, retensi 90 hari), tes penjaga satu pintu keluar. |
| Automation / E2E | Belum | Fixture OpenWA nyata untuk bagian (e). |
| QA manual | Belum | ORD-12 (109 kasus), menunggu bagian c dan d; sebelum itu pembaca model (bagian c) belum bisa dicoba tanpa `AI_ORDER_MODEL` dan kunci API. |
| Desain (Figcraft) | Selesai | «Fase 2» / Order WA (santai): keadaan baru dari rencana engineering; «Fase 2» / Order WA (formal): semua keadaan; «Fase 2» / Order WA (English): semua keadaan |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Rencana #763, ADR-090 (bagian "Part b"), `/mnt/project-files/servana-design/pesan/teks-balasan-wa.md` |

**Keputusan dan aturan produk**

- Kata konfirmasi: BENAR, GANTI, TAMBAH, BATAL, STAF, dengan alias English CONFIRM, CHANGE, ADD, CANCEL, STAFF (kata penuh, tanpa "yes"). YA dan LANJUT milik router CRM.
- Kode toko: `PESAN <AWALAN>-<kode cabang>`, mis. `PESAN NOSTRO-TBT`. Awalan unik per merchant (`wa_order_settings.code_prefix`), kode cabang dari `stores.code`. Di nomor milik merchant kode cabang saja juga diterima. Bentuk ini ditetapkan di bagian b (asumsi rencana).
- BENAR, GANTI, TAMBAH, BATAL hanya dikenali bila nomor tamu punya draf terbuka atau pesanan kasir belum dibayar; STAF selalu bila sudah ada percakapan, juga saat saklar order mati (PM ordering, keputusan 8). Selain itu pesan jatuh ke router CRM seperti kata biasa.
- Tiga pesan tak terpahami berturut-turut mengabari staf otomatis satu kali per percakapan; kegagalan sesaat tidak (PM ordering, 3 Nov).
- Kata alergi dan bahan dijawab "tanya staf" tanpa model; nama menu yang memuat kata itu (mis. "Kopi Susu") tidak dianggap pertanyaan. Staf tidak dikabari otomatis, mengikuti teks papan yang meminta tamu membalas STAF.
- Draf menganggur 30 menit; pesanan kasir belum dibayar masih bisa dibatalkan, diganti, atau ditambah 2 jam. Pesanan lama diganti hanya saat BENAR atas draf pengganti.
- Jawaban dikirim 2 sampai 5 detik setelah pesan tamu, hanya ke tamu yang menulis dalam 24 jam, lewat `chooseSender`. Balasan pesanan tidak kena jeda promo dan batas 200 per hari.
- Teks tamu disimpan 90 hari lalu dikosongkan; tabel jejak tidak memuat nomor telepon.
- Tanpa pembaca teks bebas (bagian c belum ada), tamu yang menulis pesanannya mendapat teks "pesan lewat chat sedang tidak tersedia", tautan menu, dan staf dikabari satu kali.

**Risiko**

- OpenWA bukan jalur resmi; ada risiko blokir nomor (ADR-071).
- Batas waktu webhook OpenWA tidak diketahui (asumsi B2): pekerjaan jalan setelah webhook dijawab, dan tick menit menyusul yang terlewat.

**Pertanyaan terbuka**

- Satu baris di ringkasan harian pemilik untuk percakapan yang berakhir `failed` atau dipegang staf (saran Hermes, review 5784762250): belum dibuat. Ia mengubah isi ringkasan pemilik (`src/lib/owner-summary/content.ts`, urutan baris, batas panjang, panduan teks pemilik), jadi dikerjakan bersama Studio bagian d, ketika pemilik juga punya kartu "Tamu minta staf".
- Tautan Snap sandbox (K2): membatalkan pesanan yang menunggu bayar online memakai kode pembayaran yang dilarang di modul WA oleh tes penjaga bagian a. PR b2 memutuskan tempatnya (fungsi kecil di luar `src/server/order/wa/` yang disuntikkan) dan menambah saklar `pay_link_enabled` serta env `WA_PAY_LINK`.
- Teks yang belum ada di papan dan dipinjam dari teks terdekat: pengingat "tulis pesanannya" setelah kanal saja dan setelah pesan tak terbaca (teks GANTI), pertanyaan pilihan wajib versi formal (kata pilihan dari menu, bukan "dingin atau panas"), pesan saklar order mati (diam, belum ada teks), kabar ke staf (teks engineering: nomor, pesan terakhir 80 karakter, tautan wa.me). Papan perlu menambahkan.
- Bahasa dan gaya default per merchant: kolom `tone` menerima santai, formal, English; layar pengaturannya bagian d.

**Langkah berikutnya**

- Bagian b2: tautan Snap sandbox. Bagian c: agen AI dan kuota (menggantikan `ExactInterpreter`). Bagian d: layar Studio untuk saklar, awalan kode, nomor staf, kartu "Tamu minta staf".

**Pemilik.** Engineering.

### ORD2-06. Order WhatsApp, bagian c: agen AI dan kuota

**Tujuan.** Penafsir model memetakan kalimat tamu ke menu dengan skema alat terketik; kuota 5.000 balasan AI per merchant per bulan (WIB), peringatan 80 persen. Semua mati bawaan: tanpa `AI_ORDER_MODEL`, kunci API, dan `wa_order_settings.enabled`, produksi berperilaku seperti sebelumnya.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai (kode) | Kode merged lewat #860 (5 Nov 2026, `77b0290f`), tindak lanjut #855 (`e30c7093`). |
| Progres kode | Ada | `src/server/ai/order-agent.ts` dan `order-prompt.ts` (satu alat `read_order` terpaksa, tanpa putaran dan tanpa percobaan ulang, batas 20 detik; potret menu berisi nama, id, aturan pilihan, tanpa harga dan deskripsi); `src/server/order/wa/quota.ts`; migrasi 0133: `wa_ai_quota`, `wa_ai_quota_events`, `wa_order_settings.ai_enabled`, `wa_order_messages.ai_charged_at`. |
| Unit test | Ada | `tests/wa-order-agent.test.ts` (permintaan, validasi id terhadap menu, manipulasi tidak membawa harga, alat tidak dijawab; enam temuan eval produksi dengan jawaban buruk model: 100 porsi, "satu espresso", item hilang, ukuran tak disebut, jumlah 0, "cancel aja") dan bagian "model reader and its quota" di `tests/wa-order-conversation.test.ts` (PostgreSQL nyata): pakai sekali per pesan, kembali sekali, 20 serentak pada sisa 1 menghasilkan satu sukses, batas bulan WIB 30 Nov 16:59:59 dan 17:00:00 UTC, peringatan 80 persen satu pemenang dan terbuka lagi setelah reset, kuota habis, saklar AI mati, kegagalan model sesaat. |
| Automation / E2E | Belum | Set evaluasi 40 kalimat (`npm run test:wa-order-eval`, rencana butir 16) belum ada: perlu kunci asli dan nama model Kenari. |
| QA manual | Belum | ORD-12, menunggu bagian d dan model sungguhan. |
| Desain (Figcraft) | Selesai | «Fase 2» / Order lewat WhatsApp: alergi, staf, penolakan, kuota habis; «Fase 2» / Servana Admin: reset kuota AI merchant |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Rencana #763, ADR-090 (bagian "Part c"), `.env.example` (`AI_ORDER_MODEL`) |

**Keputusan dan aturan produk**

- Kuota 5.000 balasan per merchant per bulan (kalender Asia/Jakarta, sisa tidak dibawa), direset admin Servana (layar di bagian d), peringatan di 80 persen (PM CRM atas delegasi owner, 3 Nov; menggantikan angka 100). Satu balasan = satu pesan masuk yang dibaca model, dihitung sekali (`ai_charged_at`) walau dibaca ulang.
- Kuota habis atau AI dimatikan merchant: tamu mendapat teks "pesan lewat chat sedang tidak tersedia" dengan tautan menu, staf dikabari satu kali. Perintah BENAR, BATAL, STAF dan draf yang ada tidak butuh model. Balasan router CRM dan semua templat tidak memakai kuota.
- Kegagalan model sesaat: kuota dikembalikan, tamu mendapat teks "gangguan sebentar", staf tidak dikabari.
- Peringatan 80 persen (teks PM ordering, 5 Nov): satu WA ke penerima ringkasan harian lewat `chooseSender`, sekali per siklus bulanan: "Balasan otomatis Servana untuk {nama merchant} bulan ini sudah terpakai 80% ({terpakai} dari {kuota}). Kalau kuota habis, tamu yang chat dikirimi tautan menu dan staf diberi tahu. Kuota kembali penuh tanggal 1." Angka dari data, tanpa janji tambah kuota. Bila tak ada yang bisa dikabari, peringatan dibuka lagi.
- Teks Studio untuk bagian (d): hampir habis, judul "Kuota balasan otomatis hampir habis", isi "Terpakai {terpakai} dari {kuota} bulan ini. Kembali penuh tanggal 1."; habis, judul "Kuota balasan otomatis habis", isi "Tamu yang chat kini dikirimi tautan menu, dan staf diberi tahu. Kuota kembali penuh tanggal 1."
- Model tidak menulis balasan. Niat bukan pesanan (minta staf, alergi atau bahan, ubah harga, di luar topik, bahasa lain, sapaan) dijawab dari teks tetap papan desain. Satu baris yang idnya tidak ada di menu cabang, tanpa kata tamu di belakangnya, membuat seluruh bacaan "tak jelas".
- Pembaca tidak pernah menjadikan jawaban buruk model sebagai pesanan diam-diam (ADR-106, hasil 40 kalimat di #935). Item tak dikenal: pesanan sebagian, baris yang terbaca masuk ringkasan dan menunggu BENAR/GANTI, item yang tak terbaca ditanyakan dengan namanya, tidak ada tautan bayar sebelum BENAR. Jumlah dibaca apa adanya (100 tetap 100; di atas 50 tamu diberi tahu batasnya dan staf dikabari); 0 menjadi tak jelas; ukuran, varian, atau pilihan di antara dua menu tidak pernah ditebak; "satu espresso" bukan bahasa lain; "cancel aja" membatalkan seperti BATAL.
- Jalur berisiko: `src/server/ai` dan migrasi.

**Risiko**

- Biaya AI per merchant; token tiap pesan dicatat di jejak (tanpa teks tamu) sejak awal.
- Manipulasi prompt oleh tamu: ia paling jauh menghasilkan keranjang berisi menu nyata yang masih harus disetujui tamu dengan BENAR dan dihargai server.
- Nama model Kenari, dukungan alat terpaksa, dan pelaporan token adalah asumsi (B1) sampai set evaluasi dijalankan.
- Ukuran potret menu belum dibatasi: menu 300 hidangan dikali 5.000 pesan berarti puluhan juta token sebulan. Ukur menu asli sebelum model dinyalakan; batas ukuran (potong dengan penanda atau jatuh ke "tak jelas") menunggu angka itu.
- Jalankan set evaluasi 40 kalimat dengan kunci asli sebelum `AI_ORDER_MODEL` diisi. Kontainer produksi sudah punya `ANTHROPIC_API_KEY` dan `AI_ANTHROPIC_BASE_URL`, jadi satu variabel `AI_ORDER_MODEL` menyalakan model: keputusan owner.

**Pertanyaan terbuka**

- Satuan kuota per merchant adalah asumsi PM (R-WA-06).
- Celah: balasan "tidak tersedia" ke tamu memuat tautan menu hanya bila alamat dasar order (`ORDER_BASE_URL`/`SITE_URL`) terisi di server; tanpa itu tautan dihilangkan, padahal teks pemberitahuan pemilik menyebut tamu dikirimi tautan. Produksi mengisinya; tes menegaskan kedua kasus.
- Kanal dan nama yang disebut di dalam kalimat pesanan belum diambil dari bacaan model (tetap dari kata tetap dan pertanyaan terpisah).

**Langkah berikutnya**

- Bagian (d): saklar order dan AI di Studio, banner 80 persen, reset kuota di admin Servana, kartu "Tamu minta staf".
- Baris ringkasan harian untuk percakapan gagal atau dipegang staf: ditunda ke bagian (d) (disetujui PM). Set evaluasi 40 kalimat dan `npm run test:wa-order-eval` belum dibangun (disetujui PM); menunggu kunci dan nama model.

**Pemilik.** Engineering; PM CRM untuk kuota.

### ORD2-07. Order WhatsApp, bagian d: Studio dan staf

**Tujuan.** Pengaturan > WhatsApp di Studio (saklar order, saklar AI, nomor staf per cabang, tautan `wa.me` per cabang), kartu "Tamu minta staf", reset kuota di admin Servana.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Rencana merged lewat #862 (`30bcc5cb`, docs/plans/2026-11-05-fase2-order-wa-d.md): empat PR, d1 pengaturan dan izin, d2 kuota dan reset admin, d3 kartu "Tamu minta staf", d4 baris ringkasan harian. Bagian a sampai c, d1 (#863), d2 (#864, #867, #868) dan d4 (#866, `2c076d70`; baris pesanan WhatsApp #893, `6959e1fd`) sudah di main; d3 (#865, `41765329`) sudah. |
| Progres kode | Sebagian | d1 merged lewat #863 (5 Nov 2026, `61c675b3`): migrasi 0134 (izin `wa_order.manage`, bawaan Owner), `src/server/order/wa/settings.ts`, halaman `/admin/m/<slug>/order-wa` (saklar order dan AI, nada, awalan kode, nomor staf per cabang, tautan `wa.me` per cabang). d2 merged lewat #864 (5 Nov 2026, `f90e105f`): `src/server/order/wa/quota-status.ts`, kartu kuota di halaman itu (normal, hampir habis, habis) dan reset kuota di konsol platform (hanya admin platform, satu transaksi, `admin_reset` dan `platform_audit_log`). d4 merged lewat #866 (5 Nov 2026, `2c076d70`, tanpa migrasi): baris "Saran" di Ringkasan harian menyebut jumlah percakapan WhatsApp yang perlu staf atau gagal dibalas. d4, baris pesanan WhatsApp di ringkasan harian (teks PM 5 Nov 2026, issue #892, merged lewat #893, `6959e1fd`, 5 Nov 2026, tanpa migrasi): `waOrderFacts` di `src/server/owner-summary/facts.ts` dan `waOrderLines` di `src/lib/owner-summary/content.ts`. d3 merged lewat #865 (`41765329`, 5 Nov 2026): kartu "Tamu minta staf" dan "Kembalikan ke agen". Banner kuota di Ringkasan: merged lewat #867 (5 Nov 2026, `81f97c38`; hanya dari 80 persen terpakai dan bila saklar order dan balasan otomatis menyala); petunjuk kolom Kuota di 390 px: #868 (`f90e105f`). Jalur berisiko: auth dan izin. |
| Unit test | Sebagian | d4: `tests/owner-summary.test.ts` (PostgreSQL: hari dengan kejadian, hari tanpa kejadian tanpa baris, tanpa nama dan nomor tamu, antar merchant, kuota di bawah dan di atas 80 persen, Saran tanpa duplikat) dan `tests/owner-summary-content.test.ts` (teks, baris bersyarat, urutan gugur di batas 1.024 karakter, nama variabel); d1: `tests/wa-order-settings.test.ts` (izin hanya Owner, nyala butuh awalan, awalan unik antar merchant, nomor staf per cabang dan per merchant, batas 5, tautan `wa.me`) dan `tests/studio-nav.test.ts`; d2: `tests/wa-ai-quota-status.test.ts` (tiga keadaan, baris bulan lama dibaca kosong, reset: pakai nol, pemberitahuan terbuka lagi, satu peristiwa, hanya merchant itu, kuota baru, gagal tanpa peristiwa). |
| Automation / E2E | Belum | - |
| QA manual | Belum | ORD-12, menunggu kode. |
| Desain (Figcraft) | Selesai | «Fase 2» / Studio HP: saklar "Balas pesan tamu" dan angka di Ringkasan; «Fase 2» / Studio HP: Pengaturan > WhatsApp (nomor, status, kuota AI, siap-pakai); «Fase 2» / Studio HP: Pengaturan > WhatsApp, tautan pesan dan QR per cabang; «Fase 2» / Studio HP: tamu minta staf; «Fase 2» / Servana Admin: reset kuota AI merchant |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Rencana #763 |

**Keputusan dan aturan produk**

- Ringkasan harian (d4, PM ordering 5 Nov 2026): tanpa baris ketujuh dan tanpa variabel baru. Prioritas baru pada baris "Saran", sesudah shift bertanda dan toko tanpa penjualan, sebelum toko yang turun: "Saran: {n} percakapan WhatsApp hari ini perlu staf atau gagal dibalas agen. Buka beranda Studio untuk melihatnya." Hanya bila n > 0; n = percakapan hari Jakarta yang diminta ke staf, belum ditangani, dan tamunya menulis terakhir pada hari itu (`last_inbound_at`, jam penahanan agen) ditambah yang gagal dibalas, sekali tiap percakapan. Tanpa nomor tamu atau isi pesan. Tautan ke Studio, dibuang paling awal bila isi lewat 1.024 karakter (ADR-054, diamandemen). PR #866.
- Ringkasan harian, baris pesanan WhatsApp (d4, teks PM 5 Nov 2026, issue #892): empat baris bersyarat tepat setelah baris penjualan, memperluas keputusan di atas (ringkasan tidak lagi selalu enam baris; sampai sepuluh). "Pesanan WhatsApp masuk: {n} pesanan, Rp{total}." bila n > 0 (pesanan `source = 'whatsapp'` pada tanggal bisnis yang sudah sampai kasir dan tidak batal, total `grand_total` rupiah bulat dengan titik ribuan); "Dibatalkan atau tidak dilanjutkan: {m}." bila m > 0 (pesanan WhatsApp batal atau kedaluwarsa pada tanggal itu, ditambah draf berisi item yang dibatalkan atau kedaluwarsa pada hari itu menurut zona waktu cabang); "Menunggu staf: {k} percakapan." bila k > 0 (percakapan `needs_staff` yang tamunya menulis terakhir pada hari Jakarta itu); "Kuota pesanan AI terpakai {persen} persen ({dipakai} dari {batas}) bulan ini." hanya dari 80 persen (aturan yang sama dengan banner kuota). Tanpa kejadian: tidak ada baris, tidak ada "0 pesanan". Tanpa nama atau nomor HP tamu, tanpa tautan; bila isi lewat 1.024 karakter setelah semua tautan dibuang, baris ini gugur dari yang terakhir. Pengirim tetap `chooseSender` (R-WA-13). Keputusan PM 5 Nov 2026 (#893): "masuk" supaya baris 1 tidak terbaca sebagai penjualan lunas (hitungannya tetap pesanan yang sudah sampai kasir dan tidak batal, termasuk yang belum dibayar); baris "Saran" (#866) kini hanya menghitung percakapan yang gagal dibalas dan belum terhitung di "Menunggu staf", jadi tidak ada duplikat, dan tanpa keduanya tidak ada baris.
- Owner membuat dan mengelola pengaturan; Manajer hanya sesuai izin. Nama izin: `wa_order.manage` (satu izin untuk pengaturan, nomor staf, dan kuota; reset kuota hanya admin platform).
- Tangkapan layar 390 px wajib di PR.

**Risiko**

- Isolasi antar merchant pada nomor staf dan kuota.

**Pertanyaan terbuka**

- Banner kuota di Ringkasan (di luar halaman Order WhatsApp): perlu keputusan PM ordering sebelum menyentuh layout merchant.
- Cabang bawaan di pengaturan (rencana induk) tidak dibangun di (d): percakapan memilih cabang dari kode toko; perlu keputusan PM ordering.

**Langkah berikutnya**

- d1: migrasi 0134, layanan pengaturan, halaman Studio.

**Pemilik.** Engineering; desainer.

### ORD2-08. Order WhatsApp, bagian e: nomor WhatsApp per merchant dan daftar siap-pakai

**Tujuan.** Merchant memasukkan nomor, memindai QR di Studio, dan memakai nomornya sendiri untuk pesan keluar; tujuh status nomor; daftar siap-pakai.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Sebagian | e1 (nomor per merchant) merged lewat #875; daftar siap-pakai (R-WA-18) merged lewat #876 (`a2f51824`); e2 (sesi OpenWA nyata dan QR di Studio, #1327) ada di PR |
| Progres kode | Sebagian | e1 (#875, `ee8ccab2`): migrasi 0136 `merchant_wa_numbers` (mode `shared`/`own`, tujuh status, nomor unik lintas merchant), `src/server/whatsapp/number-status.ts` (mesin status dan kalimat Studio), `merchant-number.ts` (minta, batalkan, pindah status bersyarat), `session-provider.ts` (antarmuka sesi OpenWA dan stub, tidak memanggil OpenWA), `chooseSender` dan `ownNumberUp` membaca status (nomor merchant hanya bila `active`), kartu Nomor pengirim di `/admin/m/<slug>/order-wa` dengan label "Sementara dikirim lewat nomor Servana". Daftar siap-pakai (PR #876): `src/server/order/wa/readiness.ts` menghitung empat butir dari data merchant (nomor WA: saklar order menyala dan nomor merchant `active` dengan kanal hidup, cadangannya awalan kode terisi dengan nomor Servana tersambung; metode pembayaran menyala; cabang aktif dengan kode dan cara pesan yang bisa dipakai tamu lewat `guestLinkChannels`; menu aktif di kategori), kartu "Siap menerima pesanan" di `/admin/m/<slug>/order-wa`. e2 (membuat sesi OpenWA dari server dengan kunci OPERATOR milik Servana, QR, penyegaran status, pemberitahuan owner saat terputus) belum dibangun. |
| Unit test | Sebagian | `tests/wa-merchant-number.test.ts` (mesin status, satu nomor satu merchant, `chooseSender` per status, isolasi merchant, guard rahasia sesi) |
| Automation / E2E | Belum | - |
| QA manual | Belum | ORD-12, menunggu kode. |
| Desain (Figcraft) | Selesai | «Fase 2» / Tujuh status nomor WhatsApp: kalimat dan langkah berikutnya; «Fase 2» / Studio HP: Pengaturan > WhatsApp (nomor, status, kuota AI, siap-pakai); «Fase 2» / Studio HP: label "dikirim lewat nomor Servana" saat nomor toko terputus |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Rencana #763 (R-WA-13 sampai 18) |

**Keputusan dan aturan produk**

- Mulai dengan satu nomor Servana bersama; model data dan konfigurasi per merchant sudah sekarang (owner 3 Nov).
- Pesan keluar merchant memakai nomor merchant bila aktif, kalau tidak nomor Servana. Saat nomor merchant terputus, semua pesan termasuk promo jatuh ke nomor Servana, tidak ditahan.
- OTP dan struk selalu lewat nomor Servana. Batas anti-blokir berlaku per nomor pengirim.
- Hanya OpenWA (owner, 13 Nov 2026, ADR-117): tidak ada WhatsApp Business API, BSP, atau verifikasi Meta. Risiko blokir dikurangi di atas OpenWA: batas promo 200 per hari, pemanasan dan jeda otomatis saat gagal, promo hanya ke nomor yang pernah menulis, email cadangan untuk kode Poin saya (#1247), balasan masuk berisi tautan chat web (#1246), dan nomor sendiri per merchant (kartu ini).
- Merchant memindai QR sendiri di Studio; software OpenWA https://github.com/rmyndharis/OpenWA, RAM server cukup dan bisa ditambah (owner).

**Risiko**

- Beberapa sesi OpenWA menambah beban RAM server.
- Status nomor disegarkan dari OpenWA setiap kali panel QR bertanya (tiap 3 detik) dan saat halaman dibuka; tidak ada pekerjaan latar.
- Rute API sesi OpenWA (0.30.0) belum dijalankan di instans owner: ASUMSI sampai uji pertama.

**Pertanyaan terbuka**

- Hasil tes API sesi sementara OpenWA dan RAM server dari Hermes (#168).

**Langkah berikutnya**

- e2 selesai di kode (#1327): tombol Buat kode QR, panel QR, sesi dan webhook masuk dibuat lewat API sesi OpenWA; uji pertama di instans owner oleh Hermes (#168). Teks status "Diminta" berubah dari menunggu tim Servana menjadi tombol Buat kode QR: perlu dicek desainer di Figcraft. Status "diblokir" jatuh ke nomor Servana seperti "terputus" (keputusan PM ordering, 5 Nov 2026).

**Pemilik.** Engineering; INTEGRASI/Hermes untuk OpenWA.

### ORD2-09. Edit menu massal seperti spreadsheet (U1)

**Tujuan.** Dua mode editor untuk data yang sama: kartu atau form untuk HP, tabel untuk jaringan besar; perubahan AI selalu jadi draf.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai (kode) | Kode di `development` lewat #1125, #1138 dan #1163; issue #1098 ditutup 13 Nov 2026. Tinggal E2E, QA manual dan prod |
| Progres kode | Selesai | Unit 2 merged (#1125), unit 4 merged (#1138). Satu PR besar atas percepatan owner (8 Nov 2026) memuat unit 3 (`listMenuTable`, `parsePaste`, aturan harga), unit 5 (undo, riwayat, saran AI), unit 6 (server action, telemetri) dan layar Studio «Edit massal» (tabel, kartu HP, tinjau, tempel, riwayat). Issue #1098. |
| Unit test | Selesai | `tests/menu-bulk-*.test.ts` (ops, migration, apply, table, paste, price-rule, help, undo, actions, ai-guard, edits); suite database nyata lulus |
| Automation / E2E | Belum | - |
| QA manual | Belum | Sasaran ukur: pemilik menaikkan 10 harga menu 10 % dalam 3 menit tanpa bantuan |
| Desain (Figcraft) | Selesai (8 Nov 2026) | File «Refactor UI Order», 9 frame «ROB U1 edit massal» (6 desktop, 3 HP), melanjutkan «Alur inti» 3.4. Tautan lihat tidak ditulis di repo (token), lihat `servana-design/fase-berikutnya/README.md` |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | ROADMAP bagian 7; rencana `docs/plans/2026-11-08-1098-edit-menu-massal.md`; manual `docs/manual/ordering/edit-menu-massal.md` (issue #1098) |

**Keputusan dan aturan produk**

- Perubahan AI jadi draf yang diperiksa owner.
- Temuan audit kode 8 Nov 2026: mode tabel Fase 0 hanya desain (ORD0-04); `menu/page.tsx` berupa daftar kartu, dan impor CSV (`csv-draft.ts`, `import.ts`) hanya membuat item baru, tidak mengubah yang ada. Mode tabel dan sunting massal dibangun dari nol.
- Rencana lapisan data (belum kode): draf perubahan dengan pratinjau diff dan hash, terapkan dan undo idempoten, tempel TSV/CSV dengan galat per baris, kolom nama, harga dasar, harga per cabang dan kanal (integer rupiah), ketersediaan, aktif, kategori, urutan dan kode kasir (SKU/PLU). Tinjau tidak menyimpan apa pun; hanya saran AI yang disimpan sebagai draf (berlabel, kedaluwarsa 7 hari), tidak pernah diterapkan oleh AI, tanpa harga (harga hanya lewat aturan harga yang diketik pemilik). Migrasi tabel baru (nomor diambil PR migrasi pertama). Desain «ROB U1» (9 frame) selesai 8 Nov 2026 dan rencana diselaraskan dengannya; UI di PR terpisah.

**Risiko**

- Fokus bisa tertarik ke enterprise; 484 dari 1000 persona simulasi punya 1 sampai 5 outlet.
- Mengubah ketersediaan banyak item sekaligus bisa mengantre banyak pemberitahuan cetak di Counter (`queueAvailabilityNotices`).

**Pertanyaan terbuka**

- Urutan terhadap ulasan dan PB1 setelah wawancara G1.
- Keputusan PM 8 Nov 2026 sudah masuk rencana: kolom tingkat merchant hanya untuk staf tanpa batas cabang, satu ringkasan Counter untuk ketersediaan lebih dari 10 item per cabang, undo sebagian. Tersisa untuk dicek: apakah Counter Android mencetak jenis ringkasan baru tanpa rilis.

**Langkah berikutnya**

- Desain papan di Figcraft (thread Desain) dan `/team-plan` engineering, paralel (8 Nov 2026).
- Diputuskan PM atas delegasi owner (praktik terbaik, 8 Nov 2026): kolom tingkat merchant hanya untuk staf tanpa batas cabang; sunting lebih dari 10 item per cabang mengirim satu ringkasan ke Counter, bukan satu per item; undo sebagian melewati baris yang sudah berubah dan melaporkannya; batas 500 baris, 3.000 perubahan, 256 KB tetap ASUMSI sampai diuji. Migrasi tetap butuh persetujuan owner di PR-nya.

**Pemilik.** PM ordering.

### ORD2-10. Template tema per jenis usaha (U14)

**Tujuan.** Branding bertingkat: logo dan dua warna, lalu font dan cover, lalu tema, lalu white-label.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai (kode) | Unit 1 sampai 6 dan 8 di `development` (#1123, #1164); Unit 7 (warna per cabang) ditunda atas keputusan PM. Issue #1099 ditutup 13 Nov 2026. Tinggal E2E, QA manual dan prod |
| Progres kode | Selesai | Issue #1099. Unit 2 merged lewat #1123 (registri template, `validateTheme`, penyelesai tiga lapis di `src/lib/brand/themes.ts`, belum dipakai halaman mana pun). Unit 3 merged: migrasi 0164 `brand_theme` (kolom `theme_*` pada `merchant_brand` dan `brands`, aditif), `src/server/brand/theme.ts` (draf, terapkan, terbit, kembalikan 30 hari), `previewApply` sebelum/sesudah. Unit 1, 4, 5, 6 dan 8 merged lewat #1164 (penyelesai tunggal, variabel `--theme-*` sampai ke tamu, `ThemePanel` di halaman Brand, Studio mengikuti brand). `displayFont` template disalin ke merek saat diterapkan, penyelesai membaca font merek; `suggestPassingColor` dipakai sebagai saran pada isu yang tak bisa disesuaikan. Angka tiap template sudah dari desain (ROB U14, 8 Nov 2026) dan ada di kode dan tes. |
| Unit test | Ada | `tests/theme-contrast.test.ts`: kontras AA tiap template dan warna ekstrem, jalan jatuh, saran, urutan lapisan. Ditambah `tests/theme-vars.test.ts` (variabel tema, kustom tanpa variabel, kontras warna ekstrem).
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Selesai (8 Nov 2026) | File «Refactor UI Order», 7 frame «ROB U14 tema»; jenis usaha di frame: Kafe, Warung, Restoran (tahap 1), usulan berikutnya Roti dan kue, Kedai minuman, Jajanan, Bar. Tautan lihat: `servana-design/fase-berikutnya/README.md` |
| Deploy dan uji prod | Belum | - |
| Dokumen | Sebagian | ROADMAP bagian 7. Rencana engineering: `docs/plans/2026-11-08-1099-template-tema.md` (audit `--brand-*`, model data, kontras, draf; PR rencana, tanpa kode) |

**Keputusan dan aturan produk**

- Hanya foto asli milik merchant; AI tidak membuat foto makanan.
- Template awal: Kafe & kopi, Warung & rumah makan, Restoran, plus Kustom (PM, owner mendelegasikan ke praktik terbaik, 8 Nov 2026; papan Figcraft ROB U14). Template mengatur susunan kartu, kepadatan, sudut, font judul, gaya kepala, dan menyarankan tiga warna; tidak mengatur foto, menu, harga, alergi, klaim, ukuran sentuh, kontras, atau alur. Template adalah daftar di kode (bukan tabel DB); merchant menyimpan template dan penimpaan di database. Dapat dikembalikan 30 hari (usulan desainer).
- Heks bebas boleh; warna yang gagal kontras WCAG disesuaikan otomatis oleh fungsi palet, dan yang tak bisa disesuaikan tetap disimpan persis, dengan peringatan dan saran warna terdekat yang lolos (PM, 8 Nov 2026; menggantikan «gagal = tolak» dan «tak bisa disesuaikan = tolak»).
- Dialog «Terapkan» menerapkan susunan dan font saja; warna hanya bila dicentang. Merchant boleh menyetel susunan kartu, kepadatan, sudut, gaya kepala setelah memilih template (kunci menjadi Kustom). Dapat dikembalikan 30 hari (satu salinan). Tidak ada tema gelap atau krem di luar Kustom. Empat template usulan menunggu.
- Warna per cabang ditunda ke unit sesudah UI Studio; per cabang cukup sampul per toko. Pembaruan template tidak menjalar sendiri; merchant memilih «Perbarui».
- Migrasi (Unit 3) tetap butuh persetujuan owner di PR-nya. Keputusan: ADR-111. Unit 4, 5, 8 dikirim dalam satu PR besar atas permintaan owner (8 Nov 2026); Unit 7 (warna per cabang) ditunda.
- Semua sistem mengikuti warna brand (owner, 8 Nov 2026; papan «ROB WARNA BRAND»): Studio, KDS, Counter Android, struk digital, dan Order; struk printer termal dikecualikan (hanya logo 1-bit dan teks kepala), warna status tidak ikut. Unit 8 rencana #1099 «Studio mengikuti brand» (setelah UI Studio); turunan gelap KDS ditulis worker KDS di `palette.ts`; catatan Counter Android ada di rencana.
- Warna selalu pilihan merchant (owner, 8 Nov 2026): heks bebas, menang atas saran template; template hanya mengatur susunan dan warnanya hanya saran yang dicentang merchant; kontras lewat varian turunan; berlaku untuk tamu, pratinjau Studio, dan per cabang (Unit 7).
- Warna tersimpan merchant tidak diubah diam-diam (PM, 8 Nov 2026, PR #1123): penyelesai menyimpan warna asli dan hanya menurunkan varian yang disesuaikan untuk teks dan kontrol (tombol, tautan, fokus); dekorasi tetap warna asli. Merchant yang tampilannya akan berubah melihat pratinjau sebelum/sesudah dan satu catatan di Studio sebelum penyelesai aktif baginya; sampai itu ada, tampilan merchant yang sudah tayang (Nostro termasuk) tidak berubah.
- Setiap tema lolos pemeriksaan kontras WCAG AA di CI dan saat dimuat; yang gagal jatuh ke template lalu ke tampilan sekarang.

**Gerbang kesiapan UI (owner, 8 Nov 2026)**

- Alur per persona, kasus tepi, kriteria selesai termasuk aksesibilitas, teks layar, cara mengukur: bagian «Kesiapan UI» di `docs/plans/2026-11-08-1099-template-tema.md`. Halaman manual (draf): `docs/manual/ordering/template-tema.md`. Papan: «ROB U14» di FigCraft. UI (Unit 4 dan 5) belum boleh ditulis sebelum PM dan desain menutup pertanyaan terbuka di bawah.

**Pertanyaan terbuka**

- Prioritas terhadap item lain.
- Angka template dan nilai gaya kepala sudah dari desain (ROB U14, 8 Nov 2026). Kapan warna per cabang dikerjakan (ditunda). Rinci di rencana #1099.

**Langkah berikutnya**

- Desain papan di Figcraft dan `/team-plan` engineering, paralel (8 Nov 2026).

**Pemilik.** PM ordering; desainer.

### ORD2-11. Laporan pajak PB1 (B10)

**Tujuan.** Laporan pajak PB1 per cabang sesuai aturan pajak yang diatur merchant.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Sebagian | Kerangka laporan sudah di `development` (13 Nov 2026); dasar pajak tetap menunggu konfirmasi konsultan. Prioritas 3 (owner, 7 Nov 2026); issue #1100. Keputusan PM 8 Nov 2026: kerangka laporan dibangun sekarang dengan banner «Dasar pajak belum dikonfirmasi»; dasar pajak tetap menunggu owner atau konsultan pajak |
| Progres kode | Ada | Kerangka laporan (tanpa migrasi, di `development` lewat #1164): `src/server/reports/pb1.ts` membaca `order_charges` bertipe `tax` dari pesanan terjual, per cabang, aturan, dan tarif; halaman `/admin/m/<merchant>/pb1`, ekspor CSV `pb1/export`, entri «Laporan PB1» di grup Uang. Dasar hitung tiap baris diambil dari aturan biaya yang tersimpan di pesanan (`subtotal`, `after_discount`, `running_total`). |
| Unit test | Ada | `tests/pb1-report.test.ts` (PostgreSQL untuk jumlah, skop merchant dan cabang, tanggal; murni untuk CSV dan banner), `tests/studio-nav.test.ts` |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Sebagian | Papan «ROB PANDUAN PB1» dan «ROB TINJAUAN persona» di Refactor UI Order (ringkasan di `servana-design/fase-berikutnya/README.md`). ASUMSI: pencocokan visual ke papan belum dilakukan. |
| Deploy dan uji prod | Belum | - |
| Dokumen | Ada | ROADMAP bagian 7, `docs/plans/2026-11-08-1100-laporan-pb1.md`, `docs/manual/ordering/laporan-pb1.md` |

**Keputusan dan aturan produk**

- Laporan hanya membaca pajak yang tersimpan di pesanan dibayar (`SOLD`, sama dengan Laporan penjualan); tidak ada hitung ulang dan tidak ada angka resmi.
- Halaman dan CSV selalu memuat catatan «Mengikuti praktik umum, konfirmasi ke konsultan pajak atau Pemda Anda», dengan pernyataan bahwa ini rekap pesanan, bukan angka resmi dan bukan nasihat pajak.
- **Dasar PB1 (owner mendelegasikan ke praktik terbaik, 8 Nov 2026, #1155):** dasar = jumlah yang dibayar tamu sebelum pajak = subtotal menu − diskon/voucher + biaya layanan dan kemasan. Urutan: diskon dulu, biaya layanan dari harga setelah diskon, PB1 dari total berjalan. Harga menu eksklusif (pajak ditambahkan; harga inklusif tetap pilihan merchant). Pajak dibulatkan per pesanan ke rupiah; pembulatan total ke Rp100 terpisah dan tidak mengubah pajak. Bawaan «Dihitung dari» di Pajak & biaya tetap Setelah diskon (berlaku untuk semua jenis biaya); untuk PB1 ada petunjuk memilih Total berjalan di bawah biaya layanan. Dasar ini tidak dinyatakan benar secara hukum; tiap Pemda bisa berbeda.
- Sumber: UU 1/2022 (HKPD) dan Perda DKI 1/2024 pasal 51 ayat (1) huruf a, dasar PBJT makanan dan minuman = jumlah yang diterima penyedia setelah potongan harga (via [detik](https://news.detik.com/berita/d-7529399/bagaimana-menghitung-pbjt-makanan-dan-minuman-begini-caranya) dan [IKPI](https://ikpi.or.id/ini-simulasi-penghitungan-pajak-barang-dan-jasa-tertentu/); teks aslinya belum dibaca langsung). Contoh Rp100.000, diskon 20%, layanan 5%: setelah diskon 80.000, layanan 4.000, dasar 84.000, PB1 8.400, total 92.400. Praktik produk sejenis: majoo menyediakan pajak sebelum/sesudah diskon, harga inklusif, dan saklar «Service Charge Dikenai Pajak» ([panduan majoo](https://majoo.id/panduan-pengguna/detail/325)). Moka, iSeller, Olsera, Qasir belum bisa diverifikasi (ASUMSI).
- Pendapat lain: layanan dihitung dari harga sebelum diskon (contoh sama jadi pajak 8.500, total 93.500). Tidak dipilih karena bertentangan dengan «setelah potongan harga».
- PB1 dikenali sebagai aturan bertipe Pajak (tanpa kolom baru). Izin: `report.read`; Manajer toko hanya cabangnya.

**Risiko**

- Dasar pajak yang berbeda dari Perda setempat berakibat kepatuhan. Catatan di halaman dan CSV adalah mitigasinya sampai konsultan pajak atau Pemda mengonfirmasi.

**Pertanyaan terbuka**

- Apakah konsultan pajak Nostro (Tebet, Bintaro, RSPI) mengonfirmasi dasar dan tarif per Pemda? Tidak memblokir.

**Langkah berikutnya**

- Konsultan pajak atau Pemda mengonfirmasi dasar dan tarif; bila berbeda, ubah bawaan di Pajak & biaya dan teks catatan.

**Pemilik.** PM ordering.

### ORD2-13. Nomor buzzer

**Tujuan.** Tamu bawa pulang dan makan di tempat tanpa meja mengetik nomor yang tertera di buzzer, supaya staf memanggil tamu dengan nomor itu. Spek PM: `servana-fase2/02-buzzer-dan-metode-bayar.md`, bagian A sampai E (bagian C sampai E menggantikan A bila berbeda). Irisan 13a, 13b dan 13c (token layar antrean) di kartu ini.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | 13a merged lewat #889 (`1f224a24`). 13b merged (issue #907, #919). 13c (token layar antrean, migrasi 0144, ADR-104) merged; saklar bunyi merged lewat #1297 dan #1309 (13 Nov 2026). |
| Progres kode | Ada | Migrasi `0139`, ADR-098, `src/server/order/buzzer.ts`, `src/lib/ordering/buzzer.ts`, `place.ts`, checkout classic, status tamu, Studio, API Counter (kolom baca), struk dapur. 13b (ADR-099, tanpa migrasi): `src/lib/ordering/queue.ts`, `src/server/order/queue.ts`, rute `/order/<slug>/antrean/<kode toko>`, `QueueDisplay`, batas `guest_buzzer_order`, penanda Studio `buzzerStale`. 13c (ADR-104, migrasi `0144`): `queue_display_screens`, `src/server/order/queue-screens.ts`, `QueueScreenForm`, bagian "Layar antrean" di Studio Perangkat, batas `queue_display_bad_token`. |
| Unit test | Ada | `tests/buzzer.test.ts` (PostgreSQL), `tests/buzzer-status-dom.test.ts`, `tests/queue.test.ts`, `tests/queue-display-dom.test.ts`, `tests/buzzer-route.test.ts`, `tests/rate-limits.test.ts`, `tests/queue-screens.test.ts` (PostgreSQL), `tests/queue-route.test.ts`. |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Sebagian | UI classic memakai pola kolom yang ada; selisih dengan papan buzzer dicatat ke sesi Desain. UI v2 (12e) oleh worker lain. Layar antrean: papan 12h/13b (dua kolom 1280x720, "Menyambung ulang", prototipe gerak v3), tautan `{{FIG:Fase 2}}` (ASUMSI: halaman «Fase 2»; pencocokan visual belum dilakukan karena papan belum bisa dibuka dari sesi engineering). |
| Deploy dan uji prod | Belum | - |
| Dokumen | Ada | `docs/plans/2026-11-05-ord2-13a-buzzer.md`, ADR-098, ADR-099 |

**Keputusan dan aturan produk (13a)**

- `buzzer_mode` per toko: mati (bawaan), wajib, atau boleh dikosongkan; `buzzer_max` rentang tampil bawaan 1-99, batas keras 4 digit.
- Berlaku untuk bawa pulang dan makan di tempat tanpa meja. QR meja, pesanan WhatsApp dan pesanan terjadwal tidak menanyakan dan tidak menyimpan nomor.
- Satu nomor untuk satu pesanan terbuka per toko (indeks unik parsial). Terbuka = menunggu bayar, diterima, ke POS, gagal POS, disiapkan, siap. Lepas saat selesai, batal, kedaluwarsa, atau refund.
- Nol di depan dibuang, 0 dan 00 ditolak. Mode dinilai server saat pesanan dibuat.
- Tamu bisa mengubah dari halaman status sampai pesanan siap, maksimal 3 kali. Staf (izin `order.create`) mengubah atau melepas nomor kapan saja selama pesanan terbuka. Semua perubahan masuk log pesanan.
- Pengaman 12 jam otomatis dibatalkan (PM, bagian E). Daftar dan detail pesanan Studio memperingatkan pesanan yang lebih dari 12 jam menahan nomor dan staf menekan "Lepas nomor".
- Layar antrean (13b): dua kolom, nomor atau kode pesanan (tidak berdampingan), selesai tampil 2 menit lalu hilang, kedip pelan satu kali 1200 ms (token `pulse`) dan pengumuman sopan, "Menyambung ulang" bila 15 detik tanpa jawaban. Layar setinggi perangkat dan tidak bergulir (issue #919, T-BZ-72): kolom yang berisi lebih banyak nomor daripada muat berganti halaman tiap 8 detik dengan tulisan "Halaman 2 dari 4", sehingga semua nomor tampil bergiliran; pergantian halaman bukan gerak, jadi "kurangi gerak" tidak perlu perilaku lain. Layar hanya menampilkan pesanan aktif yang dibuat dalam 12 jam terakhir (PM ordering, 6 Nov 2026); yang lebih tua tidak tampil, sudah ditangani lencana "Buzzer N > 12 jam" dan staf di Studio. Bila dua pesanan dalam jendela itu tetap berkode sama, keduanya tampil dengan jam kecil (jam:menit, zona waktu toko) di bawah kode. Batas per pesanan 12 percobaan per 10 menit.
- Layar antrean (13c, ADR-104): wajib token layar (`?k=`), hanya hash yang disimpan, dibandingkan constant-time; tanpa token atau token salah, dicabut, atau diputar, halaman hanya berisi teks pasang dan route data menjawab 401 tanpa data. Toko dengan buzzer mati tetap punya layar dengan label "Kode". Hanya peran dengan `device.manage` yang mengelola layar di Studio.
- Nomor tidak dikirim ke ESB, tidak sebagai data pelanggan dan tidak di catatan (PM, bagian D). Hanya Servana menyimpannya sampai ada uji pos-flatten.

**Pertanyaan terbuka**

- Izin staf memakai `order.create` (ASUMSI engineering; belum ada izin khusus buzzer).
- Kolom buzzer di ekspor CSV pesanan belum ada.
- Layar Counter Android: field `buzzerNumber` sudah ada di API pesanan, tampilan dan pengeditan di aplikasi menunggu rilis Android.

**Langkah berikutnya**

- Saklar bunyi layar antrean (R-BZ-12): merged (13 Nov 2026), tombol "Nyalakan bunyi" di kaki layar, bawaan mati, satu ketukan staf menyalakan dan memutar contoh bunyi, dua nada pendek tiap nomor baru masuk "Siap diambil". Tidak disimpan; layar yang dimuat ulang kembali senyap.
- 13c selesai di PR: alamat layar tanpa token dimatikan dan menampilkan "Pasang layar ini dengan kode dari Studio"; layar dipasang di Studio (buat, putar, cabut; maksimal 5 per toko; tautan penuh tampil sekali).
- UI v2 (12e) memakai `checkBuzzer` dan `BuzzerLine` yang sama.
- Counter Android: tampilkan dan ubah nomor.

**Pemilik.** PM ordering; engineering.

### ORD2-12. Refactor UI Servana Order (v2), satu-satunya UI tamu

**Tujuan.** Tampilan tamu baru (galeri dish, kustomisasi berjenjang dengan stepper, keranjang, checkout, status) dikerjakan dalam potongan kecil. Sejak 6 Nov 2026 tanpa bendera: v2 satu-satunya UI tamu dan kode classic dihapus (ADR-101). Rencana: `servana-refactor-ui/rencana-refactor-ui-order.md`; issue #881.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Owner menyetujui refactor 5 Nov 2026. (a) merged (#885); (b) galeri dish merged (#888, `9cd7dafb`, issue #886) dan tersambung ke bendera v2 lewat #894 (`424c27e2`, crossfade 420 ms, hanya merchant v2); (c) merged: data (#882, #884, #890) dan UI (#897); (d) keranjang merged (#905, issue #904), checkout, halaman bayar, galat pesanan dan sukses di PR #910 (issue #908); (f) status (frame 12f, issue #947): PR terbuka, belum merged. |
| Progres kode | Sebagian | (a): migrasi 0137 `merchant_settings.order_ui_version` (ADR-095), dibaca di layout Order (`data-order-ui`), pengaturan Studio hanya admin platform, token gerak v2 di `motion.css` dan `motion.ts`. (b): loader `images[]`, migrasi 0138 `dish_images.duration_ms`, anggaran media (foto 1000 px/150 KB, animasi 480 px/48 frame/800 KB), `DishGallery`, `StillAfterLoops` di `PreviewArtwork`, tombol jeda GIF dish dihapus (banner tetap). (c) UI (ORD2-12d, #897): `CustomizationV2.tsx` dan `customization-v2.ts`, `src/app/customization-v2.css` (semua selector di bawah `.tenant-canvas[data-order-ui="v2"]`). Tingkat 1 dan 2 akordeon, tingkat 3 inline, tingkat 4 dan 5 langkah; penghitung unit, stepper berhenti di kuota, foto opsi (`images[0]`) sebagai ubin atau baris dengan petak huruf awal, tombol tambah menyebut alasan, galat inline dengan gerak token v2, ketuk lagi mengosongkan pilihan opsional maksimal 1. Bentuk keranjang tidak berubah, jadi `VERSION` cart-storage tetap 1. (d) keranjang (ORD2-12e, #905): `src/app/cart-v2.css` (selector di bawah `.tenant-canvas[data-order-ui="v2"]`, gerak token `motionV2`), `CartChoicesV2.tsx` dan `choiceRows` meringkas pilihan per grup (`Topping › Boba ×2, Jelly`), penanda "Belum lengkap" dengan alasan dari `firstShortfall`, "Ubah pilihan" membuka `ItemSheet` dengan `editLine` (`CustomizationContext` dan `StepPanel` yang sama) dan menyimpan lewat `updateLineChoices`/`setLineChoices`; baris yang jadi sama digabung. Data keranjang tetap, `VERSION` tetap 1. (d) checkout (#908): `src/app/checkout-v2.css`, `CheckoutV2.tsx` (`PaymentMethodsV2`, `OrderErrorV2`) dan `checkout-v2.ts` (`methodGroups`, `orderErrorAction`); halaman bayar, galat dan sukses memakai kerangka `.success-screen` yang sama, dengan catatan "berubah sendiri" selama dapur bekerja. Layar status (e) ikut memakai gaya itu karena komponennya sama. |
| Unit test | Sebagian | `tests/order-landing.test.ts`, `tests/store-config.test.ts`, `tests/motion-tokens.test.ts`, `tests/cart-fly-dom.test.ts`, `tests/dish-photo.test.ts`, `tests/dish-photo-motion-dom.test.ts`, `tests/dish-gallery-dom.test.ts`, `tests/item-sheet-gallery-dom.test.ts`, `tests/order-menu.test.ts`, `tests/customization-v2.test.ts`, `tests/item-sheet-customization-v2-dom.test.ts`, `tests/cart.test.ts`, `tests/cart-v2-dom.test.ts`, `tests/checkout-v2.test.ts`, `tests/checkout-v2-dom.test.ts`, `tests/order-status-v2-dom.test.ts` |
| Automation / E2E | Belum | - |
| QA manual | Belum | Kasus uji R3 (matriks bagian 5 rencana) dan seed D1 sampai D9 menyusul. |
| Desain (Figcraft) | Selesai | Halaman «Refactor UI Order», frame «DISETUJUI ORD2-12a» sampai «12g» (bagian 7); keranjang dan ubah pilihan di 12e, tautan `{{FIG:Refactor UI Order}}`. |
| Deploy dan uji prod | Belum | - |
| Dokumen | Sebagian | ADR-095 (digantikan ADR-101), `docs/MOTION.md` (token v2), rencana refactor |

**Keputusan dan aturan produk**

- Tanpa bendera (owner, 6 Nov 2026, ADR-101): v2 satu-satunya UI tamu; bendera `order_ui_version`, pengaturannya di Studio, `useUiVersion`, `data-order-ui` dan kode classic (kecuali checkout; tahap 2: #910 merged, flag pemilih bayar dihapus di PR #930, ADR-103) dihapus. Kolom `merchant_settings.order_ui_version` di-drop lewat migrasi 0142 (keputusan owner 6 Nov 2026; jalan di produksi setelah kartu persetujuan owner).
- Gerak tetap CSS dan Web Animations API, tanpa pustaka baru; token v2 terpisah dari token classic.
- Animasi «tambah ke keranjang» (owner, 13 Nov 2026, issue #1283): foto menu terbang melengkung ke ikon keranjang, angka di `cartFly` (`src/lib/motion.ts`): antisipasi 280 ms, terbang 1100 ms, benturan 400 ms, jeda 400 ms, lengkung 90 px, hitungan rupiah 300 ms. Angka mengikuti prototipe yang dipilih owner, bukan README desain bila berbeda. Rincian di `docs/MOTION.md`.
- Potongan: (a) token dan bendera, (b) galeri dish, (c) kustomisasi berjenjang (data lalu UI), (d) keranjang dan checkout, (f) status (huruf (e) dipakai keranjang, ORD2-12e).
- Grup wajib di tingkat 2 ke atas hanya ditegakkan Servana, bukan ESB (keputusan PM, 5 Nov 2026).

**Risiko**

- Payload menu membengkak untuk pohon 3 sampai 5 tingkat; pohon diambil saat lembar dibuka (jawaban R2 4).
- Menyalakan v2 sebelum potongan lain siap menampilkan layar setengah jadi; bendera tetap classic sampai admin platform menyalakannya.

**Pertanyaan terbuka**

- Batas ukuran pesanan (60 baris opsi per item dan 400 baris per pesanan) disetujui PM ordering 5 Nov 2026 (ADR-096) dan berlaku sejak #882 (`291bbc10`).

**Langkah berikutnya**

- (a), (b), (c) merged; (d) keranjang merged lewat #905 (`cf073970`). Sisa: (f) status (issue #947: rincian pilihan terlipat setelah 3 baris, rangkaian Diterima sampai Selesai, "Dipanggil dengan kode pesanan", dua kolom desktop maks 960 px, indikator sambungan; foto kecil per pilihan menunggu ORD2-15), tampilan desktop kustomisasi bertingkat penuh dan tema merchant lain (belum digambar desainer), kasus uji R3 dan uji pembaca layar, ukur performa di HP menengah, seed demo tester. PM mengukur ulang anggaran media dengan foto dan klip Nostro (ukuran (b) baru terukur pada gambar sintetis).

**Pemilik.** PM ordering; engineering.

### ORD2-15. Gambar default (semua slot gambar)

**Tujuan.** Setiap tempat yang menampilkan gambar merchant punya gambar default yang menarik bila merchant tidak mengunggah, atau berkas gagal dimuat (arahan owner, 6 Nov 2026). Aset desainer: papan Figcraft «ORD2-15: Gambar default (semua slot)».

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | 15a merged (#941); 15b merged (migrasi 0143, ADR-105); 15c merged (kartu toko, pratinjau banner Studio) dan sampul default di header menu dan layar sambutan di PR (13 Nov 2026). |
| Progres kode | Sebagian | 15a: `DefaultArt` (SVG inline, aksen `--art-accent` mengikuti warna merek) untuk foto dish (kartu, baris, fitur, hero, galeri, keranjang) dan foto opsi kustomisasi, menggantikan petak huruf awal. Jenis selalu «umum». 15b: kolom `categories.art_kind` (migrasi 0143), pilihan «Jenis gambar contoh» di «Ubah kategori» Studio dengan pratinjau, jenis ikut menu tamu ke dish dan opsi, 5 SVG dish dan 5 SVG opsi lengkap. 15c: `DefaultCover` (sampul-toko dan banner-promo, aksen mengikuti merek) menggantikan pin di kartu toko tanpa sampul dan teks kosong di pratinjau banner Studio. Logo tanpa unggahan sudah memakai huruf awal merek (`TenantMark`), sama dengan monogram desain. Header menu dan layar sambutan tanpa foto sampul kini memakai `DefaultCover` (owner, 13 Nov): di header menu lebih pendek dan tidak ikut tinggi sampul tema (`clamp(96px, 28vw, 132px)`, foto tetap `clamp(148px, 42vw, 196px)`) agar menu tidak turun jauh; layar sambutan memakai tinggi sampul yang sama dengan foto. Tidak dikerjakan: katalog Counter Android ada di repo Counter. |
| Unit test | Sebagian | `tests/art-kind.test.ts`, `tests/migration-0143.test.ts`, `tests/default-art-dom.test.ts`, `tests/dish-gallery-dom.test.ts`, `tests/item-sheet-customization-v2-dom.test.ts` |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Selesai | Set 19 SVG dan SPEC dari desainer; 15a memakai `dish-umum` dan `opsi-umum`; 15b memakai semua dish-* dan opsi-* (kategori-*, sampul, banner, logo menyusul di 15c). |
| Deploy dan uji prod | Belum | - |
| Dokumen | Sebagian | Daftar tempat gambar ada di body PR 15a. |

**Keputusan dan aturan produk**

- PM ordering, 6 Nov 2026: komponen React inline supaya aksen ikut warna merek; jenis (makanan, minuman panas, minuman dingin, kue, paket, umum) kelak dipilih lewat kolom opsional di kategori Studio, bawaan umum, tanpa menebak dari nama; alt teks «Gambar contoh».
- Gambar default bukan foto menu dan tidak membawa klaim isi, bahan, atau porsi.

**Langkah berikutnya.** 15b selesai di PR (kolom jenis di kategori Studio, jenis opsi dari kategori dish anak; pemetaan kategori ke opsi-* adalah asumsi engineering, PM mengonfirmasi, ADR-105). 15c selesai (kartu toko, banner, header menu, layar sambutan); sisa: katalog Counter Android (repo Counter).

**Pemilik.** PM ordering; engineering.

### ORD2-16. Halaman setelah masuk Studio

**Tujuan.** Halaman `/admin` dulu menampilkan «Halo», «Merchant yang bisa Anda kelola», dan kartu «Owner · 34 izin». Itu pemilih toko untuk akun yang punya akses ke banyak toko; orang restoran tidak memahaminya dan akun satu toko tidak perlu memilih apa pun (arahan owner, 6 Nov 2026).

**Aturan.** Satu toko: langsung ke Studio toko itu, tanpa halaman antara. Banyak toko: «Mau mengelola toko yang mana?» dengan satu baris besar per toko (nama toko dan «Buka»), tanpa peran atau jumlah izin. Tanpa toko: pesan jelas bahwa email akun belum terhubung dan pemilik toko perlu mengundangnya. Admin platform tetap ke konsol platform. Tanpa migrasi.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Issue #951; kode ada di `development` (diverifikasi 13 Nov 2026); tinggal QA dan prod |
| Progres kode | Selesai | `src/app/admin/(app)/page.tsx` |
| Unit test | Ada | `tests/admin-home.test.ts` |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Selesai | 4 frame di file «Servana Fase 2» (6 Nov 2026): «ORD2-16: Studio HP/desktop: pilih toko saat akun punya banyak toko» (HP dan desktop), «ORD2-16: Studio HP: akun belum terhubung ke toko», «ORD2-16: Studio: akun satu toko langsung masuk». Satu baris per toko dengan tombol Buka 48 px, tanpa peran atau izin. Tautan hanya-lihat: `{{FIG:Fase 2}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Fase 2»). |
| Deploy dan uji prod | Belum | - |
| Dokumen | Ada | Kartu ini |

**Pemilik.** PM ordering; engineering.

### ORD2-17. Logo Servana «Lengkung»

**Tujuan.** Logo Servana konsep 2 «Lengkung» (dipilih owner, 6 Nov 2026) dipasang di semua tempat milik Servana, menggantikan kotak hijau berhuruf S. Header halaman tamu tetap logo merchant. Issue #958. Paket dan tabel pemasangan: `/mnt/project-files/servana-design/logo/final/PASANG.md`.

**Irisan.**

| Irisan | Isi | Status |
| --- | --- | --- |
| 17a | Studio (header, halaman masuk, undangan, reset), favicon, ikon iOS, manifest per aplikasi, header dan footer situs, gambar OG situs | Merged (PR #959) |
| 17b | Logo di template email: versi krem (`public/brand/servana-email-560.png` dan `servana-email-280.png`), alt «Servana» | Merged (PR #960) |
| 17c | Servana Counter (ikon adaptif, latar #1F5C4B), Play Store, dan `struk-satu-warna-384.png` untuk struk | Belum, di repo Counter, butuh build Android |
| 17d | Profil WhatsApp Servana (`play-store-512.png`) | Belum, dipasang manual oleh admin |

**Catatan irisan.** Struk dan bill tidak punya footer «dibuat dengan Servana» di repo ini: struk dicetak oleh Counter dan footernya adalah teks `receipt_footer` buatan merchant. Karena itu `struk-satu-warna-384.png` ikut 17c. Email memakai versi krem; header halaman tamu tetap logo merchant.

**Aturan.** Ruang kosong minimal setinggi titik tomat; lebar lambang minimal 16 px; warna titik tomat (#D9532B) tidak diubah; tanpa bayangan atau gradien. Versi terang untuk latar terang, versi gelap untuk latar gelap (footer situs). Berkas SVG dan PNG yang masuk repo dibersihkan dari metadata C2PA; `tests/servana-logo.test.ts` menjaganya. Komponen: `src/components/brand/ServanaLogo.tsx`. Aset: `public/brand/`, `public/icons/`, `src/app/icon.svg`, `favicon.ico`, `apple-icon.png`, `manifest.ts`.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #958; 17a (PR #959) dan 17b (PR #960) merged |
| Progres kode | Sebagian | 17a dan 17b merged; 17c (repo Counter) belum dikerjakan; 17d manual, belum |
| Unit test | Sebagian | `tests/servana-logo.test.ts` (aset tanpa metadata, warna titik, alt, ikon manifest) |
| Automation / E2E | Belum | - |
| QA manual | Belum | Terbuka: QA cek visual favicon, header Studio, situs, gambar OG, dan email setelah deploy |
| Desain (Figcraft) | Selesai | Terbuka: Desain cek hasil terhadap desain. Frame «Logo Servana: konsep 2 Lengkung» di «Prinsip dan navigasi». Tautan hanya-lihat: `{{FIG:Prinsip dan navigasi}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Prinsip & navigasi») |
| Deploy dan uji prod | Belum | - |
| Dokumen | Ada | Kartu ini |

**Pemilik.** PM ordering; engineering.

### ORD2-14. Pemilih metode bayar v2

**Tujuan.** Tamu v2 melihat metode bayar sebagai grup yang jelas: di kasir (tap kartu), QRIS, virtual account, dompet digital bila ada, dan kartu. Spek: `servana-fase2/02-buzzer-dan-metode-bayar.md` bagian B sampai F. Issue #908 (bagian tampilan).

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Tampilan di PR #910 (issue #908), merged; pemilih selalu aktif, flag build `NEXT_PUBLIC_ORDER_PAYMENT_PICKER_V2` dihapus (ADR-103; v2 adalah satu-satunya UI tamu, ADR-101). Payment gateway belum disetujui owner: tidak ada panggilan Midtrans baru dan alur bayar tidak berubah. |
| Progres kode | Sebagian | `PaymentMethodsV2` memakai `tenant.paymentChannels` yang sudah disaring rentang Studio; tap kartu dan kartu belum menjadi channel, jadi selalu tampil nonaktif dengan alasan "Belum diaktifkan di cabang ini." Memilih hanya mengubah channel yang sudah dikirim checkout. Belum: `loadMethodOffers` per saluran, ingat metode terakhir per perangkat, halaman VA (nomor, salin, hitung mundur), kode QRIS dan kartu di layar sendiri. |
| Unit test | Sebagian | `tests/checkout-v2.test.ts`, `tests/checkout-v2-dom.test.ts` |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Selesai | Frame 12e metode bayar, tautan `{{FIG:Refactor UI Order}}`. |
| Deploy dan uji prod | Belum | - |
| Dokumen | Sebagian | Spek fase 2 bagian B |

**Keputusan dan aturan produk**

- Tamu v2 melihat QRIS, virtual account, kartu dan tap kartu walau belum aktif, nonaktif dengan alasan (arahan owner, 6 Nov 2026); ini menggantikan "disembunyikan bagi tamu" di spek D.7 untuk tampilan ini.
- Metode hanya bisa dipilih bila channel-nya ada di konfigurasi merchant; pesanan tetap dibayar hanya dari notifikasi Midtrans yang sah.

**Langkah berikutnya.** Menunggu persetujuan payment gateway, lalu sandbox Midtrans untuk kartu dan layar VA.

**Pemilik.** PM ordering; engineering.

### ORD2-12c. Refactor UI Order tamu, R5(c): data kustomisasi berjenjang

**Tujuan.** Lapisan data dan server untuk kustomisasi berjenjang (stok opsi, kapasitas qty, batas pesanan, batas Studio dan flatten) sebelum UI baru, tanpa mengubah tampilan tamu. Kartu ini hanya bagian data R5(c); bendera `order_ui_version` dan UI punya kartu sendiri.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Disetujui owner 5 Nov 2026. Issue #880. |
| Progres kode | Sebagian | PR 1 (#882, sisi tamu: saring stok opsi, kelengkapan grup dari kapasitas qty, batas 60/400 baris, `ModifierOption.images`, ADR-096) merged (`291bbc10`, 5 Nov 2026). PR 2 (#884, Studio: `max_modifier_depth` 1..5, `max_qty` opsi 1..10 dengan petunjuk data lama; flatten: peringatan >500 opsi, ADR-097) merged (`d70c7f87`). #890 (minor Hermes #884: judul peringatan POS, ringkasan qty opsi tertutup 10) merged (`ef78263f`). Tanpa migrasi. |
| Unit test | Sebagian | #884: `tests/store-config.test.ts`, `tests/menu-validation.test.ts`, `tests/pos-flatten.test.ts`; #890: `tests/option-qty-label.test.ts`. PR 1: `tests/guest-menu-tree-capacity.test.ts`, `tests/guest-order-size.test.ts`, kasus PostgreSQL di `tests/order-menu.test.ts`. |
| Automation / E2E | Belum | - |
| QA manual | Belum | ORD-13 (`/mnt/project-files/servana-qa/flow/ORD-13-kustomisasi-berjenjang-galeri.md`): T-KB-38, T-KB-155, T-KB-156 dan batas pesanan setelah deploy. |
| Desain (Figcraft) | Tidak berlaku | Tidak ada perubahan tampilan. |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | ADR-096 (PR 1), ADR-097 (PR 2), `/mnt/project-files/servana-refactor-ui/catatan-teknis-R2-engineering.md`, `jawaban-pm-untuk-qa-refactor.md` |

**Keputusan dan aturan produk**

- Opsi habis stok tidak tampil di menu tamu dan tidak dihitung ke minimum grup; aturannya sama dengan `isDishAvailable`.
- Min/maks grup dihitung per total unit; grup lengkap bila jumlah `maxQty` opsi (maks 10 per opsi) mencapai minimum (PM C2.3).
- Pesanan tamu maksimal 60 baris opsi per item dan 400 baris per pesanan.
- Foto opsi = bingkai diam foto utama dish pilihan (PM C2.5).

**Risiko**

- Pesanan besar yang dulu lolos sekarang ditolak; batasnya jauh di atas pemakaian wajar.

**Langkah berikutnya**

- PR 2 (Studio dan flatten), lalu UI R5(c) di balik `order_ui_version`.

**Pemilik.** Engineering.

## 9. Risiko lintas fitur

| Risiko | Mitigasi |
| --- | --- |
| Hasil simulasi dianggap fakta | Gerbang G1 berjalan paralel; selalu sebut "simulasi" saat mengutip riset |
| OpenWA tidak resmi, nomor bisa diblokir | Pengaman ADR-071; batas per nomor; saran dua nomor |
| Biaya AI melebihi harga paket kecil | Kuota 5.000 per bulan, peringatan 80 persen, reset oleh admin |
| Agen AI mengarang harga, menu, atau alergi | Semua fakta dari database; alergi selalu ke staf; tes manipulasi |
| Payment gateway tak kunjung disetujui | Jalur bayar di kasir utama; bagian bergantung PG diparkir |
| Format CSV Midtrans salah tebak | Tandai ASUMSI; tunggu berkas contoh |
| Nomor migrasi dan ADR bentrok antar PR | Cek `origin/main` dan semua PR terbuka sebelum mengambil nomor. Di main: migrasi 0112 (#758), 0114-0115 (#761), 0116 (#765), 0117-0118 (#769). Sudah diambil PR terbuka: 0119 (CRM-WA c, #790) dan 0128 (#778). Dicadangkan: 0120-0122 (CRM-WA d), 0123-0124 (CRM-WA e), 0129-0134 (order WA); ADR-089 sampai 094; ORD2-13a: migrasi 0139, ADR-098 |

## 10. Pertanyaan terbuka

| Pertanyaan | Siapa |
| --- | --- |
| Kapan payment gateway disetujui dan PG apa | Owner |
| Berkas contoh laporan transaksi dan payout Midtrans | Owner, INTEGRASI |
| Hasil tes API sesi sementara OpenWA, RAM server, pesan masuk (Hermes #168) | Hermes |
| Nama izin baru untuk pengaturan WhatsApp (Q-ORD-14) | Engineering |
| Urutan U1, U14, B10 sesudah wawancara G1; siapa dan dari segmen mana yang diwawancarai | Owner, PM ordering |
| Dasar pajak PB1 setelah diskon voucher | Owner |
| Batas biaya AI per merchant selain kuota | Owner |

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

### ORD2-19. Riwayat pesanan tamu di HP dan tampilan baru status pesanan

| Bidang | Isi |
|---|---|
| Issue | #1438 |
| Keputusan | Owner, 14 Nov 2026: tamu yang memesan dari HP yang sama bisa melihat riwayat dan membuka status pesanan lama, tanpa login. Riwayat per brand untuk sekarang; lintas brand ditunda. |
| Perilaku | Tombol Riwayat di kepala menu (hanya di HP yang pernah memesan di brand itu) membuka `/order/<slug>/riwayat`. Daftar dibaca dari browser: id pesanan, slug dan nama brand, nomor, waktu. Tanpa nama, nomor telepon, atau isi pesanan. Maksimal 30 pesanan dan 30 hari. Status tiap baris dibaca dari server per merchant dan per id; server tidak berubah. "Hapus riwayat di HP ini" menghapus daftar brand itu. Tautan status lama tetap terbuka, dan membukanya di HP ini menambahkannya ke daftar. |
| Struktur data | Slug dan nama brand ikut disimpan supaya lintas brand bisa dinyalakan nanti tanpa mengubah data. Brand dengan domain sendiri punya daftar sendiri, karena browser memisahkan penyimpanan per domain. |
| Status pesanan | Ilustrasi per tahap (diterima, disiapkan, siap, selesai) dengan gerak lewat token motion; berhenti bila `prefers-reduced-motion`. |
| Desain | `desain-status-riwayat/board.html` di folder bersama proyek (disetujui owner 14 Nov 2026). Belum ada papan Figcraft. |
| Progres kode | Berjalan: `src/lib/ordering/order-history.ts`, `OrderHistoryExperience.tsx`, `OrderStatusArt.tsx`; tes `order-history.test.ts` dan `order-history-dom.test.ts`. |

### ORD2-22. Keranjang dan checkout jadi satu halaman Pesanan

Issue #1506, rencana `docs/plans/2026-11-14-1506-halaman-pesanan.md`. Keranjang dan checkout memuat barang dan total yang sama dua kali, jadi keduanya satu halaman di `/checkout`; `/cart` mengalihkan ke sana. Halaman memuat baris pesanan (jumlah, catatan, ubah pilihan, tambah menu, pasangan menu), mode layanan, data tamu, cara bayar, dan dock total. Cara bayar yang dipilih dari awal: channel online pertama, Bayar di kasir hanya bila itu satu-satunya (P1 audit klik). `order.checkout_started` kini menyala saat tamu mulai memilih atau mengisi, bukan saat halaman dibuka. P3: channel online terakhir yang dipilih atau dikirim diingat di perangkat tamu (hanya kodenya, per merek) dan dipilih lebih dulu bila masih tampil; Bayar di kasir tidak diingat. P2: bila toko hanya punya satu cara bayar, halaman menulisnya satu kalimat ("Bayar dengan QRIS", "Bayar di kasir"), sudah terpilih, tanpa daftar; virtual account dengan beberapa bank tetap punya tombol bank.

P6 (catatan baris): catatan di halaman Pesanan tersimpan otomatis saat fokus keluar dari editor; Escape atau Batal membuang.

### ORD2-23. Tombol «Pesan lagi» di Riwayat

Issue #1516, usulan P5 dari audit klik, disetujui owner 15 Nov 2026. Tiap baris Riwayat yang sudah terbaca punya tombol «Pesan lagi». Server (`GET /order/{slug}/orders/{id}/reorder`) hanya menyebut isi pesanan lama menurut id menu dan id pilihan, tanpa harga. Halaman mencocokkannya dengan menu yang sedang tampil: harga dan ketersediaan dari menu sekarang, pilihan yang masih cocok dengan aturan grup, catatan dibawa bila toko menerima catatan. Semua masuk: keranjang terisi dan tamu langsung ke `/checkout` (order ulang 3 menu: 9 ketukan jadi 3). Sebagian masuk: yang tidak ikut disebut per nama dengan sebabnya (tidak ada di menu, habis, pilihan berubah, melewati batas per pesanan) dan tamu memilih «Lanjut ke Pesanan». Tidak ada yang masuk: keranjang tidak berubah. Pesanan dari cabang lain tidak dimasukkan ke keranjang cabang ini. Checkout tetap menghitung ulang harga dan ketersediaan di server.

### ORD2-21. Redesain halaman checkout tamu

Issue #1458. Mengikuti papan `desain-bayar/board-checkout`: satu kolom berisi kartu Pesanan Anda (dengan Ubah ke keranjang), Data Anda (nama dan nomor HP dengan label Wajib atau Opsional, sembunyi mengikuti ORD2-20), Cara bayar, Voucher atau kode promo (satu baris yang dibuka), dan Rincian. Dock bawah memuat total dan satu tombol. Chip meja di kepala. Warna lewat token merek; tidak ada gambar menu karena keranjang belum menyimpan foto.

### ORD2-20. Nama dan nomor HP tamu di checkout: sembunyikan, opsional, wajib

| Bidang | Isi |
|---|---|
| Keputusan | Owner, 14 Nov 2026: nama dan nomor HP tamu di checkout bisa diatur dari Studio, tampil atau tidak, opsional atau wajib. |
| Pengaturan | Studio > Pengaturan > Pelanggan: dua sakelar per kolom, "Tanyakan nama di checkout" dan "Wajib isi nama", "Tanyakan nomor HP di checkout" dan "Wajib isi nomor HP". Tiga keadaan: sembunyi (tanya mati), opsional (tanya nyala, wajib mati), wajib (keduanya nyala). Wajib tanpa tanya ditolak saat menyimpan. Bisa per cabang; kosong di cabang mengikuti merchant. Migrasi `0184_guest_contact_shown.sql` (kolom `show_name`, `show_phone`, bawaan nyala, jadi tidak ada toko yang berubah). |
| Perilaku | Kolom yang disembunyikan tidak muncul di checkout dan nilai yang tetap dikirim diabaikan server (tidak disimpan, tidak masuk CRM). Tanpa nomor HP, OVO tidak ditawarkan (butuh nomor); tamu yang masuk dengan nomornya tetap memakai nomor itu. Pesanan WhatsApp tidak terpengaruh. |
| Catatan | Kolom lama `require_name` dan `require_phone` tetap menyimpan "wajib"; tidak dihapus. |
| Progres kode | Berjalan: `src/server/order/menu.ts` (`guestCheckoutRules`), `place.ts`, `CheckoutExperience.tsx`, `fields.ts`; tes `guest-contact-shown.test.ts` dan satu tes Postgres di `guest-orders.test.ts`. |

### ORD2-18. Menu rekomendasi dan upselling

**Tujuan.** Merchant membuat menu rekomendasi sendiri di Studio, tamu melihatnya tanpa terganggu, dan hasil upselling/cross-selling terlihat di dasbor Studio. Issue #1026.

**Irisan.**

| Irisan | Isi | Status |
| --- | --- | --- |
| 18a | Halaman «Rekomendasi (tampil di menu tamu)» di Studio: tombol «Isi dari yang paling laris» (penjualan 30 hari), petunjuk ke Saran tambahan | Selesai (#1027) |
| 18b | Tawaran cross-sell/upsell di keranjang (mesin `getRecommendations` dipasang ke halaman tamu, tayangan dan hasil dicatat); atribusi «dibeli» ke pesanan juga untuk tamu tanpa nomor | Selesai (#1030, #1032); indeks `source_order_id` di #1040; belum: kirim `channel` keranjang, tawaran di checkout |
| 18c | Kartu «Hasil rekomendasi dan tawaran» di Saran tambahan: tampil, ditambah, dibeli, tambahan omzet, per sumber, 7/30/90 hari | Selesai (#1038); blok pembanding holdout menunggu sumber data (ADR-107) |
| 18a-2 | Baris di menu tamu mengikuti keranjang: «Cocok dengan pesananmu» dengan pilihan server (maks. 6) dan lencana alasan; kosong atau gagal kembali ke unggulan. Studio: pratinjau 6 menu terlaris dengan «Pakai daftar ini» sebelum mengganti daftar. Keranjang mengirim `channel` ke rute saran | Selesai (#1047) |
| 18a-3 | Baris «Cocok dengan pesananmu» melapor hasil: `accepted` saat menu dari baris masuk keranjang, id tayangan di memori tab (dikreditkan ke pesanan); tayangan dicatat sekali per kunjungan per menu; saran ditanyakan lagi saat kuantitas berubah (aturan `min_cart_total`) tanpa tayangan baru. Issue #1050 | Di PR |

**Temuan.** Mesin tawaran dan halaman Saran tambahan sudah ada, tetapi halaman tamu belum memanggilnya, sehingga angka performa kosong. Baris «Rekomendasi» di menu tamu memakai daftar unggulan manual (`featured_dishes`, maksimal 12 per cabang).

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #1026; 18a, 18b, 18c merged |
| Progres kode | Sebagian | 18a: `topSellingDishIds`, `FeaturedPicker`; 18b: `CartOffer`, rute `suggestions`, `offer-link.ts`; 18c: `OfferResults`; 18a-2 belum |
| Unit test | Ada | `cart-offer-dom`, `suggestions-route`, `offer-attribution-parse`, `offer-link`, `offer-results`, `crm-core` |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Dalam proses | Diminta ke Desain 7 Nov 2026: kartu rekomendasi, tawaran di keranjang, komponen dasbor. Tautan menyusul |
| Deploy dan uji prod | Belum | - |
| Dokumen | Ada | Kartu ini |

**Pemilik.** PM ordering; engineering; Desain.

## Riwayat perubahan

| Tanggal | Perubahan |
| --- | --- |
| 8 Nov 2026 | Kartu ORD2-11: kerangka laporan PB1 dengan banner dasar pajak belum dikonfirmasi, issue #1100. |
| 8 Nov 2026 | ORD2-11b (#1155): dasar PB1 ditetapkan mengikuti praktik umum; banner diganti catatan «konfirmasi ke konsultan pajak atau Pemda Anda». |
| 7 Nov 2026 | ORD2-18: irisan 18a-3 (baris «Cocok dengan pesananmu» melaporkan hasil, issue #1050) di PR. |
| 7 Nov 2026 | Kartu baru ORD2-18: menu rekomendasi dan upselling, issue #1026; irisan 18a di PR. |
| 6 Nov 2026 | ORD2-17: irisan 17a (PR #959) dan 17b (PR #960) merged; struk pindah ke 17c (Counter); 17d manual, belum. |
| 6 Nov 2026 | Kartu baru ORD2-17: logo Servana «Lengkung»; irisan 17a (Studio, favicon, manifest, situs) di PR, issue #958. |
| 6 Nov 2026 | Kartu baru ORD2-16: halaman setelah masuk Studio (langsung ke toko bila hanya satu), issue #951. |
| 6 Nov 2026 | ORD2-16: desain Figcraft selesai (4 frame di «Servana Fase 2»), status Desain jadi Selesai. |
| 6 Nov 2026 | Kartu baru ORD2-15 (gambar default), irisan 15a: foto dish dan foto opsi. |
| 6 Nov 2026 | ORD2-15 irisan 15b: jenis gambar contoh per kategori (migrasi 0143, ADR-105). |
| 6 Nov 2026 | Kartu ORD2-13: irisan 13b (layar antrean, batas per pesanan, penanda Studio), issue #907, ADR-099. |
| 6 Nov 2026 | Kartu ORD2-13: irisan 13c, token layar antrean (migrasi 0144, ADR-104); alamat tanpa token dimatikan, Studio menampilkan pemasangan layar. |
| 6 Nov 2026 | Kartu ORD2-13: layar antrean berganti halaman bila nomor lebih dari yang muat, issue #919. |
| 13 Nov 2026 | Kartu ORD2-12: animasi «tambah ke keranjang» lebih lambat dan melengkung (token `cartFly`), issue #1283. |
| 6 Nov 2026 | Kartu ORD2-12: potongan (f) status, frame 12f, issue #947. |
| 15 Nov 2026 | Kartu ORD2-23 (tombol «Pesan lagi» di Riwayat), issue #1516. |
| 14 Nov 2026 | Kartu ORD2-22 (keranjang dan checkout jadi satu halaman), issue #1506. |
| 14 Nov 2026 | P4: kotak "Ingat nama dan nomor saya" di Data Anda, mati secara bawaan; tersimpan hanya di perangkat tamu, kolom yang disembunyikan Studio tidak pernah disimpan (ORD2-20). |
| 14 Nov 2026 | Kartu ORD2-21 (redesain halaman checkout tamu), issue #1458. |
| 14 Nov 2026 | Kartu ORD2-20 (nama dan nomor HP tamu di checkout bisa disembunyikan dari Studio), migrasi 0184. |
| 14 Nov 2026 | Kartu ORD2-19 (riwayat pesanan tamu per brand di browser HP, ilustrasi dan gerak halaman status), issue #1438. Papan desain disetujui owner. |
| 6 Nov 2026 | Kartu ORD2-12: potongan (d) bagian checkout, halaman bayar, galat pesanan dan sukses; kartu baru ORD2-14, issue #908, PR #910. |
| 6 Nov 2026 | Kartu ORD2-12: potongan (d) bagian keranjang (ORD2-12e), issue #904, PR #905. |
| 5 Nov 2026 | Kartu ORD2-12c (refactor UI Order, R5(c) bagian data), issue #880, ADR-096. |
| 3 Nov 2026 (revisi) | Menanggapi review Hermes: status ditulis sebagai fakta dengan head SHA, #761 diperbarui menjadi merge (`d84210bc`), ADR yang masih di PR terbuka ditandai, jalur berkas diberi awalan `/mnt/project-files/`, penanda Figcraft dijelaskan, ADR index ROADMAP diperbarui, CLAUDE.md dan AGENTS.md menunjuk ke `docs/prd/`. |
| 3 Nov 2026 | PRD dirombak menjadi komprehensif: tujuan, persona, ruang lingkup, keputusan, dan kartu per fitur dengan progres kode, unit test, E2E, QA, desain, dan uji prod. Status diambil dari main `4bfa76a`, PR terbuka #758 #761 #765 #768 #769 #778 #779, dan laporan QA. |
