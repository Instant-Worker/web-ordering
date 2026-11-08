# Inventaris fitur untuk manual book

Daftar fitur yang **ada di `main`** pada 1 Nov 2026, jadi bahan pertama manual book. Yang belum ada
tidak ditulis manualnya.

Cara membaca kolom **Status**:

- **ada** — halaman ada di `main` dan tercakup `e2e/order-to-crm.spec.ts`. Itu berarti ada tesnya,
  bukan jaminan tesnya hijau; hijau atau tidak dibaca dari CI.
- **ada tapi belum diuji** — halaman ada di `main`, tidak ada tes e2e yang menjalankannya. Wajib
  dijalankan `qa-run.sh` sebelum langkahnya ditulis di manual.
- **belum ada** — disebut dokumen, tidak ada di `main`.

Peran yang dipakai: tamu, Kasir, Dapur, Manajer toko, Owner (`Manajer toko`/`Kasir`/`Dapur` dari
`STARTER_ROLES`, `src/server/staff/roles.ts`; Owner memegang semua izin).

## Enam fitur tersering — ditulis manualnya lebih dulu

1. Jual (kasir mencatat pesanan di kasir) — Kasir.
2. Pesanan (papan pesanan: diterima, dimasak, siap) — Kasir, Dapur.
3. Shift (buka shift, kas masuk/keluar, tutup shift) — Kasir.
4. Pelanggan (daftar dan cari pelanggan) — Manajer toko, Owner.
5. Kirim promo (pesan WhatsApp ke pelanggan) — Owner, Manajer toko dengan izin CRM.
6. Laporan pelanggan (kunjungan, belanja, poin) — Owner, Manajer toko.

## Domain: ordering

### Pesanan tamu

| Fitur | Siapa yang memakai | Halaman/URL | Status |
| --- | --- | --- | --- |
| Buka menu dari QR meja atau tautan | tamu | `/order/<slug>/menu` | ada |
| Pilih cabang saat satu tautan dipakai beberapa cabang | tamu | `/order/<slug>/welcome`, `/order/<slug>/stores` | ada tapi belum diuji |
| Halaman sambutan sebelum menu | tamu | `/order/<slug>/welcome` | ada tapi belum diuji |
| Detail hidangan: pilihan wajib dan opsional, catatan | tamu | `/order/<slug>/menu` (lembar hidangan) | ada |
| Keranjang: jumlah, total, lanjut ke pembayaran | tamu | `/order/<slug>/cart` | ada |
| Cara pesan: makan di tempat atau bawa pulang | tamu | `/order/<slug>/checkout` | ada |
| Bayar di kasir (tunai) | tamu | `/order/<slug>/checkout` | ada |
| Bayar online (Midtrans: QRIS, e-wallet, VA) | tamu | `/order/<slug>/checkout` | ada tapi belum diuji |
| Status pesanan: diterima, dimasak, siap | tamu | `/order/<slug>/status/<orderId>` | ada |
| E-menu: lihat menu tanpa memesan | tamu | `/order/<slug>/menu` | ada |
| Kabar toko tutup sementara | tamu | `/order/<slug>/menu`, `/order/<slug>/checkout` | ada |
| Kabar hidangan habis dan harga berubah saat bayar | tamu | `/order/<slug>/menu`, `/order/<slug>/checkout` | ada |
| Ganti bahasa Indonesia/Inggris | tamu | semua halaman `/order` | ada |
| Tagihan meja: lihat tagihan, minta tutup | tamu, Kasir | `/order/<slug>/bill` | ada tapi belum diuji |
| Panggil kasir / minta bantuan | tamu | tombol di halaman pesanan | ada tapi belum diuji |
| Mode mudah di chat Kak Servi (`ordering/mode-mudah.md`) | tamu | `/order/<slug>/menu`, tombol «Tanya Kak Servi» | ada tapi belum diuji |
| Reservasi meja dan tiket reservasi | tamu | `/order/<slug>/reservation`, `/order/<slug>/reservation/<token>` | ada tapi belum diuji |
| Struk dari tautan WhatsApp | tamu | `/order/<slug>/struk/<token>` | ada tapi belum diuji |
| Halaman tautan rusak atau kedaluwarsa | tamu | `/order/<slug>/s` | ada tapi belum diuji |

### Counter (kasir)

| Fitur | Siapa yang memakai | Halaman/URL | Status |
| --- | --- | --- | --- |
| Pasangkan tablet dengan PIN toko | Kasir, Manajer toko | `/counter` (gerbang pasangkan) | ada |
| Masuk dan buka shift | Kasir | `/counter` → Shift | ada |
| Jual: catat pesanan di kasir (termasuk tamu tanpa QR) | Kasir | `/counter` → Jual | ada |
| Papan pesanan: diterima, dimasak, siap, selesai | Kasir, Dapur | `/counter` → Pesanan | ada |
| Bayar tunai dan kembalian | Kasir | `/counter` → Jual (lembar bayar) | ada |
| Pesanan online masuk tanpa muat ulang halaman | Kasir | `/counter` | ada |
| Nomor ponsel tamu saat bayar supaya masuk CRM | Kasir | `/counter` → Jual (lembar bayar) | ada |
| Meja: buka, pindah, gabung, tutup tagihan | Kasir | `/counter` → Jual (meja) | ada tapi belum diuji |
| Diskon, harga bebas, batalkan, void, persetujuan atasan | Kasir, Manajer toko | `/counter` → Jual (lembar diskon/void) | ada tapi belum diuji |
| Reservasi: terima dan ubah | Kasir | `/counter` → Reservasi | ada tapi belum diuji |
| Kas masuk/keluar dan tutup shift | Kasir | `/counter` → Shift | ada tapi belum diuji |
| Cetak: antrean cetak, printer, hasil printer | Kasir | `/counter` → Pengaturan → Cetak | ada tapi belum diuji |
| Papan pesanan, suara, dan pengaturan layar kasir | Kasir | `/counter` → Pengaturan | ada tapi belum diuji |
| Tiket dapur terlambat, Cetak semua yang terlambat, stok masuk dan keluar, tutup toko dan saklar cara pesan (manual: `docs/manual/ordering/servana-kasir-tiket-stok-toko.md`) | Kasir, Dapur, Manajer toko | `/counter` → spanduk, Kelola, Pengaturan | ada tapi belum diuji (Playwright emulasi, bukan e2e penuh) |
| Tutup hari | Kasir, Manajer toko | `/counter` (tutup hari) | ada tapi belum diuji |
| Struk WhatsApp ke tamu | Kasir | `/counter` (setelah bayar) | ada tapi belum diuji |

### Studio — operasional ordering

| Fitur | Siapa yang memakai | Halaman/URL | Status |
| --- | --- | --- | --- |
| Siapkan toko pertama kali (mulai) | Owner | `/admin/mulai/<merchant>` | ada tapi belum diuji |
| Ringkasan penjualan hari ini | Owner, Manajer toko | `/admin/m/<merchant>` | ada tapi belum diuji |
| Ringkasan harian lewat WhatsApp | Owner | `/admin/m/<merchant>/ringkasan-harian` | ada tapi belum diuji |
| Pesanan: daftar dan detail | Owner, Manajer toko | `/admin/m/<merchant>/orders`, `/orders/<orderId>` | ada tapi belum diuji |
| Reservasi | Owner, Manajer toko | `/admin/m/<merchant>/reservations` | ada tapi belum diuji |
| Tutup sementara (toko berhenti menerima pesanan) | Owner, Manajer toko | `/admin/m/<merchant>/closures` | ada |
| Dapur: layar antrean dengan timer, kode layar untuk tablet dapur, batas waktu (manual: `docs/manual/kds-layar-dapur.md`) | Dapur, Kasir, Manajer toko | `/admin/m/<merchant>/kds`, `/kds` | ada tapi belum diuji |
| Menu: daftar, tambah, ubah, sorotan, tag | Owner, Manajer toko | `/admin/m/<merchant>/menu` (+ `/new`, `/<dishId>`, `/highlights`, `/tags`) | ada tapi belum diuji |
| Impor menu dari berkas | Owner, Manajer toko | `/admin/m/<merchant>/menu/import` | ada tapi belum diuji |
| Stok: bahan dan ketersediaan (Habis) | Owner, Manajer toko, Kasir | `/admin/m/<merchant>/stock`, `/stock/ingredients` | ada tapi belum diuji |
| Banner di halaman tamu | Owner, Manajer toko | `/admin/m/<merchant>/banners` (+ `/baru`, `/<bannerId>`) | ada tapi belum diuji |
| Promo otomatis | Owner, Manajer toko | `/admin/m/<merchant>/promotions` (+ `/new`, `/<promotionId>`) | ada tapi belum diuji |
| Saran tambahan (tawarkan hidangan saat ada hidangan lain) | Owner, Manajer toko | `/admin/m/<merchant>/saran-tambahan` | ada tapi belum diuji |
| Cabang: daftar, tambah, salin, detail | Owner, Manajer toko | `/admin/m/<merchant>/stores` (+ `/baru`, `/salin`, `/<storeId>`) | ada tapi belum diuji |
| Meja dan QR per cabang | Owner, Manajer toko | `/admin/m/<merchant>/qr`, `/stores/<storeId>/meja` | ada tapi belum diuji |
| Perangkat kasir per cabang | Owner, Manajer toko | `/admin/m/<merchant>/stores/<storeId>/devices` | ada tapi belum diuji |
| Form pesanan tambahan | Owner, Manajer toko | `/admin/m/<merchant>/forms` | ada tapi belum diuji |
| Laporan penjualan | Owner, Manajer toko | `/admin/m/<merchant>/sales` | ada tapi belum diuji |
| Laporan PB1 (dasar mengikuti praktik umum, konfirmasi ke konsultan pajak), halaman: `ordering/laporan-pb1.md` | Owner, Manajer toko | `/admin/m/<merchant>/pb1` | ada tapi belum diuji |
| Laba rugi | Owner, Manajer toko | `/admin/m/<merchant>/profit` | ada tapi belum diuji |
| Biaya operasional | Owner, Manajer toko | `/admin/m/<merchant>/costs` | ada tapi belum diuji |
| Shift kasir dan selisih kas | Owner, Manajer toko | `/admin/m/<merchant>/anomalies`, `/anomalies/<shiftId>` | ada tapi belum diuji |
| Pembayaran: refund dan selisih | Owner | `/admin/m/<merchant>/payments` | ada tapi belum diuji |
| Pajak dan biaya tambahan | Owner | `/admin/m/<merchant>/charges` | ada tapi belum diuji |
| Brand: logo, warna, identitas | Owner | `/admin/m/<merchant>/brand` | ada tapi belum diuji |
| Struk: template dan isi (blok Penanda utama, variabel Buzzer, nomor pesanan wajib, footer tanggal lengkap) | Owner, Manajer toko | `/admin/m/<merchant>/receipt` | ada tapi belum diuji |
| Staf, peran, dan izin | Owner | `/admin/m/<merchant>/staff`, `/staff/roles` | ada tapi belum diuji |
| PIN kasir | Owner | `/admin/m/<merchant>/pin` | ada tapi belum diuji |
| Pengaturan toko | Owner, Manajer toko | `/admin/m/<merchant>/settings` | ada tapi belum diuji |
| Halaman integrasi (informasi) | publik | `/integrasi` | ada tapi belum diuji |
| Platform: daftar merchant, admin, orang, aktivitas | admin platform | `/admin/platform/**` | ada tapi belum diuji |
| Masuk, daftar, undangan, atur ulang sandi | semua staf | `/admin/login`, `/admin/signup`, `/admin/invite/<token>`, `/admin/reset/<token>` | ada tapi belum diuji |

## Domain: crm

| Fitur | Siapa yang memakai | Halaman/URL | Status |
| --- | --- | --- | --- |
| Ringkasan pelanggan | Owner, Manajer toko (izin CRM) | `/admin/m/<merchant>/crm` | ada tapi belum diuji |
| Pelanggan: daftar dan cari | Owner, Manajer toko | `/admin/m/<merchant>/crm/customers` | ada tapi belum diuji |
| Kartu pelanggan: riwayat, level, poin | Owner, Manajer toko | `/admin/m/<merchant>/crm/customers/<customerId>` | ada |
| Poin terkumpul otomatis dari pesanan | tamu (tanpa membuka halaman) | `/crm/customers/<customerId>` | ada |
| Kelompok pelanggan (segmen) | Owner, Manajer toko | `/admin/m/<merchant>/crm/segments` | ada tapi belum diuji |
| Kirim pesan | Owner, Manajer toko | `/admin/m/<merchant>/crm/messages` | ada tapi belum diuji |
| Kirim promo WhatsApp | Owner, Manajer toko | `/admin/m/<merchant>/crm/messages/promo` | ada tapi belum diuji |
| Program poin dan aturan program | Owner | `/admin/m/<merchant>/crm/program` | ada tapi belum diuji |
| Voucher | Owner, Manajer toko | `/admin/m/<merchant>/crm/vouchers` | ada tapi belum diuji |
| Kartu gosok dan hadiah | Owner | `/admin/m/<merchant>/crm/win-campaigns` | ada tapi belum diuji |
| Penilaian tamu (feedback) dan pengaturannya | Owner, Manajer toko | `/admin/m/<merchant>/crm/feedback` | ada tapi belum diuji |
| Laporan pelanggan | Owner, Manajer toko | `/admin/m/<merchant>/crm/reports` | ada tapi belum diuji |
| Riwayat poin dan transaksi | Owner, Manajer toko | `/admin/m/<merchant>/crm/reports/points` | ada tapi belum diuji |
| Rekomendasi untuk staf CRM | Owner, Manajer toko | `/admin/m/<merchant>/crm/recommendations` | ada tapi belum diuji |
| Berhenti berlangganan email | pelanggan | `/admin/email/berhenti/<token>`, `/admin/email/konfirmasi/<token>` | ada tapi belum diuji |
| Persetujuan ringkasan harian lewat tautan | Owner | `/admin/ringkasan-harian/setuju/<token>` | ada tapi belum diuji |

## Belum ada — jangan ditulis di manual

Diambil dari `docs/ROADMAP.md` fase 2 dan 3 ("belum mulai"); tidak ada halamannya di `main`.

- Order lewat WhatsApp dengan agen AI.
- Rekonsiliasi otomatis mutasi QRIS dan bank.
- Ulasan Google Business Profile.
- Edit menu massal seperti spreadsheet.
- Kiosk self-order.
- Layar dapur (KDS) dengan timer.
- Template tema per jenis usaha: baru draf di `docs/manual/ordering/template-tema.md`, ditulis ulang saat UI terbit.
- Edit menu massal (ubah harga, habis, kategori, tempel dari spreadsheet, batalkan): `docs/manual/ordering/edit-menu-massal.md`.

## Jumlah

- ordering: 18 baris pesanan tamu + 16 baris Counter + 31 baris Studio = 65.
- crm: 16 baris.
- belum ada: 7.
