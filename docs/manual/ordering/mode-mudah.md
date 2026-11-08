# Mode mudah di chat Kak Servi

Untuk tamu yang sulit mengetik di ponsel atau membaca huruf kecil. Tamu memilih menu dari daftar besar dan tidak perlu mengetik. Mode ini mati sampai tamu menghidupkannya sendiri (hipotesis dari simulasi persona, belum diuji dengan tamu sepuh sungguhan; lihat «Cara mengukur»).

Siapa yang memakai: tamu. Halaman: `/order/<slug>/menu`, tombol «Tanya Kak Servi». Tombol itu hanya ada bila Kak Servi web menyala di Studio, menu **Kak Servi**.

## Cara memakai

1. Buka menu toko dan ketuk «Tanya Kak Servi».
2. Di bawah nama Kak Servi, ketuk «Mode mudah». Huruf membesar dan daftar menu muncul.
3. Ketuk tanda **+** di menu yang Anda mau. Menu bertuliskan «Pilih» punya pilihan, misalnya ukuran; ketuk, lalu pilih di lembar yang terbuka.
4. Kalau menu banyak, ketuk «Menu lainnya» untuk delapan menu berikutnya.
5. Kalau sudah, ketuk «Lanjut ke checkout». Pembayaran dan konfirmasi ada di halaman checkout, sama seperti biasa.
6. Untuk kembali ke chat dengan ketikan, ketuk «Kembali ke biasa». Bisa kapan saja.

## Tombol «Panggil staf»

Tombol besar «Panggil staf» ada di atas daftar bila tamu membuka menu dari QR meja dan saklar «Panggil staf» cabang menyala di Studio. Tanpa nomor meja tombol tidak ada, karena staf tidak tahu harus berjalan ke mana. Setelah diketuk, kabar «Staf sudah dipanggil» tampil di bawah tombol.

## Yang berbeda dari chat biasa

- Tidak ada kolom ketik dan tidak ada kartu tawaran («Sekalian ...?»). Tawaran tidak diminta dari server selama mode ini menyala.
- Hanya menu yang tersedia sekarang yang tampil. Menu favorit toko di urutan pertama.
- Pilihan tamu diingat di ponsel itu saja (penyimpanan peramban). Tamu lain atau ponsel lain mulai dari chat biasa.
- Huruf 20 px, kontras tinggi, tombol 56 sampai 64 px, fokus keyboard bergaris tebal.

## Bila ada masalah

| Yang terjadi | Artinya | Langkah |
| --- | --- | --- |
| Tombol «Mode mudah» tidak ada | Kak Servi web mati atau tamu masuk kelompok pembanding uji | Hidupkan Kak Servi web di Studio, menu **Kak Servi**, tab **Web** |
| «Panggil staf» tidak ada | Tamu tanpa nomor meja, atau saklar cabang mati | Buka dari QR meja; periksa saklar di menu **Kak Servi** |
| «Belum ada menu yang bisa dipesan sekarang» | Semua menu habis atau toko tutup sementara | Periksa **Stok** dan **Tutup sementara** di Studio |
| Panggilan belum terkirim | Sinyal tamu putus | Coba lagi; atau panggil staf langsung |

## Cara mengukur

Mode ini belum jadi bawaan. Sebelum dijadikan bawaan, ukur dengan tamu sepuh sungguhan (belum dijalankan; papan «ROB PANDUAN», bagian Mode mudah):

- Tamu sepuh memesan dua menu tanpa mengetik dan tanpa bantuan staf.
- Persen sesi Mode mudah yang memakai «Panggil staf».

Kejadian yang dicatat: `order.kak_servi_easy` dengan `action` `on`, `off`, `added`, `staff_called` (`docs/TELEMETRY.md`). Tanpa isi pesan dan tanpa data pribadi.
