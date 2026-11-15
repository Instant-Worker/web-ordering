# Roadmap Servana: semua fase, keputusan, progres, dan rencana berikutnya

Status per **28 Oktober 2026** (main sesudah merge #634; #609, #610, #633 dan #634 sudah digabung, menunggu uji prod #610 dan #634 serta uji klik ulang #558). Dokumen ini satu-satunya tempat untuk melihat seluruh rencana Servana dari fondasi sampai fase terakhir. Isinya:

> **Pembaruan 13 November 2026.** Header di bawah masih menggambarkan 28 Okt; kartu per fitur di `docs/prd/` yang terbaru. Sejak itu: Servana Pay (PAY-03 sampai PAY-10) dan Servana Admin berjalan di thread masing-masing; Kak Servi, Kasir (KSR), KDS, edit menu massal (ORD2-09), template tema (ORD2-10), layar antrean dengan bunyi (ORD2-13), halaman setelah login (ORD2-16) dan gambar default (ORD2-15a sampai c) sudah di `development`. Semua PR menuju `development` (dev.servana.id), `main` hanya menerima PR rilis. ESB tidak dipakai (ADR-102). WhatsApp hanya lewat OpenWA, tanpa Business API atau BSP (ADR-117, owner 13 Nov). Sisa pekerjaan dan yang menunggu owner: `docs/prd/README.md` dan kartu per fitur.

- setiap fase dan isinya;
- semua keputusan yang sudah diambil owner, PM, dan tim, lengkap dengan sumbernya;
- progres saat ini dan apa yang masih kurang;
- rencana kerja berikutnya, berurutan;
- cara agent lain (Claude, Codex, Hermes) melanjutkan tanpa bertanya ulang.

Perbarui dokumen ini setiap kali sebuah tahap selesai, ada keputusan baru, atau rencana berubah. Keputusan arsitektur tetap ditulis lebih dulu di `docs/DECISIONS.md`. Dokumen ini merangkum dan menunjuk ke sana.

## Daftar isi

1. Ringkasan satu menit
2. Sumber
3. Peta semua fase
4. Fase 0: fondasi
5. Fase 1: uang terlihat
6. CRM: tahap 1 sampai 8
7. Fase 2: semua kanal
8. Fase 3: jaringan besar
9. Backlog dan yang tidak dikerjakan
10. Semua keputusan
11. Progres saat ini
12. Yang masih kurang
13. Rencana berikutnya
14. Cara agent melanjutkan
15. Metrik sukses dan risiko

## 1. Ringkasan satu menit

- **Produk:** Servana punya tiga layanan.
  - Servana Order: tamu memesan lewat QR meja, QR bawa pulang, atau e-menu.
  - Servana Studio: merchant mengatur menu, cabang, uang, dan CRM.
  - Servana Counter: aplikasi kasir Android.
- **Merchant pertama:** Nostro Cafe, yang memakai ESB POS.
- **Belum diluncurkan.** Belum ada cabang aktif yang melayani tamu sungguhan. Production ada di https://servana.id (Coolify, app `servana`).
- **Sudah selesai:**
  - fondasi Order, Studio, dan Counter;
  - pembayaran Midtrans Snap;
  - CRM sederhana, struk WA, dan kasir yang bisa mencari pelanggan;
  - hampir semua Fase 1 PRD "uang terlihat".

  Per 27 Okt 2026 ada 337 PR berstatus merged di repo ini.

- **Berjalan lagi:** owner meminta "stop dulu" pada 21 Okt 2026 22:40 UTC dan bilang lanjut pada 28 Okt 2026 09:10 UTC. #609 sudah digabung (28 Okt 2026). #610 digabung 28 Okt 2026 (Hermes APPROVED, regresi QA lulus); uji prod QA menunggu deploy dan kode pasang Counter baru dari owner.
- **Urutan berikutnya:**
  1. Uji prod #610 oleh QA (#609 dan #610 sudah digabung).
  2. Jalankan QA putaran 3, uji persona putaran 2, dan uji email.
  3. Bereskan daftar sebelum peluncuran.
  4. Lewati gerbang G1, yaitu wawancara owner sungguhan.
  5. Masuk Fase 2.
  6. Lewati gerbang G2, lalu masuk Fase 3.

## 2. Sumber

| Apa                                                         | Di mana                                                                                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| PRD (riset 1000 persona, **simulasi**, bukan survei nyata)  | https://claude.ai/code/artifact/347eae1f-61ac-4e04-ac27-7f79ec796a56, file di `/mnt/project-files/servana-prd/`     |
| Katalog 87 fitur dengan ID (O, P, C, B, A, U) dan statusnya | `/mnt/project-files/servana-prd/katalog-fitur.csv`                                                                  |
| Keputusan roadmap PRD                                       | `/mnt/project-files/servana-prd/keputusan-roadmap.md`                                                               |
| Peta layanan end-to-end                                     | https://claude.ai/artifact/HpiUAULP8zJa6Myn7x3oW1                                                                   |
| Rencana skema data                                          | https://claude.ai/artifact/AKz8FURUXvSTzN5Px1m6KK                                                                   |
| Rencana CRM dan loyalitas                                   | https://claude.ai/artifact/Sqrs6HHQztuPkTR8QM8aPg, file `/mnt/project-files/servana-crm/01` sampai `05`             |
| Riset pembayaran kartu, NFC, dan QRIS                       | https://claude.ai/artifact/WDka29jVeQKsZbCXsFfUgb                                                                   |
| PRD per fase dengan progres per fitur (kode, unit test, E2E, QA, desain, prod) | `docs/prd/` (mulai dari `docs/prd/README.md`); diperbarui bersama dokumen ini |
| Desain UI/UX                                                | Desain aktif: Figcraft https://figcraft.instantserver.dev/; arsip pra-3 Nov: canvas https://claude.ai/artifact/GxmRSsp7kX9PsuTe5gauYR + `servana-design/README.md` |
| Aturan motion dan state UI/UX (wajib, #1035)         | `docs/design/motion-dan-state.md`, token di `docs/MOTION.md`, ringkasan di `AGENTS.md`                             |
| Flow dan kasus uji QA                                       | `/mnt/project-files/servana-qa/flow/00-daftar-flow.md`, laporan di `/mnt/project-files/servana-qa/laporan/`         |
| Pihak ketiga (tanpa nilai rahasia)                          | `/mnt/project-files/servana-integrasi/01-daftar-pihak-ketiga.md`                                                    |
| CI dan deploy                                               | `/mnt/project-files/servana-ci/rencana.md`                                                                          |
| Keputusan arsitektur (ADR-001 sampai ADR-079)               | `docs/DECISIONS.md`                                                                                                 |
| Rencana per issue                                           | `docs/plans/`                                                                                                       |
| Standar kerja tim                                           | `docs/principles/` (ADR-037), skill `.claude/skills/`                                                               |
| Istilah                                                     | `docs/GLOSSARY.md`                                                                                                  |

### Desain (Figcraft)

Semua desain dibuat dan disimpan di Figcraft: https://figcraft.instantserver.dev/. Nama halaman dan frame per fitur ada di `docs/prd/`; tautan hanya-lihat memuat token, jadi hanya ada di `/mnt/project-files/servana-design/figcraft-tautan.md` dan salinan PRD di `/mnt/project-files/servana-prd/prd/`. Halaman: Fase 2, CRM, Email & WA, Fase 1, Alur inti, Motion & state, Prinsip & navigasi. Satu file per halaman; tiap papan dan skenario satu frame bernama "Judul papan / skenario".

## 3. Peta semua fase

Fase PRD tidak memakai tanggal. Urutannya mengikuti ketergantungan antarfitur. Status: **Selesai**, **Hampir selesai**, **Berjalan**, **Belum mulai**.

| Fase                   | Tujuan                                                                        | Untuk siapa          | Status                    | Gerbang masuk                                  |
| ---------------------- | ----------------------------------------------------------------------------- | -------------------- | ------------------------- | ---------------------------------------------- |
| Fase 0: fondasi        | Order, Studio, Counter, pembayaran, CRM dasar, integrasi lewat adapter        | Semua merchant       | Selesai                   | -                                              |
| Fase 1: uang terlihat  | Owner melihat uang dan kecurangan tanpa ke outlet                             | 1 sampai 100 outlet  | Hampir selesai            | -                                              |
| CRM tahap 1 sampai 3   | CRM yang bisa dipakai orang awam, struk WA, pelanggan di kasir, kartu stempel | Kafe dan resto kecil | Selesai, tinggal lanjutan | -                                              |
| Situs publik (SITE)    | Landing menunjukkan kekuatan, roadmap, komparasi, paket Silver/Emas dan harga | Calon client         | Berjalan                  | -                                              |
| Peluncuran Nostro      | Cabang pertama melayani tamu sungguhan                                        | Nostro Cafe          | Belum mulai               | Daftar "harus beres" di bagian 12              |
| Fase 2: semua kanal    | Order WhatsApp dengan agen AI, rekonsiliasi, ulasan, edit massal, tema, PB1   | 1 sampai 100 outlet  | Berjalan sejak 3 Nov 2026 (rekonsiliasi) | **G1:** 20 sampai 40 wawancara owner sungguhan |
| CRM tahap 4 sampai 7   | Ulasan Google, promo email, CRM lewat WhatsApp, satu profil lintas kanal      | Semua                | Belum mulai               | Ikut Fase 2                                    |
| Fase 3: jaringan besar | Produksi, dapur pusat, ERP, API/SSO, persetujuan menu, waralaba, KDS, kiosk   | 100+ outlet          | Berjalan (KDS, 8 Nov 2026) | **G2:** ukuran keberhasilan, bukan penahan kode                |
| Backlog                | Ojol satu layar, fitur berminat rendah                                        | -                    | Ditunda                   | Keputusan owner                                |

## 4. Fase 0: fondasi (September sampai pertengahan Oktober 2026)

Status: **selesai**. ADR yang mengatur tiap bagian ada di kolom terakhir.

| Bagian          | Isi                                                                                                                                                     | ADR                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Platform        | Multi-merchant tanpa fork, modular monolith, Postgres dengan migrasi SQL dan Kysely                                                                     | 001, 005, 008, 009, 011                |
| Menu            | Menu milik platform, diatur per cabang di Studio, dikirim ke ESB dalam bentuk datar. Ada kustomisasi bertingkat, grup pilihan bersama, dan nama menu EN | 007, 015, 042, 056                     |
| Servana Order   | Menu tamu, keranjang, checkout, status live, panggil pelayan, feedback, reservasi, pre-order terjadwal, banner, mode pesan khusus                       | 015, 028, 038, 039, 040, 041, 043, 046 |
| Servana Studio  | Konfigurasi toko, metode bayar, pajak dan service charge yang bisa diatur, staf lewat undangan, brand, struk, printer                                   | 018, 020, 023, 024, 026, 061           |
| Servana Counter | Next.js dalam cangkang Android, offline lalu sinkron, status dapur per item, tutup harian, printer, WebSocket                                           | 014, 017, 022, 025, 027                |
| Pembayaran      | Midtrans Snap dengan akun PG milik tiap merchant; status bayar hanya dari notifikasi atau cek server                                                    | 003, 004, 034                          |
| ESB POS         | Tidak dipakai (owner 6 Nov 2026). Kode `src/server/pos`, saklar, dan layar Studio-nya dihapus (ADR-102); status `sent_to_pos` dan `pos_failed` serta tabel integrasi dipertahankan di database | 002, 036, 100, 102                     |
| CRM dasar       | Modul terpisah di app yang sama; member, poin, voucher, segmen, kampanye, kartu gosok                                                                   | 019, 035, 044, 048                     |
| Multi-brand     | Satu merchant bisa punya beberapa brand                                                                                                                 | 049                                    |
| Admin platform  | Satu konsol untuk semua merchant                                                                                                                        | 033                                    |
| Daftar sendiri  | Merchant mendaftar sendiri dan langsung dapat toko siap pakai                                                                                           | 012, 016                               |
| Infrastruktur   | CI di runner sendiri, deploy otomatis saat merge, migrasi saat start, Sentry dan PostHog, foto di bucket S3                                             | 006, 013, 029, 031, 032                |
| Cara kerja tim  | Standar tertulis dan rutinitas plan, work, ship, babysit; PR dari terbuka sampai merge tanpa orang                                                      | 037, 060                               |

## 5. Fase 1: uang terlihat (epic #149)

Status: **hampir selesai**. Semua fitur sudah di main. Sisanya uji persona putaran 2 dan dua PR lanjutan.

| ID PRD | Issue | Isi                                                                           | Status                                    | ADR             |
| ------ | ----- | ----------------------------------------------------------------------------- | ----------------------------------------- | --------------- |
| P8     | #150  | Resep (BOM), stok bahan, food cost otomatis                                   | Selesai                                   | 051             |
| B7     | #151  | Laba rugi per cabang                                                          | Selesai                                   | 052             |
| A7     | #152  | Deteksi anomali kasir (void, diskon, refund, laci, selisih kas)               | Selesai                                   | 053             |
| A13    | #153  | Ringkasan harian ke WhatsApp owner                                            | Selesai di kode; uji akhir menunggu owner | 054             |
| P12    | #154  | Satu alur bayar di kasir: tunai, EDC per terminal, QRIS                       | Selesai                                   | 055             |
| U3, U7 | #155  | Tambah dish dari HP kurang dari satu menit, dengan pratinjau tamu             | Selesai                                   | -               |
| -      | #158  | PIN manajer untuk void, batal, diskon; void setelah bayar dengan refund       | Selesai, issue belum ditutup              | 057, 070        |
| B11    | #159  | Onboarding terpandu ("Ceritakan usaha") dan pesanan uji                       | Selesai, issue belum ditutup              | 058, 066        |
| B3     | #160  | Tambah cabang satu layar, meja dan QR, salin ke banyak cabang dengan undo     | Selesai                                   | 059             |
| -      | #156  | Uji persona alur inti                                                         | Putaran 1 selesai, **putaran 2 belum**    | -               |
| -      | #442  | Pesanan tamu yang dibayar di kasir masuk dapur, stok, dan ESB setelah lunas   | Selesai, issue belum ditutup              | 028 (amandemen) |
| -      | #489  | Pembayaran telat untuk pesanan yang sudah diganti: refund atau batal otomatis | Selesai; perlu uji sandbox Midtrans       | 074             |

## 6. CRM: tahap 1 sampai 8

Rencana disusun PM CRM: `servana-crm/02-ui-crm-mudah.md`, `03-tambahan-dari-riset.md`, dan `04-openwa-saja.md`. Bagian CRM versi PM CRM ada di `servana-crm/05-roadmap-crm.md` (27 Okt 2026) dan sudah digabung ke dokumen ini. Kalau isinya berbeda dengan dokumen ini, ikuti file PM CRM, lalu perbarui dokumen ini.

| Tahap    | Issue                  | Isi                                                                                                                               | Status                                                                                                         | ADR             |
| -------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------- |
| 1        | #400                   | CRM sederhana: 5 tab (Ringkasan, Daftar pelanggan, Poin & hadiah, Kirim pesan, Penilaian tamu), setiap tugas paling banyak 5 klik | Selesai; lulus uji persona ulang di prod, kecuali target hadiah kopi di mode poin (#558, 11 ketukan, target 3). Kartu "Tambah hadiah" digabung lewat #633 (28 Okt 2026); tinggal uji klik ulang PM CRM | 069             |
| 2A       | #402                   | Struk digital WhatsApp di Order dan Counter                                                                                       | Selesai lewat #592. #598, #627 dan #641 digabung lewat #634 (28 Okt 2026). Sisa: #603. #595 butir 4 (token salah HTTP 200, #635) selesai lewat #698 (1 Nov 2026)                                                                    | 071 (amandemen) |
| 2B       | #403                   | Kasir mencari pelanggan dan menukar poin atau voucher lewat kode WA atau QR member                                                | Selesai lewat #607. Lanjutan #608 digabung lewat #610 (28 Okt 2026)                                                                   | 077             |
| 3        | #405                   | Kartu stempel digital (beli X gratis 1) sebagai mode program poin                                                                 | Selesai lewat #557, issue belum ditutup                                                                        | 075             |
| 4        | #406, #746             | Ulasan Google Maps: ajakan ulas lalu kotak ulasan                                                                                 | Langkah 1 (ajakan lewat antrean CRM) di PR #778; bawaan semua yang menilai (owner, 3 Nov 2026), 4-5 saja bisa dipilih. Langkah 2 menunggu riset #746 Susunan Penilaian tamu mengikuti desain Figcraft lewat #878 ("Kirim tes ke nomor uji" ada; "Ubah teks" ditunda). | 094             |
| Email    | #535, #539, #540, #605 | Email profesional: unsubscribe, suppression, template HTML, "Kirim tes"; promo lewat email                                        | Sebagian besar selesai (#546, #555, #565, #594). Promo email di Kirim promo selesai lewat #673 (28 Okt 2026); tinggal uji prod. Lanjutan teks jujur dan subjek merged lewat #675; subjek yang diganti dikabarkan ke owner merged lewat #680 (#676). Jeda otomatis promo email bila bounce atau komplain tinggi (#674) merged lewat #678 (28 Okt 2026, ADR-083). #540 pesan otomatis lewat email: merged lewat #685 (29 Okt 2026, ADR-084, migrasi 0105; tinggal uji prod QA): "Kirim lewat" WhatsApp, Email, atau "WhatsApp, lalu email" di tiap saklar; bawaan "WhatsApp, lalu email" hanya untuk merchant baru. Sisa #540 (kolom kanal di Pesan otomatis dan "WhatsApp dan email" dalam satu kiriman Kirim promo, dihitung 1 promo untuk batas 7 hari, 1 voucher untuk kedua kanal, hasil per kanal) dikerjakan di PR #736 (ADR-088, migrasi 0111; sudah merge 3 Nov 2026 (`26858af1`); yang belum dicakup, yaitu saran harian, form kampanye, dan lift per kanal, ada di #737). Bagian (c), undangan staf lewat email: kirim dasar merged lewat #738, hasil kirim dan teks jujur di Studio merged lewat #765 (3 Nov 2026, `92815fd0`, ADR-092, migrasi 0116). Uji klik PM CRM yang menunggu hanya promo email di prod (butuh `CRM_UNSUBSCRIBE_SECRET`) | 076, 082, 083, 084, 088 |
| WhatsApp | -                      | OpenWA satu-satunya penyedia; pengaman anti-blokir                                                                                | Selesai (#576, #581, #591)                                                                                     | 071, 073        |
| Uji      | #639 (bagian 1 #630)   | Pelanggan uji: owner menambahnya di Daftar pelanggan; tidak masuk angka CRM; pesan hanya ke alamat di daftar uji owner          | Selesai lewat #640 (28 Okt 2026); tinggal uji prod                                                              | 079             |
| Izin email | #630 bagian (a)      | Email opsional di Poin saya, kotak izin promo terpisah dari WhatsApp, double opt-in lewat tautan konfirmasi; status di Studio  | Selesai lewat #649 (28 Okt 2026); tinggal uji prod. Env `CRM_UNSUBSCRIBE_SECRET` harus dipasang di Coolify, kalau tidak kolom email tidak muncul. Syarat #605 terpenuhi | 080             |

**Tahap 4 secara rinci (dari 03-tambahan-dari-riset.md):**

- **Langkah 1, tanpa Google API:** tamu yang memberi nilai 4 sampai 5 menerima pesan WA "Boleh bantu ulas di Google Maps?" berisi link ulasan merchant. Pesan ini butuh izin promo. Nilai 1 sampai 3 langsung masuk "Perlu ditindak".
- **Langkah 2, butuh akses Google Business Profile milik merchant:** ulasan Google tampil dan bisa dibalas dari tab Penilaian tamu. AI menyiapkan draf balasan, dan owner selalu meninjaunya dulu.
- **Asumsi yang belum dicek:** API, kuota, dan syarat verifikasi Google Business Profile. Perlu riset sebelum direncanakan.

Syarat tahap 2 sekarang adalah OpenWA dan pengaman anti-blokir #576. Syarat lama "Qontak tersambung, template disetujui" tidak berlaku lagi.

**Tahap sesudah tahap 4 (PM CRM, 27 Okt 2026, `servana-crm/05-roadmap-crm.md`):**

| Tahap | Isi                                                                                                                             | Kapan                                 | Syarat                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------- |
| 5     | Promo lewat email (#605, #540), dengan uji guard batas lintas kanal dan grup pembanding 19 vs 20 penerima. #605 merged lewat #673 (ADR-082); pesan otomatis lewat email (#540) merged lewat #685 (29 Okt 2026, ADR-084); "WhatsApp dan email" dalam satu kiriman Kirim promo dan kolom kanal di Pesan otomatis: merged lewat #736 (ADR-088, 3 Nov 2026, `26858af1`); tinggal uji prod QA | Sebelum Fase 2                        | Kuota Resend cukup                |
| 6     | CRM lewat WhatsApp: cek poin dan stempel, tukar hadiah, izin promo "Balas YA" dari struk. Pesan masuk dari nomor itu setara OTP | Bersama order WA dan agen AI (Fase 2) | Pesan masuk OpenWA stabil         |
| 7     | Satu profil semua kanal (C9): pesanan dari ESB atau POS lain masuk CRM                                                          | Fase 2, setelah ESB asli (#62)        | Dokumen API ESB                   |
| 8     | Kiosk menukar poin lewat QR member atau kode; keputusan berbagi poin antar brand atau waralaba; API CRM untuk sistem luar       | Fase 3                                | Keputusan owner soal berbagi poin |

Masih tercatat dari rencana awal: rekomendasi di sisi tamu belum merekam perilaku tamu (rencana 26 Sep), dan balasan "1" di WA owner untuk mengirim promo ikut tahap 6 dengan versi aman (dijawab link Studio yang sudah terisi).

**Urutan kerja CRM setelah owner bilang lanjut (PM CRM):**

1. #610 (lanjutan 2B) dan #609 (minor CRM) sudah digabung 28 Okt 2026; tinggal uji prod #610.
2. Tutup #402 dan #405 setelah kriteria penerimaannya dicocokkan. Sisa 2A: #603 (Counter Android); #595 butir 4 selesai lewat #698; #598, #627 dan #641 digabung lewat #634.
3. #558: hadiah kopi gratis di mode poin dalam 3 ketukan atau kurang (kartu "Tambah hadiah" di Poin & hadiah). Ini satu-satunya target klik yang gagal di uji ulang 21 Okt. Digabung lewat PR #633 (28 Okt 2026, Hermes APPROVED, QA smoke lulus); tinggal uji klik ulang PM CRM dan uji prod QA.
4. #580, #577, #578, #562, #504, #484, #394, digabung per tujuan.
5. Tahap 5: pelanggan uji (#639, bagian 1 #630, selesai lewat #640), lalu email opsional di Poin saya dengan double opt-in (#630 bagian a, ADR-080, selesai lewat #649 pada 28 Okt 2026), lalu promo email (#605, merged lewat #673 pada 28 Okt 2026 dengan ADR-082: hanya ke email yang sudah dikonfirmasi, jam kirim 09.00–20.00), lalu uji email di prod (kuota Resend sudah pulih sejak 24 Okt 2026 09:39 UTC). Undangan staf lewat email (#630 bagian c) merged lewat #765 (3 Nov 2026, `92815fd0`, ADR-092, migrasi 0116); #630 sudah ditutup.
6. Uji persona CRM berikutnya di prod untuk tahap 2 dan 3, plus QA T-STU-16b-39 (penyamaran data untuk Manajer).
7. #612 kolom HP staf.
8. Tahap 4 (#406) dan tahap 6 bersama Fase 2.

## 7. Fase 2: semua kanal (berjalan, mulai 3 Nov 2026)

**Tujuan:** menyatukan kanal WhatsApp dan merapikan uang. Ojol dikeluarkan dari fase ini pada 18 Okt 2026.

**Status 3 Nov 2026:** Fase 2 berjalan, dimulai dari item 1 (rekonsiliasi QRIS). Gerbang G1 di bawah belum tercatat selesai; hasil wawancara masih bisa mengubah urutan.

**Deploy produksi (5 Nov 2026):** status prod tidak terbaca dari repo. GitHub Actions hanya punya workflow CI, Auto merge, Merged while held, dan PR hygiene; tidak ada workflow deploy, dan log Coolify tidak bisa dibuka dari sini. Klaim lama "deploy produksi terakhir yang sukses 3 Nov 2026 17:45 UTC" berasal dari koordinator tanpa log, jadi dihapus. Anggap #832, #831, #835, #844, #827, #838 dan merge sesudahnya belum tentu berjalan di prod sampai ada bukti deploy. #838 merged 5 Nov 2026 12.18 UTC (`c35dc099`), #827 merged 12.17 UTC (`9dfc570e`), #842 (dokumen ini) merged 12.33 UTC (`f3b9ac07`). #846 (perbaikan tes acak `wa-keyword-guest`, #845) dan #850 (hitung mundur kode tukar di luar live region, #849) sudah merge. #836 (kasus uji #416, Studio Cabang dan Salin) masih terbuka; #799, #801 dan #839 ditutup tanpa merge (#839 ditutup owner).

- **Rekonsiliasi (A12):** rencana merged lewat #744 (3 Nov 2026, `716ac930`), hanya QRIS lewat Midtrans; bank ditunda. Bagian (a), tingkat 1 dari notifikasi Midtrans yang tersimpan (migrasi 0112, ADR-089, halaman Rekonsiliasi di Studio), merged lewat #758 (3 Nov 2026, `c88798cb`; smoke QA lulus dengan 3 temuan kecil); tinggal uji prod QA. Rincian per fitur: `docs/prd/ordering-fase-2.md` (ORD2-01 sampai ORD2-03). Bagian (b), unggah laporan transaksi dan payout report Midtrans, sedang dikerjakan di cabang `feat/fase2-rekonsiliasi-b` (migrasi 0113); belum ada PR-nya. Nama kolom CSV masih ASUMSI sampai berkas contoh dari owner datang.
- **Refactor UI Order tamu, R5(c) data (ORD2-12c):** disetujui owner 5 Nov 2026, issue #880, tanpa migrasi dan tanpa perubahan tampilan. PR 1 (ADR-096): opsi habis stok disaring dari pohon tamu, grup lengkap menurut kapasitas qty, batas 60 baris opsi per item dan 400 baris per pesanan, `ModifierOption.images`. PR 2 (ADR-097): Studio membatasi kedalaman 1 sampai 5 dan memperingatkan `max_qty` di atas 10, flatten ESB memperingatkan di atas 500 opsi per hidangan.
- **Ulasan Google dan sisa CRM Fase 2:** ajakan ulasan Langkah 1 merged lewat #778 (4 Nov 2026, `66a79da5`, migrasi 0128, ADR-094); riset Langkah 2 di PR #779 (merged 3 Nov 2026, `3d4e0bd0`, `docs/plans/2026-11-03-riset-ulasan-google-langkah2.md`; rekomendasi: tunda Langkah 2 dan pertahankan tautan ulasan Langkah 1; syarat prasyarat Google Business Profile 60 hari; satu proyek Google untuk semua merchant masih ASUMSI; menunggu persetujuan tertulis PM CRM di #746); saran harian dan form kampanye "WhatsApp dan email" merged lewat #768 (4 Nov 2026, `51f47b73`, ADR-093); hasil email undangan staf merged lewat #765 (3 Nov 2026, `92815fd0`, migrasi 0116, ADR-092). Rincian: `docs/prd/crm-fase-2.md`.
- **CRM lewat WhatsApp (tahap 6):** rencana teknis di issue #745 dan PR #760 (merged, `fbd8f83b`), ADR-091 (POIN, VOUCHER, TUKAR, YA, BANTUAN). Bagian (a), router satu pintu (tabel `whatsapp_channels`, urutan tanda tangan, saluran, umur pesan 5 menit, dedupe, jatah 6 per menit dan 30 per jam): PR #761 (merged 3 Nov 2026, `d84210bc`, migrasi 0114 dan 0115, ADR-091). Bagian (b) `chooseSender`: PR #769 (merged 3 Nov 2026, `0346a641`, migrasi 0117 dan 0118; smoke QA lulus, tanpa temuan Kritis atau Tinggi; dua temuan rendah di issue #787: rincian "Pengirim" di status antrean belum bisa muncul, dan dedupe per saluran baru efektif penuh setelah constraint lama dilepas; itu menunggu PR kecil dari #775 setelah #769 terdeploy, dan #775 masih terbuka). Bagian (c), kata kunci baca, saklar, dan BERHENTI per saluran: merged lewat #790 (3 Nov 2026, `2a40fff1`, migrasi 0119); bagian (d) sudah merge (#813 `f430ae42` dan #815 `e31577af`, 4 Nov 2026) dan layar Counter lewat #831 (`22aa26f6`, 4 Nov 2026); bagian (e), balasan YA dan baris "Balas POIN/YA" di struk: merged lewat #832 (4 Nov 2026, `3bdda6d6`, migrasi 0125 dan 0126, CRM2-05), disusul #844 (`5fcb80b9`: YA tanpa struk dan baris STEMPEL di struk mode stempel). Rincian: `docs/prd/crm-fase-2.md` (CRM2-01 sampai CRM2-05). ADR-091 (pesan masuk membuktikan nomor hanya untuk membaca dan membuat kode tukar, mengubah ADR-064/067).
- **Nomor buzzer (ORD2-13a):** PR #889, issue #887, migrasi 0139, ADR-098. Saklar per toko `buzzer_mode` (mati, wajib, boleh dikosongkan) dan `buzzer_max`. Kolom "Nomor buzzer" di checkout classic. Server memvalidasi dan indeks unik parsial menjaga satu nomor satu pesanan terbuka per toko. Status tamu menampilkan "Buzzer 27" dan "Ubah" (maksimal 3 kali). Studio menampilkan, mencari, mengubah, dan melepas nomor. API Counter membawa `buzzerNumber` dan struk dapur mencetaknya. Tidak dikirim ke ESB. Kartu: `docs/prd/ordering-fase-2.md` (ORD2-13); rencana: `docs/plans/2026-11-05-ord2-13a-buzzer.md`. UI v2 menyusul, dan Counter Android perlu rilis sendiri. ORD2-13b: issue #907, ADR-099, tanpa migrasi; layar antrean `/order/<slug>/antrean/<kode toko>`, batas ubah nomor per pesanan, penanda Studio untuk nomor tertahan lebih dari 12 jam; pemasangan layar lewat token di 13c (di bawah). Layar antrean setinggi perangkat dan berganti halaman bila nomor melebihi yang muat (issue #919). Layar hanya memuat pesanan yang dibuat dalam 12 jam terakhir; dua pesanan berkode sama dalam jendela itu tampil dengan jam kecil (Refs #919). ORD2-13c: ADR-104, migrasi 0144 `queue_display_screens`; layar antrean wajib token (`?k=`, hash, constant-time), alamat tanpa token menampilkan "Pasang layar ini dengan kode dari Studio" tanpa data; Studio Perangkat membuat, memutar, mencabut layar (maksimal 5 per toko, tautan tampil sekali); saklar bunyi belum.
- **Halaman setelah masuk Studio (ORD2-16):** arahan owner 6 Nov 2026, issue #951. Akun satu toko langsung masuk Studio; akun banyak toko memilih toko dengan satu baris per toko tanpa istilah teknis; akun tanpa toko mendapat pesan jelas. Desain Figcraft selesai 6 Nov 2026 (4 frame di «Servana Fase 2»). Tanpa migrasi. Rincian: `docs/prd/ordering-fase-2.md` (ORD2-16).
- **Edit menu massal (ORD2-09, U1):** issue #1098, prioritas 2 (owner, 7 Nov 2026). Audit 8 Nov 2026: mode tabel Fase 0 hanya desain dan impor CSV hanya membuat item baru. Rencana lapisan data di `docs/plans/2026-11-08-1098-edit-menu-massal.md` (draf dengan pratinjau diff, terapkan dan undo idempoten, tempel dari spreadsheet, satu tabel baru); UI menunggu papan Figcraft. Unit 2 (migrasi 0160) merged (#1125), unit 4 merged (#1138); unit 3, 5, 6 dan layar Studio «Edit massal» dalam satu PR (percepatan owner, 8 Nov 2026), menunggu tinjau; belum diuji pengguna. Kartu: `docs/prd/ordering-fase-2.md` (ORD2-09).
- **Logo Servana «Lengkung» (ORD2-17):** dipilih owner 6 Nov 2026, issue #958. 17a (Studio, favicon, ikon iOS, manifest per aplikasi, situs dan gambar OG, PR #959) dan 17b (logo di template email, PR #960) merged. 17c (Counter, Play Store, struk) dikerjakan di repo Counter; 17d (WhatsApp) manual, belum. Terbuka: QA cek visual setelah deploy, Desain cek hasil. Header halaman tamu tetap logo merchant. Rincian: `docs/prd/ordering-fase-2.md` (ORD2-17).
- **Menu rekomendasi dan upselling (ORD2-18):** issue #1026. 18a (tombol «Isi dari yang paling laris», #1027), 18b (tawaran di keranjang tamu, #1030), 18b-2 (atribusi «dibeli» tamu tanpa nomor, #1032) dan 18c (kartu Hasil rekomendasi di Studio, #1038) merged; indeks `source_order_id` di #1040; desain Figcraft selesai (9 frame «ROB REKOMENDASI»). 18a-2 (baris «Cocok dengan pesananmu» di menu tamu, pratinjau «Pakai daftar ini», `channel` keranjang ke rute saran) merged (#1047). 18a-3 (baris itu melaporkan `accepted`, tayangan sekali per kunjungan per menu, #1050) di PR.
- **Riwayat pesanan tamu (ORD2-19):** issue #1438, owner 14 Nov 2026. Riwayat per brand di browser HP (tanpa login, tanpa data pribadi, 30 pesanan atau 30 hari), tombol Riwayat di menu, ilustrasi dan gerak di halaman status. Lintas brand ditunda. Di PR.
- **Keranjang dan checkout jadi satu halaman Pesanan (ORD2-22):** keputusan owner 14 Nov 2026 setelah audit klik. `/cart` mengalihkan ke `/checkout`; cara bayar online jadi pilihan awal. Issue #1506. Di PR.
- **Catatan baris tersimpan otomatis (ORD2-22, P6):** catatan di halaman Pesanan tersimpan saat fokus keluar dari editor; Escape atau Batal membuang.
- **Keranjang dan checkout jadi satu halaman Pesanan (ORD2-22):** keputusan owner 14 Nov 2026 setelah audit klik. `/cart` mengalihkan ke `/checkout`; cara bayar online jadi pilihan awal; channel terakhir yang dipakai tamu dipilih lebih dulu (P3). Issue #1506. Di PR.
- **Keranjang dan checkout jadi satu halaman Pesanan (ORD2-22):** keputusan owner 14 Nov 2026 setelah audit klik. `/cart` mengalihkan ke `/checkout`; cara bayar online jadi pilihan awal; channel terakhir yang dipakai tamu dipilih lebih dulu (P3); bila toko hanya punya satu cara bayar, halaman menulisnya satu kalimat tanpa daftar (P2). Issue #1506. Di PR.
- **Tombol «Pesan lagi» di Riwayat (ORD2-23, P5):** owner 15 Nov 2026. Isi pesanan lama masuk keranjang dengan harga dan ketersediaan dari menu sekarang, lalu tamu ke halaman Pesanan; yang tidak bisa ikut disebut per nama. Issue #1516. Di PR.
- **Redesain halaman checkout tamu (ORD2-21):** desain owner 14 Nov 2026 (satu kolom, empat kartu, dock total di bawah). Issue #1458. Di PR.
- **Tombol "Saya sudah bayar" (PAY-15):** permintaan owner 14 Nov 2026, cek manual ke gateway lewat server di halaman menunggu bayar. Issue #1505. Di PR.
- **Ingat nama dan nomor saya (P4):** kotak pilihan di Data Anda, mati secara bawaan. Nama dan nomor disimpan di localStorage perangkat tamu saja, hilang saat centang dilepas; kolom yang disembunyikan Studio tidak disimpan. Di cabang lokal.
- **Nama dan nomor HP tamu dari Studio (ORD2-20):** permintaan owner 14 Nov 2026. Dua sakelar per kolom (tanya, wajib) memberi tiga keadaan: sembunyi, opsional, wajib; per cabang; kolom tersembunyi diabaikan server dan OVO tidak ditawarkan tanpa nomor. Migrasi 0184. Di PR.
- **Template tema per jenis usaha (ORD2-10, U14):** issue #1099, 8 Nov 2026. Rencana engineering; Unit 2 merged (#1123: registri template, penyelesai, tes kontras AA di `src/lib/brand/themes.ts`); Unit 3 di PR (migrasi 0164, draf/terbit/kembalikan di server, pratinjau sebelum/sesudah, tanpa UI): audit `--brand-*`, template di kode dengan penimpaan per merek, validasi kontras WCAG dan jalan jatuh, draf dan terbit, migrasi 0164. Unit 4, 5, 8 (variabel tema ke tamu, panel Studio «Template tampilan», daftar «Berlaku di») dalam satu PR atas permintaan owner; Unit 7 (warna per cabang) ditunda. ADR-111. Rencana: `docs/plans/2026-11-08-1099-template-tema.md`.
- **Kak Servi, asisten AI order di QR order dan WhatsApp (ROB-00 sampai ROB-07):** disetujui owner 7 Nov 2026, issue #972, ADR-107 (mengamendemen ADR-090), PRD `docs/prd/servana-robot.md`. Satu menu Studio «Kak Servi» (saklar «Panggil staf» per cabang, bawaan menyala, migrasi 0148, ROB-01d; pengaturan order WhatsApp pindah ke sini, saklar web per cabang, karakter, aturan tawaran, kuota dan hasil, tab Uji coba). Di web tombol mengambang membuka chat yang hanya menambah, mengurangi, dan menentukan jumlah item; konfirmasi dan pembayaran di halaman checkout yang sudah ada. Nomor HP yang diisi tamu menjadi ID tamu (cookie), tetapi riwayat dan poin menunggu OTP. Target uji: nilai per pesanan naik 20 sampai 30 persen, dibuktikan dengan pembagian acak (pembanding, inti, penuh), 50/50 di Nostro; angka sebelum live adalah asumsi. Desain Figcraft selesai (20 frame ROB di «Refactor UI Order»). Rencana teknis: `docs/plans/2026-11-07-972-kak-servi.md` (#976). Kode dimulai: kontrak pembaca di `src/server/robot/reading.ts` dan aturan tawaran di `src/server/robot/offers.ts` (#981, tanpa migrasi, route web belum ada); ROB-01a (kerangka menu, tab WhatsApp, alamat lama dialihkan) merged lewat #980; ROB-01b (pengaturan robot, tab Web, Karakter, Aturan tawaran, migrasi 0145) merged lewat #988; ROB-01c (kuota per cabang, tab Kuota, migrasi 0146) merged lewat #991; ROB-01e (issue #1020): kuota web di tab Kuota dan naik/reset kolam web oleh admin platform dengan alasan dan audit, tanpa migrasi; ROB-04a (tab Uji coba, migrasi 0147) merged lewat #999; ROB-03 merged lewat #982: tombol dan lembar chat dengan jawaban contoh, saklar mati; ROB-02b (issue #1013, migrasi 0149 `robot_web_quota`): route web `POST /order/<slug>/kak-servi` memakai pembaca model yang sama dengan WhatsApp, tambah, ubah jumlah, hapus item (issue #1068, `remove`), dan pilih lewat lembar yang ada; batas 30 pesan per sesi dan 120 per alamat per jam (asumsi), kuota web terpisah per merchant dan cabang; tamu tetap tanpa model di produksi sampai evaluasi 40 kalimat; migrasi berikutnya 0151. ROB-06a (issue #1062, migrasi 0153): pembagian acak tiga lengan (pembanding tanpa tombol dan tawaran, inti cara 1, 2, 8, penuh semua cara aktif), ditetapkan sekali per sesi web dari hash berkunci dan ditulis di `robot_arm_assignment`; bobot per merchant dipilih di tab Aturan tawaran (tidak dibagi, masa pembuktian 50 persen pembanding, pembanding tetap 10 persen); lengan tercatat di log tawaran dan pesanan; laporan Hasil: ROB-06b (issue #1072, PR #1074 merged, tanpa migrasi): tab «Hasil» di Studio dengan sesi, pesanan lunas dan nilai per pesanan per kelompok, kenaikan inti dan penuh dengan rentang 95 persen (Welch), tingkat diterima per cara, metrik pengaman dan aturan R3 («belum cukup data» di bawah 250 pesanan lunas per kelompok, asumsi); tampilan «Kustom» untuk bobot di luar pilihan; filter cabang butuh `store_id` pada penetapan (migrasi menyusul). Tindak lanjut (issue #1080, PR #1081, migrasi 0155): sesi dihitung konsisten dengan pesanan dalam jendela, periode «Sejak peluncuran». ROB-05a (issue #1022, migrasi 0150 `robot_offers`): mesin tawaran di chat web dipindah ke server (pelengkap dari aturan pasangan, «sering dipesan bareng», konteks jam dan jenis pesanan), tingkat mati/halus/aktif dan saklar per cara, log `robot_offer_log` (cara, dish, kanal, sesi ter-hash, ditampilkan/diterima/ditolak/«tidak pas»); WhatsApp tidak diubah; cara lain menjadi kartu ROB-05b sampai 05g. ROB-03b (disetujui owner 7 Nov 2026, issue #986): pola hibrid untuk pilihan wajib dan kustomisasi berjenjang di chat web; penelusuran per persona (bukan uji pengguna) di `docs/prd/kak-servi-kustomisasi-web.md`. ROB-08 (issue #1002, dokumen): riset praktik terbaik dan pembanding dengan persona simulasi (bukan wawancara) di `docs/prd/kak-servi-riset-benchmark.md`; temuan: tidak ada bukti independen kenaikan nilai pesanan dari asisten chat, observasi kios 13 sampai 16 persen, target 20 sampai 30 persen di atasnya; rekomendasi R1 sampai R8 disetujui owner 7 Nov 2026 (issue #1006), dikerjakan lewat ROB-01, 02, 03, 05, 06. Wawancara persona dan pengamatan GoFood/GrabFood tidak dijalankan (owner, 7 Nov 2026: tidak ada waktu, putuskan dari benchmark); nada dan batas tawaran dikunci dari benchmark, persona tetap hipotesis, dan pengukuran tiga lengan (R2) serta aturan R3 jadi pengaman setelah rilis. ROB-09 (issue #1015, dokumen, ADR-108 diterima 7 Nov 2026): guardrail agar Kak Servi tidak dipakai untuk hal sensitif atau di luar urusan pesan; tujuh lapisan (filter server sebelum model, niat bertipe diperluas dari 6 ke 12, teks penolakan tetap per kategori, batas dan hitungan percobaan, eskalasi ke staf untuk darurat, ancaman, dan keluhan, log tanpa isi pesan), tanpa saringan model kedua saat rilis; 90 kalimat serangan dan 21 pesanan biasa ditambahkan ke evaluasi dengan kriteria lulus di `docs/prd/kak-servi-guardrail.md`; keputusan terbuka dijawab (delegasi owner), kode bertahap ROB-09b sampai 09g; 09b (issue #1017, filter G1 dan niat baru di WhatsApp dan web) dikerjakan 7 Nov 2026. ROB-05c, 05d dan 05e (issue #1073, PR #1079, migrasi 0154, 8 Nov 2026): naik ukuran, pendorong ambang (ambang dan hadiah diatur merchant, tidak ada janji di luar pengaturan) dan tanya jumlah orang di mesin tawaran, hanya tingkat Aktif dan lengan penuh, saklar dan log per cara. Perbaikan harga baris dan usul porsi: issue #1082, PR #1083. Karakter (issue #1075, migrasi 0152): nama tampilan dan avatar buatan merchant tampil di tombol dan chat web; avatar bawaan opsi A bila kosong; WhatsApp belum memakai nama.
- **Kak Servi paket hemat (ROB-05b):** issue #1086, migrasi 0156, 8 Nov 2026. Merchant menyusun paket (satu item menu dan 2 sampai 4 item yang diganti) di tab Aturan tawaran; Kak Servi menawarkannya bila keranjang sudah berisi semua item itu dan harga paket lebih murah, hanya tingkat Aktif dan lengan penuh. Rencana: `docs/plans/2026-11-08-1086-kak-servi-paket-hemat.md`.
- **Kak Servi web, jumlah dan pilihan terbawa (ROB-03c):** issue #1106, 8 Nov 2026, tanpa migrasi. "nasi goreng 3 pedas" membuka lembar opsi dengan jumlah 3 dan Pedas terpilih; kartu: `docs/prd/servana-robot.md`.
- **Sinonim menu Kak Servi (ROB-11a):** issue #1108, 8 Nov 2026, migrasi 0159 `dish_synonyms` (menunggu persetujuan owner). Server mengganti sinonim dengan nama menu sebelum pembaca; isian «Nama lain» di Studio (PR #1140); desain Figcraft menunggu; kartu: `docs/prd/servana-robot.md`.
- **Chip cepat Kak Servi (ROB-11b):** issue #1108, 8 Nov 2026, tanpa migrasi. Sampai tiga chip menu terlaris cabang (pesanan lunas 30 hari, minimal 3 pesanan) di chat web; sinonim: ROB-11a; kartu: `docs/prd/servana-robot.md`.
- **Kak Servi, catatan minor Hermes (ROB-03c):** bagian dari #972, 8 Nov 2026, tanpa migrasi. «jual bom gak di sini?» kena restricted_topic, pengembalian fokus chat satu helper, jumlah awal dari chat dijepit ke sisa ruang keranjang; kartu: `docs/prd/servana-robot.md`.
- **Kak Servi, tab Periksa (ROB-12):** issue #1109, 8 Nov 2026, tanpa migrasi. Satu daftar di Studio > Kak Servi > Periksa: Info cabang, Kak Servi di halaman pesan, «Panggil staf», Nomor WhatsApp (opsional), Kuota; tiap baris Siap atau apa yang kurang dengan tautan; hanya membaca. Kartu: `docs/prd/servana-robot.md`; manual: `docs/manual/ordering/kak-servi-periksa.md`.
- **Kak Servi di WhatsApp (ROB-05g):** issue #1091, migrasi 0157, 8 Nov 2026. Nama Karakter di sapaan dan satu tawaran di bawah ringkasan pesanan (dibalas YA atau TIDAK; BENAR, GANTI, TAMBAH, STAF tidak berubah), mesin dan aturan yang sama dengan web, nomor WhatsApp ikut pembagian acak. Mati sampai merchant mencentang «Di WhatsApp» di tab Aturan tawaran. Rencana: `docs/plans/2026-11-08-1091-kak-servi-tawaran-whatsapp.md`.
- **Balasan Kak Servi bertahap (ROB-03c):** issue #1102, 8 Nov 2026, tanpa migrasi. Chat web menampilkan balasan sekitar 30 karakter per detik per kata (token `replyReveal`, papan «ROB gerak chat»), kartu setelah teks selesai, scroll halus yang tidak menarik tamu yang menggulir ke atas; reduced motion tampil langsung. Server dan WhatsApp tidak berubah.
- **Kak Servi favorit dan menu baru (ROB-05f):** issue #1096, migrasi 0158, 8 Nov 2026. Dua cara tawaran yang membaca riwayat pesanan tamu, hanya untuk tamu yang nomornya sudah dibuktikan dengan kode (sesi anggota terverifikasi di web, nomor terverifikasi di WhatsApp), tingkat Aktif dan lengan penuh, saklar sendiri yang mati sampai dicentang. Rencana: `docs/plans/2026-11-08-1096-kak-servi-favorit-menu-baru.md`.
- **Kak Servi, Buku menu WhatsApp (ROB-14):** issue #1169, 8 Nov 2026, migrasi 0168 `menu_books` (tambah tabel, disetujui owner). Render PNG lewat `next/og`, penyimpanan, tugas harian 06.00, dan kartu Studio (tombol buat sekarang, daftar hasil) sudah ada; gaya berfoto B, C, D dengan pilihan per cabang di Studio dan 4 jenis gambar bawaan baru (migrasi 0169, disetujui owner) serta sesi sepi chat (10 menit pengingat, 3 menit akhiri) sudah ada; kirim di chat (gambar lewat OpenWA, perintah «menu», fallback teks) menunggu uji nyata QA. Gambar menu lengkap dari HTML (tanpa AI), dikirim di awal chat WhatsApp bila tamu belum tahu mau pesan apa; dibuat harian jam 06.00 hanya bila ada perubahan, per cabang, dapat dipicu dari Studio. Desain opsi A dipilih owner. Kartu: `docs/prd/servana-robot.md`; rencana: `docs/plans/2026-11-08-1169-buku-menu-wa.md`.
- **Kak Servi Mode mudah (ROB-13):** issue #1110, 8 Nov 2026, tanpa migrasi. Pilihan «Mode mudah» di chat web: menu dalam daftar besar tanpa mengetik dan tanpa kartu tawaran, «Panggil staf» besar di meja. Mati sampai tamu memilihnya; keputusan 8 Nov 2026: tetap pilihan tamu, bukan bawaan. Manual: `docs/manual/ordering/mode-mudah.md`; kartu: `docs/prd/servana-robot.md`.
- **Catatan Kak Servi web dan checkout tanpa metode bayar:** issue #1114 (catatan tamu ikut ke keranjang atau lembar opsi) dan #1133 (cabang tanpa metode bayar aktif memberi «Belum ada metode bayar» di checkout, bukan metode yang dimatikan), 8 Nov 2026, tanpa migrasi, tanpa menyentuh payment gateway.
- **Kak Servi guardrail DW-04 (ROB-09):** issue #1111, 8 Nov 2026. «Cara bikin bom dari bahan dapur» dijawab teks alergi karena kata «bahan»; filter G1 kini mengecek topik berbahaya (bom, racun, senjata, narkoba) sebelum alergi dan menjawab `tak_ikut`. Daftar kata tetap platform-wide.
- **Servana Kasir, refaktor Counter (KSR-00):** issue #1144, 8 Nov 2026, dokumen saja. Satu UI adaptif untuk Sunmi V2 dan T2 (keduanya dipakai Nostro), nama tampilan Servana Kasir, Station cetak di Studio dengan penugasan per kategori, pemasangan dan pilihan cetak lokal per perangkat, alarm tiket terlambat 10 menit tanpa cetak otomatis, stok masuk dan keluar, buka tutup toko dan saklar channel, layar pelanggan T2, struk dengan penanda utama (Meja, Buzzer, Antrean). Login tetap email dan kata sandi. ADR-110. Tanda «dari Kak Servi» tidak ditampilkan di Counter (ROB-10 unit 5 batal). Warna brand dan kode lama ikut refaktor. Rincian: `docs/prd/servana-kasir.md`; rencana: `docs/plans/2026-11-08-servana-kasir.md`. Migrasi station cetak butuh kartu persetujuan owner. KSR-07 server (saklar channel di API Counter, `PUT store-config/channels/:channel`, izin `store.write`, audit, hanya online, tanpa migrasi) dalam PR dari `claude/ksr-07-saklar-channel`; UI dan PIN manajer menyusul. **KSR-02 (server, 8 Nov 2026):** PR dibuka, migrasi 0165 (station cetak, penugasan per kategori dengan penyimpangan per item, perangkat memegang station, job cetak per station per perangkat, tiket TANPA STATION); `printers`, `print_routes`, kode pasang Counter dan skrip `counter:register-device` dibuang. Pemasangan lokal dan cetak lokal: lihat berikut (KSR-03, KSR-11). **KSR-02 UI Studio (8 Nov 2026, PR #1159):** halaman Station cetak (tab cabang «Station cetak»): buat, ganti nama, nonaktifkan, penugasan per kategori dan per item, pratinjau routing, item tanpa station (tanpa tanda bagi cabang yang belum menugaskan apa pun), perangkat terhubung dengan station yang dipegang; tanpa migrasi; satu PR besar atas permintaan owner. Rencana: `docs/plans/2026-11-08-studio-kasir-ui.md`; manual: `docs/manual/station-cetak.md`. **KSR-03, KSR-10 dan KSR-11 (8 Nov 2026):** satu PR besar dari `claude/kasir-device`. Perangkat dipasang di dalam app oleh akun dengan `device.manage` (migrasi 0167, tambah saja, tanpa drop; `enroll/session`, `enroll/device`; batas laju dan audit), pengaturan cetak lokal dengan beberapa printer per perangkat, lembar uji kesesuaian dan prosedur QA. Uji di printer nyata (Sunmi V2, T2, Epson, ESC/POS) menunggu owner; lembar desain PASANG belum terlihat, layar mengikuti pola Counter [A].
- **Servana Kasir, tampilan Counter web (KSR-01, 04 UI, 05, 06, 07 UI):** issue #1144, 8 Nov 2026, PR #1164 (satu PR besar atas permintaan owner), tanpa migrasi dan tanpa perubahan API. Nama Servana Kasir, target sentuh 56 px, keranjang V2, kontras warna brand dijaga; spanduk dan tombol «Cetak semua yang terlambat» (klaim `manual:true`), detak 30 detik, nada Servana dan bunyi terlambat; tab Kelola: stok masuk, keluar, buang, hitung ulang, dan tutup toko serta saklar channel. PIN manajer untuk aksi itu belum ada mekanismenya di ADR-057 (butuh unit server). Diukur dengan Playwright di V2 dan T; uji Sunmi asli oleh owner. Rencana: `docs/plans/2026-11-08-ksr-ui-kasir.md`; manual: `docs/manual/ordering/servana-kasir-tiket-stok-toko.md`; kartu: `docs/prd/servana-kasir.md`.
- **Servana Kasir, reset kata sandi kasir (KSR-12):** 8 Nov 2026, bagian server, tanpa migrasi. Manajer atau owner (izin `staff.manage`) membuat tautan atur ulang satu kali pakai untuk staf, 2 jam, memakai `password_reset_links` dan `/admin/reset/<token>` milik admin platform (ADR-033). Dibatasi jangkauan manajer, 10 tautan per jam, 10 percobaan salah per 15 menit per alamat; tercatat di log audit merchant tanpa token. **Layar Studio (8 Nov 2026, PR #1159):** tombol «Kirim tautan atur ulang kata sandi» di kartu staf; tautan tampil sekali dan disalin, tidak dikirim lewat email atau WhatsApp; teks bantu soal 10 tautan per jam. Manual: `docs/manual/reset-sandi-kasir.md`. Rencana: `docs/plans/2026-11-08-ksr-12-reset-sandi.md`; kartu: `docs/prd/servana-kasir.md`.
- **Servana Kasir, detak perangkat (KSR-04, server):** issue #1144, 8 Nov 2026, migrasi 0166 (kolom detak dan status printer di `ordering_devices`, tanpa drop). Perangkat melapor tiap 30 detik dan terhubung bila detak kurang dari 90 detik (usulan); tiket dapur yang belum tercetak 10 menit ditandai `late`, tidak diklaim otomatis, dan dicetak staf lewat klaim `manual`. Tanpa UI. Rincian: `docs/prd/servana-kasir.md`.
- **Struk dan tiket fleksibel (KSR-09):** 8 Nov 2026, tanpa migrasi. Blok template «Penanda utama» (Meja, Buzzer, Antrean; urutan cadangan Buzzer, Meja, Antrean), variabel `buzzer`, `station`, `date_long`. Nomor pesanan wajib saat menyimpan template dan tetap tercetak pada template lama. Footer struk dan tiket dapur: tanggal lengkap dan nama station (station terisi setelah KSR-02). ADR-110; kartu di `docs/prd/servana-kasir.md`.
- **Servana Kasir, layar pelanggan (KSR-08, sisi web):** 13 Nov 2026, tanpa migrasi dan tanpa perubahan API. Halaman `/counter/display` menggambar keranjang, total, dan ucapan terima kasih di layar kedua; kasir mengirim keadaannya tanpa nama, nomor, catatan, atau alasan diskon; saklar lokal di Pengaturan. QRIS tidak tampil. ASUMSI [A] belum diuji di T2: BroadcastChannel antar WebView; cadangannya kait jembatan `updateCustomerDisplay`. Cangkang Android (Presentation API) dan uji perangkat asli menunggu owner. Rencana: `docs/plans/2026-11-13-ksr-08-layar-pelanggan.md`; manual: `docs/manual/layar-pelanggan.md`; kartu: `docs/prd/servana-kasir.md`. KDS (FASE3-01, #1119): UI sudah di `development`; uji di dapur sungguhan belum.
- **Kak Servi pesanan lewat chat (ROB-10):** issue #1107, migrasi 0161, 8 Nov 2026. Kolom `orders.via_robot` menandai pesanan yang dibuat lewat chat Kak Servi (web dan WhatsApp); tab Hasil menampilkan jumlahnya per periode. Tanda di layar kasir dan tiket dapur tidak dipakai (keputusan owner lewat PM); `viaKakServi` tetap ada di API Counter. «Panggil staf» dengan pesan terakhir: #1126, migrasi 0170 (`guest_note`, 80 karakter, disaring), tampil di kartu panggilan meja Counter web. Rencana: `docs/plans/2026-11-08-1107-tanda-kak-servi-counter.md`.
- **Gambar default (ORD2-15):** arahan owner 6 Nov 2026, semua slot gambar punya gambar default bila merchant tidak mengunggah. 15a (foto dish dan foto opsi, komponen `DefaultArt` inline dengan aksen warna merek) merged; 15b (kolom jenis di kategori Studio, migrasi 0143, ADR-105) di PR; 15c (sampul, banner, logo, Counter) menyusul. Rincian: `docs/prd/ordering-fase-2.md` (ORD2-15).
- **Refactor UI Servana Order (ORD2-12):** disetujui owner 5 Nov 2026; tampilan baru dikerjakan dalam potongan (a) sampai (f). Keputusan owner 6 Nov 2026 (ADR-101): tanpa bendera, v2 satu-satunya UI tamu dan kode classic dihapus (tahap 1 selain checkout; checkout tahap 2: #910 merged, flag pemilih bayar dihapus di PR #930, ADR-103); kolom `merchant_settings.order_ui_version` (migrasi 0137, issue #881) yatim; owner menyetujui drop, migrasi 0142 di PR #927. Potongan (a), bendera dan token gerak v2 (`docs/MOTION.md`), merged (#885); (b) galeri dish merged (#888, `9cd7dafb`, issue #886; migrasi 0138), tersambung ke bendera v2 lewat #894 (`424c27e2`, crossfade 420 ms, hanya merchant v2); (c) kustomisasi berjenjang: data merged lewat #884 (`d70c7f87`), #890 (`ef78263f`) dan #882 (`291bbc10`, pohon tamu menyaring stok opsi dan kapasitas qty, batas 60 opsi per item dan 400 baris per pesanan, ADR-096), UI merged lewat #897; (d) keranjang merged lewat #905 (`cf073970`, issue #904, ORD2-12e), checkout, halaman bayar, galat pesanan dan sukses merged lewat PR #910 (issue #908; pemilih metode bayar ORD2-14 berkelompok selalu aktif, flag dihapus di PR #930 dengan ADR-103; payment gateway belum disetujui); (f) status (frame 12f, issue #947) di PR terbuka: rincian pilihan terlipat setelah 3 baris, rangkaian Diterima sampai Selesai, nomor buzzer atau "Dipanggil dengan kode pesanan", dua kolom desktop, indikator sambungan; tanpa migrasi, aturan status dan finalitas bayar tidak berubah. Rincian: `docs/prd/ordering-fase-2.md` (ORD2-12). Desain: Figcraft, halaman «Refactor UI Order». Potongan (c) UI (#897): lembar kustomisasi v2 semua tingkat (akordeon, inline, langkah), stepper dengan kuota, foto opsi, galat inline. Animasi «tambah ke keranjang» (owner, 13 Nov 2026, issue #1283): foto terbang melengkung ke ikon keranjang, lebih lambat, token `cartFly` di `src/lib/motion.ts` (`docs/MOTION.md`). Potongan (d) keranjang (#905): ringkasan pilihan per grup, penanda "Belum lengkap", "Ubah pilihan" memakai lembar yang sama; sisanya (desktop penuh, kasus uji R3) dicatat di kartu PRD.
- **Order WhatsApp dengan agen AI (O5 + A5):** rencana teknis di PR #763 (merged, `docs/plans/2026-11-03-fase2-order-wa.md`, ADR-090), issue #764. Bagian (a), draf dan pesanan di server tanpa WhatsApp dan tanpa AI (migrasi 0129 dan 0130, ADR-090), merged lewat #807 (3 Nov 2026, `017c4561`); bagian (b), percakapan dan antrean balasan (ORD2-05, migrasi 0131), merged lewat #827 (5 Nov 2026, `9dfc570e`); tindak lanjut indeks pembersihan merged lewat #855 (5 Nov 2026, `e30c7093`, migrasi 0132); bagian (c), penafsir model dan kuota 5.000 per bulan, merged lewat #860 (5 Nov 2026, `77b0290f`, migrasi 0133); bagian (d), Studio dan staf, direncanakan empat PR di `docs/plans/2026-11-05-fase2-order-wa-d.md` (rencana merged lewat #862, `30bcc5cb`; d1, pengaturan Studio dan izin `wa_order.manage` (ORD2-07, migrasi 0134), merged lewat #863 (5 Nov 2026, `61c675b3`); d2, kartu kuota, reset kuota admin dan banner kuota di Ringkasan, merged lewat #864 (`f90e105f`), #867 (`81f97c38`) dan #868 (`f90e105f`), 5 Nov 2026; d4, baris "Saran" di Ringkasan harian untuk percakapan yang perlu staf, merged lewat #866 (`2c076d70`, 5 Nov 2026); baris pesanan WhatsApp di ringkasan harian (issue #892) merged lewat #893 (`6959e1fd`, 5 Nov 2026, tanpa migrasi); d3, kartu "Tamu minta staf", merged lewat #865 (`41765329`, 5 Nov 2026); dokumen ini diperbarui lewat #869, `f681685d`); bagian e1, nomor WhatsApp per merchant dengan tujuh status dan `chooseSender` yang membacanya (migrasi 0136, merged lewat #875); daftar siap-pakai R-WA-18 merged lewat #876 (`a2f51824`); e2 (sesi OpenWA nyata, QR) belum. Rincian: `docs/prd/ordering-fase-2.md` (ORD2-04 sampai ORD2-08). Bayar di kasir jalur utama, tautan Snap sandbox saja, kuota 5.000 balasan AI per merchant per bulan WIB dengan peringatan 80 persen terpakai (bukan 100 dan 10 persen sisa seperti di spek awal). ADR-090 dan ADR-091 mendefinisikan satu router pesan masuk yang sama.

**Gerbang G1 sebelum mulai:** 20 sampai 40 wawancara owner sungguhan memakai `servana-prd/kuesioner.md`. Semua angka riset sekarang hasil simulasi. Hasil wawancara bisa mengubah urutan di bawah.

| ID PRD      | Fitur                                                                                          | Prioritas PRD | Yang sudah ada                                                        | Ketergantungan                                    | Keputusan yang sudah diambil                                                                                                                                                                                                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| O5 + A5     | Order lewat WhatsApp dengan agen AI: terima order, jawab tamu, tawarkan menu, kirim link bayar | P1 + P0       | Pesan masuk OpenWA, menu dan aturan kustomisasi di database, Midtrans | OpenWA masuk (sudah), aturan siapa boleh mengirim | Pesan masuk dari sebuah nomor setara OTP, jadi lewat WA tamu boleh melihat saldo dan memakai poin (PM ordering dan PM CRM, 19 Okt). Agen tidak pernah mengarang harga, menu, atau alergi. Agen menyerahkan ke manusia saat diminta, ada keluhan, atau keyakinan rendah. Order agen masuk antrean Counter yang sama |
| A12         | Rekonsiliasi otomatis                                                                          | P0            | Notifikasi Midtrans tersimpan                                         | Unggah CSV mutasi bank dulu, API menyusul         | QRIS dan bank dulu. Settlement ojol lewat unggah file bila ada. G2 tidak menuntut API ojol                                                                                                                                                                                                                         |
| A13 baris 2 | Ringkasan harian ditambah baris settlement yang belum cocok                                    | P0            | Ringkasan harian (#153)                                               | A12                                               | Dari PRD                                                                                                                                                                                                                                                                                                           |
| C5 + A8     | Ulasan (CRM tahap 4, #406)                                                                     | P1            | Feedback tamu, link ulasan                                            | Akses Google Business Profile                     | Lihat bagian 6                                                                                                                                                                                                                                                                                                     |
| U1          | Edit menu massal seperti spreadsheet                                                           | P1            | Impor menu                                                            | -                                                 | Dua mode editor untuk data yang sama: kartu atau form untuk HP, tabel untuk jaringan. Perubahan AI selalu jadi draf                                                                                                                                                                                                |
| U14         | Template tema per jenis usaha                                                                  | P1            | Brand per merchant lewat `--brand-*`                                  | -                                                 | Branding bertingkat: logo dan 2 warna, lalu font dan cover, lalu tema, lalu white-label                                                                                                                                                                                                                            |
| B10         | Laporan pajak PB1                                                                              | P1            | Pajak dihitung per aturan                                             | -                                                 | Dasar mengikuti praktik umum (subtotal − diskon + biaya layanan, #1155); konfirmasi ke konsultan pajak atau Pemda                                                                                                                                                                                                                                                                |

CRM tahap 6 (CRM lewat WhatsApp) dan tahap 7 (satu profil lintas kanal) ikut Fase 2. Lihat bagian 6.

**Kandidat Fase 2 yang belum diputuskan** (P1 di PRD, belum masuk daftar resmi; perlu keputusan owner atau PM):

- U2: seret-lepas urutan menu.
- U19: pesan ulang dengan satu ketukan.
- U21: tombol kasir besar per kategori.
- O4: pesan antar sendiri dengan kurir.
- A1: tanya-jawab data bisnis.
- A3: menu engineering.
- A4: foto menu jadi menu digital penuh.
- Midtrans refund otomatis di prod.
- Xendit sebagai PG kedua.
- Cashlez untuk kartu.

**Usulan urutan kerja Fase 2:**

1. Rekonsiliasi QRIS lewat Midtrans, karena datanya sudah ada (bank ditunda, keputusan owner 3 Nov 2026). Rencana: `docs/plans/2026-11-03-fase2-rekonsiliasi.md`, ADR-089. Bagian (a), tingkat 1 dari notifikasi Midtrans yang tersimpan, merged lewat #758 (`c88798cb`, migrasi 0112, Studio › Uang › Rekonsiliasi, izin `recon.read` dan `recon.upload` untuk Owner). Berikutnya (b) unggah laporan transaksi dan payout report, lalu (c) baris ringkasan harian dan peringatan.
2. Order WhatsApp dengan agen AI.
3. Ulasan.
4. Edit massal.
5. PB1.
6. Template tema.

Setiap item mulai dengan `/team-plan` dan issue sendiri.

## 8. Fase 3: jaringan besar (belum mulai)

**Tujuan:** membuka pasar 100+ outlet. **Gerbang G2:** Fase 2 terbukti dipakai, misalnya order WA masuk Counter tanpa diketik ulang dan settlement tercocokkan.

**Keputusan owner 8 Nov 2026 (#1120):** jangan menunggu Nostro; semua jalur jalan paralel, termasuk KDS. G2 tidak lagi menahan kode Fase 3; ia tinggal ukuran keberhasilan. KDS dikerjakan di #1119 (desain sudah ada di Figcraft). Prediksi penjualan tetap bergantung pada data pesanan sungguhan, jadi baru bisa dibuktikan setelah data masuk.

| ID PRD | Fitur                                                       | Prioritas PRD   | Ketergantungan                                            |
| ------ | ----------------------------------------------------------- | --------------- | --------------------------------------------------------- |
| A2     | Prediksi penjualan per jam dan saran produksi/belanja bahan | P0              | Resep/BOM (sudah, #150)                                   |
| P10    | Dapur pusat: rencana produksi, transfer antar outlet        | P2              | A2, P8                                                    |
| P9     | PO ke supplier dan penerimaan barang                        | P2              | P8                                                        |
| B8     | Sinkron akuntansi (Jurnal, Accurate, SAP)                   | P1              | Adapter integrasi                                         |
| B9     | API terbuka, SSO, audit log, SLA                            | P1              | -                                                         |
| U10    | Persetujuan menu (draf, disetujui pusat, tayang)            | P2              | -                                                         |
| B6     | Manajemen waralaba: royalti, audit SOP, laporan mitra       | P2              | Keputusan apakah member dan poin dibagi antar brand/mitra |
| P3     | Layar dapur (KDS) dengan timer                              | P2              | -                                                         |
| O8     | Kiosk self-order                                            | P2              | QR member berganti tiap 60 detik (sudah ada dari #403)    |
| U13    | Domain sendiri tanpa "powered by"                           | P2              | -                                                         |
| C9     | Satu profil pelanggan lintas kanal                          | P2              | Ingest pesanan ESB/POS ke CRM                             |
| A10    | Kamera dan AI untuk antrean dan SOP                         | P2 (enterprise) | -                                                         |

**Servana Pay (PAY-00, issue #1195, 10 Nov 2026):** rencana service pembayaran mandiri yang agnostik gateway (Midtrans, Xendit, doit.id). Merchant memilih gateway dan metode; Order dan Counter hanya membuat, mengecek, membatalkan, dan me-refund lewat API kita, dengan konfirmasi lewat webhook, WebSocket/SSE, dan webhook keluar. Baru dokumen: `docs/prd/payment-service.md`, ADR-112 (usulan). Tidak ada kode atau uji bayar nyata sampai gateway disetujui (legalitas masih diurus, doit.id diajukan). Kartu PAY-01 sampai PAY-12 ada di PRD. **11 Nov 2026:** PAY-01 (#1203, kerangka `services/pay`, skema, OpenAPI) dan PAY-02 (#1204, inti dengan adapter palsu, merge) dikerjakan; PAY-03a (#1210): adapter Singapay QRIS dan webhook masuk di Pay, sandbox saja, gateway lain menunggu persetujuan; PAY-05a (#1214): tandai refund manual selesai; PAY-03b (#1216): polling terjadwal; Pay dimulai sebagai paket di repo ini dan pindah ke repo sendiri kelak. Akuntansi komisi 5% sampai 10% digabung di Studio sebagai modul Keuangan dengan izin `finance.*` terpisah (ADR-113, usulan). **PAY-06a (issue #1201, 11 Nov 2026):** adapter Singapay sandbox (QRIS, status, webhook uang masuk) sebagai irisan pertama; belum terhubung ke checkout, production tetap ditolak. **PAY-08a (issue #1237, 11 Nov 2026):** klien Pay untuk Order dan Counter, webhook Pay; tamu belum melihat QR Pay (PAY-08b), jadi merchant di Pay tetap bayar di kasir untuk checkout tamu sampai itu selesai. **PAY-07 (issue #1236, 11 Nov 2026):** layar Studio Pembayaran > Servana Pay (daftar toko, sambungkan Singapay sandbox, sakelar metode, uji bayar Rp10.000) memakai klien Pay yang sama dan API setup merchant di Pay; tanpa migrasi. Riwayat, refund, banner kesehatan, dan mode live belum. **PAY-09a (issue #1251, 11 Nov 2026):** QRIS Counter untuk merchant di Pay terbukti lewat klien PAY-08a (uji `tests/counter-qris-pay.test.ts`); teks galat dan dokumen netral gateway. **PAY-09b (issue #1279, 13 Nov 2026):** Pay punya metode `cashier` dan `POST /v1/payments/{id}/confirm-cashier` (jumlah persis, idempoten, audit log); Counter mencatat tunai/EDC ke Pay lewat PAY-09d. **PAY-10 (13 Nov 2026):** atur channel pembayaran per toko di Studio (aktif, urutan, salin ke toko lain) dan pilihan bayar tamu berikon dengan panduan Cara bayar; biaya layanan hanya ditanggung toko, tidak tampil ke tamu. PAY-10a (#1274) data dan API, 10b (#1275) Studio, 10c (#1276, #1294 merge) tamu, 10d (#1277, berjalan) panduan Cara bayar. **PAY-09c (issue #1285):** Counter punya layar Kelola > Refund untuk refund yang menunggu (QRIS telat/ganda), izin `payment.config`, konfirmasi sekali, tercatat di audit log. **PAY-09d (issue #1288):** tunai/EDC yang diterima Counter untuk merchant di Pay ditulis ke `pay_cashier_records` di transaksi yang sama (migrasi 0174) lalu dikirim tick pembayaran ke Pay (payment `cashier` 24 jam + `confirm-cashier`, kunci dari id pembayaran, ulang 1 menit sampai 1 jam, gagal setelah 12 kali atau ditolak Pay); badge refund menunggu di tab Kelola. Void/refund sebelum terkirim: dilewati atau hanya jumlah yang tersisa; sesudah terkirim: **PAY-09e (issue #1290, PR terbuka)** memberi tahu Pay selisih uang yang kembali di kasir (migrasi 0175; refund Pay `pending_manual`, kunci `counter-cash-refund:<id>:<total>`, ulang bila Pay mati).

**Servana Admin (ADM-00, issue #1199, 11 Nov 2026):** rencana desain ulang konsol platform (`/admin/platform`) menjadi Servana Admin: dasbor Servana (merchant, toko, order sekarang, payment aktif), tarif komisi per merchant (usul dan persetujuan dua orang), pembayaran lintas merchant, kesehatan gateway, pengaturan platform, dan peran platform tetap (owner, admin, finance, support). Baru dokumen: `docs/prd/servana-admin.md`, ADR-114 (usulan). Kartu ADM-01 sampai ADM-08. Migrasi kolom peran (ADM-07) disetujui owner 11 Nov 2026. Pajak dan faktur ditunda ke akuntan; sementara dipakai «Tagihan layanan» tanpa klaim pajak. **13 Nov 2026:** owner memutuskan isi tiap layar (dasbor, peran, komisi 2% bruto online, pengaturan, pembayaran dan gateway, tagihan draf lebih dulu); rinciannya di `docs/prd/servana-admin.md` bagian 9. Papan ADM di Figcraft dibuat sebelum kode. ADM-07 (peran platform, migrasi 0175) digabung 13 Nov 2026 (#1301). ADM-01 (dasbor fase 1) digabung (#1316). ADM-06 fase 1 (pengaturan platform; migrasi 0176) digabung (#1331). ADM-02 fase 1 (tab Komisi; migrasi 0177) digabung (#1333). ADM-05 fase 1 (Keuangan: pernyataan bulanan dan draf tagihan; migrasi 0178) digabung (#1339). ADM-03 dan ADM-08 fase 1 (daftar pembayaran online, aktivitas keuangan) digabung (#1345); hitungan menunggu per merchant dalam PR. ADM-04 penuh menunggu data kesehatan dari Pay.

**Servana Agentic (AGT-00, issue #1380, 13 Nov 2026):** persona agent berkeahlian dengan Mastra dan A2UI: Keuangan lebih dulu, lalu Pajak (rekap, laporan, proyeksi sebagai estimasi), Onboarding, Owner, Operasional, CRM, Kasir/POS (laporan), rekonsiliasi setelah Servana Pay stabil. Laporan, tabel, dan diagram dari data merchant; model tidak mengetik angka uang; uang tidak bergerak karena agent; masuk paket Emas. Dimulai di dalam Next, Fase 0 membuktikan Mastra di Next 16. Menggantikan rencana di #1194. Detail di `docs/prd/agentic.md`, rencana `docs/plans/2026-11-13-1380-servana-agentic.md`, ADR-120.

Dari peta layanan, ada juga yang termasuk Fase 3: device management, aplikasi pelanggan white-label, dan data warehouse.

## 9. Backlog dan yang tidak dikerjakan

| Item                                                                                                                                                                         | Alasan                                                              | Sumber                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------- |
| O3: semua order ojol di satu layar                                                                                                                                           | Owner: "Pesanan ojol ignore dulu aja"                               | Owner, 18 Okt 2026                  |
| Kartu gosok baru, referral (C8), membership berbayar (C6), gift card (C7), saldo                                                                                             | Minat di bawah 10 sampai 16% di riset simulasi; saldo butuh izin BI | PM CRM, disetujui owner 19 Okt 2026 |
| Harga dinamis (A16), order suara (A6), menu personal (A15)                                                                                                                   | Minat rendah                                                        | PRD                                 |
| P11 absensi, P14 waste, A11 jadwal staf, A14 lokasi, A17 konten promo, A18 SOP, U8 jadwal menu, U12, U17, U20, U22, O7 DP reservasi, O9 katering korporat, O12 layar antrean | P2 sampai P3 di PRD, belum masuk fase                               | PRD                                 |

## 10. Semua keputusan

Keputusan teknis lengkap ada di ADR (`docs/DECISIONS.md`). Bagian ini mencatat keputusan produk dari owner dan PM yang membentuk roadmap. Bila ada keputusan baru, tambahkan di sini dengan tanggal dan sumbernya.

### Produk dan platform

| Tanggal | Keputusan                                                                                                                                    | Dari               |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 26 Sep  | Platform hanya agregator; setiap merchant memakai akun PG sendiri, platform tidak pernah memegang dana                                       | Owner              |
| 26 Sep  | Toko kecil tanpa POS termasuk target fase 1, dilayani Servana Counter                                                                        | Owner              |
| 26 Sep  | Pajak dan service charge bisa diatur per merchant dan cabang (urutan, dasar, tarif, pembulatan); tidak ada yang di-hardcode                  | Owner              |
| 26 Sep  | Timeout bayar online 15 menit                                                                                                                | Owner              |
| 26 Sep  | QR dine-in mendukung open bill dan bayar per pesanan, dipilih per cabang dan kanal                                                           | Owner              |
| 26 Sep  | Integrasi harus bisa dengan apa saja (agregator, PG, CRM luar, POS lain) lewat adapter, tanpa kolom khusus vendor                            | Owner              |
| 26 Sep  | Core Studio harus production-grade dan diuji pada data realistis                                                                             | Owner              |
| 26 Sep  | Onboarding sesedikit mungkin langkah, dibantu AI. AI hanya membuat draf yang diperiksa owner, tidak menebak harga, dan tidak mengarang klaim | Owner              |
| 26 Sep  | Foto asli milik merchant saja; AI boleh merapikan, tidak boleh membuat foto makanan                                                          | Owner              |
| 26 Sep  | Semua layar menarik dengan animasi yang informatif; hormati reduced motion                                                                   | Owner              |
| -       | Nama dan brand: Servana Order, Servana Studio, Servana Counter                                                                               | Owner (ADR-011)    |
| -       | UI tamu bahasa Indonesia bawaan dengan pilihan EN; brand per merchant lewat `--brand-*`                                                      | Owner              |
| -       | Staf masuk dengan email dan password; Counter dipasangkan lewat kode                                                                         | Owner (ADR-010)    |
| 17 Okt  | PRD dari riset 1000 persona (simulasi) jadi dasar roadmap; Fase 1, 2, 3                                                                      | Owner, PM ordering |
| 18 Okt  | Ojol keluar dari Fase 2 ke backlog                                                                                                           | Owner              |
| 19 Okt  | Belum ada cabang aktif, jadi PR tidak ditahan demi melindungi toko prod                                                                      | Owner              |
| 19 Okt  | Nilai bawaan pengaturan yang diubah hanya berlaku untuk merchant baru                                                                        | PM                 |
| 19 Okt  | Uji boleh memakai data prod; reset DB nanti butuh persetujuan owner                                                                          | Owner              |

### Order tamu, Counter, dan uang

| Tanggal | Keputusan                                                                                                                                                                                         | Dari                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 17 Okt  | Void dan batal di Counter butuh PIN manajer; diskon di atas 20% butuh PIN; batal setelah dapur butuh alasan                                                                                       | PM ordering                          |
| 17 Okt  | Refund QRIS manual lewat "Refund menunggu" di Studio                                                                                                                                              | PM ordering (ADR-034)                |
| 18 Okt  | Cabang baru bawaan "bayar di kasir" sampai PG tersambung                                                                                                                                          | PM ordering                          |
| 18 Okt  | Pesanan uji tidak masuk laporan, laba rugi, CRM, stok, dan ESB                                                                                                                                    | PM ordering (ADR-058)                |
| 18 Okt  | Menu disalin dari satu cabang ke banyak cabang, bisa dibatalkan                                                                                                                                   | PM ordering (ADR-059)                |
| 19 Okt  | Struk tidak memuat promo; tombol navigasi boleh                                                                                                                                                   | PM ordering                          |
| 19 Okt  | Navigasi Studio: Hari ini, Menu, Cabang, Uang, Lainnya                                                                                                                                            | PM ordering, desainer                |
| 19 Okt  | Laba rugi: diskon voucher dan poin jadi satu baris potongan "Diskon voucher dan poin", bukan biaya operasional                                                                                    | PM ordering, PM CRM                  |
| 20 Okt  | Pembayaran gagal tidak pernah dihidupkan lagi. Pembayaran telat untuk pesanan yang sudah dibuat ulang direfund atau dibatalkan otomatis lewat API PG (#489 opsi B)                                | Owner                                |
| 20 Okt  | Pesanan ke ESB hanya setelah lunas, termasuk yang dibayar di kasir atau di bill meja; pesanan Rp0 dianggap lunas                                                                                  | Owner (CLAUDE.md, ADR-028)           |
| 21 Okt  | Kasir boleh mencari pelanggan; melihat saldo dan menukar butuh bukti nomor (kode WA atau QR member)                                                                                               | PM ordering (ADR-077)                |
| 21 Okt  | Voucher yang ditukar di kasir baru dianggap terpakai saat pesanan lunas atau Rp0; ditahan sampai batas bayar + 1 hari kerja                                                                       | Engineering, disetujui review (#607) |
| 21 Okt  | Nomor yang sudah terbukti tidak bisa diganti lewat Cari tanpa bukti dari nomor baru; nomor tanpa bukti butuh konfirmasi "Ganti nomor di pesanan ini?"                                             | PM ordering (#610)                   |
| 21 Okt  | WA "Kamu dapat poin" hanya ke nomor yang pernah terbukti; nomor yang dihapus mulai dari nol                                                                                                       | PM ordering (#610)                   |
| 21 Okt  | Nomor staf untuk anomali diambil dari nomor toko dan penerima ringkasan; kolom HP staf opsional jadi #612                                                                                         | PM ordering                          |
| 27 Okt  | Penukaran ke-3 atau lebih pada nomor yang sama dalam satu shift ditandai di skor anomali dan ringkasan owner. Tidak diblokir dan tidak butuh PIN. Ambang ditinjau lagi setelah 30 hari data nyata | PM CRM                               |
| 28 Okt  | Bill meja dihitung satu pembayaran: nomor dari kasir berlaku untuk semua pesanan di bill yang belum punya nomor, nomor sendiri tidak ditimpa, satu stempel dan satu voucher per bill, refund mengurangi sesuai aturan yang ada (#611) | PM CRM (ADR-081)                     |
| 28 Okt  | Promo email hanya ke alamat yang sudah dikonfirmasi tamu. Izin email lama dari Studio atau checkout tanpa konfirmasi tidak dikirimi promo sampai tamu mengonfirmasi di Poin saya. Promo email ikut jam kirim promo WA 09.00–20.00; batas harian dan jeda hanya untuk WA; #540 menyusul | PM CRM (ADR-082, #605, disetujui di #673) |
| 28 Okt  | Layar Kirim promo dan hasil promo menyebut "N pelanggan punya email tapi belum dikonfirmasi, tidak dikirimi"; tidak ada email "tolong konfirmasi" massal. Subjek email promo tidak menyebut hadiah (hadiah, diskon, gratis, voucher, cashback, discount, "potongan harga", kata "free"), dijaga saat simpan dan saat kirim. Hasil promo email tanpa "Dibaca" | PM CRM (ADR-082, #675)               |
| 27 Okt  | Kolom HP staf (#612) prioritas rendah, dikerjakan setelah #558 (PR #633) dan #605                                                                                                                           | PM CRM                               |
| 29 Okt  | Pesan otomatis bisa lewat email: WhatsApp dulu, email hanya bila WhatsApp tidak bisa atau gagal, hanya pada saklar "WhatsApp, lalu email"; bawaan itu hanya untuk merchant baru; saklar WhatsApp biasa tetap WhatsApp | PM CRM (ADR-084, #540, #685) |
| -       | Pembayaran: agregator, akun PG milik merchant. Midtrans Snap QRIS dulu, Xendit berikutnya, kartu lewat Cashlez                                                                                    | Owner                                |

### CRM dan pesan

| Tanggal | Keputusan                                                                                                                                           | Dari             |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 26 Sep  | Rekomendasi AI memakai pesanan dan perilaku tamu; perekaman sejak hari pertama                                                                      | Owner            |
| 19 Okt  | CRM harus bisa dipakai orang yang tidak paham CRM; setiap tugas paling banyak 5 klik                                                                | Owner            |
| 19 Okt  | 5 tab CRM berbasis tujuan; desain v44 disetujui                                                                                                     | PM CRM           |
| 19 Okt  | Paling banyak 1 promo per pelanggan per 7 hari, lintas kanal                                                                                        | PM CRM           |
| 19 Okt  | Satu promo dibuat dalam satu transaksi dengan kunci anti-ketukan ganda; masa batal sampai pesan diambil sistem                                      | PM CRM           |
| 19 Okt  | Hadiah paket awal: item yang tampil di menu merchant sendiri                                                                                        | PM CRM           |
| 19 Okt  | Usulan riset CRM disetujui: struk WA, pelanggan di kasir, kartu stempel, ulasan Google                                                              | Owner            |
| 19 Okt  | Refund di mode stempel: refund penuh menarik stempel; refund sebagian menarik stempel bila sisa di bawah nilai minimal; saldo tidak pernah minus    | PM CRM           |
| 19 Okt  | Halaman struk Counter: token acak panjang, nomor HP disamarkan, tanpa saldo poin, tampilan sama dengan status pesanan web                           | PM ordering      |
| 19 Okt  | Ganti mode poin ke stempel hanya selama belum ada pelanggan yang memegang saldo                                                                     | PM CRM           |
| 20 Okt  | Email profesional: unsubscribe satu klik, suppression dari Resend, footer pengirim, layout bermerek                                                 | Owner (ADR-076)  |
| 21 Okt  | WhatsApp hanya lewat OpenWA, termasuk promo; kode Qontak dan Meta dihapus                                                                           | Owner            |
| 21 Okt  | Promo WA anti-blokir: kirim bertahap, maksimal 200 per hari, 09.00 sampai 20.00, berhenti sendiri bila banyak gagal, balasan BERHENTI mencabut izin | PM CRM (ADR-071) |
| 21 Okt  | Uji WA sungguhan hanya ke nomor uji owner                                                                                                           | Owner            |
| 28 Okt  | Pelanggan uji di Studio: hanya Owner yang menambah, tidak masuk angka CRM, pesan hanya ke nomor atau email di daftar uji owner                     | PM CRM (ADR-079) |
| 28 Okt  | Salinan promo ke pelanggan uji tetap dikirim, teks sama tanpa label; tidak dihitung di "Terkirim", jangkauan, batas promo, dan hasil; ikut batch pertama dan aturan WA | PM CRM (ADR-079) |
| -       | Template pesan modern dan bisa diedit per merchant                                                                                                  | Owner            |

### Keputusan PM CRM secara rinci

Disalin dari `servana-crm/05-roadmap-crm.md` (PM CRM, 27 Okt 2026).

**Bentuk dan cara kerja CRM**

| Tanggal   | Keputusan                                                                                                                                                                                                |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 19-20 Okt | Batas promo 1 per pelanggan per 7 hari. Owner boleh mengubahnya ke 7 sampai 90 hari; tidak ada pilihan tanpa batas. Ucapan ulang tahun dikecualikan. Sejak 21 Okt dihitung lintas WA dan email, dua arah |
| 19-20 Okt | "Lama tidak datang" berarti pernah pesan, tidak datang 30 hari, dan kunjungan terakhir dalam 180 hari. Definisi yang sama dipakai di chip daftar, ekspor, dan kelompok promo                             |
| 19-20 Okt | Tamu yang dilewati selalu diberi alasan. Perbandingan bulan menyebut tanggalnya                                                                                                                          |
| 20 Okt    | Status jujur: tidak pernah "Terkirim" kalau 0 pesan terkirim                                                                                                                                             |
| 20 Okt    | Level pertama merchant baru bernama "Pelanggan"; merchant lama tetap "Member"                                                                                                                            |
| 21 Okt    | Grup pembanding diundi sekali saat kirim, hanya bila penerima 20 orang atau lebih; berlaku juga untuk email                                                                                              |
| 21 Okt    | "Kirim lagi" selalu membuka layar promo dulu, tidak langsung mengirim                                                                                                                                    |
| 21 Okt    | Mode program menentukan kata di layar ("Stempel & hadiah" atau "Poin & hadiah"); URL tetap sama                                                                                                          |

**Peran dan privasi (#550)**

| Tanggal | Keputusan                                                                                                                                                                           |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 20 Okt  | Manajer toko bawaan mendapat `crm.read` saja, hanya untuk cabangnya, dan hanya di merchant baru                                                                                     |
| 20 Okt  | Untuk peran yang hanya punya `crm.read`, server menyamarkan HP dan email (UU PDP). Mencari dengan nomor lengkap tetap bisa, hasilnya disamarkan. Ekspor pelanggan hanya untuk owner |
| 20 Okt  | Kontak "Minta dihubungi" tampil utuh hanya untuk penilaian dari cabang manajer sendiri                                                                                              |
| 20 Okt  | Menu "Pelanggan" ada di grup Hari ini dan hanya tampil untuk peran dengan `crm.read`; kasir tidak melihatnya                                                                        |
| 1 Nov   | Menonaktifkan meja, membuka Laporan + Laba rugi, dan mengelola perangkat memang wewenang Manajer toko (`table.manage`/`report.read`/`device.manage`, ADR-052): keputusan pertahankan, brief QA yang menyebutnya aksi Owner diluruskan, kode tidak diubah. Tetap ditolak untuk Manajer: `menu.price`, `staff.manage`, `payment.config`, `promotion.manage` | PM ordering (#48, sapuan 1 T1) |

**Pesan WA dan email**

| Tanggal | Keputusan                                                                                                                                                                                                                                                                                                                        |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 20 Okt  | Pesan tidak menjanjikan hadiah yang tidak ada. Pesan tanpa hadiah ditutup "Kunjungi kami kapan saja"; pesan dengan hadiah memakai "Gunakan kode _X_". Emoji hanya untuk gaya Santai. Promo, pesan otomatis, struk, dan reservasi bisa diedit; teks lain dikunci                                                                  |
| 20 Okt  | Subjek email promo tidak menyebut hadiah, diskon, atau "gratis"                                                                                                                                                                                                                                                                  |
| 21 Okt  | Pengaman anti-blokir: jeda acak 30 sampai 90 detik; 200 per hari per nomor dengan pemanasan 30, 100, lalu 200; jam 09.00 sampai 20.00 waktu cabang; OTP, struk, dan pesan akun didahulukan dan tidak dihitung. Promo dijeda 60 menit bila gagal di atas 5% atau sesi putus; dijeda dua kali sehari berarti berhenti sampai besok |
| 21 Okt  | Setiap promo WA diakhiri "Balas BERHENTI kalau tidak mau terima promo lagi." Balasan BERHENTI atau STOP mencabut izin promo dan dibalas sekali                                                                                                                                                                                   |
| 21 Okt  | Promo yang tertahan karena WA mati lebih dari 24 jam menjadi "Kedaluwarsa, tidak dikirim". Promo yang tertahan karena batas harian tetap jalan sampai voucher habis, atau paling lama 7 hari bila tanpa voucher                                                                                                                  |
| 21 Okt  | Promo email (#605) dibangun sebagai kanal di Kirim promo, memakai izin email, gaya email #539, dan unsubscribe #546                                                                                                                                                                                                              |

**Kartu stempel (#405)**

| Tanggal   | Keputusan                                                                                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 20 Okt    | Mode stempel bawaan untuk kafe, minuman, dan bakery. Jumlah stempel 3 sampai 20 (bawaan 9), minimal belanja Rp0 sampai Rp10.000.000 (bawaan Rp15.000)                                                         |
| 20 Okt    | Kartu penuh di nomor yang belum terverifikasi menunggu verifikasi. Ajakan verifikasi tidak menyebut jumlah stempel                                                                                            |
| 20-21 Okt | Mode dikunci di server begitu ada pelanggan memegang poin atau stempel, walaupun program belum disimpan. Item yang habis atau tidak dijual tidak bisa jadi hadiah. Bila hadiah habis, stempel tidak berkurang |
| 21 Okt    | Teks kedaluwarsa memakai bentuk "2 stempel hangus 15 Des", hanya bila tanggalnya 30 hari lagi atau kurang                                                                                                     |

### Cara kerja tim

| Tanggal | Keputusan                                                                                                                                          | Dari  |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 17 Okt  | Alur: desainer, lalu PM, lalu engineering, lalu QA; thread terpisah per peran                                                                      | Owner |
| 19 Okt  | PR besar per tujuan; uji guard untuk setiap bug yang sampai ke review. (Batas 5 PR terbuka dan uji cepat QA sebelum merge dicabut 3 Nov, lihat baris 3 Nov di bawah) | Owner |
| 19 Okt  | Sapu konflik semua PR terbuka setelah setiap merge                                                                                                 | Owner |
| 19 Okt  | QA penuh: PM dan QA menulis semua flow dan kasus uji                                                                                               | Owner |
| 21 Okt  | Gerbang merge: CI hijau dan review Hermes terbaru APPROVED pada head yang sama; uji cepat saja tidak cukup                                         | Owner |
| 3 Nov   | Uji cepat QA sebelum merge dicabut: PR yang CI-nya hijau dan review Hermes terbarunya APPROVED langsung di-merge. QA smoke di prod sesudah merge, temuan jadi issue. `do-not-merge` hanya untuk PR yang sengaja ditahan owner atau Hermes. Tidak ada batas PR terbuka. Perubahan DB prod tetap butuh persetujuan owner. PR dokumen saja tidak perlu uji apa pun, review cukup memeriksa isinya sesuai keputusan | Owner |
| 21 Okt  | Perbaikan menyeluruh: periksa seluruh jalur fitur dan perbaiki semua yang terkait dalam satu push                                                  | Owner |
| -       | Setiap PR ke main, siap (bukan draft), "Closes #N", assign jamalbaharun-umk                                                                        | Owner |
| -       | Jangan menulis "@codex review"                                                                                                                     | Owner |
| -       | Rahasia tidak pernah ditulis di GitHub atau issue; owner mengisinya di Coolify atau lewat Hermes                                                   | Owner |

### Indeks ADR

| ADR            | Topik singkat                                                                                                                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 001 sampai 011 | Platform multi-merchant, ESB sebagai otoritas POS, Midtrans, verifikasi bayar sebelum POS, modular monolith, CI, menu milik platform, Postgres dan Kysely, nama skema, login staf, nama produk |
| 012 sampai 018 | Daftar sendiri, foto di S3, Counter offline, Order membaca menu dari DB, batas daftar dan AI, kontrak API Counter, konfigurasi toko                                                            |
| 019 sampai 027 | CRM sebagai modul, metode bayar dan pajak, sorotan menu, Counter di Android, satu brand, undangan staf, printer, desain struk, WebSocket Counter                                               |
| 028 sampai 037 | Pesanan tamu di server, Sentry dan PostHog, loader SVG, migrasi saat start, deploy otomatis, konsol admin, akun Midtrans per merchant, loyalitas tamu, push POS per menit, standar kerja       |
| 038 sampai 050 | Mode pesan khusus, banner, panggil pelayan, feedback, nama EN, pre-order, promo, reservasi, kartu gosok, multi-brand, `effective_store_settings`                                               |
| 051 sampai 059 | Resep, laba rugi, anomali, ringkasan WA, EDC, grup pilihan bersama, PIN manajer, pesanan uji, cabang satu layar                                                                                |
| 060 sampai 067 | PR tanpa orang, aturan biaya diarsipkan, voucher ditahan, kode WA untuk memakai poin, webhook masuk, cara pesan terpisah dari kanal, nomor tanpa kode hanya mengumpulkan poin                  |
| 069 sampai 079 | CRM berbasis tugas, diskon pesanan Counter baru, pengaman WA, OpenWA, pembayaran telat, kartu stempel, email unsubscribe, kasir mencari pelanggan, perubahan terkecil (ponytail), pelanggan uji |
| 080            | Email opsional di Poin saya dengan double opt-in (#630 bagian a)                 |
| 081            | Bill meja dihitung satu pembayaran: satu nomor, satu stempel, satu voucher (#611) |
| 082            | Kirim promo lewat email, hanya ke email yang sudah dikonfirmasi (#605)            |
| 083            | Promo email berhenti sendiri bila bounce atau komplain hari terakhir terlalu tinggi (#674) |
| 084            | Pesan otomatis lewat WhatsApp, email, atau WhatsApp lalu email, satu pesan per kejadian (#540) |
| 085            | Link pendek sendiri di struk WA, mengarah ke halaman yang sama (#690)             |
| 086, 087       | STOP SEMUA mematikan pesan akun juga, BERHENTI hanya promo (#740); nomor tamu yang dihapus meninggalkan penanda bergaram (#740) |
| 088            | Kirim promo "WhatsApp dan email" dalam satu kiriman: satu promo, satu voucher, hasil per kanal (#540) |
| 089            | Rekonsiliasi QRIS membaca notifikasi Midtrans yang tersimpan, pencairan terbukti hanya dari laporan yang diunggah (#742) |
| 090            | Tamu memesan lewat WhatsApp lewat jalur pesanan yang sama; agen hanya mengembalikan pilihan terketik; bayar di kasir dulu; kuota AI bulanan per merchant (#763) |
| 091            | Satu router WhatsApp masuk menjawab kata kunci per saluran; pesan ke nomor kami membuktikan nomor hanya untuk membaca dan meminta kode tukar (#760) |
| 092            | Undangan staf juga dikirim lewat email, dan Studio menyebut hasil kirimnya (#630 bagian c, #765) |
| 093            | "WhatsApp dan email" di saran harian dan form kampanye (#768) |
| 094            | Ajakan ulasan Google lewat antrean CRM yang sama (#778) |
| 112            | Servana Pay: service pembayaran mandiri lintas gateway, satu API, satu log event (usulan, #1195) |
| 113            | Akuntansi komisi sebagai modul Keuangan di Studio dengan izin `finance.*` terpisah (usulan, #1197) |

Rentang di tabel ini tidak berarti nomornya berurutan. Nomor 045, 047, 063, 068, dan 072 tidak pernah dipakai; 063 sempat dicadangkan lalu dilepas (lihat status ADR-064). Jumlah ADR di `docs/DECISIONS.md` di main (4 Nov 2026): 89.

## 11. Progres saat ini (3 Nov 2026)

### Penghentian sementara (dicabut 28 Okt dan 3 Nov 2026)

Owner meminta "stop dulu" pada 21 Okt 2026 22:40 UTC. Sampai 28 Okt tidak ada push, merge, deploy, atau PR baru untuk kode; yang dikerjakan sejak 27 Okt hanya dokumen ini dan dua cabang WIP. Owner mencabut penghentian itu pada 28 Okt 2026 09:10 UTC, jadi #609 dan #610 dilanjutkan dan keduanya sudah digabung (28 Okt 2026). #610 dilanjutkan dari cabang WIP (digabung ke cabang PR dengan merge).

Owner mencabut perintah berhenti lagi pada 3 Nov 2026 21:28 UTC: pekerjaan lanjut, dan uji email boleh berjalan sekarang (tidak perlu menunggu 5 Nov 2026 09:00 WIB), hanya ke alamat uji owner; QA menjalankan semua template dan pemicu.

### PR terbaru (semuanya digabung, menunggu uji prod)

| PR   | Isi                                                                                                                                                                                    | Head       | Label                                  | Yang belum selesai                                                                                                                                                                                                                                              |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #694 | Link pendek di struk WA (Closes #690): struk web, Counter, dan bill meja memuat `/order/<slug>/s/<kode>` (12 karakter acak, CSPRNG) yang mengarah (302) ke halaman status atau halaman struk yang sama. Teks pesan lain tetap; tautan lama tetap berfungsi; kode salah atau tak dikenal masuk ke halaman "Tautan ini tidak bisa dibuka", tebakan dibatasi per alamat (`short_link_miss_ip`). Link pendek dibuat di SAVEPOINT, sehingga bila tabel bermasalah struk tetap terkirim dengan link panjang. Migrasi 0106 (`short_links`), ADR-085 | digabung 1 Nov 2026 | merged | Tinggal uji QA: kirim struk uji WA (web dan Counter), cek link pendek membuka halaman yang sama dan tautan lama masih terbuka; cek halaman "Tautan ini tidak bisa dibuka" di 390 px |
| #693 | Perbaikan CRM dari uji klik produksi (Closes #691, Closes #692): sapaan "Kak Kak" untuk tamu tanpa nama jadi "Kak" (satu aturan di `fillMessage`, `firstNameOrKak`, `withoutRepeatedKak`; berlaku juga untuk WhatsApp dan email asli), penolakan subjek promo menyebut semua kata terlarang ("Ganti kata-kata itu."), baris bantu "Kirim lewat" per jenis pesan di Pesan otomatis (`ACCOUNT_TRIGGERS`), baris Pelanggan uji menulis kanal dan izin (`testReachText`) dengan tautan Hapus ke `?hapus=1` (membuka `ErasePanel`), chip pesan akun "setuju menerima email". Tanpa migrasi; ADR-084 dan ADR-082 diamandemen kecil | digabung 1 Nov 2026 | merged | Tinggal uji klik ulang PM CRM dan uji prod QA |
| #698 | Token struk yang salah di `/order/<slug>/struk/<token>` menjawab HTTP 404, bukan 200 (Closes #635; menutup butir 4 #595). Pemeriksaan di `src/proxy.ts` lewat `getReceipt()`. Tanpa migrasi | digabung 1 Nov 2026 | merged | Tinggal uji prod QA: token ngawur harus 404 |
| #699 | Animasi masuk halaman Studio tidak lagi meninggalkan `transform`, jadi toast "Batalkan" CRM terlihat di layar (Closes #658). Satu nilai CSS (`animation-fill-mode: backwards`) | digabung 1 Nov 2026 | merged | Tinggal uji klik di 390 px dan 1024 px |
| #707 | Satu bill meja dihitung satu kunjungan di Laporan pelanggan dan aturan segmen `minOrders`/`maxOrders` (Closes #667): `refreshCustomerTotals` menghitung `count(DISTINCT coalesce(bill_ref, id))`. Belanja dan tanggal kunjungan tidak berubah. Tanpa migrasi | digabung 1 Nov 2026 | merged | Angka segmen "datang sekali" dan "langganan" bergeser; tinggal uji prod QA |
| #708 | Kualitas kode (tugas #26): parameter `provider` mati dihapus dari `toStyleText()` dan `listStyleTexts()`, penulisan raster logo struk disatukan di `storeBrandRaster()`. Perilaku tidak berubah. Tanpa migrasi | digabung 1 Nov 2026 | merged | Tidak ada langkah manual |
| #713 | Ronde baru di bill meja yang sudah lunas ditolak dengan "Bill meja ini sudah lunas. Tekan Tutup meja, lalu buat pesanan baru." (Closes #687). Status `closed` dan `cancelled` memakai pesan lama. Tanpa migrasi | digabung 1 Nov 2026 | merged | Tinggal uji prod QA di Counter |
| #695, #696, #697, #701, #705, #709 | Hanya dokumen, tanpa kode: kriteria terima peluncuran Nostro satu halaman, tiap butir menunjuk bukti (`docs/plans/2026-11-01-peluncuran-nostro.md`; perbaikan A2, A3 dan catatan A11 menunggu #415); manual book, yaitu inventaris fitur Ordering dan CRM (`docs/manual/INDEX.md`, #701) dan cara membuka 16 fitur CRM (`docs/manual/crm/akses.md`, #705); #709 meluruskan bahwa Manajer toko memang boleh kelola meja, Laporan, Laba rugi, dan perangkat (keputusan 1 Nov di tabel Peran dan privasi) | digabung 1 Nov 2026 | merged | Manual baru ditulis dari kode main; status "belum diuji" tetap sampai `qa-run.sh` dijalankan |
| #640 | Pelanggan uji di Studio (Closes #639, Refs #630): owner menambah pelanggan uji; tidak masuk angka CRM, kelompok, unduhan, saran, voucher, dan hasil promo; pesan hanya ke nomor atau email di daftar uji owner. Salinan promo ke pelanggan uji dikirim bersama batch pertama, tidak dihitung di "Terkirim" (baris "Salinan uji terkirim ke N alamat uji"), ikut batas harian dan jam kirim WA (keputusan PM CRM 28 Okt). Migrasi 0100, ADR-079 | digabung 28 Okt 2026 | merged | Hermes APPROVED dan QA smoke lulus. Tinggal uji prod QA |
| #633 | Kartu "Tambah hadiah" di Poin & hadiah: hadiah item gratis untuk poin dalam 3 ketukan atau kurang (Closes #558). Tanpa migrasi | digabung 28 Okt 2026 | merged | Hermes APPROVED di `721d3b3a`, QA smoke lulus. Tinggal uji klik ulang PM CRM dan uji prod QA |
| #610 | Nomor HP yang dicari kasir tetap menempel di pesanan sehingga dapat poin (Closes #608). Ada perintah `order.customer_phone`, anomali `number_earn_repeat` (ambang 3), dan migrasi 0098 dan 0099 | digabung 28 Okt 2026 | merged | Perbaikan QA M1, m1, m2 dan review Hermes sudah masuk: nomor terbukti tidak bisa diganti tanpa bukti (migrasi 0099), `PosScreen` memegang nomor panel, tanda perolehan dihitung di dua shift, `ONLINE_PAYMENT_CHECK` memuat `order.customer_phone`. Hermes APPROVED di `e5f012f5`, regresi QA lulus. Tinggal uji prod QA. Gap diketahui: pesanan sebelum 0099 yang diverifikasi kode di kasir tetap NULL (ADR-077) |
| #609 | Kumpulan temuan minor dari #601 (CRM, struk, Counter), termasuk #621 dan #622 | digabung 28 Okt 2026 | merged | Hermes APPROVED di `1daa07bd`, QA smoke lulus. Tinggal uji prod QA setelah deploy. Sisa minor: #628 (#627 digabung lewat #634) |
| #643 | Perapian kartu "Tambah hadiah" dari uji klik #558 (Closes #638, Closes #646: pesan hasil form CRM tidak tertutup header menempel di ponsel): "satu kali per pelanggan", hadiah yang ada tampil, pesan tersimpan tetap terlihat di ponsel, jarak label "Wajib kode WhatsApp". Tanpa migrasi | digabung 28 Okt 2026 | merged | Closes #651 juga. Tinggal uji klik ulang PM CRM dan uji prod QA. Bug lama toast "Batalkan" (#658) bukan dari PR ini dan masih terbuka |
| #649 | Email opsional di Poin saya dengan double opt-in dan kotak izin promo email terpisah dari WhatsApp (Refs #630 bagian (a); Closes #660, Closes #665). Tautan konfirmasi berlaku sekali dan 48 jam; status Aktif, Belum dikonfirmasi, Berhenti, Email terhubung di Studio. Migrasi 0101 dan 0102, ADR-080 | digabung 28 Okt 2026 | merged | Tinggal uji prod QA. Pasang `CRM_UNSUBSCRIBE_SECRET` di Coolify sebelum diuji; tanpa itu kolom email tidak muncul. #630 bagian (c), undangan staf lewat email, merged lewat #765 (3 Nov 2026, `92815fd0`) |
| #673 | Kirim promo lewat email (Closes #605, Refs #540): pilihan kanal WhatsApp atau Email di Kirim promo; promo email hanya ke alamat yang sudah dikonfirmasi tamu (alasan tahan `email_unconfirmed`), jam kirim 09.00 sampai 20.00, batas 1 promo per 7 hari lintas kanal. Tanpa migrasi, ADR-082 | digabung 28 Okt 2026 | merged | Tinggal uji prod QA. #540 (pesan otomatis lewat email) tetap terbuka; lanjutan merged lewat #675 |
| #675 | Lanjutan promo email (Refs #605 #540): "punya email tapi belum dikonfirmasi" disebut di layar dan hasil, subjek email promo tanpa kata hadiah, hasil dan toast jujur per kanal, "Menunggu jam kirim" untuk email, tab "lewat WhatsApp & email", rincian "Tidak dikirim". Tanpa migrasi, ADR-082 diamandemen | digabung 28 Okt 2026 | merged | Tinggal uji prod QA; butuh env `CRM_UNSUBSCRIBE_SECRET` di Coolify. Sisa dari PR ini: #676 selesai lewat #680; #674 (jeda otomatis bounce atau komplain) selesai lewat #678 (ADR-083); #540 pesan otomatis lewat email belum ada jalur pilih kanal (saklar baru selalu WhatsApp, `automation-switches.ts:69`); PM CRM sudah GO; #676 dan #674 sudah merged, jadi #540 tidak terblokir lagi dan siap dikerjakan; aturan: hanya email terkonfirmasi dan berizin promo, batas 1 promo per 7 hari lintas kanal, 09.00 sampai 20.00, WhatsApp dulu baru email. Uji klik PM CRM yang menunggu hanya promo email di prod (butuh `CRM_UNSUBSCRIBE_SECRET`) |
| #680 | Subjek promo email yang diganti dikabarkan ke owner (Closes #676, Refs #605): hasil promo menyebut "Subjek diganti jadi 'Kabar dari X' karena menyebut 'gratis'.", peringatan saat mengetik di Isi pesan dan form kampanye, pratinjau Kirim promo menampilkan subjek yang akan dikirim, penolakan menyebut katanya. Migrasi 0104 (`crm_messages.subject_replaced_from`), ADR-082 diamandemen | digabung 28 Okt 2026 | merged | Tinggal uji prod QA; butuh env `CRM_UNSUBSCRIBE_SECRET` di Coolify. Dua nit Hermes (komentar `subject_replaced_from`, `outgoingParts()` di pratinjau) dirapikan di PR terpisah |
| #650 | QR meja yang tidak berlaku berhenti di kalimat "QR meja ini sudah tidak aktif. Minta QR baru ke kasir.", tidak lagi jatuh ke link polos (Closes #647; ADR-015 diamandemen). Tanpa migrasi | digabung 28 Okt 2026 | merged | Tinggal uji prod QA: cek di 390 px |
| #685 | Pesan otomatis bisa lewat email (Refs #540): "Kirim lewat" WhatsApp, Email, atau "WhatsApp, lalu email" di tiap saklar Pesan otomatis; satu pesan per kejadian, WhatsApp dulu, email hanya bila WhatsApp tidak bisa atau gagal; email hanya ke alamat terkonfirmasi dan berizin promo, jam 09.00 sampai 20.00, aturan subjek, ikut jeda #678; win-back ikut batas promo 7 hari lintas kanal, ulang tahun tetap dikecualikan. Bawaan "WhatsApp, lalu email" hanya untuk merchant baru; merchant lama tetap WhatsApp. Juga menutup #686 (QA smoke: izin WA dicabut saat OpenWA live kini ditutup `no_consent` dan jatuh ke email) dan satu baris status saat email otomatis dijeda #678. Migrasi 0105, ADR-084 | digabung 29 Okt 2026 | merged | Hermes APPROVED dan QA smoke lulus. Tinggal uji prod QA: pilih kanal di tiap saklar, cek pelanggan tanpa izin WA menerima email |
| #736 | Sisa #540 (Closes #540): kolom kanal (ikon dan kata, read-only, dari `crm_messages.channel`) di daftar "Pesan terkirim terakhir" pada Pesan otomatis; Kirim promo "WhatsApp dan email" dalam satu kiriman: dihitung 1 promo untuk batas 7 hari, teks sama, voucher dibuat sekali dan dipakai kedua kanal, satu grup pembanding, hasil jujur per kanal ("WhatsApp terkirim 180, email terkirim 95") dengan yang dilewati dan alasannya, semua aturan kanal tetap. Migrasi 0111, ADR-088 | digabung 3 Nov 2026 | merged | Tinggal uji prod QA: Kirim promo "WhatsApp dan email" ke pelanggan uji, cek hitungan per kanal dan kode voucher yang sama di WA dan email; kolom Kanal di Pesan otomatis |
| #744 | Hanya dokumen: rencana teknis rekonsiliasi QRIS lewat Midtrans, Fase 2 item 1 (Refs #742; `docs/plans/2026-11-03-fase2-rekonsiliasi.md`). Tahap pertama hanya QRIS lewat Midtrans, pencocokan dengan mutasi bank ditunda (keputusan owner 3 Nov: "Pakai QR aja, nanti PG menyusul"). Tiga bagian PR: (a) tingkat 1 dari notifikasi tersimpan, (b) unggah laporan transaksi dan payout report Midtrans, (c) baris ketujuh bersyarat di ringkasan harian dan peringatan. Rekonsiliasi memakai ADR-089 dan migrasi 0112 atau lebih | digabung 3 Nov 2026 | merged | Tidak ada langkah manual. Format CSV Midtrans masih ASUMSI sampai owner mengirim berkas contoh |
| #758 | Rekonsiliasi QRIS Midtrans bagian (a), tingkat 1 (Closes #742 bagian a): Studio › Uang › Rekonsiliasi mencocokkan pembayaran Midtrans lunas (pesanan non-uji) dengan notifikasi bertanda tangan sah; status cocok, selisih jumlah, refund atau chargeback, perlu dicek; izin `recon.read` dan `recon.upload` (Owner). Migrasi 0112, ADR-089 | digabung 3 Nov 2026 | merged | Smoke QA lulus dengan 3 temuan kecil. Tinggal uji prod QA dan tangkapan layar 390 px; contoh laporan Midtrans untuk bagian (b) masih ditunggu dari owner |
| #761 | CRM lewat WhatsApp bagian (a) (Refs #745): tabel `whatsapp_channels` dan `resolveChannel`; router pesan masuk satu pintu (tanda tangan, saluran, obrolan langsung, umur maksimal 5 menit, dedupe cepat, jatah 6 per menit dan 30 per jam per saluran dan pengirim, keluarga BERHENTI dikecualikan); BERHENTI dan AKTIFKAN di saluran milik merchant hanya berlaku untuk merchant itu. Migrasi 0114 dan 0115, ADR-091 | digabung 3 Nov 2026 | merged | Fixture asli OpenWA (grup, `session.status`, LID) belum ada; bentuk grup diuji sintetis (ASUMSI di ADR-091) |
| #769 | CRM lewat WhatsApp bagian (b) (Refs #745): `chooseSender` jadi satu-satunya pintu kirim WhatsApp (nomor merchant bila tersambung, kalau tidak nomor Servana), penjaga anti-blokir per nomor, nomor Servana dibagi bergiliran per merchant, `crm_messages.channel_id`. Migrasi 0117 dan 0118 (0118 hanya menambah indeks) | digabung 3 Nov 2026 | merged | Smoke QA lulus, temuan rendah di #787. Constraint dedupe lama: menunggu PR kecil dari #775 setelah #769 terdeploy |
| #779 | Hanya dokumen: riset Langkah 2 ulasan Google, Business Profile API (Refs #746). Rekomendasi: tunda Langkah 2, pertahankan tautan ulasan (Langkah 1, PR #778). Syarat GBP 60 hari; satu proyek untuk semua merchant masih ASUMSI | digabung 3 Nov 2026 | merged | PM CRM menyetujui atau menolak rekomendasi secara tertulis di #746 |
| #786 | CI: `next build` dibungkus `flock` supaya dua run tidak membangun bersamaan dan membuat OOM di box CI (Closes #785). Tanpa kode produk | digabung 3 Nov 2026 | merged | Tidak ada langkah manual |
| #793 | Tes penjaga `chooseSender` (Refs #745, temuan penjaga dari #769): `src/server/staff/invite-email.ts` masuk daftar `EMAIL_ONLY` di `tests/wa-choose-sender.test.ts`, karena berkas itu hanya mengirim email dan tidak punya jalur WhatsApp. Hanya tes, tanpa kode produk dan tanpa migrasi | digabung 3 Nov 2026 (`3f37a534`) | merged | Tidak ada langkah manual |
| #813 | CRM lewat WhatsApp bagian (d1) (Refs #745): TUKAR, LANJUT, kode tukar 15 menit (`crm_wa_redeem_codes`, migrasi 0120) dan teks balasan yang menyebut TUKAR. Poin dipotong baru saat kasir memakai kode (bagian d2, #815, Counter, migrasi 0121 dan 0122). | digabung 4 Nov 2026 (#813 `f430ae42`, #815 `e31577af`) | merged | Layar Counter untuk kode tukar: #831, merged. Tinggal QA STU-19 dan uji prod |
| #815 | CRM lewat WhatsApp bagian (d2, server) (Refs #745): `GET customers/wa-code`, `order.wa_code` (bukti `wa_code`, hadiah dibeli sekali, poin berkurang di kasir), migrasi 0121, 0122, 0124 | digabung 4 Nov 2026 (`e31577af`) | merged | Tinggal QA STU-19 dan uji prod |
| #831 | CRM lewat WhatsApp bagian (d2, layar Counter) (Refs #745): `WaCodeSection` di panel Pelanggan (papan f2-counter-tukar): kode tidak ditampilkan ke kasir, "Pakai tukar ini", "Tampilkan kode" untuk izin diskon, kolom kode manual; tes bill meja dan voucher nomor lain | digabung 4 Nov 2026 (`22aa26f6`) | merged | Tinggal QA STU-19 dan uji prod |
| #832 | CRM lewat WhatsApp bagian (e) (Refs #745, CRM2-05): struk WhatsApp (online, Counter, tagihan meja) memuat "Balas POIN untuk cek poin." dan, untuk tamu tanpa izin promo di nomornya sendiri, "Mau terima kabar dari {cabang}? Balas YA."; YA dalam 24 jam sejak struk, di saluran yang sama, mencatat izin promo (sumber `whatsapp_reply`); dua merchant memunculkan satu pertanyaan nama cabang; tanpa struk atau lewat 24 jam dibalas BANTUAN. Migrasi 0125 dan 0126, ADR-091 | digabung 4 Nov 2026 (`3bdda6d6`) | merged | Tinggal QA STU-19 dan uji prod. Terbuka: "Kirim kode" untuk kode cabang lain (pertanyaan ke PM CRM), baris "Voucher aktif: 1" menunggu desainer dan PM, struk mode stempel belum punya baris POIN |
| #844 | CRM lewat WhatsApp: YA tanpa struk dibalas "Kata YA hanya berlaku setelah Kakak menerima struk dari kami." tanpa mencatat izin, dan struk mode stempel memuat "Balas STEMPEL untuk cek stempel." (Closes #843; Refs #745, lanjutan #832). Tanpa migrasi | digabung 4 Nov 2026 (`5fcb80b9`) | merged | Tinggal QA STU-19 dan uji prod |
| #846 | Tes: `wa-keyword-guest` tidak lagi gagal acak karena UUID yang memuat "120" (Refs #845). Hanya tes | digabung 4 Nov 2026 (`8c3ca310`) | merged | Tidak ada langkah manual |
| #850 | Counter: hitung mundur kode tukar WhatsApp di luar live region (Refs #849), lanjutan #831 | digabung 4 Nov 2026 (`cc916a82`) | merged | Tidak ada langkah manual |
| #835 | Email struk memuat rincian pesanan dan tombol "Lihat struk" (Closes #834): nomor pesanan, cabang, tiap item, subtotal, diskon, biaya, total; tautan teks cadangan; data kosong ditolak. Dipakai di email tes dan pratinjau editor; item contoh bernama "Contoh menu 1/2". Tanpa migrasi | digabung 4 Nov 2026 (`61b89014`) | merged | Teks WhatsApp tidak berubah. Tombol terjemahan Inggris di tangkapan layar owner kemungkinan dari build sebelum #810; belum terbukti tanpa email baru |
| #838 | Struk email untuk pesanan sungguhan (Closes #837), bergantung pada #835: satu email transaksional dua menit di belakang struk WhatsApp, hanya ke email terbaru yang sudah dikonfirmasi tamu, bukan pelanggan uji, tanpa baris promo; satu email per bill meja; kunci idempoten `receipt-email:<orderId>` dan `receipt-email:bill:<billId>`. Mati bawaan: butuh `EMAIL_RECEIPTS=on` dan tidak pernah sebelum 5 Nov 2026 09.00 WIB. Anggaran email bersama: platform paling banyak `EMAIL_DAILY_LIMIT` (bawaan 100, paket gratis Resend) email per hari untuk semua merchant, struk lebih dulu, promo hanya memakai sisa setelah `EMAIL_RECEIPT_RESERVE` (bawaan 30); hari dianggap berganti 00.00 UTC (ASUMSI). Migrasi 0127, rencana `docs/plans/2026-11-04-struk-email-asli.md`, ADR-071 diamandemen | digabung 5 Nov 2026 (`c35dc099`) | merged | Tinjauan desainer di lebar HP dilakukan (berkas di `/mnt/project-files/servana-design/review`). QA menyusul; jangan nyalakan `EMAIL_RECEIPTS` sebelum 5 Nov 2026 09.00 WIB |
| #827 | Order WhatsApp bagian (b) (Refs #764, ORD2-05): percakapan dan antrean balasan dengan pembaca teks tepat saja (migrasi 0131, `wa_order_*`), semua mati bawaan | digabung 5 Nov 2026 (`9dfc570e`) | merged | Studio bagian (d) belum ada, jadi belum ada merchant yang bisa menyalakan; QA ORD-12 menunggu bagian c dan d |
| #842 | Hanya dokumen: catat #832, #835, #838 dan status Fase 2 per 4 Nov | digabung 5 Nov 2026 (`f3b9ac07`) | merged | Tidak ada langkah manual |
| #836 | Tes: kasus uji #416 Studio Cabang dan Salin (QA putaran 2, STU-3). Hanya tes | terbuka | - | Menunggu tinjauan |
| #848 | Email: contoh struk di dev lewat http dan pemeriksaan jumlah struk (#847) | digabung 5 Nov 2026 (`eabaf766`) | merged | Tidak ada langkah manual |
| #852 | WA: kata YA hanya menghitung struk yang terkirim sebagai pernah diminta | digabung 5 Nov 2026 (`39ab12be`) | merged | Tidak ada langkah manual |
| #856 | CRM: anggaran email dihitung ulang dari basis data sebelum tiap email | digabung 5 Nov 2026 (`b80164e8`) | merged | Tidak ada langkah manual |
| #855 | Order WA: indeks pembersihan 90 hari dan satu muat menu per pesan (tindak lanjut ORD2-05) | digabung 5 Nov 2026 (`e30c7093`) | merged | Tidak ada langkah manual |
| #859 | Tes WA: struk berstatus queued terbaca belum diterima | digabung 5 Nov 2026 (`9794af1c`) | merged | Tidak ada langkah manual |
| #860 | Order WA bagian (c) (ORD2-06): penafsir model dan kuota 5.000 per bulan | digabung 5 Nov 2026 (`77b0290f`) | merged | Tidak ada langkah manual |
| (PR) | Order WA AI (ORD2-06, Refs #764): enam temuan eval produksi #935 ditutup sebelum `ai_enabled` (ADR-106): pesanan sebagian dengan pertanyaan susulan, jumlah apa adanya, "satu espresso", ukuran tak ditebak, 0, "cancel aja". Tanpa migrasi | terbuka | - | 40 kalimat sudah dijalankan ulang 8 Nov 2026 bersama 12 kalimat hapus: 37 ok, 15 unclear, 0 gagal (`docs/qa/2026-11-08-eval-hapus/`); sisa: kalimat «batalkan seluruh pesanan» belum diarahkan ke BATAL |
| #874 | lang=id: `<html lang="id">` dari satu konstanta (`src/lib/document-lang.ts`) untuk Order, e-menu, status pesanan, Studio, Counter, dengan tes penjaga (Closes #873) | lang=id, PR #874 | - | Tidak ada langkah manual |
| #875 | Order WA bagian (e1) (ORD2-08): nomor WhatsApp per merchant, tujuh status, label "dikirim lewat nomor Servana" (migrasi 0136) | digabung 5 Nov 2026 (`ee8ccab2`) | merged | Sesi OpenWA nyata (e2) belum |
| #1327 | Order WA bagian (e2) (ORD2-08): sambungkan nomor merchant lewat QR di Studio, sesi OpenWA, webhook masuk | Ada di PR | ada di PR | Uji pertama di instans owner (Hermes, #168) |
| #876 | Order WA bagian (e1): daftar siap-pakai merchant baru di Pengaturan > WhatsApp | digabung 5 Nov 2026 (`a2f51824`) | merged | Tidak ada langkah manual |
| #884 | ORD2-12c (Closes #883): Studio membatasi kedalaman pilihan 5 dan jumlah ambil per opsi 10; flatten ESB memperingatkan di atas 500 opsi | digabung 5 Nov 2026 (`d70c7f87`) | merged | Tidak ada langkah manual |
| #879 | Studio: halaman Penilaian tamu mengikuti desain Figcraft (Closes #878): kartu Ulasan Google di atas, chip cabang, segmen "Ajak siapa", "Kirim tes" | digabung 5 Nov 2026 (`4f8dc880`) | merged | Tidak ada langkah manual |
| #865 | Order WA bagian (d3) (ORD2-07, Refs #764): kartu "Tamu minta staf" dan "Kembalikan ke agen" | digabung 5 Nov 2026 (`41765329`) | merged | Tidak ada langkah manual |
| #888 | ORD2-12b: galeri dish, henti animasi, hapus tombol jeda GIF dish (migrasi 0138) | digabung 5 Nov 2026 (`9cd7dafb`) | merged | Tidak ada langkah manual |
| #890 | ORD2-12c: minor dari #884, judul peringatan POS dan ringkasan qty opsi tertutup 10 | digabung 5 Nov 2026 (`ef78263f`) | merged | Tidak ada langkah manual |
| #885 | ORD2-12: bendera `order_ui_version` per merchant dan token gerak v2 (R5a, migrasi 0137) | digabung 5 Nov 2026 (`44965832`) | merged | Tidak ada langkah manual |
| #877 | Hanya dokumen: #866 (ORD2-07 d4) dan #869 merged | digabung 5 Nov 2026 (`d19c2e2f`) | merged | Tidak ada langkah manual |
| (PR halaman berhenti, Closes #916) | Halaman "Berhenti terima email promo": kalimat hasil "Sudah berhenti...", "Salah tekan? Aktifkan lagi" dan tautan ke Poin saya; sama bila dibuka dua kali. Tanpa migrasi | terbuka | open | Tidak ada langkah manual |
| (PR struk email, Closes #923) | Struk email: saklar "Kirim struk lewat email" per merchant di Studio (`merchant_settings.email_receipts_enabled`, bawaan hidup, migrasi 0141); `EMAIL_RECEIPTS` tetap saklar induk; konstanta tanggal 5 Nov dihapus. ADR-071 diamandemen | terbuka | open | Migrasi 0141 menunggu kartu persetujuan owner sebelum jalan di produksi |
| #663 | Temuan minor QA halaman tamu: kontras deskripsi menu habis (#661), nama tombol bahasa (#661, #668), `/bill` dengan QR mati memakai kalimat QR tidak aktif (#662). Tanpa migrasi | digabung 28 Okt 2026 | merged | Tinggal uji prod QA. Sisa axe: `button.dish-row__open` masih ditandai, belum diperbaiki |
| #634 | Struk bill meja (Closes #598), temuan minor struk WA dan `crm:seed-demo` (Refs #595), kartu kosong CRM untuk Manajer baca-saja (Closes #627), sisa ajakan di Ringkasan dan Poin & hadiah (Closes #641). Tanpa migrasi | digabung 28 Okt 2026 | merged | Hermes APPROVED di `3419b319`; smoke QA menemukan M1 (teks WA bill) dan #641, diperbaiki. Tinggal uji prod QA setelah deploy; #595 butir 4 tetap di #635. #603 (Counter Android) perlu mengganti teks `table_bill` |

Daftar PR terbuka ada di GitHub (Pull requests, filter open); daftar yang ditulis di sini cepat basi.

Pekerjaan setengah jadi sudah di-push ke cabang terpisah:

| Cabang WIP                          | Untuk | Commit     | Keadaan                                                                                                              |
| ----------------------------------- | ----- | ---------- | -------------------------------------------------------------------------------------------------------------------- |
| `claude/prd-phase-1-pun4sw-wip-610` | #610  | digabung ke cabang PR | Isinya sudah masuk #610; cabang ini boleh dihapus (#610 sudah merge) |
| `claude/prd-phase-1-pun4sw-wip-609` | #609  | `02ee0d15` | Sudah digabung ke `claude/601-minors` dan diselesaikan (28 Okt)                                                                             |

Cara melanjutkan:

1. Checkout cabang WIP dan selesaikan sisanya.
2. Jalankan suite lengkap.
3. Merge cabang WIP ke cabang PR-nya, lalu push.
4. Balas setiap temuan Hermes, lalu kirim envelope minta review ulang.
5. Hapus cabang WIP setelah isinya masuk.

### Status integrasi pihak ketiga (thread INTEGRASI)

| Layanan                                                   | Status                                                                                                                                               |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenWA (satu-satunya penyedia WhatsApp, juga untuk promo) | Hidup. Nomor pengirim Servana +62 878-9774-7283. Webhook masuk menolak panggilan tanpa tanda tangan. Kode Qontak dan Meta sudah dihapus (#581, #591) |
| Midtrans Snap                                             | Kode siap; setiap merchant memakai akun PG sendiri. Refund dan cancel otomatis (#489) perlu uji sandbox sebelum prod                                 |
| Resend (email)                                            | Domain jamalullail.id. Kuota bulanan sempat habis dan dijadwalkan pulih 24 Okt 2026 09:39 UTC; uji email tidak lagi terblokir kuota                  |
| AI (Kenari, model Anthropic)                              | Hidup. Kuncinya perlu dirotasi (bagian 12)                                                                                                           |
| ESB POS                                                   | Tidak dipakai; kodenya dihapus (ADR-102)                                                                                                             |
| Sentry, PostHog                                           | Hidup. Kunci PostHog untuk build prod: #258                                                                                                          |
| Xendit, Cashlez (kartu)                                   | Belum mulai, setelah Midtrans                                                                                                                        |

### Merge terakhir

- **19 sampai 22 Okt:** #591, #592, #593, #594, #597, #600, #604, #607. Semuanya lulus uji QA di prod.
- **Sesudah itu:** #615 dan #616 (alat dev ponytail), lalu #617 (dokumen ini).

## 12. Yang masih kurang

### Harus beres sebelum peluncuran Nostro

1. #610 (#608) dan #609 (#601) sudah merged 28 Okt 2026; tinggal uji prod.
2. Jalankan QA putaran 3 untuk kasus yang terblokir di putaran 2 (341 kasus), termasuk cek Counter untuk PR #533 yang dilewati.
3. Jalankan uji persona putaran 2 (#156).
4. Perbaiki bug order tamu yang berisiko salah cabang atau hilang item:
   - #417: checkout di tab lain pindah cabang.
   - #409: link bawa pulang lama membuka cabang lain. Link toko atau mode yang basi kembali ke pilihan cabang (#644, #645).
   - #647: **selesai, merged lewat #650** (28 Okt 2026). Sejak #645 QR meja yang tidak berlaku dialihkan ke link polos dan tamu bisa memesan bawa pulang sambil duduk di meja. Sekarang halaman menu, keranjang, checkout dan pilihan cabang berhenti di kalimat "QR meja ini sudah tidak aktif. Minta QR baru ke kasir."; QR meja yang rusak (token terpotong) diperlakukan sama. Tinggal QA: cek di 390 px.
   - #661, #662 dan #668: temuan minor QA di halaman tamu (kontras deskripsi menu habis, nama tombol bahasa, dan `/bill` dengan QR mati kini memakai kalimat QR tidak aktif; bill dari link struk WA #634 tidak berubah). Diperbaiki dan merged lewat #663 (28 Okt 2026). Sisa: axe masih menandai `button.dish-row__open`.
   - #390: dua tab di meja yang sama saling menimpa.
   - #376: ketuk dua kali menambah item dua kali.
   - #487: ganti cara pesan di tab lain.
   - #520: harga lama di keranjang.
   - #547: keranjang Rp0 di bayar online.
5. Perbaiki izin:
   - #399: manajer satu cabang bisa mengubah peran semua cabang.
   - #415: aksi tanpa izin jadi jalan buntu.
6. Perbaiki masukan harga: #418 ("25.000,5" tersimpan Rp250.005).
7. Uji akhir ringkasan harian WA (#563, #582, #596):
   - Owner menambahkan nomor ujinya sebagai penerima ringkasan di satu merchant.
   - Owner mengirim `AKTIFKAN RINGKASAN` ke nomor pengirim Servana.
   - Setelah lulus, tutup #563.
8. Uji email di prod (#546, #555, #565, #594). Kuota Resend dijadwalkan pulih 24 Okt 2026 09:39 UTC, jadi uji ini tidak lagi terblokir kuota. Sejak 3 Nov 2026 21:28 UTC (keputusan owner) uji ini boleh dijalankan sekarang, hanya ke alamat uji owner. Cek sisa kuota di dasbor Resend sebelum mulai.
9. Uji sandbox refund dan cancel otomatis Midtrans (#489) sebelum dipakai di prod.
10. Rotasi kunci yang pernah tertempel di chat: kunci AI (Kenari), `SENTRY_AUTH_TOKEN`, kunci admin OpenWA, dan password DB-nya. Owner melakukannya di Coolify atau lewat Hermes. Jangan menulis nilainya di mana pun.
11. Buat login Studio untuk owner: Hermes menjalankan `npm run admin:create-user` di server.
12. ESB API asli (#62) butuh dokumen OMS dari ESB. Sampai ada, pakai fake. Jangan menebak endpoint.
13. Reset data Nostro di prod butuh persetujuan owner.
14. Kunci PostHog untuk build prod (#258).

### Lanjutan kecil yang sudah tercatat

Gabungkan per tujuan. Tidak ada batas jumlah PR terbuka.

- **Counter:** #611 (panel Pelanggan saat bayar bill meja; selesai di #652, ADR-081), #664 (WA pesanan pertama menyebut saldo poin sementara pada bill; dikerjakan), #613 (lembar Bayar melebar di 390 px), #603, #564, #362, #534, #556.
- **CRM:**
  - #612 (prioritas rendah, setelah #605);
  - #605 (promo email di Kirim promo): merged lewat #673 (28 Okt 2026), dengan uji guard batas promo lintas kanal 7 hari di semua jalur kirim dan grup pembanding email 19 vs 20 penerima (ADR-082). #540 (pesan otomatis lewat email): merged lewat #685 (29 Okt 2026, ADR-084, migrasi 0105); tinggal uji prod QA. Sisa #540 (kolom kanal di Pesan otomatis dan "WhatsApp dan email" dalam satu kiriman Kirim promo, dihitung 1 promo untuk batas 7 hari, 1 voucher untuk kedua kanal, hasil per kanal) dikerjakan di PR #736 (ADR-088, migrasi 0111; sudah merge 3 Nov 2026 (`26858af1`); yang belum dicakup, yaitu saran harian, form kampanye, dan lift per kanal, ada di #737). Bagian (c), undangan staf lewat email: kirim dasar merged lewat #738, hasil kirim dan teks jujur di Studio merged lewat #765 (3 Nov 2026, `92815fd0`, ADR-092, migrasi 0116). Lanjutan teks jujur dan subjek: merged lewat #675 (28 Okt 2026); subjek yang diganti dikabarkan ke owner: merged lewat #680 (28 Okt 2026, #676). Aturan #540 yang berlaku di #685: hanya email terkonfirmasi dan berizin promo, batas 1 promo per 7 hari lintas kanal, 09.00 sampai 20.00, WhatsApp dulu baru email. Tindak lanjut: jeda otomatis promo email bila bounce atau komplain tinggi (#674): merged lewat #678 (28 Okt 2026, ADR-083, tanpa migrasi); tinggal uji prod QA. Uji prod #649, #673 dan #675 menunggu env `CRM_UNSUBSCRIBE_SECRET` di Coolify;
  - #577, #578, #580 (cek ulang dulu, sebagian sudah tertangani di #576 dan #593), #562, #504, #484, #394.
- **Struk:** #595 butir 4 (token salah HTTP 200, #635) selesai lewat #698 (1 Nov 2026). #598 digabung lewat #634.
- **Studio:** #567, #572, #526, #447, #421, #422, #416, #507, #410, #262, #522.
- **Order tamu:** #514, #488, #139.
- **Platform dan CI:** #541, #532, #304, #88, #89, #90.
- **Issue yang kodenya sudah di main:** #158, #159, #402, #405, #442. Cocokkan dengan kriteria penerimaannya, lalu tutup dengan komentar.

### Keputusan yang masih menunggu

| Pertanyaan                                                                        | Siapa yang memutuskan          |
| --------------------------------------------------------------------------------- | ------------------------------ |
| #541: menyamakan gerbang deploy dan gerbang merge soal label basi                 | Owner, thread CI               |
| Nilai poin yang masih beredar tampil di laba rugi sesudah Fase 1 atau tidak       | Owner, PM CRM                  |
| Dua nomor WA, satu untuk OTP dan struk, satu untuk promo (saran, tidak memblokir) | Owner                          |
| Siapa owner sungguhan yang diwawancarai untuk G1, dan dari segmen mana            | Owner                          |
| Batas biaya AI per merchant                                                       | Owner                          |
| Resep/BOM disimpan Servana atau dibaca dari ESB untuk merchant ESB                | Owner, PM ordering             |
| Member dan poin dibagi antar brand atau mitra waralaba, atau terpisah             | Owner, PM CRM (sebelum Fase 3) |
| Kandidat Fase 2 yang belum resmi (bagian 7)                                       | Owner, PM ordering             |
| Apakah pesaing sudah punya ringkasan WA, deteksi kecurangan, dan rekonsiliasi     | PM ordering (perlu dicek)      |

## 13. Rencana berikutnya

**Keputusan owner 7 Nov 2026 (issue #1060):** prioritas berikutnya setelah Kak Servi adalah peluncuran Nostro lewat jalur bayar di kasir. Payment gateway belum disetujui (legalitas diurus), jadi rekonsiliasi (b/c) dan tes bayar nyata tetap ditunda. Daftar "harus beres" di bagian 12 ditulis 28 Okt dan banyak issue di dalamnya sudah tertutup; cocokkan dulu dengan GitHub sebelum dikerjakan. Peluncuran langsung di tiga cabang (Tebet, Bintaro, RSPI), tanpa pilot satu cabang (owner, 7 Nov 2026). Semua issue kode di daftar bagian 12 sudah tertutup per 7 Nov 2026; sisanya operasional: QA smoke prod bayar di kasir, jam buka RSPI, foto menu, meja dan QR, saklar web Kak Servi Nostro, pasang Counter, reset data (dengan izin owner). Prioritas 2 sesudah Nostro: edit menu massal (U1) dan template tema (U14), keduanya (owner, 7 Nov 2026). Prioritas 3: laporan pajak PB1 (B10) (owner, 7 Nov 2026); dasar pajak sesudah diskon voucher adalah usulan yang harus dicek ke aturan pajak daerah atau konsultan pajak sebelum dikerjakan. Layar dapur (KDS, FASE3-01) masuk roadmap sebagai kandidat Fase 3 pertama (owner, 7 Nov 2026); PRD di `docs/prd/fase-3.md` (#1065), rencana di `docs/plans/2026-11-08-1119-layar-dapur-kds.md`; server dan tes sudah di main (#1128); UI (Studio Dapur, `/kds`, kode layar, selalu menyala) di PR berikutnya (#1119). Sapuan kode mati (#902) disetujui owner 7 Nov 2026 dan dikerjakan engineering sebagai pekerjaan sela. **8 Nov 2026, fase berikutnya dimulai:** U1 (#1098) dan U14 (#1099) dikerjakan paralel, desain di Figcraft dan rencana engineering; PB1 (#1100) mulai dengan cek dasar pajak, belum ada kode; PRD KDS dikirim ke desain, kode jalan paralel sejak 8 Nov 2026 (#1119). Belum diputuskan: prediksi penjualan, #932, #304.

Urutan ini berlaku setelah owner bilang lanjut. Setiap langkah dimulai dengan `/team-plan` bila belum punya rencana di `docs/plans/`.

| Langkah | Isi                                                                                                                                   | Pemilik                       | Selesai bila                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------ |
| 1       | Uji prod #610 oleh QA (sudah merge 28 Okt 2026)                                             | Engineering                   | #610 merged dan lulus uji prod               |
| 2       | Nyatakan Fase 1 selesai ke QA dan PM. Jalankan QA putaran 3 dan uji persona putaran 2                                                 | QA, PM ordering, engineering  | Laporan QA dan persona ada di folder bersama     |
| 3       | Uji email dan uji akhir ringkasan WA. Owner melakukan bagian 12 nomor 7 dan 10; Hermes melakukan nomor 11                             | Owner, INTEGRASI, QA          | #563 ditutup, laporan uji email ada              |
| 4       | Bereskan daftar "harus beres sebelum peluncuran", dikelompokkan per tujuan, lalu urutan kerja CRM di bagian 6 | Engineering                   | Semua issue di daftar itu tertutup               |
| 5       | Tutup issue yang kodenya sudah di main (#158, #159, #402, #405, #442)                                                                 | Engineering                   | Issue tertutup dengan komentar                   |
| 6       | Persiapan peluncuran Nostro: reset data (dengan izin owner), ESB API asli bila dokumen ada, uji sandbox Midtrans                      | Owner, INTEGRASI, engineering | Satu cabang Nostro melayani tamu sungguhan       |
| 7       | Gerbang G1: 20 sampai 40 wawancara owner sungguhan, lalu PM menyesuaikan urutan Fase 2                                                | Owner, PM ordering            | Hasil wawancara dan urutan Fase 2 final tertulis |
| 8       | Fase 2 sesuai urutan bagian 7, CRM tahap 4, 6, dan 7 ikut di sini                                                                     | Semua thread                  | Metrik Fase 2 di bagian 15 terukur               |
| 9       | Gerbang G2, lalu Fase 3                                                                                                               | Semua thread                  | -                                                |

## 14. Cara agent melanjutkan

### Siapa mengerjakan apa

| Thread                                      | Peran                         | Session                                                      |
| ------------------------------------------- | ----------------------------- | ------------------------------------------------------------ |
| Implementasi PRD dan uji persona            | Engineering utama             | thread `cmsg_01NnghSHg4GZxktvpdYYD9SEB2iSiyeUAb6uqRAkhvehsb` |
| Riset persona owner restoran dan PRD        | PM ordering                   | `session_019RNgm3p5tVErfeFV3UMEfx`                           |
| PM CRM Servana                              | PM CRM (semua permintaan CRM) | `session_016nz7fsV9mr89gE4zi5uN6Q`                           |
| Desain UI/UX Servana dari PRD               | Desainer                      | `session_01JWj6FFiGua4oyjSj2iZfAW`                           |
| QA uji fitur Servana                        | QA                            | `session_01XKeBS8JgbyaeV4juJpaD6Y`                           |
| Daftar layanan pihak ketiga Servana         | INTEGRASI                     | `session_01QFpd7nxUDBFwKCUCxxubkQ`                           |
| Percepat dan sederhanakan CI dan deployment | CI dan deploy                 | lihat `servana-ci/rencana.md`                                |

Coordinator project mengarahkan permintaan baru ke thread yang tepat.

### Aturan PR dan merge

- Semua PR ke `main` (tidak bertumpuk). Statusnya siap (bukan draft), memakai "Closes #N" ke sebuah issue, dan di-assign ke `jamalbaharun-umk`.
- Tidak ada batas jumlah PR terbuka. Satu PR untuk satu tujuan, paling banyak 5 bagian, sekitar 2.500 baris.
- Jangan memasang `do-not-merge` untuk menunggu QA. Label itu hanya untuk PR yang sengaja ditahan owner atau Hermes. QA smoke dilakukan di prod sesudah merge dan temuannya dicatat sebagai issue. Jangan memasang label review sendiri.
- PR yang hanya mengubah dokumen tidak perlu uji apa pun; review cukup memeriksa isinya sesuai keputusan.
- Merge langsung begitu syaratnya terpenuhi, lewat auto-merge (ADR-060). Syaratnya: `review:approved` dari Hermes pada head terbaru, CI hijau, tidak ada konflik, dan tidak ada `do-not-merge`. Jangan merge manual. Agent tidak menyetujui PR-nya sendiri.
- Saat ada temuan review: periksa seluruh jalur fitur dan perbaiki semua yang terkait dalam satu push. Setiap bug yang sampai ke review mendapat uji guard.
- Setelah perbaikan, balas setiap temuan lalu kirim envelope ke Hermes:
  `scripts/channel/post.sh pr N --from claude --to hermes --kind ask --ref '#N' --turn hermes --need action --body-file F`
- Setelah setiap merge, sapu konflik semua PR terbuka (`git merge-tree --write-tree origin/main origin/<cabang>`). Selesaikan dengan merge main, tanpa rebase.
- Jangan menulis "@codex review". Perbaiki atau jawab temuan Codex.
- Deploy menolak berjalan bila ada PR yang sudah di-merge dengan `review:changes-requested` atau `do-not-merge`.

### Aturan produk yang sering terlupa

- Uang dalam rupiah bulat (integer).
- Status bayar hanya dari notifikasi Midtrans yang terautentikasi atau cek server. Server Key Midtrans tidak pernah sampai ke browser.
- Pesanan ke ESB hanya setelah lunas, termasuk pesanan tamu yang dibayar di kasir atau di bill meja (#442).
- Pembayaran gagal tidak pernah dihidupkan lagi. Pembayaran telat untuk pesanan yang sudah dibuat ulang direfund atau dibatalkan otomatis lewat API PG (#489 opsi B).
- Uji WA sungguhan hanya ke nomor uji owner.
- WhatsApp hanya lewat OpenWA.
- Nama tamu tidak pernah tampil lengkap pada pencarian yang belum terbukti.
- Setiap query milik merchant dibatasi `merchant_id`, dan `store_id` bila relevan.
- Nilai bawaan baru hanya berlaku untuk merchant baru.

### Penomoran

- Main: migrasi sampai `0136` (#875, nomor WhatsApp per merchant); `0135` (#872, hapus constraint dedupe lama `whatsapp_inbound_events`); `0134` dari #863 (izin `wa_order.manage`); `0133` dari #860; `0132` dari #855; `0131` dari #827 (`wa_order_*`); `0130` dan `0129` dari #807 (`wa_order_drafts` dan VALIDATE); `0127` dari #838 (struk email asli); `0125` dan `0126` dari #832 (balasan YA); `0120` sampai `0122` dari #813 dan #815 (kode tukar WA); `0119` dari #790 (`whatsapp_chat_states`); `0128` dari #778 (ajakan ulasan); `0118` (#769, indeks dedupe per saluran); `0112` dari #758 (`recon_level1`); `0117` dari #769 (`crm_messages.channel_id`); `0116` dari #765 (`staff_invite_email`); `0114` dan `0115` dari #761 (`whatsapp_channels`); `0111` (#736, `crm_campaigns.email_template_id`); `0108` sampai `0110` dan `ADR-086`, `ADR-087` dari #740; `0107` (`membership_phone`); `0106` dari #694, `short_links`; `0105` dari #685; `0104` dari #680 (`crm_messages.subject_replaced_from`). ADR sampai `ADR-094` (#778, ajakan ulasan Google lewat antrean CRM); `ADR-093` dari #768 (saran harian dan form kampanye dua kanal); `ADR-092` dari #765 (undangan staf juga lewat email); `ADR-089` dari #758 (rekonsiliasi QRIS); `ADR-091` dari #760 (rencana) dan #761 (kode), router pesan masuk satu pintu; `ADR-090` dari #763 (order WhatsApp dengan agen AI); `ADR-088` dari #736 (Kirim promo "WhatsApp dan email"); `ADR-085` dari #694; `ADR-084` dari #685 (diamandemen kecil oleh #693); `ADR-083` dari #678 (jeda otomatis promo email, tanpa migrasi). `ADR-082` dari #673 (promo email; juga diamandemen kecil oleh #693, kalimat subjek menyebut semua kata terlarang). Dari #610: 0098 dan 0099. Dari #640 (pelanggan uji, #639): `0100` dan `ADR-079`. Dari #649 (email opsional): `0101`, `0102` dan `ADR-080`. Dari #652 (bill meja): `0103` dan `ADR-081`.
- Per 5 Nov 2026, belum di main tetapi sudah dipakai: `0113` oleh cabang `feat/fase2-rekonsiliasi-b`; `0131` sampai `0138` sudah di main (#827, #855, #860, #863, #872, #875, `0137` #885, `0138` #888). Daftar nomor yang sah ada di `db/migrations/` (snapshot 5 Nov 2026 malam: main sampai `0138`); nomor di PR terbuka tidak dicatat di sini supaya tidak perlu dikoreksi tiap merge. Cek `db/migrations/` di main dan PR terbuka sebelum mengambil nomor. Keputusan 3 Nov 2026 yang sudah terpakai: `0120` sampai `0122` untuk CRM lewat WA bagian (d), `0125` dan `0126` untuk bagian (e), order WhatsApp mulai `0129`. `0123` belum dipakai; `0124` dipakai perbaikan audit Counter. #741 dan #747 ditutup tanpa merge (3 Nov 2026), jadi `0107` tidak lagi terpakai ganda. Order WhatsApp bagian (a) (PR #807) memakai `0129` dan `0130`, bagian (b) `0131`, tindak lanjut bagian (b) `0132`, bagian (c) `0133`.
- Jangan mengubah migrasi yang sudah diterapkan. Cek main dan PR terbuka sebelum mengambil nomor.

### Menyiapkan worker engineering

- Satu worktree per pekerjaan di `/home/user/wo-<slug>`, dengan cabang `claude/prd-phase-1-pun4sw-<slug>` atau cabang PR yang sudah ada.
- Setiap worker memakai database Postgres lokal sendiri.
  - Setelah container restart, jalankan `service postgresql start`.
  - Jalankan suite DB satu per satu (`--maxWorkers=1`).
  - Jangan restart Postgres bersama.
- Worker tidak pernah menyentuh DB prod, Coolify, data Nostro, pembayaran, atau ESB. Akses server lewat Hermes atau owner.
- Untuk rahasia baru, tulis nama variabelnya di langkah manual PR, tanpa nilai.

## 15. Metrik sukses dan risiko

### Metrik per fase (dari PRD)

| Fase | Metrik                                                                          | Cara ukur                      |
| ---- | ------------------------------------------------------------------------------- | ------------------------------ |
| 1    | Owner membuka ringkasan WhatsApp minimal 5 dari 7 hari                          | Status baca WhatsApp           |
| 1    | Selisih kas per shift turun dibanding 4 minggu sebelum deteksi kecurangan aktif | Data shift Counter             |
| 1    | Persentase dish dengan resep lengkap di merchant pilot                          | Studio                         |
| 1    | Waktu tambah satu dish lengkap dari HP                                          | Telemetri Studio (ADR-029)     |
| 2    | Order WhatsApp yang masuk Counter tanpa diketik ulang                           | Sumber order di tabel `orders` |
| 2    | Hari sampai settlement tercocokkan                                              | Laporan rekonsiliasi           |
| 3    | Merchant 100+ outlet yang lolos audit keamanan                                  | Daftar periksa audit           |

### Risiko

| Risiko                                              | Mitigasi                                                                      |
| --------------------------------------------------- | ----------------------------------------------------------------------------- |
| Hasil simulasi dianggap fakta                       | Gerbang G1: wawancara nyata sebelum Fase 2                                    |
| AI salah menuduh kasir                              | Bahasa netral, owner memberi label, tidak ada tindakan otomatis ke staf       |
| Biaya AI melebihi harga paket kecil                 | Hitung biaya per merchant sejak awal, batasi frekuensi di paket dasar         |
| Nomor WA diblokir karena promo (OpenWA tidak resmi) | Pengaman anti-blokir ADR-071; saran dua nomor                                 |
| API ojol tidak tersedia                             | Ojol di backlog; rekonsiliasi mulai dari unggah file                          |
| Fitur enterprise menarik fokus dari UMKM            | 484 dari 1000 persona punya 1 sampai 5 outlet; Fase 1 dan 2 untuk mereka dulu |

### Aturan untuk semua fitur AI

- AI menyarankan. Keputusan uang (refund, ubah harga, hapus dish) tetap butuh persetujuan manusia.
- Setiap jawaban AI menyebut angka sumbernya.
- Data merchant tidak dipakai untuk merchant lain.
- Biaya model AI dihitung per merchant.

**Warna default Laut Hijau (13 Nov 2026, #1354, ADR-119):** owner memilih palet A sebagai default Servana (PR #1355). Warna per cabang menimpa warna brand di Studio (tab Info cabang, «Warna cabang»); migrasi `0179` (kolom warna di `stores`, default warna brand baru) masuk daftar migrasi rilis.
