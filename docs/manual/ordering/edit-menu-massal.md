# Edit menu massal (draf)

Draf untuk fitur ORD2-09 (#1098). Halaman Studio belum ada di `main` (lapisan server sudah, layarnya belum),
jadi langkah di bawah belum bisa dijalankan. Tulis ulang dari layar sebenarnya sebelum masuk manual; nama tombol
mengikuti papan «ROB U1» dan bisa berubah. Kata-kata di layar ada di `src/lib/menu/bulk-help.ts`.

## Untuk apa

Mengubah banyak item sekaligus: harga, habis atau tersedia, kategori, urutan, nama, dan kode kasir. Dua tampilan
dengan data yang sama: Tabel (di komputer) dan Kartu (di ponsel). Tabel di ponsel hanya bisa dibaca.

Yang tidak bisa: menambah atau menghapus item (pakai Impor menu), deskripsi, foto, dan pilihan kustomisasi.

## Siapa yang boleh

Setiap kolom punya izinnya sendiri. Kolom yang tidak boleh Anda ubah tampil sebagai teks biasa.

| Kolom | Izin |
| --- | --- |
| Nama, aktif, kategori, urutan, kode kasir | Mengubah menu |
| Harga dasar, harga per cabang | Mengubah harga |
| Habis atau tersedia | Mengatur ketersediaan |

Kolom yang berlaku untuk semua cabang (nama, harga dasar, kategori, aktif, urutan, kode kasir) hanya bisa diubah
akun yang tidak dibatasi ke beberapa cabang. Akun yang dibatasi tetap bisa mengubah harga dan ketersediaan di
cabangnya sendiri.

## Langkah: naikkan harga 10 persen untuk beberapa menu

1. Buka menu di Studio dan pilih mode **Tabel**.
2. Centang menu yang mau diubah.
3. Tekan **Ubah harga**, pilih **Naik**, isi **10 %**, dan pilih pembulatan bila perlu. Layar menampilkan contoh hasil.
4. Tekan **Tinjau perubahan**. Setiap perubahan tampil dengan nilai «tadinya». Belum ada yang tersimpan.
5. Tekan **Terapkan**. Anda bisa membatalkan dari Riwayat.

## Langkah: tempel dari spreadsheet

1. Di Studio, salin tabel menu (kolom id ikut). Tempel ke Sheets atau Excel.
2. Ubah selnya. Sel yang dikosongkan tidak mengubah apa-apa. Tulis `-` untuk menghapus nama English atau kode
   kasir, atau supaya harga cabang ikut harga dasar lagi.
3. Salin kembali dan tempel di **Tempel dari spreadsheet**. Periksa pemetaan kolom.
4. Lihat status tiap baris: **Siap**, **Perlu dicek**, **Salah**, **Dilewati**. Baris Salah tidak ikut disimpan.
5. Tekan **Tinjau perubahan**, lalu **Terapkan**.

Batas sekali tempel: 500 baris, 3.000 perubahan, 40 kolom, 256 KB. Bila lebih, pecah jadi beberapa tempel.

## Bila sesuatu tidak jalan

- «Item tidak ditemukan»: baris dilewati. Menambah item baru dilakukan di Impor menu.
- «Ada 2 item bernama …»: tempel dengan kolom id.
- «Harga kecil sekali»: angka di bawah 1.000 perlu dikonfirmasi per baris.
- «Harga Rp0 berarti gratis»: konfirmasi «Gratis? Ya» di baris itu, atau isi harganya.
- «Item ini berubah sejak Anda meninjau»: Studio menyebut siapa dan kapan. Baris lain sudah tersimpan. Tinjau lagi
  baris itu.
- «Kode kasir … sudah dipakai item lain»: ganti kodenya.
- Tidak ada koneksi: tombol simpan nonaktif dan perubahan tetap di layar sampai koneksi kembali.

## Saran AI

Saran dari AI muncul sebagai draf berlabel «saran AI», berlaku 7 hari. Isinya hanya habis atau tersedia dan
kategori; AI tidak pernah mengubah harga atau nama dan tidak menghapus. Hanya orang yang menekan **Terapkan**
yang menyimpannya.
