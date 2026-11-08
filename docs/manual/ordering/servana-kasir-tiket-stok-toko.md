# Servana Kasir: tiket terlambat, stok, dan buka tutup toko

> Alur di bawah adalah hipotesis dari persona simulasi, belum diuji dengan pengguna nyata. Layar sudah diukur di emulasi Sunmi V2 dan T, belum di perangkat asli.

Untuk: Kasir, Dapur, Manajer toko, Owner.

## Tiket dapur terlambat

Tiket dapur yang belum tercetak 10 menit tidak dicetak sendiri oleh aplikasi, supaya tiket yang tertahan tidak keluar sekaligus saat printer menyala lagi. Aplikasi memberi tahu Anda:

- Spanduk ungu muncul di semua layar: jumlah tiket dan sudah berapa menit yang tertua menunggu.
- Berbunyi sekali per menit selama masih ada tiket terlambat. Bunyinya bisa dimatikan di **Pengaturan**, bagian Suara, per perangkat.
- Di **Pengaturan**, antrean cetak menandai tiap tiket terlambat dengan garis ungu, dan tiap tiket punya tombol **Cetak**.

Cara mencetak:

1. Pastikan printer menyala dan kertasnya cukup.
2. Ketuk **Cetak semua yang terlambat**. Aplikasi menyebut berapa tiket yang akan dicetak.
3. Ketuk **Cetak N tiket**. Tiket keluar berurutan, dari yang paling lama. Tiket yang sudah dicetak perangkat lain dilewati.

Bila ada tiket lain yang menunggu di perangkat lain atau di station yang belum punya perangkat, pertanyaan menyebut jumlahnya. Tiket itu tidak ikut dicetak dari sini.

Tombol hanya ada untuk akun dengan izin membuat pesanan atau izin dapur. Akun lain melihat jumlahnya dan diminta menghubungi kasir atau dapur.

## Status perangkat

**Pengaturan**, bagian Perangkat, menampilkan **Sambungan ke server**: jam kabar terakhir yang sampai (aplikasi mengirimnya tiap 30 detik) dan keadaan printer bila aplikasi berjalan di Sunmi. Bila kabar tidak sampai, Studio menandai perangkat ini terputus. Periksa Wi-Fi atau data seluler.

## Stok

Tab **Kelola**, lalu **Stok**. Hanya untuk akun dengan izin kelola stok, dan hanya item yang stoknya dihitung.

1. Cari item, lalu ketuk barisnya.
2. Pilih **Masuk** (barang datang), **Keluar**, **Buang**, atau **Hitung ulang**.
3. Isi jumlah. Untuk Keluar dan Buang, tulis alasannya atau pilih salah satu pilihan cepat. Untuk Hitung ulang, isi jumlah yang Anda hitung di rak; selisihnya dicatat otomatis.
4. Ketuk **Simpan**.

Stok tidak bisa di bawah nol: Keluar dan Buang tidak boleh lebih dari stok sekarang. Saat stok mencapai nol, item otomatis tidak tersedia di semua cara pesan. **Batas stok menipis** bisa diubah di bagian bawah lembar item; item di bawah batas ditandai kuning, yang habis merah.

## Tutup toko dan cara pesan

Tab **Kelola**, lalu **Toko**. Hanya untuk akun dengan izin mengubah pengaturan toko, dan hanya saat internet menyala.

- **Tutup toko sementara:** tamu tidak bisa memesan sendiri dari ponselnya. Pilih 30 menit, 1 jam, 2 jam, atau sampai Anda membukanya lagi. Pesanan yang sudah masuk tetap jalan dan kasir tetap bisa menjual. **Buka toko lagi** membukanya kapan saja.
- **Cara pesan** (Makan di sini, Bawa pulang, Delivery): matikan satu cara bila tidak dilayani sekarang. Pesanan baru lewat cara itu ditolak, dari tamu maupun dari kasir ini. Pesanan yang sudah masuk tidak berubah. Cara itu tetap mati sampai Anda menyalakannya lagi; menyalakan tidak memakai pertanyaan.

Mematikan cara pesan meminta konfirmasi, dan memperingatkan bila itu cara terakhir yang menyala. Setiap perubahan tercatat dengan nama Anda dan kode perangkat.

Server menolak menyalakan cara pesan yang dibayar di kasir bila toko belum bisa menerima uang di kasir; pesannya menyuruh meminta Owner mengaktifkan Tunai di Pembayaran.

## Bila sesuatu tidak jalan

- **Tab Kelola tidak ada:** akun Anda tidak punya izin kelola stok atau ubah pengaturan toko. Minta Manajer toko.
- **Tombol Cetak semua yang terlambat tidak ada:** akun Anda tidak boleh mencetak tiket dapur.
- **Tiket terlambat tidak keluar:** lihat masalah printer di Pengaturan (kertas habis, printer tidak tersambung), perbaiki, lalu ketuk Cetak lagi.
