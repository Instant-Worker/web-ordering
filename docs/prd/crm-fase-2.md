# PRD Servana CRM, Fase 2: tahap 4 sampai 7

*Diperbarui 3 November 2026. Pemilik dokumen: PM (lihat tiap fitur). Dokumen ini dibaca dan diperbarui oleh manusia dan agent; ikuti bagian "Cara memperbarui".*

## 1. Ringkasan

CRM tahap 4 sampai 7 berjalan bersama Fase 2 ordering: ulasan Google, promo email dan kanal ganda, CRM lewat WhatsApp, dan satu profil lintas kanal. Bagian a (#761) sudah merge 3 Nov 2026 (`d84210bc`). #769 (`0346a641`), #765 (`92815fd0`), dan #779 (dokumen riset, `3d4e0bd0`) sudah merge 3 Nov 2026. #790 (`2a40fff1`) sudah merge 3 Nov 2026; #768 (`51f47b73`), #778 (`66a79da5`), #813 (`f430ae42`), #815 (`e31577af`), dan #832 (`3bdda6d6`) sudah merge 4 Nov 2026. #831 (`22aa26f6`, layar Counter), #835 (`61b89014`, rincian struk email), dan #844 (`5fcb80b9`, YA tanpa struk dan baris STEMPEL) sudah merge 4 Nov 2026. #838 (struk email asli, `c35dc099`, migrasi 0127) merged 5 Nov 2026, disusul #848 (`eabaf766`, contoh struk dan pemeriksaan jumlah struk) dan #852 (`39ab12be`, YA hanya menghitung struk terkirim). #856 (`b80164e8`, anggaran email dihitung ulang dari basis data) dan #859 (`9794af1c`, tes struk queued) merged 5 Nov 2026. Status tiap PR tercatat sebagai fakta (terbuka atau merge, nomor commit) dan bukan label GitHub, karena label berubah beberapa kali sehari. PR rekonsiliasi #758 ada di PRD ordering. Uji email nyata boleh sejak 3 Nov 2026 21:28 UTC (keputusan owner); WhatsApp nyata hanya ke nomor uji owner.

## 2. Tujuan dan hasil yang diukur

Tamu bisa mengecek poin dan menukar hadiah lewat WhatsApp, merchant mendapat ulasan Google tanpa melanggar kebijakan, dan semua pesan keluar melewati satu pintu dengan pengaman anti-blokir.

| Metrik | Cara ukur |
| --- | --- |
| Order WhatsApp dan CRM lewat WA tidak memicu blokir nomor | Tingkat gagal kirim dan jeda otomatis |
| Ajakan ulasan terkirim per bulan | Kartu "Ulasan Google" di Penilaian tamu |
| Tamu yang menukar hadiah lewat WhatsApp | Tabel `crm_wa_redeem_codes` (setelah bagian d) |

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

- CRM lewat WhatsApp (POIN, STEMPEL, VOUCHER, TUKAR, YA, BANTUAN, BERHENTI).
- Saluran WhatsApp per merchant dan `chooseSender`.
- Ajakan ulasan Google Langkah 1; riset Langkah 2.
- Sisa promo email dan kanal ganda, undangan staf lewat email.

**Tidak termasuk**

- Referral, membership berbayar, gift card, saldo (minat di bawah 10 sampai 16 persen, saldo butuh izin BI).
- Memakai poin atau voucher lewat pesanan WhatsApp.
- Berbagi poin antar brand atau waralaba (Fase 3, butuh keputusan owner).

## 5. Keputusan yang berlaku

| Tanggal | Keputusan | Dari |
| --- | --- | --- |
| 3 Nov | Pesan masuk dari sebuah nomor tidak membuktikan pengirim; POIN, STEMPEL, VOUCHER, TUKAR tetap jalan dengan balasan hanya ke nomor yang sama (ADR-091). | PM CRM dan PM ordering |
| 3 Nov | Nomor merchant terputus: semua pesan keluar termasuk promo lewat nomor Servana; kuota 200 per hari dibagi bergiliran antar toko dan tetap 200. | Owner |
| 3 Nov | BERHENTI di nomor Servana mencabut izin promo dari semua toko dalam 30 hari. | Owner |
| 3 Nov | Ajakan ulasan: semua tamu yang menilai (bukan hanya 4 sampai 5); pilihan 4 sampai 5 tetap ada dengan peringatan. | Owner |
| 3 Nov | Merchant memindai QR sendiri di Studio untuk menyambungkan nomor; kuota AI 5.000 per bulan. | Owner |
| 3 Nov | Rekonsiliasi hanya QRIS lewat Midtrans; payment gateway belum disetujui sehingga bagian PG diparkir. | Owner |
| 21 Okt | WhatsApp hanya lewat OpenWA; kode Qontak dan Meta dihapus. | Owner |
| 3 Nov | Uji email boleh jalan sejak 21:28 UTC (menggantikan 5 Nov 09:00 WIB); penerima uji jamalbhr@gmail.com, WhatsApp 087832132821. | Owner |

## 6. Matriks progres per fitur

Kosakata status (dipakai di semua sel): **Selesai** (di main dan terbukti), **Ada** (artefak ada di main), **Ada di PR** (ada tetapi PR belum merge), **Sebagian**, **Berjalan** (sedang dikerjakan), **Belum**, **Ditunda** (sengaja diparkir, ada syaratnya), **N/A**. Jangan menulis status tanpa bukti: nomor PR, nama berkas tes, atau nama laporan QA.

| ID | Fitur | Status | Kode | Unit | E2E | QA | Desain | Prod |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CRM2-01 | CRM lewat WhatsApp, bagian a: saluran WhatsApp dan pengaman pesan masuk | Selesai | Selesai | Ada | Belum | Sebagian | N/A | Belum |
| CRM2-02 | CRM lewat WhatsApp, bagian b: `chooseSender` dan pengalihan semua titik kirim | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Belum |
| CRM2-03 | CRM lewat WhatsApp, bagian c: kata kunci baca (POIN, STEMPEL, VOUCHER, BANTUAN) dan saklar | Selesai | Selesai | Ada | Belum | Belum | Selesai | Belum |
| CRM2-04 | CRM lewat WhatsApp, bagian d: TUKAR, kode tukar, dan pemakaian di Counter | Berjalan | Sebagian | Ada | Belum | Belum | Selesai | Belum |
| CRM2-05 | CRM lewat WhatsApp, bagian e: balasan YA dan baris di struk | Selesai | Selesai | Ada | Belum | Belum | Selesai | Belum |
| CRM2-06 | Ajakan ulasan Google Maps, Langkah 1 (#406) | Selesai | Selesai | Ada | Belum | Belum | Selesai | Belum |
| CRM2-07 | Ulasan Google, Langkah 2: tampil dan balas di Penilaian tamu (#746) | Ditunda | Belum | Belum | Belum | Belum | Sebagian | Belum |
| CRM2-08 | "WhatsApp dan email" di saran harian dan form kampanye (#737, #756) | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Belum |
| CRM2-09 | Undangan staf lewat email (#630 bagian c) | Selesai | Selesai | Ada | Belum | Sebagian | Sebagian | Belum |
| CRM2-10 | Penghapusan data pelanggan: penanda hapus dan nomor mentah di pesanan (#748, #754) | Belum | Belum | Belum | Belum | Belum | N/A | Belum |
| CRM2-11 | Satu profil semua kanal (tahap 7, C9) | Belum | Belum | Belum | Belum | Belum | Belum | Belum |
| CRM2-12 | WhatsApp Business API resmi di belakang `MessageSender` (WABA-01, #1317) | Sebagian | Ada di PR | Ada di PR | Belum | Belum | N/A | Belum |

## 7. Desain di Figcraft

Semua desain aktif ada di Figcraft: https://figcraft.instantserver.dev/ (menu File > Join live session, tempel tautan halaman). Satu file per halaman kanvas; tiap papan adalah satu frame bernama "Judul papan". Tautan hanya-lihat per halaman memuat token, jadi **tidak ditulis di repo**: lihat `/mnt/project-files/servana-design/figcraft-tautan.md` atau salinan PRD ini di `/mnt/project-files/servana-prd/prd/`, yang memuat tautan lengkap. Kanvas Claude lama (arsip, tetap ada sampai owner setuju) memuat papan yang sama.

**Halaman «Fase 2»**

| Frame | Dipakai oleh |
| --- | --- |
| Studio HP: label "dikirim lewat nomor Servana" saat nomor toko terputus | CRM2-02 |
| WhatsApp tamu: cek poin dan voucher | CRM2-03 |
| WhatsApp tamu: kata tak dikenal, batas, saklar mati, diabaikan | CRM2-03 |
| Studio HP: saklar "Balas pesan tamu" dan angka di Ringkasan | CRM2-03 |
| WhatsApp tamu: tukar hadiah, YA, BANTUAN | CRM2-04 |
| WhatsApp tamu: voucher, tukar lanjutan, kasus khusus | CRM2-04 |
| Counter: cari nomor HP, lihat kode tukar aktif, pakai | CRM2-04 |
| WhatsApp tamu: tukar hadiah, YA, BANTUAN | CRM2-05 |
| Studio HP: Penilaian tamu, kartu Ulasan Google dan kolom Ajakan ulasan | CRM2-06 |
| Studio desktop: Penilaian tamu dengan Ulasan Google dan Ajakan ulasan | CRM2-06 |
| Studio HP: tamu minta staf | CRM2-09 |

Tautan hanya-lihat: `{{FIG:Fase 2}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Fase 2»)

**Halaman «Email & WA»**

| Frame | Dipakai oleh |
| --- | --- |
| OpenWA: kirim promo bertahap dan aman | CRM2-02 |
| Email: satu layout, warna brand merchant | CRM2-08 |

Tautan hanya-lihat: `{{FIG:Email & WA}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Email & WA»)

**Halaman «CRM»**

| Frame | Dipakai oleh |
| --- | --- |
| RANCANGAN LANGKAH 2, BELUM DIBANGUN: ulasan Google + draf balasan AI | CRM2-07 |
| CRM HP: Kirim promo satu layar | CRM2-08 |
| CRM HP: Ringkasan + saran siap kirim | CRM2-08 |

Tautan hanya-lihat: `{{FIG:CRM}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «CRM»)

## 8. Rincian per fitur

### CRM2-01. CRM lewat WhatsApp, bagian a: saluran WhatsApp dan pengaman pesan masuk

**Tujuan.** Pesan masuk OpenWA masuk lewat satu router yang aman: saluran per sesi, umur maksimal 5 menit, dedupe, jatah laju, BERHENTI hanya berlaku di saluran yang benar.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Bagian a merged 3 Nov 2026 |
| Progres kode | Selesai | PR #761 (Refs #745) merged 3 Nov 14:01 UTC, merge commit `d84210bc`: tabel `whatsapp_channels`, `resolveChannel`, router `inbound/router.ts`, `wa-stop.ts`; migrasi 0114 dan 0115; ADR-091. Rencana #760 merged (`fbd8f83b`). |
| Unit test | Ada | `tests/whatsapp-router.test.ts` (17 tes) di main; suite penuh 3.941 lulus saat PR dibuka; guard dirusak dan terbukti gagal. |
| Automation / E2E | Belum | Tidak ada. Webhook diuji lewat HMAC sintetis, bukan OpenWA nyata. |
| QA manual | Sebagian | Smoke #761 (`/mnt/project-files/servana-qa/laporan/smoke-761.md`): 177 dari 177 pemeriksaan lulus. Batas bukti: fixture OpenWA asli (grup, `session.status`, LID) belum ada; bentuk itu sintetis (asumsi A1, A2, A4, A5 ADR-091); kriteria 10 belum terbukti. STU-19: 64 kasus. |
| Desain (Figcraft) | N/A | Tanpa UI baru. |
| Deploy dan uji prod | Belum | Sudah di main; deploy dan uji prod belum tercatat. |
| Dokumen | Selesai | `docs/plans/2026-11-03-fase2-crm-wa.md`, ADR-091 (di main), `/mnt/project-files/servana-crm/06-spesifikasi-fase2-crm.md` |

**Keputusan dan aturan produk**

- Pesan masuk dari sebuah nomor **tidak** membuktikan pengirim (ADR-091, PM ordering dan PM CRM 3 Nov): CRM lewat WA hanya membaca dan membuat kode tukar; poin dipotong hanya saat kode dipakai di Counter.
- BERHENTI/AKTIFKAN di saluran milik merchant hanya berlaku untuk merchant itu. Di nomor Servana bersama BERHENTI mencabut izin promo dari semua toko dalam 30 hari (owner).

**Risiko**

- Menyentuh jalur BERHENTI dan izin tamu.
- `docs/DECISIONS.md` bentrok dengan PR lain; selesaikan dengan merge main.

**Pertanyaan terbuka**

- Fixture asli OpenWA dari Hermes (#168).

**Langkah berikutnya**

- QA uji prod setelah deploy; fixture asli OpenWA dari Hermes. Bagian b (#769) sudah merge.

**Pemilik.** Engineering; PM CRM.

### CRM2-02. CRM lewat WhatsApp, bagian b: `chooseSender` dan pengalihan semua titik kirim

**Tujuan.** Satu pintu keluar untuk semua pesan WhatsApp: nomor merchant bila tersambung, kalau tidak nomor Servana, dengan penjaga anti-blokir per nomor.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Merged 3 Nov 2026 (`0346a641`); smoke QA lulus; tinggal uji prod QA |
| Progres kode | Selesai | PR #769 (Refs #745), merged 3 Nov 2026 (`0346a641`): `src/server/whatsapp/choose-sender.ts`, giliran promo per nomor, antrean bergiliran per merchant, `crm_messages.channel_id`, migrasi 0117 dan 0118. Issue #775 (hapus constraint dedupe lama setelah #769 terdeploy): migrasi 0135 `DROP CONSTRAINT IF EXISTS`, disetujui owner lewat kartu 5 Nov 2026 (PR menyusul nomornya di ROADMAP). |
| Unit test | Ada | `tests/wa-choose-sender.test.ts` (19 tes, PostgreSQL nyata), tambahan di `whatsapp-router.test.ts`, pemindai "satu pintu" (daftar `EMAIL_ONLY` dilengkapi #793, `3f37a534`); suite penuh lulus saat merge. |
| Automation / E2E | Belum | Tidak ada. |
| QA manual | Sebagian | Smoke #769 lulus tanpa temuan Kritis atau Tinggi; dua temuan rendah di #787 (T1 diperbaiki: status antrean menyebut nomor pengirim, `promoSenderReady`; T2 menunggu #775, perubahan DB produksi butuh kartu owner). STU-19 menunggu. |
| Desain (Figcraft) | Selesai | «Fase 2» / Studio HP: label "dikirim lewat nomor Servana" saat nomor toko terputus; «Email & WA» / OpenWA: kirim promo bertahap dan aman |
| Deploy dan uji prod | Belum | Sudah di main; deploy dan uji prod belum tercatat. #775 menunggu #769 terdeploy. |
| Dokumen | Sebagian | ADR-091 di main; catatan bagian b ada di ADR-091 (#769 sudah merge). Rencana #760 |

**Keputusan dan aturan produk**

- Nomor merchant terputus: semua pesan keluar termasuk promo lewat nomor Servana, tidak ditahan; label "Sementara dikirim lewat nomor Servana" di Studio (owner 3 Nov).
- Email struk (#834): selain satu kalimat, email memuat item, jumlah, harga, subtotal, diskon, biaya, total, nomor pesanan dan cabang, tombol "Lihat struk", dan tautan teks cadangan; HTML berbahasa Indonesia (lang="id"). Struk tanpa nomor, total, atau tautan ditolak. Saat ini struk asli hanya terkirim lewat WhatsApp (pendek, dengan tautan); isi detail ini dipakai email tes dan pratinjau editor, dan siap dipakai jalur email asli bila ada.
- Struk email sungguhan (rencana `docs/plans/2026-11-04-struk-email-asli.md`): email transaksional di belakang struk WhatsApp, hanya ke email terkonfirmasi, tanpa pelanggan uji, satu per pesanan atau per bill meja (semua pesanan), tanpa baris promo dan tanpa List-Unsubscribe. Dua saklar: env `EMAIL_RECEIPTS=on` sebagai saklar induk (mati bawaan; mati berarti tidak ada merchant yang mengirim) dan "Kirim struk lewat email" per merchant di Studio (`merchant_settings.email_receipts_enabled`, bawaan hidup, migrasi 0141, issue #923). Ambang 5 Nov 2026 09.00 WIB sudah lewat dan dihapus dari kode (6 Nov 2026). Anggaran email harian bersama seluruh platform (`EMAIL_DAILY_LIMIT` 100, cadangan struk `EMAIL_RECEIPT_RESERVE` 30; struk didahulukan, promo hanya sisanya). Syarat sebelum dinyalakan: tinjauan desainer di lebar HP atas versi terakhir.
- Anti-blokir per nomor: 200 per hari dengan pemanasan 30, 100, 200; 09.00 sampai 20.00; jeda acak 30 sampai 90 detik; OTP, struk, dan pesan akun didahulukan dan tidak dihitung. Kuota Servana dibagi bergiliran per merchant.
- Jeda otomatis di nomor merchant menahan promo merchant itu; pesan transaksi tetap keluar.

**Risiko**

- Menyentuh `src/server/order/loyalty.ts` (satu baris panggilan, jalur berisiko).
- Penyegaran status saluran dari OpenWA belum ada; `activation.ts` masih membaca env.

**Langkah berikutnya**

- #769 sudah merge (3 Nov 2026, `0346a641`). Berikutnya bagian c (#790) dan #775 setelah #769 terdeploy.

**Pemilik.** Engineering.

### CRM2-03. CRM lewat WhatsApp, bagian c: kata kunci baca (POIN, STEMPEL, VOUCHER, BANTUAN) dan saklar

**Tujuan.** Tamu mengecek poin, stempel, dan voucher lewat WhatsApp; kata tak dikenal dibalas sekali per 24 jam dengan daftar kata kunci.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Bagian c merged lewat #790 (3 Nov 2026, `2a40fff1`); bagian b (#769), d (#813 dan #815, lihat CRM2-04), dan e (#832, lihat CRM2-05) sudah merge |
| Progres kode | Selesai | PR #790 (Refs #745 bagian c), merged (`2a40fff1`): migrasi 0119 (`whatsapp_chat_states`; `crm_programs.wa_replies_on`), `src/server/whatsapp/inbound/replies.ts`, `keywords.ts`, `settings.ts`, `wa-replies-actions.ts`, saklar `WaRepliesSwitch.tsx`. **Jalur auth dan poin: perlu persetujuan owner.** |
| Unit test | Ada | `wa-keyword-replies`, `wa-keyword-guest`, `wa-replies-switch-dom`, `wa-stop-reply`, `testcase-625-stop-semua`, tambahan di `whatsapp-router.test.ts`. Kriteria rencana yang dicakup dicek saat PR merge. |
| Automation / E2E | Belum | - |
| QA manual | Belum | STU-19: 64 kasus, belum dijalankan penuh. |
| Desain (Figcraft) | Selesai | «Fase 2» / WhatsApp tamu: cek poin dan voucher (POIN); «Fase 2» / WhatsApp tamu: kata tak dikenal, batas, saklar mati, diabaikan; «Fase 2» / Studio HP: saklar "Balas pesan tamu" dan angka di Ringkasan |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Rencana #760, `/mnt/project-files/servana-design/pesan/teks-balasan-wa.md`, `/mnt/project-files/servana-crm/fase2-jawaban-qa.md` |

**Keputusan dan aturan produk**

- Balasan hanya ke nomor yang sama; berisi nama depan, poin atau stempel, voucher aktif.
- Maksimal 6 pesan per menit per pengirim; keluarga BERHENTI dikecualikan dari batas.

**Risiko**

- Privasi: jangan bocorkan saldo ke nomor lain (tes penjaga privasi diperluas).

**Langkah berikutnya**

- #769 (bagian b) sudah merge; bagian ini boleh dimulai.

**Pemilik.** Engineering; PM CRM.

### CRM2-04. CRM lewat WhatsApp, bagian d: TUKAR, kode tukar, dan pemakaian di Counter

**Tujuan.** Tamu menukar hadiah lewat WhatsApp menjadi kode tukar yang dipakai kasir tanpa mengetik kode.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Sisi server merged: d1 lewat #813 (`f430ae42`) dan d2 lewat #815 (`e31577af`), 4 Nov 2026; layar kasir lewat #831 (`22aa26f6`, merged 4 Nov 2026); tinggal QA STU-19 dan uji prod |
| Progres kode | Sebagian | Migrasi 0120 sampai 0122 di main (`crm_wa_redeem_codes`, CHECK `counter_member_proofs.method`), 0124 (audit Counter); layar Counter lewat #831 (merged). **Jalur uang dan poin.** |
| Unit test | Belum | Kriteria 4 dan 5: LANJUT dua kali hasilkan satu kode, kode baru membatalkan lama, kedaluwarsa dan terpakai ditolak, poin berubah sekali saat dipakai. |
| Automation / E2E | Belum | - |
| QA manual | Belum | STU-19, menunggu kode. |
| Desain (Figcraft) | Selesai | «Fase 2» / WhatsApp tamu: tukar hadiah, YA, BANTUAN; «Fase 2» / WhatsApp tamu: voucher, tukar lanjutan, kasus khusus; «Fase 2» / Counter: cari nomor HP, lihat kode tukar aktif, pakai (tanpa mengetik kode) |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Rencana #760 |

**Keputusan dan aturan produk**

- Poin tidak berubah saat kode dibuat; berkurang sekali saat kode dipakai di Counter.

**Risiko**

- Saldo berubah di tengah jalan; idempotensi.

**Langkah berikutnya**

- Sesudah bagian c.

**Pemilik.** Engineering.

### CRM2-05. CRM lewat WhatsApp, bagian e: balasan YA dan baris di struk

**Tujuan.** Izin promo lewat balasan "YA" pada struk WhatsApp.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Merged lewat #832 (4 Nov 2026, `3bdda6d6`); tinggal QA STU-19 dan uji prod. Prod belum tentu menjalankannya: deploy tertahan runner, deploy sukses terakhir 3 Nov 2026 17:45 UTC |
| Progres kode | Selesai | PR #832 merged (`3bdda6d6`). Migrasi 0125 dan 0126: `crm_messages.consent_ask`, `crm_consents.channel_id` dan `message_id`, sumber `whatsapp_reply`, jenis tanya cabang. Baris di tiga jenis struk lewat satu pintu (`queueReceipts`). Penangan `handlers/consent.ts`. |
| Unit test | Ada | `tests/wa-consent-yes.test.ts`, `tests/wa-receipts-flow.test.ts`, `tests/wa-keyword-replies.test.ts`: YA mencatat izin dengan id struk dan saluran; dua struk dua merchant menanyakan cabang; salah nama dua kali diam; lewat 24 jam dibalas BANTUAN; YA sesudah BERHENTI tanpa struk baru diabaikan; saklar mati diam. |
| Automation / E2E | Belum | - |
| QA manual | Belum | STU-19. |
| Desain (Figcraft) | Selesai | «Fase 2» / WhatsApp tamu: tukar hadiah, YA, BANTUAN |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Rencana #760, ADR-091 |

**Keputusan dan aturan produk**

- Struk tidak memuat promo; ajakan izin hanya sebagai baris "Mau terima kabar dari {cabang}? Balas YA." sesuai keputusan PM, hanya untuk tamu tanpa izin promo, hanya bila nomor penerima adalah nomor tamu itu sendiri, dan hanya saat saklar "Balas pesan tamu" menyala.
- Baris cek di struk: "Balas POIN untuk cek poin." di mode poin, "Balas STEMPEL untuk cek stempel." di mode stempel (menggantikan, tidak pernah keduanya; baris YA tidak berubah). Teks dari PM CRM 4 Nov dan papan f2-wa-2-tukar.
- YA dari nomor yang belum pernah menerima struk: tidak mencatat izin, dibalas "Kata YA hanya berlaku setelah Kakak menerima struk dari kami." lalu daftar BANTUAN sesuai mode (tidak dihitung pertanyaan). YA lewat 24 jam memakai kalimat 24 jam.
- YA hanya berlaku 24 jam sejak struk, di saluran yang sama, untuk tepat satu merchant. Dua merchant: satu pertanyaan nama cabang; salah pertama ditanya sekali lagi, salah kedua diam.

**Catatan terbuka (dari bagian d2, belum dikerjakan)**

- "Kirim kode" untuk kode milik cabang lain tidak dibuat; keputusan koordinator, pertanyaan ke PM CRM.
- Baris "Voucher aktif: 1" di layar Counter menunggu desainer dan PM.
- Jatah rate limit ganda (satu hitungan di router, satu di perintah Counter) diterima; dicatat di ADR-091.

**Risiko**

- Dua merchant dengan struk berdekatan: jangan menebak (ditangani dengan tanya cabang).

**Langkah berikutnya**

- Review dan merge; QA manual STU-19 di nomor uji.

**Pemilik.** Engineering.

### CRM2-06. Ajakan ulasan Google Maps, Langkah 1 (#406)

**Tujuan.** Tamu yang menilai pesanan diajak mengulas di Google Maps lewat WhatsApp, melalui antrean pesan CRM yang sama (izin promo, batas 7 hari, jam 09.00 sampai 20.00).

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Merged lewat #778 (4 Nov 2026, `66a79da5`); tinggal QA smoke dan uji prod |
| Progres kode | Selesai | PR #778 (Closes #406), merged (`66a79da5`): migrasi 0128 (`crm_review_settings`, `crm_review_links`, `crm_review_invites`), `src/server/crm/review-invite.ts`, kartu Studio, ADR-094. Rencana `docs/plans/2026-11-03-ulasan-google.md`. |
| Unit test | Ada | `tests/crm-review-invite.test.ts` (PostgreSQL lokal, pengirim palsu; jumlah tes di PR); `telemetry`, `guest-feedback`, `form-fields`, `db-migrations`, `crm-cron` lulus. |
| Automation / E2E | Belum | Tidak ada. |
| QA manual | Belum | STU-20: 38 kasus tertulis, belum dijalankan. Smoke #778 belum ada. |
| Desain (Figcraft) | Selesai | «Fase 2» / Studio HP: Penilaian tamu, kartu Ulasan Google dan kolom Ajakan ulasan; «Fase 2» / Studio desktop: Penilaian tamu dengan Ulasan Google dan Ajakan ulasan |
| Deploy dan uji prod | Belum | Sudah di main (#778); deploy tertahan runner (deploy sukses terakhir 3 Nov 2026 17:45 UTC). Email nyata boleh diuji sejak 3 Nov 2026 21:28 UTC (keputusan owner), hanya ke alamat uji owner; WhatsApp nyata hanya ke nomor uji owner. |
| Dokumen | Sebagian | ADR-094 di main (#778); rencana ulasan ikut #778, `/mnt/project-files/servana-crm/03-tambahan-dari-riset.md` |

**Keputusan dan aturan produk**

- Owner 5 Nov (menggantikan keputusan 3 Nov): bawaan "Ajak siapa" bagi merchant yang belum memilih adalah nilai 4-5 saja; "Semua yang menilai" tetap ada dan kartu Studio menyebut larangan Google dalam satu kalimat. Risiko kebijakan Google diketahui dan diterima owner (ADR-094, amandemen 5 Nov). Pilihan yang sudah tersimpan tidak diubah.
- (Lama) Owner 3 Nov: ajak semua tamu yang menilai; "Nilai 4-5 saja" tetap bisa dipilih per merchant dengan peringatan, karena kebijakan Google melarang mengajak ulasan positif secara selektif.
- Satu ajakan per pesanan, satu per tamu per cabang per 90 hari, hangus bila belum terkirim 24 jam setelah penilaian, batal bila BERHENTI. Teks tanpa hadiah, diskon, atau imbalan.
- Penilaian rendah (1 sampai 3) tetap masuk "Perlu ditindak".
- #878 merged lewat #879 (5 Nov 2026, `4f8dc880`) (susunan Penilaian tamu mengikuti Figcraft f2-ulasan-hp dan f2-ulasan-desk): kartu Ulasan Google di atas (HP) atau kolom kanan (desktop), saklar, chip cabang, segmen "Ajak siapa", gelembung pesan dengan "Kirim tes ke nomor uji" (ke nomor WhatsApp owner yang setuju di Ringkasan harian, batas 10 per jam bersama "Kirim tes"), chip filter Semua / Perlu ditindak / Ajakan belum terkirim, daftar Tamu / Nilai / Komentar / Ajakan ulasan. Kartu angka dan sebaran dihapus. Sengaja berbeda dari desain: "Pengaturan penilaian" (form tamu dan link ulasan publik) tetap ada di bawah daftar; saringan cabang, nilai, dan tanggal tetap ada di lipatan "Saring cabang, nilai, dan tanggal" agar unduhan CSV per tanggal tidak hilang; halaman tetap dibuka pada "Perlu ditindak" (keputusan #400), desain menandai "Semua".

**Risiko**

- Kebijakan Google soal solisitasi selektif.
- "Ubah teks" ditunda: teks ajakan masih konstanta kode (`REVIEW_INVITE_BODY`), mengubahnya butuh penyimpanan dan migrasi baru. Tombol di desain belum ada di Studio; selisih ini dikirim ke sesi Desain (#878).

**Pertanyaan terbuka**

- PM CRM: apakah "Ubah teks" menyusul ("Kirim tes ke nomor uji" sudah ada lewat #878).
- Menyatukan link per cabang dan `public_review_url` (ADR-041) sebagai tindak lanjut.

**Langkah berikutnya**

- QA smoke 15 sampai 20 menit di build lokal, lepas `do-not-merge`, merge saat CI hijau dan Hermes APPROVED.

**Pemilik.** Engineering; PM CRM.

### CRM2-07. Ulasan Google, Langkah 2: tampil dan balas di Penilaian tamu (#746)

**Tujuan.** Ulasan Google tampil dan bisa dibalas dari Studio dengan draf balasan AI yang selalu ditinjau owner.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Ditunda | Riset selesai, rekomendasi: tunda |
| Progres kode | Belum | Tidak ada kode integrasi. PR #779 (Refs #746, dokumen) merged 3 Nov 2026 (`3d4e0bd0`): `docs/plans/2026-11-03-riset-ulasan-google-langkah2.md`. |
| Unit test | Belum | - |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Sebagian | «CRM» / RANCANGAN LANGKAH 2, BELUM DIBANGUN: ulasan Google + draf balasan AI (RANCANGAN, belum dibangun) |
| Deploy dan uji prod | Belum | - |
| Dokumen | Sebagian | Riset di PR #779 (sumber Google dibaca 3 Nov 2026) |

**Keputusan dan aturan produk**

- Rekomendasi riset: tunda Langkah 2, pertahankan Langkah 1.
- Akses API harus disetujui Google per proyek; balasan otomatis dilarang tanpa persetujuan khusus; isi ulasan hanya boleh disimpan sementara (30 hari).

**Risiko**

- Semua yang belum terbukti ditandai ASUMSI; kuota ulasan tidak tercantum di halaman batas Google.

**Pertanyaan terbuka**

- PM CRM menyetujui atau menolak rekomendasi secara tertulis di #746.

**Langkah berikutnya**

- Tunggu keputusan PM CRM; baca ulang sumber sebelum membuat rencana kode.

**Pemilik.** PM CRM (keputusan).

### CRM2-08. "WhatsApp dan email" di saran harian dan form kampanye (#737, #756)

**Tujuan.** Sisa #540: saran harian dan form kampanye bisa mengirim lewat dua kanal; pratinjau tanpa penerima diganti catatan.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Merged lewat #768 (4 Nov 2026, `51f47b73`); 3 temuan kecil dari smoke #768 |
| Progres kode | Selesai | PR #768 (Closes #737, Closes #756), merged (`51f47b73`): `createQuickPromo`, `saveCampaign`, `scheduleCampaign`, ADR-093, tanpa migrasi (memakai kolom 0111). |
| Unit test | Ada | `tests/crm-promo-remaining.test.ts` (DB nyata), `crm-promo-remaining-dom.test.ts`; jumlah tes dan hasil suite penuh di PR. |
| Automation / E2E | Belum | Tidak ada. |
| QA manual | Sebagian | Smoke #768: LULUS, 3 temuan kecil (T2, T3 area sentuh dan fokus di 390 px). Pengiriman email nyata boleh diuji sejak 3 Nov 2026 21:28 UTC (keputusan owner). |
| Desain (Figcraft) | Selesai | «CRM» / CRM HP: Kirim promo satu layar (4 klik); «CRM» / CRM HP: Ringkasan + saran siap kirim; «Email & WA» / Email: satu layout, warna brand merchant |
| Deploy dan uji prod | Belum | Sudah di main (#768); deploy tertahan runner. Fondasi #736 sudah di prod: `uji-prod-736.md` LULUS dengan batas (kanal email 0 pada data uji). |
| Dokumen | Sebagian | ADR-088 di main; ADR-093 dan `docs/plans/2026-11-03-737-promo-sisa.md` di main (#768) |

**Keputusan dan aturan produk**

- Satu promo dihitung sekali untuk batas 1 per 7 hari, satu voucher untuk dua kanal, hasil jujur per kanal.
- Lift tetap satu kelompok pembanding, tidak dipecah per kanal; PM CRM boleh membuka lagi.

**Risiko**

- Kanal ganda memperbesar risiko salah hitung penerima.

**Pertanyaan terbuka**

- Lift per kanal: PM CRM (#737 `needs-decision`).

**Langkah berikutnya**

- Perbaiki T2, T3 bila Hermes meminta, QA smoke, merge saat CI hijau dan Hermes APPROVED di head terbaru.

**Pemilik.** Engineering; PM CRM.

### CRM2-09. Undangan staf lewat email (#630 bagian c)

**Tujuan.** Pengundang tahu apakah email undangan terkirim; email bermerek, tombol "Terima undangan", idempoten per tautan.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Merged 3 Nov 2026 (`92815fd0`); smoke QA lulus; tinggal uji prod QA |
| Progres kode | Selesai | PR #765 (Closes #630), merged 3 Nov 2026 (`92815fd0`): migrasi 0116 (`staff_invites.email_status`, `emailed_at`), ADR-092 (mengubah ADR-024). |
| Unit test | Ada | `tests/staff-invite-email-630.test.ts` (N1 sampai N8, PostgreSQL), `invite-link-words-630c.test.ts`. |
| Automation / E2E | Belum | Tidak ada. |
| QA manual | Sebagian | Smoke #765: LULUS tanpa bug pemblokir; 3 temuan kecil (F1 sampai F3, teks atau chip saat email `off`). |
| Desain (Figcraft) | Sebagian | «Fase 2» / Studio HP: tamu minta staf (papan itu untuk kartu tamu minta staf; layar undangan staf memakai pola Studio yang ada) |
| Deploy dan uji prod | Belum | Uji email nyata boleh sejak 3 Nov 2026 21:28 UTC (keputusan owner), hanya ke alamat uji owner; butuh `CRM_UNSUBSCRIBE_SECRET`/Resend dan `STUDIO_BASE_URL` https di Coolify. |
| Dokumen | Sebagian | ADR-092 di main (#765) |

**Keputusan dan aturan produk**

- Token sekali pakai, kedaluwarsa 7 hari, hanya hash tersimpan. Tanpa pengirim atau alamat https publik: tidak ada email, hasil `off`, tautan tetap tampil. Undangan tidak pernah gagal karena email.

**Risiko**

- Email transaksional tidak boleh lewat jalur CRM promo.

**Langkah berikutnya**

- Selesaikan temuan F1 sampai F3, QA, merge; uji email nyata sekarang (boleh sejak 3 Nov 21:28 UTC).

**Pemilik.** Engineering.

### CRM2-10. Penghapusan data pelanggan: penanda hapus dan nomor mentah di pesanan (#748, #754)

**Tujuan.** Memutuskan bagaimana penanda hapus bisa dicabut dan nomor mentah di pesanan diperlakukan.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Sebagian | Keputusan owner 7 Nov 2026 (ADR-109, #748). Dikerjakan dalam PR kecil: (1) hapus sesi tamu dan kode OTP saat hapus pelanggan, (2) cabut penanda di Studio + audit (migrasi 0152), (3) tamu setuju lagi lewat OTP dan persetujuan baru. |
| Progres kode | Sebagian | Bagian 1 (sesi tamu dan OTP dikosongkan) merged di #1059. Bagian 2 (Owner mencabut penanda dengan mengetik ulang nomor, `crm.erased_marker_revoked`) merged di #1221. Bagian 3 (nomor di `orders` dan `table_sessions` disamarkan jadi `****` + 4 digit terakhir saat hapus pelanggan, teks halaman hapus diperbarui; backfill data lama butuh kartu owner) dalam PR untuk #748; Bagian 4 (tamu dengan nomor terhapus memilih "Daftar lagi" di Poin saya: kode OTP baru, kotak promo WhatsApp tidak tercentang bawaan, lalu penanda nomor itu dicabut dan profil kosong dibuat; poin dan voucher lama tidak kembali) dalam PR untuk #748. Backfill pesanan lama tidak diperlukan (owner 11 Nov: belum ada pesanan). PR #767 (hash bergaram nomor yang dihapus) ditutup tanpa merge. Issue #748 dan #754 berlabel `needs-decision`. |
| Unit test | Belum | Ada `crm-erase-panel-dom`, `crm-erased-guest-624` untuk perilaku sekarang. |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Ada | Figcraft, halaman "Desain PR 11 Nov", frame "DAFTAR LAGI (1)-(3)" (penjelasan dan tombol, kode baru dengan kotak promo tidak tercentang, berhasil). PNG: `servana-design/pr-ui-11nov/daftar-lagi-*.png`. |
| Deploy dan uji prod | Belum | - |
| Dokumen | Sebagian | Issue #748, #754 |

**Keputusan dan aturan produk**

- Sekarang: data tamu yang dihapus menyisakan penanda berisi hash nomor; pesanan lama tidak menghidupkan profil lagi.
- Keputusan owner 7 Nov 2026 (ADR-109): penanda bisa dicabut Owner dengan mengetik ulang nomor (tanpa kedaluwarsa otomatis), tercatat di audit; sesi tamu dan OTP dikosongkan; nomor di pesanan dan bill meja dipertahankan dan disamarkan di Studio; tamu yang setuju lagi wajib OTP dan persetujuan baru.

**Risiko**

- UU PDP: hak hapus vs jejak audit.

**Pertanyaan terbuka**

- Kewajiban simpan catatan transaksi (nomor di pesanan) perlu dikonfirmasi ke penasihat hukum.

**Langkah berikutnya**

- Bagian 2 dan 3 dari ADR-109 (cabut penanda, setuju lagi). Migrasi tambahan dan perubahan DB produksi butuh kartu owner.

**Pemilik.** User/PM CRM.

### CRM2-11. Satu profil semua kanal (tahap 7, C9)

**Tujuan.** Pesanan dari ESB atau POS lain masuk CRM sehingga satu pelanggan satu profil.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Belum | Menunggu ESB asli |
| Progres kode | Belum | Issue #62 (ESB masih fake, butuh dokumen API OMS). |
| Unit test | Belum | - |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Belum | - |
| Deploy dan uji prod | Belum | - |
| Dokumen | Sebagian | `/mnt/project-files/servana-crm/05-roadmap-crm.md` |

**Risiko**

- Tidak boleh menebak endpoint ESB.

**Pertanyaan terbuka**

- Dokumen API ESB dari owner.

**Langkah berikutnya**

- Tunggu #62.

**Pemilik.** Engineering/INTEGRASI.

### CRM2-12. WhatsApp Business API resmi di belakang `MessageSender` (WABA-01, #1317)

**Tujuan.** Pesan ke HP (OTP, struk, ringkasan, promo) bisa keluar lewat jalur resmi Meta tanpa mengubah kode CRM, supaya risiko nomor diblokir hilang (keputusan owner 11 Nov 2026, ADR-116).

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Sebagian | Adapter dan penyedia palsu ada; penyedia nyata menunggu pilihan BSP oleh owner |
| Progres kode | Ada di PR | `src/server/crm/providers/waba.ts`, saklar `WA_PROVIDER=official`, kunci pengaman `waba` |
| Unit test | Ada di PR | `tests/waba.test.ts` |
| Automation / E2E | Belum | Butuh penyedia nyata |
| QA manual | Belum | - |
| Desain (Figcraft) | N/A | Tidak ada layar baru |
| Deploy dan uji prod | Belum | Produksi dengan `WA_PROVIDER=official` tanpa penyedia: pesan menunggu di antrean |
| Dokumen | Ada | ADR-116, `docs/INTEGRATIONS.md` |

**Sudah ada sebelumnya.** Email cadangan kode Poin saya (#1244, ADR-115), balasan masuk berisi tautan chat web (#1245), promo hanya ke nomor yang menulis duluan (#1249), batas 200 per hari, jam kirim 09-20 dan jeda per nomor (ADR-071).

**Risiko**

- Struk email tidak terkirim untuk pesanan yang tidak punya struk WhatsApp (celah di ADR-115).
- Template belum disetujui Meta: pesan tanpa template tetap antre.

**Pertanyaan terbuka**

- BSP atau Meta langsung (owner); dokumen PT untuk verifikasi bisnis Meta.
- Biaya per pesan marketing (verifikasi di halaman tarif Meta).

**Langkah berikutnya**

- Penyedia nyata setelah owner memilih; daftar template di Meta; ORD2-08 sesi OpenWA per merchant (e2).

**Pemilik.** Engineering.

## 9. Risiko lintas fitur

| Risiko | Mitigasi |
| --- | --- |
| Nomor WhatsApp diblokir (OpenWA tidak resmi) | ADR-071, `chooseSender`, batas per nomor, kuota bergiliran |
| Bentuk pesan masuk OpenWA asli berbeda dari asumsi (grup, LID, `session.status`) | Minta fixture asli dari Hermes sebelum klaim kriteria 10 |
| BERHENTI di nomor bersama mencabut izin terlalu luas | Himpunan sempit dibangun di bagian c; sementara perilaku lama berlaku |
| Kebijakan Google soal ajakan ulasan selektif | Bawaan "semua tamu"; peringatan di pilihan 4 sampai 5 |
| `docs/DECISIONS.md` dan ROADMAP bentrok antar PR | Merge main sebelum tiap push; risiko bentrok kini #768, #778, dan #790 di `docs/DECISIONS.md` |
| Nomor migrasi dan ADR bentrok | Lihat daftar di PRD Ordering Fase 2 bagian 9 |

## 10. Pertanyaan terbuka

| Pertanyaan | Siapa |
| --- | --- |
| Google review: undang semua atau 4 sampai 5 bintang (dijawab owner 3 Nov: semua); Langkah 2 ditunda? | PM CRM |
| Berbagi poin antar brand | Owner, PM CRM |
| #754 (penghapusan data) | User |
| #756 minor (selesai di PR #768) | PM CRM |
| CRM-via-WA bagian c menyentuh jalur auth dan poin: perlu persetujuan owner | Owner |
| Hasil tes API sesi sementara OpenWA dan pesan masuk (Hermes #168) | Hermes |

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
