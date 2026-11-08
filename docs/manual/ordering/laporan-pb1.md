# Laporan PB1

Halaman ini menjumlahkan pajak yang tersimpan di pesanan dibayar, per cabang, supaya bisa dibawa ke konsultan pajak. **Dasar pajak mengikuti praktik umum restoran, belum dikonfirmasi ke aturan daerah Anda:** jumlah yang dibayar tamu sebelum pajak (subtotal menu dikurangi diskon dan voucher, ditambah biaya layanan dan kemasan). Konfirmasikan dasar dan tarifnya ke konsultan pajak atau Pemda Anda. Angkanya rekap pesanan, bukan angka resmi dan bukan nasihat pajak. Persona di bawah adalah simulasi desainer, belum diuji dengan pengguna nyata.

## Siapa yang boleh

- **Owner**: semua cabang.
- **Manajer toko**: hanya cabang yang dikelolanya. Halaman muncul di menu **Uang → Laporan PB1** bila akunnya boleh melihat laporan.
- **Kasir** dan **Dapur**: tidak melihat halaman ini.

## Langkah

1. Buka **Uang → Laporan PB1** (`/admin/m/<merchant>/pb1`).
2. Pilih **Toko**, **Dari**, dan **Sampai**. Tanpa pilihan, halaman menampilkan tujuh hari terakhir. Tanggal memakai hari usaha tiap cabang, sama dengan Laporan penjualan.
3. Tekan **Tampilkan laporan**.
4. Baca tiga kartu: **PB1 tercatat**, **Dasar pajak**, dan **Pesanan kena pajak**.
5. Baca tabel **Per cabang dan aturan pajak**. Satu baris untuk tiap cabang, aturan, dan tarif.
6. Tekan **Ekspor CSV** untuk file dengan pilihan yang sama. File memuat catatan «Mengikuti praktik umum, konfirmasi ke konsultan pajak atau Pemda Anda» di baris paling atas.

## Arti angka

- **PB1 tercatat**: jumlah pajak bertipe Pajak yang tersimpan di tiap pesanan dibayar lunas. Tidak dihitung ulang dari aturan yang sekarang, jadi mengubah tarif tidak menggeser pesanan lama.
- **Dasar pajak**: jumlah yang dikalikan tarif oleh aturan itu pada tiap pesanan.
- **Dasar hitung**: pilihan di aturan, di **Pajak & biaya**. **Subtotal** sebelum diskon, **Setelah diskon** sesudah diskon voucher dan promo, **Total berjalan** setelah diskon ditambah biaya di atasnya. Untuk PB1 pilih **Total berjalan** dan letakkan aturan pajak di bawah biaya layanan (urutan: diskon, biaya layanan dari harga setelah diskon, lalu pajak).
- **Sudah termasuk di harga**: pajaknya sudah ada di harga menu dan tidak menambah total tamu.
- Pesanan batal, kedaluwarsa, di-refund penuh, belum dibayar lunas, dan pesanan uji tidak dihitung. Biaya layanan dan kemasan bukan PB1 dan tidak masuk.

## Kalau tampilannya lain

- **PB1 belum diatur**: tidak ada aturan pajak aktif untuk cabang yang dipilih. Owner menambahkannya di **Uang → Pajak & biaya**. Manajer toko tidak punya halaman itu dan meminta owner.
- **Belum ada pajak tercatat di periode ini**: belum ada pesanan dibayar, atau pesanan dibayar tidak memuat pajak. Pilih rentang tanggal lain atau cek aturan pajaknya.
- **Laporan belum bisa dimuat**: tidak ada angka yang berubah. Tekan **Muat ulang**. Kalau masih gagal setelah beberapa menit, laporkan ke tim Servana dengan jam kejadiannya.
- **Halaman tidak ditemukan**: akun tidak punya izin melihat laporan. Minta owner mengubah peran di **Staf & izin**.
- Tarif diubah di tengah periode: tarif lama dan baru tampil di baris terpisah, masing-masing dengan pesanannya.

## Kesalahan umum

- Memakai total ini langsung untuk menyetor pajak. Dasar PB1 mengikuti praktik umum, bukan keputusan Pemda Anda. Bawa laporan ini ke konsultan pajak atau Pemda dan sesuaikan aturan di Pajak & biaya bila dasarnya berbeda.
- Membandingkan dengan Laporan penjualan yang periodenya berbeda. Keduanya memakai pesanan dibayar dan hari usaha yang sama, jadi samakan toko, tanggal, dan cara pesan.

## Yang diamati setelah rilis

Pemilik mengekspor laporan satu bulan dalam 1 menit tanpa bantuan; pertanyaan staf tentang arti angka.
