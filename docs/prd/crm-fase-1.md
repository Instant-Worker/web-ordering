# PRD Servana CRM, Fase 1: tahap 1 sampai 3 dan pesan WhatsApp, email

*Diperbarui 3 November 2026. Pemilik dokumen: PM (lihat tiap fitur). Dokumen ini dibaca dan diperbarui oleh manusia dan agent; ikuti bagian "Cara memperbarui".*

## 1. Ringkasan

CRM tahap 1 sampai 3 selesai dan di main: CRM sederhana lima tab, struk digital WhatsApp, kasir mencari pelanggan, kartu stempel, WhatsApp lewat OpenWA dengan pengaman anti-blokir, serta email profesional dengan izin ganda. Yang tersisa hanya uji email dan WhatsApp nyata (email boleh sejak 3 Nov 2026 21:28 UTC) dan beberapa uji prod.

## 2. Tujuan dan hasil yang diukur

CRM yang bisa dipakai orang yang tidak paham CRM (setiap tugas paling banyak 5 klik), dengan pesan yang jujur, aman, dan tidak membuat nomor diblokir.

| Metrik | Cara ukur |
| --- | --- |
| Target klik: setiap tugas CRM paling banyak 5 klik; hadiah kopi gratis di mode poin paling banyak 3 ketukan | Uji klik PM CRM dan QA (sekarang 2 ketukan, #633) |
| Lift promo (grup pembanding 20 penerima atau lebih) | Laporan Kirim promo |

## 3. Persona

| Persona | Kebutuhan |
| --- | --- |
| Owner kafe atau resto kecil | Tidak paham CRM; setiap tugas paling banyak 5 klik. Menginginkan win-back otomatis (78 persen), struk WA (78), tukar poin di kasir (73), ulasan Google (69), saran AI (68); kartu stempel 84 persen untuk kafe kecil (semua angka dari riset 1000 persona **simulasi**). |
| Manajer toko | Melihat pelanggan cabangnya dengan HP dan email disamarkan. |
| Kasir | Mencari pelanggan dan menukar poin atau voucher dengan bukti nomor. |
| Tamu | Mengumpulkan poin dan stempel lewat nomor HP; memberi izin promo; bisa berhenti kapan saja. |
| Operator Servana | Membuat sesi OpenWA, mereset kuota AI. |

## 4. Ruang lingkup

**Termasuk**

- Lima tab CRM, poin dan tingkat, kartu stempel, voucher, segmen, kampanye, pesan otomatis.
- Struk WhatsApp, pelanggan di kasir, email profesional dan izin ganda, pelanggan uji, peran dan privasi.

**Tidak termasuk**

- Tahap 4 sampai 7 (lihat PRD CRM Fase 2).
- Kartu gosok baru, referral, membership berbayar, gift card, saldo.

## 5. Keputusan yang berlaku

| Tanggal | Keputusan | Dari |
| --- | --- | --- |
| 19 Okt | CRM harus bisa dipakai orang yang tidak paham CRM; setiap tugas paling banyak 5 klik; lima tab berbasis tujuan. | Owner, PM CRM |
| 19 Okt | Usulan riset CRM disetujui: struk WA, pelanggan di kasir, kartu stempel, ulasan Google; tidak membangun referral, membership berbayar, gift card, saldo. | Owner |
| 20 Okt | Email profesional: unsubscribe satu klik, suppression dari Resend, footer pengirim. | Owner (ADR-076) |
| 21 Okt | WhatsApp hanya lewat OpenWA; uji WA sungguhan hanya ke nomor uji owner. | Owner |
| 21 Okt | Anti-blokir: jeda acak 30 sampai 90 detik, 200 per hari dengan pemanasan, 09.00 sampai 20.00, berhenti sendiri bila gagal tinggi, BERHENTI mencabut izin. | PM CRM (ADR-071) |
| 28 Okt | Promo email hanya ke alamat yang sudah dikonfirmasi; ikut jam kirim 09.00 sampai 20.00. | PM CRM (ADR-082) |
| 29 Okt | Pesan otomatis bisa WhatsApp, Email, atau WhatsApp lalu email; bawaan hanya untuk merchant baru. | PM CRM (ADR-084) |
| 3 Nov | Uji email boleh jalan sejak 21:28 UTC (menggantikan 5 Nov 09:00 WIB; QA menjalankan semua template dan pemicu). | Owner |

## 6. Matriks progres per fitur

Kosakata status (dipakai di semua sel): **Selesai** (di main dan terbukti), **Ada** (artefak ada di main), **Ada di PR** (ada tetapi PR belum merge), **Sebagian**, **Berjalan** (sedang dikerjakan), **Belum**, **Ditunda** (sengaja diparkir, ada syaratnya), **N/A**. Jangan menulis status tanpa bukti: nomor PR, nama berkas tes, atau nama laporan QA.

| ID | Fitur | Status | Kode | Unit | E2E | QA | Desain | Prod |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CRM1-00 | CRM dasar (Fase 0): member, poin, voucher, segmen, kampanye, kartu gosok | Selesai | Selesai | Ada | Sebagian | Sebagian | Sebagian | Sebagian |
| CRM1-01 | CRM sederhana, 5 tab (#400, tahap 1) | Selesai | Selesai | Ada | Belum | Selesai | Selesai | Selesai |
| CRM1-02 | Struk digital WhatsApp (#402, tahap 2A) | Selesai | Selesai | Ada | Belum | Selesai | Selesai | Sebagian |
| CRM1-03 | Kasir mencari pelanggan dan menukar poin atau voucher (#403, tahap 2B) | Selesai | Selesai | Ada | Belum | Selesai | Selesai | Sebagian |
| CRM1-04 | Kartu stempel digital (#405, tahap 3) | Selesai | Selesai | Ada | Belum | Selesai | Selesai | Selesai |
| CRM1-05 | WhatsApp lewat OpenWA dan pengaman anti-blokir | Selesai | Selesai | Ada | Belum | Selesai | Selesai | Selesai |
| CRM1-06 | Email profesional: unsubscribe, suppression, template (#535, #539, #540, #605) | Sebagian | Selesai | Ada | Belum | Sebagian | Selesai | Sebagian |
| CRM1-07 | Izin email dengan double opt-in di Poin saya (#630 bagian a) | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Sebagian |
| CRM1-08 | Promo lewat email dan jeda otomatis (#605, #674, #676) | Selesai | Selesai | Ada | Belum | Selesai | Selesai | Sebagian |
| CRM1-09 | Pesan otomatis lewat email dan kanal ganda (#540) | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Sebagian |
| CRM1-10 | Pelanggan uji di Studio (#639) | Selesai | Selesai | Ada | Belum | Selesai | Sebagian | Selesai |
| CRM1-11 | Peran dan privasi CRM (#550) | Selesai | Selesai | Ada | Belum | Sebagian | N/A | Sebagian |
| CRM1-12 | Ringkasan harian ke WhatsApp owner (A13) dan kolom HP staf (#612) | Sebagian | Selesai | Ada | Belum | Sebagian | Selesai | Belum |

## 7. Desain di Figcraft

Semua desain aktif ada di Figcraft: https://figcraft.instantserver.dev/ (menu File > Join live session, tempel tautan halaman). Satu file per halaman kanvas; tiap papan adalah satu frame bernama "Judul papan". Tautan hanya-lihat per halaman memuat token, jadi **tidak ditulis di repo**: lihat `/mnt/project-files/servana-design/figcraft-tautan.md` atau salinan PRD ini di `/mnt/project-files/servana-prd/prd/`, yang memuat tautan lengkap. Kanvas Claude lama (arsip, tetap ada sampai owner setuju) memuat papan yang sama.

**Halaman «CRM»**

| Frame | Dipakai oleh |
| --- | --- |
| CRM HP: Ringkasan + saran siap kirim | CRM1-01 |
| CRM HP: Daftar pelanggan | CRM1-01 |
| CRM HP: Detail pelanggan + beri voucher | CRM1-01 |
| CRM HP: Poin & hadiah, paket awal | CRM1-01 |
| CRM HP: Kirim pesan + "Mau kirim apa?" | CRM1-01 |
| CRM HP: Kirim promo satu layar | CRM1-01 |
| CRM HP: Penilaian tamu | CRM1-01 |
| Menu HP: Saran tambahan | CRM1-01 |
| CRM desktop: Ringkasan + saran siap kirim | CRM1-01 |
| CRM desktop: Daftar pelanggan + detail | CRM1-01 |
| CRM desktop: Kirim promo satu layar | CRM1-01 |
| CRM desktop: Poin & hadiah, paket awal | CRM1-01 |
| Counter: kirim struk WA + catat poin | CRM1-02 |
| Tamu: halaman struk pesanan Counter | CRM1-02 |
| Counter: cari pelanggan, verifikasi, tukar | CRM1-03 |
| Tamu: Poin saya | CRM1-03 |
| Studio HP: pilih stempel atau poin | CRM1-04 |
| Tamu: Poin saya | CRM1-04 |
| Tamu: Poin saya | CRM1-07 |
| CRM HP: Kirim promo satu layar | CRM1-08 |
| CRM HP: Kirim promo satu layar | CRM1-09 |
| CRM HP: Daftar pelanggan | CRM1-10 |

Tautan hanya-lihat: `{{FIG:CRM}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «CRM»)

**Halaman «Email & WA»**

| Frame | Dipakai oleh |
| --- | --- |
| WhatsApp: teks baru per pesan dan gaya | CRM1-02 |
| OpenWA: kirim promo bertahap dan aman | CRM1-05 |
| Email & WA: referensi, arah desain, bahasa | CRM1-06 |
| Email: satu layout, warna brand merchant | CRM1-06 |
| Email di HP | CRM1-06 |
| Studio: edit isi pesan WA dan email | CRM1-06 |
| Studio HP: edit isi pesan | CRM1-06 |
| Email: satu layout, warna brand merchant | CRM1-08 |
| WhatsApp: teks baru per pesan dan gaya | CRM1-09 |

Tautan hanya-lihat: `{{FIG:Email & WA}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Email & WA»)

**Halaman «Fase 1»**

| Frame | Dipakai oleh |
| --- | --- |
| F1 Ringkasan harian WhatsApp | CRM1-12 |

Tautan hanya-lihat: `{{FIG:Fase 1}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Fase 1»)

## 8. Rincian per fitur

### CRM1-00. CRM dasar (Fase 0): member, poin, voucher, segmen, kampanye, kartu gosok

**Tujuan.** Modul CRM terpisah di app yang sama: pelanggan tamu, poin dan tingkat, voucher, segmen, kampanye, kartu gosok, feedback, laporan.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Fondasi di main |
| Progres kode | Selesai | ADR-019, 035, 044, 048; pesanan lunas masuk CRM lewat `crm-cron`. |
| Unit test | Ada | `crm-core`, `crm-cron`, `crm-earning-gate`, `crm-points-reward`, `crm-member-report`, `crm-win-campaigns`, `guest-loyalty`, `guest-crm-payments`, `loyalty-*` |
| Automation / E2E | Sebagian | `e2e/order-to-crm.spec.ts`: pesanan tamu menjadi member dengan 6 poin; pesanan dibatalkan tidak memberi poin; nomor format lain menuju member yang sama. |
| QA manual | Sebagian | ORD-10 (5 lulus, 8 tidak teruji), STU-16 (10 lulus, 1 gagal #504, 14 tidak teruji) |
| Desain (Figcraft) | Sebagian | Desain lama pra-#400; diganti oleh papan CRM di bawah. |
| Deploy dan uji prod | Sebagian | Di prod; Nostro Cafe belum diluncurkan. |
| Dokumen | Selesai | `/mnt/project-files/servana-crm/01-fitur-crm-dan-fase-ordering.md` |

**Keputusan dan aturan produk**

- Tamu tidak butuh akun; poin lewat nomor HP. Test order tidak masuk CRM (ADR-058).

**Langkah berikutnya**

- Tidak ada; perubahan lewat kartu di bawah.

**Pemilik.** PM CRM.

### CRM1-01. CRM sederhana, 5 tab (#400, tahap 1)

**Tujuan.** Studio CRM bisa dipakai orang yang tidak paham CRM; setiap tugas paling banyak 5 klik: Ringkasan, Daftar pelanggan, Poin & hadiah, Kirim pesan, Penilaian tamu.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main dan lulus uji persona ulang di prod |
| Progres kode | Selesai | Issue #400 (ADR-069); lanjutan #559, #593, #604, #633 (#558 hadiah kopi 2 ketukan), #643. |
| Unit test | Ada | `crm-tabs`, `crm-starter`, `crm-quick-promo`, `crm-promo-screen`, `crm-vocabulary`, `crm-persona-fixes`, `crm-program-form`, `crm-empty-card-dom` |
| Automation / E2E | Belum | Uji klik oleh PM CRM dan QA (manual), belum otomatis. |
| QA manual | Selesai | STU-16b: 15 lulus, 4 gagal (diperbaiki lewat #559, #593, #604), 4 butuh pengguna, 11 tidak teruji; uji persona 400 dan 544 ulang di `/mnt/project-files/servana-crm/uji-persona/`; `laporan/uji-559-prod`, `uji-593-prod`, `uji-604-prod`, uji klik #633 lulus. |
| Desain (Figcraft) | Selesai | «CRM» / CRM HP: Ringkasan + saran siap kirim; «CRM» / CRM HP: Daftar pelanggan; «CRM» / CRM HP: Detail pelanggan + beri voucher (3 klik); «CRM» / CRM HP: Poin & hadiah, paket awal (1 klik); «CRM» / CRM HP: Kirim pesan + "Mau kirim apa?"; «CRM» / CRM HP: Kirim promo satu layar (4 klik); «CRM» / CRM HP: Penilaian tamu; «CRM» / Menu HP: Saran tambahan (pindahan Rekomendasi); «CRM» / CRM desktop: Ringkasan + saran siap kirim; «CRM» / CRM desktop: Daftar pelanggan + detail; «CRM» / CRM desktop: Kirim promo satu layar; «CRM» / CRM desktop: Poin & hadiah, paket awal |
| Deploy dan uji prod | Selesai | Terdeploy; uji prod lulus kecuali target klik yang diperbaiki #633. |
| Dokumen | Selesai | `/mnt/project-files/servana-crm/02-ui-crm-mudah.md`, `docs/plans/2026-10-19-400-crm-mudah.md`, `docs/manual/crm/akses.md` |

**Keputusan dan aturan produk**

- Paling banyak 1 promo per pelanggan per 7 hari lintas kanal (bisa diubah 7 sampai 90 hari, tidak ada tanpa batas); ulang tahun dikecualikan.
- "Lama tidak datang" = pernah pesan, tidak datang 30 hari, kunjungan terakhir dalam 180 hari.
- Status jujur: tidak pernah "Terkirim" bila 0 terkirim. "Kirim lagi" selalu membuka layar promo dulu.
- Hadiah paket awal: item yang tampil di menu merchant sendiri.

**Risiko**

- Istilah CRM yang tidak dipahami awam: ikuti tabel kosakata `crm-vocabulary`.

**Langkah berikutnya**

- Uji klik ulang PM CRM untuk #633 dan #643 bila belum tercatat.

**Pemilik.** PM CRM.

### CRM1-02. Struk digital WhatsApp (#402, tahap 2A)

**Tujuan.** Struk pesanan dikirim ke WhatsApp tamu dari Order dan Counter, dengan link pendek ke halaman struk.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Server selesai; layar Counter Android (#603) selesai |
| Progres kode | Selesai | #592 (inti), #634 (bill meja), #698 (token salah 404), #694 (link pendek `/order/<slug>/s/<kode>`, migrasi 0106, ADR-085); #733 (jawaban penolakan struk di Counter, #603 ditutup). |
| Unit test | Ada | `wa-receipts`, `wa-receipts-flow`, `counter-wa-receipt`, `checkout-wa-receipt-dom`, `checkout-wa-receipt-page`, `short-links`, `short-link-page`, `receipt-not-found-page`, `receipt-template` |
| Automation / E2E | Belum | - |
| QA manual | Selesai | `uji-592-prod.md`, `uji-prod-694-693.md` (A1 lulus; isi pesan WA tidak terlihat di Studio sehingga tautan di WA belum teruji) |
| Desain (Figcraft) | Selesai | «CRM» / Counter: kirim struk WA + catat poin (2 ketukan); «CRM» / Tamu: halaman struk pesanan Counter (link acak); «Email & WA» / WhatsApp: teks baru per pesan dan gaya |
| Deploy dan uji prod | Sebagian | Lulus di prod; uji tautan pendek dari WhatsApp nyata ke nomor uji owner belum tercatat. |
| Dokumen | Selesai | ADR-071 (amandemen), ADR-085, `docs/plans/2026-10-29-690-short-links.md` |

**Keputusan dan aturan produk**

- Struk dikirim sesudah pesanan lunas ke nomor pesanan saja; tanpa promo, voucher, atau saldo poin; token acak panjang; nomor HP disamarkan.
- Tautan lama tetap berfungsi; kode salah masuk halaman "Tautan ini tidak bisa dibuka" dan tebakan dibatasi per IP.

**Risiko**

- Counter Android harus mengganti teks `table_bill`.

**Langkah berikutnya**

- Uji tautan pendek dari WhatsApp nyata (ke nomor uji owner).

**Pemilik.** PM CRM; QA.

### CRM1-03. Kasir mencari pelanggan dan menukar poin atau voucher (#403, tahap 2B)

**Tujuan.** Kasir mencari pelanggan; melihat saldo dan menukar butuh bukti nomor (kode WA atau QR member berganti tiap 60 detik).

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | #607 (inti, ADR-077), #610 (nomor menempel di pesanan, migrasi 0098 dan 0099), #652 (panel Pelanggan bill meja, ADR-081, migrasi 0103), #750 (riwayat nomor). |
| Unit test | Ada | `counter-member`, `counter-member-panel-dom`, `counter-bill-member`, `crm-bill-earning`, `crm-bill-visits`, `counter-number-history-623`, `pos-screen-lookup-number-dom`, `pay-sheet-lookup-number-dom`, `loyalty-member-qr-dom` |
| Automation / E2E | Belum | - |
| QA manual | Selesai | `uji-607-prod`, `uji-609-prod` (16 lulus, 1 minor #627), `uji-prod-652` (bill meja: satu poin dan satu voucher per bill), `smoke-610` |
| Desain (Figcraft) | Selesai | «CRM» / Counter: cari pelanggan, verifikasi, tukar (5 ketukan); «CRM» / Tamu: Poin saya (QR member, kartu stempel) |
| Deploy dan uji prod | Sebagian | Lulus kecuali #610 yang menunggu kode pasang Counter dari owner. |
| Dokumen | Selesai | ADR-064, 077, 081 |

**Keputusan dan aturan produk**

- Nomor yang sudah terbukti tidak bisa diganti lewat Cari tanpa bukti dari nomor baru.
- Penukaran ke-3 atau lebih pada nomor yang sama dalam satu shift ditandai anomali, tidak diblokir.
- Bill meja satu pembayaran: satu nomor, satu stempel, satu voucher.

**Risiko**

- Pesanan sebelum migrasi 0099 yang diverifikasi kode di kasir tetap NULL.

**Langkah berikutnya**

- Uji prod #610 saat kode pasang Counter tersedia.

**Pemilik.** PM CRM; QA.

### CRM1-04. Kartu stempel digital (#405, tahap 3)

**Tujuan.** Beli X gratis 1 sebagai mode program poin, bawaan untuk kafe, minuman, dan bakery.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | #557, #574 (ADR-075); issue #405 sudah ditutup. |
| Unit test | Ada | `crm-stamps`, `crm-stamp-studio`, `crm-stamp-sort`, `crm-stamp-wording`, `crm-live-stamps`, `guest-stamp-card` |
| Automation / E2E | Belum | - |
| QA manual | Selesai | `uji-557-565-prod`, `uji-574-576-581-prod`; STU-16c T-25..31, T-34 |
| Desain (Figcraft) | Selesai | «CRM» / Studio HP: pilih stempel atau poin (≤3 klik); «CRM» / Tamu: Poin saya (QR member, kartu stempel) |
| Deploy dan uji prod | Selesai | Terdeploy dan teruji. |
| Dokumen | Selesai | ADR-075, `docs/plans/2026-10-20-405-stamp-card.md` |

**Keputusan dan aturan produk**

- Stempel 3 sampai 20 (bawaan 9), minimal belanja Rp0 sampai Rp10.000.000 (bawaan Rp15.000).
- Mode dikunci begitu ada pelanggan memegang poin atau stempel.
- Refund penuh menarik stempel; refund sebagian bila sisa di bawah minimal; saldo tidak pernah minus.

**Langkah berikutnya**

- Tidak ada.

**Pemilik.** PM CRM.

### CRM1-05. WhatsApp lewat OpenWA dan pengaman anti-blokir

**Tujuan.** OpenWA satu-satunya penyedia WhatsApp, dengan pengaman supaya nomor tidak diblokir.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main; dikembangkan lanjut di CRM2-01 dan CRM2-02 |
| Progres kode | Selesai | #576, #581, #591 (ADR-071, 073); kode Qontak dan Meta dihapus. |
| Unit test | Ada | `openwa`, `openwa-inbound`, `wa-guard`, `wa-guard-dispatch`, `wa-guard-majors`, `wa-stop-reply`, `whatsapp-inbound`, `testcase-625-stop-semua` |
| Automation / E2E | Belum | - |
| QA manual | Selesai | `uji-574-576-581-prod`, `uji-591-prod` |
| Desain (Figcraft) | Selesai | «Email & WA» / OpenWA: kirim promo bertahap dan aman |
| Deploy dan uji prod | Selesai | Hidup; pengirim Servana +62 878-9774-7283. Uji WA sungguhan hanya ke nomor uji owner 087832132821. |
| Dokumen | Selesai | ADR-071, 073, `/mnt/project-files/servana-crm/04-openwa-saja.md` |

**Keputusan dan aturan produk**

- Kirim bertahap: jeda acak 30 sampai 90 detik, 200 per hari per nomor dengan pemanasan, 09.00 sampai 20.00. Berhenti sendiri bila gagal di atas 5 persen; dijeda dua kali sehari berarti berhenti sampai besok.
- Setiap promo diakhiri "Balas BERHENTI..."; BERHENTI atau STOP mencabut izin promo.
- Promo tertahan karena WA mati lebih dari 24 jam menjadi "Kedaluwarsa, tidak dikirim".

**Risiko**

- OpenWA tidak resmi; risiko blokir nomor.
- Issue #580 (promo terkirim setelah voucher kedaluwarsa) ditutup; kasus uji #762 merged.

**Pertanyaan terbuka**

- Dua nomor WA (OTP dan promo) sebagai saran, tidak memblokir.

**Langkah berikutnya**

- Lihat CRM2-02.

**Pemilik.** PM CRM; INTEGRASI.

### CRM1-06. Email profesional: unsubscribe, suppression, template (#535, #539, #540, #605)

**Tujuan.** Email bermerek dengan berhenti satu klik, daftar tolak dari Resend, footer pengirim, dan "Kirim tes".

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Sebagian | Kode selesai; uji email nyata boleh dijalankan sejak 3 Nov 21:28 UTC |
| Progres kode | Selesai | #546, #555, #565, #594 (ADR-076). Halaman berhenti (#916): kalimat hasil "Sudah berhenti..." (beda dari "sudah berhenti sejak awal"), tombol "Salah tekan? Aktifkan lagi" dan tautan Poin saya bila tidak ada undo; tanpa alamat email. |
| Unit test | Ada | `crm-email-*`, `crm-unsubscribe*`, `crm-resend-webhook`, `crm-suppressed-reasons`, `email-address` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | `uji-555-prod` lulus dengan catatan (draf hilang saat reload #583); `uji-594-prod`; `uji-email-prod` |
| Desain (Figcraft) | Selesai | «Email & WA» / Email & WA: referensi, arah desain, bahasa; «Email & WA» / Email: satu layout, warna brand merchant; «Email & WA» / Email di HP (lebar 390); «Email & WA» / Studio: edit isi pesan WA dan email; «Email & WA» / Studio HP: edit isi pesan |
| Deploy dan uji prod | Sebagian | Kuota Resend habis dan pulih tanggal 4; **email uji boleh sejak 3 Nov 2026 21:28 UTC (keputusan owner)**; penerima uji jamalbhr@gmail.com saja. |
| Dokumen | Selesai | ADR-076 |

**Keputusan dan aturan produk**

- Subjek email promo tidak menyebut hadiah, diskon, atau "gratis".

**Risiko**

- Domain jamalullail.id memakai kuota bersama.

**Langkah berikutnya**

- Sejak 3 Nov 21:28 UTC: jalankan uji email tertunda (#736 dua kanal dan tag Kanal).

**Pemilik.** QA; PM CRM.

### CRM1-07. Izin email dengan double opt-in di Poin saya (#630 bagian a)

**Tujuan.** Tamu mengisi email dan izin promo email terpisah dari WhatsApp; harus dikonfirmasi lewat tautan.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | #649 (migrasi 0101 dan 0102, ADR-080). |
| Unit test | Ada | `crm-email-optin`, `loyalty-email-dom` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | `smoke-649`; uji prod menunggu `CRM_UNSUBSCRIBE_SECRET` (sudah dipasang 29 Okt, #682) |
| Desain (Figcraft) | Selesai | «CRM» / Tamu: Poin saya (QR member, kartu stempel) |
| Deploy dan uji prod | Sebagian | Kolom email butuh `CRM_UNSUBSCRIBE_SECRET`; tautan berlaku sekali dan 48 jam. |
| Dokumen | Selesai | ADR-080 |

**Keputusan dan aturan produk**

- Kotak izin email tidak tercentang dari awal. Checkout tidak meminta email.

**Langkah berikutnya**

- Uji prod email konfirmasi: boleh sejak 3 Nov 21:28 UTC.

**Pemilik.** PM CRM.

### CRM1-08. Promo lewat email dan jeda otomatis (#605, #674, #676)

**Tujuan.** Kirim promo lewat email hanya ke alamat terkonfirmasi, dijeda sendiri bila bounce atau komplain tinggi.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | #673, #675, #680 (migrasi 0104), #678 (ADR-082, 083). |
| Unit test | Ada | `crm-email-promo`, `crm-email-promo-dom`, `crm-email-pause`, `crm-email-dispatch`, `crm-fill-message` |
| Automation / E2E | Belum | - |
| QA manual | Selesai | Uji klik prod 29 Okt: promo email 3 klik, subjek terlarang ditolak; `smoke-673`, `smoke-675`, `smoke-680` |
| Desain (Figcraft) | Selesai | «CRM» / CRM HP: Kirim promo satu layar (4 klik); «Email & WA» / Email: satu layout, warna brand merchant |
| Deploy dan uji prod | Sebagian | Email nyata ke tamu terkonfirmasi belum terbukti; uji boleh jalan sejak 3 Nov 21:28 UTC. |
| Dokumen | Selesai | ADR-082, 083 |

**Keputusan dan aturan produk**

- Jam kirim 09.00 sampai 20.00; batas harian 200 dan jeda anti-blokir hanya WA.
- Layar menyebut "N pelanggan punya email tapi belum dikonfirmasi, tidak dikirimi"; tidak ada email massal "tolong konfirmasi".

**Langkah berikutnya**

- Uji email: boleh sejak 3 Nov 21:28 UTC.

**Pemilik.** PM CRM.

### CRM1-09. Pesan otomatis lewat email dan kanal ganda (#540)

**Tujuan.** Pesan otomatis bisa WhatsApp, Email, atau "WhatsApp, lalu email"; kirim promo "WhatsApp dan email" dalam satu kiriman.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | #685 (migrasi 0105, ADR-084), #736 (migrasi 0111, ADR-088), #693 perapian. Sisa di CRM2-08. |
| Unit test | Ada | `crm-automation-email`, `crm-automation-switch(es)`, `crm-promo-both-channels`, `crm-promo-both-dom` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | `uji-prod-685` (saklar 1 ketukan lulus; email ke tamu tanpa izin WA terblokir), `uji-prod-736`, `smoke-736`. Pending: #736 dua kanal email dan Kanal tag (boleh sejak 3 Nov 21:28 UTC). |
| Desain (Figcraft) | Selesai | «CRM» / CRM HP: Kirim promo satu layar (4 klik); «Email & WA» / WhatsApp: teks baru per pesan dan gaya |
| Deploy dan uji prod | Sebagian | Pengiriman email nyata boleh diuji sejak 3 Nov 21:28 UTC. |
| Dokumen | Selesai | ADR-084, 088 |

**Keputusan dan aturan produk**

- Bawaan "WhatsApp, lalu email" hanya untuk merchant baru.

**Langkah berikutnya**

- Uji email boleh sejak 3 Nov 21:28 UTC; sisa kerja di CRM2-08.

**Pemilik.** PM CRM.

### CRM1-10. Pelanggan uji di Studio (#639)

**Tujuan.** Owner menambah pelanggan uji supaya bisa menguji pesan sungguhan tanpa mencemari angka CRM.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | #640 (migrasi 0100, ADR-079). |
| Unit test | Ada | `crm-test-customers`, `crm-test-customers-dom` |
| Automation / E2E | Belum | - |
| QA manual | Selesai | `smoke-640`; prod lulus di #693 |
| Desain (Figcraft) | Sebagian | «CRM» / CRM HP: Daftar pelanggan |
| Deploy dan uji prod | Selesai | - |
| Dokumen | Selesai | ADR-079 |

**Keputusan dan aturan produk**

- Hanya Owner yang menambah; tidak masuk angka CRM; pesan hanya ke nomor atau email di daftar uji. Salinan promo ke pelanggan uji tidak dihitung di "Terkirim".

**Langkah berikutnya**

- Tidak ada.

**Pemilik.** PM CRM.

### CRM1-11. Peran dan privasi CRM (#550)

**Tujuan.** Manajer toko hanya melihat cabangnya dengan HP dan email disamarkan; ekspor pelanggan hanya Owner.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | #550 dan perbaikan #609; lanjut #709 meluruskan wewenang Manajer. |
| Unit test | Ada | `crm-contact-access`, `crm-starter-readonly-dom`, `loyalty-privacy-guard` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-16b T-39 lulus di build lokal 28 Okt; QA T-STU-16b-39 prod belum tercatat |
| Desain (Figcraft) | N/A | - |
| Deploy dan uji prod | Sebagian | - |
| Dokumen | Selesai | UU PDP; ROADMAP bagian 10 |

**Keputusan dan aturan produk**

- Peran `crm.read` saja: server menyamarkan HP dan email; cari nomor lengkap tetap bisa, hasil disamarkan.

**Langkah berikutnya**

- Uji prod T-STU-16b-39.

**Pemilik.** PM CRM; QA.

### CRM1-12. Ringkasan harian ke WhatsApp owner (A13) dan kolom HP staf (#612)

**Tujuan.** Owner menerima ringkasan harian lewat WhatsApp; kolom HP staf opsional untuk anomali.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Sebagian | Kode selesai; uji akhir owner belum tercatat |
| Progres kode | Selesai | Fase 1 #153 (ADR-054); #330 AKTIFKAN RINGKASAN; #612 selesai. |
| Unit test | Ada | `owner-summary*`, `staff-phone-612`, `summary` tests |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-14: 13 lulus |
| Desain (Figcraft) | Selesai | «Fase 1» / F1 Ringkasan harian WhatsApp |
| Deploy dan uji prod | Belum | Owner perlu menambah nomor uji sebagai penerima dan mengirim AKTIFKAN RINGKASAN ke nomor Servana. |
| Dokumen | Selesai | ADR-054 |

**Langkah berikutnya**

- Owner menyelesaikan uji akhir.

**Pemilik.** Owner; QA.

## 9. Risiko

| Risiko | Mitigasi |
| --- | --- |
| Pesan menjanjikan hadiah yang tidak ada | Teks tanpa hadiah ditutup "Kunjungi kami kapan saja"; subjek email tidak menyebut hadiah |
| Privasi nomor dan email (UU PDP) | Penyamaran untuk peran `crm.read`; ekspor hanya Owner; token struk acak panjang |
| Kuota Resend habis | Cek sisa kuota di dasbor sebelum uji; uji email boleh sejak 3 Nov 21:28 UTC |

## 10. Pertanyaan terbuka

| Pertanyaan | Siapa |
| --- | --- |
| Dua nomor WA (OTP dan promo), saran saja | Owner |
| Nilai poin beredar di laba rugi | Owner, PM CRM |
| Berbagi poin antar brand | Owner, PM CRM (sebelum Fase 3) |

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
