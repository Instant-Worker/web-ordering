# PRD Situs publik Servana

Landing page `/` dan halaman produk untuk calon client restoran dan UMKM.

## 1. Ringkasan

Situs publik sudah ada sejak 27 Sep 2026 (PR #48, #52). SITE-02 memperbaikinya, bukan membuatnya ulang: beranda kini memuat kekuatan yang sudah jalan, yang akan hadir, komparasi jenis alat, dan harga "Segera hadir".

## 6. Matriks progres

### SITE-02. Redesain landing: kekuatan, roadmap, komparasi, harga (#953)

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Merged lewat #955 (6 Nov 2026, `5013dd8f`); tinggal QA HP dan uji prod |
| Progres kode | Selesai | `src/lib/marketing/content.ts`, `src/components/marketing/HomePage.tsx`, `src/app/marketing.css` |
| Unit test | Selesai | `tests/marketing-site.test.ts` (tanpa kalimat berulang, kolom komparasi sejajar ID dan EN, WhatsApp dan Email tersedia) |
| Automation / E2E | Belum | - |
| QA manual | Belum | Cek HP 390 px, gulir, transisi |
| Desain (Figcraft) | Sebagian | Papan Figcraft belum digambar (butuh kunci server). Tautan hanya-lihat: `{{FIG:Landing}}` (penanda; nilainya di `/mnt/project-files/servana-design/figcraft-tautan.md` setelah papan dibuat). Tangkapan layar draf: `/mnt/project-files/servana-landing/` |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Berkas ini, `/mnt/project-files/servana-landing/rancangan-landing-v2.md` |

**Keputusan produk (owner, 6 Nov 2026).** Landing memuat yang sudah ada dan yang akan ada, dengan label jelas "Tersedia" dan "Segera". Ada komparasi dengan alat lain. Harga ditulis "Segera hadir", tanpa angka.

**Komparasi.** Dibuat per jenis alat (aplikasi kasir umum, aplikasi QR order saja), tanpa merek dan tanpa angka harga. Sel "tergantung produk" sengaja netral. Kolom Servana hanya memuat fitur yang berjalan per 6 Nov 2026; bayar online dan order lewat chat WhatsApp ditulis Segera. Sumber kategori (dibaca 6 Nov 2026, cek ulang sebelum rilis): isellercommerce.com/online-ordering (QR table), help.kasirpintar.co.id (QR Order dan QR Meja), olsera.com/en/pos/restoran (QRIS). Harga dari blog pihak ketiga (HitPay) tidak dipakai karena tidak seragam.

**Risiko.** Kolom penyedia lain bisa kedaluwarsa; catatan di halaman menyebut tanggal. Isi roadmap berasal dari ORD2-01 sampai ORD2-11 dan Kiosk; bila prioritas berubah, ubah `roadmapSoon`.

**Pertanyaan terbuka.** Apakah merek boleh disebut di komparasi (default: tidak). Papan Figcraft.

**Update 9 Nov 2026 (owner): harga dan paket.** Syarat review payment gateway (doit.id): situs harus menampilkan apa yang dijual, harga, dan alur pesan sampai bayar. Keputusan owner: paket Silver gratis dan Emas Rp199.000 per toko per bulan; biaya layanan Emas 2% dari nilai (gross) pesanan yang dibayar online, ditagih bulanan bersama langganan, tidak dipotong dari dana tamu; tunai dan bayar di kasir tanpa biaya. Footer memuat PT Sakina Sejahtera Sentosa, NIB 0611260112239, alamat, email. Ilustrasi yang ada tidak diganti; ditambah satu ilustrasi animasi enam tahap (pesan, scan QR, bayar berhasil, pembayaran terkonfirmasi, pesanan dibuat, siap disantap), `PayFlow.tsx`. Halaman Refund dan pembatalan serta Cara komplain (draf) ditambahkan, ID dan EN. Nama gateway tidak ditampilkan (owner: logo saja, belum ada berkas logo). Desain: Figcraft halaman "Landing" (16 frame; ilustrasi layar bayar di sana tidak dipakai). Bayar online tetap berlabel Segera di tabel komparasi dan integrasi sampai gateway disetujui dan jalan; ubah saat itu. Terbuka: nama gateway, halaman refund dan komplain, izin Nostro untuk tangkapan layar demo.

**Pemilik.** Engineering, PM ordering.

### SITE-03. Halaman legal: privasi, syarat, hapus akun, daftar periksa rilis (#956)

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | PR #957 (6 Nov 2026). Teks adalah draf: menunggu tinjauan owner dan penasihat hukum |
| Progres kode | Selesai | `src/lib/marketing/legal.ts`, `src/components/marketing/LegalPage.tsx`, rute `/kebijakan-privasi`, `/syarat-ketentuan`, `/hapus-akun` dan `/en/privacy`, `/en/terms`, `/en/delete-account`, tautan footer, sitemap, robots |
| Unit test | Selesai | `tests/marketing-site.test.ts` (ID dan EN sejajar, tidak menjanjikan hapus otomatis) |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Belum | Halaman teks biasa memakai gaya situs yang ada; papan Figcraft belum dibuat |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | `docs/release/produksi-dan-play-store.md` |

**Keputusan produk.** Teks hanya menjelaskan yang dilakukan kode hari ini: hapus akun dan data lewat permintaan WhatsApp (bukan swalayan), pembayaran online belum ada. Penghapusan lengkap mengikuti CRM2-10.

**Risiko.** Janji 30 hari, batas usia 13 tahun, dan nama badan hukum belum disetujui owner. Play bisa meminta hapus akun dari dalam aplikasi.

**Pertanyaan terbuka.** Nama badan hukum, alamat, email kontak resmi; penandatanganan rilis Android.

**Pemilik.** Owner (teks), engineering (rilis).

### SITE-04. Pangkas teks beranda dan buang klaim yang belum jalan (#963)

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Disetujui owner 7 Nov 2026; PR untuk #963 |
| Progres kode | Selesai | `src/lib/marketing/content.ts`, `HomePage.tsx`, `marketing.css` |
| Unit test | Selesai | `tests/marketing-site.test.ts` |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | Sebagian | Gambar tidak berubah; papan Figcraft belum dibuat |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | `/mnt/project-files/servana-landing/audit-anti-slop-beranda.md` |

**Keputusan produk.** Satu kalimat per kartu, tanpa kutipan masalah dan butir. Fitur yang belum jalan (Kiosk, bayar online) tidak ditulis sebagai sudah ada.

**Pertanyaan terbuka.** Audit halaman produk, integrasi, dan demo (PR terpisah).

**Pemilik.** Engineering, PM ordering.

### SITE-05. Audit anti-slop halaman produk dan integrasi (#965)

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Lanjutan SITE-04; PR menutup #965 |
| Progres kode | Selesai | `src/lib/marketing/content.ts` |
| Unit test | Selesai | `tests/marketing-site.test.ts` |
| Automation / E2E | Belum | - |
| QA manual | Belum | - |
| Desain (Figcraft) | N/A | Hanya teks |
| Deploy dan uji prod | Belum | - |
| Dokumen | Selesai | Berkas ini |

**Keputusan produk.** Halaman produk tidak lagi menyebut kiosk sebagai kanal yang jalan; hero dan kartu dipangkas; kalimat "tanyakan ke penyedianya" kembali di perbandingan.

**Pemilik.** Engineering.

## Riwayat

| Tanggal | Perubahan | Oleh |
| --- | --- | --- |
| 6 Nov | SITE-02 dibuat | Claude |
| 6 Nov | SITE-02 merged; SITE-03 dibuat | Claude |
| 7 Nov | SITE-04 dibuat | Claude |
| 7 Nov | SITE-05 dibuat | Claude |
