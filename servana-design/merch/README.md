# Merch Servana: kaos tim

Tiga konsep kaos dengan tagline «Duduk manis, pesan gampang.» (lihat `tagline.md`). Setiap konsep punya sisi depan dan belakang, versi kaos terang (krem) dan gelap (cokelat tua): 12 berkas.

Status: usulan desain, menunggu pilihan pemilik. Belum ada pesanan cetak. Tautan Figcraft belum ada: Figcraft berjalan di agen Hermes dan tidak terjangkau dari sesi ini. Berkas SVG di sini bisa diimpor ke Figcraft.

`preview.png` memperlihatkan ke-12 mockup sekaligus.

## Konsep

| Konsep | Depan | Belakang | Catatan |
| --- | --- | --- | --- |
| 1. Tipografi | Logo Servana kecil di dada kiri, 100 mm lebar | Tagline besar tiga baris, logo di bawah | Paling sederhana dan paling murah dicetak. Aman dipakai tanpa persetujuan lain. |
| 2. QR meja | Pola kotak mirip QR dengan lambang di tengah, tagline di bawah | «TIM SERVANA», tagline kecil | Pola **bukan QR sungguhan** dan tidak bisa dipindai. Jangan diganti dengan QR asli tanpa uji cetak. |
| 3. Kak Servi | Avatar Kak Servi, balon «Mau pesan apa, Kak?», tagline | Logo Servana dan tagline di area atas punggung | **Memakai nama dan karakter «Kak Servi», yang masih menunggu cek DJKI.** Jangan dicetak massal atau dijual sebelum hasilnya keluar. Untuk kaos tim internal risikonya kecil. |

## Berkas

- `konsep-N-*-{depan,belakang}-{terang,gelap}.svg`: mockup. Berisi tiga lapis: latar abu, grup `mockup-bukan-untuk-cetak` (siluet kaos, kotak area cetak merah muda putus-putus, label), dan grup `artwork`. Siluet skematik: area cetak digambar 1 unit = 1 mm, kaos tidak persis skala ukuran tertentu.
- `cetak/*.svg`: **berkas untuk percetakan**. Hanya artwork, ukuran halaman sama dengan ukuran cetak dalam mm, tanpa mockup. Semua teks sudah diubah menjadi kurva (tidak butuh font).
- `gen-merch.py`: pembuat semua berkas (`python3 gen-merch.py`). Perlu `fonttools`. Mengambil logo dan avatar dari `public/brand/`, font Inter Display ExtraBold untuk tagline.

## Ukuran cetak

| Area | Ukuran | Posisi |
| --- | --- | --- |
| Dada kiri | 100 × 24 mm (area maksimum 100 × 100) | 8–10 cm dari bahu, sejajar ketiak atas |
| Depan utama (konsep 2, 3) | 280 × 350 mm | Tengah dada, 8–10 cm di bawah kerah |
| Belakang utama (konsep 1, 2) | 280 × 350 mm | Tengah punggung, 7–8 cm di bawah kerah |
| Belakang atas (konsep 3) | 280 × 130 mm | Tengah punggung, 7–8 cm di bawah kerah |

Ukuran ini muat di kaos dewasa S sampai XL. Untuk S, minta percetakan mengecilkan 10% (skala, jangan potong). Metode yang cocok: sablon atau DTG. Pola QR konsep 2 dan kurva halus avatar konsep 3 lebih baik dengan DTG. Minta contoh cetak satu potong sebelum pesan banyak.

## Warna

| Nama | Hex | Pakai untuk |
| --- | --- | --- |
| Hijau Servana | `#1F5C4B` | Teks dan logo di kaos terang |
| Oranye titik | `#D9532B` | Aksen, titik lambang, garis pendek, baris kedua tagline |
| Krem | `#F6EFE3` | Warna kaos terang; teks dan logo di kaos gelap |
| Cokelat tua | `#2B1F1A` | Warna kaos gelap; rambut Kak Servi |

Kaos terang berarti krem atau putih gading. Untuk percetakan yang hanya menerima warna Pantone atau CMYK, kirim hex di atas dan minta pencocokan dari sampel kain, karena warna cetak pada kain berbeda dari layar. Kaos gelap boleh diganti hijau tua (`#17433A`) tanpa mengubah artwork, tetapi lambang hijau tidak boleh dipakai di atas hijau tua.

## Aturan pakai

- Lambang dan logo Servana dipakai apa adanya dari `public/brand/`: jangan diputar, diregangkan, atau diberi bayangan.
- Jaga jarak kosong di sekeliling logo minimal setengah tinggi lambang.
- Nama dan karakter «Kak Servi» ditandai di mockup konsep 3 selama cek DJKI belum selesai.
- Tidak ada klaim hukum merek di artwork: tanpa simbol ™ atau ®.
