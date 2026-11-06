# PRD Servana Order, Studio, dan Counter, Fase 0: fondasi

*Diperbarui 3 November 2026. Pemilik dokumen: PM (lihat tiap fitur). Dokumen ini dibaca dan diperbarui oleh manusia dan agent; ikuti bagian "Cara memperbarui".*

## 1. Ringkasan

Fase 0 (September sampai pertengahan Oktober 2026) selesai. Dokumen ini mencatat apa yang sudah ada sebagai pegangan untuk menguji ulang dan menjaga regresi; detail teknis ada di ADR.

## 2. Tujuan dan hasil yang diukur

Platform multi-merchant tanpa fork, dengan Order, Studio, Counter, pembayaran, CRM dasar, dan integrasi lewat adapter.

| Metrik | Cara ukur |
| --- | --- |
| Merchant baru dapat toko siap pakai tanpa bantuan | Uji onboarding STU-1 |
| Pesanan tamu sampai ke POS hanya setelah lunas | Tes `pos-paid-only`, `pos-jobs` |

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

- Tiga layanan Servana: Order, Studio, Counter.
- Pembayaran Midtrans Snap, ESB POS lewat adapter (fake), CRM dasar, multi-brand, admin platform.

**Tidak termasuk**

- Fase 1 dan seterusnya.

## 5. Keputusan yang berlaku

| Tanggal | Keputusan | Dari |
| --- | --- | --- |
| 26 Sep | Platform hanya agregator; setiap merchant memakai akun PG sendiri; platform tidak memegang dana. | Owner |
| 26 Sep | Toko kecil tanpa POS termasuk target, dilayani Servana Counter. | Owner |
| 26 Sep | Pajak dan service charge bisa diatur per merchant dan cabang; tidak ada yang di-hardcode. | Owner |
| 26 Sep | Timeout bayar online 15 menit; QR dine-in mendukung open bill dan bayar per pesanan. | Owner |
| 26 Sep | Integrasi apa saja lewat adapter, tanpa kolom khusus vendor. | Owner |
| - | Staf masuk dengan email dan password; Counter dipasangkan lewat kode (ADR-010). UI tamu bahasa Indonesia dengan pilihan EN; brand per merchant lewat `--brand-*`. | Owner |
| - | Foto asli milik merchant; AI boleh merapikan tidak membuat foto makanan. Animasi informatif, hormati reduced motion. | Owner |

## 6. Matriks progres per fitur

Kosakata status (dipakai di semua sel): **Selesai** (di main dan terbukti), **Ada** (artefak ada di main), **Ada di PR** (ada tetapi PR belum merge), **Sebagian**, **Berjalan** (sedang dikerjakan), **Belum**, **Ditunda** (sengaja diparkir, ada syaratnya), **N/A**. Jangan menulis status tanpa bukti: nomor PR, nama berkas tes, atau nama laporan QA.

| ID | Fitur | Status | Kode | Unit | E2E | QA | Desain | Prod |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ORD0-01 | Servana Order: menu tamu, keranjang, checkout, status live | Selesai | Selesai | Ada | Sebagian | Sebagian | Selesai | Sebagian |
| ORD0-02 | Servana Order: panggil pelayan, feedback, reservasi, pre-order, banner, mode pesan khusus | Selesai | Selesai | Ada | Belum | Sebagian | Sebagian | Sebagian |
| ORD0-03 | Servana Studio: toko, metode bayar, pajak dan service charge, staf, brand, struk, printer | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Sebagian |
| ORD0-04 | Menu: item, pilihan tamu bertingkat, grup bersama, harga per cabang dan kanal, impor, riwayat | Selesai | Selesai | Ada | Belum | Sebagian | Selesai | Sebagian |
| ORD0-05 | Servana Counter: kasir Android offline lalu sinkron, shift, kas, dapur, printer, tutup harian | Selesai | Selesai | Ada | Sebagian | Sebagian | Selesai | Sebagian |
| ORD0-06 | Pembayaran Midtrans Snap (akun PG milik tiap merchant) | Selesai | Selesai | Ada | Belum | Sebagian | Sebagian | Sebagian |
| ORD0-07 | ESB POS lewat adapter (tidak dipakai, kode dihapus) | Dihapus | Dihapus | Ada | Belum | Sebagian | N/A | Sebagian |
| ORD0-08 | Platform: multi-merchant, multi-brand, admin, daftar sendiri, infrastruktur | Selesai | Selesai | Ada | Sebagian | Sebagian | Selesai | Sebagian |

## 7. Desain di Figcraft

Semua desain aktif ada di Figcraft: https://figcraft.instantserver.dev/ (menu File > Join live session, tempel tautan halaman). Satu file per halaman kanvas; tiap papan adalah satu frame bernama "Judul papan". Tautan hanya-lihat per halaman memuat token, jadi **tidak ditulis di repo**: lihat `/mnt/project-files/servana-design/figcraft-tautan.md` atau salinan PRD ini di `/mnt/project-files/servana-prd/prd/`, yang memuat tautan lengkap. Kanvas Claude lama (arsip, tetap ada sampai owner setuju) memuat papan yang sama.

**Halaman «Prinsip & navigasi»**

| Frame | Dipakai oleh |
| --- | --- |
| Prinsip, istilah, navigasi, token | ORD0-01 |
| Prinsip, istilah, navigasi, token | ORD0-03 |
| Prinsip, istilah, navigasi, token | ORD0-08 |

Tautan hanya-lihat: `{{FIG:Prinsip & navigasi}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Prinsip & navigasi»)

**Halaman «Alur inti»**

| Frame | Dipakai oleh |
| --- | --- |
| 3.1 Menu | ORD0-02 |
| 3.1 Menu | ORD0-04 |
| 3.2 Edit item + pratinjau tamu | ORD0-04 |
| 3.3 Pilihan tamu | ORD0-04 |
| 3.4 Mode tabel | ORD0-04 |
| 5.1 Counter: papan pesanan | ORD0-05 |
| 5.2 Counter: detail pesanan | ORD0-05 |

Tautan hanya-lihat: `{{FIG:Alur inti}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Alur inti»)

**Halaman «Motion & state»**

| Frame | Dipakai oleh |
| --- | --- |
| State Studio: kosong, memuat, offline, gagal, izin | ORD0-03 |
| State Counter: offline, printer, pesanan baru | ORD0-05 |
| Komponen dan state-nya | ORD0-08 |

Tautan hanya-lihat: `{{FIG:Motion & state}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Motion & state»)

**Halaman «Fase 1»**

| Frame | Dipakai oleh |
| --- | --- |
| F1 Counter: satu layar bayar + state | ORD0-06 |

Tautan hanya-lihat: `{{FIG:Fase 1}}` (penanda; nilainya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`, bagian «Fase 1»)

## 8. Rincian per fitur

### ORD0-01. Servana Order: menu tamu, keranjang, checkout, status live

**Tujuan.** Tamu memesan lewat QR meja, QR bawa pulang, atau e-menu dengan satu tangan.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-015, 028, 038-041, 043, 046; perbaikan keranjang lintas tab (#417, #390, #376, #487, #520, #547), QR meja tidak aktif (#650, #663), link pendek struk (#694). |
| Unit test | Ada | `order-*`, `cart*`, `checkout-*`, `guest-*`, `ordering-availability`, `pickup-picker`, `order-pricing`, `stale-table-qr` |
| Automation / E2E | Sebagian | `e2e/order-to-crm.spec.ts` (hari penuh Nostro Tebet: pesan, bayar, status, toko dijeda, e-menu) |
| QA manual | Sebagian | ORD-1 sampai ORD-4, ORD-7, ORD-11 (lihat `/mnt/project-files/servana-qa/flow/00-daftar-flow.md`) |
| Desain (Figcraft) | Selesai | «Prinsip & navigasi» / Prinsip, istilah, navigasi, token |
| Deploy dan uji prod | Sebagian | Terdeploy di https://servana.jamalullail.id; belum diluncurkan ke tamu sungguhan. |
| Dokumen | Selesai | ADR-015, 028, 038-043, 046 |

**Keputusan dan aturan produk**

- Revalidasi ketersediaan dan harga sebelum pembayaran; keranjang bukan reservasi.
- Customization min/max dari database di server.

**Langkah berikutnya**

- Perubahan lewat fase berikutnya.

**Pemilik.** Engineering.

### ORD0-02. Servana Order: panggil pelayan, feedback, reservasi, pre-order, banner, mode pesan khusus

**Tujuan.** Fitur tambahan tamu dan merchant di sekitar pesanan.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-038 sampai 043, 046 (rencana `docs/plans/2026-10-06-*`). |
| Unit test | Ada | `reservations`, `reservation-slots`, `preorder-*`, `banners`, `guest-feedback`, `table-service`, `store-closures` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | ORD-8 (meja), ORD-9 (reservasi), ORD-11 |
| Desain (Figcraft) | Sebagian | «Alur inti» / 3.1 Menu (kartu) |
| Deploy dan uji prod | Sebagian | Terdeploy di https://servana.jamalullail.id; belum diluncurkan ke tamu sungguhan. |
| Dokumen | Selesai | ADR-038 sampai 043 |

**Langkah berikutnya**

- Perubahan lewat fase berikutnya.

**Pemilik.** Engineering.

### ORD0-03. Servana Studio: toko, metode bayar, pajak dan service charge, staf, brand, struk, printer

**Tujuan.** Merchant mengatur seluruh toko tanpa kode; pajak dan service charge bisa diatur per cabang.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-018, 020, 023, 024, 026, 061; navigasi 5 grup (Hari ini, Menu, Cabang, Uang, Lainnya). |
| Unit test | Ada | `store-config`, `payments-charges`, `staff*`, `brands`, `printing*`, `studio-nav`, `settings-*-dom`, `auth-*` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-2, STU-7, STU-9, STU-10, STU-15 (STU-9: 16 lulus, 2 gagal #498 S2) |
| Desain (Figcraft) | Selesai | «Prinsip & navigasi» / Prinsip, istilah, navigasi, token; «Motion & state» / State Studio: kosong, memuat, offline, gagal, izin |
| Deploy dan uji prod | Sebagian | Terdeploy di https://servana.jamalullail.id; belum diluncurkan ke tamu sungguhan. |
| Dokumen | Selesai | ADR-018, 020, 023, 024, 026, 061 |

**Langkah berikutnya**

- Perubahan lewat fase berikutnya.

**Pemilik.** Engineering.

### ORD0-04. Menu: item, pilihan tamu bertingkat, grup bersama, harga per cabang dan kanal, impor, riwayat

**Tujuan.** Menu milik platform, diatur per cabang di Studio, dikirim ke ESB dalam bentuk datar.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-007, 015, 042, 056, 062 (kustomisasi bertingkat, grup pilihan bersama). |
| Unit test | Ada | `menu-*`, `nested-customizations*`, `selection-rule`, `empty-choice-group`, `choice-availability`, `pos-flatten` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-4, STU-5 (STU-5: 12 lulus, 2 gagal #447 S2) |
| Desain (Figcraft) | Selesai | «Alur inti» / 3.1 Menu (kartu); «Alur inti» / 3.2 Edit item + pratinjau tamu; «Alur inti» / 3.3 Pilihan tamu; «Alur inti» / 3.4 Mode tabel (jaringan besar) |
| Deploy dan uji prod | Sebagian | Terdeploy di https://servana.jamalullail.id; belum diluncurkan ke tamu sungguhan. |
| Dokumen | Selesai | ADR-007, 042, 056 |

**Langkah berikutnya**

- Perubahan lewat fase berikutnya.

**Pemilik.** Engineering.

### ORD0-05. Servana Counter: kasir Android offline lalu sinkron, shift, kas, dapur, printer, tutup harian

**Tujuan.** Kasir menjual, menerima bayar, dan menutup hari, termasuk saat offline.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-014, 017, 022, 025, 027 (Next.js dalam cangkang Android, WebSocket). |
| Unit test | Ada | `counter-*`, `day-close-*`, `print-spooler`, `devices-printers`, `shift-*` |
| Automation / E2E | Sebagian | `e2e/order-to-crm.spec.ts`: pasang perangkat, buka shift, pesanan muncul dalam 5 detik lewat socket |
| QA manual | Sebagian | CTR-1 sampai CTR-9 |
| Desain (Figcraft) | Selesai | «Alur inti» / 5.1 Counter: papan pesanan; «Alur inti» / 5.2 Counter: detail pesanan; «Motion & state» / State Counter: offline, printer, pesanan baru |
| Deploy dan uji prod | Sebagian | Terdeploy di https://servana.jamalullail.id; belum diluncurkan ke tamu sungguhan. |
| Dokumen | Selesai | ADR-014, 017, 022, 025, 027 |

**Keputusan dan aturan produk**

- Android: #603 selesai; #613 lebar lembar Bayar 390 px selesai.

**Langkah berikutnya**

- Perubahan lewat fase berikutnya.

**Pemilik.** Engineering.

### ORD0-06. Pembayaran Midtrans Snap (akun PG milik tiap merchant)

**Tujuan.** Pembayaran online QRIS dan kanal Indonesia, status hanya dari notifikasi bertanda tangan atau cek server.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-003, 004, 034. |
| Unit test | Ada | `midtrans`, `midtrans-qris`, `midtrans-payments`, `demo-payment`, `payment-no-till`, `payment-fallback` |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | ORD-6 (1 lulus, butuh Midtrans), STU-10 |
| Desain (Figcraft) | Sebagian | «Fase 1» / F1 Counter: satu layar bayar + state (tunai, QRIS, EDC) |
| Deploy dan uji prod | Sebagian | Terdeploy di https://servana.jamalullail.id; belum diluncurkan ke tamu sungguhan. |
| Dokumen | Selesai | ADR-003, 004, 034 |

**Keputusan dan aturan produk**

- Platform tidak pernah memegang dana; Server Key tidak ke browser; idempotensi pembuatan dan webhook.
- Payment gateway belum disetujui owner (3 Nov).

**Langkah berikutnya**

- Perubahan lewat fase berikutnya.

**Pemilik.** Engineering.

### ORD0-07. ESB POS lewat adapter (tidak dipakai, kode dihapus)

**Tujuan.** Pesanan lunas didorong ke ESB per menit lewat adapter; menu dikirim datar. Tidak dipakai (owner 6 Nov 2026, ADR-100). Kode adapter, job push, runner, layar Studio, saklar `ESB_ENABLED`, flag `pos-background-jobs`, dan tesnya dihapus (ADR-102). Status `sent_to_pos`, `pos_failed`, dan tabel `integrations` serta `integration_jobs` dipertahankan di database.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Dihapus | ADR-102 menghapus `src/server/pos`, layar Studio, saklar, dan tesnya |
| Progres kode | Dihapus | ADR-100, 102; endpoint asli tidak akan dibuat. |
| Unit test | Dihapus | Tes adapter, transport, job, dan runner ESB dihapus bersama kodenya; `tick-route` menjaga pelepasan tiket dapur terjadwal |
| Automation / E2E | Belum | - |
| QA manual | Sebagian | STU-17 (1 lulus, 17 tidak teruji) |
| Desain (Figcraft) | N/A | - |
| Deploy dan uji prod | Sebagian | Terdeploy di https://servana.jamalullail.id; belum diluncurkan ke tamu sungguhan. |
| Dokumen | Selesai | ADR-002, 036 |

**Keputusan dan aturan produk**

- ESB tidak dipakai. Pelepasan tiket dapur terjadwal (ADR-043) tetap jalan lewat tick per menit.

**Langkah berikutnya**

- Perubahan lewat fase berikutnya.

**Pemilik.** Engineering.

### ORD0-08. Platform: multi-merchant, multi-brand, admin, daftar sendiri, infrastruktur

**Tujuan.** Platform yang bisa dikonfigurasi untuk merchant lain tanpa fork; CI, deploy otomatis, Sentry, PostHog, foto di bucket S3.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Di main |
| Progres kode | Selesai | ADR-001, 005, 006, 008, 009, 011-013, 016, 029, 031-033, 037, 049, 060. |
| Unit test | Ada | `platform-admin`, `db-migrations`, `migrate-on-start`, `telemetry`, `brand*`, `rate-limits`, `request-guards` |
| Automation / E2E | Sebagian | `e2e/live/fresh-server.spec.ts` (server baru) |
| QA manual | Sebagian | PLT-1 (1 gagal #508, 13 tidak teruji), X-1 |
| Desain (Figcraft) | Selesai | «Prinsip & navigasi» / Prinsip, istilah, navigasi, token; «Motion & state» / Komponen dan state-nya |
| Deploy dan uji prod | Sebagian | Terdeploy di https://servana.jamalullail.id; belum diluncurkan ke tamu sungguhan. |
| Dokumen | Selesai | ADR-001..063 |

**Langkah berikutnya**

- Perubahan lewat fase berikutnya.

**Pemilik.** Engineering.

## 9. Pertanyaan terbuka

| Pertanyaan | Siapa |
| --- | --- |
| ESB API asli (#62) | Owner, INTEGRASI |
| Domain sendiri dan white-label (U13) | Fase 3 |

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
