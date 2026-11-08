# Peluncuran Nostro: tiga cabang, bayar di kasir

Keputusan owner 7 Nov 2026 (issue #1060, PR #1061): Nostro Cafe langsung live di Tebet, Bintaro, dan RSPI lewat bayar di kasir, tanpa pilot satu cabang. Payment gateway belum disetujui, jadi tidak ada tes bayar nyata.

Status per 7 Nov 2026. **Kode/dokumen** = bisa dikerjakan tanpa owner. **Owner** = hanya owner. **ASUMSI** = belum dicek di produksi.

## A. Kelengkapan data Nostro

Dasar: `db/seeds/nostro-esb.json` (seed 6 Okt 2026). Angka produksi saat ini perlu dicek di Studio; seed bisa sudah berubah.

| Butir | Temuan dari seed | Siapa | Cara selesai |
| --- | --- | --- | --- |
| Jam buka RSPI | Seed tidak punya jam untuk RSPI, jadi toko tampil selalu buka | Owner | Isi jam buka di Studio, Cabang, RSPI. Jam sebenarnya hanya owner yang tahu |
| Jam buka Tebet dan Bintaro | Seed mencatat 08:00-20:00 (Tebet) dan 08:00-17:00 (Bintaro) dengan `status: closed`. Arti `closed` di data ESB ASUMSI: status saat ditarik, bukan jam | Owner | Cek jam dan hari tutup di Studio |
| Foto dish | Seed: 122 dari 165 dish tanpa foto, 43 berfoto. Angka "43 tanpa foto" dari catatan awal kemungkinan terbalik. Prod ASUMSI | Owner (foto dari merchant) | Hitung ulang di Studio, Menu. Slot kosong memakai gambar bawaan (#941), jadi menu tetap rapi; foto asli menyusul |
| Foto sampul cabang | Seed punya `banner` per cabang | Owner | Cek tampil di menu tamu |
| Meja dan QR per cabang | Seed tidak membawa meja | Owner, lalu kode bila perlu | Buat meja di Studio, Cabang, Meja; cetak QR; tes pindai satu per meja |
| Cara pesan dan bayar per cabang | Harus "Bayar di kasir" dengan Tunai aktif (R-ORD-5-19) | Owner | Cek di Studio, Pembayaran |
| Printer dapur dan tablet Counter per cabang | Belum ada catatan | Owner | Pasang Counter, uji cetak tiket dapur |
| Nomor telepon cabang | Seed punya nomor ketiga cabang | Owner | Cek benar |
| Harga dan stok | 28 pasangan toko-dish tertandai habis dari ESB (seed) | Owner | Cek harga dan ketersediaan sebelum buka |
| Akun login | Owner brand dan tiga manajer toko dibuat lewat seed | Owner | Pastikan kata sandi atau OTP dipegang orang yang benar |
| Pasang Counter | Owner atau manajer masuk di tablet dan memilih cabang (tanpa kode) | Owner | Satu kali per tablet, lalu pilih station dan printer |
| Saklar web Kak Servi | Bawaan mati per cabang | Owner | Nyalakan di Studio, Kak Servi, tab Web, per cabang, bila mau |
| Reset data produksi | Produksi masih berisi data uji | Owner | Hanya dengan izin tertulis owner (kartu izin) |

## B. QA smoke produksi, bayar di kasir

Akun: Kedai QA Satu (`kedai-qa-satu`), login Studio dengan OTP ke WhatsApp QA. Tidak menyentuh data Nostro. Rujukan kasus: ORD-5 (T-ORD-5-01 sampai 06), CTR-7, CTR-9, ORD-7 di `/mnt/project-files/servana-qa/flow/`.

| # | Langkah | Hasil yang diharapkan |
| --- | --- | --- |
| 1 | Tamu pindai QR meja, pesan satu dish dengan pilihan, "Kirim pesanan" | Halaman status dengan nomor pesanan, "Bayar di kasir", total benar |
| 2 | Counter menerima tanpa muat ulang | Kartu di kolom Baru dengan "Terima bayar", nomor sama dengan layar tamu |
| 3 | "Terima bayar" Tunai | Kembalian benar, kas laci naik, status tamu jadi "Lunas" dalam 10 detik |
| 4 | Dapur: tiket tercetak atau tampil di papan, Mulai buat, Siap, Sudah diantar | Status tamu berakhir "Selesai" |
| 5 | Pesanan bawa pulang lewat tautan toko | Alur sama, tanpa meja |
| 6 | Bayar sebagian lalu sisanya | Lunas hanya setelah penuh |
| 7 | Tutup hari: tutup shift, hitung kas | Rekap sesuai, pesanan hari itu masuk laporan |
| 8 | Ringkasan harian ke WhatsApp owner QA | Angka sama dengan laporan Studio |

Di luar cakupan: QRIS dan Midtrans (gateway belum disetujui), reset data, data Nostro.
Hasil dicatat QA di `docs/qa/` per tanggal; temuan jadi issue.

## C. Hanya owner (butuh izin tertulis)

1. Nyalakan saklar web Kak Servi untuk cabang Nostro.
2. Pasang Counter di tablet tiap cabang: masuk sebagai Owner atau manajer, pilih cabang, lalu atur station dan printer perangkat.
3. Reset data produksi sebelum buka. Tidak dijalankan tanpa "ya, reset" eksplisit dari owner.
4. Isi jam buka RSPI, cek jam dua cabang lain, buat meja dan cetak QR.
5. Pegang kunci keputusan lain di `docs/release/produksi-dan-play-store.md` bagian C (domain, SPF/DKIM, cadangan).
